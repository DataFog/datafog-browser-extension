/** Synthetic dry run only. No vault, file input, export or storage access. */
import assert from "node:assert/strict";
const state = {
  mappings: [
    { id: 1, legacy: true, recall: true },
    { id: 2, legacy: true, recall: true },
    { id: 3, legacy: false, recall: false },
  ],
  rules: [4],
  exceptions: [5],
};
function stage(source, choices, supported) {
  // Work on a copy. An interruption before approval cannot modify the source.
  const next = structuredClone(source);
  for (const [id, choice] of choices) {
    const mapping = next.mappings.find((entry) => entry.id === id);
    assert(mapping?.legacy, "Only legacy matches can be reviewed");
    if (choice === "retain") continue;
    assert(
      supported,
      "Adapter cannot preserve restoration while disabling recall",
    );
    assert(choice === "rule" || choice === "stop");
    if (choice === "rule" && !next.rules.includes(id)) next.rules.push(id);
    mapping.recall = false;
  }
  return next;
}
const choices = [
  [1, "rule"],
  [2, "stop"],
];
const original = structuredClone(state);
assert.deepEqual(stage(state, [], false), original);
assert.throws(() => stage(state, choices, false));
assert.throws(() => stage(state, [...choices, [3, "stop"]], true));
assert.deepEqual(state, original);
const staged = stage(state, choices, true);
assert.deepEqual(stage(staged, choices, true), staged);
assert.deepEqual(staged.rules, [4, 1]);
assert.deepEqual(staged.exceptions, [5]);
assert(staged.mappings.every((m) => !m.recall));
assert.deepEqual(state, original);
console.log("Synthetic planning checks passed. No vault changes.");
