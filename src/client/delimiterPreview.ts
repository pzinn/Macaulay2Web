import type { ClosingDelimiterMatch } from "./editor";
import { transientMarkerDuration } from "./htmlTools";

export const setupDelimiterPreview = function (
  editor: HTMLElement,
  preview: HTMLElement
) {
  let active: { marker: HTMLElement; align: () => void } | undefined;
  let timer: number | undefined;

  const isAboveEditor = function (opening: HTMLElement) {
    if (!editor.contains(opening)) return false;
    const viewport = editor.getBoundingClientRect();
    return (
      viewport.height > 0 &&
      opening.getBoundingClientRect().bottom < viewport.top + editor.clientTop
    );
  };

  const hide = function () {
    if (!active) return;
    window.clearTimeout(timer);
    preview.hidden = true;
    active = undefined;
  };

  editor.addEventListener("scroll", () => {
    if (!active) return;
    if (!isAboveEditor(active.marker)) hide();
    else active.align();
  });
  editor.addEventListener("blur", hide);
  editor.addEventListener("pointerdown", hide);

  return function (match?: ClosingDelimiterMatch) {
    hide();
    if (!match || !isAboveEditor(match.marker)) return;

    const { openingPos } = match;
    const text = editor.textContent;
    const start = text.lastIndexOf("\n", openingPos - 1) + 1;
    const end = text.indexOf("\n", openingPos);
    const line = text.slice(0, start).split("\n").length;
    const label = document.createElement("span");
    label.className = "delimiter-preview-line";
    label.textContent = `Line ${line}`;
    const viewport = document.createElement("span");
    viewport.className = "delimiter-preview-viewport";
    const code = document.createElement("span");
    code.className = "delimiter-preview-code";
    const delimiter = document.createElement("mark");
    delimiter.textContent = text[openingPos];
    code.append(
      text.slice(start, openingPos),
      delimiter,
      text.slice(openingPos + 1, end < 0 ? text.length : end)
    );
    viewport.append(code);

    const align = function () {
      const origin = code.getBoundingClientRect().left;
      const brace = delimiter.getBoundingClientRect();
      const width = viewport.getBoundingClientRect().width;
      // Follow the editor's horizontal scroll unless it would clip the brace.
      const shift = Math.min(
        brace.left - origin,
        Math.max(editor.scrollLeft, brace.right - origin - width)
      );
      code.style.transform = `translateX(${-shift}px)`;
    };

    preview.style.right = `${editor.offsetWidth - editor.clientWidth}px`;
    preview.style.fontVariantLigatures = editor.style.fontVariantLigatures;
    preview.replaceChildren(viewport, label);
    preview.hidden = false;
    active = { marker: match.marker, align };
    align();
    timer = window.setTimeout(hide, transientMarkerDuration);
  };
};
