import {
  initAccordion,
  appendTutorialToAccordion,
  addAccordionButton,
} from "./accordion";
import { autoRender } from "./autoRender";
import { language } from "./htmlTools";
import Prism from "prismjs";
import "prismjs-macaulay2";

interface Tutorial {
  body: HTMLElement;
  lessons: NodeList;
  clickAction?: any;
}

interface TutorialOptions {
  startingTutorials?: string[];
  useAccordion?: boolean;
  allowUpload?: boolean;
  standalone?: boolean;
  unfold?: boolean;
  openInEditor?: (text: string, fileName: string) => void;
  convertMarkdown?: (source: string) => string;
}

type TutorialRoute = {
  tutorial: string;
  lesson: number;
};

let tutorialOptions: Required<
  Pick<
    TutorialOptions,
    | "startingTutorials"
    | "useAccordion"
    | "allowUpload"
    | "standalone"
    | "unfold"
  >
> &
  Pick<TutorialOptions, "openInEditor" | "convertMarkdown">;

const setTutorialBreakClosed = function (
  hr: HTMLElement,
  closing: boolean,
  scroll = true
) {
  const first = hr;
  let current = first;
  hr.classList.toggle("closed", closing);
  while (
    current.nextElementSibling &&
    (closing || current === first || current.tagName !== "HR")
  ) {
    current = current.nextElementSibling as HTMLElement;
    if (closing) {
      if (current.dataset.display === undefined)
        current.dataset.display = current.style.display;
      current.style.display = "none";
      if (current.tagName === "HR") current.classList.add("closed");
    } else current.style.display = current.dataset.display || "";
  }
  if (!closing && scroll) first.scrollIntoView({ behavior: "smooth" });
};

const lessonBreaks = function (lesson: Element): HTMLElement[] {
  return Array.from(lesson.children).filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && child.tagName === "HR"
  );
};

const processTutorialOutput = function (
  cell: HTMLElement,
  clickedCode: HTMLElement
) {
  if (
    (!tutorialOptions?.standalone &&
      document.fullscreenElement !== document.getElementById("tutorial") &&
      !clickedCode.classList.contains("copy")) ||
    clickedCode.classList.contains("nocopy")
  )
    return;
  cell = cell.cloneNode(true) as HTMLElement;
  let first = cell.firstChild;
  while (first !== null) {
    cell.removeChild(first);
    if (first.nodeName == "BR" && cell.childNodes.length > 0) {
      if (
        cell.firstChild.nodeType === 3 &&
        cell.firstChild.textContent === "\n"
      )
        // not great
        cell.removeChild(cell.firstChild);
      cell.classList.add(
        clickedCode.classList.contains("block") ||
          clickedCode.parentElement.nodeName == "PRE"
          ? "M2Block"
          : "M2Inline"
      );
      let insertSpot = clickedCode;
      while (
        insertSpot.nextElementSibling &&
        insertSpot.nextElementSibling.classList.contains("M2Cell")
      )
        insertSpot = insertSpot.nextElementSibling as HTMLElement; // may change that: overwrite existing somehow?
      insertSpot.after(cell);
      window.setTimeout(
        () => cell.scrollIntoView({ behavior: "smooth", block: "center" }),
        0
      );
      return;
    }
    first = cell.firstChild;
  }
};

const processTutorial = function (theHtml: string) {
  const container = document.createElement("div");
  container.innerHTML = theHtml;
  const root = container.firstElementChild;
  const markdownBody =
    container.children.length === 1 &&
    root instanceof HTMLElement &&
    root.hasAttribute("data-m2web-markdown-tutorial")
      ? root
      : null;
  const el = markdownBody ?? container;
  // minor improvement: because <code> use white-space: pre, we remove extra spacing
  const codes = Array.from(el.getElementsByTagName("code"));
  for (const code of codes)
    if (language(code) == "Macaulay2") {
      code.dataset.language = "Macaulay2"; // for future purposes
      const lines = code.textContent.split(/\r?\n/);
      while (lines.length > 0 && lines[0].trim() == "") lines.shift();
      while (lines.length > 0 && lines[lines.length - 1].trim() == "")
        lines.pop();
      let minIndent = 1000;
      lines.forEach((l) => {
        const indent = l.match(/^\s*/)[0].length;
        if (indent != l.length && indent < minIndent) minIndent = indent;
      });
      code.innerHTML = Prism.highlight(
        lines.map((l) => l.substring(minIndent)).join("\n"),
        Prism.languages.macaulay2
      );
    }
  if (markdownBody)
    el.querySelectorAll("[data-m2web-tutorial-math]").forEach(autoRender);
  else autoRender(el);
  // add accordions
  const accs = Array.from(el.querySelectorAll(".accordion"));
  for (const acc of accs) {
    addAccordionButton(acc as HTMLElement);
  }

  const lessons = el.querySelectorAll("section:not(section section)");

  // Only direct children of a lesson delimit its successive reveal stages.
  for (const lesson of lessons) {
    for (const hr of lessonBreaks(lesson)) {
      hr.onclick = function () {
        setTutorialBreakClosed(hr, !hr.classList.contains("closed"));
      };
      hr.classList.add("separator");
    }
  }

  // run scripts
  el.querySelectorAll("script").forEach((script) => {
    const clone = document.createElement("script");
    for (const attr of Array.from(script.attributes)) {
      clone.setAttribute(attr.name, attr.value);
    }
    clone.text = script.innerHTML;
    script.parentNode?.replaceChild(clone, script);
  });

  const tutorial: Tutorial = {
    body: el,
    lessons,
  };
  return tutorial;
};

const tutorials = {};

let lessonNr: number;
let tutorialIndex: string | null;

const currentTutorialLesson = function (): HTMLElement | null {
  const tutorial = tutorials[tutorialIndex];
  if (!tutorial) return null;
  return (
    (lessonNr > 0 ? tutorial.lessons[lessonNr - 1] : tutorial.body) || null
  );
};

const updateTutorialNav = function () {
  const prevBtn = document.getElementById("prevBtn") as HTMLButtonElement;
  const nextBtn = document.getElementById("nextBtn") as HTMLButtonElement;
  if (lessonNr > 1) {
    prevBtn.disabled = false;
    prevBtn.onclick = function () {
      document.location.hash =
        "tutorial-" + tutorialIndex + "-" + (lessonNr - 1);
    };
  } else {
    prevBtn.disabled = true;
    prevBtn.onclick = null;
  }
  if (lessonNr < tutorials[tutorialIndex].lessons.length) {
    nextBtn.disabled = false;
    nextBtn.onclick = function () {
      document.location.hash =
        "tutorial-" + tutorialIndex + "-" + (lessonNr + 1);
    };
  } else {
    nextBtn.disabled = true;
    nextBtn.onclick = null;
  }
  document.getElementById("lessonNr").innerHTML =
    tutorials[tutorialIndex].lessons.length == 0
      ? ""
      : " " + lessonNr + "/" + tutorials[tutorialIndex].lessons.length;
};

const uploadTutorial = function () {
  if (this.files.length == 0) return;
  const file = this.files[0];
  let fileName = file.name;
  console.log("tutorial " + fileName + " upload started");
  fileName = fileName.replace(/[^\w.]/g, "");
  const { convertMarkdown } = tutorialOptions;
  if (fileName.endsWith(".md") && !convertMarkdown) {
    showTutorialUploadDialog("Markdown upload requires the full interface.");
    return;
  }
  if (
    fileName.endsWith(".md") ||
    fileName.endsWith(".html") ||
    fileName.endsWith(".m2")
  ) {
    // we need to read it and possibly convert it to html
    const reader = new FileReader();
    reader.readAsText(file);
    reader.onload = function (event) {
      let txt = event.target.result as string;
      if (fileName.endsWith(".md")) {
        txt = convertMarkdown(txt);
        fileName = fileName.substring(0, fileName.length - 3) + ".html";
        const file1 = new File([txt], fileName);
        uploadTutorial1(file1, fileName);
      } else uploadTutorial1(file, fileName);
      if (fileName.endsWith(".m2")) {
        if (tutorialOptions.openInEditor)
          tutorialOptions.openInEditor(txt, fileName);
      } else {
        // open in tutorial tab
        fileName = fileName.substring(0, fileName.length - 5);
        const newTutorial = processTutorial(txt);
        tutorials[fileName] = newTutorial;
        if (tutorialIndex == fileName) tutorialIndex = null; // force reload
        if (tutorialOptions.useAccordion) {
          initAccordion(fileName);
          appendTutorialToAccordion(newTutorial, fileName);
        }
      }
    };
  } else uploadTutorial1(file, fileName);
};

const showTutorialUploadDialog = function (msg: string) {
  const dialog = document.getElementById("tutorialUploadDialog") as any;
  if (!dialog) {
    alert(msg);
    return;
  }
  const txt = document.getElementById("tutorialUploadDialogText");
  if (txt) txt.textContent = msg;
  if (dialog.showModal) {
    dialog.style.display = "";
    dialog.showModal();
  } else {
    alert(msg);
  }
};

const uploadTutorial1 = function (file, fileName) {
  // upload to server
  const req = new XMLHttpRequest();
  const formData = new FormData();
  formData.append("files[]", file);
  formData.append("tutorial", "true");
  req.onload = function () {
    if (req.status >= 200 && req.status < 300)
      showTutorialUploadDialog("Tutorial upload succeeded.");
    else
      showTutorialUploadDialog(
        req.responseText || "Tutorial upload failed. Please try again."
      );
  };
  req.onerror = function () {
    showTutorialUploadDialog("Tutorial upload failed due to a network error.");
  };
  req.open("POST", "/upload");
  req.send(formData);

  tutorialUploadInput.value = "";
  console.log("tutorial " + fileName + " uploaded");
};

const tutorialUploadInput = document.createElement("input");
tutorialUploadInput.setAttribute("type", "file");
tutorialUploadInput.setAttribute("multiple", "false");
tutorialUploadInput.addEventListener("change", uploadTutorial, false);

const loadTutorial = function (newTutorialIndex, newLessonNr) {
  if (!isValidTutorialIndex(newTutorialIndex)) {
    showTutorialError("Invalid tutorial name.");
    return;
  }
  if (tutorialOptions.useAccordion) initAccordion(newTutorialIndex); // reserve a slot in the accordion, for ordering purposes
  tutorials[newTutorialIndex] = { lessonNr: newLessonNr }; // reserve a slot in the list
  const xhr = new XMLHttpRequest();
  xhr.onload = function () {
    if (xhr.status != 200) {
      console.log("tutorial " + newTutorialIndex + " failed to load");
      delete tutorials[newTutorialIndex];
      showTutorialError(
        "Tutorial ‘" + newTutorialIndex + "’ could not be loaded."
      );
      return;
    }
    console.log("tutorial " + newTutorialIndex + " loaded");
    newLessonNr = tutorials[newTutorialIndex].lessonNr; // in case it was updated
    tutorials[newTutorialIndex] = processTutorial(xhr.responseText);
    if (tutorialOptions.useAccordion)
      appendTutorialToAccordion(tutorials[newTutorialIndex], newTutorialIndex);
    showTutorialError("");
    if (newLessonNr) renderLesson(newTutorialIndex, newLessonNr);
  };
  xhr.open(
    "GET",
    "tutorials/" + encodeURIComponent(newTutorialIndex) + ".html",
    true
  );
  xhr.send(null);
};

const renderLessonMaybe = function (newTutorialIndex?, newLessonNr?) {
  if (newTutorialIndex === undefined)
    newTutorialIndex = tutorialIndex
      ? tutorialIndex
      : tutorialOptions.startingTutorials[0];
  if (!isValidTutorialIndex(newTutorialIndex))
    newTutorialIndex = tutorialOptions.startingTutorials[0];
  newLessonNr =
    newLessonNr === undefined
      ? newTutorialIndex === tutorialIndex
        ? lessonNr
        : 1
      : +newLessonNr;
  if (tutorialIndex !== newTutorialIndex || lessonNr !== newLessonNr) {
    if (!tutorials[newTutorialIndex])
      loadTutorial(newTutorialIndex, newLessonNr);
    else if (tutorials[newTutorialIndex].lessonNr !== undefined)
      // being loaded
      tutorials[newTutorialIndex].lessonNr = newLessonNr;
    else renderLesson(newTutorialIndex, newLessonNr);
  }
  return [newTutorialIndex, newLessonNr];
};

const renderLesson = function (newTutorialIndex, newLessonNr): void {
  const lessonDiv = document.getElementById("lesson");
  if (newTutorialIndex != tutorialIndex) {
    tutorialIndex = newTutorialIndex;
    lessonDiv.innerHTML = "";
    lessonDiv.appendChild(tutorials[tutorialIndex].body);
  }

  lessonNr = newLessonNr;
  if (lessonNr > tutorials[tutorialIndex].lessons.length)
    lessonNr = tutorials[tutorialIndex].lessons.length;
  else if (lessonNr < 1) lessonNr = 1;
  for (let i = 0; i < tutorials[tutorialIndex].lessons.length; i++)
    if (i + 1 == lessonNr)
      tutorials[tutorialIndex].lessons[i].classList.add("current-lesson");
    else tutorials[tutorialIndex].lessons[i].classList.remove("current-lesson");
  lessonDiv.scrollTop = 0;
  //tutorials[tutorialIndex].lessons[lessonNr-1].scrollIntoView();
  const lesson = currentTutorialLesson();
  if (lesson) {
    const breaks = lessonBreaks(lesson);
    const hr = breaks[0];
    if (hr) {
      hr.classList.remove("closed");
      hr.click();
    }
    if (tutorialOptions.unfold)
      breaks
        .filter((closedHr) => closedHr.classList.contains("closed"))
        .forEach((closedHr) => setTutorialBreakClosed(closedHr, false, false));
    // auto code
    const codes = Array.from(
      lesson.querySelectorAll("code[data-language=Macaulay2]:not(.clicked)")
    ) as HTMLElement[];
    for (const code of codes) {
      if (
        code.textContent.trimStart().startsWith("-- auto\n") || // TODO remove?
        code.classList.contains("autorun")
      )
        code.click();
    }
  }
  updateTutorialNav();
};

const startingTutorials = [
  "welcome",
  "basic",
  "groebner",
  "math",
  "interface",
  "sample",
];
// weird hard-coding of initial tutorials TODO better

const isValidTutorialIndex = function (index: string): boolean {
  return typeof index === "string" && /^[A-Za-z0-9_-]+$/.test(index);
};

const parseTutorialHash = function (
  hash: string,
  defaultTutorial = startingTutorials[0]
): TutorialRoute {
  const value = hash.replace(/^#/, "");
  const match = /^tutorial-([A-Za-z0-9_][A-Za-z0-9_-]*?)(?:-([1-9]\d*))?$/.exec(
    value
  );
  return match
    ? { tutorial: match[1], lesson: match[2] ? +match[2] : 1 }
    : { tutorial: defaultTutorial, lesson: 1 };
};

const showTutorialError = function (message: string) {
  const error = document.getElementById("tutorialError");
  if (!error) return;
  error.textContent = message;
  error.hidden = !message;
};

const initTutorials = function (options: TutorialOptions = {}) {
  tutorialOptions = {
    startingTutorials: options.startingTutorials || startingTutorials,
    useAccordion: options.useAccordion !== false,
    allowUpload: options.allowUpload !== false,
    standalone: options.standalone === true,
    unfold:
      options.unfold === true ||
      new URLSearchParams(window.location.search).has("unfold"),
    openInEditor: options.openInEditor,
    convertMarkdown: options.convertMarkdown,
  };
  tutorialIndex = null;
  lessonNr = 1;

  const tutorial = document.getElementById("tutorial");

  if (tutorialOptions.useAccordion)
    for (const tute of tutorialOptions.startingTutorials) loadTutorial(tute, 0); // zero means don't render
  const loadTutorialBtn = document.getElementById("loadTutorialBtn");
  if (loadTutorialBtn && tutorialOptions.allowUpload)
    loadTutorialBtn.onclick = function () {
      tutorialUploadInput.click();
    };

  document.getElementById("runAllTute").onclick = function () {
    const lesson = currentTutorialLesson();
    if (lesson)
      Array.from(lesson.getElementsByTagName("code")).forEach((code) =>
        (code as HTMLElement).click()
      );
  };

  const fullscreenBtn = document.getElementById("fullscreenTute");
  if (fullscreenBtn)
    fullscreenBtn.onclick = function () {
      if (document.fullscreenElement !== tutorial) tutorial.requestFullscreen();
      else document.exitFullscreen();
    };

  document.addEventListener("keydown", function (e: KeyboardEvent) {
    if (!tutorialOptions.standalone && document.fullscreenElement !== tutorial)
      return;
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable)
    )
      return;

    if (e.key === "ArrowLeft") {
      const lesson = currentTutorialLesson();
      const unfoldedBreaks = lesson
        ? lessonBreaks(lesson).filter(
            (hr) =>
              hr.classList.contains("separator") &&
              !hr.classList.contains("closed")
          )
        : [];
      const lastUnfoldedBreak = unfoldedBreaks[unfoldedBreaks.length - 1] as
        | HTMLElement
        | undefined;
      if (lastUnfoldedBreak) {
        e.preventDefault();
        lastUnfoldedBreak.click();
        return;
      }
      const prevBtn = document.getElementById("prevBtn") as HTMLButtonElement;
      if (prevBtn && !prevBtn.disabled) {
        e.preventDefault();
        prevBtn.click();
      }
    } else if (e.key === "ArrowRight") {
      const lesson = currentTutorialLesson();
      const firstClosedBreak = lessonBreaks(lesson).find(
        (hr) =>
          hr.classList.contains("separator") && hr.classList.contains("closed")
      );
      if (firstClosedBreak) {
        e.preventDefault();
        firstClosedBreak.click();
        return;
      }
      const nextBtn = document.getElementById("nextBtn") as HTMLButtonElement;
      if (nextBtn && !nextBtn.disabled) {
        e.preventDefault();
        nextBtn.click();
      }
    }
  });
};

const removeTutorial = function (index) {
  return function (e) {
    e.stopPropagation();
    e.currentTarget.parentElement.parentElement.remove();
    delete tutorials[index];
    if (tutorialIndex == index) {
      tutorialIndex = null;
      lessonNr = 1;
    }
  };
};

export {
  initTutorials,
  renderLessonMaybe,
  removeTutorial,
  Tutorial,
  TutorialOptions,
  TutorialRoute,
  processTutorialOutput,
  parseTutorialHash,
  isValidTutorialIndex,
};
