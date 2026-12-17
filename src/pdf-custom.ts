import { transform, workspaceByteRangeFromUtf16 } from "@datafog/wasm";
import type { Manual } from "./pdf-manual";
export function customEdit({ start, end, original }: Manual) {
  const byteRange = workspaceByteRangeFromUtf16(original, 0, original.length);
  const replacement = transform(
    original,
    [
      {
        entityType: "CUSTOM",
        matchedText: original,
        byteRange,
        codepointRange: { start: 0, end: Array.from(original).length },
        detectorName: "manual",
      },
    ],
    { default: { strategy: "redact" } },
  ).text;
  if (replacement !== "[CUSTOM]")
    throw new Error("Manual redaction unavailable");
  return { start, end, replacement };
}
