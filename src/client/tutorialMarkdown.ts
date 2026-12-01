import MarkdownIt from "markdown-it";
import { useMarkdownMath } from "./markdownMath";

const createTutorialParser = () => {
  const markdown = new MarkdownIt({ html: false, linkify: true }).use(
    useMarkdownMath
  );
  const escape = markdown.utils.escapeHtml;

  // Keep runnable blocks at the lesson level so their output can appear beside them.
  const renderFence = markdown.renderer.rules.fence;
  markdown.renderer.rules.fence = (tokens, i, options, env, renderer) => {
    const token = tokens[i];
    const language = token.info.trim().split(/\s+/, 1)[0].toLowerCase();
    if (["", "m2", "macaulay2"].includes(language))
      return (
        '<code class="block" data-language="Macaulay2">' +
        escape(token.content) +
        "</code>\n"
      );
    token.attrSet("data-language", "text");
    return renderFence(tokens, i, options, env, renderer);
  };
  markdown.renderer.rules.code_block = (tokens, i) =>
    '<pre><code data-language="text">' +
    escape(tokens[i].content) +
    "</code></pre>\n";

  // Save the source with its delimiters and typeset it when the tutorial is opened.
  markdown.renderer.rules.math = (tokens, i) => {
    const token = tokens[i];
    const source = escape(token.markup + token.content + token.meta.right);
    const tag = token.block ? "div" : "span";
    return "<" + tag + " data-m2web-tutorial-math>" + source + "</" + tag + ">";
  };
  return markdown;
};

export const convertTutorialMarkdown = (source: string): string => {
  const parsed = document.createElement("template");
  parsed.innerHTML = createTutorialParser().render(source);

  const body = document.createElement("div");
  body.setAttribute("data-m2web-markdown-tutorial", "");
  let parent: HTMLElement = body;
  let foundTitle = false;
  for (const node of Array.from(parsed.content.childNodes)) {
    if (node instanceof HTMLElement && node.tagName === "H2") {
      parent = document.createElement("section");
      body.appendChild(parent);
      const heading = document.createElement("header");
      heading.appendChild(node);
      parent.appendChild(heading);
    } else if (
      node instanceof HTMLElement &&
      node.tagName === "H1" &&
      !foundTitle
    ) {
      foundTitle = true;
      const heading = document.createElement("header");
      heading.appendChild(node);
      parent.appendChild(heading);
    } else {
      parent.appendChild(node);
    }
  }
  return (
    "<!DOCTYPE html>\n<html><body>\n" + body.outerHTML + "\n</body></html>\n"
  );
};
