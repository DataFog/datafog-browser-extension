// @vitest-environment happy-dom
/** Rich-text editing, in-place replacement, Undo/Redo, and confirmed save tests. */

import { expect, test, vi } from "vitest";

import {
  REDACTED,
  TWO_EMAILS,
  badge,
  coreForTwoEmails,
  markers,
  panelButton,
  press,
  setupContentTest,
  type,
} from "./content-test-helpers";

const recordUsage = vi.hoisted(() => vi.fn());
vi.mock("./usage-events", () => ({ recordUsage }));

const { env, start, fromWorker } = setupContentTest(recordUsage);

/**
 * Stand in for the browser's editing commands, which happy-dom lacks.
 * insertText replaces the selection, as it does in a real editor.
 *
 * @returns The stub, to see which commands ran.
 */
function stubEditing(): ReturnType<typeof vi.fn> {
  const exec = vi.fn((command: string, _ui?: boolean, value?: string) => {
    if (command === "insertText") {
      const range = window.getSelection()!.getRangeAt(0);
      const { startContainer, startOffset, endContainer, endOffset } = range;
      const first = startContainer.parentElement!.closest("p");
      const last = endContainer.parentElement!.closest("p");
      if (first && last && first !== last) {
        // Across paragraphs: join them around the new text, as an editor does
        const before = startContainer.textContent!.slice(0, startOffset);
        const after = endContainer.textContent!.slice(endOffset);
        while (first.nextSibling !== last) first.nextSibling!.remove();
        first.textContent = before + (value ?? "") + after;
        last.remove();
      } else {
        range.deleteContents();
        const node = document.createTextNode(value ?? "");
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
      }
    }
    if (command === "delete") {
      const range = window.getSelection()!.getRangeAt(0);
      range.deleteContents();
      range.collapse(true);
    }
    if (command === "insertLineBreak") {
      const range = window.getSelection()!.getRangeAt(0);
      const br = document.createElement("br");
      range.insertNode(br);
      range.setStartAfter(br);
      range.collapse(true);
    }
    if (command === "insertParagraph") {
      // Split the paragraph at the caret, moving the caret to the new one
      const range = window.getSelection()!.getRangeAt(0);
      const block = (
        range.startContainer instanceof Element
          ? range.startContainer
          : range.startContainer.parentElement!
      ).closest("p")!;
      const rest = document.createRange();
      rest.setStart(range.startContainer, range.startOffset);
      rest.setEnd(block, block.childNodes.length);
      const next = document.createElement("p");
      next.append(rest.extractContents());
      block.after(next);
      range.setStart(next, 0);
      range.collapse(true);
    }
    return true;
  });
  Object.assign(document, { execCommand: exec });
  return exec;
}

/**
 * Load the content script on a rich-text chat box and choose Redact.
 *
 * @param lines The chat box's paragraphs, as markup.
 * @param value The value to redact, as [EMAIL].
 * @returns The chat box.
 */
async function redactRichText(
  lines: string[],
  value = "jane@example.com",
): Promise<HTMLElement> {
  await start(
    async (request) => {
      if (request.type === "scan")
        return { seq: request.seq, enabled: true, counts: { EMAIL: 1 } };
      if (request.type !== "apply") return {};
      const at = request.text.indexOf(value);
      return {
        applied: true,
        saved: false,
        replaced: 0,
        redacted: 1,
        text: request.text.replace(value, "[EMAIL]"),
        edits: [{ start: at, end: at + value.length, replacement: "[EMAIL]" }],
      };
    },
    `<form><div id="prompt-textarea" contenteditable="true">${lines
      .map((line) => `<p>${line}</p>`)
      .join("")}</div></form>`,
  );
  const box = document.querySelector<HTMLElement>("#prompt-textarea")!;
  box.dispatchEvent(new Event("input"));
  await vi.advanceTimersByTimeAsync(400);
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  root.querySelector<HTMLButtonElement>(".pseudonymize")!.click();
  await vi.advanceTimersByTimeAsync(0);
  return box;
}

test("redacts a long prompt with one edit per value", async () => {
  const exec = stubEditing();
  const filler = Array.from({ length: 300 }, (_, index) => `line ${index}`);

  const box = await redactRichText(["Contact: jane@example.com", ...filler]);

  expect(exec.mock.calls).toEqual([["insertText", false, "[EMAIL]"]]);
  expect(box.textContent).toContain("Contact: [EMAIL]");
  expect(box.textContent).not.toContain("jane@example.com");
});

test("replaces a link chip with plain text, so its target goes too", async () => {
  const exec = stubEditing();
  const url = "https://example.com/u/jane@example.com/profile";

  const box = await redactRichText([
    `in url: <span title="${url}" text-link-href="${url}"><span>${url}</span></span> ok`,
  ]);

  expect(exec.mock.calls).toEqual([
    ["delete"],
    ["insertText", false, "https://example.com/u/[EMAIL]/profile"],
  ]);
  expect(box.textContent).toBe(
    "in url: https://example.com/u/[EMAIL]/profile ok",
  );
  expect(box.innerHTML).not.toContain("jane@example.com");
});

test("redacts a value across lines in place", async () => {
  const exec = stubEditing();

  const box = await redactRichText(
    ["Ship to", "77 Harbor View Lane", "Port Ellison, WA 98366", "Thanks"],
    "77 Harbor View Lane\nPort Ellison, WA 98366",
  );

  expect(exec.mock.calls).toEqual([["insertText", false, "[EMAIL]"]]);
  expect(box.innerText).toBe("Ship to\n[EMAIL]\nThanks");
});

test("undoes a value across lines in place, a paragraph per line", async () => {
  const exec = stubEditing();
  const lines = ["Ship to", "77 Harbor View Lane", "Port Ellison, WA 98366"];
  const box = await redactRichText(
    [...lines, "Thanks"],
    "77 Harbor View Lane\nPort Ellison, WA 98366",
  );
  exec.mockClear();

  await press("undo");

  expect(box.innerText).toBe([...lines, "Thanks"].join("\n"));
  expect(box.querySelectorAll("p")).toHaveLength(4);
  expect(exec).not.toHaveBeenCalledWith("selectAll");
});

test("undoes in place in one paragraph of lines, as ChatGPT's editor has", async () => {
  const exec = stubEditing();
  const value = "77 Harbor View Lane\nPort Ellison";
  const markup =
    "<p>Ship to<br>77 Harbor View Lane<br>Port Ellison<br><br>Thanks</p>";
  await start(async (request) => {
    if (request.type === "scan")
      return { seq: request.seq, enabled: true, counts: { ADDRESS: 1 } };
    if (request.type !== "apply") return {};
    const at = request.text.indexOf(value);
    return {
      applied: true,
      saved: false,
      replaced: 0,
      redacted: 1,
      text: request.text.replace(value, "[ADDRESS]"),
      edits: [{ start: at, end: at + value.length, replacement: "[ADDRESS]" }],
    };
  }, `<form><div id="prompt-textarea" contenteditable="true">${markup}</div></form>`);
  const box = document.querySelector<HTMLElement>("#prompt-textarea")!;
  // happy-dom's innerText skips <br>; Chromium reads each as a newline
  Object.defineProperty(box, "innerText", {
    get: () =>
      [...box.querySelectorAll("p")[0].childNodes]
        .map((node) => (node.nodeName === "BR" ? "\n" : node.textContent))
        .join(""),
  });
  box.dispatchEvent(new Event("input"));
  await vi.advanceTimersByTimeAsync(400);
  await press("pseudonymize");
  expect(box.innerHTML).toContain("[ADDRESS]");
  exec.mockClear();

  await press("undo");

  expect(box.innerHTML).toBe(markup);
  expect(exec).toHaveBeenCalledWith("insertLineBreak");
  expect(exec).not.toHaveBeenCalledWith("selectAll");
});

test("retypes the chat box when a value spans formatting", async () => {
  const exec = stubEditing();

  await redactRichText(["Contact: jane@<b>example.com</b>"]);

  expect(exec).toHaveBeenCalledWith("selectAll");
});

test("undoes and redoes a redaction from the panel", async () => {
  const box = await start(coreForTwoEmails);
  await type(box, TWO_EMAILS);
  expect(panelButton("undo").disabled).toBe(true);

  await press("pseudonymize");
  expect(box.value).toBe(REDACTED);
  expect(badge().dot.className).toBe("dot clean");
  expect(panelButton("undo").disabled).toBe(false);
  expect(panelButton("redo").disabled).toBe(true);

  await press("undo");
  expect(box.value).toBe(TWO_EMAILS);
  expect(badge().dot.className).toBe("dot found");
  expect(panelButton("undo").disabled).toBe(true);
  expect(panelButton("redo").disabled).toBe(false);

  await press("redo");
  expect(box.value).toBe(REDACTED);
  expect(panelButton("undo").disabled).toBe(false);
});

test("editing even line breaks invalidates Undo and Redo", async () => {
  const box = await start(coreForTwoEmails);
  await type(box, TWO_EMAILS);
  await press("pseudonymize");
  await type(box, REDACTED.replace("or ", "or\n"));
  expect(panelButton("undo").disabled).toBe(true);
  expect(panelButton("redo").disabled).toBe(true);
});

test("undoes a rich-text redaction with one edit per value", async () => {
  const exec = stubEditing();
  await start(
    coreForTwoEmails,
    `<form><div id="prompt-textarea" contenteditable="true"><p>${TWO_EMAILS}</p></div></form>`,
  );
  const box = document.querySelector<HTMLElement>("#prompt-textarea")!;
  box.dispatchEvent(new Event("input"));
  await vi.advanceTimersByTimeAsync(400);
  await press("pseudonymize");
  exec.mockClear();

  await press("undo");

  expect(box.textContent).toBe(TWO_EMAILS);
  expect(exec).not.toHaveBeenCalledWith("selectAll");
});

test("undoes in place when the editor redraws line breaks", async () => {
  const exec = stubEditing();
  await start(
    coreForTwoEmails,
    `<form><div id="prompt-textarea" contenteditable="true"><p>${TWO_EMAILS}</p></div></form>`,
  );
  const box = document.querySelector<HTMLElement>("#prompt-textarea")!;
  box.dispatchEvent(new Event("input"));
  await vi.advanceTimersByTimeAsync(400);
  await press("pseudonymize");
  // As ChatGPT's editor does around a link, innerText loses a line break
  const read = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "innerText",
  );
  vi.spyOn(box, "innerText", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return read!.get!.call(this).replace("or ", "or\n");
  });
  exec.mockClear();

  await press("undo");

  expect(box.textContent).toBe(TWO_EMAILS);
  expect(exec).not.toHaveBeenCalledWith("selectAll");
});

test("stops offering undo once the text changes", async () => {
  const box = await start(coreForTwoEmails);
  await type(box, TWO_EMAILS);
  await press("pseudonymize");

  await type(box, `${REDACTED}!`);

  expect(panelButton("undo").disabled).toBe(true);
  expect(panelButton("redo").disabled).toBe(true);
});

test("applies one reserved batch when Apply is clicked", async () => {
  const box = await start(coreForTwoEmails);
  await type(box, TWO_EMAILS);

  await press("pseudonymize");

  expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({
    type: "apply",
    text: TWO_EMAILS,
    previewId: "",
  });
  expect(box.value).toBe(REDACTED);
});

test("shows a failure when Pseudonymize can't be asked for", async () => {
  const box = await start(async (request) =>
    request.type === "apply"
      ? { error: "no_response" }
      : coreForTwoEmails(request),
  );
  await type(box, TWO_EMAILS);

  await press("pseudonymize");

  expect(
    document
      .querySelector("datafog-badge")!
      .shadowRoot!.querySelector(".progress")!.textContent,
  ).toContain("draft is unchanged");
});

test("returns an error for unknown tab requests without editing the chat box", async () => {
  const box = await start(coreForTwoEmails);
  await type(box, TWO_EMAILS);

  expect(
    await fromWorker({
      type: "apply-pseudonyms",
      before: TWO_EMAILS,
      response: markers(),
    }),
  ).toEqual({ error: "unknown_request" });
  expect(
    await fromWorker({
      type: "unknown-request",
    }),
  ).toEqual({ error: "unknown_request" });
  expect(box.value).toBe(TWO_EMAILS);
  expect(recordUsage).not.toHaveBeenCalled();
});

test("keeps the panel open through Undo and Redo, until a click elsewhere", async () => {
  const box = await start(coreForTwoEmails);
  await type(box, TWO_EMAILS);
  await press("pseudonymize");
  badge().dot.click();
  const panel = document
    .querySelector("datafog-badge")!
    .shadowRoot!.querySelector<HTMLElement>(".panel")!;
  expect(panel.hidden).toBe(false);

  await press("undo");
  expect(panel.hidden).toBe(false);
  await press("redo");
  expect(panel.hidden).toBe(false);
  expect(box.value).toBe(REDACTED);

  document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(panel.hidden).toBe(true);
});

test("ignores Undo when the text changed since the last scan", async () => {
  const box = await start(coreForTwoEmails);
  await type(box, TWO_EMAILS);
  await press("pseudonymize");

  box.value = `${REDACTED}!`;
  await press("undo");

  expect(box.value).toBe(`${REDACTED}!`);
});

test("warns about an attached file until the message is sent", async () => {
  const box = await start(async () => ({}));
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  const warning = root.querySelector<HTMLElement>(".files")!;
  const panel = root.querySelector<HTMLElement>(".panel")!;
  expect(warning.hidden).toBe(true);

  const input = document.createElement("input");
  input.type = "file";
  box.after(input);
  input.dispatchEvent(new Event("change", { bubbles: true }));
  expect(warning.hidden).toBe(false);
  expect(panel.hidden).toBe(false);

  box.dispatchEvent(
    Object.assign(new Event("keydown", { bubbles: true }), { key: "Enter" }),
  );
  expect(warning.hidden).toBe(true);
  expect(panel.hidden).toBe(true);
});

test("Replace waits for confirmed encrypted save and preserves a newer draft even if text returns", async () => {
  let finish!: (response: object) => void;
  const box = await start(async (request) =>
    request.type === "apply"
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : coreForTwoEmails(request),
  );
  await type(box, TWO_EMAILS);
  panelButton("pseudonymize").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(box.value).toBe(TWO_EMAILS);
  expect(
    document
      .querySelector("datafog-badge")!
      .shadowRoot!.querySelector(".progress")!.textContent,
  ).toContain("Applying choices");
  await type(box, "new draft");
  await type(box, TWO_EMAILS);
  finish({
    text: "[[EMAIL_A]]",
    edits: [],
    saved: true,
    applied: true,
    replaced: 1,
    redacted: 0,
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(box.value).toBe(TWO_EMAILS);
  expect(panelButton("undo").disabled).toBe(true);
  expect(recordUsage).not.toHaveBeenCalled();
});

test("Replace applies a confirmed save locally and supports valid Undo/Redo", async () => {
  const box = await start(async (request) =>
    request.type === "apply"
      ? {
          text: "[[EMAIL_A]]",
          edits: [
            { start: 0, end: request.text.length, replacement: "[[EMAIL_A]]" },
          ],
          saved: true,
          applied: true,
          replaced: 1,
          redacted: 0,
        }
      : coreForTwoEmails(request),
  );
  await type(box, "jane@example.com");
  await press("pseudonymize");
  expect(box.value).toBe("[[EMAIL_A]]");
  expect(panelButton("undo").disabled).toBe(false);
  await press("undo");
  expect(box.value).toBe("jane@example.com");
  await press("redo");
  expect(box.value).toBe("[[EMAIL_A]]");
  expect(recordUsage.mock.calls).toEqual([
    ["mask_applied"],
    ["reversible_masking_used"],
  ]);
});

test("an unconfirmed encrypted save leaves the draft unchanged", async () => {
  const box = await start(async (request) =>
    request.type === "apply"
      ? { text: "[[EMAIL_A]]", edits: [] }
      : coreForTwoEmails(request),
  );
  await type(box, "jane@example.com");
  await press("pseudonymize");
  expect(box.value).toBe("jane@example.com");
  expect(
    document
      .querySelector("datafog-badge")!
      .shadowRoot!.querySelector(".progress")!.textContent,
  ).toContain("could not be confirmed");
  expect(recordUsage.mock.calls).toEqual([["masking_error"]]);
});

test.each([
  [{ error: "vault.storage_failed (storage_failed)" }, [["vault_error"]]],
  [
    { error: "review.overlapping_findings (review_conflict)" },
    [["masking_error"]],
  ],
  [{ error: "vault.cancelled (cancelled)" }, []],
  [{ applied: true, replaced: 1, saved: false }, [["vault_error"]]],
] as const)(
  "classifies a failed mask without sending its details %#",
  async (response, expected) => {
    const box = await start(async (request) =>
      request.type === "apply" ? response : coreForTwoEmails(request),
    );
    await type(box, TWO_EMAILS);
    await press("pseudonymize");
    expect(box.value).toBe(TWO_EMAILS);
    expect(recordUsage.mock.calls).toEqual(expected);
  },
);

test("policy notices reject a completed scan carrying the previous policy token", async () => {
  let version = "old";
  const box = await start(async (request) =>
    request.type === "scan"
      ? { seq: request.seq, enabled: true, counts: {}, policyVersion: version }
      : {},
  );
  await type(box, "jane@example.com");
  expect(badge().dot.className).toBe("dot clean");
  await fromWorker({ type: "recheck", policyVersion: "new" });
  await vi.advanceTimersByTimeAsync(0);
  expect(badge().dot.className).toBe("dot checking");
  version = "new";
  await fromWorker({ type: "recheck", policyVersion: "new" });
  await vi.advanceTimersByTimeAsync(0);
  expect(badge().dot.className).toBe("dot clean");
});

test("reports a saved mapping separately when the editor rejects application", async () => {
  const box = await start(async (request) =>
    request.type === "apply"
      ? {
          text: "[[EMAIL_A]]",
          edits: [],
          saved: true,
          applied: true,
          replaced: 1,
          redacted: 0,
        }
      : coreForTwoEmails(request),
  );
  await type(box, "jane@example.com");
  vi.spyOn(HTMLTextAreaElement.prototype, "value", "set").mockImplementation(
    () => {},
  );
  await press("pseudonymize");
  expect(box.value).toBe("jane@example.com");
  expect(
    document
      .querySelector("datafog-badge")!
      .shadowRoot!.querySelector(".progress")!.textContent,
  ).toContain("Originals saved, but the editor did not accept");
  expect(recordUsage.mock.calls).toEqual([["masking_error"]]);
  expect(panelButton("undo").disabled).toBe(true);
});

test("unavailable settings never report a clean draft and Retry checks encrypted access", async () => {
  const box = await start(coreForTwoEmails);
  await type(box, "ordinary words");
  env.settingsFailure = true;
  await fromWorker({ type: "recheck" });
  await vi.advanceTimersByTimeAsync(0);
  expect(badge().dot.className).toBe("dot failed");
  env.settingsFailure = false;
  await press("retry");
  expect(badge().dot.className).toBe("dot clean");
});

test("Replace sends the accepted scan reservation and refreshes an expired preview before retry", async () => {
  let scans = 0;
  let replacements = 0;
  const box = await start(async (request) => {
    if (request.type === "scan") {
      scans++;
      return {
        seq: request.seq,
        enabled: true,
        counts: request.text.includes("@") ? { EMAIL: 1 } : {},
        findings: request.text.includes("@")
          ? [
              {
                entityType: "EMAIL",
                original: request.text,
                marker: scans === 1 ? "[[EMAIL_FIRST]]" : "[[EMAIL_FRESH]]",
              },
            ]
          : [],
        previewId: scans === 1 ? "reservation-first" : "reservation-fresh",
      };
    }
    if (request.type === "apply") {
      replacements++;
      if (replacements === 1) {
        expect(request.previewId).toBe("reservation-first");
        return { error: "preview_expired" };
      }
      expect(request.previewId).toBe("reservation-fresh");
      return {
        text: "[[EMAIL_FRESH]]",
        edits: [],
        saved: true,
        applied: true,
        replaced: 1,
        redacted: 0,
      };
    }
    return {};
  });
  await type(box, "jane@example.com");
  await press("pseudonymize");
  expect(box.value).toBe("jane@example.com");
  expect(replacements).toBe(1);
  expect(recordUsage).not.toHaveBeenCalled();
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  expect(root.querySelector(".preview")!.textContent).toContain(
    "[[EMAIL_FRESH]]",
  );
  expect(root.querySelector(".progress")!.textContent).toContain(
    "preview expired",
  );
  expect(panelButton("pseudonymize").disabled).toBe(false);
  await press("pseudonymize");
  expect(box.value).toBe("[[EMAIL_FRESH]]");
});
