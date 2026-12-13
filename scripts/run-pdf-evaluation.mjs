/** Serial, cold-profile browser evaluation; weights and document content stay local. */
import { spawnSync } from "node:child_process";
function run(script, args = [], env = {}) {
  const result = spawnSync(process.execPath, [script, ...args], {
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
run("build.mjs");
for (const split of ["issue", "development", "validation", "challenge"])
  run(
    "node_modules/@playwright/test/cli.js",
    ["test", "e2e/pdf-112.spec.ts", "--workers=1"],
    {
      PDF_CORPUS: split === "issue" ? "" : "1",
      PDF_VALIDATION: split === "validation" ? "1" : "",
      PDF_CHALLENGE: split === "challenge" ? "1" : "",
    },
  );
run("scripts/evaluate-pdf-evidence.mjs");
