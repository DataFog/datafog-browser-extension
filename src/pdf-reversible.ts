import {
  workspaceByteRangeFromUtf16,
  type WorkspaceFinding,
} from "@datafog/wasm";
import type { Owner } from "./vault";
import {
  SCOPED_RESTORATION,
  scopedRestorationAvailable,
} from "./scoped-restoration";
import type { Manual } from "./pdf-manual";

type Candidate = Owner & { prepareRestoreOnlyBatch: Owner["prepareBatch"] };
export function manualCapable(
  owner: Owner | null | undefined,
): owner is Candidate {
  return (
    !!owner &&
    !owner.closed &&
    SCOPED_RESTORATION &&
    scopedRestorationAvailable() &&
    "prepareRestoreOnlyBatch" in owner &&
    typeof owner.prepareRestoreOnlyBatch === "function"
  );
}
export function manualFinding(text: string, m: Manual): WorkspaceFinding {
  if (m.action !== "replace" || text.slice(m.start, m.end) !== m.original)
    throw new Error("Invalid reversible selection");
  return {
    entityType: "CUSTOM",
    matchedText: m.original,
    source: "user",
    range: workspaceByteRangeFromUtf16(text, m.start, m.end),
  };
}
