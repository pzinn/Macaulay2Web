import type { MarkdownIt } from "markdown-it";
import { delimiters, findEndOfMath } from "./autoRender";

const maxMathLength = 8192;

export const useMarkdownMath = (markdown: MarkdownIt) => {
  markdown.inline.ruler.before("escape", "math", (state, silent) => {
    const start = state.pos;
    const delimiter = delimiters.find(({ left }) =>
      state.src.startsWith(left, start)
    );
    if (!delimiter) return false;

    const contentStart = start + delimiter.left.length;
    if (delimiter.left === "$" && /\s/.test(state.src.charAt(contentStart)))
      return false;
    const end = findEndOfMath(
      delimiter.right,
      state.src,
      contentStart,
      Math.min(state.posMax, start + maxMathLength)
    );
    if (end <= contentStart) return false;
    if (
      delimiter.left === "$" &&
      (/\s/.test(state.src.charAt(end - 1)) ||
        /\d/.test(state.src.charAt(end + 1)))
    )
      return false;

    if (!silent) {
      const token = state.push("math", "", 0);
      token.content = state.src.slice(contentStart, end);
      token.markup = delimiter.left;
      token.meta = { display: delimiter.display, right: delimiter.right };
    }
    state.pos = end + delimiter.right.length;
    return true;
  });

  markdown.block.ruler.before(
    "fence",
    "math_block",
    (state, startLine, endLine, silent) => {
      const start = state.bMarks[startLine] + state.tShift[startLine];
      const delimiter = delimiters.find(
        ({ left, display }) => display && state.src.startsWith(left, start)
      );
      if (!delimiter || state.sCount[startLine] - state.blkIndent >= 4)
        return false;

      let limit = startLine + 1;
      while (
        limit < endLine &&
        state.bMarks[limit] - start < maxMathLength &&
        (state.isEmpty(limit) || state.sCount[limit] >= state.blkIndent)
      )
        limit++;
      const source = state
        .getLines(startLine, limit, state.blkIndent, false)
        .trimStart();
      const end = findEndOfMath(
        delimiter.right,
        source,
        delimiter.left.length,
        Math.min(source.length, maxMathLength)
      );
      if (end < 0) return false;
      const after = end + delimiter.right.length;
      if (source.slice(after).split("\n", 1)[0].trim()) return false;
      if (silent) return true;

      state.line = startLine + source.slice(0, after).split("\n").length;
      const token = state.push("math", "", 0);
      token.block = true;
      token.content = source.slice(delimiter.left.length, end);
      token.markup = delimiter.left;
      token.meta = { display: true, right: delimiter.right };
      return true;
    },
    { alt: ["paragraph", "reference", "blockquote", "list"] }
  );
};
