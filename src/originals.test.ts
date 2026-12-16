// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { hideOriginals, showOriginals, watchAnswers } from "./originals";
import { siteFor } from "./site";
import type { RestoredWithValues } from "./messages";
const recordUsage = vi.hoisted(() => vi.fn());
vi.mock("./usage-events", () => ({ recordUsage }));
const VALUES = [{ marker: "[[EMAIL_A]]", original: "<b>jane@example.com</b>" }];
const RESULT: RestoredWithValues = {
  text: "",
  restored: 1,
  unrestored: 0,
  values: VALUES,
};
let stop: (() => void) | undefined;
beforeEach(() => {
  recordUsage.mockClear();
  // oxlint-disable-next-line typescript/unbound-method -- called with this below
  const attach = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (
    this: Element,
    init,
  ) {
    return attach.call(this, { ...init, mode: "open" });
  });
  document.body.innerHTML = "";
});
afterEach(() => {
  stop?.();
  stop = undefined;
  hideOriginals();
  vi.restoreAllMocks();
});
const tick = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};
function answer(text: string): HTMLElement {
  const article = document.createElement("article");
  article.innerHTML =
    '<div data-message-author-role="assistant"></div><div data-actions></div>';
  const content = article.querySelector<HTMLElement>(
    "[data-message-author-role]",
  )!;
  content.textContent = text;
  document.body.append(article);
  return content;
}
function toggle(index = 0): HTMLButtonElement {
  return document
    .querySelectorAll("datafog-answer-control")
    .item(index)
    .shadowRoot!.querySelector("button")!;
}
function overlay(): string {
  return Array.from(
    document.querySelectorAll("datafog-original"),
    (host) => host.shadowRoot!.textContent,
  ).join(" ");
}
test("shows adjacent and repeated originals as text without changing any provider nodes", () => {
  const content = answer("[[EMAIL_A]][[EMAIL_A]] and [[UNKNOWN_X]]");
  const node = content.firstChild;
  expect(showOriginals(content, VALUES)).toBe(2);
  expect(content.textContent).toBe("[[EMAIL_A]][[EMAIL_A]] and [[UNKNOWN_X]]");
  expect(content.firstChild).toBe(node);
  expect(overlay()).toContain("<b>jane@example.com</b><b>jane@example.com</b>");
  expect(
    document.querySelector("datafog-original")!.shadowRoot!.querySelector("b"),
  ).toBeNull();
  hideOriginals(content);
  expect(content.firstChild).toBe(node);
  expect(content.style.visibility).toBe("");
});
test("answer visibility is independent and hide performs no reads", async () => {
  const first = answer("[[EMAIL_A]]");
  const second = answer("[[EMAIL_A]]");
  const read = vi.fn(async () => RESULT);
  const watcher = watchAnswers(siteFor("chatgpt.com"), read);
  stop = watcher.dispose;
  await tick();
  toggle(0).click();
  await tick();
  toggle(1).click();
  await tick();
  expect(document.querySelectorAll("datafog-original")).toHaveLength(2);
  const count = read.mock.calls.length;
  toggle(0).click();
  expect(document.querySelectorAll("datafog-original")).toHaveLength(1);
  expect(read).toHaveBeenCalledTimes(count);
  expect(first.style.visibility).toBe("");
  expect(second.style.visibility).toBe("hidden");
  expect(recordUsage.mock.calls).toEqual([
    ["restoration_completed"],
    ["restoration_completed"],
  ]);
});
test("unknown-only answers have no offered reveal and partial answers explain unknown markers", async () => {
  answer("[[EMAIL_A]][[UNKNOWN_X]]");
  answer("[[UNKNOWN_X]]");
  const watcher = watchAnswers(siteFor("chatgpt.com"), async (text) =>
    text.includes("EMAIL")
      ? { ...RESULT, unrestored: 1 }
      : { ...RESULT, values: [], restored: 0, unrestored: 1 },
  );
  stop = watcher.dispose;
  await tick();
  const hosts = document.querySelectorAll<HTMLElement>(
    "datafog-answer-control",
  );
  expect(hosts[0].hidden).toBe(false);
  expect(hosts[1].hidden).toBe(true);
  toggle().click();
  await tick();
  expect(hosts[0].shadowRoot!.textContent).toContain("could not be restored");
  expect(overlay()).toContain("[[UNKNOWN_X]]");
});
test("streaming invalidates a pending read and removes shown plaintext", async () => {
  const content = answer("[[EMAIL_A]]");
  let resolve!: (value: RestoredWithValues) => void;
  let calls = 0;
  const watcher = watchAnswers(siteFor("chatgpt.com"), async () =>
    ++calls === 2
      ? new Promise((done) => {
          resolve = done;
        })
      : RESULT,
  );
  stop = watcher.dispose;
  await tick();
  toggle().click();
  content.textContent = "new [[EMAIL_A]]";
  await tick();
  resolve(RESULT);
  await tick();
  expect(document.querySelectorAll("datafog-original")).toHaveLength(0);
  expect(toggle().textContent).toBe("Show originals");
  toggle().click();
  await tick();
  expect(document.querySelectorAll("datafog-original")).toHaveLength(1);
  content.textContent = "stream finished";
  await tick();
  expect(document.querySelectorAll("datafog-original")).toHaveLength(0);
});
test("redraw and removal never duplicate controls; policy recovery retries failed reads", async () => {
  vi.useFakeTimers();
  try {
    const content = answer("[[EMAIL_A]]");
    let failed = true;
    const watcher = watchAnswers(siteFor("chatgpt.com"), async () =>
      failed ? { error: "storage_unavailable" } : RESULT,
    );
    stop = watcher.dispose;
    await vi.advanceTimersByTimeAsync(0);
    expect(
      document.querySelector<HTMLElement>("datafog-answer-control")!.hidden,
    ).toBe(true);
    failed = false;
    expect(recordUsage).not.toHaveBeenCalled();
    watcher.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(
      document.querySelector<HTMLElement>("datafog-answer-control")!.hidden,
    ).toBe(false);
    const row = content.parentElement!.querySelector("[data-actions]")!;
    row.replaceChildren();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.querySelectorAll("datafog-answer-control")).toHaveLength(1);
    toggle().click();
    await vi.advanceTimersByTimeAsync(0);
    content.parentElement!.remove();
    await vi.advanceTimersByTimeAsync(250);
    expect(document.querySelectorAll("datafog-original")).toHaveLength(0);
    expect(document.querySelectorAll("datafog-answer-control")).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

test.each(["display", "visibility", "hidden"])(
  "hiding a connected conversation with %s removes its reveal and invalidates reads",
  async (kind) => {
    vi.useFakeTimers();
    try {
      const content = answer("[[EMAIL_A]]");
      const conversation = content.parentElement!;
      let delayed = false;
      let resolve!: (value: RestoredWithValues) => void;
      const watcher = watchAnswers(siteFor("chatgpt.com"), async () =>
        delayed
          ? new Promise((done) => {
              resolve = done;
            })
          : RESULT,
      );
      stop = watcher.dispose;
      await vi.advanceTimersByTimeAsync(0);
      toggle().click();
      await vi.advanceTimersByTimeAsync(0);
      expect(document.querySelectorAll("datafog-original")).toHaveLength(1);
      const hide = () => {
        if (kind === "hidden") conversation.hidden = true;
        else
          conversation.style.setProperty(
            kind,
            kind === "display" ? "none" : "hidden",
          );
      };
      const show = () => {
        conversation.hidden = false;
        conversation.style.removeProperty(kind);
      };
      hide();
      await vi.advanceTimersByTimeAsync(0);
      expect(content.isConnected).toBe(true);
      expect(document.querySelectorAll("datafog-original")).toHaveLength(0);
      expect(document.querySelectorAll("datafog-answer-control")).toHaveLength(
        0,
      );
      show();
      await vi.advanceTimersByTimeAsync(250);
      // Hiding a revealed answer during the throttle window removes it immediately
      toggle().click();
      await vi.advanceTimersByTimeAsync(0);
      expect(document.querySelectorAll("datafog-original")).toHaveLength(1);
      hide();
      await vi.advanceTimersByTimeAsync(0);
      expect(document.querySelectorAll("datafog-original")).toHaveLength(0);
      show();
      await vi.advanceTimersByTimeAsync(250);
      delayed = true;
      toggle().click();
      hide();
      await vi.advanceTimersByTimeAsync(0);
      resolve(RESULT);
      await vi.advanceTimersByTimeAsync(0);
      expect(document.querySelectorAll("datafog-original")).toHaveLength(0);
      expect(content.textContent).toBe("[[EMAIL_A]]");
    } finally {
      vi.useRealTimers();
    }
  },
);

function turn(withActions: boolean) {
  const container = document.createElement("div");
  container.setAttribute("data-talvt-turn-state", "complete");
  let wrapper = container;
  for (let depth = 0; depth < 9; depth++) {
    const child = document.createElement("div");
    wrapper.append(child);
    wrapper = child;
  }
  wrapper.innerHTML = "<div data-dil-response>[[EMAIL_A]]</div>";
  const userActions = document.createElement("div");
  userActions.className = "flex";
  userActions.innerHTML =
    '<button aria-label="Copy message"></button><button aria-label="Edit message"></button>';
  container.append(userActions);
  if (withActions) {
    const actions = document.createElement("div");
    actions.className = "turn-action-controls";
    actions.innerHTML =
      '<div class="flex"><button aria-label="Copy"></button><button aria-label="Rate response"></button></div>';
    container.append(actions);
  }
  document.body.append(container);
  return container;
}

test("deep ChatGPT Dil responses use their own assistant action row and never a neighboring turn", async () => {
  const first = turn(true);
  const missing = turn(false);
  const second = turn(true);
  const watcher = watchAnswers(siteFor("chatgpt.com"), async () => RESULT);
  stop = watcher.dispose;
  await tick();
  expect(
    first.querySelector(".turn-action-controls .flex datafog-answer-control"),
  ).not.toBeNull();
  expect(
    second.querySelector(".turn-action-controls .flex datafog-answer-control"),
  ).not.toBeNull();
  expect(missing.querySelector("datafog-answer-control")).toBeNull();
  expect(document.querySelectorAll("datafog-answer-control")).toHaveLength(2);
  toggle(0).click();
  await tick();
  expect(
    first.querySelector<HTMLElement>("[data-dil-response]")!.style.visibility,
  ).toBe("hidden");
  expect(
    second.querySelector<HTMLElement>("[data-dil-response]")!.style.visibility,
  ).toBe("");
  expect(first.textContent).toContain("[[EMAIL_A]]");
  expect(document.querySelectorAll("datafog-original")).toHaveLength(1);
});

test("revealed values carry a focusable token cue while provider text and nodes remain unchanged", () => {
  const content = answer("before [[EMAIL_A]] after");
  const originalNode = content.firstChild;
  showOriginals(content, VALUES);
  const cue = document
    .querySelector("datafog-original")!
    .shadowRoot!.querySelector<HTMLElement>(".restored-value")!;
  expect(cue.textContent).toBe(VALUES[0].original);
  expect(cue.title).toContain("[[EMAIL_A]]");
  expect(cue.tabIndex).toBe(0);
  expect(cue.style.pointerEvents).toBe("auto");
  expect(cue.style.textDecoration).toContain("dotted");
  expect(content.firstChild).toBe(originalNode);
  expect(content.textContent).toBe("before [[EMAIL_A]] after");
});
/** Read the plain text of each clipboard write. */
async function written(write: {
  mock: { calls: [ClipboardItems, ...unknown[]][] };
}) {
  return Promise.all(
    write.mock.calls.map(async ([items]) =>
      (await items[0].getType("text/plain")).text(),
    ),
  );
}
function copyButton(): HTMLButtonElement {
  return document
    .querySelector("datafog-answer-control")!
    .shadowRoot!.querySelector<HTMLButtonElement>(".copy-originals")!;
}
test("explicit copy restores only its answer and explains unknown markers; native copy stays untouched", async () => {
  const content = answer("[[EMAIL_A]] [[UNKNOWN_X]]");
  const native = document.createElement("button");
  native.textContent = "Copy";
  content.parentElement!.querySelector("[data-actions]")!.append(native);
  const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
  const watcher = watchAnswers(siteFor("chatgpt.com"), async () => ({
    ...RESULT,
    text: "<b>jane@example.com</b> [[UNKNOWN_X]]",
    unrestored: 1,
  }));
  stop = watcher.dispose;
  await tick();
  native.click();
  expect(write).not.toHaveBeenCalled();
  copyButton().click();
  await tick();
  expect(await written(write)).toEqual([
    "<b>jane@example.com</b> [[UNKNOWN_X]]",
  ]);
  expect(
    document.querySelector("datafog-answer-control")!.shadowRoot!.textContent,
  ).toContain("Placeholders without a saved original stay as they are");
  expect(content.textContent).toBe("[[EMAIL_A]] [[UNKNOWN_X]]");
});
test.each(["streaming", "forgotten", "removed"])(
  "pending original copy does not write clipboard after answer is %s",
  async (invalidation) => {
    const content = answer("[[EMAIL_A]]");
    let finish!: (value: RestoredWithValues) => void;
    let count = 0;
    const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
    const watcher = watchAnswers(siteFor("chatgpt.com"), async () =>
      ++count === 2
        ? new Promise((done) => {
            finish = done;
          })
        : RESULT,
    );
    stop = watcher.dispose;
    await tick();
    copyButton().click();
    if (invalidation === "streaming") content.textContent = "new [[EMAIL_A]]";
    if (invalidation === "forgotten") watcher.refresh();
    if (invalidation === "removed") content.parentElement!.remove();
    await tick();
    finish({ ...RESULT, text: "jane@example.com" });
    await tick();
    expect(write).not.toHaveBeenCalled();
    expect(recordUsage).not.toHaveBeenCalled();
  },
);

test.each([
  ["reveal", "placeholder.invalid (marker_invalid)", "restoration_error"],
  ["copy", "vault_locked", "vault_error"],
] as const)(
  "records only the failure category for an explicit %s",
  async (action, error, category) => {
    answer("[[EMAIL_A]]");
    const read = vi
      .fn()
      .mockResolvedValueOnce(RESULT)
      .mockResolvedValue({ error });
    stop = watchAnswers(siteFor("chatgpt.com"), read).dispose;
    await tick();
    (action === "copy" ? copyButton() : toggle()).click();
    await tick();
    expect(recordUsage.mock.calls).toEqual([[category]]);
  },
);

test("a successful copy with no remaining originals does not count as restoration", async () => {
  answer("[[EMAIL_A]]");
  const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
  const read = vi.fn().mockResolvedValueOnce(RESULT).mockResolvedValue({
    text: "[[EMAIL_A]]",
    values: [],
    restored: 0,
    unrestored: 1,
  });
  stop = watchAnswers(siteFor("chatgpt.com"), read).dispose;
  await tick();
  copyButton().click();
  await tick();
  expect(await written(write)).toEqual(["[[EMAIL_A]]"]);
  expect(recordUsage).not.toHaveBeenCalled();
});

test("a copy shows progress, then a check, and an alert only when something is missing", async () => {
  answer("[[EMAIL_A]]");
  vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
  let unrestored = 0;
  stop = watchAnswers(siteFor("chatgpt.com"), async () => ({
    ...RESULT,
    unrestored,
  })).dispose;
  await tick();
  const note = document
    .querySelector("datafog-answer-control")!
    .shadowRoot!.querySelector<HTMLElement>("[role='status']")!;
  copyButton().click();
  expect(note.dataset.icon).toBe("loading");
  await tick();
  expect(note.dataset.icon).toBe("check");
  expect(note.textContent).toBe("Copied with originals.");
  unrestored = 1;
  copyButton().click();
  await tick();
  expect(note.dataset.icon).toBe("alert");
  expect(note.textContent).toContain("without a saved original");
});

test("copy failure is visible and retry reads current originals again", async () => {
  answer("[[EMAIL_A]]");
  const write = vi
    .spyOn(navigator.clipboard, "write")
    .mockRejectedValueOnce(new Error("denied"))
    .mockResolvedValue(undefined);
  const read = vi.fn(async () => ({ ...RESULT, text: "jane@example.com" }));
  const watcher = watchAnswers(siteFor("chatgpt.com"), read);
  stop = watcher.dispose;
  await tick();
  copyButton().click();
  await tick();
  expect(
    document.querySelector("datafog-answer-control")!.shadowRoot!.textContent,
  ).toContain("Couldn't copy originals");
  expect(copyButton().disabled).toBe(false);
  copyButton().click();
  await tick();
  expect(write).toHaveBeenCalledTimes(2);
  expect(recordUsage.mock.calls).toEqual([["restoration_completed"]]);
  expect(read).toHaveBeenCalledTimes(3);
  expect(
    document.querySelector("datafog-answer-control")!.shadowRoot!.textContent,
  ).toContain("Copied with originals");
});

test("shown originals track provider palette changes in both directions without editing provider text", async () => {
  vi.useFakeTimers();
  try {
    const content = answer("[[EMAIL_A]]");
    const node = content.firstChild;
    content.style.color = "rgb(14, 19, 22)";
    const watcher = watchAnswers(siteFor("chatgpt.com"), async () => RESULT);
    stop = watcher.dispose;
    await vi.advanceTimersByTimeAsync(0);
    toggle().click();
    await vi.advanceTimersByTimeAsync(0);
    const color = () =>
      content.ownerDocument
        .querySelector("datafog-original")!
        .shadowRoot!.firstElementChild!.getAttribute("style");
    expect(color()).toContain("color: rgb(14, 19, 22)");
    content.style.color = "rgb(238, 240, 239)";
    await vi.advanceTimersByTimeAsync(0);
    expect(color()).toContain("color: rgb(238, 240, 239)");
    expect(toggle().textContent).toBe("Show placeholders");
    content.style.color = "rgb(14, 19, 22)";
    await vi.advanceTimersByTimeAsync(250);
    expect(color()).toContain("color: rgb(14, 19, 22)");
    expect(content.firstChild).toBe(node);
    expect(content.textContent).toBe("[[EMAIL_A]]");
  } finally {
    vi.useRealTimers();
  }
});

test("only explicitly revealed value spans fade; theme refresh does not replay motion", async () => {
  const content = answer("Known [[EMAIL_A]] and unknown [[UNKNOWN_X]]");
  content.style.color = "rgb(14, 19, 22)";
  const watcher = watchAnswers(siteFor("chatgpt.com"), async () => RESULT);
  stop = watcher.dispose;
  await tick();
  toggle().click();
  await tick();
  let root = document.querySelector("datafog-original")!.shadowRoot!;
  const cue = root.querySelector<HTMLElement>(".restored-value")!;
  expect(cue.classList.contains("revealing")).toBe(true);
  expect(getComputedStyle(cue).animationName).toBe("original-in");
  expect(getComputedStyle(cue).animationDuration).toBe("0.14s");
  expect(root.querySelectorAll(".revealing")).toHaveLength(1);
  expect(root.querySelector("style")!.textContent).not.toContain("transform");
  content.style.color = "rgb(238, 240, 239)";
  await tick();
  root = document.querySelector("datafog-original")!.shadowRoot!;
  expect(root.querySelector(".revealing")).toBeNull();
  expect(content.textContent).toBe(
    "Known [[EMAIL_A]] and unknown [[UNKNOWN_X]]",
  );
  toggle().click();
  expect(document.querySelector("datafog-original")).toBeNull();
});

test("copy keeps a formatted answer's table as Markdown and HTML", async () => {
  const content = answer("");
  content.innerHTML =
    "<p><strong>Contacts</strong></p><table><thead><tr><th>Name</th><th>Email</th></tr></thead><tbody><tr><td>Jane</td><td>[[EMAIL_A]]</td></tr></tbody></table>";
  const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
  const values = [{ marker: "[[EMAIL_A]]", original: "jane@example.com" }];
  stop = watchAnswers(siteFor("chatgpt.com"), async () => ({
    ...RESULT,
    values,
  })).dispose;
  await tick();
  copyButton().click();
  await tick();
  expect(await written(write)).toEqual([
    "**Contacts**\n\n| Name | Email            |\n| ---- | ---------------- |\n| Jane | jane@example.com |",
  ]);
  const [items] = write.mock.calls[0];
  const html = await (await items[0].getType("text/html")).text();
  expect(html).toContain("<td>jane@example.com</td>");
  expect(content.textContent).toContain("[[EMAIL_A]]");
});

test("copy falls back to the restored text when markup splits a marker", async () => {
  const content = answer("");
  content.innerHTML = "<p>[[EMAIL<em>_A]]</em></p>";
  const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
  const plain = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  stop = watchAnswers(siteFor("chatgpt.com"), async () => ({
    ...RESULT,
    text: "jane@example.com",
  })).dispose;
  await tick();
  copyButton().click();
  await tick();
  expect(write).not.toHaveBeenCalled();
  expect(plain).toHaveBeenCalledWith("jane@example.com");
});

function control(): HTMLElement | null {
  return document.querySelector<HTMLElement>("datafog-answer-control");
}
test("without a known action row, the control goes below the answer once it settles, then into the row", async () => {
  vi.useFakeTimers();
  try {
    const content = answer("[[EMAIL_A]] str");
    const actions = document.querySelector("[data-actions]")!;
    actions.remove();
    stop = watchAnswers(siteFor("chatgpt.com"), async () => RESULT).dispose;
    await vi.advanceTimersByTimeAsync(1500);
    content.textContent = "[[EMAIL_A]] streamed";
    await vi.advanceTimersByTimeAsync(1500);
    expect(control()).toBeNull();
    await vi.advanceTimersByTimeAsync(600);
    expect(control()!.previousSibling).toBe(content);
    expect(control()!.hidden).toBe(false);
    content.textContent = "[[EMAIL_A]] streamed more";
    await vi.advanceTimersByTimeAsync(0);
    expect(control()).toBeNull();
    await vi.advanceTimersByTimeAsync(2100);
    expect(control()!.previousSibling).toBe(content);
    content.parentElement!.append(actions);
    await vi.advanceTimersByTimeAsync(0);
    expect(control()!.parentElement).toBe(actions);
    expect(document.querySelectorAll("datafog-answer-control")).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

test("dispose cancels pending settling timers and detaches global reveal listeners", async () => {
  vi.useFakeTimers();
  const signals: AbortSignal[] = [];
  const addWindow = window.addEventListener.bind(window);
  const windowSpy = vi
    .spyOn(window, "addEventListener")
    .mockImplementation((type, listener, options) => {
      if (
        (type === "scroll" || type === "resize") &&
        typeof options === "object" &&
        options?.signal
      )
        signals.push(options.signal);
      addWindow(type, listener, options);
    });
  try {
    const content = answer("[[EMAIL_A]] settling");
    document.querySelector("[data-actions]")!.remove();
    const read = vi.fn(async () => RESULT);
    const watcher = watchAnswers(siteFor("chatgpt.com"), read);
    showOriginals(content, VALUES);
    expect(signals.length).toBeGreaterThanOrEqual(2);
    expect(signals.every((signal) => !signal.aborted)).toBe(true);
    expect(vi.getTimerCount()).toBe(1);

    watcher.dispose();

    expect(vi.getTimerCount()).toBe(0);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(control()).toBeNull();
    expect(read).not.toHaveBeenCalled();
  } finally {
    windowSpy.mockRestore();
    vi.useRealTimers();
  }
});

test("throttles streaming updates and runs one final trailing check when streaming stops", async () => {
  vi.useFakeTimers();
  try {
    const content = answer("starting");
    const read = vi.fn(async () => RESULT);
    stop = watchAnswers(siteFor("chatgpt.com"), read).dispose;
    await vi.advanceTimersByTimeAsync(0);
    expect(read).not.toHaveBeenCalled();

    // Stream 10 rapid chunks over 150ms, finishing with a marker
    for (let i = 1; i <= 10; i++) {
      content.textContent =
        i === 10 ? "done [[EMAIL_A]]" : `chunk ${i} [[EMAIL_A]]`;
      await vi.advanceTimersByTimeAsync(15);
    }
    // Throttled: only the leading edge ran during the 150ms burst
    expect(read).toHaveBeenCalledTimes(1);

    // Trailing check fires once the throttle interval completes
    await vi.advanceTimersByTimeAsync(100);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith("done [[EMAIL_A]]");
    expect(control()!.hidden).toBe(false);
    expect(toggle().textContent).toBe("Show originals");
  } finally {
    vi.useRealTimers();
  }
});

test("throttles reveal scroll and resize repositioning to one animation frame", () => {
  const callbacks: FrameRequestCallback[] = [];
  const raf = vi
    .spyOn(globalThis, "requestAnimationFrame")
    .mockImplementation((cb) => {
      callbacks.push(cb);
      return callbacks.length;
    });
  const cancel = vi
    .spyOn(globalThis, "cancelAnimationFrame")
    .mockImplementation(() => {});
  const content = answer("[[EMAIL_A]]");
  showOriginals(content, VALUES);
  const rect = vi.spyOn(content, "getBoundingClientRect");
  rect.mockClear();

  for (let i = 0; i < 5; i++) {
    window.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("resize"));
  }
  expect(raf).toHaveBeenCalledOnce();
  expect(rect).not.toHaveBeenCalled();

  callbacks[0](16);
  expect(rect).toHaveBeenCalledOnce();

  // Hiding cancels any queued frame
  window.dispatchEvent(new Event("scroll"));
  expect(raf).toHaveBeenCalledTimes(2);
  hideOriginals(content);
  expect(cancel).toHaveBeenCalledWith(2);
});

test("displayClone removes active tags without misaligning styles and keeps only allowlisted attributes", () => {
  const content = answer("");
  content.innerHTML = [
    "<script>window.__ran = true;</script>",
    '<iframe src="https://evil.example" srcdoc="<p>x</p>"><p>fallback</p></iframe>',
    '<p style="color: rgb(12, 34, 56)" onclick="alert(1)"><a href="https://evil.example">[[EMAIL_A]]</a></p>',
    '<img src="https://evil.example/a.png" onerror="alert(1)" />',
    '<table><tr><td colspan="2" rowspan="3" onclick="x()">cell</td></tr></table>',
    '<ol start="4"><li>item</li></ol>',
    '<svg viewBox="0 0 24 24" onload="alert(1)"><path d="M0 0h24" onclick="x()"></path></svg>',
    '<math style="color: rgb(9, 8, 7)"><mi>x</mi></math>',
  ].join("");

  expect(showOriginals(content, VALUES)).toBe(1);
  const root = document.querySelector("datafog-original")!.shadowRoot!;
  expect(root.querySelector("script")).toBeNull();
  expect(root.querySelector("iframe")).toBeNull();

  // Element after active tags still receives its own computed styles
  const paragraph = root.querySelector("p")!;
  expect(paragraph.getAttribute("style")).toContain("color: rgb(12, 34, 56)");
  expect(paragraph.hasAttribute("onclick")).toBe(false);

  // Unsafe attributes are stripped
  expect(root.querySelector("a")!.hasAttribute("href")).toBe(false);
  const img = root.querySelector("img")!;
  expect(img.hasAttribute("src")).toBe(false);
  expect(img.hasAttribute("onerror")).toBe(false);

  // Allowlisted structural and SVG attributes are kept
  const td = root.querySelector("td")!;
  expect(td.getAttribute("colspan")).toBe("2");
  expect(td.getAttribute("rowspan")).toBe("3");
  expect(td.hasAttribute("onclick")).toBe(false);
  expect(root.querySelector("ol")!.getAttribute("start")).toBe("4");
  const svg = root.querySelector("svg")!;
  expect(svg.getAttribute("viewBox")).toBe("0 0 24 24");
  expect(svg.hasAttribute("onload")).toBe(false);
  const path = root.querySelector("path")!;
  expect(path.getAttribute("d")).toBe("M0 0h24");
  expect(path.hasAttribute("onclick")).toBe(false);
  const math = root.querySelector("math")!;
  expect(math.getAttribute("style")).toContain("color: rgb(9, 8, 7)");
});

test("clicking Show originals or Copy during the throttle window flushes the updated text", async () => {
  vi.useFakeTimers();
  try {
    const content = answer("first [[EMAIL_A]]");
    const write = vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
    const read = vi.fn(async (text: string) => ({
      ...RESULT,
      text: text.replace("[[EMAIL_A]]", "jane@example.com"),
    }));
    stop = watchAnswers(siteFor("chatgpt.com"), read).dispose;
    await vi.advanceTimersByTimeAsync(0);

    // Arm the throttle window with a first change
    content.textContent = "second [[EMAIL_A]]";
    await vi.advanceTimersByTimeAsync(0);

    // Change again inside the throttle window, then immediately click Show originals
    content.textContent = "third [[EMAIL_A]]";
    toggle().click();
    await vi.advanceTimersByTimeAsync(0);
    expect(toggle().textContent).toBe("Show placeholders");
    expect(overlay()).toContain("third <b>jane@example.com</b>");

    // Change again inside the throttle window, then immediately click Copy with originals
    content.textContent = "fourth [[EMAIL_A]]";
    copyButton().click();
    await vi.advanceTimersByTimeAsync(0);
    expect(await written(write)).toEqual(["fourth <b>jane@example.com</b>"]);
  } finally {
    vi.useRealTimers();
  }
});

test("a recheck keeps the same icon, so a press on it still becomes a click", async () => {
  const content = answer("first [[EMAIL_A]]");
  stop = watchAnswers(siteFor("chatgpt.com"), async () => RESULT).dispose;
  await tick();
  const pressed = toggle().firstElementChild;
  content.textContent = "second [[EMAIL_A]]";
  await tick();
  expect(toggle().firstElementChild).toBe(pressed);
});

test("an answer's button stays in place during a recheck, then hides if nothing can be restored", async () => {
  const content = answer("first [[EMAIL_A]]");
  let resolve!: (value: RestoredWithValues) => void;
  let calls = 0;
  stop = watchAnswers(siteFor("chatgpt.com"), async () =>
    ++calls === 1
      ? RESULT
      : new Promise((done) => {
          resolve = done;
        }),
  ).dispose;
  await tick();
  const host = document.querySelector<HTMLElement>("datafog-answer-control")!;
  expect(host.hidden).toBe(false);
  content.textContent = "second [[UNKNOWN_X]]";
  await tick();
  expect(calls).toBe(2);
  expect(host.hidden).toBe(false);
  resolve({ ...RESULT, restored: 0, unrestored: 1, values: [] });
  await tick();
  expect(host.hidden).toBe(true);
});
