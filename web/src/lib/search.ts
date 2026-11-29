import type { EntryRow, Goal } from "@/mygo";
import { cadenceText, type Subscription } from "@/lib/derive/subscriptions";
import { money, PENDING_REASON, timeHM } from "@/lib/format";
import {
  VENTURE_KIND_LABEL,
  VENTURE_STATUS_META,
  type VenturePnl,
} from "@/lib/ventures";

export type SearchCategory = "entry" | "venture" | "subscription" | "goal" | "page";

export const SEARCH_CATEGORY_LABEL: Record<SearchCategory, string> = {
  entry: "账目",
  venture: "事业",
  subscription: "订阅",
  goal: "目标",
  page: "页面跳转",
};

export interface SearchItem {
  id: string;
  kind: SearchCategory;
  title: string;
  subtitle: string;
  keywords: string;
  amountText?: string;
  amountDirection?: "expense" | "income" | "refund" | "transfer";
  amountMinor?: number | null;
  statusLabel?: string;
  statusTone?: "positive" | "negative" | "warning" | "neutral" | "info";
  route: string;
  merchantName?: string | null;
  categoryId?: string | null;
  entry?: EntryRow;
  sortDate?: string;
}

export interface SearchGroup {
  kind: SearchCategory;
  label: string;
  totalMatches: number;
  items: SearchItem[];
}

export interface RecentVisitItem {
  id: string;
  kind: SearchCategory;
  title: string;
  subtitle: string;
  route: string;
  amountText?: string;
  dataset: string;
  visitedAt: number;
}

export interface PageNavSpec {
  route: string;
  label: string;
  subtitle: string;
  keywords: string;
}

export const SEARCH_PAGES: PageNavSpec[] = [
  { route: "/today", label: "今日", subtitle: "本月已确认支出、日趋势与待处理队列", keywords: "today 今日 本月支出 覆盖率 待处理 最近账目" },
  { route: "/ledger", label: "账本", subtitle: "全部流水、待确认队列、商户 Top 8 与导入 CSV", keywords: "ledger 账本 流水 明细 导出 导入 csv 待确认 不计入" },
  { route: "/categories", label: "分类", subtitle: "分类占比、帕累托集中度、多月趋势、星期热力与分类管理", keywords: "categories 分类 分类分析 分类管理 树图 帕累托 热力 归档 合并 规则" },
  { route: "/goals", label: "目标", subtitle: "多目标统筹、每月需存与买房/买车联动试算", keywords: "goals 目标 统筹 coordinate 买房 买车 旅行 储蓄 月供" },
  { route: "/ventures", label: "事业", subtitle: "副业损益、分摊比例、回本进度与事业月报", keywords: "ventures 事业 副业 损益 月报 回本 分摊 share_bp" },
  { route: "/balance", label: "资产负债", subtitle: "净值曲线、资产构成与四项健康指标", keywords: "balance 资产 负债 净值 健康指标 流动性 公积金 房贷" },
  { route: "/shock", label: "压力测试", subtitle: "收入中断与大额支出下的 24 个月现金安全边界", keywords: "shock runway 现金跑道 压力测试 跑道 断收 见底 削减" },
  { route: "/subs", label: "订阅", subtitle: "订阅生命周期甘特、试用转正、涨价与未来 30 天预测", keywords: "subs subscriptions 订阅 周期 续费 试用 涨价 退订" },
  { route: "/settings", label: "设置", subtitle: "数据来源水位、归类规则、确认历史与主题外观", keywords: "settings 设置 来源 规则 历史 主题 深浅色 覆盖" },
];

export const SEARCH_SUGGESTIONS: string[] = [
  "星巴克",
  ">500",
  "待确认",
  "视频创作",
  "Netflix",
  "买房",
];

export const ENTRY_STATUS_LABEL: Record<string, string> = {
  confirmed: "已确认",
  pending: "待确认",
  excluded: "不计入",
};

const ENTRY_STATUS_TONE: Record<string, SearchItem["statusTone"]> = {
  confirmed: "positive",
  pending: "warning",
  excluded: "neutral",
};

function amountSearchTokens(minor: number | null | undefined): string {
  if (minor == null || !Number.isFinite(minor)) return "";
  const absYuan = Math.abs(minor) / 100;
  const fixed2 = absYuan.toFixed(2);
  const noTrail = fixed2.replace(/\.00$/, "").replace(/(\.\d)0$/, "$1");
  return `${fixed2} ${noTrail} ${money(minor)}`;
}

export function buildPageSearchItems(): SearchItem[] {
  return SEARCH_PAGES.map((p) => ({
    id: `page:${p.route}`,
    kind: "page",
    title: p.label,
    subtitle: p.subtitle,
    keywords: `${p.label} ${p.subtitle} ${p.keywords} ${p.route}`.toLowerCase(),
    statusLabel: "页面",
    statusTone: "info",
    route: p.route,
  }));
}

export function buildEntrySearchItems(rows: EntryRow[]): SearchItem[] {
  return rows.map((r) => {
    const merchant = r.merchant_name?.trim() || "未知商户";
    const reasonText = r.pending_reason ? PENDING_REASON[r.pending_reason] ?? r.pending_reason : "";
    const statusText = ENTRY_STATUS_LABEL[r.status] ?? r.status;
    const formattedAmt = money(
      r.direction === "expense" ? -r.amount_minor : r.amount_minor,
      r.currency,
      { sign: r.direction === "income" || r.direction === "refund" },
    );
    const subtitleParts = [
      `${r.business_date} ${timeHM(r.occurred_at)}`.trim(),
      r.category_name || "未归类",
      r.account_name || null,
      reasonText ? `${statusText} · ${reasonText}` : statusText,
    ].filter(Boolean);

    return {
      id: `entry:${r.entry_id}`,
      kind: "entry",
      title: merchant,
      subtitle: subtitleParts.join(" · "),
      keywords: [
        merchant,
        r.category_name,
        r.account_name,
        r.business_date,
        r.entry_id,
        statusText,
        reasonText,
        amountSearchTokens(r.amount_minor),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase(),
      amountText: formattedAmt,
      amountDirection: (["expense", "income", "refund", "transfer"].includes(r.direction)
        ? r.direction
        : "expense") as SearchItem["amountDirection"],
      amountMinor: r.amount_minor,
      statusLabel: statusText,
      statusTone: ENTRY_STATUS_TONE[r.status] ?? "neutral",
      route: "/ledger",
      merchantName: r.merchant_name,
      categoryId: r.category_id,
      entry: r,
      sortDate: r.occurred_at || r.business_date,
    };
  });
}

export function buildVentureSearchItems(items: VenturePnl[]): SearchItem[] {
  return items.map((pnl) => {
    const statusMeta = VENTURE_STATUS_META[pnl.venture.status];
    const kindLabel = VENTURE_KIND_LABEL[pnl.venture.kind];
    const netText = money(pnl.total_net_minor, "CNY", { sign: true, whole: true });
    const linkNames = pnl.links.map((l) => l.subject_label).join(" ");
    return {
      id: `venture:${pnl.venture.venture_id}`,
      kind: "venture",
      title: pnl.venture.name,
      subtitle: `${kindLabel} · ${statusMeta.label}${pnl.venture.notes ? ` · ${pnl.venture.notes}` : ""}`,
      keywords: [
        pnl.venture.name,
        kindLabel,
        statusMeta.label,
        pnl.venture.notes ?? "",
        pnl.venture.output_unit ?? "",
        linkNames,
        amountSearchTokens(pnl.total_net_minor),
        amountSearchTokens(pnl.total_revenue_minor),
        amountSearchTokens(pnl.total_cost_minor),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase(),
      amountText: netText,
      amountMinor: pnl.total_net_minor,
      statusLabel: pnl.paid_back ? "已回本" : statusMeta.label,
      statusTone: pnl.total_net_minor >= 0 ? "positive" : "negative",
      route: "/ventures",
    };
  });
}

export function buildSubscriptionSearchItems(subs: Subscription[]): SearchItem[] {
  return subs.map((s) => {
    const cadence = cadenceText(s);
    const priceText = s.price_minor != null ? money(s.price_minor) : s.variable ? `${money(s.variable.min, "CNY", { whole: true })}–${money(s.variable.max, "CNY", { whole: true })}` : "—";
    let statusLabel = "生效中";
    let statusTone: SearchItem["statusTone"] = "positive";
    if (s.charges.some((c) => c.after_cancel)) {
      statusLabel = "已退仍扣";
      statusTone = "negative";
    } else if (s.lifecycle_status === "trial") {
      statusLabel = "试用中";
      statusTone = "info";
    } else if (s.renewal === "manual") {
      statusLabel = "需手动续";
      statusTone = "warning";
    } else if (s.billing_period === "unknown" || s.billing_period === "irregular") {
      statusLabel = "周期未知";
      statusTone = "neutral";
    } else if (s.lifecycle_status === "ended") {
      statusLabel = "已结束";
      statusTone = "neutral";
    }

    return {
      id: `subscription:${s.subscription_id}`,
      kind: "subscription",
      title: s.merchant_name,
      subtitle: [s.plan_name, cadence, s.note].filter(Boolean).join(" · "),
      keywords: [
        s.merchant_name,
        s.plan_name ?? "",
        cadence,
        statusLabel,
        s.note ?? "",
        s.kind === "bill" ? "固定账单" : "订阅",
        amountSearchTokens(s.price_minor),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase(),
      amountText: priceText,
      amountMinor: s.price_minor,
      statusLabel,
      statusTone,
      route: "/subs",
      merchantName: s.merchant_name,
      categoryId: s.category_id,
    };
  });
}

export function buildGoalSearchItems(goals: Goal[]): SearchItem[] {
  return goals.map((g) => {
    const needMonthly = money(g.required_monthly.pmt_minor, "CNY", { whole: true });
    const tierTone: SearchItem["statusTone"] =
      g.feasibility.tier === "comfortable" || g.feasibility.tier === "feasible"
        ? "positive"
        : g.feasibility.tier === "tight" || g.feasibility.tier === "stretch"
          ? "warning"
          : "negative";

    return {
      id: `goal:${g.goal_id}`,
      kind: "goal",
      title: g.name,
      subtitle: `${g.short_name} · 到位日 ${g.funds_needed_by} · ${g.feasibility.label}`,
      keywords: [
        g.name,
        g.short_name,
        g.category,
        g.feasibility.label,
        g.lead_reason,
        g.funds_needed_by,
        g.projected_date ?? "",
        amountSearchTokens(g.required_monthly.pmt_minor),
        amountSearchTokens(g.progress.total_minor),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase(),
      amountText: `${needMonthly}/月`,
      amountMinor: g.required_monthly.pmt_minor,
      statusLabel: g.feasibility.label,
      statusTone: tierTone,
      route: "/goals",
    };
  });
}

function normalizeNumericTerm(term: string): string | null {
  const cleaned = term.replace(/[¥￥,，元\s]/g, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  return cleaned;
}

export interface SearchPredicates {
  minMinor?: number;
  minExclusive?: boolean;
  maxMinor?: number;
  maxExclusive?: boolean;
  statusFilter?: "pending" | "confirmed" | "excluded";
  monthPrefix?: string;
  textTerms: string[];
}

/**
 * 解析高级检索谓词：
 * - 金额门槛：`>500`、`>=500`、`<100`、`<=100`（单位：元，转为整数分）
 * - 账目状态：`pending`/`待确认`、`confirmed`/`已确认`、`excluded`/`已排除`
 * - 年月前缀：`YYYY-MM`（如 `2026-11`）
 */
export function parseSearchPredicates(rawQuery: string): SearchPredicates {
  const tokens = rawQuery.trim().split(/\s+/).filter(Boolean);
  const res: SearchPredicates = { textTerms: [] };

  for (const token of tokens) {
    const lower = token.toLowerCase();
    const cmpMatch = /^(>=|<=|>|<)[¥￥]?(\d+(?:\.\d+)?)$/.exec(lower);
    if (cmpMatch) {
      const op = cmpMatch[1]!;
      const minor = Math.round(Number(cmpMatch[2]) * 100);
      if (op === ">" || op === ">=") {
        res.minMinor = minor;
        res.minExclusive = op === ">";
      } else {
        res.maxMinor = minor;
        res.maxExclusive = op === "<";
      }
      continue;
    }

    if (lower === "pending" || token === "待确认") {
      res.statusFilter = "pending";
      continue;
    }
    if (lower === "confirmed" || token === "已确认") {
      res.statusFilter = "confirmed";
      continue;
    }
    if (lower === "excluded" || token === "已排除") {
      res.statusFilter = "excluded";
      continue;
    }
    if (/^\d{4}-\d{2}$/.test(token)) {
      res.monthPrefix = token;
      continue;
    }

    res.textTerms.push(lower);
  }

  return res;
}

function matchesPredicates(item: SearchItem, pred: SearchPredicates): boolean {
  if (pred.statusFilter) {
    if (item.kind !== "entry" || !item.entry) return false;
    if (item.entry.status !== pred.statusFilter) return false;
  }
  if (pred.monthPrefix) {
    if (item.kind === "entry" && item.entry) {
      if (!item.entry.business_date.startsWith(pred.monthPrefix)) return false;
    } else if (!item.keywords.includes(pred.monthPrefix)) {
      return false;
    }
  }
  if (pred.minMinor != null || pred.maxMinor != null) {
    const val = item.kind === "entry" && item.entry ? item.entry.amount_minor : item.amountMinor;
    if (val == null) return false;
    if (pred.minMinor != null) {
      if (pred.minExclusive ? !(val > pred.minMinor) : !(val >= pred.minMinor)) return false;
    }
    if (pred.maxMinor != null) {
      if (pred.maxExclusive ? !(val < pred.maxMinor) : !(val <= pred.maxMinor)) return false;
    }
  }
  return true;
}

function scoreItem(item: SearchItem, pred: SearchPredicates): number {
  if (!matchesPredicates(item, pred)) return 0;

  const titleLower = item.title.toLowerCase();
  const subLower = item.subtitle.toLowerCase();
  const terms = pred.textTerms;
  let total = terms.length === 0 ? 50 : 0;

  for (const term of terms) {
    const numTerm = normalizeNumericTerm(term);
    let termScore = 0;

    if (titleLower === term) termScore = Math.max(termScore, 120);
    else if (titleLower.startsWith(term)) termScore = Math.max(termScore, 80);
    else if (titleLower.includes(term)) termScore = Math.max(termScore, 55);

    if (subLower.includes(term)) termScore = Math.max(termScore, 30);
    if (item.keywords.includes(term)) termScore = Math.max(termScore, 20);
    if (numTerm && item.keywords.includes(numTerm)) termScore = Math.max(termScore, 42);

    if (termScore === 0) return 0;
    total += termScore;
  }

  // 同分下轻微偏好页面/事业/订阅/目标等高阶对象
  const kindBoost: Record<SearchCategory, number> = {
    page: 6,
    venture: 5,
    goal: 4,
    subscription: 3,
    entry: 1,
  };
  return total + kindBoost[item.kind];
}

const DEFAULT_GROUP_ORDER: SearchCategory[] = ["entry", "venture", "subscription", "goal", "page"];

export function searchGroupedItems(
  allItems: SearchItem[],
  rawQuery: string,
  options: { maxEntries?: number; maxPerGroup?: number } = {},
): SearchGroup[] {
  const { maxEntries = 12, maxPerGroup = 8 } = options;
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];
  const pred = parseSearchPredicates(rawQuery);
  const hasAnyPredicate =
    pred.minMinor != null ||
    pred.maxMinor != null ||
    pred.statusFilter != null ||
    pred.monthPrefix != null;
  if (pred.textTerms.length === 0 && !hasAnyPredicate) return [];

  const buckets = new Map<SearchCategory, Array<{ item: SearchItem; score: number }>>();
  for (const kind of DEFAULT_GROUP_ORDER) buckets.set(kind, []);

  for (const item of allItems) {
    const score = scoreItem(item, pred);
    if (score > 0) {
      buckets.get(item.kind)!.push({ item, score });
    }
  }

  const groups: Array<SearchGroup & { topScore: number }> = [];
  for (const kind of DEFAULT_GROUP_ORDER) {
    const list = buckets.get(kind)!;
    if (list.length === 0) continue;
    list.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.item.sortDate && b.item.sortDate) return b.item.sortDate.localeCompare(a.item.sortDate) * -1;
      return a.item.title.localeCompare(b.item.title, "zh-CN");
    });
    const cap = kind === "entry" ? maxEntries : maxPerGroup;
    groups.push({
      kind,
      label: SEARCH_CATEGORY_LABEL[kind],
      totalMatches: list.length,
      items: list.slice(0, cap).map((x) => x.item),
      topScore: list[0]!.score,
    });
  }

  groups.sort((a, b) => b.topScore - a.topScore);
  return groups.map(({ topScore: _topScore, ...group }) => group);
}

// ---- 最近访问（localStorage，每数据集最多置顶 5 条） ----

const RECENT_STORAGE_KEY = "yunshu:global-search-recent:v1";
const MAX_RECENT = 5;

export function readRecentVisits(dataset: string): RecentVisitItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (x): x is RecentVisitItem =>
          Boolean(x) &&
          typeof x === "object" &&
          typeof (x as RecentVisitItem).id === "string" &&
          typeof (x as RecentVisitItem).title === "string" &&
          (x as RecentVisitItem).dataset === dataset,
      )
      .slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

export function recordRecentVisit(item: SearchItem, dataset: string): RecentVisitItem[] {
  const entry: RecentVisitItem = {
    id: item.id,
    kind: item.kind,
    title: item.title,
    subtitle: item.subtitle,
    route: item.route,
    amountText: item.amountText,
    dataset,
    visitedAt: Date.now(),
  };

  if (typeof window === "undefined") return [entry];
  try {
    const raw = window.localStorage.getItem(RECENT_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    const all = Array.isArray(parsed) ? (parsed as RecentVisitItem[]) : [];
    const others = all.filter((x) => x.dataset !== dataset);
    const same = all
      .filter((x) => x.dataset === dataset && x.id !== item.id)
      .slice(0, MAX_RECENT - 1);
    const nextForDataset = [entry, ...same];
    window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify([...nextForDataset, ...others]));
    return nextForDataset;
  } catch {
    return [entry];
  }
}

export function clearRecentVisits(dataset: string): RecentVisitItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(RECENT_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    const all = Array.isArray(parsed) ? (parsed as RecentVisitItem[]) : [];
    const remaining = all.filter((x) => x.dataset !== dataset);
    window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(remaining));
  } catch {
    // ignore storage failures
  }
  return [];
}
