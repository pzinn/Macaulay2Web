import { beforeEach, describe, expect, it, vi } from "vitest";
import sampleMarkdown from "../../../public/sample.md?raw";

type MockResponse = { status: number; body: string };

class MockXHR {
  static routes: Record<string, MockResponse> = {};
  static requests: string[] = [];
  static uploads: FormData[] = [];
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  status = 0;
  responseText = "";
  method = "";
  url = "";

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }

  send(data?: FormData) {
    MockXHR.requests.push(this.url);
    if (this.method === "POST" && data) MockXHR.uploads.push(data);
    const route = MockXHR.routes[this.url];
    if (!route) {
      this.status = 404;
      this.responseText = "";
      this.onload?.();
      return;
    }
    this.status = route.status;
    this.responseText = route.body;
    this.onload?.();
  }
}

const tutorialHtml = function (title: string, nLessons = 1): string {
  const lessons = Array.from({ length: nLessons }, (_, i) => {
    const j = i + 1;
    return `<section><header><h2>${title} ${j}</h2></header><p>Lesson ${j}</p></section>`;
  }).join("");
  return `<!DOCTYPE html><html><head><title>${title}</title></head><body>${lessons}</body></html>`;
};

const unfoldedTutorialHtml = `
  <section>
    <header><h2>Unfolded tutorial</h2></header>
    <p>Introduction</p>
    <hr><p>First reveal</p>
    <hr><p>Second reveal</p>
  </section>
`;

const foldingTutorialHtml = `
  <section>
    <header><h2>Folding tutorial 1</h2></header>
    <p>Introduction</p>
    <hr><p>First reveal</p>
    <hr><p>Second reveal</p>
  </section>
  <section>
    <header><h2>Folding tutorial 2</h2></header>
    <p>Introduction</p>
    <hr><p>Another reveal</p>
  </section>
`;

const nestedBreakTutorialHtml = `
  <section>
    <header><h2>Nested break tutorial</h2></header>
    <div>
      <p>Nested content</p>
      <hr id="nested-break"><p id="nested-following">Still introductory</p>
    </div>
    <hr id="lesson-break"><p id="lesson-reveal">First reveal</p>
  </section>
`;

const installTutorialRoutes = function () {
  MockXHR.routes = {
    "tutorials/welcome.html": { status: 200, body: tutorialHtml("Welcome") },
    "tutorials/basic.html": { status: 200, body: tutorialHtml("Basic") },
    "tutorials/groebner.html": { status: 200, body: tutorialHtml("Groebner") },
    "tutorials/math.html": { status: 200, body: tutorialHtml("Math") },
    "tutorials/interface.html": {
      status: 200,
      body: tutorialHtml("Interface"),
    },
    "tutorials/sample.html": { status: 200, body: tutorialHtml("Sample", 2) },
    "tutorials/unfolded.html": { status: 200, body: unfoldedTutorialHtml },
    "tutorials/folding.html": { status: 200, body: foldingTutorialHtml },
    "tutorials/nested.html": { status: 200, body: nestedBreakTutorialHtml },
  };
};

const setupTutorialDom = function () {
  document.body.innerHTML = `
    <div id="accordion"></div>
    <button id="loadTutorialBtn"></button>
    <div id="tutorial"></div>
    <div id="lesson"></div>
    <button id="prevBtn"></button>
    <button id="nextBtn"></button>
    <span id="lessonNr"></span>
    <button id="runAllTute"></button>
    <button id="fullscreenTute"></button>
    <p id="tutorialError" hidden></p>
    <dialog id="tutorialUploadDialog"><p id="tutorialUploadDialogText"></p></dialog>
  `;
};

describe("tutorials integration", () => {
  beforeEach(() => {
    vi.resetModules();
    window.history.replaceState(null, "", "/");
    setupTutorialDom();
    installTutorialRoutes();
    MockXHR.requests = [];
    MockXHR.uploads = [];
    (globalThis as any).XMLHttpRequest = MockXHR;
    HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  it("loads starting tutorials into accordion", async () => {
    const { initTutorials } = await import("../tutorials");
    initTutorials();
    expect(document.getElementById("accordion-welcome")).not.toBeNull();
    expect(document.getElementById("accordion-sample")).not.toBeNull();
  });

  it("wires Load Tutorial button to hidden file input click", async () => {
    const clickSpy = vi
      .spyOn(HTMLInputElement.prototype, "click")
      .mockImplementation(() => {});
    const { initTutorials } = await import("../tutorials");
    initTutorials();
    (document.getElementById("loadTutorialBtn") as HTMLButtonElement).click();
    expect(clickSpy).toHaveBeenCalled();
    clickSpy.mockRestore();
  });

  it("converts the sample Markdown on upload and reopens the saved HTML", async () => {
    MockXHR.routes["/upload"] = { status: 200, body: "" };
    const { initTutorials, renderLessonMaybe, processTutorialOutput } =
      await import("../tutorials");
    const { convertTutorialMarkdown } = await import("../tutorialMarkdown");
    initTutorials({ convertMarkdown: convertTutorialMarkdown });
    const clickSpy = vi
      .spyOn(HTMLInputElement.prototype, "click")
      .mockImplementation(function (this: HTMLInputElement) {
        Object.defineProperty(this, "files", {
          value: [new File([sampleMarkdown], "uploaded-sample.md")],
        });
        this.dispatchEvent(new Event("change"));
      });
    try {
      document.getElementById("loadTutorialBtn")?.click();
    } finally {
      clickSpy.mockRestore();
    }

    await vi.waitFor(() => expect(MockXHR.uploads).toHaveLength(1));
    const file = MockXHR.uploads[0].get("files[]") as File;
    expect(file.name).toBe("uploadedsample.html");
    expect(MockXHR.uploads[0].get("tutorial")).toBe("true");
    const savedHTML = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsText(file);
    });
    expect(savedHTML).toContain("data-m2web-tutorial-math");
    expect(savedHTML).not.toContain('class="katex"');

    renderLessonMaybe("uploadedsample", 2);
    const lesson = () => document.querySelector("section.current-lesson");
    expect(document.getElementById("lessonNr")?.textContent?.trim()).toBe(
      "2/5"
    );
    const code = lesson()?.querySelector<HTMLElement>(":scope > code.block");
    expect(code?.dataset.language).toBe("Macaulay2");
    expect(code?.textContent).toBe("R = QQ[x]");
    const cell = document.createElement("div");
    cell.append("input", document.createElement("br"), "output");
    code.classList.add("copy");
    processTutorialOutput(cell, code);
    expect(code.nextElementSibling?.matches(".M2Block")).toBe(true);
    expect(code.nextElementSibling?.textContent).toBe("output");

    renderLessonMaybe("uploadedsample", 3);
    expect(lesson()?.querySelectorAll(".katex")).toHaveLength(2);
    expect(lesson()?.textContent).toContain("\\(");

    MockXHR.routes["tutorials/reopened-sample.html"] = {
      status: 200,
      body: savedHTML,
    };
    renderLessonMaybe("reopened-sample", 3);
    expect(lesson()?.querySelectorAll(".katex")).toHaveLength(2);
    expect(lesson()?.querySelector(".katex-display")).not.toBeNull();
    renderLessonMaybe("reopened-sample", 4);
    expect(lesson()?.querySelectorAll("thead th")).toHaveLength(3);
    expect(lesson()?.querySelectorAll("tbody tr")).toHaveLength(2);
  });

  it("keeps nested headings, non-M2 fences and literal math separate", async () => {
    const { convertTutorialMarkdown } = await import("../tutorialMarkdown");
    const html = convertTutorialMarkdown(
      [
        "# Title",
        "",
        "## Lesson one",
        "",
        "> ## Quoted heading",
        ">",
        "> ***",
        "",
        "***",
        "",
        "```sh",
        "## Shell comment",
        "echo hello",
        "```",
        "",
        "```m2",
        "x = 1",
        "```",
        "",
        "Literal `$x_i$` and **math $(x)_i + (y)_j$**.",
        "",
        "$$",
        "x_i",
        "",
        "+ y_j",
        "$$",
        "",
        "<b>literal HTML</b>",
        "",
        "## Lesson two",
      ].join("\n")
    );
    MockXHR.routes["tutorials/converted.html"] = { status: 200, body: html };
    const { initTutorials, renderLessonMaybe } = await import("../tutorials");
    initTutorials({ useAccordion: false });
    renderLessonMaybe("converted", 1);

    const lesson = document.querySelector("section.current-lesson");
    expect(document.getElementById("lessonNr")?.textContent?.trim()).toBe(
      "1/2"
    );
    expect(lesson?.querySelector("blockquote h2")?.textContent).toBe(
      "Quoted heading"
    );
    expect(lesson?.querySelector("blockquote hr.separator")).toBeNull();
    expect(lesson?.querySelector(":scope > hr.separator")).not.toBeNull();
    expect(
      lesson?.querySelector("pre code")?.getAttribute("data-language")
    ).toBe("text");
    expect(lesson?.querySelector("code.block")?.textContent).toBe("x = 1");
    expect(lesson?.querySelector("p code")?.textContent).toBe("$x_i$");
    expect(lesson?.querySelector("p code .katex")).toBeNull();
    expect(lesson?.querySelector("strong .katex")).not.toBeNull();
    expect(lesson?.querySelector(".katex-display")).not.toBeNull();
    expect(lesson?.querySelector("b")).toBeNull();
    expect(lesson?.textContent).toContain("<b>literal HTML</b>");
  });

  it("maps ArrowRight to next lesson in tutorial fullscreen mode", async () => {
    const { initTutorials, renderLessonMaybe } = await import("../tutorials");
    initTutorials();
    renderLessonMaybe("sample", 1);

    const tutorialEl = document.getElementById("tutorial") as HTMLElement;
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => tutorialEl,
    });

    window.location.hash = "#tutorial-sample-1";
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(window.location.hash).toContain("tutorial-sample-2");
  });

  it("uses arrow keys to unfold and fold separators before changing lessons", async () => {
    const { initTutorials, renderLessonMaybe } = await import("../tutorials");
    initTutorials({
      startingTutorials: ["welcome"],
      useAccordion: false,
      allowUpload: false,
    });
    renderLessonMaybe("folding", 1);

    const tutorialEl = document.getElementById("tutorial") as HTMLElement;
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => tutorialEl,
    });
    window.location.hash = "#tutorial-folding-1";
    const lesson = document.querySelector(
      "section.current-lesson"
    ) as HTMLElement;
    const breaks = Array.from(lesson.querySelectorAll("hr"));

    expect(breaks.every((hr) => hr.classList.contains("closed"))).toBe(true);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(breaks[0].classList.contains("closed")).toBe(false);
    expect(breaks[1].classList.contains("closed")).toBe(true);
    expect(window.location.hash).toBe("#tutorial-folding-1");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(breaks.every((hr) => !hr.classList.contains("closed"))).toBe(true);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    expect(breaks[0].classList.contains("closed")).toBe(false);
    expect(breaks[1].classList.contains("closed")).toBe(true);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(window.location.hash).toBe("#tutorial-folding-2");

    renderLessonMaybe("folding", 2);
    window.location.hash = "#tutorial-folding-2";
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    expect(window.location.hash).toBe("#tutorial-folding-1");
  });

  it("ignores hr elements nested below the lesson level", async () => {
    const { initTutorials, renderLessonMaybe } = await import("../tutorials");
    initTutorials({
      startingTutorials: ["welcome"],
      useAccordion: false,
      allowUpload: false,
      standalone: true,
    });
    renderLessonMaybe("nested", 1);

    const nestedBreak = document.getElementById("nested-break");
    const lessonBreak = document.getElementById("lesson-break");
    expect(nestedBreak?.classList.contains("separator")).toBe(false);
    expect(nestedBreak?.classList.contains("closed")).toBe(false);
    expect(document.getElementById("nested-following")?.style.display).toBe("");
    expect(lessonBreak?.classList.contains("separator")).toBe(true);
    expect(lessonBreak?.classList.contains("closed")).toBe(true);
    expect(document.getElementById("lesson-reveal")?.style.display).toBe(
      "none"
    );
  });

  it("parses standalone tutorial routes and rejects unsafe hashes", async () => {
    const { parseTutorialHash } = await import("../tutorials");
    expect(parseTutorialHash("#tutorial-basic-3")).toEqual({
      tutorial: "basic",
      lesson: 3,
    });
    expect(parseTutorialHash("#tutorial-my-tutorial-2")).toEqual({
      tutorial: "my-tutorial",
      lesson: 2,
    });
    expect(parseTutorialHash("#tutorial-../../etc/passwd-1")).toEqual({
      tutorial: "welcome",
      lesson: 1,
    });
  });

  it("loads only the requested tutorial in standalone mode", async () => {
    const { initTutorials, renderLessonMaybe } = await import("../tutorials");
    initTutorials({
      startingTutorials: ["welcome"],
      useAccordion: false,
      allowUpload: false,
      standalone: true,
    });
    renderLessonMaybe("sample", 2);

    expect(MockXHR.requests).toEqual(["tutorials/sample.html"]);
    expect(document.getElementById("accordion-sample")).toBeNull();
    expect(document.getElementById("lessonNr")?.textContent).toContain("2/2");
  });

  it("reveals every hr-delimited section in unfold mode", async () => {
    const { initTutorials, renderLessonMaybe } = await import("../tutorials");
    window.history.replaceState(null, "", "/?unfold");
    initTutorials({
      startingTutorials: ["welcome"],
      useAccordion: false,
      allowUpload: false,
      standalone: true,
    });
    renderLessonMaybe("unfolded", 1);

    const lesson = document.querySelector("section.current-lesson");
    expect(lesson?.querySelectorAll("hr.closed")).toHaveLength(0);
    expect(
      Array.from(lesson?.children || []).every(
        (child: HTMLElement) => child.style.display !== "none"
      )
    ).toBe(true);
  });

  it("places standalone tutorial output beside the code that produced it", async () => {
    const { initTutorials, processTutorialOutput } = await import(
      "../tutorials"
    );
    initTutorials({
      startingTutorials: ["welcome"],
      useAccordion: false,
      allowUpload: false,
      standalone: true,
    });
    const code = document.createElement("code");
    code.textContent = "2+2";
    document.getElementById("lesson")?.appendChild(code);
    const cell = document.createElement("div");
    cell.className = "M2Cell";
    cell.append("input", document.createElement("br"), "4");

    processTutorialOutput(cell, code);

    const output = code.nextElementSibling as HTMLElement;
    expect(output?.classList.contains("M2Inline")).toBe(true);
    expect(output?.textContent).toBe("4");
  });
});
