/**
 * Transitional minimal shim kept solely for untouched `mygo-preview.ts:182` until
 * Wave 3 replaces `mygo-preview.ts` with the live Go HTTP RPC client.
 */
export const CONFLICT_ACK_STORAGE_KEY = "yunshu.sync.conflictAcks.v1";

export function parseConflictAcks(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as { accepted?: Record<string, unknown> } | null;
    const accepted = parsed && typeof parsed === "object" ? parsed.accepted : null;
    if (!accepted || typeof accepted !== "object" || Array.isArray(accepted)) return {};
    const out: Record<string, string> = {};
    for (const [id, at] of Object.entries(accepted)) {
      if (id && typeof at === "string" && at) out[id] = at;
    }
    return out;
  } catch {
    return {};
  }
}
