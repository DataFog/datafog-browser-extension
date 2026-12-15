import { recordUsage } from "./usage-events";

/** Classify locally. The error code and any Core detail never leave this call. */
export function recordProcessingFailure(
  operation: "mask" | "pdf" | "restore",
  error: unknown,
): void {
  // codeOf() may append a Core detail such as "vault.storage_failed (storage_failed)".
  const code = typeof error === "string" ? error.split(" (", 1)[0] : "";
  if (code === "vault.cancelled" || code === "model.cancelled") return;
  if (
    code.startsWith("vault_") ||
    code.startsWith("vault.") ||
    [
      "no_vault",
      "key.unavailable",
      "storage_error",
      "storage_failed",
      "storage_unavailable",
      "write_failed",
      "workspace_busy",
      "workspace_closed",
      "workspace_conflict",
    ].includes(code)
  )
    recordUsage("vault_error");
  else if (operation === "mask") recordUsage("masking_error");
  else if (operation === "pdf") recordUsage("pdf_error");
  else recordUsage("restoration_error");
}
