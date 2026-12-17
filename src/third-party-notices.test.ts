import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function lockedVersion(pkgPath: string): string {
  const parsed: unknown = JSON.parse(readFileSync("package-lock.json", "utf8"));
  if (!isRecord(parsed) || !isRecord(parsed.packages))
    throw new Error("Invalid package-lock.json");
  const entry = parsed.packages[pkgPath];
  const version =
    isRecord(entry) && typeof entry.version === "string"
      ? entry.version
      : undefined;
  if (!version) throw new Error(`Missing ${pkgPath} in package-lock.json`);
  return version;
}

test("shipped third-party notices match package-lock.json versions", () => {
  const thirdParty = readFileSync("THIRD_PARTY_NOTICES.md", "utf8");
  const ortLicense = readFileSync("licenses/rampart/ORT-LICENSE", "utf8");
  const pdfNotices = readFileSync("PDF_NOTICES.md", "utf8");
  const liteparseReadme = readFileSync("licenses/liteparse/README.md", "utf8");

  const lucide = lockedVersion("node_modules/lucide");
  const transformers = lockedVersion("node_modules/@huggingface/transformers");
  // Rampart's worker bundles the nested ORT resolved by @huggingface/transformers.
  const nestedOrt = lockedVersion(
    "node_modules/@huggingface/transformers/node_modules/onnxruntime-web",
  );
  const liteparse = lockedVersion("node_modules/@llamaindex/liteparse-wasm");

  expect(thirdParty).toContain(`## Lucide ${lucide}`);
  expect(thirdParty).toContain(`**Transformers.js ${transformers}**`);
  expect(thirdParty).toMatch(
    new RegExp(
      `\\*\\*ONNX Runtime Web\\s+${nestedOrt.replace(/[.+]/g, "\\$&")}\\*\\*`,
    ),
  );
  expect(ortLicense).toContain(`ONNX Runtime Web v${nestedOrt}`);
  expect(pdfNotices).toContain(`@llamaindex/liteparse-wasm ${liteparse}`);
  expect(liteparseReadme).toContain(`LiteParse ${liteparse}`);

  const pdfCommit = pdfNotices.match(/source revision ([0-9a-f]{40})/i)?.[1];
  const readmeCommit = liteparseReadme.match(
    /source commit ([0-9a-f]{40})/i,
  )?.[1];
  expect(pdfCommit).toBeTruthy();
  expect(readmeCommit).toBe(pdfCommit);
});

test("LiteParse Rust notice inventory references existing text files", () => {
  const rustDir = "licenses/liteparse/rust";
  const parsed: unknown = JSON.parse(
    readFileSync(path.join(rustDir, "inventory.json"), "utf8"),
  );
  expect(Array.isArray(parsed)).toBe(true);
  if (!Array.isArray(parsed)) return;
  expect(parsed.length).toBeGreaterThan(0);
  for (const entry of parsed) {
    expect(isRecord(entry) && Array.isArray(entry.notices)).toBe(true);
    if (!isRecord(entry) || !Array.isArray(entry.notices)) continue;
    expect(entry.notices.length).toBeGreaterThan(0);
    for (const notice of entry.notices) {
      expect(isRecord(notice) && typeof notice.text === "string").toBe(true);
      if (!isRecord(notice) || typeof notice.text !== "string") continue;
      expect(existsSync(path.join(rustDir, notice.text))).toBe(true);
    }
  }
});
