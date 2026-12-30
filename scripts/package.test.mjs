import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CORE_WASM_ENTRY,
  REQUIRED_ENTRIES,
  verifyArchive,
  verifyArchiveEntries,
  verifyNoRemoteCode,
} from "./package.mjs";

const VALID_ENTRIES = [...REQUIRED_ENTRIES, CORE_WASM_ENTRY, "background.js"];

describe("verifyArchiveEntries", () => {
  it("accepts an archive with all required notices, manifest, and shared wasm", () => {
    expect(() => verifyArchiveEntries(VALID_ENTRIES)).not.toThrow();
  });

  it("rejects missing required notices including legal READMEs", () => {
    for (const required of REQUIRED_ENTRIES) {
      const entries = VALID_ENTRIES.filter((entry) => entry !== required);
      expect(() => verifyArchiveEntries(entries)).toThrow(required);
    }
  });

  it("rejects a missing datafog_wasm_bg.wasm", () => {
    const entries = VALID_ENTRIES.filter((entry) => entry !== CORE_WASM_ENTRY);
    expect(() => verifyArchiveEntries(entries)).toThrow(CORE_WASM_ENTRY);
  });

  it("rejects a duplicate datafog_wasm_bg.wasm", () => {
    expect(() =>
      verifyArchiveEntries([...VALID_ENTRIES, "dist/datafog_wasm_bg.wasm"]),
    ).toThrow(/exactly one datafog_wasm_bg\.wasm/);
  });

  it("rejects datafog_wasm_bg.wasm at the wrong path", () => {
    const entries = VALID_ENTRIES.map((entry) =>
      entry === CORE_WASM_ENTRY ? "dist/datafog_wasm_bg.wasm" : entry,
    );
    expect(() => verifyArchiveEntries(entries)).toThrow(CORE_WASM_ENTRY);
  });

  it("rejects any .d.ts file in the archive", () => {
    expect(() =>
      verifyArchiveEntries([...VALID_ENTRIES, "fogvault/index.d.ts"]),
    ).toThrow(/\.d\.ts/);
  });

  it("rejects assets/onboarding/README.md in the archive", () => {
    expect(() =>
      verifyArchiveEntries([...VALID_ENTRIES, "assets/onboarding/README.md"]),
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
        verifyArchive(zip, () => [...VALID_ENTRIES, "fogvault/index.d.ts"]),
      ).toThrow(/\.d\.ts/);
      expect(existsSync(zip)).toBe(false);
    });
  });

  it("keeps the zip when verification passes", () => {
    withTempZip((zip) => {
      expect(() => verifyArchive(zip, () => VALID_ENTRIES)).not.toThrow();
      expect(existsSync(zip)).toBe(true);
    });
  });
});

it("rejects a build that refers to remotely hosted code", () => {
  const dist = mkdtempSync(path.join(tmpdir(), "datafog-remote-test-"));
  const script = path.join(dist, "worker.js");
  try {
    writeFileSync(script, "// https://github.com/huggingface/transformers.js/");
    expect(() => verifyNoRemoteCode(dist)).not.toThrow();
    for (const url of [
      "https://cdn.jsdelivr.net/npm/onnxruntime-web/dist/",
      "https://example.com/runtime.mjs",
    ]) {
      writeFileSync(script, `load("${url}")`);
      expect(() => verifyNoRemoteCode(dist)).toThrow("remotely hosted code");
    }
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
});
