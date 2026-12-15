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
