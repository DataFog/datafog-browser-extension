import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { HOST_TOKENS } from "./tokens";

const THEME_CSS = readFileSync("theme.css", "utf8");
const SKIP = new Set(["sans", "mono", "raised", "circle-border"]);

/**
 * Extract custom property declarations from a CSS rule body.
 *
 * @param block The rule body text.
 * @param prefix Leading token prefix to strip (`--` or `--df-`).
 * @returns Map of token names to raw CSS values.
 */
function parseDecls(block: string, prefix: string): Record<string, string> {
  const result: Record<string, string> = {};
  const pattern = /(--[a-z0-9-]+)\s*:\s*([^;]+);/g;
  for (const match of block.matchAll(pattern)) {
    const [, name, value] = match;
    if (name.startsWith(prefix)) {
      result[name.slice(prefix.length)] = value.trim();
    }
  }
  return result;
}

/**
 * Extract a CSS rule body matching a pattern, failing if not found once.
 *
 * @param css Stylesheet source.
 * @param pattern Pattern with one capture group for the rule body.
 * @param label Human-readable block name for assertions.
 * @returns The captured block body.
 */
function extractBlock(css: string, pattern: RegExp, label: string): string {
  const matches = [...css.matchAll(pattern)];
  expect(matches, `expected one ${label} block`).toHaveLength(1);
  return matches[0][1];
}

/**
 * Resolve var(--...) references within a token map.
 *
 * @param tokens Token map with prefix already stripped.
 * @param prefix Prefix used inside var() calls (`--` or `--df-`).
 * @returns Token map with all var() references expanded.
 */
function resolveVars(
  tokens: Record<string, string>,
  prefix: string,
): Record<string, string> {
  const resolved: Record<string, string> = {};
  const lookup = (name: string, seen: Set<string>): string => {
    if (name in resolved) return resolved[name];
    if (seen.has(name)) throw new Error(`Cyclic var() for ${prefix}${name}`);
    const raw = tokens[name];
    if (raw === undefined)
      throw new Error(`Missing token ${prefix}${name} in var() resolution`);
    seen.add(name);
    const expanded = raw.replaceAll(
      /var\((--[a-z0-9-]+)\)/g,
      (_, ref: string) =>
        ref.startsWith(prefix) ? lookup(ref.slice(prefix.length), seen) : ref,
    );
    seen.delete(name);
    resolved[name] = expanded;
    return expanded;
  };
  for (const name of Object.keys(tokens)) lookup(name, new Set());
  return resolved;
}

/**
 * Normalize CSS color and length strings for semantic equality.
 *
 * @param value Resolved CSS value.
 * @returns Normalized string (lowercase 6-digit hex, canonical rgb numbers).
 */
function normalizeValue(value: string): string {
  const trimmed = value.trim().replaceAll(/\s+/g, " ");
  if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
    const [, r, g, b] = trimmed.toLowerCase();
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed.toLowerCase();
  if (/^rgb\(/i.test(trimmed)) {
    return trimmed
      .toLowerCase()
      .replaceAll(/\d*\.?\d+/g, (num) => String(Number(num)));
  }
  return trimmed.toLowerCase();
}

/**
 * Extract light, media-dark, and explicit-dark token blocks from a stylesheet.
 *
 * @param css Stylesheet source.
 * @param selectors Selector patterns for the three blocks.
 * @param prefix Custom property prefix (`--` or `--df-`).
 * @returns Resolved token maps for light and both dark blocks.
 */
function parseThemeBlocks(
  css: string,
  selectors: { light: RegExp; mediaDark: RegExp; explicitDark: RegExp },
  prefix: string,
) {
  const lightRaw = parseDecls(
    extractBlock(css, selectors.light, `${prefix} light`),
    prefix,
  );
  const mediaDarkRaw = parseDecls(
    extractBlock(css, selectors.mediaDark, `${prefix} media dark`),
    prefix,
  );
  const explicitDarkRaw = parseDecls(
    extractBlock(css, selectors.explicitDark, `${prefix} explicit dark`),
    prefix,
  );
  return {
    light: resolveVars(lightRaw, prefix),
    mediaDark: resolveVars({ ...lightRaw, ...mediaDarkRaw }, prefix),
    explicitDark: resolveVars({ ...lightRaw, ...explicitDarkRaw }, prefix),
  };
}

test("HOST_TOKENS stays in step with theme.css in light and both dark blocks", () => {
  const theme = parseThemeBlocks(
    THEME_CSS,
    {
      light: /:root\s*\{([^}]*)\}/g,
      mediaDark:
        /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\)\s*\{([^}]*)\}\s*\}/g,
      explicitDark: /:root\[data-theme="dark"\]\s*\{([^}]*)\}/g,
    },
    "--",
  );
  const shadow = parseThemeBlocks(
    HOST_TOKENS,
    {
      light: /:host\s*\{([^}]*)\}/g,
      mediaDark:
        /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:host\(:not\(\[data-theme="light"\]\)\)\s*\{([^}]*)\}\s*\}/g,
      explicitDark: /:host\(\[data-theme="dark"\]\)\s*\{([^}]*)\}/g,
    },
    "--df-",
  );

  expect(shadow.light).not.toHaveProperty("radius-control");
  expect(shadow.light).not.toHaveProperty("radius-panel");

  for (const mode of ["light", "mediaDark", "explicitDark"] as const) {
    const shared = Object.keys(shadow[mode]).filter(
      (name) => !SKIP.has(name) && name in theme[mode],
    );
    expect(shared.length).toBeGreaterThanOrEqual(12);
    for (const name of shared) {
      expect(
        normalizeValue(shadow[mode][name]),
        `${mode} --df-${name} should match theme.css --${name}`,
      ).toBe(normalizeValue(theme[mode][name]));
    }
  }
});
