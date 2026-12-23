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
  PreviewResponse,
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
  ): Promise<PreviewResponse | ErrorResponse>;
  nextSeq(): number;
  commit(review: InlineCommit): Promise<readonly RedactEdit[] | undefined>;
  undo(): void;
  flag(phrases: string[]): void;
}

export interface InlineCommit {
  /** Explicit Keep decisions. The vault also skips every undecided range. */
  kept: KeepPlace[];
  previewId: string;
  items: ReviewItem[];
  phrases: string[];
  manual: boolean;
}

type Occurrence = ReviewItem & KeepPlace;
interface Session {
  draft: Draft;
  items: Occurrence[];
  choices: (MaskAction | undefined)[];
  index: number;
  id: string;
  manual?: KeepPlace;
  flagged: boolean;
  reservationChanged: boolean;
  phase: "loading" | "review" | "reserving" | "applying";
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
function editCount(s: Session) {
  return s.choices.filter((c) => c === "replace" || c === "redact").length;
}

// A partial selection can change the vault's token allocation. Never promise
// an exact ID before reserving the chosen occurrences together on Apply.
function stagedPreview(item: ReviewItem, choice?: MaskAction) {
  if (choice === "keep") return item.original;
  if (choice === "replace") return `[[${item.entityType}_••••••]]`;
  if (choice === "redact") return `[${item.entityType}]`;
  return undefined;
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
    const selected = draft && composerSelection(draft.editor, draft.text);
    this.controls.render(
      draft
        ? {
            kind: "idle",
            selection: selected ? { ...selected, text: draft.text } : null,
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
      choices: draft.items.map(() => undefined),
      id: draft.previewId ?? "",
      flagged: false,
      reservationChanged: false,
      phase: "review",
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
      if (current.phase === "review" && current.items[index]) {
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
      s.reservationChanged = true;
      s.phase = "loading";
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
    this.manualReady(s, index, s.choices[0]);
  }
  private manualReady(s: Session, index: number, staged?: MaskAction) {
    s.index = index;
    s.phase = "review";
    // Invoking Mask selection explicitly chooses only the selected range.
    s.choices = s.items.map(() => undefined);
    s.choices[index] = staged ?? (s.draft.maskOnly ? "redact" : "replace");
    this.render(s);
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
        preview: stagedPreview(item, choices[i]),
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
      count: editCount(s),
      shortcuts: this.shortcuts,
      busy: s.phase === "reserving" || s.phase === "applying",
      maskOnly: draft.maskOnly,
      manual,
      flagged: s.flagged,
      pending: s.phase === "loading" || s.phase === "reserving",
    });
  }
  private move(step: number) {
    const s = this.session;
    if (!s || s.phase !== "review" || !s.items.length) return;
    s.index = (s.index + step + s.items.length) % s.items.length;
    this.render(s);
  }
  private choose(choice: MaskAction) {
    const s = this.session;
    if (
      !s ||
      s.phase === "applying" ||
      s.phase === "reserving" ||
      !s.items.length ||
      (choice === "replace" && s.draft.maskOnly)
    )
      return;
    s.choices[s.index] = choice;
    if (s.index + 1 < s.items.length) s.index++;
    this.render(s);
  }
  /** One authoritative reservation per Apply, never one per shortcut. */
  private async select(s: Session, choices: MaskAction[]) {
    s.phase = "reserving";
    s.reservationChanged = true;
    this.render(s);
    const places = (choice: MaskAction) =>
      s.items.flatMap(({ start, end }, i) =>
        choices[i] === choice ? [{ start, end }] : [],
      );
    const result = await this.hooks.preview({
      type: "select",
      previewOnly: true,
      text: s.draft.text,
      seq: this.hooks.nextSeq(),
      previewId: s.id,
      phrases: s.draft.phrases,
      keep: places("keep"),
      redact: places("redact"),
    });
    const before = s.items;
    if (!this.accept(s, result)) return false;
    if (
      s.items.length !== before.length ||
      s.items.some(
        (item, i) =>
          !samePlace(item, before[i]) ||
          item.entityType !== before[i].entityType ||
          mode(item) !== choices[i] ||
          (choices[i] !== "keep" && !item.marker),
      )
    ) {
      this.cancel(
        true,
        "The preview changed. Review the refreshed details before applying.",
      );
      return false;
    }
    return true;
  }
  private accept(s: Session, result: PreviewResponse | ErrorResponse) {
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
    if (!s || s.phase === "applying") return;
    this.clear();
    if (restore) {
      s.draft.editor.focus({ preventScroll: true });
      s.restore?.([]);
    }
    if (!s.reservationChanged) {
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
    if (!s || s.phase !== "review" || !s.items.length) return;
    if (this.hooks.current()?.text !== s.draft.text) {
      this.cancel();
      return;
    }
    const count = editCount(s);
    const kept = s.items.flatMap(({ start, end }, i) =>
      s.choices[i] === "keep" ? [{ start, end }] : [],
    );
    // Undecided means do not edit. Only this reservation treats these
    // occurrences as kept; the next scan must still flag them.
    const choices = s.choices.map((choice) => choice ?? "keep");
    if (count && s.items.some((item, i) => mode(item) !== choices[i])) {
      const ready = await this.select(s, choices);
      if (!ready || s !== this.session) return;
    }
    const flags =
      s.flagged && s.manual
        ? [s.draft.text.slice(s.manual.start, s.manual.end)]
        : [];
    s.phase = "applying";
    this.render(s);
    const edits = count
      ? await this.hooks.commit({
          previewId: s.id,
          items: s.items,
          kept,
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
    if (!count && s.reservationChanged) void this.hooks.rescan();
    if (flags.length) this.hooks.flag(flags);
    this.controls.render({
      kind: "done",
      protected: count,
      kept: kept.length,
    });
    this.done = window.setTimeout(() => {
      this.done = 0;
      this.sync();
    }, 4500);
    // A committed edit gets new idle highlights when its scan completes.
    if (!count) this.sync();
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
