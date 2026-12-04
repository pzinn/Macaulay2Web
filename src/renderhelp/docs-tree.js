const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const dockerCommand =
  (useSudo) =>
  (...args) =>
    execFileSync(
      useSudo ? "sudo" : "docker",
      useSudo ? ["-n", "docker", ...args] : args,
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }
    ).trim();

const extractImage = (image, work, docker) => {
  const id = docker("image", "inspect", "--format", "{{.Id}}", "--", image);
  const container = docker("create", "--pull=never", id, "/bin/true");
  try {
    const source = path.join(work, "raw");
    const m2 = path.join(work, "Macaulay2");
    const failures = [];
    for (const prefix of ["/usr/share", "/usr/local/share"]) {
      try {
        fs.mkdirSync(source);
        docker("cp", "-L", `${container}:${prefix}/doc/Macaulay2/.`, source);
      } catch (error) {
        failures.push(error.stderr?.trim() || error.message);
        fs.rmSync(source, { recursive: true, force: true });
        continue;
      }
      fs.mkdirSync(m2);
      docker("cp", "-L", `${container}:${prefix}/Macaulay2/.`, m2);
      return { source, m2, id };
    }
    throw new Error(
      `Cannot extract documentation from ${image}:\n${failures.join("\n")}`
    );
  } finally {
    docker("rm", container);
  }
};

function* filesIn(dir, prefix = "") {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = path.join(prefix, entry.name);
    if (entry.isDirectory())
      yield* filesIn(path.join(dir, entry.name), relative);
    else if (entry.isFile()) yield relative;
    else
      throw new Error(
        `Unexpected non-regular file: ${path.join(dir, entry.name)}`
      );
  }
}

const releasePaths = (root) => ({
  docs: path.join(root, "doc", "Macaulay2"),
  m2: path.join(root, "Macaulay2"),
});

const stageM2 = (source, target) => {
  const dir = fs.realpathSync(source);
  // Do not deploy symlinks from an image into the host's public file tree.
  const files = [...filesIn(dir)];
  if (!files.some((file) => file.endsWith(".m2"))) {
    throw new Error(`No Macaulay2 source files in ${dir}`);
  }
  fs.cpSync(dir, target, { recursive: true, preserveTimestamps: true });
};

const assertPublishable = (target) => {
  const existing = fs.lstatSync(target, { throwIfNoEntry: false });
  if (existing && !existing.isSymbolicLink()) {
    throw new Error(
      `Publish target must be absent or a managed symlink: ${target}`
    );
  }
  fs.accessSync(path.dirname(target), fs.constants.W_OK);
};

const publish = (tree, target) => {
  assertPublishable(target);
  for (const directory of Object.values(releasePaths(tree))) {
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (!stat?.isDirectory())
      throw new Error(`Incomplete release: missing ${directory}`);
  }
  const previous = fs.lstatSync(target, { throwIfNoEntry: false })
    ? fs.readlinkSync(target)
    : null;
  const release = fs.mkdtempSync(`${target}-release-`);
  const link = `${release}.link`;
  try {
    fs.cpSync(tree, release, { recursive: true, preserveTimestamps: true });
    fs.chmodSync(release, 0o755);
    fs.symlinkSync(path.basename(release), link);
    fs.renameSync(link, target);
  } catch (error) {
    fs.rmSync(link, { force: true });
    fs.rmSync(release, { recursive: true, force: true });
    throw error;
  }
  return { release, previous };
};

module.exports = {
  dockerCommand,
  extractImage,
  filesIn,
  releasePaths,
  stageM2,
  assertPublishable,
  publish,
};
