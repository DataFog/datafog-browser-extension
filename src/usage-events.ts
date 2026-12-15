import type { UsageEvent } from "./usage-schema";

export type UsageSignal =
  | Exclude<
      UsageEvent,
      | "masking_completed"
      | "active_day"
      | "first_pdf_processed"
      | "activation_within_24_hours"
      | "extension_installed"
      | "first_successful_masking"
      | "sixth_pdf_within_30_days"
    >
  | "mask_applied";

export const CONSENT_KEY = "usageConsentV1";

export async function getUsageConsent(): Promise<boolean> {
  return (await chrome.storage.local.get(CONSENT_KEY))[CONSENT_KEY] === true;
}

export async function setUsageConsent(
  enabled: boolean,
  source: "welcome" | "settings",
): Promise<void> {
  const ok = await chrome.runtime.sendMessage({
    type: "usage-consent",
    enabled,
    source,
  });
  if (ok !== true) throw new Error("Could not save the usage preference");
}

// The service worker checks consent before counting. A suspended or stale
// extension must never interrupt a mask, a restoration or a PDF export.
export function recordUsage(event: UsageSignal): void {
  try {
    if (chrome.extension?.inIncognitoContext) return;
    void chrome.runtime
      .sendMessage({ type: "usage-record", event })
      .catch(() => {});
  } catch {
    // The extension context may have been invalidated by an update.
  }
}
