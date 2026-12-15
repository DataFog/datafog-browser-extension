import type { Owner } from "./vault";
import {
  SCOPED_RESTORATION,
  scopedRestorationAvailable,
} from "./scoped-restoration";

declare const DATAFOG_EXPLICIT_RULES: boolean;
export const EXPLICIT_RULES =
  typeof DATAFOG_EXPLICIT_RULES !== "undefined" && DATAFOG_EXPLICIT_RULES;

type Writer = Pick<Owner, "prepare" | "prepareReview" | "prepareBatch">;
interface Candidate extends Writer {
  prepareRestoreOnly: Writer["prepare"];
  prepareRestoreOnlyBatch: Writer["prepareBatch"];
  prepareRestoreOnlyReview: Writer["prepareReview"];
}
function supported(owner: Writer): owner is Candidate {
  return (
    "prepareRestoreOnly" in owner &&
    typeof owner.prepareRestoreOnly === "function" &&
    "prepareRestoreOnlyBatch" in owner &&
    typeof owner.prepareRestoreOnlyBatch === "function" &&
    "prepareRestoreOnlyReview" in owner &&
    typeof owner.prepareRestoreOnlyReview === "function"
  );
}

/** Apply before Core plans the operation, including recall in the review. */
export function recognitionWriter(
  owner: Writer,
  requested = EXPLICIT_RULES,
  authorized = SCOPED_RESTORATION && scopedRestorationAvailable(),
): Writer {
  if (!requested) return owner;
  if (!authorized || !supported(owner))
    throw Object.assign(new Error("Scoped restoration is unavailable"), {
      code: "scoped_restoration_unavailable",
    });
  return {
    prepare: owner.prepareRestoreOnly.bind(owner),
    prepareBatch: owner.prepareRestoreOnlyBatch.bind(owner),
    prepareReview: owner.prepareRestoreOnlyReview.bind(owner),
  };
}
