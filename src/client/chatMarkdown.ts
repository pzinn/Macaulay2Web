import MarkdownIt from "markdown-it";
import katex from "../../KaTeX/katex";
import { Chat, ChatImage, chatImageBytes } from "../common/chatClass";
import { katexMacros } from "./autoRender";
import { useMarkdownMath } from "./markdownMath";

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

markdown.use(useMarkdownMath);

markdown.renderer.rules.math = (tokens, i, _options, env) => {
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
