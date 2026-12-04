import { describe, expect, test } from "bun:test";
import { buildQuickCaptureIdempotencyKey, looksLikeQuickCapture, toCreateEntryRequest } from "./quick-capture";
import type { QuickCaptureDraft } from "@/mygo";

describe("quick-capture", () => {
  test("detects natural-language capture inputs while skipping filter syntax", () => {
    expect(looksLikeQuickCapture("昨天 星巴克 38.5")).toBe(true);
    expect(looksLikeQuickCapture("打车 45元")).toBe(true);
    expect(looksLikeQuickCapture("工资 +18500")).toBe(true);
    expect(looksLikeQuickCapture(">500")).toBe(false);
    expect(looksLikeQuickCapture("2026-11")).toBe(false);
    expect(looksLikeQuickCapture("星巴克")).toBe(false);
  });

  test("converts draft to pending WriteRequest with deterministic idempotency key", () => {
    const draft: QuickCaptureDraft = {
      input: "昨天 星巴克 38.5",
      tokens: [],
      business_date: "2026-11-28",
      occurred_at: "2026-11-28T12:00:00+08:00",
      amount_minor: 3850,
      currency: "CNY",
      direction: "expense",
      merchant_name: "星巴克",
      category_id: "cat_food",
      rule_id: "rule_starbucks",
      note: "拿铁",
      warnings: [],
    };
    const key = buildQuickCaptureIdempotencyKey(draft);
    expect(key).toBe("qc:2026-11-28:expense:3850:CNY:星巴克");
    const req = toCreateEntryRequest(draft);
    expect(req.status).toBe("pending");
    const validReasons = [
      "missing_evidence",
      "amount_inferred",
      "source_conflict",
      "duplicate_candidate",
      "invalid_mapping",
    ];
    expect(req.pending_reason).toBe("missing_evidence");
    expect(validReasons.includes(req.pending_reason ?? "")).toBe(true);
    expect(req.pending_reason === "quick_capture_unverified").toBe(false);
    expect(req.amount_minor).toBe(3850);
    expect(req.merchant_name).toBe("星巴克");
    expect(req.category_id).toBe("cat_food");
    expect(req.idempotency_key).toBe(key);
  });
});
