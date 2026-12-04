const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { extractImage, publish, releasePaths, stageM2 } = require("./docs-tree");
const { readOptions, stageSource } = require("./index");

const scratch = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "renderhelp-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("partial renders cannot publish", () => {
  assert.throws(
    () => readOptions(["--test", "--publish", "current"]),
    /full render/
  );
  assert.throws(
    () => readOptions(["--publish", "current", "index.html"]),
    /full render/
  );
  assert.throws(
    () => readOptions(["--source", "a", "--docker-image", "b"]),
    /either/
  );
  assert.throws(() => readOptions(["--m2-dir", "other"]), /require --source/);
  assert.deepEqual(readOptions(["--test"]).pages, [
    "Macaulay2Doc/html/_determinant.html",
  ]);
});

test("extracts both trees from a pinned image without starting it", (t) => {
  const work = scratch(t);
  const calls = [];
  const docker = (...args) => {
    calls.push(args);
    if (args[0] === "image") return "sha256:test";
    if (args[0] === "create") return "container";
    if (args[0] === "cp")
      fs.writeFileSync(path.join(args[3], "copied"), args[2]);
  };
  const result = extractImage("m2container", work, docker);
  assert.equal(result.id, "sha256:test");
  assert.deepEqual(calls, [
    ["image", "inspect", "--format", "{{.Id}}", "--", "m2container"],
    ["create", "--pull=never", "sha256:test", "/bin/true"],
    ["cp", "-L", "container:/usr/share/doc/Macaulay2/.", result.source],
    ["cp", "-L", "container:/usr/share/Macaulay2/.", result.m2],
    ["rm", "container"],
  ]);
});

test("falls back to /usr/local and cleans up on extraction failure", (t) => {
  const work = scratch(t);
  const copies = [];
  const removed = [];
  const docker = (...args) => {
    if (args[0] === "image") return "sha256:test";
    if (args[0] === "create") return "container";
    if (args[0] === "cp") {
      copies.push(args[2]);
      if (!args[2].includes("/usr/local/share/doc/")) {
        throw new Error("copy failed");
      }
    }
    if (args[0] === "rm") removed.push(args[1]);
  };
  assert.throws(() => extractImage("m2container", work, docker), /copy failed/);
  assert.deepEqual(copies, [
    "container:/usr/share/doc/Macaulay2/.",
    "container:/usr/local/share/doc/Macaulay2/.",
    "container:/usr/local/share/Macaulay2/.",
  ]);
  assert.deepEqual(removed, ["container"]);
});

test("stages resources but never copies raw HTML into the output", (t) => {
  const work = scratch(t);
  const raw = path.join(work, "raw");
  const tree = path.join(work, "output");
  const styles = path.join(work, "styles");
  fs.mkdirSync(raw);
  fs.mkdirSync(styles);
  fs.writeFileSync(path.join(raw, "index.html"), "raw");
  fs.writeFileSync(path.join(raw, "index.html_render_error"), "");
  fs.writeFileSync(path.join(raw, "diagram.svg"), "diagram");
  fs.writeFileSync(path.join(styles, "icon.gif"), "icon");
  assert.throws(
    () => stageSource(raw, styles, tree, ["../outside.html"]),
    /page not found/
  );
  assert.deepEqual(stageSource(raw, styles, tree, []), ["index.html"]);
  assert.deepEqual(fs.readdirSync(tree).sort(), ["_m2web", "diagram.svg"]);
  assert.equal(
    fs.readFileSync(path.join(tree, "_m2web/Style/icon.gif"), "utf8"),
    "icon"
  );
});

test("refuses to stage links from an extracted documentation tree", (t) => {
  const raw = scratch(t);
  fs.symlinkSync("/etc/passwd", path.join(raw, "linked.txt"));
  assert.throws(
    () => stageSource(raw, null, path.join(raw, "tree"), []),
    /non-regular file/
  );
});

test("copies the code and its other files without rendering them", (t) => {
  const work = scratch(t);
  const raw = path.join(work, "raw");
  const target = releasePaths(path.join(work, "stage")).m2;
  fs.mkdirSync(path.join(raw, "packages"), { recursive: true });
  const code = Buffer.from('needsPackage "Parsing"\r\n');
  const html = Buffer.from("<b>Unmodified package asset</b>");
  fs.writeFileSync(path.join(raw, "packages/Example.m2"), code);
  fs.writeFileSync(path.join(raw, "example.html"), html);
  stageM2(raw, target);
  assert.deepEqual(
    fs.readFileSync(path.join(target, "packages/Example.m2")),
    code
  );
  assert.deepEqual(fs.readFileSync(path.join(target, "example.html")), html);
  fs.symlinkSync("/etc/passwd", path.join(raw, "linked.txt"));
  assert.throws(() => stageM2(raw, target), /non-regular file/);
});

test("publishing switches docs and code together and keeps the previous release", (t) => {
  const work = scratch(t);
  const tree = path.join(work, "stage");
  const link = path.join(work, "current");
  const staged = releasePaths(tree);
  const live = releasePaths(link);
  fs.mkdirSync(staged.docs, { recursive: true });
  fs.writeFileSync(path.join(staged.docs, "index.html"), "old docs");
  assert.throws(() => publish(tree, link), /Incomplete release/);
  assert.equal(fs.existsSync(link), false);
  fs.mkdirSync(staged.m2);
  fs.writeFileSync(path.join(staged.m2, "Example.m2"), "old code");
  const first = publish(tree, link);
  fs.writeFileSync(path.join(staged.docs, "index.html"), "new docs");
  fs.writeFileSync(path.join(staged.m2, "Example.m2"), "new code");
  const second = publish(tree, link);
  const previous = releasePaths(first.release);
  assert.equal(second.previous, path.basename(first.release));
  assert.equal(
    fs.readFileSync(path.join(previous.docs, "index.html"), "utf8"),
    "old docs"
  );
  assert.equal(
    fs.readFileSync(path.join(previous.m2, "Example.m2"), "utf8"),
    "old code"
  );
  assert.equal(
    fs.readFileSync(path.join(live.docs, "index.html"), "utf8"),
    "new docs"
  );
  assert.equal(
    fs.readFileSync(path.join(live.m2, "Example.m2"), "utf8"),
    "new code"
  );
  assert.throws(() => publish(path.join(work, "missing"), link));
  assert.equal(fs.readlinkSync(link), path.basename(second.release));
  assert.throws(() => publish(tree, tree), /managed symlink/);
});
