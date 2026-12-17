import { describe, expect, it } from "vitest";
import { REQUIRED_ENTRIES, verifyArchiveEntries } from "./package.mjs";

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
