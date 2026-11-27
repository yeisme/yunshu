import { describe, expect, test } from "bun:test";
import type { ClassificationRuleApplyResult, ClassificationRuleSnapshot } from "@/mygo";
import {
  buildRuleIdempotencyKey,
  DEMO_READONLY_RULE_HINT,
  findMatchingPersistedRule,
  formatRuleApplySummary,
  isReadOnlyDemoRulesMode,
  isSafeIdempotencyKey,
  MATCHER_TYPE_LABEL,
  matcherTypeLabel,
  normalizeMatcherValue,
  sortClassificationRules,
  summarizeRuleConflicts,
  validateRuleInput,
} from "./rules";

function makeRule(overrides: Partial<ClassificationRuleSnapshot>): ClassificationRuleSnapshot {
  return {
    rule_id: "rule_1",
    matcher_type: "merchant_exact",
    matcher_value: "星巴克",
    category_id: "cat_food",
    category_name: "餐饮",
    category_kind: "expense",
    priority: 100,
    enabled: true,
    confirmed_count: 3,
    created_by: "user",
    revision: 1,
    created_at: "2026-11-20T10:00:00+08:00",
    updated_at: "2026-11-20T10:00:00+08:00",
    ...overrides,
  };
}

describe("rules helpers — positive cases", () => {
  test("MATCHER_TYPE_LABEL provides Chinese labels for all matcher types", () => {
    expect(MATCHER_TYPE_LABEL.merchant_exact).toBe("商户精确匹配");
    expect(MATCHER_TYPE_LABEL.merchant_contains).toBe("商户包含匹配");
    expect(MATCHER_TYPE_LABEL.source_exact).toBe("来源精确匹配");
    expect(matcherTypeLabel("merchant_exact")).toBe("商户精确匹配");
    expect(matcherTypeLabel("custom_other")).toBe("custom_other");
  });

  test("normalizeMatcherValue applies NFKC and collapses whitespace for merchant matchers", () => {
    expect(normalizeMatcherValue("merchant_exact", "  Ｓｔａｒｂｕｃｋｓ　　星巴克  ")).toBe("Starbucks 星巴克");
    expect(normalizeMatcherValue("merchant_contains", "  滴滴   出行\t快车  ")).toBe("滴滴 出行 快车");
    expect(normalizeMatcherValue("source_exact", "  src_cmb_01  ")).toBe("src_cmb_01");
  });

  test("validateRuleInput normalizes valid rules including zero priority", () => {
    const res = validateRuleInput({
      matcher_type: "merchant_exact",
      matcher_value: "  星巴克   咖啡 ",
      category_id: "cat_food",
      priority: "0",
      enabled: true,
    });
    expect(res).toEqual({
      ok: true,
      normalized: {
        matcher_type: "merchant_exact",
        matcher_value: "星巴克 咖啡",
        category_id: "cat_food",
        priority: 0,
        enabled: true,
      },
    });
  });

  test("sortClassificationRules orders by enabled, priority, specificity, created_at, and rule_id", () => {
    const rDisabled = makeRule({ rule_id: "r_dis", enabled: false, priority: 1 });
    const rContains = makeRule({ rule_id: "r_con", matcher_type: "merchant_contains", priority: 10 });
    const rSource = makeRule({ rule_id: "r_src", matcher_type: "source_exact", priority: 10 });
    const rExactLate = makeRule({
      rule_id: "r_ex_b",
      matcher_type: "merchant_exact",
      priority: 10,
      created_at: "2026-11-22T10:00:00+08:00",
    });
    const rExactEarly = makeRule({
      rule_id: "r_ex_a",
      matcher_type: "merchant_exact",
      priority: 10,
      created_at: "2026-11-19T10:00:00+08:00",
    });
    const rHighPri = makeRule({ rule_id: "r_pri5", matcher_type: "merchant_contains", priority: 5 });

    const sorted = sortClassificationRules([rDisabled, rContains, rExactLate, rSource, rHighPri, rExactEarly]);
    expect(sorted.map((r) => r.rule_id)).toEqual([
      "r_pri5",
      "r_ex_a",
      "r_ex_b",
      "r_src",
      "r_con",
      "r_dis",
    ]);
  });

  test("summarizeRuleConflicts produces clear summary with and without peer conflicts", () => {
    const clean = summarizeRuleConflicts({ conflict_entry_count: 0, conflict_rules: [] });
    expect(clean.hasConflict).toBe(false);
    expect(clean.peerCount).toBe(0);

    const conflicted = summarizeRuleConflicts({
      conflict_entry_count: 2,
      conflict_rules: [
        {
          rule_id: "rule_other",
          matcher_type: "merchant_exact",
          matcher_value: "星巴克",
          category_id: "cat_subscription",
          category_name: "订阅",
          priority: 100,
        },
      ],
    });
    expect(conflicted.hasConflict).toBe(true);
    expect(conflicted.conflictEntryCount).toBe(2);
    expect(conflicted.peerCount).toBe(1);
    expect(conflicted.peerLabels).toEqual(["商户精确匹配「星巴克」→ 订阅（优先级 100）"]);
  });

  test("buildRuleIdempotencyKey produces safe visible ASCII keys even for Chinese values", () => {
    const k1 = buildRuleIdempotencyKey(
      "create",
      {
        matcher_type: "merchant_exact",
        matcher_value: "星巴克 咖啡（虹桥）",
        category_id: "cat_food",
        priority: 100,
        enabled: true,
      },
      "fixed01",
    );
    const k2 = buildRuleIdempotencyKey(
      "create",
      {
        matcher_type: "merchant_exact",
        matcher_value: "  星巴克   咖啡（虹桥） ",
        category_id: "cat_food",
        priority: 100,
        enabled: true,
      },
      "fixed01",
    );
    const kDiff = buildRuleIdempotencyKey(
      "create",
      {
        matcher_type: "merchant_exact",
        matcher_value: "星巴克 咖啡（虹桥）",
        category_id: "cat_subscription",
        priority: 100,
        enabled: true,
      },
      "fixed01",
    );
    expect(isSafeIdempotencyKey(k1)).toBe(true);
    expect(k1).toBe(k2);
    expect(k1 === kDiff).toBe(false);
  });

  test("findMatchingPersistedRule, read-only demo check, and apply summary formatting", () => {
    const rules = [makeRule({ matcher_type: "merchant_exact", matcher_value: "Starbucks  Coffee" })];
    expect(findMatchingPersistedRule(rules, "merchant_exact", "starbucks coffee")?.rule_id).toBe("rule_1");
    expect(findMatchingPersistedRule(rules, "merchant_contains", "starbucks")).toBe(undefined);

    expect(isReadOnlyDemoRulesMode("demo", false)).toBe(true);
    expect(isReadOnlyDemoRulesMode("demo", true)).toBe(false);
    expect(isReadOnlyDemoRulesMode("real", false)).toBe(false);
    expect(DEMO_READONLY_RULE_HINT).toBe("演示模式下规则只读，切换至真实账本可持久化写入");

    const applyRes: ClassificationRuleApplyResult = {
      rule_id: "rule_1",
      category_id: "cat_food",
      updated_count: 3,
      skipped_conflict: 1,
      updated_entry_ids: ["e1", "e2", "e3"],
      conflict_entry_ids: ["e4"],
      audit_ids: ["aud_001"],
      change_ids: ["chg_001"],
      confirmed_count: 6,
      occurred_at: "2026-11-28T01:00:00+08:00",
      idempotent_replay: false,
      rule: makeRule({ confirmed_count: 6 }),
    };
    expect(formatRuleApplySummary(applyRes)).toBe(
      "已将 3 笔匹配流水归至「餐饮」，跳过 1 笔同级冲突账目（审计 aud_001）",
    );
  });
});

describe("rules helpers — negative cases (validation rejections)", () => {
  test("rejects blank or whitespace-only matcher_value", () => {
    const res = validateRuleInput({
      matcher_type: "merchant_exact",
      matcher_value: "   \u3000\t  ",
      category_id: "cat_food",
      priority: 100,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.matcher_value).toBe("匹配值不能为空");
    }
  });

  test("rejects negative, decimal, empty, and non-numeric priority", () => {
    for (const badPriority of [-1, -100, 1.5, "-5", "12.3", "abc", ""]) {
      const res = validateRuleInput({
        matcher_type: "merchant_contains",
        matcher_value: "美团",
        category_id: "cat_food",
        priority: badPriority,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errors.priority).toBe("优先级必须为 0 到 999999 之间的非负整数");
      }
    }
  });

  test("rejects unsupported matcher_type and missing or uncategorized category_id", () => {
    const badType = validateRuleInput({
      matcher_type: "regex_match",
      matcher_value: "星巴克",
      category_id: "cat_food",
      priority: 10,
    });
    expect(badType.ok).toBe(false);
    if (!badType.ok) {
      expect(badType.errors.matcher_type).toBe("请选择受支持的匹配类型");
    }

    const badCat = validateRuleInput({
      matcher_type: "source_exact",
      matcher_value: "src_cmb",
      category_id: "__uncategorized__",
      priority: 10,
    });
    expect(badCat.ok).toBe(false);
    if (!badCat.ok) {
      expect(badCat.errors.category_id).toBe("请选择目标分类");
    }
  });

  test("isSafeIdempotencyKey rejects non-ASCII characters, whitespace, and short strings", () => {
    expect(isSafeIdempotencyKey("ui_rule_星巴克_12345678")).toBe(false);
    expect(isSafeIdempotencyKey("ui_rule with space 1234")).toBe(false);
    expect(isSafeIdempotencyKey("short_key")).toBe(false);
  });
});
