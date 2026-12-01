import MarkdownIt from "markdown-it";
import katex from "../../KaTeX/katex";
import { Chat, ChatImage, chatImageBytes } from "../common/chatClass";
import { delimiters, findEndOfMath, katexMacros } from "./autoRender";

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true });
markdown.disable("image"); // Images come from validated attachments.
markdown.validateLink = (href) => {
  try {
    const { protocol } = new URL(href, "https://m2web.invalid/");
    return ["https:", "http:", "mailto:"].includes(protocol);
  } catch {
    return false;
  }
};

const maxMathLength = 8192;
markdown.inline.ruler.before("escape", "chat_math", (state, silent) => {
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
    const token = state.push("chat_math", "", 0);
    token.content = state.src.slice(contentStart, end);
    token.meta = { display: delimiter.display };
  }
  state.pos = end + delimiter.right.length;
  return true;
});

markdown.block.ruler.before(
  "fence",
  "chat_math_block",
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
    const token = state.push("chat_math", "", 0);
    token.block = true;
    token.content = source.slice(delimiter.left.length, end);
    token.meta = { display: true };
    return true;
  },
  { alt: ["paragraph", "reference", "blockquote", "list"] }
);

markdown.renderer.rules.chat_math = (tokens, i, _options, env) => {
  const token = tokens[i];
  return katex.renderToString("\\displaystyle " + token.content, {
    displayMode: token.meta.display === true,
    fleqn: true,
    macros: env.macros as typeof katexMacros,
    strict: false,
    throwOnError: false,
    maxExpand: 1000,
    maxSize: 30,
    trust: (context) =>
      (context.command === "\\href" || context.command === "\\url") &&
      markdown.validateLink(context.url),
  });
};

const renderFence = markdown.renderer.rules.fence;
markdown.renderer.rules.fence = (tokens, i, options, env, renderer) => {
  const token = tokens[i];
  const language = token.info.trim().split(/\s+/, 1)[0].toLowerCase();
  token.attrSet(
    "data-language",
    ["", "m2", "macaulay2"].includes(language) ? "Macaulay2" : "text"
  );
  return renderFence(tokens, i, options, env, renderer);
};

const blockTags = new Set(["DIV", "P", "PRE", "LI", "OL", "UL", "BLOCKQUOTE"]);
const ignoredTags = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT"]);

// Read only text, line breaks and approved image data. Source DOM nodes are never reused.
const readChatContent = (root: ParentNode, legacy = false) => {
  let text = "";
  const images: ChatImage[] = [];
  const lineBreak = () => {
    if (text && !text.endsWith("\n")) text += "\n";
  };
  const read = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      text += node.textContent;
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      if (ignoredTags.has(el.tagName)) return;
      if (el.tagName === "IMG") {
        const src = el.getAttribute("src");
        if (src && chatImageBytes(src) !== null)
          images.push({
            src,
            alt: (el.getAttribute("alt") || "").slice(0, 256),
          });
        return;
      }
      if (el.tagName === "BR") {
        text += "\n";
        return;
      }
      if (legacy && el.tagName === "A") {
        const href = el.getAttribute("href");
        if (href && markdown.validateLink(href)) {
          const label = (el.textContent || href).replace(/[\\[\]]/g, "\\$&");
          text += "[" + label + "](<" + markdown.normalizeLink(href) + ">)";
          return;
        }
      }
      const block = blockTags.has(el.tagName);
      if (block) lineBreak();
      if (legacy && el.tagName === "LI") text += "- ";
      el.childNodes.forEach(read);
      if (block) lineBreak();
    }
  };
  root.childNodes.forEach(read);
  return { text: text.replace(/\u00a0/g, " "), images };
};

const renderChatContent = (target: HTMLElement, chat: Chat) => {
  if (typeof chat.plainText === "string") {
    target.textContent = chat.plainText;
    return;
  }
  let { markdown: text, images } = chat;
  if (typeof text !== "string") {
    const legacy = document.createElement("template");
    legacy.innerHTML = chat.message || "";
    ({ text, images } = readChatContent(legacy.content, true));
  }
  target.innerHTML = markdown.render(text, { macros: { ...katexMacros } });
  for (const attachment of Array.isArray(images) ? images : []) {
    if (!attachment || typeof attachment.src !== "string") continue;
    const { src, alt } = attachment;
    if (chatImageBytes(src) === null) continue;
    const image = document.createElement("img");
    image.src = src;
    image.alt = typeof alt === "string" ? alt.slice(0, 256) : "";
    image.className = "chat-inline-image";
    target.appendChild(image);
  }
};

export { readChatContent, renderChatContent };
