import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setupDelimiterPreview } from "../delimiterPreview";
import { delimiterHandling } from "../editor";
import { getCaret, setCaret, transientMarkerDuration } from "../htmlTools";

const source = "-- first line\nf = {1, -- <b>example</b>\n  2\n}";

const setup = function (text = source) {
  document.body.innerHTML = `
    <div id="editorDiv" contenteditable="true"></div>
    <div id="editorDelimiterPreview" hidden></div>`;
  const editor = document.getElementById("editorDiv");
  const preview = document.getElementById("editorDelimiterPreview");
  const update = setupDelimiterPreview(editor, preview);
  editor.textContent = text;
  editor.scrollTop = 400;
  vi.spyOn(editor, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 100, 600, 300)
  );
  setCaret(editor, text.length);
  const match = delimiterHandling(editor);
  const openingRect = match && vi.spyOn(match.marker, "getBoundingClientRect");
  openingRect?.mockReturnValue(new DOMRect(0, 60, 0, 0));
  return { editor, preview, update, match, openingRect };
};

describe("delimiter preview", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("shows the opening line without changing the editor text, caret or scroll", () => {
    const { editor, preview, update, match } = setup();
    update(match);

    expect(preview.hidden).toBe(false);
    expect(preview.lastElementChild.textContent).toBe("Line 2");
    expect(preview.querySelector("mark").textContent).toBe("{");
    expect(preview.textContent).toContain("f = {1, -- <b>example</b>");
    expect(preview.querySelector("b")).toBeNull();
    expect(editor.textContent).toBe(source);
    expect(getCaret(editor)).toBe(source.length);
    expect(editor.scrollTop).toBe(400);
  });

  it("does not show a preview for a visible opener", () => {
    const { preview, update, match, openingRect } = setup();
    openingRect.mockReturnValue(new DOMRect(0, 120, 0, 0));
    update(match);
    expect(preview.hidden).toBe(true);
  });

  it("does not show a preview for a mismatched closer", () => {
    const { preview, update, match } = setup("f = {1,\n  2\n)");
    update(match);
    expect(preview.hidden).toBe(true);
  });

  it("dismisses the preview when the match scrolls into view", () => {
    const { editor, preview, update, match, openingRect } = setup();
    update(match);
    editor.dispatchEvent(new Event("scroll"));
    expect(preview.hidden).toBe(false);

    openingRect.mockReturnValue(new DOMRect(0, 120, 0, 0));
    editor.dispatchEvent(new Event("scroll"));
    expect(preview.hidden).toBe(true);
  });

  it.each([
    [40, 140, -40],
    [40, 260, -70],
    [140, 40, -40],
  ])(
    "aligns at scrollLeft %i when possible and keeps the opener at column %i visible",
    (scrollLeft, openerLeft, translation) => {
      const { editor, preview, update, match } = setup();
      update(match);
      const viewport = preview.firstElementChild as HTMLElement;
      const code = viewport.firstElementChild as HTMLElement;
      vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(
        new DOMRect(5, 60, 200, 20)
      );
      vi.spyOn(code, "getBoundingClientRect").mockReturnValue(
        new DOMRect(5, 60, 300, 20)
      );
      vi.spyOn(
        code.querySelector("mark"),
        "getBoundingClientRect"
      ).mockReturnValue(new DOMRect(5 + openerLeft, 60, 10, 20));

      editor.scrollLeft = scrollLeft;
      editor.dispatchEvent(new Event("scroll"));

      expect(code.style.transform).toBe(`translateX(${translation}px)`);
      expect(editor.scrollLeft).toBe(scrollLeft);
      expect(preview.hidden).toBe(false);
    }
  );

  it("dismisses the preview when the next edit has no matching opener", () => {
    const { editor, preview, update, match } = setup();
    update(match);
    editor.textContent = source + "\n";
    setCaret(editor, source.length + 1);
    update(delimiterHandling(editor));
    expect(preview.hidden).toBe(true);
  });

  it.each(["blur", "pointerdown"])("dismisses the preview on %s", (event) => {
    const { editor, preview, update, match } = setup();
    update(match);
    editor.dispatchEvent(new Event(event));
    expect(preview.hidden).toBe(true);
  });

  it("dismisses the preview when the inline highlight expires", () => {
    const { preview, update, match } = setup();
    update(match);
    vi.advanceTimersByTime(transientMarkerDuration - 1);
    expect(preview.hidden).toBe(false);
    vi.advanceTimersByTime(1);
    expect(preview.hidden).toBe(true);
    expect(match.marker.isConnected).toBe(false);
  });
});
