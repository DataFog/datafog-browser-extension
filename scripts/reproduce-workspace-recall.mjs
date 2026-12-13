/** Isolate a secondary, pre-existing risk found during the PDF evaluation.
 * A model's partial numeric address, once saved, is recalled inside money.
 * This intentionally uses an in-memory synthetic workspace, never a user vault.
 */
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { init, Workspace } from "@datafog/wasm";
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url) =>
  new Response(readFileSync(fileURLToPath(url)), {
    headers: { "Content-Type": "application/wasm" },
  });
try {
  await init();
} finally {
  globalThis.fetch = originalFetch;
}
const id = (n) => new Uint8Array(16).fill(n);
const workspace = Workspace.create(id(1), id(2));
const partial = {
  entityType: "ADDRESS",
  matchedText: "16",
  range: { unit: "utf8_bytes", start: 0, end: 2 },
};
const plan = workspace.prepare("16 Garden Road", [partial], id(3));
const { expectedHead, candidateHead } = plan.heads();
// Saving only to a local memory buffer simulates the trusted host's persistence.
const saved = plan.exportCandidateBundle();
const reloaded = Workspace.openBundle(saved);
workspace.activateSaved(plan, expectedHead, candidateHead);
const text = "A purchase costs $16.22.";
const review = reloaded.review({
  text,
  scannerFindings: [],
  userSelections: [],
});
mkdirSync("output/pdf-112", { recursive: true });
writeFileSync(
  "output/pdf-112/workspace-recall.json",
  JSON.stringify(
    { seed: { text: "16 Garden Road", finding: partial }, text, review },
    null,
    2,
  ) + "\n",
);
console.log(
  review.candidates.map((c) => ({
    text: c.finding.matchedText,
    selected: c.selected,
    sources: c.sources,
    range: c.utf16Range,
  })),
);
workspace.close();
reloaded.close();
