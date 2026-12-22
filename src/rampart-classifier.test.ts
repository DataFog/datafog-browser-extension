import { expect, test, vi } from "vitest";
import { detectNer, type TokenClassifier } from "@nationaldesignstudio/rampart";
import { indexedClassifier, TabAnswers } from "./rampart-classifier";

test("repeated numeric subwords use the classified token's index, never text search", async () => {
  const text = "Balance $7,731.20; 7319 Willow Road";
  const classifier: TokenClassifier = Object.assign(
    vi.fn(async (_text: string, options?: { aggregation_strategy?: string }) =>
      options?.aggregation_strategy
        ? [
            {
              entity_group: "BUILDING_NUMBER",
              score: 0.99,
              word: "73",
              start: undefined!,
              end: undefined!,
            },
          ]
        : [
            {
              entity: "B-BUILDING_NUMBER",
              score: 0.99,
              index: 9,
              word: "73",
              start: undefined!,
              end: undefined!,
            },
          ],
    ),
    {
      tokenize: () => [
        "balance",
        "$",
        "7",
        ",",
        "73",
        "##1",
        ".",
        "20",
        "73",
        "##19",
        "willow",
        "road",
      ],
    },
  );
  const wrong = await detectNer(text, classifier);
  const correct = await detectNer(text, indexedClassifier(classifier));
  expect(wrong[0].start).toBe(text.indexOf("731.20"));
  expect(correct[0].start).toBe(text.indexOf("7319"));
  expect(correct[0].text).toBe("73");
});

/**
 * A model stand-in that counts a token per word and finds nothing.
 *
 * @returns The classifier and its mock.
 */
function wordModel() {
  const read = vi.fn(async (_text: string) => []);
  const classifier: TokenClassifier = Object.assign(read, {
    countTokens: (text: string) => text.match(/\S+/g)?.length ?? 0,
  });
  return { classifier, read };
}

test("answers a window it has read before without the model", async () => {
  const { classifier, read } = wordModel();
  const answers = new TabAnswers(classifier, 2);
  const cached = answers.for(1);

  await cached("one");
  await cached("one");
  expect(read).toHaveBeenCalledOnce();

  // The least recently used window is dropped first
  await cached("two");
  await cached("one");
  await cached("three");
  await cached("one");
  expect(read).toHaveBeenCalledTimes(3);
  await cached("two");
  expect(read).toHaveBeenCalledTimes(4);

  answers.forget(1);
  await answers.for(1)("two");
  expect(read).toHaveBeenCalledTimes(5);
  expect(cached.countTokens).toBe(classifier.countTokens);
});

test("doesn't keep a failed read", async () => {
  const { classifier, read } = wordModel();
  const cached = new TabAnswers(classifier).for(1);
  read.mockRejectedValueOnce(new Error("model"));

  await expect(cached("one")).rejects.toThrow("model");
  await cached("one");
  expect(read).toHaveBeenCalledTimes(2);
});

test("reads only the last window again after typing at the end", async () => {
  const { classifier, read } = wordModel();
  const cached = new TabAnswers(classifier).for(1);
  const draft = Array.from({ length: 1200 }, (_, word) => `w${word}`).join(" ");

  await detectNer(draft, cached);
  const windows = read.mock.calls.length;
  expect(windows).toBeGreaterThan(2);

  read.mockClear();
  await detectNer(`${draft} Ann`, cached);
  expect(read).toHaveBeenCalledOnce();
  expect(read.mock.calls[0][0]).toMatch(/ Ann$/);
});

test("a stopped read keeps only the windows it finished", async () => {
  const { classifier, read } = wordModel();
  const cached = new TabAnswers(classifier).for(1);
  let stopped = false;
  const stoppable = indexedClassifier(cached, () => stopped);

  await stoppable("one");
  stopped = true;
  await expect(stoppable("two")).rejects.toThrow("superseded");
  expect(read).toHaveBeenCalledOnce();

  stopped = false;
  await stoppable("one");
  await stoppable("two");
  expect(read).toHaveBeenCalledTimes(2);
});

test("a stop that arrives during a long read skips the windows left", async () => {
  const { classifier, read } = wordModel();
  const draft = Array.from({ length: 1200 }, (_, word) => `w${word}`).join(" ");
  let stopped = false;
  // Like a message to the Worker, it's only seen once the read pauses
  read.mockImplementationOnce(async () => {
    setTimeout(() => (stopped = true));
    return [];
  });

  await expect(
    detectNer(
      draft,
      indexedClassifier(classifier, () => stopped),
    ),
  ).rejects.toThrow("superseded");
  expect(read).toHaveBeenCalledOnce();
});

test("keeps each tab's answers apart, and forgets one tab or all of them", async () => {
  const { classifier, read } = wordModel();
  const answers = new TabAnswers(classifier);
  await answers.for(1)("one");
  await answers.for(2)("one");
  expect(read).toHaveBeenCalledTimes(2);

  answers.forget(1);
  await answers.for(2)("one");
  expect(read).toHaveBeenCalledTimes(2);
  await answers.for(1)("one");
  expect(read).toHaveBeenCalledTimes(3);

  answers.forget();
  await answers.for(1)("one");
  await answers.for(2)("one");
  expect(read).toHaveBeenCalledTimes(5);
});

test("keeps nothing for text that isn't a tab's draft", async () => {
  const { classifier, read } = wordModel();
  const answers = new TabAnswers(classifier);
  await answers.for()("one");
  await answers.for()("one");
  await answers.for(1)("one");
  expect(read).toHaveBeenCalledTimes(3);
});

test("drops the least recently used tab first", async () => {
  const { classifier, read } = wordModel();
  const answers = new TabAnswers(classifier, 64, 2);
  await answers.for(1)("one");
  await answers.for(2)("one");
  await answers.for(1)("one");
  await answers.for(3)("one");
  expect(read).toHaveBeenCalledTimes(3);
  await answers.for(1)("one");
  expect(read).toHaveBeenCalledTimes(3);
  await answers.for(2)("one");
  expect(read).toHaveBeenCalledTimes(4);
});

test("a read that finishes after its tab is forgotten isn't kept", async () => {
  const { classifier, read } = wordModel();
  const answers = new TabAnswers(classifier);
  const reading = answers.for(1)("one");
  answers.forget(1);
  await reading;
  await answers.for(1)("one");
  expect(read).toHaveBeenCalledTimes(2);
});
