import { describe, expect, test } from "bun:test";
import { persistGoalVision } from "./GoalFormDialog";
import { parsePlanningBaselineInput } from "./PlanningBaselineDialog";
import { GOAL_VISION_PICKER_ACCEPT } from "./GoalVisionCover";
import {
  EVIDENCE_DROPZONE_ACCEPT,
  validateDropzoneEvidenceFile,
} from "@/components/yunshu/evidence/EvidencePasteDropzone";
import { EVIDENCE_MAX_BYTES } from "@/components/yunshu/evidence/evidence-service";
import type { GoalVision } from "@/lib/goal-vision-presets";

const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

describe("parsePlanningBaselineInput", () => {
  test("converts yuan strings to exact integer minor units without float drift", () => {
    const floatTrap = parsePlanningBaselineInput({
      income: "19.99",
      expense: "10.05",
      debtService: "0.10",
      currency: "cny",
      note: "  测试定点数转换  ",
    });
    expect(floatTrap.ok).toBe(true);
    if (floatTrap.ok) {
      expect(floatTrap.request.monthly_income_minor).toBe(1999);
      expect(floatTrap.request.monthly_expense_minor).toBe(1005);
      expect(floatTrap.request.monthly_debt_service_minor).toBe(10);
      expect(floatTrap.request.currency).toBe("CNY");
      expect(floatTrap.request.note).toBe("测试定点数转换");
      expect(floatTrap.surplusMinor).toBe(984);
      expect(Number.isSafeInteger(floatTrap.surplusMinor)).toBe(true);
    }

    const formatted = parsePlanningBaselineInput({
      income: "¥20,000.50",
      expense: "",
      debtService: "0",
      currency: "usd",
      note: "",
    });
    expect(formatted.ok).toBe(true);
    if (formatted.ok) {
      expect(formatted.request).toEqual({
        monthly_income_minor: 2000050,
        monthly_expense_minor: null,
        monthly_debt_service_minor: 0,
        currency: "USD",
      });
      expect(formatted.surplusMinor).toBe(2000050);
    }
  });

  test("rejects non-positive income, negative expense/debt, >2 decimals, and bad currency", () => {
    const emptyIncome = parsePlanningBaselineInput({
      income: "   ",
      expense: "",
      debtService: "",
      currency: "CNY",
      note: "",
    });
    expect(emptyIncome.ok).toBe(false);
    if (!emptyIncome.ok) expect(Boolean(emptyIncome.errors.income)).toBe(true);

    const zeroIncome = parsePlanningBaselineInput({
      income: "0.00",
      expense: "",
      debtService: "",
      currency: "CNY",
      note: "",
    });
    expect(zeroIncome.ok).toBe(false);
    if (!zeroIncome.ok) expect(Boolean(zeroIncome.errors.income)).toBe(true);

    const negativeAll = parsePlanningBaselineInput({
      income: "-100",
      expense: "-1",
      debtService: "-0.01",
      currency: "CN",
      note: "",
    });
    expect(negativeAll.ok).toBe(false);
    if (!negativeAll.ok) {
      expect(Boolean(negativeAll.errors.income)).toBe(true);
      expect(Boolean(negativeAll.errors.expense)).toBe(true);
      expect(Boolean(negativeAll.errors.debtService)).toBe(true);
      expect(Boolean(negativeAll.errors.currency)).toBe(true);
    }

    const tooManyDecimals = parsePlanningBaselineInput({
      income: "15000.123",
      expense: "1e4",
      debtService: "abc",
      currency: "CNY",
      note: "",
    });
    expect(tooManyDecimals.ok).toBe(false);
    if (!tooManyDecimals.ok) {
      expect(Boolean(tooManyDecimals.errors.income)).toBe(true);
      expect(Boolean(tooManyDecimals.errors.expense)).toBe(true);
      expect(Boolean(tooManyDecimals.errors.debtService)).toBe(true);
    }
  });
});

describe("persistGoalVision (real vs demo)", () => {
  test("awaits SQLite vision sync in real mode and propagates failures instead of swallowing", async () => {
    let realCalls = 0;
    let localCalls = 0;
    const vision: GoalVision = {
      customCoverDataUrl: TINY_PNG,
      motto: "年底前攒够应急储备",
    };

    const synced = await persistGoalVision("real", "goal_real_1", vision, {
      syncReal: async (goalId, v) => {
        realCalls += 1;
        expect(goalId).toBe("goal_real_1");
        expect(v).toEqual(vision);
        return v;
      },
      saveLocal: () => {
        localCalls += 1;
        return vision;
      },
    });
    expect(realCalls).toBe(1);
    expect(localCalls).toBe(0);
    expect(synced).toEqual(vision);

    let caught: unknown = null;
    try {
      await persistGoalVision("real", "goal_real_2", vision, {
        syncReal: async () => {
          throw new Error("YUNSHU_STORAGE_BUSY: sqlite locked");
        },
        saveLocal: () => {
          localCalls += 1;
          return vision;
        },
      });
    } catch (err) {
      caught = err;
    }
    expect(caught instanceof Error).toBe(true);
    expect((caught as Error).message.includes("YUNSHU_STORAGE_BUSY")).toBe(true);
    expect(localCalls).toBe(0);
  });

  test("writes local storage only when dataset is not real", async () => {
    let realCalls = 0;
    let localCalls = 0;
    const vision: GoalVision = { coverPresetId: "warm-home", motto: "清晨照进客厅" };

    const res = await persistGoalVision("demo", "goal_demo_1", vision, {
      syncReal: async () => {
        realCalls += 1;
        return vision;
      },
      saveLocal: (ds, id, v) => {
        localCalls += 1;
        expect(ds).toBe("demo");
        expect(id).toBe("goal_demo_1");
        return v;
      },
    });
    expect(realCalls).toBe(0);
    expect(localCalls).toBe(1);
    expect(res).toEqual(vision);
  });
});

describe("HEIC file picker support", () => {
  test("exposes .heic/.heif accept attributes on dropzone and goal vision pickers", () => {
    for (const token of [".heic", ".heif", "image/heic", "image/heif"]) {
      expect(EVIDENCE_DROPZONE_ACCEPT.includes(token)).toBe(true);
      expect(GOAL_VISION_PICKER_ACCEPT.includes(token)).toBe(true);
    }
  });

  test("validates HEIC/HEIF files with extension fallback and enforces 20 MiB limit", () => {
    expect(validateDropzoneEvidenceFile({ size: 2048, type: "", name: "IMG_001.HEIC" })).toEqual({
      ok: true,
      mimeType: "image/jpeg",
      uploadMimeType: "image/heic",
    });
    expect(validateDropzoneEvidenceFile({ size: 2048, type: "image/heif", name: "photo.heif" })).toEqual({
      ok: true,
      mimeType: "image/jpeg",
      uploadMimeType: "image/heif",
    });
    expect(validateDropzoneEvidenceFile({ size: 0, type: "image/heic", name: "empty.heic" }).ok).toBe(false);
    expect(
      validateDropzoneEvidenceFile({ size: EVIDENCE_MAX_BYTES + 1, type: "image/heic", name: "huge.heic" }).ok,
    ).toBe(false);
  });
});
