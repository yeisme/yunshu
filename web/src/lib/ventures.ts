import { useEffect, useSyncExternalStore } from "react";
import {
  Ventures as VenturesApi,
  type AssetValuation,
  type EntryRow,
  type VentureLifetimeSummary,
  type VentureLinkRecord,
  type VentureMonthSlice,
  type VenturePnL as GoVenturePnL,
  type VenturePortfolioAnalytics,
  type VenturePortfolioMonth,
  type VentureRecord,
} from "@/mygo";
import type { Subscription } from "@/lib/derive/subscriptions";
import { addMonths, money } from "@/lib/format";

/**
 * 事业损益前端模型、月报派生与本地演示状态层（严格对齐 spec/venture-pnl.md §2–§6）。
 *
 * - real 数据集：由页面与对话框直接调用 web/src/mygo.ts 的 Ventures.* Go 绑定
 * - demo 数据集：由本模块提供固定演示事业、分摊联动与月报派生，界面统一标明「演示数据」
 */

export type VentureKind = "content" | "service" | "product" | "other";
export type VentureStatus = "active" | "paused" | "ended";
export type VentureSubjectKind = "entry" | "subscription" | "asset";
export type VentureLinkRole = "cost" | "revenue" | "both" | "shared";
export type VentureAttribution = "direct" | "allocated";
export type VentureCostBucket = "subscription" | "amortization" | "one_time";

export interface Venture {
  venture_id: string;
  name: string;
  kind: VentureKind;
  started_on: string;
  ended_on: string | null;
  status: VentureStatus;
  revenue_target_minor: number | null;
  notes: string | null;
  created_at: string;
  /** 乐观锁版本号（真实模式来自 changelog，演示会话默认为 1 并在每次写入递增） */
  revision?: number;
  /** 产出计量单位（如「期视频」「篇专栏」），可空 */
  output_unit: string | null;
  /** 每月产出数（YYYY-MM -> 数量）；缺失或 null 时不估算单位成本 */
  monthly_outputs: Record<string, number | null>;
}

export interface VentureLink {
  link_id: string;
  venture_id: string;
  subject_kind: VentureSubjectKind;
  /** 账目 entry_id / 订阅 subscription_id / 资产 asset_id */
  subject_id: string;
  /** 展示用名称（商户名、订阅名或资产名） */
  subject_label: string;
  category_id: string | null;
  role: VentureLinkRole;
  /** 分摊比例（基点，10000 = 100%），必须显式展示，不许静默 100% */
  share_bp: number;
  attribution: VentureAttribution;
  /** 成本构成归类（收入侧为 null） */
  cost_bucket: VentureCostBucket | null;
  /** 收入来源标签（如「创作激励」「充电/赞赏」「商单」） */
  revenue_source: string | null;
  /** 原始单期/单笔金额（分），按 share_bp 折算后才计入事业损益 */
  amount_minor: number;
  /** 业务发生日（YYYY-MM-DD） */
  business_date: string;
  /** 若为周期性成本（订阅/摊销），覆盖哪些月份（YYYY-MM）用于月度损益图 */
  recurring_months?: string[];
  note: string | null;
}

export interface MonthlyPnlPoint {
  month: string;
  revenue_minor: number;
  cost_minor: number;
  net_minor: number;
  output_count: number | null;
}

export interface CostBreakdownItem {
  bucket: VentureCostBucket;
  label: string;
  amount_minor: number;
  ratio: number;
}

export interface RevenueSourceItem {
  source: string;
  amount_minor: number;
  ratio: number;
}

export interface VenturePnl {
  venture: Venture;
  links: VentureLink[];
  as_of_month: string;
  total_revenue_minor: number;
  total_cost_minor: number;
  total_net_minor: number;
  month_revenue_minor: number;
  month_cost_minor: number;
  month_net_minor: number;
  /** 回本进度比值（收入 / 成本）；成本为 0 时为 null */
  payback_ratio: number | null;
  paid_back: boolean;
  /** 预计回本月份 YYYY-MM；已回本或近 3 月均净收益 ≤ 0 时为 null */
  projected_payback_month: string | null;
  projected_payback_reason: string;
  monthly: MonthlyPnlPoint[];
  cost_breakdown: CostBreakdownItem[];
  revenue_sources: RevenueSourceItem[];
  /** 当月产出数；缺失时 unit_cost_minor 与 unit_revenue_minor 必须为 null */
  current_output_count: number | null;
  unit_cost_minor: number | null;
  unit_revenue_minor: number | null;
  /** 成本侧的 share_bp 范围提示，用于卡片透出分摊透明度 */
  cost_share_range: { min_bp: number; max_bp: number } | null;
}

export interface VenturesOverview {
  items: VenturePnl[];
  total_revenue_minor: number;
  total_cost_minor: number;
  total_net_minor: number;
  paid_back_count: number;
  investing_count: number;
}

export const VENTURE_KIND_LABEL: Record<VentureKind, string> = {
  content: "内容创作",
  service: "服务咨询",
  product: "产品开发",
  other: "其他事业",
};

export const VENTURE_STATUS_META: Record<VentureStatus, { label: string; tone: "positive" | "warning" | "neutral" }> = {
  active: { label: "进行中", tone: "positive" },
  paused: { label: "已暂停", tone: "warning" },
  ended: { label: "已结束", tone: "neutral" },
};

export const COST_BUCKET_LABEL: Record<VentureCostBucket, string> = {
  subscription: "订阅",
  amortization: "设备摊销",
  one_time: "一次性",
};

export const SUBJECT_KIND_LABEL: Record<VentureSubjectKind, string> = {
  entry: "账目",
  subscription: "订阅",
  asset: "资产摊销",
};

export const LINK_ROLE_LABEL: Record<VentureLinkRole, string> = {
  cost: "成本",
  revenue: "收入",
  both: "收支共用",
  shared: "分摊费用",
};

/** 将基点 share_bp 转成可读百分比（如 6000 -> "60%"，1250 -> "12.5%"） */
export function formatShareBp(shareBp: number): string {
  const pct = shareBp / 100;
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1)}%`;
}

/** 显式分摊文案：不许静默 100%（spec/venture-pnl.md §6.1） */
export function shareDisclosureText(shareBp: number, role: VentureLinkRole): string {
  const pct = formatShareBp(shareBp);
  if (shareBp === 0) return "按 0% 计入（不归事业）";
  if (role === "revenue") return `按 ${pct} 计入事业收入`;
  if (role === "both") return `按 ${pct} 计入事业收支`;
  return `按 ${pct} 计入事业成本`;
}

/** 计算自然月起止日期（YYYY-MM -> { from, to }） */
export function monthDateRange(ym: string): { from: string; to: string } {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    from: `${ym}-01`,
    to: `${ym}-${String(lastDay).padStart(2, "0")}`,
  };
}

/** 返回最近 count 个完整月（倒序，最新在前，如 ["2026-11", "2026-10", ...]） */
export function recentCompleteMonths(asOfMonth: string, count = 6): string[] {
  const base = `${asOfMonth}-01`;
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(addMonths(base, -i, 1).slice(0, 7));
  }
  return out;
}

/** 计算按 share_bp 折算后的分摊金额（整数分） */
export function allocatedMinor(amountMinor: number, shareBp: number): number {
  return Math.round((amountMinor * shareBp) / 10000);
}

/** 订阅 merchant 名转为与 subscriptions.ts 一致的 slug（用于反向标签匹配） */
export function subscriptionSlug(name: string): string {
  return name.toLowerCase().replace(/\s+/g, "-");
}

/** 回本进度诚实文案（spec/venture-pnl.md §6.3） */
export function paybackStatusText(pnl: Pick<VenturePnl, "payback_ratio" | "paid_back" | "total_cost_minor">): string {
  if (pnl.total_cost_minor <= 0 || pnl.payback_ratio == null) {
    return "暂无已归属成本，无法计算回本进度";
  }
  const pct = Math.round(pnl.payback_ratio * 100);
  if (pnl.paid_back) {
    return `已回本 · 累计回收 ${pct}%`;
  }
  return `还在投入期，已回收 ${pct}%`;
}

export interface PaybackBarLayout {
  applicable: boolean;
  pct: number;
  paidBack: boolean;
  /** 进度条满槽对应的百分比上限：未回本为 100；已超 100% 时向上取整以容纳 100% 基准线与超额段 */
  scaleMaxPct: number;
  /** 100% 基准线在轨道中的横向位置（0–100） */
  baselineLeftPct: number;
  /** 0–100%（本金回收段）在轨道中的宽度（0–100） */
  baseWidthPct: number;
  /** >100%（超额净收益段）在轨道中的宽度（0–100） */
  surplusWidthPct: number;
  /** 差额或超额金额（分）：未回本为正数「还差」，已回本为净超出额（>= 0） */
  gapOrSurplusMinor: number;
  /** 简明回本差额标签，如「已回本 · 超出 ¥2,001.00」或「还差 ¥736.80」 */
  gapLabel: string;
}

/** 计算带 100% 基准线与超额色阶的回本进度条几何分布与差额文案 */
export function derivePaybackBarLayout(
  pnl: Pick<VenturePnl, "payback_ratio" | "paid_back" | "total_cost_minor" | "total_revenue_minor">,
): PaybackBarLayout {
  if (pnl.total_cost_minor <= 0 || pnl.payback_ratio == null) {
    return {
      applicable: false,
      pct: 0,
      paidBack: false,
      scaleMaxPct: 100,
      baselineLeftPct: 100,
      baseWidthPct: 0,
      surplusWidthPct: 0,
      gapOrSurplusMinor: 0,
      gapLabel: "暂无成本（不适用）",
    };
  }
  const pct = Math.max(0, Math.round(pnl.payback_ratio * 100));
  const paidBack = pnl.paid_back || pct >= 100;
  const diffMinor = pnl.total_revenue_minor - pnl.total_cost_minor;
  if (!paidBack) {
    const remainMinor = Math.max(0, -diffMinor);
    return {
      applicable: true,
      pct,
      paidBack: false,
      scaleMaxPct: 100,
      baselineLeftPct: 100,
      baseWidthPct: Math.min(100, pct),
      surplusWidthPct: 0,
      gapOrSurplusMinor: remainMinor,
      gapLabel: `还差 ${money(remainMinor)}`,
    };
  }
  const surplusMinor = Math.max(0, diffMinor);
  const scaleMaxPct = pct <= 100 ? 100 : Math.max(125, Math.ceil((pct + 15) / 50) * 50);
  const baselineLeftPct = (100 / scaleMaxPct) * 100;
  const surplusWidthPct = pct > 100 ? ((pct - 100) / scaleMaxPct) * 100 : 0;
  return {
    applicable: true,
    pct,
    paidBack: true,
    scaleMaxPct,
    baselineLeftPct,
    baseWidthPct: baselineLeftPct,
    surplusWidthPct,
    gapOrSurplusMinor: surplusMinor,
    gapLabel: surplusMinor > 0 ? `已回本 · 超出 ${money(surplusMinor)}` : "已回本 · 已持平",
  };
}

const DEMO_AS_OF_MONTH = "2026-11";
const DEMO_MONTHS = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];

const INITIAL_VENTURES: Venture[] = [
  {
    venture_id: "vn_video",
    name: "视频创作",
    kind: "content",
    started_on: "2026-06-01",
    ended_on: null,
    status: "active",
    revenue_target_minor: 500000,
    notes: "B 站数码与工具效率频道；大会员与网盘同时自用，按比例分摊进成本。",
    created_at: "2026-06-01T10:00:00+08:00",
    output_unit: "期视频",
    monthly_outputs: {
      "2026-06": 2,
      "2026-07": 3,
      "2026-08": 3,
      "2026-09": 4,
      "2026-10": 4,
      "2026-11": 4,
    },
  },
  {
    venture_id: "vn_indie",
    name: "独立开发工具",
    kind: "product",
    started_on: "2026-08-01",
    ended_on: null,
    status: "active",
    revenue_target_minor: 800000,
    notes: "个人桌面小工具与 CLI 插件，目前处于早期投入与口碑积累阶段。",
    created_at: "2026-08-01T09:30:00+08:00",
    output_unit: "个版本",
    monthly_outputs: {},
  },
  {
    venture_id: "vn_writing",
    name: "技术专栏连载",
    kind: "content",
    started_on: "2026-07-01",
    ended_on: null,
    status: "paused",
    revenue_target_minor: null,
    notes: "暂停更新中，保留历史收支与仍在分摊的协作工具费用。",
    created_at: "2026-07-05T14:20:00+08:00",
    output_unit: "篇专栏",
    monthly_outputs: {},
  },
];

const INITIAL_LINKS: VentureLink[] = [
  // —— 视频创作：成本侧（订阅 + 设备摊销 + 一次性） ——
  {
    link_id: "vln_01",
    venture_id: "vn_video",
    subject_kind: "subscription",
    subject_id: "b站大会员",
    subject_label: "B站大会员",
    category_id: "cat_subscription",
    role: "cost",
    share_bp: 6000,
    attribution: "allocated",
    cost_bucket: "subscription",
    revenue_source: null,
    amount_minor: 2500,
    business_date: "2026-11-22",
    recurring_months: ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"],
    note: "60% 用于高清投稿与素材参考，40% 个人追番",
  },
  {
    link_id: "vln_02",
    venture_id: "vn_video",
    subject_kind: "entry",
    subject_id: "led_demo_0452",
    subject_label: "B站大会员（11月账单）",
    category_id: "cat_subscription",
    role: "cost",
    share_bp: 6000,
    attribution: "allocated",
    cost_bucket: "subscription",
    revenue_source: null,
    amount_minor: 2500,
    business_date: "2026-11-22",
    note: "关联账本单笔核对（演示链接，与订阅分摊一致）",
  },
  {
    link_id: "vln_03",
    venture_id: "vn_video",
    subject_kind: "subscription",
    subject_id: "adobe",
    subject_label: "Adobe",
    category_id: "cat_software",
    role: "cost",
    share_bp: 10000,
    attribution: "direct",
    cost_bucket: "subscription",
    revenue_source: null,
    amount_minor: 8800,
    business_date: "2026-11-26",
    recurring_months: ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"],
    note: "仅用于剪辑与封面制作，全额归视频创作",
  },
  {
    link_id: "vln_04",
    venture_id: "vn_video",
    subject_kind: "entry",
    subject_id: "led_demo_0457",
    subject_label: "Adobe（11月账单）",
    category_id: "cat_software",
    role: "cost",
    share_bp: 10000,
    attribution: "direct",
    cost_bucket: "subscription",
    revenue_source: null,
    amount_minor: 8800,
    business_date: "2026-11-26",
    note: "纯剪辑使用",
  },
  {
    link_id: "vln_05",
    venture_id: "vn_video",
    subject_kind: "subscription",
    subject_id: "百度网盘",
    subject_label: "百度网盘",
    category_id: "cat_subscription",
    role: "cost",
    share_bp: 5000,
    attribution: "allocated",
    cost_bucket: "subscription",
    revenue_source: null,
    amount_minor: 2500,
    business_date: "2026-11-11",
    recurring_months: ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"],
    note: "50% 存工程素材；20% 归技术专栏，30% 个人留存",
  },
  {
    link_id: "vln_06",
    venture_id: "vn_video",
    subject_kind: "asset",
    subject_id: "ast_mic_kit",
    subject_label: "麦克风与补光灯套件（12月摊销）",
    category_id: "cat_shopping",
    role: "cost",
    share_bp: 10000,
    attribution: "direct",
    cost_bucket: "amortization",
    revenue_source: null,
    amount_minor: 12000,
    business_date: "2026-06-15",
    recurring_months: ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"],
    note: "设备总价 ¥1,440 按 12 个月摊销",
  },
  {
    link_id: "vln_07",
    venture_id: "vn_video",
    subject_kind: "entry",
    subject_id: "ent_bgm_pack",
    subject_label: "商用配乐与音效素材包",
    category_id: "cat_software",
    role: "cost",
    share_bp: 10000,
    attribution: "direct",
    cost_bucket: "one_time",
    revenue_source: null,
    amount_minor: 19900,
    business_date: "2026-08-12",
    note: "一次性买断版权素材",
  },
  // —— 视频创作：收入侧 ——
  {
    link_id: "vln_08",
    venture_id: "vn_video",
    subject_kind: "entry",
    subject_id: "rev_video_06",
    subject_label: "B站创作激励（6月）",
    category_id: "cat_other",
    role: "revenue",
    share_bp: 10000,
    attribution: "direct",
    cost_bucket: null,
    revenue_source: "创作激励",
    amount_minor: 12800,
    business_date: "2026-06-28",
    note: "冷启动首月激励",
  },
  {
    link_id: "vln_09",
    venture_id: "vn_video",
    subject_kind: "entry",
    subject_id: "rev_video_07",
    subject_label: "B站创作激励（7月）",
    category_id: "cat_other",
    role: "revenue",
    share_bp: 10000,
    attribution: "direct",
    cost_bucket: null,
    revenue_source: "创作激励",
    amount_minor: 26500,
    business_date: "2026-07-28",
    note: null,
  },
  {
    link_id: "vln_10",
    venture_id: "vn_video",
    subject_kind: "entry",
    subject_id: "rev_video_08",
    subject_label: "B站创作激励 + 充电（8月）",
    category_id: "cat_other",
    role: "revenue",
    share_bp: 10000,
    attribution: "direct",
    cost_bucket: null,
    revenue_source: "创作激励",
    amount_minor: 41000,
    business_date: "2026-08-29",
    note: null,
  },
  {
    link_id: "vln_11",
    venture_id: "vn_video",
    subject_kind: "entry",
    subject_id: "rev_video_09",
    subject_label: "工具测评商单（9月）",
    category_id: "cat_other",
    role: "revenue",
    share_bp: 10000,
    attribution: "direct",
    cost_bucket: null,
    revenue_source: "商单",
    amount_minor: 95000,
    business_date: "2026-09-24",
    note: "首单软广植入",
  },
  {
    link_id: "vln_12",
    venture_id: "vn_video",
    subject_kind: "entry",
    subject_id: "rev_video_10",
    subject_label: "B站创作激励（10月）",
    category_id: "cat_other",
    role: "revenue",
    share_bp: 10000,
    attribution: "direct",
    cost_bucket: null,
    revenue_source: "创作激励",
    amount_minor: 62000,
    business_date: "2026-10-28",
    note: null,
  },
  {
    link_id: "vln_13",
    venture_id: "vn_video",
    subject_kind: "entry",
    subject_id: "rev_video_11a",
    subject_label: "B站创作激励（11月）",
    category_id: "cat_other",
    role: "revenue",
    share_bp: 10000,
    attribution: "direct",
    cost_bucket: null,
    revenue_source: "创作激励",
    amount_minor: 98000,
    business_date: "2026-11-25",
    note: null,
  },
  {
    link_id: "vln_14",
    venture_id: "vn_video",
    subject_kind: "entry",
    subject_id: "rev_video_11b",
    subject_label: "B站充电与赞赏（11月）",
    category_id: "cat_other",
    role: "revenue",
    share_bp: 10000,
    attribution: "direct",
    cost_bucket: null,
    revenue_source: "充电/赞赏",
    amount_minor: 26000,
    business_date: "2026-11-27",
    note: null,
  },

  // —— 独立开发工具：仍在投入期（已回收 < 100%），未记录产出数 ——
  {
    link_id: "vln_21",
    venture_id: "vn_indie",
    subject_kind: "subscription",
    subject_id: "jetbrains",
    subject_label: "JetBrains",
    category_id: "cat_software",
    role: "cost",
    share_bp: 8000,
    attribution: "allocated",
    cost_bucket: "subscription",
    revenue_source: null,
    amount_minor: 8900,
    business_date: "2026-11-19",
    recurring_months: ["2026-08", "2026-09", "2026-10", "2026-11"],
    note: "80% 用于独立开发，20% 业余学习",
  },
  {
    link_id: "vln_22",
    venture_id: "vn_indie",
    subject_kind: "entry",
    subject_id: "led_demo_0448",
    subject_label: "JetBrains（11月账单）",
    category_id: "cat_software",
    role: "cost",
    share_bp: 8000,
    attribution: "allocated",
    cost_bucket: "subscription",
    revenue_source: null,
    amount_minor: 8900,
    business_date: "2026-11-19",
    note: "按 80% 计入",
  },
  {
    link_id: "vln_23",
    venture_id: "vn_indie",
    subject_kind: "subscription",
    subject_id: "vercel",
    subject_label: "Vercel",
    category_id: "cat_cloud",
    role: "cost",
    share_bp: 10000,
    attribution: "direct",
    cost_bucket: "subscription",
    revenue_source: null,
    amount_minor: 2000,
    business_date: "2026-11-16",
    recurring_months: ["2026-08", "2026-09", "2026-10", "2026-11"],
    note: "官网与文档托管",
  },
  {
    link_id: "vln_24",
    venture_id: "vn_indie",
    subject_kind: "subscription",
    subject_id: "cloudflare",
    subject_label: "Cloudflare",
    category_id: "cat_cloud",
    role: "cost",
    share_bp: 7000,
    attribution: "allocated",
    cost_bucket: "subscription",
    revenue_source: null,
    amount_minor: 2000,
    business_date: "2026-11-10",
    recurring_months: ["2026-08", "2026-09", "2026-10", "2026-11"],
    note: "70% 归工具分发 CDN，30% 个人站点",
  },
  {
    link_id: "vln_25",
    venture_id: "vn_indie",
    subject_kind: "subscription",
    subject_id: "github-copilot",
    subject_label: "GitHub Copilot",
    category_id: "cat_software",
    role: "cost",
    share_bp: 6000,
    attribution: "allocated",
    cost_bucket: "subscription",
    revenue_source: null,
    amount_minor: 7000,
    business_date: "2026-11-15",
    recurring_months: ["2026-08", "2026-09", "2026-10", "2026-11"],
    note: "60% 归独立开发，40% 日常学习",
  },
  {
    link_id: "vln_26",
    venture_id: "vn_indie",
    subject_kind: "asset",
    subject_id: "ast_mac_mini",
    subject_label: "Mac mini 开发机（24月摊销）",
    category_id: "cat_shopping",
    role: "cost",
    share_bp: 5000,
    attribution: "allocated",
    cost_bucket: "amortization",
    revenue_source: null,
    amount_minor: 22000,
    business_date: "2026-08-03",
    recurring_months: ["2026-08", "2026-09", "2026-10", "2026-11"],
    note: "按 50% 分摊给独立开发，其余为个人日常使用",
  },
  {
    link_id: "vln_27",
    venture_id: "vn_indie",
    subject_kind: "entry",
    subject_id: "ent_apple_dev",
    subject_label: "Apple 开发者年费",
    category_id: "cat_software",
    role: "cost",
    share_bp: 10000,
    attribution: "direct",
    cost_bucket: "one_time",
    revenue_source: null,
    amount_minor: 68800,
    business_date: "2026-08-05",
    note: "签名与公证必需费用",
  },
  {
    link_id: "vln_28",
    venture_id: "vn_indie",
    subject_kind: "entry",
    subject_id: "rev_indie_09",
    subject_label: "早鸟买断授权（9月）",
    category_id: "cat_other",
    role: "revenue",
    share_bp: 10000,
    attribution: "direct",
    cost_bucket: null,
    revenue_source: "买断授权",
    amount_minor: 18000,
    business_date: "2026-09-20",
    note: null,
  },
  {
    link_id: "vln_29",
    venture_id: "vn_indie",
    subject_kind: "entry",
    subject_id: "rev_indie_10",
    subject_label: "买断授权与赞助（10月）",
    category_id: "cat_other",
    role: "revenue",
    share_bp: 10000,
    attribution: "direct",
    cost_bucket: null,
    revenue_source: "买断授权",
    amount_minor: 36000,
    business_date: "2026-10-26",
    note: null,
  },
  {
    link_id: "vln_30",
    venture_id: "vn_indie",
    subject_kind: "entry",
    subject_id: "rev_indie_11",
    subject_label: "买断授权与赞助（11月）",
    category_id: "cat_other",
    role: "revenue",
    share_bp: 10000,
    attribution: "direct",
    cost_bucket: null,
    revenue_source: "买断授权",
    amount_minor: 44000,
    business_date: "2026-11-24",
    note: null,
  },

  // —— 技术专栏连载：已暂停，投入期且月净收益 ≤ 0 ——
  {
    link_id: "vln_31",
    venture_id: "vn_writing",
    subject_kind: "subscription",
    subject_id: "notion",
    subject_label: "Notion",
    category_id: "cat_subscription",
    role: "cost",
    share_bp: 4000,
    attribution: "allocated",
    cost_bucket: "subscription",
    revenue_source: null,
    amount_minor: 3200,
    business_date: "2026-11-25",
    recurring_months: ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11"],
    note: "40% 用于专栏草稿与大纲，60% 个人知识库",
  },
  {
    link_id: "vln_32",
    venture_id: "vn_writing",
    subject_kind: "subscription",
    subject_id: "百度网盘",
    subject_label: "百度网盘",
    category_id: "cat_subscription",
    role: "cost",
    share_bp: 2000,
    attribution: "allocated",
    cost_bucket: "subscription",
    revenue_source: null,
    amount_minor: 2500,
    business_date: "2026-11-11",
    recurring_months: ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11"],
    note: "与视频创作共享订阅：此处按 20% 计入（两事业合计 70% ≤ 100%）",
  },
  {
    link_id: "vln_33",
    venture_id: "vn_writing",
    subject_kind: "entry",
    subject_id: "ent_cover_art",
    subject_label: "专栏封面插画约稿",
    category_id: "cat_other",
    role: "cost",
    share_bp: 10000,
    attribution: "direct",
    cost_bucket: "one_time",
    revenue_source: null,
    amount_minor: 35000,
    business_date: "2026-07-10",
    note: "一次性视觉委托",
  },
  {
    link_id: "vln_34",
    venture_id: "vn_writing",
    subject_kind: "entry",
    subject_id: "rev_writing_08",
    subject_label: "专栏读者订阅分成（8月）",
    category_id: "cat_other",
    role: "revenue",
    share_bp: 10000,
    attribution: "direct",
    cost_bucket: null,
    revenue_source: "专栏分成",
    amount_minor: 14500,
    business_date: "2026-08-30",
    note: null,
  },
];

/** 判断演示链路中某条关联应归为收入还是成本（避免 role=both 在单笔金额上同时加减抵消） */
function linkActsAsRevenue(link: Pick<VentureLink, "role" | "subject_id" | "revenue_source" | "cost_bucket">): boolean {
  if (link.role === "revenue") return true;
  if (link.role === "both") {
    return link.subject_id.startsWith("rev_") || (link.revenue_source != null && link.cost_bucket == null);
  }
  return false;
}

/** 判断某条 link 是否仅为账本单笔镜像（防止与同月订阅重复累加进演示合计） */
function isEntryMirrorOfSubscription(link: VentureLink, allLinks: VentureLink[]): boolean {
  if (link.subject_kind !== "entry" || linkActsAsRevenue(link)) return false;
  const labelPrefix = link.subject_label.replace(/（.*?）/g, "").trim().toLowerCase();
  return allLinks.some(
    (other) =>
      other.venture_id === link.venture_id &&
      other.subject_kind === "subscription" &&
      other.subject_label.trim().toLowerCase() === labelPrefix,
  );
}

/** 严格按 spec/venture-pnl.md §3 计算单个事业的损益、回本进度与单位经济 */
export function deriveVenturePnl(venture: Venture, allLinks: VentureLink[], asOfMonth = DEMO_AS_OF_MONTH): VenturePnl {
  const links = allLinks.filter((l) => l.venture_id === venture.venture_id);
  const startMonth = venture.started_on.slice(0, 7);
  const months = DEMO_MONTHS.filter((m) => m >= startMonth && m <= asOfMonth);
  if (months.length === 0) months.push(asOfMonth);

  const monthMap = new Map<string, MonthlyPnlPoint>(
    months.map((m) => [
      m,
      { month: m, revenue_minor: 0, cost_minor: 0, net_minor: 0, output_count: venture.monthly_outputs[m] ?? null },
    ]),
  );

  const bucketTotals: Record<VentureCostBucket, number> = {
    subscription: 0,
    amortization: 0,
    one_time: 0,
  };
  const revenueSourceTotals = new Map<string, number>();

  let totalRevenue = 0;
  let totalCost = 0;
  let minCostShareBp = Number.POSITIVE_INFINITY;
  let maxCostShareBp = 0;

  for (const link of links) {
    // 演示中账本单笔与对应周期订阅均保留挂载用于双向演示，汇总金额时不重复双计
    if (isEntryMirrorOfSubscription(link, links)) continue;

    const alloc = allocatedMinor(link.amount_minor, link.share_bp);
    const activeMonths =
      link.recurring_months && link.recurring_months.length > 0
        ? link.recurring_months.filter((m) => m >= startMonth && m <= asOfMonth)
        : [link.business_date.slice(0, 7)];

    const isRevenue = linkActsAsRevenue(link);
    for (const m of activeMonths) {
      let bucket = monthMap.get(m);
      if (!bucket) {
        bucket = { month: m, revenue_minor: 0, cost_minor: 0, net_minor: 0, output_count: venture.monthly_outputs[m] ?? null };
        monthMap.set(m, bucket);
      }
      if (isRevenue) {
        bucket.revenue_minor += alloc;
        totalRevenue += alloc;
        const src = link.revenue_source || link.subject_label || "其他收入";
        revenueSourceTotals.set(src, (revenueSourceTotals.get(src) ?? 0) + alloc);
      } else {
        bucket.cost_minor += alloc;
        totalCost += alloc;
        const cb: VentureCostBucket =
          link.cost_bucket ?? (link.subject_kind === "subscription" ? "subscription" : link.subject_kind === "asset" ? "amortization" : "one_time");
        bucketTotals[cb] += alloc;
      }
    }
    if (!isRevenue) {
      minCostShareBp = Math.min(minCostShareBp, link.share_bp);
      maxCostShareBp = Math.max(maxCostShareBp, link.share_bp);
    }
  }

  const monthly = [...monthMap.values()]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((pt) => ({ ...pt, net_minor: pt.revenue_minor - pt.cost_minor }));

  const currentPoint = monthly.find((m) => m.month === asOfMonth) ?? monthly[monthly.length - 1] ?? {
    month: asOfMonth,
    revenue_minor: 0,
    cost_minor: 0,
    net_minor: 0,
    output_count: null,
  };

  const totalNet = totalRevenue - totalCost;
  const paybackRatio = totalCost > 0 ? totalRevenue / totalCost : null;
  const paidBack = paybackRatio != null && paybackRatio >= 1;

  // 预计回本日期：未回本时按近 3 个月均净收益推算；≤ 0 时诚实说明无法推算
  let projectedPaybackMonth: string | null = null;
  let projectedPaybackReason = "";
  if (totalCost <= 0) {
    projectedPaybackReason = "暂无已归属成本";
  } else if (paidBack) {
    // 找累计净收益首次转正的月份
    let cum = 0;
    let hitMonth: string | null = null;
    for (const pt of monthly) {
      cum += pt.net_minor;
      if (cum >= 0) {
        hitMonth = pt.month;
        break;
      }
    }
    projectedPaybackMonth = hitMonth ?? asOfMonth;
    projectedPaybackReason = hitMonth ? `已于 ${hitMonth} 达成回本` : "已达成回本";
  } else {
    const recent = monthly.slice(-3);
    const avgNet = recent.length > 0 ? recent.reduce((s, x) => s + x.net_minor, 0) / recent.length : 0;
    if (avgNet > 0) {
      const gap = totalCost - totalRevenue;
      const needMonths = Math.max(1, Math.ceil(gap / avgNet));
      projectedPaybackMonth = addMonths(`${asOfMonth}-01`, needMonths, 1).slice(0, 7);
      projectedPaybackReason = `按近 ${recent.length} 个月均净收益 +${money(Math.round(avgNet), "CNY", { whole: true })}/月推算`;
    } else {
      projectedPaybackMonth = null;
      projectedPaybackReason = "近 3 月均净收益 ≤ 0，暂无法推算回本日期";
    }
  }

  const costBreakdown: CostBreakdownItem[] = (["subscription", "amortization", "one_time"] as VentureCostBucket[]).map((b) => ({
    bucket: b,
    label: COST_BUCKET_LABEL[b],
    amount_minor: bucketTotals[b],
    ratio: totalCost > 0 ? bucketTotals[b] / totalCost : 0,
  }));

  const revenueSources: RevenueSourceItem[] = [...revenueSourceTotals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([source, amount_minor]) => ({
      source,
      amount_minor,
      ratio: totalRevenue > 0 ? amount_minor / totalRevenue : 0,
    }));

  const currentOutput = currentPoint.output_count;
  const hasValidOutput = currentOutput != null && currentOutput > 0;
  const unitCostMinor = hasValidOutput ? Math.round(currentPoint.cost_minor / currentOutput) : null;
  const unitRevenueMinor = hasValidOutput ? Math.round(currentPoint.revenue_minor / currentOutput) : null;

  return {
    venture,
    links,
    as_of_month: asOfMonth,
    total_revenue_minor: totalRevenue,
    total_cost_minor: totalCost,
    total_net_minor: totalNet,
    month_revenue_minor: currentPoint.revenue_minor,
    month_cost_minor: currentPoint.cost_minor,
    month_net_minor: currentPoint.net_minor,
    payback_ratio: paybackRatio,
    paid_back: paidBack,
    projected_payback_month: projectedPaybackMonth,
    projected_payback_reason: projectedPaybackReason,
    monthly,
    cost_breakdown: costBreakdown,
    revenue_sources: revenueSources,
    current_output_count: hasValidOutput ? currentOutput : null,
    unit_cost_minor: unitCostMinor,
    unit_revenue_minor: unitRevenueMinor,
    cost_share_range: Number.isFinite(minCostShareBp) ? { min_bp: minCostShareBp, max_bp: maxCostShareBp } : null,
  };
}

export function deriveAllVenturesOverview(ventures: Venture[], links: VentureLink[]): VenturesOverview {
  const items = ventures.map((v) => deriveVenturePnl(v, links));
  const total_revenue_minor = items.reduce((s, i) => s + i.total_revenue_minor, 0);
  const total_cost_minor = items.reduce((s, i) => s + i.total_cost_minor, 0);
  const total_net_minor = total_revenue_minor - total_cost_minor;
  const paid_back_count = items.filter((i) => i.paid_back).length;
  const investing_count = items.filter((i) => !i.paid_back && i.total_cost_minor > 0).length;
  return { items, total_revenue_minor, total_cost_minor, total_net_minor, paid_back_count, investing_count };
}

/**
 * 派生演示模式下的跨事业组合月度与累计总收入分析（与 Go Ventures.VenturePortfolioAnalytics 结构一致）。
 * 可直接传 `(months, anchorMonth)` 读取当前演示 store，也可通过 `overrideData` 传入自定义事业与分摊列表。
 */
export function deriveDemoVenturePortfolioAnalytics(
  months = 6,
  anchorMonth = DEMO_AS_OF_MONTH,
  overrideData?: { ventures: Venture[]; links: VentureLink[] },
): VenturePortfolioAnalytics {
  const count = Math.max(1, Math.min(24, Math.floor(months) || 6));
  const ventures = overrideData?.ventures ?? state.ventures;
  const links = overrideData?.links ?? state.links;

  const anchorBase = `${anchorMonth}-01`;
  const prevMonth = addMonths(anchorBase, -1, 1).slice(0, 7);
  const trailMonths: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    trailMonths.push(addMonths(anchorBase, -i, 1).slice(0, 7));
  }

  // 为每个事业计算全生命周期各月收支（包含 anchorMonth 及之前所有有记录的月份）
  const perVentureMonthly = new Map<
    string,
    Map<string, { revenue_minor: number; cost_minor: number; output_count: number }>
  >();

  for (const v of ventures) {
    const startMonth = v.started_on.slice(0, 7);
    const vLinks = links.filter((l) => l.venture_id === v.venture_id);
    const mMap = new Map<string, { revenue_minor: number; cost_minor: number; output_count: number }>();
    for (const [m, out] of Object.entries(v.monthly_outputs ?? {})) {
      if (m <= anchorMonth) {
        mMap.set(m, { revenue_minor: 0, cost_minor: 0, output_count: out != null && out > 0 ? out : 0 });
      }
    }
    for (const link of vLinks) {
      if (isEntryMirrorOfSubscription(link, vLinks)) continue;
      const alloc = allocatedMinor(link.amount_minor, link.share_bp);
      const activeMonths =
        link.recurring_months && link.recurring_months.length > 0
          ? link.recurring_months.filter((m) => m >= startMonth && m <= anchorMonth)
          : [link.business_date.slice(0, 7)].filter((m) => m <= anchorMonth);
      const isRev = linkActsAsRevenue(link);
      for (const m of activeMonths) {
        let cell = mMap.get(m);
        if (!cell) {
          const out = v.monthly_outputs?.[m];
          cell = { revenue_minor: 0, cost_minor: 0, output_count: out != null && out > 0 ? out : 0 };
          mMap.set(m, cell);
        }
        if (isRev) cell.revenue_minor += alloc;
        else cell.cost_minor += alloc;
      }
    }
    perVentureMonthly.set(v.venture_id, mMap);
  }

  // 汇总每个事业的全生命周期数据
  let grandRev = 0;
  let grandCost = 0;
  let currentMonthRev = 0;
  let prevMonthRev = 0;
  const allMonthRevTotals = new Map<string, number>();

  const rawTotals = ventures.map((v) => {
    const mMap = perVentureMonthly.get(v.venture_id) ?? new Map();
    let vRev = 0;
    let vCost = 0;
    let vBestMonth = "";
    let vBestRev = 0;
    for (const [m, cell] of mMap.entries()) {
      vRev += cell.revenue_minor;
      vCost += cell.cost_minor;
      allMonthRevTotals.set(m, (allMonthRevTotals.get(m) ?? 0) + cell.revenue_minor);
      if (cell.revenue_minor > vBestRev || (cell.revenue_minor === vBestRev && cell.revenue_minor > 0 && m > vBestMonth)) {
        vBestRev = cell.revenue_minor;
        vBestMonth = m;
      }
    }
    const curRev = mMap.get(anchorMonth)?.revenue_minor ?? 0;
    const prvRev = mMap.get(prevMonth)?.revenue_minor ?? 0;
    grandRev += vRev;
    grandCost += vCost;
    currentMonthRev += curRev;
    prevMonthRev += prvRev;

    // 活跃月数：从 started_on 所在月到 anchorMonth（含），至少 1 个月
    const startY = Number(v.started_on.slice(0, 4)) || 2026;
    const startM = Number(v.started_on.slice(5, 7)) || 1;
    const endY = Number(anchorMonth.slice(0, 4)) || 2026;
    const endM = Number(anchorMonth.slice(5, 7)) || 11;
    const activeMonthSpan = Math.max(1, (endY - startY) * 12 + (endM - startM) + 1);

    return {
      venture: v,
      vRev,
      vCost,
      vNet: vRev - vCost,
      curRev,
      prvRev,
      avgMonthlyRev: Math.round(vRev / activeMonthSpan),
      vBestMonth,
      vBestRev,
    };
  });

  let bestMonth = "";
  let bestMonthRev = 0;
  for (const [m, rev] of allMonthRevTotals.entries()) {
    if (rev > bestMonthRev || (rev === bestMonthRev && rev > 0 && m > bestMonth)) {
      bestMonthRev = rev;
      bestMonth = m;
    }
  }

  const venture_totals: VentureLifetimeSummary[] = rawTotals
    .map((item) => {
      const shareBp = grandRev > 0 ? Math.round((item.vRev * 10000) / grandRev) : 0;
      const marginBp = item.vRev > 0 ? Math.round(((item.vRev - item.vCost) * 10000) / item.vRev) : 0;
      const target = item.venture.revenue_target_minor;
      const targetProgressBp = target != null && target > 0 ? Math.round((item.vRev * 10000) / target) : 0;
      return {
        venture_id: item.venture.venture_id,
        name: item.venture.name,
        kind: item.venture.kind,
        status: item.venture.status,
        started_on: item.venture.started_on,
        total_revenue_minor: item.vRev,
        total_cost_minor: item.vCost,
        total_net_minor: item.vNet,
        current_month_revenue_minor: item.curRev,
        prev_month_revenue_minor: item.prvRev,
        avg_monthly_revenue_minor: item.avgMonthlyRev,
        best_month: item.vBestMonth,
        best_month_revenue_minor: item.vBestRev,
        share_bp: shareBp,
        margin_bp: marginBp,
        revenue_target_minor: target,
        target_progress_bp: targetProgressBp,
        paid_back: item.vCost > 0 && item.vRev >= item.vCost,
      };
    })
    .sort((a, b) => {
      if (b.total_revenue_minor !== a.total_revenue_minor) return b.total_revenue_minor - a.total_revenue_minor;
      if (b.total_net_minor !== a.total_net_minor) return b.total_net_minor - a.total_net_minor;
      return a.name.localeCompare(b.name, "zh-CN");
    });

  // 构建 trailing monthly_series（含窗口内累计收入与累计净收益）
  let cumRev = 0;
  let cumNet = 0;
  const monthly_series: VenturePortfolioMonth[] = trailMonths.map((m) => {
    let mRev = 0;
    let mCost = 0;
    const by_venture: VentureMonthSlice[] = ventures.map((v) => {
      const cell = perVentureMonthly.get(v.venture_id)?.get(m);
      const rev = cell?.revenue_minor ?? 0;
      const cost = cell?.cost_minor ?? 0;
      const out = cell?.output_count ?? 0;
      mRev += rev;
      mCost += cost;
      return {
        venture_id: v.venture_id,
        name: v.name,
        kind: v.kind,
        revenue_minor: rev,
        cost_minor: cost,
        net_minor: rev - cost,
        output_count: out,
        unit_label: v.output_unit ?? "期",
      };
    });
    const mNet = mRev - mCost;
    cumRev += mRev;
    cumNet += mNet;
    return {
      month: m,
      total_revenue_minor: mRev,
      total_cost_minor: mCost,
      total_net_minor: mNet,
      cumulative_revenue_minor: cumRev,
      cumulative_net_minor: cumNet,
      by_venture,
    };
  });

  return {
    anchor_month: anchorMonth,
    months: count,
    grand_total_revenue_minor: grandRev,
    grand_total_cost_minor: grandCost,
    grand_total_net_minor: grandRev - grandCost,
    current_month_revenue_minor: currentMonthRev,
    prev_month_revenue_minor: prevMonthRev,
    best_month: bestMonth,
    best_month_revenue_minor: bestMonthRev,
    estimated_fx_count: 0,
    monthly_series,
    venture_totals,
  };
}

/** 校验 Σ share_bp ≤ 10000（spec/venture-pnl.md §6.5）：不允许同一笔合计超过 100% */
export function allocatedShareBpForSubject(
  links: Array<{ link_id?: string; venture_id?: string; subject_kind: string; subject_id: string; share_bp: number }>,
  subjectKind: VentureSubjectKind,
  subjectId: string,
  excludeLinkId?: string,
  excludeVentureId?: string,
): number {
  const normId = subjectKind === "subscription" ? subscriptionSlug(subjectId) : subjectId.trim();
  return links
    .filter((l) => {
      if (excludeLinkId && l.link_id === excludeLinkId) return false;
      if (excludeVentureId && l.venture_id === excludeVentureId) return false;
      if (l.subject_kind !== subjectKind) return false;
      const otherNorm = l.subject_kind === "subscription" ? subscriptionSlug(l.subject_id) : l.subject_id.trim();
      return otherNorm === normId;
    })
    .reduce((sum, l) => sum + l.share_bp, 0);
}

export interface CrossVentureShareCheck {
  ok: boolean;
  usedElsewhereBp: number;
  remainingBp: number;
  error?: string;
}

/**
 * 跨事业分摊硬校验（spec/venture-pnl.md §6.5）：
 * 同一 (subject_kind, subject_id) 在所有事业上的 share_bp 之和必须 ≤ 10000（100%）。
 * 更新同一事业的同一对象时，按 upsert 语义排除该事业已有旧链接，仅累加其他事业占用。
 */
export function validateCrossVentureShare(
  allLinks: Array<{ link_id?: string; venture_id: string; subject_kind: string; subject_id: string; share_bp: number }>,
  params: {
    venture_id: string;
    subject_kind: VentureSubjectKind;
    subject_id: string;
    share_bp: number;
    exclude_link_id?: string;
    /** true 表示同事业同对象将覆盖更新（与 SQLite upsert 一致）；false 表示按新链接叠加 */
    upsertSameVenture?: boolean;
  },
): CrossVentureShareCheck {
  const bp = Math.round(params.share_bp);
  const usedElsewhereBp = allocatedShareBpForSubject(
    allLinks,
    params.subject_kind,
    params.subject_id,
    params.exclude_link_id,
    params.upsertSameVenture ? params.venture_id : undefined,
  );
  const remainingBp = Math.max(0, 10000 - usedElsewhereBp);
  if (!Number.isFinite(bp) || bp < 0 || bp > 10000) {
    return {
      ok: false,
      usedElsewhereBp,
      remainingBp,
      error: "分摊比例必须在 0% 到 100% 之间",
    };
  }
  if (usedElsewhereBp + bp > 10000) {
    return {
      ok: false,
      usedElsewhereBp,
      remainingBp,
      error: `跨事业分摊超限：该对象在其他事业已占 ${formatShareBp(usedElsewhereBp)}，当前最多还可分配 ${formatShareBp(remainingBp)}（所有事业合计不能超过 100%）`,
    };
  }
  return { ok: true, usedElsewhereBp, remainingBp };
}

export interface VentureMonthlyRevenueItem {
  link_id: string;
  label: string;
  source: string;
  share_bp: number;
  source_amount_minor: number;
  allocated_minor: number;
  note: string | null;
}

export interface VentureMonthlyCostItem {
  link_id: string;
  label: string;
  subject_kind: VentureSubjectKind;
  bucket: VentureCostBucket;
  share_bp: number;
  source_amount_minor: number;
  allocated_minor: number;
  note: string | null;
}

export interface VentureMonthlyCostBucket {
  bucket: VentureCostBucket;
  label: string;
  amount_minor: number;
  items: VentureMonthlyCostItem[];
}

export interface VentureMonthlyReport {
  venture_id: string;
  venture_name: string;
  month: string;
  is_demo: boolean;
  revenue_minor: number;
  revenue_items: VentureMonthlyRevenueItem[];
  cost_minor: number;
  cost_by_bucket: VentureMonthlyCostBucket[];
  net_minor: number;
  payback_ratio: number | null;
  paid_back: boolean;
  cumulative_net_minor: number;
  output_count: number | null;
  output_unit: string | null;
  unit_cost_minor: number | null;
  unit_revenue_minor: number | null;
  is_empty: boolean;
}

function linkCostBucket(subjectKind: VentureSubjectKind, explicit: VentureCostBucket | null): VentureCostBucket {
  if (explicit) return explicit;
  if (subjectKind === "subscription") return "subscription";
  if (subjectKind === "asset") return "amortization";
  return "one_time";
}

/** 从本地 VenturePnl 按指定月份派生事业月报（严格对齐 spec/venture-pnl.md §4.3） */
export function deriveMonthlyReport(
  pnl: VenturePnl,
  month: string,
  opts?: { isDemo?: boolean },
): VentureMonthlyReport {
  const isDemo = opts?.isDemo ?? true;
  const activeLinks = pnl.links.filter((l) => {
    if (isEntryMirrorOfSubscription(l, pnl.links)) return false;
    if (l.recurring_months && l.recurring_months.length > 0) {
      return l.recurring_months.includes(month);
    }
    return l.business_date.startsWith(month);
  });

  const revenue_items: VentureMonthlyRevenueItem[] = [];
  const bucketItems: Record<VentureCostBucket, VentureMonthlyCostItem[]> = {
    subscription: [],
    amortization: [],
    one_time: [],
  };

  for (const link of activeLinks) {
    const alloc = allocatedMinor(link.amount_minor, link.share_bp);
    const asRev = linkActsAsRevenue(link);
    if (asRev) {
      revenue_items.push({
        link_id: link.link_id,
        label: link.subject_label,
        source: link.revenue_source ?? link.subject_label,
        share_bp: link.share_bp,
        source_amount_minor: link.amount_minor,
        allocated_minor: alloc,
        note: link.note,
      });
    } else {
      const bucket = linkCostBucket(link.subject_kind, link.cost_bucket);
      bucketItems[bucket].push({
        link_id: link.link_id,
        label: link.subject_label,
        subject_kind: link.subject_kind,
        bucket,
        share_bp: link.share_bp,
        source_amount_minor: link.amount_minor,
        allocated_minor: alloc,
        note: link.note,
      });
    }
  }

  const revenue_minor = revenue_items.reduce((s, item) => s + item.allocated_minor, 0);
  const cost_by_bucket: VentureMonthlyCostBucket[] = (["subscription", "amortization", "one_time"] as VentureCostBucket[]).map((bucket) => {
    const items = bucketItems[bucket];
    return {
      bucket,
      label: COST_BUCKET_LABEL[bucket],
      amount_minor: items.reduce((s, item) => s + item.allocated_minor, 0),
      items,
    };
  });
  const cost_minor = cost_by_bucket.reduce((s, b) => s + b.amount_minor, 0);
  const net_minor = revenue_minor - cost_minor;

  // 截至目标月的累计净收益与回本进度
  const cumPoints = pnl.monthly.filter((pt) => pt.month <= month);
  const cumRev = cumPoints.length > 0 ? cumPoints.reduce((s, p) => s + p.revenue_minor, 0) : 0;
  const cumCost = cumPoints.length > 0 ? cumPoints.reduce((s, p) => s + p.cost_minor, 0) : 0;
  const useWholeCumulative = month === pnl.as_of_month;
  const cumulative_net_minor = useWholeCumulative ? pnl.total_net_minor : cumRev - cumCost;
  const payback_ratio = useWholeCumulative ? pnl.payback_ratio : cumCost > 0 ? cumRev / cumCost : null;
  const paid_back = payback_ratio != null && payback_ratio >= 1;

  const rawOutput = pnl.venture.monthly_outputs[month] ?? (month === pnl.as_of_month ? pnl.current_output_count : null);
  const output_count = rawOutput != null && rawOutput > 0 ? rawOutput : null;
  const unit_cost_minor = output_count != null ? Math.round(cost_minor / output_count) : null;
  const unit_revenue_minor = output_count != null ? Math.round(revenue_minor / output_count) : null;

  const totalCostItems = cost_by_bucket.reduce((s, b) => s + b.items.length, 0);
  const is_empty = revenue_items.length === 0 && totalCostItems === 0 && revenue_minor === 0 && cost_minor === 0;

  return {
    venture_id: pnl.venture.venture_id,
    venture_name: pnl.venture.name,
    month,
    is_demo: isDemo,
    revenue_minor,
    revenue_items,
    cost_minor,
    cost_by_bucket,
    net_minor,
    payback_ratio,
    paid_back,
    cumulative_net_minor,
    output_count,
    output_unit: pnl.venture.output_unit,
    unit_cost_minor,
    unit_revenue_minor,
    is_empty,
  };
}

/** 从真实 Go 绑定 VenturePnLOf / VenturePnLOfWithOutput 构造月报结构 */
export function deriveMonthlyReportFromGoPnl(
  goMonthPnl: GoVenturePnL,
  cumulativePnl: VenturePnl,
  month: string,
): VentureMonthlyReport {
  const revenue_items: VentureMonthlyRevenueItem[] = [];
  const bucketItems: Record<VentureCostBucket, VentureMonthlyCostItem[]> = {
    subscription: [],
    amortization: [],
    one_time: [],
  };

  for (const item of goMonthPnl.links ?? []) {
    const kind = (["entry", "subscription", "asset"].includes(item.subject_kind) ? item.subject_kind : "entry") as VentureSubjectKind;
    const contrib = item.contribution || item.role;
    if (contrib === "revenue" || contrib === "both" || item.role === "revenue") {
      revenue_items.push({
        link_id: item.link_id,
        label: item.label,
        source: item.label,
        share_bp: item.share_bp,
        source_amount_minor: item.source_amount_minor,
        allocated_minor: item.allocated_minor,
        note: item.note,
      });
    }
    if (contrib !== "revenue" && item.role !== "revenue") {
      const bucket = linkCostBucket(kind, null);
      bucketItems[bucket].push({
        link_id: item.link_id,
        label: item.label,
        subject_kind: kind,
        bucket,
        share_bp: item.share_bp,
        source_amount_minor: item.source_amount_minor,
        allocated_minor: item.allocated_minor,
        note: item.note,
      });
    }
  }

  const bucketAmounts: Record<VentureCostBucket, number> = {
    subscription: goMonthPnl.subscription_cost_minor ?? bucketItems.subscription.reduce((s, i) => s + i.allocated_minor, 0),
    amortization: goMonthPnl.asset_amort_minor ?? bucketItems.amortization.reduce((s, i) => s + i.allocated_minor, 0),
    one_time: goMonthPnl.entry_cost_minor ?? bucketItems.one_time.reduce((s, i) => s + i.allocated_minor, 0),
  };

  const cost_by_bucket: VentureMonthlyCostBucket[] = (["subscription", "amortization", "one_time"] as VentureCostBucket[]).map((bucket) => ({
    bucket,
    label: COST_BUCKET_LABEL[bucket],
    amount_minor: bucketAmounts[bucket],
    items: bucketItems[bucket],
  }));

  const output_count = goMonthPnl.output_count > 0 ? goMonthPnl.output_count : null;
  const totalCostItems = cost_by_bucket.reduce((s, b) => s + b.items.length, 0);
  const is_empty =
    goMonthPnl.revenue_minor === 0 &&
    goMonthPnl.cost_minor === 0 &&
    revenue_items.length === 0 &&
    totalCostItems === 0;

  return {
    venture_id: cumulativePnl.venture.venture_id,
    venture_name: cumulativePnl.venture.name,
    month,
    is_demo: false,
    revenue_minor: goMonthPnl.revenue_minor,
    revenue_items,
    cost_minor: goMonthPnl.cost_minor,
    cost_by_bucket,
    net_minor: goMonthPnl.net_minor,
    payback_ratio: cumulativePnl.payback_ratio,
    paid_back: cumulativePnl.paid_back,
    cumulative_net_minor: cumulativePnl.total_net_minor,
    output_count,
    output_unit: cumulativePnl.venture.output_unit,
    unit_cost_minor: output_count != null ? (goMonthPnl.unit_cost_minor ?? Math.round(goMonthPnl.cost_minor / output_count)) : null,
    unit_revenue_minor: output_count != null ? (goMonthPnl.unit_revenue_minor ?? Math.round(goMonthPnl.revenue_minor / output_count)) : null,
    is_empty,
  };
}

/** 生成 spec/venture-pnl.md §4.3 规范纯文本事业月报 */
export function formatMonthlyReportText(report: VentureMonthlyReport): string {
  const title = `${report.venture_name} · ${report.month} 月报${report.is_demo ? "（演示数据）" : ""}`;
  if (report.is_empty) {
    const paybackPct = report.payback_ratio == null ? "—" : `${Math.round(report.payback_ratio * 100)}%`;
    return [
      title,
      "本月未记录任何归属该事业的收入或成本",
      `回本进度 ${paybackPct} ｜ 累计净 ${money(report.cumulative_net_minor, "CNY", { sign: true, whole: true })}`,
      report.output_count != null
        ? `${report.output_count} ${report.output_unit ?? "期"} · 单期成本 ¥0 / 单期收入 ¥0`
        : "未记录产出数，无法计算单期成本",
    ].join("\n");
  }

  const revParts = report.revenue_items.map(
    (item) => `${item.source} ${money(item.allocated_minor, "CNY", { whole: true })} · 按 ${formatShareBp(item.share_bp)} 计入`,
  );
  const costParts = report.cost_by_bucket.flatMap((bucket) =>
    bucket.items.map(
      (item) => `${item.label} ${formatShareBp(item.share_bp)} ${money(item.allocated_minor, "CNY", { whole: true })}`,
    ),
  );
  const paybackPct = report.payback_ratio == null ? "—" : `${Math.round(report.payback_ratio * 100)}%`;
  const unitLine =
    report.output_count != null && report.unit_cost_minor != null && report.unit_revenue_minor != null
      ? `${report.output_count} ${report.output_unit ?? "期"} · 单期成本 ${money(report.unit_cost_minor, "CNY", { whole: true })} / 单期收入 ${money(report.unit_revenue_minor, "CNY", { whole: true })}`
      : "未记录产出数，无法计算单期成本";

  return [
    title,
    `收入 ${money(report.revenue_minor, "CNY", { whole: true })}${revParts.length ? `（${revParts.join(" + ")}）` : ""}`,
    `成本 ${money(report.cost_minor, "CNY", { whole: true })}${costParts.length ? `（${costParts.join(" + ")}）` : ""}`,
    `净收益 ${money(report.net_minor, "CNY", { sign: true, whole: true })} ｜ 回本进度 ${paybackPct} ｜ 累计净 ${money(report.cumulative_net_minor, "CNY", { sign: true, whole: true })}`,
    unitLine,
  ].join("\n");
}

/** 生成 spec/venture-pnl.md §4.3 口径的事业月报文本（默认当月） */
export function formatMonthlyReport(pnl: VenturePnl, month = pnl.as_of_month, isDemo = true): string {
  return formatMonthlyReportText(deriveMonthlyReport(pnl, month, { isDemo }));
}

function mdCell(text: string | null | undefined): string {
  if (!text) return "—";
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

/** 生成可归档的事业月报 Markdown 文档（含月份标题、收支明细、净收益、回本进度与单位经济） */
export function formatMonthlyReportMarkdown(
  report: VentureMonthlyReport,
  pnl?: Pick<
    VenturePnl,
    | "as_of_month"
    | "total_revenue_minor"
    | "total_cost_minor"
    | "total_net_minor"
    | "payback_ratio"
    | "paid_back"
    | "projected_payback_month"
    | "projected_payback_reason"
    | "monthly"
    | "venture"
  >,
): string {
  const isCurrentAsOf = pnl != null && report.month === pnl.as_of_month;
  const cumPoints = pnl ? pnl.monthly.filter((pt) => pt.month <= report.month) : [];
  const cumRev = isCurrentAsOf ? pnl.total_revenue_minor : cumPoints.reduce((s, p) => s + p.revenue_minor, 0);
  const cumCost = isCurrentAsOf ? pnl.total_cost_minor : cumPoints.reduce((s, p) => s + p.cost_minor, 0);
  const paybackInfo = derivePaybackBarLayout({
    payback_ratio: report.payback_ratio,
    paid_back: report.paid_back,
    total_cost_minor: pnl ? cumCost : report.cost_minor,
    total_revenue_minor: pnl ? cumRev : report.revenue_minor,
  });
  const paybackPct = report.payback_ratio == null ? "—" : `${Math.round(report.payback_ratio * 100)}%`;

  const lines: string[] = [
    `# ${report.venture_name} · ${report.month} 事业月报${report.is_demo ? "（演示数据）" : ""}`,
    "",
  ];

  if (pnl) {
    lines.push(
      `- **事业类型**：${VENTURE_KIND_LABEL[pnl.venture.kind]} ｜ **状态**：${VENTURE_STATUS_META[pnl.venture.status].label} ｜ **开始日期**：${pnl.venture.started_on} ｜ **口径**：${report.is_demo ? "演示会话数据" : "本地 SQLite 账本"}`,
    );
  } else {
    lines.push(`- **统计月份**：${report.month} ｜ **口径**：${report.is_demo ? "演示会话数据" : "本地 SQLite 账本"}`);
  }

  lines.push(
    "",
    "## 一、核心损益与回本进度",
    "",
    "| 指标 | 数值 | 说明 |",
    "| --- | ---: | --- |",
    `| 本月收入（${report.month}） | +${money(report.revenue_minor)} | 共 ${report.revenue_items.length} 笔按 share_bp 折算 |`,
    `| 本月成本（${report.month}） | −${money(report.cost_minor)} | 含订阅 / 设备摊销 / 一次性 |`,
    `| 本月净收益 | ${money(report.net_minor, "CNY", { sign: true })} | 本月收入 − 本月成本 |`,
    `| 累计净收益（截至 ${report.month}） | ${money(report.cumulative_net_minor, "CNY", { sign: true })} | 累计收入 ${money(cumRev)} − 累计成本 ${money(cumCost)} |`,
    `| 回本进度 | ${paybackPct} | ${paybackInfo.gapLabel}${pnl?.projected_payback_month ? `（预计 ${pnl.projected_payback_month}）` : ""} |`,
    `| 产出与单位经济 | ${report.output_count != null ? `${report.output_count} ${report.output_unit ?? "期"}` : "未记录"} | ${
      report.output_count != null && report.unit_cost_minor != null && report.unit_revenue_minor != null
        ? `单期成本 ${money(report.unit_cost_minor)} / 单期收入 ${money(report.unit_revenue_minor)}`
        : "未记录产出数，无法计算单期成本"
    } |`,
    "",
    "## 二、收入明细",
    "",
  );

  if (report.revenue_items.length === 0) {
    lines.push("> 本月未记录归属该事业的收入。", "");
  } else {
    lines.push(
      "| 项目 | 来源 | 原始金额 | 分摊比例 | 计入金额 | 备注 |",
      "| --- | --- | ---: | ---: | ---: | --- |",
    );
    for (const item of report.revenue_items) {
      lines.push(
        `| ${mdCell(item.label)} | ${mdCell(item.source)} | ${money(item.source_amount_minor)} | ${formatShareBp(item.share_bp)} | +${money(item.allocated_minor)} | ${mdCell(item.note)} |`,
      );
    }
    lines.push("");
  }

  lines.push("## 三、成本明细", "");
  const allCostItems = report.cost_by_bucket.flatMap((b) => b.items.map((it) => ({ bucketLabel: b.label, item: it })));
  if (allCostItems.length === 0 && report.cost_minor === 0) {
    lines.push("> 本月未记录归属该事业的成本。", "");
  } else {
    lines.push(
      "| 成本分类 | 项目 | 原始金额 | 分摊比例 | 计入金额 | 备注 |",
      "| --- | --- | ---: | ---: | ---: | --- |",
    );
    for (const { bucketLabel, item } of allCostItems) {
      lines.push(
        `| ${mdCell(bucketLabel)} | ${mdCell(item.label)} | ${money(item.source_amount_minor)} | ${formatShareBp(item.share_bp)} | −${money(item.allocated_minor)} | ${mdCell(item.note)} |`,
      );
    }
    lines.push("");
  }

  lines.push(
    "## 四、口径与审计说明",
    "",
    `- 所有收支均按关联项显式 \`share_bp\` 比例折算计入，不静默按 100% 计入；同一对象跨事业分摊总和 ≤ 100%。`,
    `- 单位经济仅在手工记录当月产出数后计算，缺省时不估算。`,
    "",
  );

  return lines.join("\n");
}

export interface UnattributedCandidate {
  candidate_id: string;
  kind: "zero_share" | "unlinked";
  subject_kind: VentureSubjectKind;
  subject_id: string;
  label: string;
  category_id: string | null;
  suggested_role: VentureLinkRole;
  suggested_share_bp: number;
  remaining_bp: number;
  amount_minor: number;
  amount_label?: string;
  business_date: string;
  reason: string;
  existing_link?: VentureLink;
}

const PERSONAL_EXCLUDE_MERCHANTS = new Set([
  "netflix",
  "spotify",
  "爱奇艺",
  "网易云音乐",
  "keep会员",
  "keep",
  "自如",
  "物业费",
  "国家电网",
  "水费",
  "燃气费",
  "工资入账",
  "季度奖金",
]);

function extractKeywords(text: string): string[] {
  const lower = text.toLowerCase();
  const dict = [
    "b站",
    "bilibili",
    "大会员",
    "视频",
    "剪辑",
    "创作",
    "播客",
    "数码",
    "摄影",
    "开发",
    "代码",
    "工具",
    "插件",
    "cli",
    "云",
    "域名",
    "博客",
    "专栏",
    "写作",
    "连载",
    "小说",
    "网盘",
    "adobe",
    "jetbrains",
    "mac",
  ];
  return dict.filter((kw) => lower.includes(kw));
}

function matchSubscriptionToVenture(sub: Subscription, venture: Venture): { match: boolean; reason: string; suggestedBp: number } {
  const nameLower = sub.merchant_name.toLowerCase();
  const context = `${venture.name} ${venture.notes ?? ""}`;
  const contextLower = context.toLowerCase();
  const subText = `${sub.merchant_name} ${sub.plan_name ?? ""} ${sub.note ?? ""}`.toLowerCase();

  // 1. 显式关键词命中（例如：事业备注或名称提到「B站」「网盘」「博客」「域名」「开发」）
  if (contextLower.includes(nameLower)) {
    return { match: true, reason: `事业名称/备注提及「${sub.merchant_name}」，尚未挂载`, suggestedBp: 6000 };
  }
  const ventureKws = extractKeywords(context);
  for (const kw of ventureKws) {
    if (subText.includes(kw)) {
      return { match: true, reason: `订阅内容匹配「${kw}」，尚未归属「${venture.name}」`, suggestedBp: 5000 };
    }
  }

  if (PERSONAL_EXCLUDE_MERCHANTS.has(nameLower)) {
    return { match: false, reason: "", suggestedBp: 0 };
  }

  // 2. 按事业类型与分类高置信匹配
  const subCostHint =
    sub.monthly_minor != null
      ? `${money(sub.monthly_minor)}/月`
      : sub.price_minor != null
        ? money(sub.price_minor)
        : sub.variable
          ? "变额订阅"
          : "周期费用";

  if (venture.kind === "product") {
    if (sub.category_id === "cat_cloud" || sub.category_id === "cat_software") {
      const catText = sub.category_id === "cat_cloud" ? "云服务" : "开发/效率软件";
      return {
        match: true,
        reason: `${catText}订阅（${subCostHint}），尚未归属「${venture.name}」`,
        suggestedBp: 8000,
      };
    }
  } else if (venture.kind === "content") {
    const isVideoLike = /视频|播客|剪辑|b站|测评/.test(contextLower);
    const isWritingLike = /专栏|写作|小说|博客|文字|连载/.test(contextLower);
    if (
      isVideoLike &&
      (nameLower === "setapp" ||
        nameLower === "dropbox" ||
        nameLower === "adobe" ||
        nameLower === "b站大会员" ||
        nameLower === "百度网盘")
    ) {
      return {
        match: true,
        reason: `创作工具/素材云盘订阅（${subCostHint}），尚未归属「${venture.name}」`,
        suggestedBp: 5000,
      };
    }
    if (isWritingLike && (nameLower === "wps" || nameLower === "个人域名" || nameLower === "notion")) {
      return {
        match: true,
        reason: sub.note?.includes("博客") ? `个人域名（${sub.note}），尚未归属「${venture.name}」` : `写作/排版订阅（${subCostHint}），尚未归属「${venture.name}」`,
        suggestedBp: 6000,
      };
    }
  } else if (venture.kind === "service") {
    if (sub.category_id === "cat_cloud" || sub.category_id === "cat_software") {
      return {
        match: true,
        reason: `软件/云服务订阅（${subCostHint}），尚未归属「${venture.name}」`,
        suggestedBp: 5000,
      };
    }
  }

  return { match: false, reason: "", suggestedBp: 0 };
}

/**
 * 识别当前事业的「待归因项」：
 * 1) 已挂入该事业且有 role、但 share_bp === 0（未计入损益）
 * 2) 工作区中尚未挂入该事业、剩余可分配比例 > 0、且明显相关的订阅 / 设备资产 / 非工资账目
 * 注意：仅做候选提示，绝不自动写入 P&L。
 */
export function detectUnattributedCandidates(params: {
  pnl: VenturePnl;
  allVentureLinks: Array<{ link_id?: string; venture_id: string; subject_kind: string; subject_id: string; share_bp: number }>;
  subscriptions: Subscription[];
  entries: EntryRow[];
  assets: AssetValuation[];
  isRealMode: boolean;
  asOfYmd: string;
}): UnattributedCandidate[] {
  const { pnl, allVentureLinks, subscriptions, entries, assets, isRealMode, asOfYmd } = params;
  const ventureId = pnl.venture.venture_id;
  const out: UnattributedCandidate[] = [];

  // 1. 已有 role 但 share_bp === 0 的关联项
  for (const link of pnl.links) {
    if (link.share_bp > 0) continue;
    const check = validateCrossVentureShare(allVentureLinks, {
      venture_id: ventureId,
      subject_kind: link.subject_kind,
      subject_id: link.subject_id,
      share_bp: 0,
      exclude_link_id: link.link_id,
      upsertSameVenture: isRealMode,
    });
    if (check.remainingBp <= 0) continue;
    out.push({
      candidate_id: `zero_${link.link_id}`,
      kind: "zero_share",
      subject_kind: link.subject_kind,
      subject_id: link.subject_id,
      label: link.subject_label,
      category_id: link.category_id,
      suggested_role: link.role,
      suggested_share_bp: Math.min(6000, check.remainingBp),
      remaining_bp: check.remainingBp,
      amount_minor: link.amount_minor,
      business_date: link.business_date,
      reason: `已设角色「${LINK_ROLE_LABEL[link.role]}」，但分摊比例为 0%（未计入损益）`,
      existing_link: link,
    });
  }

  const linkedSubSlugs = new Set(
    pnl.links
      .filter((l) => l.subject_kind === "subscription")
      .flatMap((l) => [subscriptionSlug(l.subject_id), subscriptionSlug(l.subject_label)]),
  );
  const linkedAssetIds = new Set(pnl.links.filter((l) => l.subject_kind === "asset").map((l) => l.subject_id));
  const linkedEntryIds = new Set(pnl.links.filter((l) => l.subject_kind === "entry").map((l) => l.subject_id));

  // 2. 明显属于该事业但尚未挂载的订阅
  const candidateSubMerchants = new Set<string>();
  for (const sub of subscriptions) {
    if (sub.lifecycle_status === "ended" || sub.lifecycle_status === "suspected_stopped") continue;
    const nameSlug = subscriptionSlug(sub.merchant_name);
    const idSlug = subscriptionSlug(sub.subscription_id);
    if (linkedSubSlugs.has(nameSlug) || linkedSubSlugs.has(idSlug)) continue;

    const subjectId = isRealMode ? sub.subscription_id : nameSlug;
    const check = validateCrossVentureShare(allVentureLinks, {
      venture_id: ventureId,
      subject_kind: "subscription",
      subject_id: subjectId,
      share_bp: 0,
      upsertSameVenture: isRealMode,
    });
    if (check.remainingBp <= 0) continue;

    const m = matchSubscriptionToVenture(sub, pnl.venture);
    if (!m.match) continue;
    candidateSubMerchants.add(sub.merchant_name.trim().toLowerCase());
    const lastChargeMinor = sub.charges.length > 0 ? sub.charges[sub.charges.length - 1]!.amount_minor : null;
    const resolvedMinor = sub.monthly_minor ?? sub.price_minor ?? lastChargeMinor ?? 0;
    const amountLabel =
      sub.monthly_minor != null
        ? `${money(sub.monthly_minor)}/月`
        : sub.price_minor != null
          ? money(sub.price_minor)
          : sub.variable && lastChargeMinor != null
            ? `变额 · 最近 ${money(lastChargeMinor)}`
            : lastChargeMinor != null
              ? money(lastChargeMinor)
              : "—";
    out.push({
      candidate_id: `sub_${subjectId}`,
      kind: "unlinked",
      subject_kind: "subscription",
      subject_id: subjectId,
      label: sub.merchant_name,
      category_id: sub.category_id,
      suggested_role: "cost",
      suggested_share_bp: Math.min(m.suggestedBp, check.remainingBp),
      remaining_bp: check.remainingBp,
      amount_minor: resolvedMinor,
      amount_label: amountLabel,
      business_date: sub.started_on ?? asOfYmd,
      reason: m.reason,
    });
  }

  // 3. 可按设备摊销的自用生产力资产（仅 self_use，排除理财/现金/公积金）
  if (pnl.venture.kind !== "other") {
    for (const asset of assets) {
      if (asset.asset_class !== "self_use") continue;
      if (linkedAssetIds.has(asset.asset_id)) continue;
      if (!/mac|电脑|相机|镜头|麦克风|显示器|ipad|工作站/i.test(asset.name)) continue;
      const check = validateCrossVentureShare(allVentureLinks, {
        venture_id: ventureId,
        subject_kind: "asset",
        subject_id: asset.asset_id,
        share_bp: 0,
        upsertSameVenture: isRealMode,
      });
      if (check.remainingBp <= 0) continue;
      out.push({
        candidate_id: `ast_${asset.asset_id}`,
        kind: "unlinked",
        subject_kind: "asset",
        subject_id: asset.asset_id,
        label: asset.name,
        category_id: "cat_shopping",
        suggested_role: "cost",
        suggested_share_bp: Math.min(5000, check.remainingBp),
        remaining_bp: check.remainingBp,
        amount_minor: asset.market_value_minor,
        business_date: (asset.valuation_at ?? asOfYmd).slice(0, 10),
        reason: "自用主力设备，可按使用比例折算月度摊销成本",
      });
    }
  }

  // 4. 明显相关但尚未挂载的单笔账目（关键词命中或非工资副业收入，避免与订阅重复提示）
  const ventureTokens = extractKeywords(`${pnl.venture.name} ${pnl.venture.notes ?? ""}`);
  const seenMerchantEntry = new Set<string>();
  for (const row of entries) {
    if (row.status !== "confirmed" || row.direction === "transfer") continue;
    if (row.business_date < pnl.venture.started_on) continue;
    if (linkedEntryIds.has(row.entry_id)) continue;
    const merchant = (row.merchant_name ?? "").trim();
    if (!merchant) continue;
    const merchantLower = merchant.toLowerCase();
    if (PERSONAL_EXCLUDE_MERCHANTS.has(merchantLower)) continue;
    if (linkedSubSlugs.has(subscriptionSlug(merchant)) || candidateSubMerchants.has(merchantLower)) continue;

    const check = validateCrossVentureShare(allVentureLinks, {
      venture_id: ventureId,
      subject_kind: "entry",
      subject_id: row.entry_id,
      share_bp: 0,
      upsertSameVenture: isRealMode,
    });
    if (check.remainingBp <= 0) continue;

    const isNonSalaryIncome = row.direction === "income";
    const matchesKeyword = ventureTokens.some((kw) => merchantLower.includes(kw));
    if (!isNonSalaryIncome && !matchesKeyword) continue;

    const dedupeKey = `${row.direction}:${merchantLower}`;
    if (seenMerchantEntry.has(dedupeKey)) continue;
    seenMerchantEntry.add(dedupeKey);

    out.push({
      candidate_id: `ent_${row.entry_id}`,
      kind: "unlinked",
      subject_kind: "entry",
      subject_id: row.entry_id,
      label: merchant,
      category_id: row.category_id,
      suggested_role: isNonSalaryIncome ? "revenue" : "cost",
      suggested_share_bp: Math.min(10000, check.remainingBp),
      remaining_bp: check.remainingBp,
      amount_minor: row.amount_minor,
      business_date: row.business_date,
      reason: isNonSalaryIncome
        ? `非工资收入（${row.business_date}），尚未归属任何事业`
        : `账目商户匹配当前事业关键词，尚未挂载`,
    });
  }

  return out;
}

// —— 真实模式共享缓存（供账本 / 订阅页轻量读取与同步刷新） ——

export interface RealVenturesSnapshot {
  ventures: VentureRecord[];
  links: VentureLinkRecord[];
  loaded: boolean;
}

let realCache: RealVenturesSnapshot = { ventures: [], links: [], loaded: false };
let realCacheSeq = 0;
let realInflightKey = "";
const realListeners = new Set<() => void>();

function emitRealCache() {
  for (const fn of realListeners) fn();
}

function subscribeRealCache(listener: () => void) {
  realListeners.add(listener);
  return () => realListeners.delete(listener);
}

function getRealCacheSnapshot(): RealVenturesSnapshot {
  return realCache;
}

export function invalidateRealVenturesCache() {
  realCacheSeq++;
  realInflightKey = "";
  realCache = { ...realCache, loaded: false };
  emitRealCache();
}

export function useRealVentures(enabled: boolean, workspaceVersion: number): RealVenturesSnapshot {
  const snap = useSyncExternalStore(subscribeRealCache, getRealCacheSnapshot, getRealCacheSnapshot);
  useEffect(() => {
    if (!enabled) return;
    const key = `${workspaceVersion}:${realCacheSeq}`;
    if (realInflightKey === key) return;
    realInflightKey = key;
    let cancelled = false;
    VenturesApi.listVentures()
      .then(async (list) => {
        const ventures = list ?? [];
        const linkLists = await Promise.all(
          ventures.map((v) => VenturesApi.listVentureLinks(v.venture_id).catch(() => [] as VentureLinkRecord[])),
        );
        if (cancelled) return;
        realCache = {
          ventures,
          links: linkLists.flat(),
          loaded: true,
        };
        emitRealCache();
      })
      .catch(() => {
        if (cancelled) return;
        realCache = { ventures: [], links: [], loaded: true };
        emitRealCache();
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, workspaceVersion, snap.loaded]);
  return snap;
}

// —— 轻量级响应式 Store（跨 事业 / 账本 / 订阅 三页实时联动） ——

export interface VentureStoreState {
  ventures: Venture[];
  links: VentureLink[];
  /** 是否为演示数据模式（后端绑定落地前恒为 true） */
  isMock: true;
}

let state: VentureStoreState = {
  ventures: INITIAL_VENTURES,
  links: INITIAL_LINKS,
  isMock: true,
};

let seq = 100;
const listeners = new Set<() => void>();

function emit() {
  for (const fn of listeners) fn();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): VentureStoreState {
  return state;
}

export function useVentures(): VentureStoreState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export interface CreateVentureInput {
  name: string;
  kind: VentureKind;
  started_on: string;
  status?: VentureStatus;
  revenue_target_minor: number | null;
  output_unit: string | null;
  notes: string | null;
}

export interface UpdateDemoVentureInput {
  name?: string;
  kind?: VentureKind;
  started_on?: string;
  ended_on?: string | null;
  status?: VentureStatus;
  revenue_target_minor?: number | null;
  output_unit?: string | null;
  notes?: string | null;
}

export interface UpsertLinkInput {
  venture_id: string;
  subject_kind: VentureSubjectKind;
  subject_id: string;
  subject_label: string;
  category_id: string | null;
  role: VentureLinkRole;
  share_bp: number;
  cost_bucket: VentureCostBucket | null;
  revenue_source?: string | null;
  amount_minor: number;
  business_date: string;
  recurring_months?: string[];
  note: string | null;
}

export const ventureActions = {
  createVenture(input: CreateVentureInput): Venture {
    const id = `vn_custom_${++seq}`;
    const next: Venture = {
      venture_id: id,
      name: input.name.trim(),
      kind: input.kind,
      started_on: input.started_on,
      ended_on: null,
      status: input.status === "paused" ? "paused" : "active",
      revenue_target_minor: input.revenue_target_minor,
      notes: input.notes?.trim() || null,
      created_at: new Date().toISOString(),
      revision: 1,
      output_unit: input.output_unit?.trim() || null,
      monthly_outputs: {},
    };
    state = { ...state, ventures: [next, ...state.ventures] };
    emit();
    return next;
  },

  updateVenture(ventureId: string, patch: UpdateDemoVentureInput): Venture | null {
    let updated: Venture | null = null;
    state = {
      ...state,
      ventures: state.ventures.map((v) => {
        if (v.venture_id !== ventureId) return v;
        updated = {
          ...v,
          ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
          ...(patch.kind !== undefined ? { kind: patch.kind } : {}),
          ...(patch.started_on !== undefined ? { started_on: patch.started_on } : {}),
          ...(patch.ended_on !== undefined ? { ended_on: patch.ended_on } : {}),
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.revenue_target_minor !== undefined ? { revenue_target_minor: patch.revenue_target_minor } : {}),
          ...(patch.output_unit !== undefined ? { output_unit: patch.output_unit } : {}),
          ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
          revision: (v.revision ?? 1) + 1,
        };
        return updated;
      }),
    };
    if (updated) emit();
    return updated;
  },

  archiveVenture(ventureId: string, endedOn?: string): Venture | null {
    let archived: Venture | null = null;
    state = {
      ...state,
      ventures: state.ventures.map((v) => {
        if (v.venture_id !== ventureId) return v;
        const resolvedEnd = endedOn?.trim() || v.ended_on || "2026-11-25";
        archived = {
          ...v,
          status: "ended",
          ended_on: resolvedEnd < v.started_on ? v.started_on : resolvedEnd,
          revision: (v.revision ?? 1) + 1,
        };
        return archived;
      }),
    };
    if (archived) emit();
    return archived;
  },

  bumpVentureRevision(ventureId: string): number {
    let nextRev = 1;
    state = {
      ...state,
      ventures: state.ventures.map((v) => {
        if (v.venture_id !== ventureId) return v;
        nextRev = (v.revision ?? 1) + 1;
        return { ...v, revision: nextRev };
      }),
    };
    emit();
    return nextRev;
  },

  getVentureById(ventureId: string): Venture | undefined {
    return state.ventures.find((v) => v.venture_id === ventureId);
  },

  updateVentureStatus(ventureId: string, status: VentureStatus) {
    state = {
      ...state,
      ventures: state.ventures.map((v) =>
        v.venture_id === ventureId
          ? { ...v, status, ended_on: status === "ended" ? "2026-11-25" : null, revision: (v.revision ?? 1) + 1 }
          : v,
      ),
    };
    emit();
  },

  setMonthlyOutput(ventureId: string, month: string, count: number | null) {
    state = {
      ...state,
      ventures: state.ventures.map((v) =>
        v.venture_id === ventureId
          ? { ...v, monthly_outputs: { ...v.monthly_outputs, [month]: count != null && count > 0 ? count : null } }
          : v,
      ),
    };
    emit();
  },

  addLink(input: UpsertLinkInput): { ok: true; link: VentureLink } | { ok: false; error: string } {
    const bp = Math.round(input.share_bp);
    const check = validateCrossVentureShare(state.links, {
      venture_id: input.venture_id,
      subject_kind: input.subject_kind,
      subject_id: input.subject_id,
      share_bp: bp,
      upsertSameVenture: false,
    });
    if (!check.ok) {
      return { ok: false, error: check.error ?? "跨事业分摊超过 100%" };
    }
    const link: VentureLink = {
      link_id: `vln_${++seq}`,
      venture_id: input.venture_id,
      subject_kind: input.subject_kind,
      subject_id: input.subject_kind === "subscription" ? subscriptionSlug(input.subject_id) : input.subject_id,
      subject_label: input.subject_label,
      category_id: input.category_id,
      role: input.role,
      share_bp: bp,
      attribution: bp === 10000 ? "direct" : "allocated",
      cost_bucket: input.role === "revenue" ? null : input.cost_bucket,
      revenue_source: input.role === "revenue" ? (input.revenue_source ?? "手动挂入") : null,
      amount_minor: input.amount_minor,
      business_date: input.business_date,
      recurring_months: input.recurring_months,
      note: input.note?.trim() || null,
    };
    state = { ...state, links: [link, ...state.links] };
    emit();
    return { ok: true, link };
  },

  updateLink(
    linkId: string,
    patch: { role?: VentureLinkRole; share_bp: number; note?: string | null },
  ): { ok: true } | { ok: false; error: string } {
    const target = state.links.find((l) => l.link_id === linkId);
    if (!target) return { ok: false, error: "未找到该关联记录" };
    const bp = Math.round(patch.share_bp);
    const check = validateCrossVentureShare(state.links, {
      venture_id: target.venture_id,
      subject_kind: target.subject_kind,
      subject_id: target.subject_id,
      share_bp: bp,
      exclude_link_id: linkId,
      upsertSameVenture: false,
    });
    if (!check.ok) {
      return { ok: false, error: check.error ?? "跨事业分摊超过 100%" };
    }
    const nextRole = patch.role ?? target.role;
    state = {
      ...state,
      links: state.links.map((l) => {
        if (l.link_id !== linkId) return l;
        const nextCostBucket =
          nextRole === "revenue" ? null : l.cost_bucket ?? linkCostBucket(l.subject_kind, null);
        const nextRevSource =
          nextRole === "revenue" || nextRole === "both" ? (l.revenue_source ?? l.subject_label) : null;
        return {
          ...l,
          role: nextRole,
          share_bp: bp,
          attribution: bp === 10000 ? "direct" : "allocated",
          cost_bucket: nextCostBucket,
          revenue_source: nextRevSource,
          note: patch.note !== undefined ? patch.note : l.note,
        };
      }),
    };
    emit();
    return { ok: true };
  },

  updateLinkShare(linkId: string, shareBp: number): { ok: true } | { ok: false; error: string } {
    return this.updateLink(linkId, { share_bp: shareBp });
  },

  removeLink(linkId: string) {
    state = { ...state, links: state.links.filter((l) => l.link_id !== linkId) };
    emit();
  },

  /** 用于空态体验或一键恢复演示数据 */
  clearAllForEmptyPreview() {
    state = { ...state, ventures: [], links: [] };
    emit();
  },

  resetDemoData() {
    state = { ventures: INITIAL_VENTURES, links: INITIAL_LINKS, isMock: true };
    emit();
  },
};

/** 查某条账目当前挂在哪些事业上 */
export function linksForEntry(links: VentureLink[], entryId: string): VentureLink[] {
  return links.filter((l) => l.subject_kind === "entry" && l.subject_id === entryId);
}

/** 查某个订阅当前挂在哪些事业上（同时兼容 subscription_id 与 merchant_name） */
export function linksForSubscription(links: VentureLink[], subscriptionIdOrMerchant: string): VentureLink[] {
  const norm = subscriptionSlug(subscriptionIdOrMerchant);
  return links.filter((l) => l.subject_kind === "subscription" && subscriptionSlug(l.subject_id) === norm);
}
