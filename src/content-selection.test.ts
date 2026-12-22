// @vitest-environment happy-dom
/** Selection modes, bulk controls, added phrases, Always flag, and usage counts. */

import { expect, test, vi } from "vitest";

import type { Request } from "./messages";
import {
  CHOOSABLE,
  badge,
  choices,
  panelButton,
  press,
  selectionReply,
  setupContentTest,
  type,
} from "./content-test-helpers";

const recordUsage = vi.hoisted(() => vi.fn());
vi.mock("./usage-events", () => ({ recordUsage }));

const { start, fromWorker } = setupContentTest(recordUsage);

test("only completed choices count, once per draft regardless of occurrence count", async () => {
  const original = "jane@example.com john@example.com orchid orchid";
  const box = await start(async (request) => {
    if (request.type === "apply")
      return {
        applied: true,
        saved: false,
        redacted: 2,
        replaced: 0,
        text: "jane@example.com john@example.com [CUSTOM] [CUSTOM]",
        edits: [34, 41].map((offset) => ({
          start: offset,
          end: offset + 6,
          replacement: "[CUSTOM]",
        })),
      };
    if (request.type !== "scan" && request.type !== "select") return {};
    const response = selectionReply(request);
    if (request.phrases?.includes("orchid"))
      for (const offset of [34, 41])
        response.findings?.push({
          kept: false,
          start: offset,
          end: offset + 6,
          original: "orchid",
          entityType: "CUSTOM",
          action: "redact",
          marker: "[CUSTOM]",
        });
    return response;
  });
  await type(box, original);
  const form = document
    .querySelector("datafog-badge")!
    .shadowRoot!.querySelector(".maskadd")!;
  const input = form.querySelector("input")!;
  input.value = "orchid";
  input.dispatchEvent(new Event("input"));
  form.dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.advanceTimersByTimeAsync(0);
  choices()[0].click();
  await vi.advanceTimersByTimeAsync(0);
  choices()[1].click();
  await vi.advanceTimersByTimeAsync(0);
  expect(recordUsage).not.toHaveBeenCalled();
  await press("pseudonymize");
  expect(recordUsage.mock.calls).toEqual([
    ["mask_applied"],
    ["manual_mask_applied"],
    ["automatic_finding_dismissed"],
  ]);
});

test("a phrase that overlaps existing findings restores the prior preview", async () => {
  const scans: string[][] = [];
  const box = await start(async (request) => {
    if (request.type === "scan") scans.push(request.phrases ?? []);
    return selectionReply(request);
  });
  await type(box, "jane@example.com john@example.com");
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  const input = root.querySelector<HTMLInputElement>(".maskadd input")!;
  input.value = "com john";
  input.dispatchEvent(new Event("input"));
  expect(root.querySelector(".maskadd span")!.textContent).toBe("1 match");
  root
    .querySelector(".maskadd")!
    .dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.advanceTimersByTimeAsync(0);
  expect(scans.slice(-3)).toEqual([[], ["com john"], []]);
  expect(choices()).toHaveLength(2);
  expect(box.value).toBe("jane@example.com john@example.com");
});

test("text inside a listed value says so and can't be added", async () => {
  const scans: string[][] = [];
  const box = await start(async (request) => {
    if (request.type === "scan") scans.push(request.phrases ?? []);
    return selectionReply(request);
  });
  await type(box, "jane@example.com john@example.com");
  const before = scans.length;
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  const input = root.querySelector<HTMLInputElement>(".maskadd input")!;
  input.value = "example.com";
  input.dispatchEvent(new Event("input"));
  expect(root.querySelector(".maskadd span")!.textContent).toBe(
    "Already listed",
  );
  expect(
    root.querySelector<HTMLButtonElement>(".maskadd button")!.disabled,
  ).toBe(true);
  root
    .querySelector(".maskadd")!
    .dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.advanceTimersByTimeAsync(0);
  expect(scans).toHaveLength(before);
});

test("an added phrase stays flagged after edits while it's still in the draft", async () => {
  const scans: string[][] = [];
  const box = await start(async (request) => {
    if (request.type !== "scan" && request.type !== "select") return {};
    if (request.type === "scan") scans.push(request.phrases ?? []);
    const at = request.text.indexOf("Atlas");
    const added = request.phrases?.includes("Atlas") && at >= 0;
    return {
      seq: request.seq,
      enabled: true,
      counts: added ? { CUSTOM: 1 } : {},
      blockSends: true,
      previewId: "p",
      findings: added
        ? [
            {
              entityType: "CUSTOM",
              original: "Atlas",
              marker: "[[CUSTOM_A]]",
              start: at,
              end: at + 5,
              action: "replace",
              kept: false,
            },
          ]
        : [],
    };
  });
  await type(box, "Project Atlas launches");
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  const input = root.querySelector<HTMLInputElement>(".maskadd input")!;
  input.value = "Atlas";
  input.dispatchEvent(new Event("input"));
  root
    .querySelector(".maskadd")!
    .dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.advanceTimersByTimeAsync(0);
  await type(box, "Project Atlas launches today");
  expect(scans.at(-1)).toEqual(["Atlas"]);
  await type(box, "Project launches today");
  expect(scans.at(-1)).toEqual([]);
});

test("selection shows exact refreshed tokens, preserves choices on recheck and resets on edit", async () => {
  const box = await start(async (request) => selectionReply(request));
  await type(box, "jane@example.com john@example.com");
  choices()[1].focus();
  choices()[1].click();
  await vi.advanceTimersByTimeAsync(0);
  expect(choices()[1].getAttribute("aria-pressed")).toBe("true");
  expect(panelButton("pseudonymize").textContent).toBe("Mask 1");
  expect(
    document.querySelector("datafog-badge")!.shadowRoot!.activeElement,
  ).toBe(choices()[1]);
  await fromWorker({ type: "recheck" });
  await vi.advanceTimersByTimeAsync(0);
  expect(choices()[1].getAttribute("aria-pressed")).toBe("true");
  await type(box, "jane@example.com john@example.com!");
  expect(choices()[1].getAttribute("aria-pressed")).toBe("false");
});
test("row modes refresh the reservation and popup has no Always allow shortcut", async () => {
  const seen: Request[] = [];
  const box = await start(async (request) => {
    seen.push(request);
    return selectionReply(request);
  });
  await type(box, "jane@example.com john@example.com");
  choices()[1].click();
  await vi.advanceTimersByTimeAsync(0);
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  root
    .querySelector<HTMLInputElement>('li button[data-mode="redact"]')!
    .click();
  await vi.advanceTimersByTimeAsync(0);
  expect(seen).toContainEqual(
    expect.objectContaining({
      type: "select",
      keep: [{ start: 17, end: 33 }],
      redact: [{ start: 0, end: 16 }],
    }),
  );
  expect(root.querySelector(".allow")).toBeNull();
});
test("header buttons mask every value one way at once", async () => {
  const seen: Request[] = [];
  const box = await start(async (request) => {
    seen.push(request);
    return selectionReply(request);
  });
  await type(box, "jane@example.com john@example.com");
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  const all = (mode: string): HTMLButtonElement =>
    root.querySelector<HTMLButtonElement>(`.bulk button[data-mode="${mode}"]`)!;
  expect(all("replace").getAttribute("aria-pressed")).toBe("true");
  all("redact").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(seen.at(-1)).toEqual(
    expect.objectContaining({
      type: "select",
      keep: [],
      redact: [
        { start: 0, end: 16 },
        { start: 17, end: 33 },
      ],
    }),
  );
  expect(all("redact").getAttribute("aria-pressed")).toBe("true");
  expect(all("replace").getAttribute("aria-pressed")).toBe("false");
  expect(
    Array.from(
      root.querySelectorAll<HTMLInputElement>('li button[data-mode="redact"]'),
    ).map((radio) => radio.getAttribute("aria-pressed") === "true"),
  ).toEqual([true, true]);
  all("replace").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(seen.at(-1)).toEqual(
    expect.objectContaining({ type: "select", keep: [], redact: [] }),
  );
  expect(all("replace").getAttribute("aria-pressed")).toBe("true");
});
test("Keep all offers to close the unchanged draft and Mask all restores the action", async () => {
  const box = await start(async (request) => selectionReply(request));
  await type(box, "jane@example.com john@example.com");
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  const bulk = (mode: string) =>
    root.querySelector<HTMLButtonElement>(`.bulk [data-mode="${mode}"]`)!;
  choices()[1].click();
  await vi.advanceTimersByTimeAsync(0);
  expect(root.querySelector(".bulk [aria-pressed=true]")).toBeNull();
  bulk("keep").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(panelButton("pseudonymize").disabled).toBe(false);
  expect(panelButton("pseudonymize").textContent).toBe("Close (no changes)");
  expect(bulk("keep").getAttribute("aria-pressed")).toBe("true");
  bulk("replace").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(bulk("replace").getAttribute("aria-pressed")).toBe("true");
  expect(panelButton("pseudonymize").disabled).toBe(false);
  expect(panelButton("pseudonymize").textContent).toBe("Mask 2");
});

test("late selection response cannot restore a stale draft's checkbox choices or preview", async () => {
  let resolve!: (value: unknown) => void;
  const box = await start(async (request) =>
    request.type === "select"
      ? new Promise((done) => {
          resolve = done;
        })
      : selectionReply(request),
  );
  await type(box, "jane@example.com john@example.com");
  choices()[1].click();
  await type(box, "new draft");
  resolve({
    seq: 0,
    enabled: true,
    counts: { EMAIL: 2 },
    findings: CHOOSABLE.map((item) => ({ ...item, kept: true })),
    previewId: "stale",
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(box.value).toBe("new draft");
  expect(choices()[0].getAttribute("aria-pressed")).toBe("false");
  expect(panelButton("pseudonymize").textContent).toBe("Mask 2");
});

test("an expired preview restores Keep choices and offers Close when all details are kept", async () => {
  let fail = true;
  const box = await start(async (request) => {
    if (request.type === "select" && fail) {
      fail = false;
      return { error: "preview_expired" };
    }
    return selectionReply(request);
  });
  await type(box, "jane@example.com john@example.com");
  choices()[0].click();
  await vi.advanceTimersByTimeAsync(0);
  expect(choices()[0].getAttribute("aria-pressed")).toBe("true");
  expect(
    document
      .querySelector("datafog-badge")!
      .shadowRoot!.querySelector(".progress")!.textContent,
  ).toContain("preview was refreshed");
  choices()[1].click();
  await vi.advanceTimersByTimeAsync(0);
  expect(panelButton("pseudonymize").disabled).toBe(false);
  expect(
    Array.from(choices()).every(
      (choice) => choice.getAttribute("aria-pressed") === "true",
    ),
  ).toBe(true);
  expect(panelButton("pseudonymize").textContent).toBe("Close (no changes)");
  document
    .querySelector("datafog-badge")!
    .shadowRoot!.querySelector<HTMLButtonElement>('li [data-mode="replace"]')!
    .click();
  await vi.advanceTimersByTimeAsync(0);
  expect(panelButton("pseudonymize").disabled).toBe(false);
  expect(panelButton("pseudonymize").textContent).toBe("Mask 1");
});

test("choosing Always flag sends always-flag and shows a message if saving fails", async () => {
  const seen: Request[] = [];
  const box = await start(async (request) => {
    seen.push(request);
    if (request.type === "scan") {
      const hasPhrase = request.phrases?.includes("Project Atlas");
      return {
        seq: request.seq,
        enabled: true,
        blockSends: false,
        counts: hasPhrase ? { CUSTOM: 1 } : {},
        previewId: hasPhrase ? "p-flag" : undefined,
        findings: hasPhrase
          ? [
              {
                entityType: "CUSTOM",
                original: "Project Atlas",
                marker: "[[CUSTOM_A]]",
                start: 0,
                end: 13,
                action: "replace",
                kept: false,
              },
            ]
          : [],
      };
    }
    if (request.type === "apply") {
      return {
        text: "[[CUSTOM_A]] is secret",
        edits: [{ start: 0, end: 13, replacement: "[[CUSTOM_A]]" }],
        applied: true,
        replaced: 1,
        redacted: 0,
        saved: true,
      };
    }
    if (request.type === "always-flag") return { error: "vault_unavailable" };
    return {};
  });

  await type(box, "Project Atlas is secret");
  badge().dot.click();
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  const addInput = root.querySelector<HTMLInputElement>(".maskadd input")!;
  addInput.value = "Project Atlas";
  addInput.dispatchEvent(new Event("input", { bubbles: true }));
  root
    .querySelector<HTMLFormElement>(".maskadd")!
    .dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.advanceTimersByTimeAsync(0);

  const checkbox = root.querySelector<HTMLInputElement>(
    '.flagopt input[type="checkbox"]',
  )!;
  checkbox.checked = true;
  checkbox.dispatchEvent(new Event("change"));

  panelButton("pseudonymize").click();
  await vi.advanceTimersByTimeAsync(0);

  expect(seen).toContainEqual({
    type: "always-flag",
    phrases: ["Project Atlas"],
  });
  expect(seen.map((request) => request.type)).not.toContain("settings-save");
  expect(root.querySelector(".progress")!.textContent).toContain(
    "Couldn't save Always flag. Add the phrase in settings.",
  );
});
