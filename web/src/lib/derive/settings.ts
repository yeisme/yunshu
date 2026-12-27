// 前端推导层（临时）：设置页的来源新鲜度、归类规则、确认历史，全部从现有 Go 绑定的返回值推出来
// （Ledger.Today 的 source_coverage、Ledger.Entries 的账目行、BalanceSheet.Snapshot 的估值与负债）。
// design/BUILD-PLAN.md C.1：统计口径应在 Go 侧——classification_rule 表与 audit_event 上线后，这里换成直接读。
import type { AssetValuation, EntryRow, Liability, Source } from "@/mygo";
import { recognizeBrand } from "@/lib/brands";

// ---------------- 来源新鲜度（水位） ----------------

export type FreshTier = "fresh" | "recent" | "aging" | "stale" | "never";

/**
 * 过期阈值 = 来源周期 + 宽限，按来源类型显式配置（aggregation §9：阈值由来源周期或明确配置给出，不得硬编码）。
 * 估值类资产自带 stale_after_days（来自规划引擎），优先用它。
 */
export const SOURCE_POLICY: Record<string, { cycle_days: number; grace_days: number; why: string }> = {
  csv: { cycle_days: 31, grace_days: 4, why: "账单按月导出：周期 31 天 + 宽限 4 天" },
  ofx: { cycle_days: 31, grace_days: 4, why: "银行对账文件按月：31 + 4 天" },
  manual: { cycle_days: 31, grace_days: 4, why: "手动维护按月核对：31 + 4 天" },
};
const DEFAULT_POLICY = { cycle_days: 31, grace_days: 4, why: "未知来源类型按月处理：31 + 4 天" };

/** 已知的导入器：没连上的也列出来（灰），让人知道还能接什么 */
export const KNOWN_IMPORTERS = [
  { name: "招商银行账单", source_type: "csv" },
  { name: "支付宝账单", source_type: "csv" },
  { name: "微信账单", source_type: "csv" },
];

export interface FreshnessRow {
  key: string;
  name: string;
  /** CSV / 对账单 / 基金净值 … */
  kind_label: string;
  last_at: string | null;
  age_days: number | null;
  threshold_days: number | null;
  threshold_why: string;
  tier: FreshTier;
  /** 水位 0–1：越满越新 */
  level: number;
  /** 覆盖滞后等显式覆盖文案（优先于 TIER_TEXT[tier]） */
  tier_label?: string;
  /** 后端给的状态（active / stale / failed / never_succeeded / observed） */
  status: string;
  /** 覆盖到哪天、离今天还差几天（只有账单来源有） */
  coverage: { start: string | null; end: string | null; gap_days: number } | null;
}

export function tierOf(age: number | null, threshold: number | null): FreshTier {
  if (age == null) return "never";
  if (threshold != null && age >= threshold) return "stale";
  if (age < 1) return "fresh";
  if (age < 7) return "recent";
  return "aging";
}

const level = (age: number | null, threshold: number | null) => (age == null ? 0 : Math.max(0.06, Math.min(1, 1 - age / Math.max(1, threshold ?? 35))));
const days = (fromIso: string, toIso: string) => (Date.parse(toIso) - Date.parse(fromIso)) / 86_400_000;
const dayDiff = (a: string, b: string) => Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 86_400_000);

export function ledgerFreshness(sources: Source[], asOf: string): FreshnessRow[] {
  const rows: FreshnessRow[] = sources.map((s) => {
    const p = SOURCE_POLICY[s.source_type] ?? DEFAULT_POLICY;
    const threshold = p.cycle_days + p.grace_days;
    const age = s.last_success_at ? Math.max(0, days(s.last_success_at, asOf)) : null;
    // 事件型来源（source_type === "manual"）：记录「某天记过账」，不声明馈送覆盖到哪天，永远不存在覆盖滞后。
    const isEventSource = s.source_type === "manual";
    const gapDays = isEventSource || !s.coverage_end ? 0 : Math.max(0, dayDiff(s.coverage_end, asOf.slice(0, 10)));
    const isCoverageLag = isEventSource ? false : s.status === "stale" || gapDays > 0;
    const tier: FreshTier = s.status === "failed" || isCoverageLag ? "stale" : tierOf(age, threshold);
    const computedLevel = isCoverageLag ? Math.min(0.45, level(age, threshold)) : level(age, threshold);
    return {
      key: s.source_id,
      name: s.name,
      kind_label: s.source_type.toUpperCase(),
      last_at: s.last_success_at,
      age_days: age,
      threshold_days: threshold,
      threshold_why: isEventSource ? "事件型来源：按最近记账时间提示，不判覆盖滞后" : p.why,
      tier,
      level: computedLevel,
      tier_label: s.status === "failed" ? "失败" : isCoverageLag ? "覆盖滞后" : undefined,
      status: s.status,
      coverage: { start: s.coverage_start, end: s.coverage_end, gap_days: gapDays },
    };
  });
  const connected = new Set(sources.map((s) => s.name));
  for (const imp of KNOWN_IMPORTERS) {
    if (connected.has(imp.name)) continue;
    rows.push({ key: `importer:${imp.name}`, name: imp.name, kind_label: imp.source_type.toUpperCase(), last_at: null, age_days: null, threshold_days: null, threshold_why: "从未连接", tier: "never", level: 0, status: "never_succeeded", coverage: null });
  }
  return rows;
}

const VALUATION_LABEL: Record<string, string> = { statement: "对账单", nav: "基金净值", market: "行情", self_estimate: "自估", broker_quote: "中介报价", appraisal: "评估报告" };

export function valuationFreshness(assets: AssetValuation[]): FreshnessRow[] {
  return assets
    .filter((a) => a.valuation_at != null)
    .map((a) => ({
      key: a.asset_id, name: a.name, kind_label: VALUATION_LABEL[a.valuation_source] ?? a.valuation_source, last_at: a.valuation_at, age_days: a.stale_days,
      threshold_days: a.stale_after_days, threshold_why: a.stale_after_days != null ? `估值超过 ${a.stale_after_days} 天算过期（规划引擎按估值来源配置）` : "没有配置过期阈值",
      tier: tierOf(a.stale_days, a.stale_after_days), level: level(a.stale_days, a.stale_after_days), status: a.valuation_status, coverage: null,
    }));
}

export function liabilityLinks(liabilities: Liability[]): { name: string; link: string; note: string }[] {
  return liabilities.map((l) => ({ name: l.name, link: l.link_status, note: l.link_status === "unlinked" ? "未接入：不知道 ≠ 0" : l.link_status === "manual" ? "手动维护余额" : l.due_on ? `账单日 ${l.due_on.slice(5)}` : "已接入" }));
}

// ---------------- 归类规则 ----------------

/** 首版固定 10 类（docs/03），第一版不做自定义 */
export const SYSTEM_CATEGORIES: { category_id: string; name: string }[] = [
  { category_id: "cat_housing", name: "居住" }, { category_id: "cat_food", name: "餐饮" }, { category_id: "cat_transport", name: "交通" },
  { category_id: "cat_subscription", name: "订阅" }, { category_id: "cat_cloud", name: "云服务" }, { category_id: "cat_software", name: "软件" },
  { category_id: "cat_shopping", name: "购物" }, { category_id: "cat_health", name: "健康" }, { category_id: "cat_family", name: "家庭" },
  { category_id: "cat_other", name: "其他" },
];
const NAME_OF = new Map(SYSTEM_CATEGORIES.map((c) => [c.category_id, c.name]));
const BRAND_TO_CATEGORY: Record<string, string> = {
  food: "cat_food", transport: "cat_transport", travel: "cat_transport", shopping: "cat_shopping", subscription: "cat_subscription", cloud: "cat_cloud",
  software: "cat_software", housing: "cat_housing", health: "cat_health", finance: "cat_other", other: "cat_other",
};

/** domain-model §5 classification_rule 的形状（matcher_type 只用 merchant_exact） */
export interface DerivedRule {
  rule_id: string;
  matcher_type: "merchant_exact";
  matcher_value: string;
  category_id: string;
  category_name: string;
  priority: number;
  enabled: boolean;
  confirmed_count: number;
  created_by: "user" | "system";
  amount_minor: number;
  last_date: string;
}

export interface RuleSuggestion {
  merchant: string;
  category_id: string;
  category_name: string;
  count: number;
  amount_minor: number;
  via: "exact" | "alias" | "fuzzy";
  matched: string | undefined;
}

export function deriveRules(rows: EntryRow[]) {
  const byMerchant = new Map<string, EntryRow[]>();
  for (const r of rows) {
    if (r.status !== "confirmed" || !r.merchant_name) continue;
    byMerchant.set(r.merchant_name, [...(byMerchant.get(r.merchant_name) ?? []), r]);
  }
  const rules: DerivedRule[] = [];
  const conflicts: { merchant: string; categories: string[] }[] = [];
  const suggestions: RuleSuggestion[] = [];
  const unresolved: { merchant: string; count: number; amount_minor: number }[] = [];
  for (const [merchant, list] of byMerchant) {
    const cats = new Set(list.map((r) => r.category_id).filter((c): c is string => c != null));
    const amount = list.reduce((s, r) => s + r.amount_minor, 0);
    const last = list.map((r) => r.business_date).sort().at(-1) ?? "";
    if (cats.size > 1) {
      conflicts.push({ merchant, categories: [...cats].map((c) => NAME_OF.get(c) ?? c) });
    } else if (cats.size === 1 && list.every((r) => r.category_id != null)) {
      const id = [...cats][0]!;
      rules.push({ rule_id: `rule_${rules.length + 1}`, matcher_type: "merchant_exact", matcher_value: merchant, category_id: id, category_name: NAME_OF.get(id) ?? list[0]!.category_name, priority: 100, enabled: true, confirmed_count: list.length, created_by: "user", amount_minor: amount, last_date: last });
    } else if (cats.size === 0) {
      const m = recognizeBrand(merchant);
      const id = m.brand ? BRAND_TO_CATEGORY[m.brand.category] : undefined;
      if (m.brand && id && m.via !== "none") suggestions.push({ merchant, category_id: id, category_name: NAME_OF.get(id) ?? id, count: list.length, amount_minor: amount, via: m.via, matched: m.matched });
      else unresolved.push({ merchant, count: list.length, amount_minor: amount });
    }
  }
  rules.sort((a, b) => b.confirmed_count - a.confirmed_count || b.amount_minor - a.amount_minor);
  rules.forEach((r, i) => (r.priority = (i + 1) * 10));
  suggestions.sort((a, b) => b.amount_minor - a.amount_minor);
  unresolved.sort((a, b) => b.amount_minor - a.amount_minor);
  return { rules, conflicts, suggestions, unresolved };
}

// ---------------- 确认历史 ----------------

export interface HistoryEvent {
  key: string;
  /** RFC 3339（同步用 last_success_at，账目用 occurred_at） */
  at: string;
  kind: "sync" | "confirmed" | "pending" | "excluded";
  title: string;
  detail: string;
  amount_minor: number | null;
  merchant: string | null;
  status: string;
}

const SYNC_STATUS: Record<string, string> = { active: "正常", stale: "覆盖滞后", failed: "失败", never_succeeded: "从未成功" };

/** 同步事件 + 最近 limit 笔账目的状态变化，按时间倒序。逐条审计日志（audit_event）等后端接上。 */
export function deriveHistory(rows: EntryRow[], sources: Source[], pendingReason: Record<string, string>, limit = 10): { events: HistoryEvent[]; older: number } {
  const events: HistoryEvent[] = [];
  for (const s of sources) {
    if (!s.last_success_at) continue;
    const mine = sources.length === 1 ? rows : [];
    const c = (st: string) => mine.filter((r) => r.status === st).length;
    events.push({
      key: `sync-${s.source_id}`, at: s.last_success_at, kind: "sync", title: `同步 ${s.name}`, merchant: null, amount_minor: null, status: SYNC_STATUS[s.status] ?? s.status,
      detail: sources.length === 1
        ? `${mine.length} 笔进来：${c("confirmed")} 笔已确认、${c("pending")} 笔待确认${c("excluded") ? `、${c("excluded")} 笔不计入` : ""}`
        : `覆盖 ${s.coverage_start?.slice(5) ?? "?"} 至 ${s.coverage_end?.slice(5) ?? "?"}`,
    });
  }
  const recent = [...rows].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
  for (const r of recent.slice(0, limit)) {
    const kind = r.status === "pending" ? "pending" : r.status === "excluded" ? "excluded" : "confirmed";
    events.push({
      key: r.entry_id, at: r.occurred_at, kind, merchant: r.merchant_name ?? "未知商户", amount_minor: r.amount_minor, status: r.status,
      title: kind === "pending" ? "进入待确认" : kind === "excluded" ? "标为不计入" : "已确认",
      detail: kind === "pending" ? `${pendingReason[r.pending_reason ?? ""] ?? r.pending_reason ?? "原因未知"} · 不计入合计 · 等你核对` : kind === "excluded" ? "不进任何合计" : `计入合计 · ${r.category_name}`,
    });
  }
  events.sort((a, b) => b.at.localeCompare(a.at));
  return { events, older: Math.max(0, rows.length - limit) };
}
