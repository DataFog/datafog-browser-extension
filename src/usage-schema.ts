// Complete wire vocabulary. No user-supplied properties or dimensions.
export const USAGE_EVENTS = [
  "extension_installed",
  "onboarding_completed",
  "first_successful_masking",
  "pdf_processed",
  "pdf_review_completed",
  "manual_mask_applied",
  "automatic_finding_dismissed",
  "reversible_masking_used",
  "restoration_completed",
  "sixth_pdf_within_30_days",
  "processing_error",
  "masking_completed",
  "first_pdf_processed",
  "active_day",
  "activation_within_24_hours",
  "pdf_error",
  "masking_error",
  "vault_error",
  "restoration_error",
] as const;

export type UsageEvent = (typeof USAGE_EVENTS)[number];

// Only these counters can carry a public extension version. Never accept
// arbitrary version strings, build IDs or labels supplied by a client.
export const HEALTH_EVENTS = [
  "masking_completed",
  "pdf_processed",
  "pdf_review_completed",
  "restoration_completed",
  "processing_error",
  "pdf_error",
  "masking_error",
  "vault_error",
  "restoration_error",
] as const satisfies readonly UsageEvent[];

export function isHealthEvent(event: string): boolean {
  return HEALTH_EVENTS.some((name) => name === event);
}

// Newest public releases first. Coordinate rotations with the collector.
// The cap and format are checked in cloudflare/worker.test.ts.
export const RELEASE_VERSIONS = ["1.3.0"] as const;

export function isReleaseVersion(
  version: unknown,
): version is (typeof RELEASE_VERSIONS)[number] {
  return RELEASE_VERSIONS.some((name) => name === version);
}
