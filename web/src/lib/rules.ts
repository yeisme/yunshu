import type {
  ClassificationRuleApplyResult,
  ClassificationRulePreviewResult,
  ClassificationRuleSnapshot,
  ClassificationRuleWriteRequest,
} from "@/mygo";

export type RuleMatcherType = "merchant_exact" | "merchant_contains" | "source_exact";

export const MATCHER_TYPE_LABEL: Record<RuleMatcherType, string> = {
  merchant_exact: "商户精确匹配",
  merchant_contains: "商户包含匹配",
  source_exact: "来源精确匹配",
};

export interface MatcherTypeOption {
  value: RuleMatcherType;
  label: string;
  placeholder: string;
  hint: string;
}

export const MATCHER_TYPE_OPTIONS: readonly MatcherTypeOption[] = [
  {
    value: "merchant_exact",
    label: MATCHER_TYPE_LABEL.merchant_exact,
    placeholder: "例如：星巴克、山姆会员店",
    hint: "做 NFKC 与空白折叠后精确比对商户全称（忽略大小写）",
  },
  {
    value: "merchant_contains",
    label: MATCHER_TYPE_LABEL.merchant_contains,
    placeholder: "例如：美团、滴滴、顺丰",
    hint: "商户名包含该关键词即命中，适合同品牌多门店名称",
  },
  {
    value: "source_exact",
    label: MATCHER_TYPE_LABEL.source_exact,
    placeholder: "例如：src_cmb、src_alipay",
    hint: "按账单来源 ID 精确匹配该来源导入的未归类流水",
  },
] as const;

export const DEMO_READONLY_RULE_HINT = "演示模式下规则只读，切换至真实账本可持久化写入";

const MAX_MATCHER_VALUE_LEN = 200;
const MAX_PRIORITY = 999_999;

export function isRuleMatcherType(value: string): value is RuleMatcherType {
  return value === "merchant_exact" || value === "merchant_contains" || value === "source_exact";
}

export function matcherTypeLabel(matcherType: string): string {
  return isRuleMatcherType(matcherType) ? MATCHER_TYPE_LABEL[matcherType] : matcherType;
}

/**
 * 对齐 Go internal/store/classification_rule.go 的 NormalizeClassificationMatcherValue：
 * - NFKC 规范化并裁剪首尾空白
 * - 商户匹配类型（merchant_exact / merchant_contains）将连续空白折叠为单个空格
 */
export function normalizeMatcherValue(matcherType: string, raw: string): string {
  const nfkc = String(raw ?? "").normalize("NFKC").trim();
  if (matcherType === "merchant_exact" || matcherType === "merchant_contains") {
    return nfkc.split(/\s+/).filter(Boolean).join(" ");
  }
  return nfkc;
}

/** 同优先级下的匹配特异度（越小越优先）：merchant_exact (0) > source_exact (1) > merchant_contains (2)。 */
export function matcherSpecificity(matcherType: string): number {
  switch (matcherType) {
    case "merchant_exact":
      return 0;
    case "source_exact":
      return 1;
    case "merchant_contains":
      return 2;
    default:
      return 99;
  }
}

export interface RuleDraftInput {
  matcher_type: string;
  matcher_value: string;
  category_id: string;
  priority: number | string;
  enabled?: boolean;
}

export interface RuleValidationFieldErrors {
  matcher_type?: string;
  matcher_value?: string;
  category_id?: string;
  priority?: string;
}

export type RuleValidationResult =
  | {
      ok: true;
      normalized: {
        matcher_type: RuleMatcherType;
        matcher_value: string;
        category_id: string;
        priority: number;
        enabled: boolean;
      };
    }
  | {
      ok: false;
      errors: RuleValidationFieldErrors;
      message: string;
    };

/**
 * 校验归类规则草稿或编辑输入：
 * - matcher_type 必须为受支持的匹配类型
 * - matcher_value 经规范化后必须非空且长度不超过 200
 * - category_id 必须为有效的已选分类（不可为空或未归类占位）
 * - priority 必须为非负整数（0 ~ 999999）
 */
export function validateRuleInput(input: RuleDraftInput): RuleValidationResult {
  const errors: RuleValidationFieldErrors = {};
  const trimmedType = String(input.matcher_type ?? "").trim();
  if (!isRuleMatcherType(trimmedType)) {
    errors.matcher_type = "请选择受支持的匹配类型";
  }

  const normalizedValue = normalizeMatcherValue(trimmedType, input.matcher_value);
  if (!normalizedValue) {
    errors.matcher_value = "匹配值不能为空";
  } else if (Array.from(normalizedValue).length > MAX_MATCHER_VALUE_LEN) {
    errors.matcher_value = `匹配值不能超过 ${MAX_MATCHER_VALUE_LEN} 个字符`;
  }

  const categoryId = String(input.category_id ?? "").trim();
  if (!categoryId || categoryId === "__uncategorized__" || categoryId === "uncategorized") {
    errors.category_id = "请选择目标分类";
  }

  let parsedPriority = -1;
  if (typeof input.priority === "number") {
    if (Number.isInteger(input.priority) && input.priority >= 0 && input.priority <= MAX_PRIORITY) {
      parsedPriority = input.priority;
    }
  } else {
    const trimmedPriority = String(input.priority ?? "").trim();
    if (/^\d+$/.test(trimmedPriority)) {
      const n = Number(trimmedPriority);
      if (Number.isSafeInteger(n) && n >= 0 && n <= MAX_PRIORITY) {
        parsedPriority = n;
      }
    }
  }
  if (parsedPriority < 0) {
    errors.priority = `优先级必须为 0 到 ${MAX_PRIORITY} 之间的非负整数`;
  }

  const messages = Object.values(errors).filter((x): x is string => Boolean(x));
  if (messages.length > 0 || !isRuleMatcherType(trimmedType)) {
    return {
      ok: false,
      errors,
      message: messages[0] ?? "规则参数校验未通过",
    };
  }

  return {
    ok: true,
    normalized: {
      matcher_type: trimmedType,
      matcher_value: normalizedValue,
      category_id: categoryId,
      priority: parsedPriority,
      enabled: input.enabled ?? true,
    },
  };
}

/** 按启用状态（启用优先）、优先级升序、特异度升序、创建时间升序与 rule_id 稳定排序。 */
export function sortClassificationRules(
  rules: readonly ClassificationRuleSnapshot[],
): ClassificationRuleSnapshot[] {
  return [...rules].sort((a, b) => {
    if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
    if (a.priority !== b.priority) return a.priority - b.priority;
    const sa = matcherSpecificity(a.matcher_type);
    const sb = matcherSpecificity(b.matcher_type);
    if (sa !== sb) return sa - sb;
    if (a.created_at !== b.created_at) return a.created_at.localeCompare(b.created_at);
    return a.rule_id.localeCompare(b.rule_id);
  });
}

export interface RuleConflictSummary {
  hasConflict: boolean;
  conflictEntryCount: number;
  peerCount: number;
  headline: string;
  peerLabels: string[];
}

export function summarizeRuleConflicts(
  preview: Pick<ClassificationRulePreviewResult, "conflict_entry_count" | "conflict_rules">,
): RuleConflictSummary {
  const peers = preview.conflict_rules ?? [];
  const count = preview.conflict_entry_count ?? 0;
  const peerLabels = peers.map(
    (p) =>
      `${matcherTypeLabel(p.matcher_type)}「${p.matcher_value}」→ ${p.category_name || p.category_id}（优先级 ${p.priority}）`,
  );
  if (count === 0 && peers.length === 0) {
    return {
      hasConflict: false,
      conflictEntryCount: 0,
      peerCount: 0,
      headline: "未检测到同优先级冲突规则",
      peerLabels: [],
    };
  }
  return {
    hasConflict: true,
    conflictEntryCount: count,
    peerCount: peers.length,
    headline: `检测到 ${peers.length} 条同级冲突规则，将跳过 ${count} 笔存在歧义的流水`,
    peerLabels,
  };
}

/** 在已持久化规则列表中查找同匹配类型与同规范化匹配值的规则（忽略大小写）。 */
export function findMatchingPersistedRule(
  rules: readonly ClassificationRuleSnapshot[],
  matcherType: RuleMatcherType,
  matcherValue: string,
): ClassificationRuleSnapshot | undefined {
  const target = normalizeMatcherValue(matcherType, matcherValue).toLowerCase();
  if (!target) return undefined;
  return rules.find(
    (r) =>
      r.matcher_type === matcherType &&
      normalizeMatcherValue(r.matcher_type, r.matcher_value).toLowerCase() === target,
  );
}

/** 校验幂等键是否满足 Go validateIdempotencyKey：可见 ASCII（0x21–0x7E），长度 16–200。 */
export function isSafeIdempotencyKey(key: string): boolean {
  return key.length >= 16 && key.length <= 200 && /^[\x21-\x7e]+$/.test(key);
}

function fnv1a64Hex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code & 0xff;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (code >>> 8) ^ (code & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  const partA = (h1 >>> 0).toString(16).padStart(8, "0");
  const partB = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${partA}${partB}`;
}

function randomAsciiNonce(): string {
  const ts = Date.now().toString(36);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const buf = new Uint8Array(6);
    crypto.getRandomValues(buf);
    const hex = Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${ts}_${hex}`;
  }
  return `${ts}_${Math.random().toString(16).slice(2, 10).padEnd(8, "0")}`;
}

/**
 * 根据规则写请求生成纯可见 ASCII、16–200 字符的安全幂等键。
 * 所有非 ASCII 内容（如中文商户名）先做规范化并计算 ASCII 十六进制指纹，确保不触发 Go 侧 ASCII 校验拒绝。
 */
export function buildRuleIdempotencyKey(
  action: "create" | "update" | "apply" | "toggle",
  req: Partial<ClassificationRuleWriteRequest> & { rule_id?: string },
  nonce?: string,
): string {
  const matcherType = String(req.matcher_type ?? "").trim();
  const matcherValue = normalizeMatcherValue(matcherType, req.matcher_value ?? "");
  const payload = JSON.stringify({
    action,
    rule_id: (req.rule_id ?? "").trim(),
    expected_revision: req.expected_revision ?? 0,
    matcher_type: matcherType,
    matcher_value: matcherValue,
    category_id: (req.category_id ?? "").trim(),
    priority: req.priority ?? null,
    enabled: req.enabled ?? null,
    reason: (req.reason ?? "").trim(),
  });
  const digest = fnv1a64Hex(payload);
  const rawNonce = (nonce ?? randomAsciiNonce()).replace(/[^A-Za-z0-9_-]/g, "");
  const safeNonce = (rawNonce || "0000").slice(0, 48);
  const candidate = `ui_rule_${action}_${digest}_${safeNonce}`;
  return candidate.slice(0, 200);
}

/** 非浏览器预览模式下的 demo 数据集为只读模式，不可持久化写规则。 */
export function isReadOnlyDemoRulesMode(dataset: string | undefined, previewMode: boolean): boolean {
  return !previewMode && dataset === "demo";
}

export function formatRuleApplySummary(res: ClassificationRuleApplyResult, ruleLabel?: string): string {
  const target = ruleLabel ? `规则「${ruleLabel}」` : "规则";
  const auditTail = res.audit_ids.length > 0 ? `（审计 ${res.audit_ids[0]}）` : "";
  if (res.updated_count === 0 && res.skipped_conflict === 0) {
    return `${target}当前没有待归类的匹配账目${auditTail}`;
  }
  const parts = [`已将 ${res.updated_count} 笔匹配流水归至「${res.rule.category_name || res.category_id}」`];
  if (res.skipped_conflict > 0) {
    parts.push(`跳过 ${res.skipped_conflict} 笔同级冲突账目`);
  }
  return `${parts.join("，")}${auditTail}`;
}
