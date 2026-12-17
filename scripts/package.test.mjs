import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  REQUIRED_ENTRIES,
  verifyArchive,
  verifyArchiveEntries,
} from "./package.mjs";

describe("verifyArchiveEntries", () => {
  it("accepts an archive with all required notices and manifest at root", () => {
    expect(() =>
      verifyArchiveEntries([...REQUIRED_ENTRIES, "background.js"]),
    ).not.toThrow();
  });

  it("rejects missing required notices including legal READMEs", () => {
    for (const required of REQUIRED_ENTRIES) {
      const entries = REQUIRED_ENTRIES.filter((entry) => entry !== required);
      expect(() => verifyArchiveEntries(entries)).toThrow(required);
    }
  });

  it("rejects any .d.ts file in the archive", () => {
    expect(() =>
      verifyArchiveEntries([...REQUIRED_ENTRIES, "fogvault/index.d.ts"]),
    ).toThrow(/\.d\.ts/);
  });

  it("rejects assets/onboarding/README.md in the archive", () => {
    expect(() =>
      verifyArchiveEntries([
        ...REQUIRED_ENTRIES,
        "assets/onboarding/README.md",
      ]),
    ).toThrow("assets/onboarding/README.md");
  });
});

function withTempZip(run) {
  const dir = mkdtempSync(path.join(tmpdir(), "datafog-package-test-"));
  const zip = path.join(dir, "datafog-1.0.0.zip");
  writeFileSync(zip, "zip");
  try {
    run(zip);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("verifyArchive", () => {
  it("deletes the zip and rethrows when listing fails", () => {
    withTempZip((zip) => {
      expect(() =>
        verifyArchive(zip, () => {
          throw new Error("unzip failed");
        }),
      ).toThrow("unzip failed");
      expect(existsSync(zip)).toBe(false);
    });
  });

  it("deletes the zip and rethrows when verification fails", () => {
    withTempZip((zip) => {
      expect(() =>
        verifyArchive(zip, () => [...REQUIRED_ENTRIES, "fogvault/index.d.ts"]),
      ).toThrow(/\.d\.ts/);
      expect(existsSync(zip)).toBe(false);
    });
  });

  it("keeps the zip when verification passes", () => {
    withTempZip((zip) => {
      expect(() =>
        verifyArchive(zip, () => [...REQUIRED_ENTRIES, "background.js"]),
      ).not.toThrow();
      expect(existsSync(zip)).toBe(true);
    });
  });
});
