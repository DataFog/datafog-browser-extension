import { composerSelection, textRuns } from "./inline-selection";
export { captureCaret, composerSelection } from "./inline-selection";

/** Positions are UTF-16 offsets in the same draft that was sent for scanning. */
interface Highlight {
  start?: number;
  end?: number;
  /** Omit until a decision. The original value marks an explicit Keep. */
  preview?: string;
}

const styles = `
  :host { all: initial; pointer-events: none; }
  .viewport {
    position: fixed; z-index: 2147483645; overflow: hidden;
    pointer-events: none; user-select: none; scrollbar-width: none;
    /* Let the 2px highlight ring extend past either edge of a flush editor.
       Keep the opaque review background and text at the original bounds. */
    padding-inline: 2px; margin-left: -2px; background-clip: content-box;
  }
  .draft { position:relative; box-sizing: border-box; }
  span {
    background: #ff80331a; border-radius: 4px; box-shadow: 0 0 0 1px #ff80331a;
    -webkit-box-decoration-break: clone; box-decoration-break: clone;
  }
  .kept { background: none; box-shadow: none; border-bottom: 1px dashed currentColor; }
  .token {
    background: #ff80331e; color: color-mix(in srgb, currentColor 25%, #ff622b);
    font: 500 .84em/1.4 ui-monospace, monospace; border-radius: 16px;
    padding: 0 5px; overflow-wrap: anywhere;
  }
  [aria-current=true], .hover {
    box-shadow: 0 0 0 2px #ff7a1a; background: #ff803323;
  }
  .blur:not(.hover) { backdrop-filter: blur(3.4px); }
  .review .blur:not(.hover) { filter: blur(3.4px); backdrop-filter:none }
`;

/** Use the host editor's palette even if the extension has a different theme. */
function backgroundOf(composer: HTMLElement) {
  for (
    let node: HTMLElement | null = composer;
    node;
    node = node.parentElement
  ) {
    const color = getComputedStyle(node).backgroundColor;
    if (
      color &&
      color !== "transparent" &&
      !color.startsWith("rgba(") &&
      !color.includes("/")
    )
      return color;
  }
  return "Canvas";
}

/** Draw over the actual glyphs, including wrapped links and paragraph gaps. */
function nativeMarks(
  editor: HTMLElement,
  text: string,
  items: readonly Highlight[],
  blur: boolean,
) {
  const runs = textRuns(editor, text);
  const content = document.createDocumentFragment();
  const box = editor.getBoundingClientRect();
  const left = box.left + editor.clientLeft - editor.scrollLeft;
  const top = box.top + editor.clientTop - editor.scrollTop;
  const range = document.createRange();
  let first = 0;
  for (const [index, { start, end }] of items.entries()) {
    if (start === undefined || end === undefined || start >= end) continue;
    while (first < runs.length && runs[first].end <= start) first++;
    for (let i = first; i < runs.length && runs[i].start < end; i++) {
      const run = runs[i];
      range.setStart(run.node, Math.max(0, start - run.start));
      range.setEnd(run.node, Math.min(run.node.length, end - run.start));
      for (const rect of range.getClientRects()) {
        const span = document.createElement("span");
        span.dataset.index = String(index);
        if (blur) span.className = "blur";
        Object.assign(span.style, {
          position: "absolute",
          left: rect.left - left + "px",
          top: rect.top - top + "px",
          width: rect.width + "px",
          height: rect.height + "px",
        });
        content.append(span);
      }
    }
  }
  return content;
}

/** Split the draft once so each review step can update just the changed marks. */
function draftMarks(
  draft: HTMLElement,
  text: string,
  items: readonly Highlight[],
  paragraphs: boolean,
) {
  // Chromium includes two breaks in innerText between adjacent paragraphs.
  // Rich text editors often reset paragraph margins to a single line.
  const marks = [];
  const between = (value: string) =>
    paragraphs ? value.replace(/\n\n/g, "\n") : value;
  const content = document.createDocumentFragment();
  let cursor = 0;
  for (const [index, { start, end }] of items.entries()) {
    if (
      start === undefined ||
      end === undefined ||
      start < cursor ||
      end <= start ||
      end > text.length
    )
      continue;
    const span = document.createElement("span");
    span.dataset.index = String(index);
    marks.push({ index, start, end, span });
    content.append(between(text.slice(cursor, start)), span);
    cursor = end;
  }
  content.append(between(text.slice(cursor)));
  draft.replaceChildren(content);
  return marks;
}

/**
 * The composer always remains the only editable source of truth. When idle,
 * only translucent marks cover its text. Review draws the proposed draft in
 * a closed root so longer tokens can wrap without changing the page's model.
 */
export class InlineHighlights {
  private readonly host = document.createElement("datafog-highlights");
  private readonly viewport = document.createElement("div");
  private readonly draft = document.createElement("div");
  private readonly resize = new ResizeObserver(() => {
    this.measure?.();
    this.reposition();
  });
  private measure?: () => void;
  private text = "";
  private marks: ReturnType<typeof draftMarks> = [];
  private paragraphs = false;
  private listeners?: AbortController;
  private composer?: HTMLElement;
  private current?: HTMLElement;
  private hovered?: HTMLElement;
  private scrollTop = 0;

  constructor(private readonly onSelect: (index: number) => void) {
    const root = this.host.attachShadow({ mode: "closed" });
    this.host.setAttribute("aria-hidden", "true");
    const style = document.createElement("style");
    style.textContent = styles;
    this.viewport.className = "viewport";
    this.draft.className = "draft";
    this.viewport.addEventListener("scroll", () => this.hover(undefined));
    this.viewport.append(this.draft);
    root.append(style, this.viewport);
  }

  private attach(composer: HTMLElement) {
    this.clear();
    this.composer = composer;
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    this.resize.observe(composer);
    window.addEventListener("resize", () => this.reposition(), { signal });
    document.addEventListener("scroll", () => this.reposition(), {
      signal,
      capture: true,
    });
    composer.addEventListener(
      "click",
      (event) => {
        if (event.detail > 1 || composerSelection(composer, this.text)) return;
        const hit = this.at(event);
        if (!hit) return;
        event.preventDefault();
        this.onSelect(Number(hit.dataset.index));
      },
      { signal, capture: true },
    );
    // A token may wrap onto another line. Scroll the proposed draft on
    // its own, even when the underlying editor has no overflow at all.
    composer.addEventListener(
      "wheel",
      (event) => {
        if (
          !this.current ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          event.altKey ||
          event.defaultPrevented ||
          !event.deltaY
        )
          return;
        const scale =
          event.deltaMode === WheelEvent.DOM_DELTA_LINE
            ? 16
            : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
              ? this.viewport.clientHeight
              : 1;
        const before = this.viewport.scrollTop;
        this.viewport.scrollTop += scale * event.deltaY;
        if (this.viewport.scrollTop !== before) event.preventDefault();
      },
      { signal, passive: false },
    );
    composer.addEventListener(
      "pointermove",
      (event) => this.hover(this.at(event)),
      { signal },
    );
    composer.addEventListener("pointerleave", () => this.hover(undefined), {
      signal,
    });
  }

  render(
    composer: HTMLElement,
    text: string,
    items: readonly Highlight[],
    active: number | null,
    blur: boolean,
  ) {
    if (!items.length) return this.clear();
    if (composer !== this.composer) this.attach(composer);
    if (text !== this.text || active === null) this.marks = [];
    this.text = text;
    this.current = undefined;
    this.hover(undefined);
    this.viewport.classList.toggle("review", active !== null);
    this.measure = undefined;
    this.draft.style.minHeight = "";
    if (active === null && !(composer instanceof HTMLTextAreaElement)) {
      this.measure = () => {
        this.draft.style.minHeight = composer.scrollHeight + "px";
        this.draft.replaceChildren(nativeMarks(composer, text, items, blur));
      };
      this.measure();
      this.reposition();
      return;
    }
    const paragraphs = !!composer.querySelector("p");
    // Within a review, navigation and choices only affect a few spans.
    // Keep the rest of the draft in place unless a new scan changed its ranges.
    if (
      paragraphs !== this.paragraphs ||
      items.length !== this.marks.length ||
      items.some(
        ({ start, end }, i) =>
          start !== this.marks[i].start || end !== this.marks[i].end,
      )
    ) {
      this.paragraphs = paragraphs;
      this.marks = draftMarks(this.draft, text, items, paragraphs);
    }
    for (const { index, start, end, span } of this.marks) {
      const { preview } = items[index];
      const original = text.slice(start, end);
      const token = preview !== undefined && preview !== original;
      const value = preview ?? original;
      if (span.textContent !== value) span.textContent = value;
      const current = String(index === active);
      if (span.getAttribute("aria-current") !== current)
        span.setAttribute("aria-current", current);
      let classes = token ? "token" : preview === original ? "kept" : "";
      if (blur && index !== active && !token)
        classes = classes ? classes + " blur" : "blur";
      if (span.className !== classes) span.className = classes;
      if (index === active) this.current = span;
    }
    this.reposition();
    const rect = this.activeRect();
    if (rect) {
      const view = this.viewport.getBoundingClientRect();
      if (rect.top < view.top + 2 || rect.bottom > view.bottom - 2) {
        this.viewport.scrollTop +=
          rect.top - view.top - Math.max(0, (view.height - rect.height) / 2);
      }
    }
  }

  private hover(span?: HTMLElement) {
    if (this.hovered === span) return;
    this.hovered?.classList.remove("hover");
    this.hovered = span;
    span?.classList.add("hover");
  }

  // Keep pointer events on the editor so drag-select and normal editing work.
  private at({ clientX, clientY }: MouseEvent) {
    for (const span of this.draft.children) {
      for (const box of span.getClientRects()) {
        if (
          box.left <= clientX &&
          clientX <= box.right &&
          box.top <= clientY &&
          clientY <= box.bottom
        )
          return span instanceof HTMLElement ? span : undefined;
      }
    }
    return undefined;
  }

  activeRect() {
    return this.current?.getBoundingClientRect();
  }

  reposition() {
    const editor = this.composer;
    if (!editor) return;
    if (!editor.isConnected) return this.clear();
    const box = editor.getBoundingClientRect();
    const left = box.left + editor.clientLeft;
    const top = box.top + editor.clientTop;
    let y = top;
    let bottom = y + editor.clientHeight;
    // Some hosts scroll a wrapper instead of the editable element.
    for (
      let parent = editor.parentElement;
      parent && parent !== document.body;
      parent = parent.parentElement
    ) {
      if (getComputedStyle(parent).overflowY === "visible") continue;
      const inner = parent.getBoundingClientRect().top + parent.clientTop;
      y = Math.max(y, inner);
      bottom = Math.min(bottom, inner + parent.clientHeight);
    }
    const style = getComputedStyle(editor);
    const reviewing = !!this.current;
    Object.assign(this.viewport.style, {
      left: left + "px",
      top: y + "px",
      width: editor.clientWidth + "px",
      height: Math.max(0, bottom - y) + "px",
      colorScheme: style.colorScheme,
      color: reviewing ? style.color : "transparent",
      backgroundColor: reviewing ? backgroundOf(editor) : "transparent",
      borderRadius: style.borderRadius,
    });
    for (const key of [
      "fontFamily",
      "fontSize",
      "fontWeight",
      "fontStyle",
      "lineHeight",
      "letterSpacing",
      "wordSpacing",
      "padding",
      "tabSize",
      "textAlign",
      "textIndent",
      "direction",
      "overflowWrap",
      "wordBreak",
    ] as const)
      this.draft.style[key] = style[key];
    this.draft.style.whiteSpace =
      editor instanceof HTMLTextAreaElement ? style.whiteSpace : "pre-wrap";
    // Size the overlay before mounting it so reading the editor does not
    // force a second layout of every highlight at the default width.
    const offset = editor.scrollTop + y - top;
    if (!this.host.isConnected) document.documentElement.append(this.host);
    if (!reviewing || offset !== this.scrollTop)
      this.viewport.scrollTop = offset;
    this.scrollTop = offset;
    this.viewport.scrollLeft = editor.scrollLeft;
  }

  clear() {
    this.listeners?.abort();
    this.resize.disconnect();
    this.measure = undefined;
    this.scrollTop = 0;
    this.composer = undefined;
    this.listeners = undefined;
    this.hovered = undefined;
    this.current = undefined;
    this.text = "";
    this.marks = [];
    this.draft.style.minHeight = "";
    this.draft.replaceChildren();
    this.host.remove();
  }

  destroy() {
    this.clear();
  }
}
