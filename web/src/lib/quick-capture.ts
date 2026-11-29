import type { QuickCaptureDraft, WriteRequest } from "@/mygo";

/** Detects natural-language quick-capture input like "昨天 星巴克 38.5" or "打车 45元". */
export function looksLikeQuickCapture(rawQuery: string): boolean {
  const q = rawQuery.trim();
  if (q.length < 3 || q.length > 160) return false;
  if (/^[><=!/#]/.test(q)) return false;
  if (/^(20\d{2})[-/](0[1-9]|1[0-2])$/.test(q)) return false;
  const hasAmount = /(?:^|[\s¥￥+-])\d+(?:\.\d{1,2})?(?:\s*(?:元|块|rmb|cny))?(?=$|\s|[，,])/i.test(q);
  const hasNonNumericContext = /[\u4e00-\u9fa5a-zA-Z]{2,}/.test(q);
  return hasAmount && hasNonNumericContext;
}

/** Deterministic idempotency key derived solely from parsed draft attributes (no wall-clock jitter). */
export function buildQuickCaptureIdempotencyKey(draft: QuickCaptureDraft): string {
  const merchant = (draft.merchant_name ?? "manual").trim().toLowerCase().replace(/\s+/g, "_");
  return `qc:${draft.business_date}:${draft.direction}:${draft.amount_minor}:${draft.currency}:${merchant}`;
}

/** Converts an offline QuickCaptureDraft into a pending-only Ledger.createEntry WriteRequest. */
export function toCreateEntryRequest(draft: QuickCaptureDraft): WriteRequest {
  return {
    idempotency_key: buildQuickCaptureIdempotencyKey(draft),
    occurred_at: draft.occurred_at,
    amount_minor: draft.amount_minor,
    currency: draft.currency || "CNY",
    direction: draft.direction || "expense",
    merchant_name: draft.merchant_name ?? undefined,
    category_id: draft.category_id ?? undefined,
    note: draft.note ? draft.note : undefined,
    status: "pending",
    pending_reason: "quick_capture_unverified",
    reason: "快捷键 ⌘K 快速记账草稿",
    evidence_refs: [`quick_capture:${draft.input.trim()}`],
  };
}
