import { afterEach, expect, test, vi } from "vitest";
import type { Span } from "@nationaldesignstudio/rampart";
import { ModelScanner, ScanSuperseded } from "./model";
import { scanRules } from "./detect";
import { rampartFindings, RampartSession } from "./rampart";

vi.mock("./detect", () => ({
  scanRules: vi.fn(async () => []),
  scanConfig: (entities: string[]) => ({ entities }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});
const span = (text: string, value: string, label: Span["label"]): Span => ({
  start: text.indexOf(value),
  end: text.indexOf(value) + value.length,
  text: value,
  label,
  score: 0.9,
  source: "ner",
});
test("accented components retain UTF-8, UTF-16 and codepoint coordinates after an emoji", () => {
  const text = "😀 Meet José Muñoz.";
  const [found] = rampartFindings(
    text,
    [span(text, "José", "GIVEN_NAME"), span(text, "Muñoz", "SURNAME")],
    ["PERSON"],
  );
  expect(found.matchedText).toBe("José Muñoz");
  expect(found.utf16Range).toEqual({ start: 8, end: 18 });
  expect(found.byteRange).toEqual({ start: 10, end: 22 });
  expect(found.codepointRange).toEqual({ start: 7, end: 17 });
});
test("address policy includes city state and ZIP and groups multiline components", () => {
  const text = "19 Cedar Road\nUnit 4\nBoston, MA 02110";
  const spans = [
    span(text, "19", "BUILDING_NUMBER"),
    span(text, "Cedar Road", "STREET_NAME"),
    span(text, "Unit 4", "SECONDARY_ADDRESS"),
    span(text, "Boston", "CITY"),
    span(text, "MA", "STATE"),
    span(text, "02110", "ZIP_CODE"),
  ];
  expect(rampartFindings(text, spans, ["ADDRESS"])[0].matchedText).toBe(text);
  expect(rampartFindings(text, spans, ["PERSON"])).toEqual([]);
});
test("rejects inconsistent and surrogate-splitting coordinates", () => {
  const text = "😀 Ana";
  expect(() =>
    rampartFindings(
      text,
      [{ ...span(text, "Ana", "GIVEN_NAME"), start: 1 }],
      ["PERSON"],
    ),
  ).toThrow("rampart_invalid_span");
});

test("combining marks remain part of the name span", () => {
  const text = "Zoe\u0308 Hartwell";
  const result = rampartFindings(
    text,
    [span(text, "Zoe", "GIVEN_NAME"), span(text, "Hartwell", "SURNAME")],
    ["PERSON"],
  );
  expect(result).toHaveLength(1);
  expect(result[0].matchedText).toBe(text);
});

test("street anchors cover intervening unclassified words without crossing columns or amounts", () => {
  const text = "7319 Hidden Willow Road";
  expect(
    rampartFindings(
      text,
      [
        span(text, "7319", "BUILDING_NUMBER"),
        span(text, "Willow Road", "STREET_NAME"),
      ],
      ["ADDRESS"],
    )[0].matchedText,
  ).toBe(text);
  for (const gap of ["\nHidden ", "  Hidden  ", " $32.90 ", " Balance: "]) {
    const separate = `7319${gap}Willow Road`;
    expect(
      rampartFindings(
        separate,
        [
          span(separate, "7319", "BUILDING_NUMBER"),
          span(separate, "Willow Road", "STREET_NAME"),
        ],
        ["ADDRESS"],
      ),
    ).toHaveLength(2);
  }
});

test("SDK name particle repair cannot turn a heading suffix into a name", () => {
  const text = "RECIPIENT\nElena Marquez";
  const result = rampartFindings(
    text,
    [span(text, "IENT\nElena", "GIVEN_NAME"), span(text, "Marquez", "SURNAME")],
    ["PERSON"],
  );
  expect(result[0].matchedText).toBe("Elena Marquez");
  const name = "Ana de la Cruz";
  expect(
    rampartFindings(name, [span(name, name, "SURNAME")], ["PERSON"])[0]
      .matchedText,
  ).toBe(name);
});

test("terminates the worker on error and rejects subsequent scans immediately", async () => {
  const posted: { id: number; text: string }[] = [];
  let terminated = 0;
  class FakeWorker extends EventTarget {
    postMessage(data: { id: number; text: string }) {
      posted.push(data);
      const reply =
        data.id === 0
          ? { id: data.id, spans: [] }
          : { id: data.id, error: "rampart_failed" };
      queueMicrotask(() =>
        this.dispatchEvent(new MessageEvent("message", { data: reply })),
      );
    }
    terminate() {
      terminated++;
    }
  }
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("chrome", {
    runtime: { getURL: (path: string) => `chrome-extension://test/${path}` },
  });

  const session = await RampartSession.open();
  await expect(session.scan("Ann", { entities: ["PERSON"] })).rejects.toThrow(
    "rampart_failed",
  );
  expect(session.status).toBe("error");
  expect(terminated).toBe(1);

  const countBefore = posted.length;
  await expect(session.scan("Ann", { entities: ["PERSON"] })).rejects.toThrow(
    "rampart_failed",
  );
  expect(posted.length).toBe(countBefore);
});

test("rejects immediately when scanning a closed RampartSession", async () => {
  let posted = 0;
  class FakeWorker extends EventTarget {
    postMessage(data: { id: number; text: string }) {
      posted++;
      queueMicrotask(() =>
        this.dispatchEvent(
          new MessageEvent("message", { data: { id: data.id, spans: [] } }),
        ),
      );
    }
    terminate() {}
  }
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("chrome", {
    runtime: { getURL: (path: string) => `chrome-extension://test/${path}` },
  });

  const session = await RampartSession.open();
  session.close();
  expect(session.status).toBe("closed");

  const countBefore = posted;
  await expect(session.scan("Ann", { entities: ["PERSON"] })).rejects.toThrow(
    "rampart_failed",
  );
  expect(posted).toBe(countBefore);
});

test("only identical recent chat drafts reuse inference, always applying fresh rules", async () => {
  const posted: string[] = [];
  class FakeWorker extends EventTarget {
    postMessage({ id, text }: { id: number; text: string }) {
      if (text) posted.push(text);
      const spans = text.startsWith("Ann")
        ? [span(text, "Ann", "GIVEN_NAME")]
        : [];
      queueMicrotask(() =>
        this.dispatchEvent(
          new MessageEvent("message", { data: { id, spans } }),
        ),
      );
    }
    terminate() {}
  }
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("chrome", { runtime: { getURL: (path: string) => path } });
  vi.useFakeTimers();
  let tab: number | undefined = 1;
  const config = { entities: ["PERSON"] };
  const session = await RampartSession.open(() =>
    tab === undefined
      ? undefined
      : { tabId: tab, controller: new AbortController() },
  );
  try {
    const before = await session.scan("Ann called", config);
    expect(before.findings[0].matchedText).toBe("Ann");
    await session.scan("[PERSON] called", config);
    const restored = await session.scan("Ann called", {
      ...config,
      deny: [{ phrase: "called", case_sensitive: false }],
    });
    expect(restored).toEqual(before);
    expect(scanRules).toHaveBeenLastCalledWith(
      "Ann called",
      ["PERSON"],
      ["called"],
    );
    expect(posted).toEqual(["Ann called", "[PERSON] called"]);
    await session.scan("Ann called", { entities: ["ADDRESS"] });
    tab = 2;
    await session.scan("Ann called", config);
    await vi.advanceTimersByTimeAsync(31000);
    await session.scan("Ann called", config);
    tab = undefined;
    await session.scan("Ann called", config);
    await session.scan("Ann called", config);
    expect(posted).toHaveLength(7);
  } finally {
    session.close();
    vi.useRealTimers();
  }
});

test("superseding a pending scan keeps the worker and the last verified inference usable", async () => {
  const controller = new AbortController();
  let current = controller;
  const cancellations: number[] = [];
  const requests: string[] = [];
  class FakeWorker extends EventTarget {
    postMessage(message: { id: number; text: string } | { cancel: number }) {
      if ("cancel" in message) {
        cancellations.push(message.cancel);
        return;
      }
      const { id, text } = message;
      requests.push(text);
      if (text === "edited") {
        controller.abort();
        return;
      }
      const spans = text ? [span(text, "Ann", "GIVEN_NAME")] : [];
      queueMicrotask(() =>
        this.dispatchEvent(
          new MessageEvent("message", { data: { id, spans } }),
        ),
      );
    }
    terminate() {}
  }
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("chrome", { runtime: { getURL: (path: string) => path } });
  const session = await RampartSession.open(() => ({
    tabId: 1,
    controller: current,
  }));
  const model = new ModelScanner(async () => session);
  try {
    const before = await model.scan("Ann", ["PERSON"]);
    expect(before[0].matchedText).toBe("Ann");
    await expect(model.scan("edited", ["PERSON"])).rejects.toBeInstanceOf(
      ScanSuperseded,
    );
    current = new AbortController();
    expect(await model.scan("Ann", ["PERSON"])).toEqual(before);
    expect(cancellations).toEqual([2]);
    expect(requests).toEqual(["", "Ann", "edited"]);
    expect(model.unavailable).toBe(false);
    expect(session.status).toBe("ready");
  } finally {
    session.close();
  }
});
