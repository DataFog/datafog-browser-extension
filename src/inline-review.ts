import { InlineControls } from "./inline-controls";
import {
  InlineHighlights,
  captureCaret,
  composerSelection,
} from "./inline-highlights";
import { comparisonTooltip } from "./inline-tooltip";
import type { MaskAction } from "./mask-controls";
import type {
  ErrorResponse,
  KeepPlace,
  RedactEdit,
  Request,
  ReviewItem,
  ScanResponse,
} from "./messages";

interface Draft {
  editor: HTMLElement;
  text: string;
  items: ReviewItem[];
  previewId?: string;
  phrases: string[];
  maskOnly: boolean;
  policyVersion?: string;
}

interface Hooks {
  current(): Draft | undefined;
  begin(): void;
  end(): void;
  rescan(error?: string): Promise<void>;
  preview(
    request: Extract<Request, { type: "scan" | "select" }>,
  ): Promise<ScanResponse | ErrorResponse>;
  nextSeq(): number;
  commit(review: InlineCommit): Promise<readonly RedactEdit[] | undefined>;
  undo(): void;
  flag(phrases: string[]): void;
}

export interface InlineCommit {
  previewId: string;
  items: ReviewItem[];
  phrases: string[];
  manual: boolean;
}

type Occurrence = ReviewItem & KeepPlace;
interface Session {
  draft: Draft;
  items: Occurrence[];
  choices: MaskAction[];
  decided: Set<number>;
  index: number;
  id: string;
  manual?: KeepPlace;
  flagged: boolean;
  changed: boolean;
  pending: boolean;
  applying: boolean;
  restore?: (edits: readonly RedactEdit[]) => void;
}

function valid(text: string, items: ReviewItem[]): items is Occurrence[] {
  return items.every(
    ({ start, end, original }, i) =>
      start !== undefined &&
      end !== undefined &&
      start >= (i ? items[i - 1].end! : 0) &&
      end > start &&
      end <= text.length &&
      text.slice(start, end) === original,
  );
}
function mode(item: ReviewItem): MaskAction {
  return item.kept ? "keep" : (item.action ?? "replace");
}
function samePlace(a: KeepPlace, b: KeepPlace) {
  return a.start === b.start && a.end === b.end;
}

/** Decisions are local to this draft. Only the vault can issue the preview used for Apply. */
export class InlineReview {
  private readonly highlights = new InlineHighlights((index) =>
    this.start(index),
  );
  private readonly controls = new InlineControls({
    selection: () => this.startManual(),
    choose: (choice) => this.choose(choice),
    move: (step) => this.move(step),
    exit: () => this.cancel(),
    apply: () => void this.apply(),
    flag: (on) => {
      if (this.session) this.session.flagged = on;
    },
    undo: () => {
      this.clear();
      this.hooks.undo();
    },
    tooltip: comparisonTooltip,
    activeRect: () => this.highlights.activeRect(),
  });
  private session?: Session;
  // Escape can consume a reservation. Remember a fresh start request while
  // the original choices are being reserved again for this same editor.
  private recovering?: { editor: HTMLElement; restart: boolean };
  private done = 0;
  private blur = false;
  shortcuts = true;
  constructor(private readonly hooks: Hooks) {}
  owns(target: EventTarget | null) {
    return this.controls.owns(target);
  }
  get active() {
    return !!this.session;
  }

  attach(editor: HTMLElement, box: Element, signal: AbortSignal) {
    this.clear();
    this.controls.attach(editor, box);
    const selection = () => {
      if (!this.active && !this.done) this.idle();
    };
    document.addEventListener("selectionchange", selection, { signal });
    editor.addEventListener("select", selection, { signal });
    const leave = (event: Event) => {
      if (
        !this.active ||
        this.controls.owns(event.target) ||
        !(event.target instanceof Node) ||
        box.contains(event.target)
      )
        return;
      this.cancel(false);
    };
    document.addEventListener("pointerdown", leave, { capture: true, signal });
    document.addEventListener("focusin", leave, { signal });
  }
  reposition() {
    this.highlights.reposition();
    this.controls.reposition();
  }
  clear() {
    if (this.active) this.hooks.end();
    this.session = undefined;
    this.recovering = undefined;
    window.clearTimeout(this.done);
    this.done = 0;
    this.highlights.clear();
    this.controls.render({ kind: "hidden" });
  }
  destroy() {
    this.clear();
    this.controls.destroy();
    this.highlights.destroy();
  }
  setBlur(on: boolean) {
    this.blur = on;
    this.sync();
  }
  sync() {
    if (this.active) return;
    const draft = this.hooks.current();
    if (!draft) {
      this.clear();
      return;
    }
    this.highlights.render(
      draft.editor,
      draft.text,
      draft.items,
      null,
      this.blur,
    );
    if (!this.done) this.idle();
  }
  private idle() {
    const draft = this.hooks.current();
    this.controls.render(
      draft
        ? {
            kind: "idle",
            selection: !!composerSelection(draft.editor, draft.text),
            shortcuts: this.shortcuts,
          }
        : { kind: "hidden" },
    );
  }

  private begin(draft: Draft, index: number, manual?: KeepPlace) {
    if (!valid(draft.text, draft.items)) return undefined;
    this.clear();
    const s: Session = {
      draft,
      index,
      manual,
      items: draft.items,
      choices: draft.items.map(mode),
      decided: new Set(),
      id: draft.previewId ?? "",
      flagged: false,
      changed: false,
      pending: false,
      applying: false,
      restore: captureCaret(draft.editor, draft.text),
    };
    this.session = s;
    this.hooks.begin();
    draft.editor.focus({ preventScroll: true });
    return s;
  }
  start(index = 0) {
    const current = this.session;
    if (current) {
      if (!current.applying && current.items[index]) {
        current.index = index;
        this.render(current);
      }
      return;
    }
    const draft = this.hooks.current();
    if (!draft?.items[index] || !draft.previewId) return;
    const s = this.begin(draft, index);
    if (s) this.render(s);
  }
  private startManual() {
    const draft = this.hooks.current();
    if (!draft || this.active) return;
    const range = composerSelection(draft.editor, draft.text);
    if (!range) return;
    const s = this.begin(draft, 0, range);
    if (!s) return;
    const phrase = draft.text.slice(range.start, range.end);
    const existing = s.items.findIndex((item) => samePlace(item, range));
    if (existing >= 0) this.manualReady(s, existing);
    else {
      draft.phrases = [...new Set([...draft.phrases, phrase])];
      // Reserve only the exact selected occurrence. Until the scan returns,
      // show its position and disable Apply rather than acting on other hits.
      s.items = [
        { ...range, original: phrase, entityType: "Manual", marker: "" },
      ];
      s.choices = [draft.maskOnly ? "redact" : "replace"];
      s.changed = true;
      s.pending = true;
      s.id = "";
      this.render(s);
      void this.loadManual(s, range);
    }
  }
  private async loadManual(s: Session, range: KeepPlace) {
    const response = await this.hooks.preview({
      type: "scan",
      text: s.draft.text,
      seq: this.hooks.nextSeq(),
      phrases: s.draft.phrases,
    });
    if (!this.accept(s, response)) return;
    const index = s.items.findIndex((item) => samePlace(item, range));
    if (index < 0) {
      this.cancel(
        true,
        "Couldn't match that exact selection. Select a whole phrase without overlapping other details.",
      );
      return;
    }
    s.pending = false;
    const staged = s.decided.has(0) ? s.choices[0] : undefined;
    s.decided.clear();
    if (staged) s.decided.add(index);
    this.manualReady(s, index, staged);
  }
  private manualReady(s: Session, index: number, staged?: MaskAction) {
    s.index = index;
    s.choices = s.items.map((_, i) =>
      i !== index
        ? "keep"
        : (staged ?? (s.draft.maskOnly ? "redact" : "replace")),
    );
    this.refresh(s);
  }
  private render(s: Session) {
    const { items, index, choices, draft } = s;
    const active = items[index];
    const manual = !!s.manual && samePlace(s.manual, active);
    this.highlights.render(
      draft.editor,
      draft.text,
      items.map((item, i) => ({
        start: item.start,
        end: item.end,
        preview: !s.decided.has(i)
          ? undefined
          : choices[i] === "keep"
            ? item.original
            : mode(item) === choices[i]
              ? item.marker
              : undefined,
      })),
      index,
      this.blur,
    );
    this.controls.render({
      kind: "active",
      index,
      total: items.length,
      entityType: manual ? "Manual" : active.entityType,
      action: choices[index],
      count: choices.filter((c) => c !== "keep").length,
      shortcuts: this.shortcuts,
      busy: s.applying,
      maskOnly: draft.maskOnly,
      manual,
      flagged: s.flagged,
      pending: s.pending,
    });
  }
  private move(step: number) {
    const s = this.session;
    if (!s || s.applying || !s.items.length) return;
    s.index = (s.index + step + s.items.length) % s.items.length;
    this.render(s);
  }
  private choose(choice: MaskAction) {
    const s = this.session;
    if (
      !s ||
      s.applying ||
      !s.items.length ||
      (choice === "replace" && s.draft.maskOnly)
    )
      return;
    s.choices[s.index] = choice;
    s.decided.add(s.index);
    if (s.index + 1 < s.items.length) s.index++;
    this.refresh(s);
  }
  /** Coalesce rapid keypresses. Each select consumes the previous reservation. */
  private refresh(s: Session) {
    if (!s.pending && s.items.some((item, i) => mode(item) !== s.choices[i])) {
      s.pending = true;
      s.changed = true;
      void this.select(s);
    }
    this.render(s);
  }
  private async select(s: Session) {
    const choices = s.choices.slice();
    const places = (choice: MaskAction) =>
      s.items.flatMap(({ start, end }, i) =>
        choices[i] === choice ? [{ start, end }] : [],
      );
    const result = await this.hooks.preview({
      type: "select",
      text: s.draft.text,
      seq: this.hooks.nextSeq(),
      previewId: s.id,
      phrases: s.draft.phrases,
      keep: places("keep"),
      redact: places("redact"),
    });
    const before = s.items;
    if (!this.accept(s, result)) return;
    if (
      s.items.length !== before.length ||
      s.items.some(
        (item, i) => !samePlace(item, before[i]) || mode(item) !== choices[i],
      )
    ) {
      this.cancel(
        true,
        "The preview changed. Review the refreshed details before applying.",
      );
      return;
    }
    s.pending = false;
    this.refresh(s);
  }
  private accept(s: Session, result: ScanResponse | ErrorResponse) {
    if (this.session !== s) return false;
    const items = "findings" in result ? result.findings : undefined;
    if (
      "error" in result ||
      !result.enabled ||
      !result.previewId ||
      !items ||
      !valid(s.draft.text, items) ||
      !!result.maskOnly !== s.draft.maskOnly ||
      (s.draft.policyVersion &&
        s.draft.policyVersion !== result.policyVersion) ||
      this.hooks.current()?.text !== s.draft.text
    ) {
      this.cancel(
        true,
        "Preview unavailable. Check the refreshed details before applying.",
      );
      return false;
    }
    s.id = result.previewId;
    s.items = items;
    return true;
  }
  private cancel(restore = true, error?: string) {
    const s = this.session;
    if (!s || s.applying) return;
    this.clear();
    if (restore) {
      s.draft.editor.focus({ preventScroll: true });
      s.restore?.([]);
    }
    if (!s.changed) {
      this.sync();
      return;
    }
    const recovery = { editor: s.draft.editor, restart: false };
    this.recovering = recovery;
    void this.hooks.rescan(error).then(() => {
      if (this.recovering !== recovery) return;
      this.recovering = undefined;
      if (recovery.restart && document.activeElement === recovery.editor)
        this.start();
    });
  }
  private async apply() {
    const s = this.session;
    if (!s || s.applying || s.pending || !s.items.length) return;
    if (this.hooks.current()?.text !== s.draft.text) {
      this.cancel();
      return;
    }
    const count = s.choices.filter((c) => c !== "keep").length;
    const flags =
      s.flagged && s.manual
        ? [s.draft.text.slice(s.manual.start, s.manual.end)]
        : [];
    s.applying = true;
    this.render(s);
    const edits = count
      ? await this.hooks.commit({
          previewId: s.id,
          items: s.items,
          phrases: s.draft.phrases,
          manual: !!s.manual,
        })
      : [];
    if (s !== this.session) return;
    this.clear();
    if (!edits) {
      void this.hooks.rescan(
        "Couldn't apply the preview. Check your draft and review again.",
      );
      return;
    }
    s.draft.editor.focus({ preventScroll: true });
    s.restore?.(edits);
    if (!count && s.changed) void this.hooks.rescan();
    if (flags.length) this.hooks.flag(flags);
    this.controls.render({
      kind: "done",
      protected: count,
      kept: s.items.length - count,
    });
    this.done = window.setTimeout(() => {
      this.done = 0;
      this.sync();
    }, 4500);
    this.sync();
  }

  key(event: KeyboardEvent): boolean {
    if (
      event.isComposing ||
      event.defaultPrevented ||
      event.keyCode === 229 ||
      event.getModifierState?.("AltGraph")
    )
      return false;
    const { key, ctrlKey, shiftKey, metaKey, altKey, repeat } = event;
    if (!this.active) {
      if (this.recovering?.restart) {
        if (key === "Escape") {
          this.recovering.restart = false;
          return true;
        }
        if (key === "Enter" && !shiftKey) return true;
      }
      if (
        !this.shortcuts ||
        !ctrlKey ||
        !shiftKey ||
        altKey ||
        metaKey ||
        key !== " "
      )
        return false;
      if (this.recovering) {
        if (!repeat) this.recovering.restart = true;
        return true;
      }
      const draft = this.hooks.current();
      if (!draft) return false;
      if (!repeat) {
        if (composerSelection(draft.editor, draft.text)) this.startManual();
        else this.start();
      }
      return this.active;
    }
    if (ctrlKey || metaKey || altKey || (shiftKey && key !== "Tab"))
      return false;
    if (!this.shortcuts) return key === "Enter";
    if (key === "Escape") this.cancel();
    else if (key === "Enter") {
      if (!repeat) void this.apply();
    } else if (key === "Tab") this.move(shiftKey ? -1 : 1);
    else if (
      key === " " ||
      key.toLowerCase() === "m" ||
      key.toLowerCase() === "r"
    ) {
      if (!repeat)
        this.choose(
          key === " "
            ? "keep"
            : key.toLowerCase() === "m"
              ? "replace"
              : "redact",
        );
    } else return false;
    return true;
  }
}
