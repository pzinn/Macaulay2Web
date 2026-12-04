const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { execFileSync } = require("node:child_process");
const { parseArgs } = require("node:util");
const {
  dockerCommand,
  extractImage,
  filesIn,
  releasePaths,
  stageM2,
  assertPublishable,
  publish,
} = require("./docs-tree");

const repo = path.resolve(__dirname, "../..");
const docsUrl = "/usr/share/doc/Macaulay2";
const m2Url = "/usr/share/Macaulay2";
const assets = "_m2web";
const timeout = 60_000;

const withDeadline = async (operation) => {
  let timer;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Rendering timed out")),
          timeout
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};
const testPages = {
  test: "Macaulay2Doc/html/_determinant.html",
  test2: "GraphicalModels/html/_hidden__Map.html",
  test3: "VectorGraphics/html/___Circle.html",
  test4: "Macaulay2Doc/html/_exponents.html",
  test5: "Macaulay2Doc/html/_end.html",
};

const readOptions = (args) => {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      "docker-image": { type: "string" },
      source: { type: "string" },
      "m2-dir": { type: "string" },
      "style-dir": { type: "string" },
      output: { type: "string" },
      publish: { type: "string" },
      browser: {
        type: "string",
        default: process.env.CHROME_BIN || "/usr/bin/google-chrome",
      },
      "sudo-docker": { type: "boolean" },
      verbose: { type: "boolean" },
      build: { type: "boolean" },
      help: { type: "boolean" },
      ...Object.fromEntries(
        Object.keys(testPages).map((name) => [name, { type: "boolean" }])
      ),
    },
  });
  const samples = Object.keys(testPages).filter((name) => values[name]);
  const pages = [...positionals, ...samples.map((name) => testPages[name])];
  if (values.source && values["docker-image"])
    throw new Error("Choose either --source or --docker-image");
  if ((values["style-dir"] || values["m2-dir"]) && !values.source)
    throw new Error("--style-dir and --m2-dir require --source");
  if (values.publish && (values.output || pages.length)) {
    throw new Error(
      "--publish requires a full render and cannot be used with --output"
    );
  }
  return {
    ...values,
    pages: [...new Set(pages)],
    verbose: values.verbose || samples.length > 0,
  };
};

const appAssets = (work, tree, build) => {
  const publicDir = path.join(repo, "public");
  const compiled = build ? path.join(work, "compiled") : publicDir;
  if (build) {
    const npm = (args) =>
      execFileSync("npm", args, { cwd: repo, stdio: "inherit" });
    npm(["run", "build:css", "--", compiled]);
    npm(["run", "build:renderhelp", "--", "--output-path", compiled]);
  }
  const bundle = path.join(
    compiled,
    build ? "public/renderhelp.js" : "renderhelp.js"
  );
  fs.accessSync(bundle, fs.constants.R_OK);
  const dir = path.join(tree, assets);
  fs.mkdirSync(path.join(dir, "fonts"), { recursive: true });
  fs.copyFileSync(
    path.join(compiled, "minimal.css"),
    path.join(dir, "minimal.css")
  );
  fs.copyFileSync(
    path.join(publicDir, "VectorGraphics.js"),
    path.join(dir, "VectorGraphics.js")
  );
  for (const name of ["IosevkaM2", "KaTeX"]) {
    const fontDir = fs.realpathSync(path.join(publicDir, "fonts", name));
    fs.cpSync(fontDir, path.join(dir, "fonts", name), { recursive: true });
  }
  return bundle;
};

const stageSource = (source, styles, tree, requested) => {
  const files = [...filesIn(source)];
  if (
    files.some((file) => file === assets || file.startsWith(assets + path.sep))
  ) {
    throw new Error(
      `Documentation already contains the reserved ${assets} path`
    );
  }
  const html = files.filter((file) => file.endsWith(".html"));
  const available = new Set(html);
  const pages = requested.length ? requested : html;
  if (!pages.length) throw new Error(`No HTML documentation in ${source}`);
  for (const file of pages) {
    if (!available.has(file))
      throw new Error(`Documentation page not found: ${file}`);
  }
  const copy = (root, file, to) => {
    const target = path.join(to, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(root, file), target);
  };
  for (const file of files) {
    if (!available.has(file) && !file.endsWith("_render_error"))
      copy(source, file, tree);
  }
  if (styles) {
    for (const file of filesIn(styles))
      copy(styles, file, path.join(tree, assets, "Style"));
  }
  return pages;
};

const serve = async (tree, bundle, m2) => {
  const express = require("express");
  const app = express();
  const head = fs.readFileSync(path.join(__dirname, "head.html"), "utf8");
  app.get("/_m2web-renderhelp.js", (_req, res) => res.sendFile(bundle));
  app.get("/favicon.ico", (_req, res) => res.sendStatus(204));
  app.get(`${docsUrl}/*`, (req, res, next) => {
    if (req.query._renderhelp !== "1") return next();
    const vector = req.params[0].startsWith("VectorGraphics/")
      ? `<script src="${docsUrl}/${assets}/VectorGraphics.js"></script>`
      : "";
    res.send(
      `<!DOCTYPE html><html><head>${head}${vector}</head><body></body></html>`
    );
  });
  app.use(docsUrl, express.static(tree, { maxAge: "1h" }));
  app.use(
    ["/usr/share/Macaulay2/Style", "/usr/local/share/Macaulay2/Style"],
    express.static(path.join(tree, assets, "Style"))
  );
  if (m2) app.use([m2Url, "/usr/local/share/Macaulay2"], express.static(m2));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
};

const render = async (pages, source, tree, bundle, m2, options) => {
  const { server, origin } = await serve(tree, bundle, m2);
  let browser;
  try {
    browser = await require("puppeteer-core").launch({
      executablePath: options.browser,
    });
    const page = await browser.newPage();
    page.setDefaultNavigationTimeout(timeout);
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      if (
        request.url().startsWith(origin + "/") ||
        request.url().startsWith("data:")
      ) {
        void request.continue();
      } else void request.abort();
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    page.on("response", (response) => {
      if (response.status() < 400) return;
      const type = response.request().resourceType();
      const message = `HTTP ${response.status()} for ${response.url()}`;
      if (["font", "script", "stylesheet"].includes(type)) errors.push(message);
      else if (options.verbose) console.warn(message);
    });
    if (options.verbose)
      page.on("console", (message) => console.log("page:", message.text()));

    for (let i = 0; i < pages.length; i++) {
      const file = pages[i];
      if (options.verbose || i % 100 === 0)
        console.log(`[${i + 1}/${pages.length}] ${file}`);
      errors.length = 0;
      try {
        const url = `${origin}${docsUrl}/${file
          .split(path.sep)
          .map(encodeURIComponent)
          .join("/")}`;
        await page.goto(url + "?_renderhelp=1", { waitUntil: "load" });
        const assetPrefix = path.relative(path.dirname(file), assets);
        await withDeadline(
          page.evaluate(
            async (raw, docsUrl, m2Url, assets, assetPrefix) => {
              // The renderer measures math boxes, so load the fonts before laying them out.
              const fonts = Array.from(document.fonts).filter((font) =>
                /KaTeX|Iosevka/.test(font.family)
              );
              if (!fonts.some((font) => /KaTeX/.test(font.family)))
                throw new Error("KaTeX stylesheet not loaded");
              await Promise.all(fonts.map((font) => font.load()));
              window.renderhelp(raw);
              for (const element of document.querySelectorAll(
                "[src], [href]"
              )) {
                for (const name of ["src", "href"]) {
                  const value = element.getAttribute(name);
                  if (!value) continue;
                  let url;
                  try {
                    url = new URL(value, document.baseURI);
                  } catch {
                    continue;
                  }
                  if (
                    url.origin !== location.origin &&
                    url.protocol !== "file:"
                  )
                    continue;
                  const style =
                    /^\/usr\/(?:local\/)?share\/Macaulay2\/Style\/(.*)$/.exec(
                      url.pathname
                    );
                  const doc =
                    /^\/usr\/(?:local\/)?share\/doc\/Macaulay2(\/.*)?$/.exec(
                      url.pathname
                    );
                  const code =
                    /^\/usr\/(?:local\/)?share\/Macaulay2(\/.*)?$/.exec(
                      url.pathname
                    );
                  const localAsset = `${docsUrl}/${assets}/`;
                  if (style)
                    element.setAttribute(
                      name,
                      `${assetPrefix}/Style/${style[1]}${url.search}${url.hash}`
                    );
                  else if (url.pathname.startsWith(localAsset))
                    element.setAttribute(
                      name,
                      `${assetPrefix}/${url.pathname.slice(localAsset.length)}${
                        url.search
                      }${url.hash}`
                    );
                  else if (
                    (doc || code) &&
                    (url.protocol === "file:" ||
                      url.pathname.startsWith("/usr/local/"))
                  )
                    element.setAttribute(
                      name,
                      doc
                        ? `${docsUrl}${doc[1] || ""}${url.search}${url.hash}`
                        : `${m2Url}${code[1] || ""}${url.search}${url.hash}`
                    );
                }
              }
            },
            fs.readFileSync(path.join(source, file), "base64"),
            docsUrl,
            m2Url,
            assets,
            assetPrefix
          )
        );
        if (errors.length) throw new Error(errors.join("\n"));
        const target = path.join(tree, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, await page.content());
      } catch (error) {
        throw new Error(`${file}: ${error.message}`, { cause: error });
      }
    }
  } finally {
    try {
      if (browser) await browser.close();
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }
};

const main = async (args) => {
  const options = readOptions(args);
  if (options.help) {
    console.log(`Usage: npm run docs:update -- [--docker-image IMAGE | --source DIR] [options] [PAGE...]
  --output DIR      Stage into a new directory (default: a temporary directory)
  --publish LINK    Replace a managed symlink after a successful full render
  --test            Render only the determinant page (never publishes)
  --m2-dir DIR      Override the local source's companion Macaulay2 code tree
  --style-dir DIR   Override the local source's Macaulay2 Style directory
  --sudo-docker     Use sudo -n for Docker commands only
  --browser PATH    Chrome/Chromium executable (also CHROME_BIN)
  --verbose         Log all pages and browser messages`);
    return;
  }
  const target = options.publish && path.resolve(options.publish);
  if (target) assertPublishable(target);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "m2web-renderhelp-"));
  let tree;
  let keep = false;
  try {
    let input;
    if (options.source) {
      const source = path.resolve(options.source);
      const m2 = path.resolve(
        options["m2-dir"] || path.join(source, "../../Macaulay2")
      );
      input = {
        source,
        m2: options["m2-dir"] || fs.existsSync(m2) ? m2 : null,
      };
    } else {
      const image = options["docker-image"] || "m2container";
      input = extractImage(image, work, dockerCommand(options["sudo-docker"]));
      console.log(`Rendering documentation from ${image} (${input.id})`);
    }
    if (target && !input.m2)
      throw new Error(
        "Publishing requires the Macaulay2 code tree; pass --m2-dir with --source"
      );
    if (options.output) {
      const output = path.resolve(options.output);
      fs.mkdirSync(output);
      tree = output;
    } else tree = fs.mkdtempSync(path.join(os.tmpdir(), "m2web-docs-"));

    const release = releasePaths(tree);
    if (input.m2) stageM2(input.m2, release.m2);
    const styles = options["style-dir"]
      ? path.resolve(options["style-dir"])
      : path.join(release.m2, "Style");
    const pages = stageSource(
      input.source,
      options["style-dir"] || fs.existsSync(styles) ? styles : null,
      release.docs,
      options.pages
    );
    const bundle = appAssets(work, release.docs, options.build);
    await render(
      pages,
      input.source,
      release.docs,
      bundle,
      input.m2 ? release.m2 : null,
      options
    );
    console.log(`Rendered ${pages.length} pages.`);
    if (target) {
      const { release, previous } = publish(tree, target);
      console.log(`Published ${target} -> ${release}`);
      if (previous) console.log(`Previous target: ${previous}`);
    } else {
      keep = true;
      console.log(`Staged documentation: ${release.docs}`);
      if (input.m2) console.log(`Staged Macaulay2 code: ${release.m2}`);
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    if (tree && !keep) fs.rmSync(tree, { recursive: true, force: true });
  }
};

if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { readOptions, stageSource };
