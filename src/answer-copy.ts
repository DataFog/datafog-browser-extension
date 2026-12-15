/** Rebuild a restored answer for the clipboard, keeping its formatting. */
import type { RestoredValue } from "./messages";

export interface AnswerCopy {
  /** Markdown, matching what the providers' own Copy buttons write. */
  text: string;
  /** Plain semantic HTML for rich editors such as email and documents. */
  html: string;
}

const MARKERS = /\[\[[A-Z0-9_]+\]\]/g;

// Controls, media and extension-owned nodes never belong in a copied answer.
const DROPPED = [
  "script",
  "style",
  "link",
  "meta",
  "template",
  "iframe",
  "object",
  "embed",
  "source",
  "canvas",
  "svg",
  "button",
  "input",
  "select",
  "textarea",
  "datafog-original",
  "datafog-answer-control",
  "datafog-badge",
].join(",");

const ATTRIBUTES: Record<string, readonly string[]> = {
  a: ["href"],
  ol: ["start"],
  td: ["colspan", "rowspan"],
  th: ["colspan", "rowspan"],
  img: ["alt"],
};

const BLOCKS = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "br",
  "dd",
  "details",
  "div",
  "dl",
  "dt",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "li",
  "main",
  "ol",
  "p",
  "pre",
  "section",
  "summary",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "ul",
]);

/**
 * Collapse runs of blank lines and trim the result.
 *
 * @param text Markdown that may contain extra blank lines.
 * @returns The tidied Markdown.
 */
function tidy(text: string): string {
  return text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Whether a node starts or ends a block, so whitespace beside it is layout.
 *
 * @param node A sibling of a whitespace-only text node.
 * @returns True when the node is missing or a block element.
 */
function edge(node: Node | null): boolean {
  return !node || (node instanceof Element && BLOCKS.has(node.localName));
}

/**
 * Wrap inline content in Markdown emphasis, keeping outer spaces outside.
 *
 * @param inner The serialized content.
 * @param mark The emphasis delimiter.
 * @returns The wrapped content, or the spaces alone when it is empty.
 */
function emphasize(inner: string, mark: string): string {
  const body = inner.trim();
  if (!body) return inner;
  const lead = inner.match(/^\s*/)![0];
  const trail = inner.match(/\s*$/)![0];
  return `${lead}${mark}${body}${mark}${trail}`;
}

/**
 * Serialize inline code with a fence longer than any backtick run inside.
 *
 * @param code The code's text.
 * @returns The Markdown code span.
 */
function codeSpan(code: string): string {
  const longest = Math.max(
    0,
    ...Array.from(code.matchAll(/`+/g), (run) => run[0].length),
  );
  const fence = "`".repeat(longest + 1);
  const pad = code.startsWith("`") || code.endsWith("`") ? " " : "";
  return `${fence}${pad}${code}${pad}${fence}`;
}

/**
 * Serialize a code block, ignoring the provider's language label and buttons.
 *
 * @param pre The pre element.
 * @returns The fenced Markdown block.
 */
function codeBlock(pre: Element): string {
  const code = pre.querySelector("code") ?? pre;
  const text = (code.textContent ?? "").replace(/\n$/, "");
  const language = /(?:^|\s)language-([\w+#-]+)/.exec(code.className)?.[1];
  const longest = Math.max(
    2,
    ...Array.from(text.matchAll(/`+/g), (run) => run[0].length),
  );
  const fence = "`".repeat(longest + 1);
  return `\n\n${fence}${language ?? ""}\n${text}\n${fence}\n\n`;
}

/**
 * Serialize a list, indenting each item's continuation lines.
 *
 * @param element The ul or ol element.
 * @returns The Markdown list.
 */
function list(element: Element): string {
  const ordered = element.localName === "ol";
  let number = Number(element.getAttribute("start")) || 1;
  const items = Array.from(element.children).filter(
    (child) => child.localName === "li",
  );
  const lines = items.map((item) => {
    const marker = ordered ? `${number++}. ` : "- ";
    // Keep items tight. A nested list follows its parent line directly.
    const body = tidy(children(item)).replace(/\n{2,}/g, "\n");
    const indent = " ".repeat(marker.length);
    return marker + body.replace(/\n(?=.)/g, `\n${indent}`);
  });
  return `\n\n${lines.join("\n")}\n\n`;
}

/**
 * Serialize a table as a GitHub-flavored Markdown pipe table, padded so its
 * columns line up in a plain text editor.
 *
 * @param element The table element.
 * @returns The Markdown table, or nothing for an empty table.
 */
function table(element: Element): string {
  const rows = Array.from(element.querySelectorAll("tr"))
    .filter((row) => row.closest("table") === element)
    .map((row) =>
      Array.from(row.children)
        .filter((cell) => cell.localName === "td" || cell.localName === "th")
        .map((cell) =>
          tidy(children(cell))
            .replace(/\s*\n\s*/g, " ")
            .replace(/\|/g, "\\|"),
        ),
    )
    .filter((row) => row.length);
  if (!rows.length) return "";
  const columns = Math.max(...rows.map((row) => row.length));
  // A separator needs at least three dashes
  const widths = Array.from({ length: columns }, (_, index) =>
    Math.max(3, ...rows.map((row) => (row[index] ?? "").length)),
  );
  const line = (row: string[]) =>
    `| ${widths.map((width, index) => (row[index] ?? "").padEnd(width)).join(" | ")} |`;
  const [head, ...body] = rows;
  return `\n\n${[
    line(head),
    line(widths.map((width) => "-".repeat(width))),
    ...body.map(line),
  ].join("\n")}\n\n`;
}

/**
 * Keep only links that are safe to paste elsewhere.
 *
 * @param href A link's href attribute.
 * @returns The href when it is a web or email link, otherwise null.
 */
function safeHref(href: string | null): string | null {
  return href && /^(?:https?:|mailto:)/i.test(href) ? href : null;
}

/**
 * Serialize a node's children.
 *
 * @param node The parent node.
 * @returns The children's Markdown, concatenated.
 */
function children(node: Node): string {
  return Array.from(node.childNodes, markdown).join("");
}

/**
 * Serialize one node of a rendered answer as Markdown.
 *
 * @param node The node to serialize.
 * @returns Its Markdown.
 */
function markdown(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.nodeValue ?? "";
    if (!text.trim())
      return edge(node.previousSibling) || edge(node.nextSibling) ? "" : " ";
    return text.replace(/\s+/g, " ");
  }
  if (!(node instanceof Element)) return "";
  const tag = node.localName;
  const heading = /^h([1-6])$/.exec(tag);
  if (heading)
    return `\n\n${"#".repeat(Number(heading[1]))} ${children(node).trim()}\n\n`;
  switch (tag) {
    case "br":
      return "\n";
    case "hr":
      return "\n\n---\n\n";
    case "p":
      return `\n\n${children(node).trim()}\n\n`;
    case "strong":
    case "b":
      return emphasize(children(node), "**");
    case "em":
    case "i":
      return emphasize(children(node), "*");
    case "del":
    case "s":
      return emphasize(children(node), "~~");
    case "code":
      return codeSpan(node.textContent ?? "");
    case "pre":
      return codeBlock(node);
    case "a": {
      const text = children(node);
      const href = safeHref(node.getAttribute("href"));
      return href && text.trim() && text.trim() !== href
        ? `[${text.trim()}](${href})`
        : text;
    }
    case "blockquote":
      return `\n\n${tidy(children(node))
        .split("\n")
        .map((line) => (line ? `> ${line}` : ">"))
        .join("\n")}\n\n`;
    case "ul":
    case "ol":
      return list(node);
    case "table":
      return table(node);
    case "img":
      return node.getAttribute("alt") ?? "";
    default:
      return BLOCKS.has(tag) ? `\n\n${children(node)}\n\n` : children(node);
  }
}

/**
 * Replace restored markers in text nodes, and unwrap any formatted as code.
 *
 * @param root The detached answer copy.
 * @param values Each restored marker's original.
 */
function restore(root: Element, values: ReadonlyMap<string, string>): void {
  // An AI often formats a lone placeholder as code. Its original isn't code.
  for (const code of root.querySelectorAll("code"))
    if (!code.closest("pre") && values.has((code.textContent ?? "").trim()))
      code.replaceWith(...code.childNodes);
  const swap = (text: string) =>
    text.replace(MARKERS, (marker) => values.get(marker) ?? marker);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Node[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    nodes.push(node);
  for (const node of nodes) node.nodeValue = swap(node.nodeValue ?? "");
  // A link such as mailto:[[EMAIL_A]] should point at the original too.
  for (const element of root.querySelectorAll("a[href], img[alt]"))
    for (const name of ["href", "alt"]) {
      const value = element.getAttribute(name);
      if (value !== null) element.setAttribute(name, swap(value));
    }
}

/**
 * Keep only attributes that carry meaning outside the provider's page.
 *
 * @param root The detached answer copy.
 */
function strip(root: Element): void {
  for (const element of [root, ...root.querySelectorAll("*")]) {
    const allowed = ATTRIBUTES[element.localName] ?? [];
    for (const attribute of Array.from(element.attributes))
      if (!allowed.includes(attribute.name))
        element.removeAttribute(attribute.name);
    if (element.hasAttribute("href") && !safeHref(element.getAttribute("href")))
      element.removeAttribute("href");
  }
}

/**
 * Build the clipboard copy of a restored answer from its rendered page.
 *
 * @param answer The provider's answer element.
 * @param restored Each restored marker's original.
 * @returns Markdown and HTML with originals, or null when a marker spans
 *   several text nodes and can't be restored in place.
 */
export function answerCopy(
  answer: HTMLElement,
  restored: readonly RestoredValue[],
): AnswerCopy | null {
  const values = new Map(restored.map((item) => [item.marker, item.original]));
  const clone = answer.cloneNode(true);
  if (!(clone instanceof HTMLElement)) return null;
  for (const dropped of clone.querySelectorAll(DROPPED)) dropped.remove();
  restore(clone, values);
  // A marker split by the provider's markup would stay a placeholder.
  for (const marker of (clone.textContent ?? "").match(MARKERS) ?? [])
    if (values.has(marker)) return null;
  const text = tidy(markdown(clone));
  strip(clone);
  return { text, html: clone.innerHTML };
}
