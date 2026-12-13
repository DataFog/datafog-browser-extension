/** Set only by the local build. Page messages cannot turn this feature on. */
declare const DATAFOG_SCOPED_RESTORATION: boolean;
export const SCOPED_RESTORATION =
  typeof DATAFOG_SCOPED_RESTORATION !== "undefined" &&
  DATAFOG_SCOPED_RESTORATION;

/** No shipped site adapter authenticates both the account and delivery. */
export function scopedRestorationAvailable(): boolean {
  return false;
}
export const UNVERIFIED_CONVERSATION =
  "Originals stay hidden because DataFog can't verify delivery to this conversation.";
