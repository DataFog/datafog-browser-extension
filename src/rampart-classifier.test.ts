import { expect, test, vi } from "vitest";
import { detectNer, type TokenClassifier } from "@nationaldesignstudio/rampart";
import { indexedClassifier } from "./rampart-classifier";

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
