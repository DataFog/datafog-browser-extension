/**
 * Where the PDF 112 evaluation fixtures live. They're in the
 * DataFog/datafog-test-fixtures repo, cloned next to this one, or at the path
 * in DATAFOG_FIXTURES.
 */
import { existsSync } from "node:fs";
import path from "node:path";

const root = path.resolve(
  process.env.DATAFOG_FIXTURES ?? "../datafog-test-fixtures",
);

/** The folder holding issue-112.pdf and evaluation/. */
export const pdf112 = path.join(root, "browser-extension", "pdf-112");

/** Whether the fixtures are present. */
export const hasPdf112 = existsSync(
  path.join(pdf112, "evaluation", "manifest.json"),
);
