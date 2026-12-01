import { describe, expect, it } from "vitest";
import type { Chat } from "../../common/chatClass";
import { readChatContent, renderChatContent } from "../chatMarkdown";

const image = {
  src: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  alt: "Example",
};

const render = (content: Partial<Chat>) => {
  const target = document.createElement("div");
  renderChatContent(target, {
    type: "message",
    alias: "test",
    time: 0,
    ...content,
  });
  return target;
};

describe("chat Markdown", () => {
  const depthURL =
    "https://www.unimelb-macaulay2.cloud.edu.au/usr/share/doc/Macaulay2/Depth/html/_is__C__M.html";

  it("renders system notices as literal text", () => {
    const plainText = "Welcome Anonymous (user id GI2J9DmB) !";
    const target = render({
      plainText,
      markdown: String.raw`Welcome Anonymous \(user id GI2J9DmB\) !`,
    });
    expect(target.textContent).toBe(plainText);
    expect(target.childElementCount).toBe(0);
  });

  it("displays entities from generated Markdown as literal punctuation", () => {
    const target = render({ markdown: "&#40;x&#41; and &#91;y&#93;" });
    expect(target.querySelector(".katex")).toBeNull();
    expect(target.textContent.trim()).toBe("(x) and [y]");
  });

  it.each([depthURL, "[Depth documentation](" + depthURL + ")"])(
    "preserves the exact Depth documentation URL",
    (markdown) => {
      const target = render({ markdown });
      expect(target.querySelector("a")?.getAttribute("href")).toBe(depthURL);
    }
  );

  it("handles parentheses and query strings in link destinations", () => {
    const href = "https://example.org/notes_(m2)?x=a&y=b";
    const target = render({ markdown: "[notes](" + href + ")" });
    expect(target.querySelector("a")?.getAttribute("href")).toBe(href);
  });

  it("renders inline math inside emphasis without rewriting TeX", () => {
    const target = render({
      markdown: String.raw`**See $(x)_i + (y)_j$ and \(\QQ\).**`,
    });
    expect(target.querySelectorAll("strong .katex")).toHaveLength(2);
    expect(
      Array.from(
        target.querySelectorAll("annotation"),
        (node) => node.textContent
      )
    ).toEqual([
      String.raw`\displaystyle (x)_i + (y)_j`,
      String.raw`\displaystyle \QQ`,
    ]);
  });

  it.each([
    ["$$", "$$"],
    ["\\[", "\\]"],
  ])("renders multiline display math delimited by %s", (left, right) => {
    const target = render({
      markdown: ["Before", left, "x_i", "", "+ y_j", right, "After"].join("\n"),
    });
    expect(target.querySelectorAll(".katex-display")).toHaveLength(1);
    expect(target.textContent).toContain("After");
    expect(target.querySelector("annotation")?.textContent).toContain(
      "x_i\n\n+ y_j"
    );
  });

  it("leaves formulas literal inside code and distinguishes M2 and shell fences", () => {
    const target = render({
      markdown: [
        "Inline `$x_i$`",
        "",
        "```m2",
        "R = QQ[x]",
        "```",
        "",
        "```sh",
        "echo '$x_i$'",
        "```",
      ].join("\n"),
    });
    expect(target.querySelector(".katex")).toBeNull();
    expect(target.querySelector("p code")?.textContent).toBe("$x_i$");
    const [m2, shell] = target.querySelectorAll("pre code");
    expect(m2.getAttribute("data-language")).toBe("Macaulay2");
    expect(shell.getAttribute("data-language")).toBe("text");
    expect(shell.textContent).toBe("echo '$x_i$'\n");
  });

  it("preserves chat line breaks and supports standard tables", () => {
    const target = render({
      markdown: "_One_\nTwo\n\n| A | B |\n| --- | --- |\n| `x\\|y` | z |",
    });
    expect(target.querySelector("em")?.textContent).toBe("One");
    expect(target.querySelector("p br")).not.toBeNull();
    expect(target.querySelectorAll("thead th")).toHaveLength(2);
    expect(target.querySelector("td code")?.textContent).toBe("x|y");
  });

  it("keeps macro definitions within a message and restricts HTML commands", () => {
    const first = render({
      markdown: String.raw`$\gdef\chatTest{x}\chatTest$ and $\chatTest$`,
    });
    expect(first.querySelectorAll(".katex")).toHaveLength(2);
    const second = render({
      markdown: String.raw`$\chatTest$ and $\htmlClass{test-class}{x}$`,
    });
    expect(second.querySelector(".test-class")).toBeNull();
    expect(second.textContent).toContain("\\chatTest");
  });

  it("uses structured images and renders arbitrary Markdown HTML as text", () => {
    const target = render({
      message: "legacy fallback",
      markdown: "<b>literal</b> ![external](https://example.org/image.png)",
      images: [image, { src: "https://example.org/image.png", alt: "remote" }],
    });
    expect(target.querySelector("b")).toBeNull();
    expect(target.textContent).toContain("<b>literal</b>");
    expect(target.textContent).not.toContain("legacy fallback");
    expect(target.querySelectorAll("img")).toHaveLength(1);
    expect(target.querySelector("img")?.getAttribute("src")).toBe(image.src);
    expect(target.querySelector("img")?.alt).toBe("Example");
  });

  it("recovers text, line breaks and dropped images from legacy chat", () => {
    const target = render({
      message:
        "A &lt; B<div><b class='old'>**Second line**</b><br>Third</div>" +
        `<img src="${image.src}" alt="${image.alt}">` +
        '<img src="https://example.org/remote.png" alt="Remote">',
    });
    expect(target.textContent).toContain("A < B");
    expect(target.querySelector("strong")?.textContent).toBe("Second line");
    expect(target.querySelector(".old")).toBeNull();
    expect(target.querySelectorAll("br")).toHaveLength(2);
    expect(target.querySelectorAll("img")).toHaveLength(1);
  });

  it("keeps the label and destination of a link in legacy chat", () => {
    const target = render({ message: `<a href="${depthURL}">Depth docs</a>` });
    const link = target.querySelector("a");
    expect(link?.textContent).toBe("Depth docs");
    expect(link?.getAttribute("href")).toBe(depthURL);
  });

  it("extracts Markdown and attachments from the contenteditable composer", () => {
    const composer = document.createElement("div");
    composer.innerHTML =
      "Before<div><br></div><div>&lt;code&gt;</div>" +
      `<img src="${image.src}" alt="${image.alt}">`;
    expect(readChatContent(composer)).toEqual({
      text: "Before\n\n<code>\n",
      images: [image],
    });
  });
});
