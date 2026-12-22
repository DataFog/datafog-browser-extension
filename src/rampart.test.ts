import { afterEach, expect, test, vi } from "vitest";
import type { Span } from "@nationaldesignstudio/rampart";
import type { Finding } from "@datafog/wasm";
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

/**
 * Open a session whose model answers each text with `answer`.
 *
 * @param answer The spans the model finds in a text, or null to never answer.
 * @param activeSignal Gives the signal that stops the check running now.
 * @returns The session, every text the model was given and its tab, and which
 *   tabs and reads it was told to forget or stop.
 */
async function sessionAnswering(
  answer: (text: string) => Span[] | null,
  activeSignal?: () => AbortSignal | undefined,
): Promise<{
  session: RampartSession;
  seen: string[];
  tabs: (number | undefined)[];
  forgets: (number | undefined)[];
  cancels: number[];
}> {
  const seen: string[] = [];
  const tabs: (number | undefined)[] = [];
  const forgets: (number | undefined)[] = [];
  const cancels: number[] = [];
  class FakeWorker extends EventTarget {
    postMessage(
      data:
        | { id: number; text: string; tab?: number }
        | { forget: true; tab?: number }
        | { cancel: number },
    ) {
      if ("forget" in data) {
        forgets.push(data.tab);
        return;
      }
      if ("cancel" in data) {
        cancels.push(data.cancel);
        return;
      }
      if (data.id > 0) {
        seen.push(data.text);
        tabs.push(data.tab);
      }
      const spans = data.id === 0 ? [] : answer(data.text);
      if (!spans) return;
      queueMicrotask(() =>
        this.dispatchEvent(
          new MessageEvent("message", { data: { id: data.id, spans } }),
        ),
      );
    }
    terminate() {}
  }
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("chrome", {
    runtime: { getURL: (path: string) => `chrome-extension://test/${path}` },
  });
  const session = await RampartSession.open(activeSignal);
  return { session, seen, tabs, forgets, cancels };
}

test("tells the model's Worker to forget what it read", async () => {
  const { session, forgets } = await sessionAnswering(() => []);
  session.forget(7);
  session.forget();
  expect(forgets).toEqual([7, undefined]);

  // A closed Worker has nothing left to forget
  session.close();
  session.forget();
  expect(forgets).toEqual([7, undefined]);
});

test("tells the Worker whose draft both reads are from", async () => {
  const { session, tabs } = await sessionAnswering((input) =>
    input.includes("Ann") ? [span(input, "Ann", "GIVEN_NAME")] : [],
  );
  await session.scan("Ann", { entities: ["PERSON"] }, 7);
  await session.scan("Ann", { entities: ["PERSON"] });
  expect(tabs).toEqual([7, 7, undefined, undefined]);
});

test("finds in one check what the model sees only once other values are hidden", async () => {
  const text = "Ann Lee wrote to Bob Kim.";
  // Like the real model, Bob is clear only once Ann is out of the way
  const { session, seen } = await sessionAnswering((input) =>
    input.includes("Ann")
      ? [span(input, "Ann", "GIVEN_NAME"), span(input, "Lee", "SURNAME")]
      : input.includes("Bob")
        ? [span(input, "Bob", "GIVEN_NAME"), span(input, "Kim", "SURNAME")]
        : [],
  );
  const { findings } = await session.scan(text, { entities: ["PERSON"] });
  expect(findings.map((finding) => finding.matchedText)).toEqual([
    "Ann Lee",
    "Bob Kim",
  ]);
  expect(seen).toEqual([text, "        wrote to Bob Kim."]);
});

test("hides values the rules found from the model after its first read", async () => {
  const text = "Ann at ann@example.com";
  const email = "ann@example.com";
  const start = text.indexOf(email);
  const range = { start, end: start + email.length };
  const found: Finding = {
    entityType: "EMAIL",
    matchedText: email,
    detectorName: "test",
    utf16Range: range,
    byteRange: range,
    codepointRange: range,
  };
  vi.mocked(scanRules).mockResolvedValueOnce([found]);
  const { session, seen } = await sessionAnswering(() => []);
  await session.scan(text, { entities: ["PERSON", "EMAIL"] });
  expect(seen).toEqual([text, "Ann at " + " ".repeat(email.length)]);
});

test("reads the text at most twice in one check", async () => {
  const text = "Ann Bea Cal Dee Eve Fay";
  // Always finds the first name still showing
  const { session, seen } = await sessionAnswering((input) => {
    const name = input.match(/[A-Z][a-z]+/)?.[0];
    return name ? [span(input, name, "GIVEN_NAME")] : [];
  });
  const { findings } = await session.scan(text, { entities: ["PERSON"] });
  expect(findings.map((finding) => finding.matchedText)).toEqual([
    "Ann",
    "Bea",
  ]);
  expect(seen).toHaveLength(2);
});

test("finds a name again everywhere else it's written", async () => {
  const text = "Driver Miller signed. Miller drove.";
  // The model sees only the first one as a name
  const { session, seen } = await sessionAnswering((input) =>
    input.startsWith("Driver Miller") ? [span(input, "Miller", "SURNAME")] : [],
  );
  const { findings } = await session.scan(text, { entities: ["PERSON"] });
  expect(findings.map((finding) => finding.utf16Range.start)).toEqual([7, 22]);
  expect(seen).toHaveLength(2);
});

test.each([
  { read: "first", stopped: "Ann", cancelled: 1 },
  { read: "second", stopped: "   ", cancelled: 2 },
])(
  "a newer check stops the $read read and keeps the model usable",
  async ({ stopped, cancelled }) => {
    let controller = new AbortController();
    let stop = true;
    const { session, seen, cancels } = await sessionAnswering(
      (input) => {
        if (stop && input === stopped) {
          queueMicrotask(() => controller.abort());
          return null;
        }
        return input === "Ann" ? [span(input, "Ann", "GIVEN_NAME")] : [];
      },
      () => controller.signal,
    );
    const model = new ModelScanner(async () => session);

    await expect(model.scan("Ann", ["PERSON"])).rejects.toBeInstanceOf(
      ScanSuperseded,
    );
    expect(cancels).toEqual([cancelled]);
    expect(seen).toHaveLength(cancelled);
    expect(model.unavailable).toBe(false);
    expect(session.status).toBe("ready");

    stop = false;
    controller = new AbortController();
    const found = await model.scan("Ann", ["PERSON"]);
    expect(found.map((finding) => finding.matchedText)).toEqual(["Ann"]);
  },
);

test("a check stopped before its first read never reaches the model", async () => {
  const { session, seen } = await sessionAnswering(
    () => [],
    () => AbortSignal.abort(),
  );
  await expect(
    session.scan("Ann", { entities: ["PERSON"] }),
  ).rejects.toBeInstanceOf(ScanSuperseded);
  expect(seen).toEqual([]);
});
