// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { setupUpdateControl } from "./update-control";

const check = vi.fn<() => Promise<chrome.runtime.RequestUpdateCheckResult>>();
const getSelf = vi.fn(async () => ({ installType: "normal" }));
let changed: (updates: object, area: string) => void;
let pendingUpdate: string | undefined;
const button = (id: string) =>
  document.querySelector<HTMLButtonElement>("#" + id)!;
const status = () => document.getElementById("update-status")!.textContent;

beforeEach(() => {
  check.mockReset();
  getSelf.mockClear();
  pendingUpdate = undefined;
  vi.stubGlobal("chrome", {
    runtime: {
      requestUpdateCheck: check,
      getManifest: () => ({ version: "1.3.0" }),
    },
    management: { getSelf },
    storage: {
      local: {
        get: async () => ({ pendingUpdate }),
        set: async (items: { pendingUpdate: string }) => {
          pendingUpdate = items.pendingUpdate;
        },
      },
      onChanged: {
        addListener: (fn: typeof changed) => {
          changed = fn;
        },
      },
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

async function open(page: string, apply = vi.fn(async () => false)) {
  document.body.innerHTML = readFileSync(page + ".html", "utf8")
    .split("<body>")[1]
    .split("<script")[0];
  setupUpdateControl(apply);
  await Promise.resolve();
}

test.each(["panel", "options"])(
  "%s offers a saved download and allows retry after a deferral",
  async (page) => {
    pendingUpdate = "1.4.0";
    const apply = vi
      .fn(async () => false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    await open(page, apply);
    expect(button("update").hidden).toBe(false);
    expect(button("update-version").textContent).toBe("1.4.0");
    expect(check).not.toHaveBeenCalled();
    button("update-now").click();
    await vi.waitFor(() => expect(status()).toContain("Finish"));
    button("update-now").click();
    expect(apply).toHaveBeenCalledTimes(2);
  },
);

test("checks on panel open and responds to a later download", async () => {
  pendingUpdate = "1.2.0";
  check.mockResolvedValue({ status: "no_update" });
  await open("panel");
  expect(check).toHaveBeenCalledOnce();
  expect(button("update").hidden).toBe(true);
  changed({ pendingUpdate: { newValue: "1.4.0" } }, "local");
  expect(button("update").hidden).toBe(false);
});

test.each([
  ["no_update", "No updates"],
  ["throttled", "Try again"],
] as const)(
  "manual %s check leaves retry available",
  async (result, message) => {
    check.mockResolvedValue({ status: result });
    await open("options");
    expect(check).not.toHaveBeenCalled();
    button("check-update").click();
    await vi.waitFor(() => expect(status()).toContain(message));
    expect(button("check-update").disabled).toBe(false);
  },
);

test("an unpacked copy explains how to update without a Store check", async () => {
  getSelf.mockResolvedValueOnce({ installType: "development" });
  await open("options");
  button("check-update").click();
  await vi.waitFor(() => expect(status()).toContain("Reload"));
  expect(check).not.toHaveBeenCalled();
});

test("an offline check can be retried, then offers a newer version", async () => {
  check
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({ status: "update_available", version: "1.4.0" });
  await open("options");
  button("check-update").click();
  await vi.waitFor(() => expect(status()).toContain("Couldn’t"));
  button("check-update").click();
  await vi.waitFor(() => expect(button("update").hidden).toBe(false));
  expect(button("check-update").hidden).toBe(true);
  expect(pendingUpdate).toBe("1.4.0");
});
