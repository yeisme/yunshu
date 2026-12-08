import type {
  AccountSnapshot,
  AssetValuation,
  EntityAttachmentSummary,
  EntryRow,
  FastSearchRequest,
  LedgerPageQuery,
  SubscriptionSnapshot,
  Goal,
  Liability,
} from "@/mygo";
import { accountTypeLabel } from "@/components/yunshu/account/account-service";
import {
  ASSET_CLASS_LABEL,
  LIABILITY_TYPE_LABEL,
  VALUATION_SOURCE_LABEL,
} from "@/components/yunshu/balance/balance-service";
import { recognizeBrand } from "@/lib/brands";
import type { ManagedCategory } from "@/lib/categories";
import { cadenceText, PERIOD_TEXT, type BillingPeriod, type Subscription } from "@/lib/derive/subscriptions";
import { addDays, addMonths, money, PENDING_REASON, timeHM } from "@/lib/format";
import { normalizeSearchInput } from "@/lib/ime";

export type SearchViewStyle = "list" | "cards";

export type SearchCategory =
  | "command"
  | "account"
  | "category"
  | "asset"
  | "liability"
  | "entry"
  | "subscription"
  | "goal"
  | "page";

export type SearchScope = "all" | "account" | "category" | "fx_amount" | "flag" | "command" | "entry";

export const SEARCH_SCOPES: readonly { id: SearchScope; label: string; prefix?: string }[] = [
  { id: "all", label: "全部" },
  { id: "account", label: "@ 账户", prefix: "@" },
  { id: "category", label: "# 分类", prefix: "#" },
  { id: "fx_amount", label: "$ 外币/金额", prefix: "$" },
  { id: "flag", label: "! 状态/凭证", prefix: "!" },
  { id: "command", label: "> 命令", prefix: ">" },
  { id: "entry", label: "账目" },
] as const;

export const SEARCH_CATEGORY_LABEL: Record<SearchCategory, string> = {
  command: "命令",
  account: "账户",
  category: "分类",
  asset: "资产",
  liability: "负债",
  entry: "账目",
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
  currency?: string;
  statusLabel?: string;
  statusTone?: "positive" | "negative" | "warning" | "neutral" | "info";
  route: string;
  pageIcon?: PageNavIcon;
  merchantName?: string | null;
  categoryId?: string | null;
  attachmentCount?: number;
  firstThumbLinkId?: string | null;
  entry?: EntryRow;
  account?: AccountSnapshot;
  managedCategory?: ManagedCategory;
  asset?: AssetValuation;
  liability?: Liability;
  goal?: Goal;
  commandId?: string;
  shortcut?: string;
  settingsAnchor?: string;
  sortTimeMs?: number;
  sortSubMs?: number;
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

export type PageNavIcon =
  | "LayoutGrid"
  | "ReceiptText"
  | "Wallet"
  | "TrendingUp"
  | "CalendarSync"
  | "Compass"
  | "Bot"
  | "Settings";

export interface PageNavSpec {
  route: string;
  label: string;
  subtitle: string;
  keywords: string;
  icon: PageNavIcon;
}

export interface CommandSearchSpec {
  id: string;
  title: string;
  subtitle: string;
  shortcut?: string;
  keywords: string;
  route?: string;
  settingsAnchor?: string;
}

export const SEARCH_PAGES: PageNavSpec[] = [
  { route: "/overview", label: "总览", icon: "LayoutGrid", subtitle: "本月已确认支出、预算进度、日趋势与待处理队列", keywords: "overview today 总览 今日 本月支出 覆盖率 待处理 最近账目" },
  { route: "/ledger", label: "流水", icon: "ReceiptText", subtitle: "全部流水、待确认队列、拆分标签、远程凭证与导入 CSV", keywords: "ledger 账本 流水 明细 导出 导入 csv 待确认 不计入 拆分 标签 凭证" },
  { route: "/accounts", label: "账户与净值", icon: "Wallet", subtitle: "实时余额、成对转账、信用卡一键还款、净值曲线与健康指标", keywords: "accounts balance 账户 资产 负债 净值 转账 还款 校准 健康指标 流动性 公积金 房贷" },
  { route: "/investments", label: "投资", icon: "TrendingUp", subtitle: "股票/ETF/基金持仓、买卖分红、浮盈亏与手动行情刷新", keywords: "investments 投资 持仓 股票 基金 etf 盈亏 分红 行情 收益" },
  { route: "/recurring", label: "周期与目标", icon: "CalendarSync", subtitle: "订阅一键扣款、房贷分期摊还计划表与储蓄目标", keywords: "recurring subs goals 订阅 周期 续费 房贷 分期 摊还 目标 储蓄" },
  { route: "/planning", label: "规划与工具", icon: "Compass", subtitle: "月度现金流瀑布、分类预算与收支分析", keywords: "planning categories 规划 现金流 分类 预算 收支分析" },
  { route: "/agents", label: "Agent 与连接", icon: "Bot", subtitle: "MCP / CLI 加密密钥管理、14 日写入监控、工作流模板与待审队列", keywords: "agents agent mcp cli 密钥 连接 监控 审阅 飞书 deepseek dsh" },
  { route: "/settings", label: "设置", icon: "Settings", subtitle: "外观与离线字体、快捷键、账户汇率、本地备份与核算口径", keywords: "settings 设置 外观 字体 快捷键 账户 汇率 来源 规则 历史 主题 深浅色 备份" },
];

export const SEARCH_COMMANDS: CommandSearchSpec[] = [
  {
    id: "cmd:open-agents",
    title: "打开 Agent 与连接中心",
    subtitle: "查看 MCP / CLI 密钥、14 日写入监控、工作流模板与待人类审阅队列",
    keywords: "agent agents mcp cli 连接 密钥 监控 审阅 飞书 deepseek open",
    route: "/agents",
  },
  {
    id: "cmd:create-agent-key",
    title: "签发新 Agent Key（MCP / CLI）",
    subtitle: "前往 Agent 与连接中心签发最小权限 MCP 或 CLI 密钥",
    keywords: "agent mcp cli key 密钥 签发 创建 新建 create token",
    route: "/agents",
  },
  {
    id: "cmd:toggle-dataset",
    title: "切换真实 / 演示数据",
    subtitle: "在本地真实 SQLite 账本与演示沙盒之间一键切换",
    shortcut: "⌘⇧D",
    keywords: "切换 真实 演示 数据 沙盒 real demo dataset toggle switch",
  },
  {
    id: "cmd:open-accounts",
    title: "打开账户管理",
    subtitle: "管理银行卡、信用卡、电子钱包、尾号与停用状态",
    keywords: "打开 账户 银行卡 信用卡 管理 accounts settings",
    route: "/settings",
    settingsAnchor: "settings-accounts",
  },
  {
    id: "cmd:cycle-theme",
    title: "切换深浅色主题",
    subtitle: "在浅色、深色与跟随系统之间循环切换",
    shortcut: "⌘⇧L",
    keywords: "切换 深浅色 主题 深色 浅色 外观 theme dark light",
  },
  {
    id: "cmd:open-fx",
    title: "录入汇率快照",
    subtitle: "前往设置 → 账户与汇率，录入或查看多币种折算参考",
    keywords: "录入 汇率 快照 外币 多币种 fx usd hkd jpy",
    route: "/settings",
    settingsAnchor: "settings-fx",
  },
  {
    id: "cmd:open-account-switcher",
    title: "打开工作区与账户切换器",
    subtitle: "设置默认支付账户与本地多账本切换",
    shortcut: "⌘⇧A",
    keywords: "工作区 切换器 默认账户 账本 workspace switcher",
  },
  {
    id: "action:quick-entry",
    title: "新建记账",
    subtitle: "打开记一笔表单（不跳过待确认与审计）",
    shortcut: "⌘N",
    keywords: "新建 记一笔 记账 create entry new",
  },
  {
    id: "action:paste-quick-entry",
    title: "粘贴截图快记",
    subtitle: "读取剪贴板图片打开记一笔并定位至凭证区",
    shortcut: "⌘⇧V",
    keywords: "粘贴 截图 快记 图片 凭证 记一笔 paste screenshot quick entry",
  },
  {
    id: "action:import-csv",
    title: "导入 CSV 账单",
    subtitle: "支持微信、支付宝、招商银行账单自动识别",
    shortcut: "⌘I",
    keywords: "导入 csv 账单 微信 支付宝 招行 import",
  },
  {
    id: "action:privacy-mask",
    title: "切换隐私遮罩",
    subtitle: "隐藏或恢复所有页面金额显示",
    shortcut: "⌘⇧P",
    keywords: "隐私 遮罩 隐藏 金额 mask privacy eye",
  },
  {
    id: "action:shortcuts",
    title: "快捷键参考",
    subtitle: "查看导航、Go-To 和弦、分拣与图表抽屉快捷键",
    shortcut: "?",
    keywords: "快捷键 键盘 帮助 shortcut help keymap",
  },
  {
    id: "action:diagnostics",
    title: "诊断与运行日志",
    subtitle: "前往设置 → 规则与口径查看脱敏结构化日志与审计链",
    keywords: "诊断 日志 审计 导出 diagnostics logs audit",
    route: "/settings",
  },
];

export const SEARCH_SUGGESTIONS: string[] = [
  "星巴克",
  ">500",
  "!pending",
  "!凭证",
  "@招行",
  "#餐饮",
  ">切换",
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
    pageIcon: p.icon,
  }));
}

export function buildCommandSearchItems(commands: readonly CommandSearchSpec[] = SEARCH_COMMANDS): SearchItem[] {
  return commands.map((c) => ({
    id: c.id,
    kind: "command",
    title: c.title,
    subtitle: c.subtitle,
    keywords: `${c.title} ${c.subtitle} ${c.keywords} ${c.shortcut ?? ""}`.toLowerCase(),
    statusLabel: c.shortcut ? c.shortcut : "命令",
    statusTone: "info",
    route: c.route ?? "/today",
    commandId: c.id,
    shortcut: c.shortcut,
    settingsAnchor: c.settingsAnchor,
  }));
}

export function buildAccountSearchItems(accounts: readonly AccountSnapshot[]): SearchItem[] {
  return accounts.map((acct) => {
    const typeLabel = accountTypeLabel(acct.account_type);
    const archived = acct.status === "archived";
    const statusLabel = archived ? "已停用" : "启用中";
    const brandQuery = acct.institution ? `${acct.institution} ${acct.name}` : acct.name;
    const brandMatch = recognizeBrand(brandQuery);
    const brandTokens = brandMatch.brand
      ? [brandMatch.brand.key, brandMatch.brand.name, ...brandMatch.brand.aliases]
      : [];
    const subtitleParts = [
      acct.institution || typeLabel,
      acct.last4 ? `···· ${acct.last4}` : null,
      acct.institution ? typeLabel : null,
      acct.currency,
    ].filter(Boolean);

    return {
      id: `account:${acct.account_id}`,
      kind: "account",
      title: acct.name,
      subtitle: subtitleParts.join(" · "),
      keywords: [
        acct.name,
        acct.institution ?? "",
        acct.last4 ?? "",
        acct.currency,
        typeLabel,
        acct.account_type,
        statusLabel,
        ...brandTokens,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase(),
      amountText: acct.currency,
      currency: acct.currency,
      statusLabel,
      statusTone: archived ? "neutral" : "positive",
      route: "/settings",
      settingsAnchor: "settings-accounts",
      merchantName: brandQuery,
      account: acct,
    };
  });
}

export function buildCategorySearchItems(categories: readonly ManagedCategory[]): SearchItem[] {
  return categories.map((cat) => {
    const kindLabel = cat.kind === "income" ? "收入分类" : cat.kind === "transfer" ? "转账分类" : "支出分类";
    const archived = cat.status === "archived";
    return {
      id: `category:${cat.category_id}`,
      kind: "category",
      title: cat.name,
      subtitle: `${kindLabel} · ${cat.category_id}${archived ? " · 已归档" : ""}`,
      keywords: [cat.name, cat.category_id, kindLabel, cat.kind, archived ? "归档" : "启用"]
        .join(" ")
        .toLowerCase(),
      statusLabel: archived ? "已归档" : kindLabel,
      statusTone: archived ? "neutral" : "info",
      route: "/categories",
      categoryId: cat.category_id,
      managedCategory: cat,
    };
  });
}

export function buildAssetSearchItems(
  assets: readonly AssetValuation[],
  summaries?: Record<string, EntityAttachmentSummary>,
): SearchItem[] {
  return assets.map((a) => {
    const classLabel = ASSET_CLASS_LABEL[a.asset_class] ?? a.asset_class;
    const sourceLabel = VALUATION_SOURCE_LABEL[a.valuation_source] ?? a.valuation_source;
    const currency = (a.currency || "CNY").trim().toUpperCase();
    const isForeign = currency !== "CNY";
    const isFxUnavailable = isForeign && a.valuation_status === "unavailable";
    const isStale = a.valuation_status === "stale";
    const summary = summaries?.[a.asset_id];
    const attachmentCount = summary?.count ?? 0;
    const firstThumbLinkId = summary?.first_thumb_link_id || null;
    const brandMatch = recognizeBrand(a.name);
    const brandTokens = brandMatch.brand
      ? [brandMatch.brand.key, brandMatch.brand.name, ...brandMatch.brand.aliases]
      : [];

    const amountText = isFxUnavailable
      ? a.original_value_minor != null
        ? money(a.original_value_minor, currency, { whole: true })
        : "待折算"
      : money(a.market_value_minor, "CNY", { whole: true });

    const statusLabel = isFxUnavailable ? "缺汇率" : isStale ? "估值过期" : classLabel;
    const statusTone: SearchItem["statusTone"] =
      isFxUnavailable || isStale ? "warning" : "info";

    const subtitleParts = [
      classLabel,
      a.liquidity || null,
      a.valuation_at ? a.valuation_at.slice(0, 10) : null,
      a.note || null,
    ].filter(Boolean);

    return {
      id: `asset:${a.asset_id}`,
      kind: "asset",
      title: a.name,
      subtitle: subtitleParts.join(" · "),
      keywords: [
        a.name,
        a.asset_id,
        a.asset_class,
        classLabel,
        a.liquidity,
        a.valuation_source,
        sourceLabel,
        currency,
        a.note ?? "",
        statusLabel,
        amountSearchTokens(a.market_value_minor),
        amountSearchTokens(a.original_value_minor),
        ...brandTokens,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase(),
      amountText,
      amountMinor: isFxUnavailable && a.original_value_minor != null ? a.original_value_minor : a.market_value_minor,
      currency,
      statusLabel,
      statusTone,
      route: "/balance",
      merchantName: brandMatch.brand ? a.name : undefined,
      attachmentCount,
      firstThumbLinkId,
      asset: a,
    };
  });
}

export function buildLiabilitySearchItems(
  liabilities: readonly Liability[],
  summaries?: Record<string, EntityAttachmentSummary>,
): SearchItem[] {
  return liabilities.map((l) => {
    const typeLabel = LIABILITY_TYPE_LABEL[l.type] ?? l.type;
    const currency = (l.currency || "CNY").trim().toUpperCase();
    const isForeign = currency !== "CNY";
    const unlinked = l.link_status === "unlinked";
    const fxMissing =
      !unlinked && Boolean(l.fx_missing || (isForeign && l.balance_minor == null));
    const summary = summaries?.[l.liability_id];
    const attachmentCount = summary?.count ?? 0;
    const firstThumbLinkId = summary?.first_thumb_link_id || null;
    const brandMatch = recognizeBrand(l.name);
    const brandTokens = brandMatch.brand
      ? [brandMatch.brand.key, brandMatch.brand.name, ...brandMatch.brand.aliases]
      : [];

    const amountText = unlinked
      ? "未接入"
      : fxMissing
        ? l.original_balance_minor != null
          ? money(l.original_balance_minor, currency, { whole: true })
          : "待折算"
        : l.balance_minor != null
          ? money(l.balance_minor, "CNY", { whole: true })
          : "—";

    const statusLabel = unlinked
      ? "未接入"
      : fxMissing
        ? "缺汇率"
        : !l.unbilled_known
          ? "不含未出账"
          : typeLabel;
    const statusTone: SearchItem["statusTone"] =
      unlinked || fxMissing || !l.unbilled_known ? "warning" : "neutral";

    const subtitleParts = [
      typeLabel,
      l.due_on ? `还款日 ${l.due_on}` : null,
      l.note || null,
    ].filter(Boolean);

    return {
      id: `liability:${l.liability_id}`,
      kind: "liability",
      title: l.name,
      subtitle: subtitleParts.join(" · "),
      keywords: [
        l.name,
        l.liability_id,
        l.type,
        typeLabel,
        currency,
        l.due_on ?? "",
        l.note ?? "",
        statusLabel,
        amountSearchTokens(l.balance_minor),
        amountSearchTokens(l.original_balance_minor),
        ...brandTokens,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase(),
      amountText,
      amountMinor: l.balance_minor ?? l.original_balance_minor ?? null,
      currency,
      statusLabel,
      statusTone,
      route: "/balance",
      merchantName: brandMatch.brand ? l.name : undefined,
      attachmentCount,
      firstThumbLinkId,
      liability: l,
    };
  });
}

export function buildEntrySearchItems(
  rows: EntryRow[],
  summaries?: Record<string, EntityAttachmentSummary>,
): SearchItem[] {
  return rows.map((r) => {
    const merchant = r.merchant_name?.trim() || "未知商户";
    const reasonText = r.pending_reason ? PENDING_REASON[r.pending_reason] ?? r.pending_reason : "";
    const statusText = ENTRY_STATUS_LABEL[r.status] ?? r.status;
    const summary = summaries?.[r.entry_id];
    const attachmentCount = summary?.count ?? r.attachment_count ?? 0;
    const firstThumbLinkId = summary?.first_thumb_link_id || null;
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
        r.currency,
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
      currency: r.currency,
      statusLabel: statusText,
      statusTone: ENTRY_STATUS_TONE[r.status] ?? "neutral",
      route: "/ledger",
      merchantName: r.merchant_name,
      categoryId: r.category_id,
      attachmentCount,
      firstThumbLinkId,
      entry: r,
      sortTimeMs: Date.parse(r.occurred_at || r.business_date + "T00:00:00+08:00"),
      // Date.parse truncates RFC3339Nano. Normalize the remaining six digits once per index build.
      sortSubMs: Number(r.occurred_at?.match(/\.\d{3}(\d{1,6})/)?.[1]?.padEnd(6, "0") ?? 0),
    };
  });
}

export function buildSavedSubscriptionSearchItems(rows: SubscriptionSnapshot[]): SearchItem[] {
  return rows.map(row => {
    const cadence = PERIOD_TEXT[row.billing_period as BillingPeriod] ?? PERIOD_TEXT.unknown;
    const subtitle = [row.plan_name, cadence, row.next_renewal_at?.slice(0, 10)].filter(Boolean).join(" · ");
    return { id: "subscription:" + row.subscription_id, kind: "subscription", title: row.merchant_name, subtitle,
      keywords: [row.merchant_name, subtitle, "订阅", row.currency, amountSearchTokens(row.price_minor)].join(" ").toLowerCase(),
      merchantName: row.merchant_name, amountMinor: row.price_minor, currency: row.currency,
      amountText: row.price_minor != null ? money(row.price_minor, row.currency) : undefined, route: "/subs" };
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
      currency: "CNY",
      statusLabel,
      statusTone,
      route: "/subs",
      merchantName: s.merchant_name,
      categoryId: s.category_id,
    };
  });
}

export function buildGoalSearchItems(
  goals: Goal[],
  summaries?: Record<string, EntityAttachmentSummary>,
): SearchItem[] {
  return goals.map((g) => {
    const needMonthly = money(g.required_monthly.pmt_minor, "CNY", { whole: true });
    const summary = summaries?.[g.goal_id];
    const attachmentCount = summary?.count ?? 0;
    const firstThumbLinkId = summary?.first_thumb_link_id || null;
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
      currency: "CNY",
      statusLabel: g.feasibility.label,
      statusTone: tierTone,
      route: "/goals",
      attachmentCount,
      firstThumbLinkId,
      goal: g,
    };
  });
}

function normalizeNumericTerm(term: string): string | null {
  const cleaned = term.replace(/[¥￥$,，元\s]/g, "");
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  return cleaned;
}

export interface SearchPredicates {
  minMinor?: number;
  minExclusive?: boolean;
  maxMinor?: number;
  maxExclusive?: boolean;
  statusFilter?: "pending" | "confirmed" | "excluded";
  hasEvidenceOnly?: boolean;
  unsettledOnly?: boolean;
  monthPrefix?: string;
  scopePrefix?: SearchScope;
  foreignOnly?: boolean;
  currencyFilter?: string;
  textTerms: string[];
}

/**
 * 解析高级检索谓词与作用域前缀：
 * - 金额门槛：`>500`、`>=500`、`<100`、`<=100`（单位：元，转为整数分）
 * - 账目状态：`pending`/`待确认`、`confirmed`/`已确认`、`excluded`/`已排除`
 * - 状态/凭证过滤：`!pending`/`!待确认`、`!evidence`/`!凭证`/`!has:evidence`、`!unsettled`/`!待结算`
 * - 年月前缀：`YYYY-MM`（如 `2026-11`）
 * - 作用域前缀：`@账户`、`#分类`、`$外币/币种/金额`、`!状态/凭证`、`>命令`（不与 `>500` 冲突）
 */
export function parseSearchPredicates(rawQuery: string): SearchPredicates {
  const trimmed = normalizeSearchInput(rawQuery);
  const res: SearchPredicates = { textTerms: [] };
  if (!trimmed) return res;

  let working = trimmed;
  // 命令行前缀：`>` 开头且不是 `>500` / `>=500` 等金额门槛
  if (working.startsWith(">") && !/^(>=|>)[¥￥]?\d/.test(working)) {
    res.scopePrefix = "command";
    working = working.slice(1).trim();
    if (!working) return res;
  }

  const tokens = working.split(/\s+/).filter(Boolean);

  for (const token of tokens) {
    const lower = token.toLowerCase();
    const cmpMatch = /^(>=|<=|>|<)[¥￥$]?(\d+(?:\.\d+)?)$/.exec(lower);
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

    if (token.startsWith("@")) {
      res.scopePrefix = "account";
      const rest = token.slice(1).toLowerCase();
      if (rest) res.textTerms.push(rest);
      continue;
    }

    if (token.startsWith("#")) {
      res.scopePrefix = "category";
      const rest = token.slice(1).toLowerCase();
      if (rest) res.textTerms.push(rest);
      continue;
    }

    if (token.startsWith("$")) {
      res.scopePrefix = "fx_amount";
      const rest = token.slice(1).trim();
      const upperRest = rest.toUpperCase();
      if (!rest || rest.toLowerCase() === "外币" || rest.toLowerCase() === "fx") {
        res.foreignOnly = true;
      } else if (/^[A-Z]{3}$/.test(upperRest)) {
        res.currencyFilter = upperRest;
      } else if (/^\d+(\.\d+)?$/.test(rest)) {
        res.textTerms.push(rest);
      } else {
        res.textTerms.push(rest.toLowerCase());
      }
      continue;
    }

    if (token.startsWith("!")) {
      res.scopePrefix = "flag";
      const rest = token.slice(1).trim().toLowerCase();
      if (!rest) continue;
      if (rest === "pending" || rest === "待确认") {
        res.statusFilter = "pending";
      } else if (rest === "evidence" || rest === "凭证" || rest === "has:evidence") {
        res.hasEvidenceOnly = true;
      } else if (rest === "unsettled" || rest === "待结算") {
        res.unsettledOnly = true;
      } else if (rest === "confirmed" || rest === "已确认") {
        res.statusFilter = "confirmed";
      } else if (rest === "excluded" || rest === "已排除") {
        res.statusFilter = "excluded";
      } else {
        res.textTerms.push(rest);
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

/** Map the predicates supported by the bridge. The remaining predicates run on
 * bounded candidate pages and must never borrow the unfiltered server total. */
export function ledgerSearchPlan(raw: string, scope: SearchScope) {
  const pred = parseSearchPredicates(raw);
  const active = pred.scopePrefix ?? scope;
  if ((!raw.trim() && scope === "all") || ["account", "category", "command"].includes(active)) return null;
  const q: LedgerPageQuery = { page_size: 100 };
  if (pred.statusFilter) q.status = pred.statusFilter;
  if (pred.hasEvidenceOnly) q.has_evidence = true;
  if (pred.monthPrefix && /^\d{4}-(0[1-9]|1[0-2])$/.test(pred.monthPrefix)) {
    q.from = pred.monthPrefix + "-01";
    q.to = addDays(addMonths(q.from, 1), -1);
  }
  if (pred.minMinor != null || pred.maxMinor != null) {
    q.sort = "amount_minor";
    q.desc = pred.minMinor != null;
  }
  // IDs, dates and pending-reason labels are indexed locally but are not part of the SQL keyword field.
  const term = pred.textTerms[0];
  if (term && /^\d{4}-\d{2}-\d{2}$/.test(term)) q.from = q.to = term;
  else if (term && !term.startsWith("ent_") && !Object.entries(PENDING_REASON).some(([k,v]) => k.includes(term) || v.includes(term))) q.keyword = term;
  else if (term?.startsWith("ent_")) q.entry_ids = [term];
  const exactTotal = !pred.textTerms.length && !pred.foreignOnly && !pred.unsettledOnly && !pred.currencyFilter &&
    pred.minMinor == null && pred.maxMinor == null && (!pred.monthPrefix || !!q.from) &&
    (active === "entry" || active === "all" || !!pred.statusFilter || !!pred.hasEvidenceOnly);
  return { query: q, exactTotal };
}

export interface LedgerFastSearchPlan {
  request: FastSearchRequest;
  entryId?: string;
  exactTotal: boolean;
}

/**
 * Translates a Command Palette query + active scope into a v2.2 SQLite FTS5 `Ledger.searchFast`
 * request with exact SQL amount/status/month/evidence filters (O(log N) on 50K+ entries).
 */
export function ledgerFastSearchPlan(raw: string, scope: SearchScope): LedgerFastSearchPlan | null {
  const pred = parseSearchPredicates(raw);
  const active = pred.scopePrefix ?? scope;
  if ((!raw.trim() && scope === "all") || ["account", "category", "command"].includes(active)) return null;

  const request: FastSearchRequest = { limit: 60 };
  if (pred.statusFilter) request.status = pred.statusFilter;
  if (pred.hasEvidenceOnly) request.has_evidence = true;
  if (pred.monthPrefix && /^\d{4}-(0[1-9]|1[0-2])$/.test(pred.monthPrefix)) {
    request.month = pred.monthPrefix;
  }
  if (pred.minMinor != null) request.min_minor = pred.minMinor;
  if (pred.maxMinor != null) request.max_minor = pred.maxMinor;

  let entryId: string | undefined;
  let hasClientOnlyTerm = false;
  const ftsTerms: string[] = [];
  for (const term of pred.textTerms) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(term)) {
      request.from = term;
      request.to = term;
    } else if (term.startsWith("ent_") || term.startsWith("led_")) {
      entryId = term;
    } else if (Object.entries(PENDING_REASON).some(([k, v]) => k.includes(term) || v.includes(term))) {
      hasClientOnlyTerm = true;
    } else {
      ftsTerms.push(term);
    }
  }
  if (ftsTerms.length > 0) {
    request.query = ftsTerms.join(" ");
  }

  const exactTotal =
    !entryId &&
    !hasClientOnlyTerm &&
    !pred.foreignOnly &&
    !pred.unsettledOnly &&
    !pred.currencyFilter &&
    (!pred.monthPrefix || Boolean(request.month)) &&
    (active === "entry" || active === "all" || Boolean(pred.statusFilter) || Boolean(pred.hasEvidenceOnly));

  return { request, entryId, exactTotal };
}

function isEntryUnsettled(entry: EntryRow): boolean {
  const srcCur = (entry.currency || "CNY").trim().toUpperCase();
  if (srcCur === "CNY") return false;
  const hasSettlementAmount =
    entry.settlement_amount_minor != null &&
    Number.isSafeInteger(entry.settlement_amount_minor) &&
    entry.settlement_amount_minor > 0;
  const stlCur = (entry.settlement_currency ?? "").trim().toUpperCase();
  if (hasSettlementAmount && (!stlCur || stlCur === "CNY")) {
    return false;
  }
  return true;
}

function matchesScope(item: SearchItem, scope: SearchScope, pred: SearchPredicates): boolean {
  if (scope === "account") return item.kind === "account";
  if (scope === "category") return item.kind === "category";
  if (scope === "command") return item.kind === "command";
  if (scope === "entry") return item.kind === "entry";
  if (scope === "flag") {
    if (pred.statusFilter || pred.hasEvidenceOnly || pred.unsettledOnly) {
      return true;
    }
    return (
      (item.attachmentCount ?? 0) > 0 ||
      (item.kind === "entry" &&
        Boolean(item.entry && (item.entry.status === "pending" || isEntryUnsettled(item.entry))))
    );
  }
  if (scope === "fx_amount") {
    if (pred.currencyFilter) {
      return (item.currency ?? "").toUpperCase() === pred.currencyFilter;
    }
    if (pred.foreignOnly) {
      return Boolean(item.currency && item.currency.toUpperCase() !== "CNY");
    }
    if (pred.minMinor != null || pred.maxMinor != null) {
      return item.amountMinor != null;
    }
    return Boolean((item.currency && item.currency.toUpperCase() !== "CNY") || item.amountMinor != null);
  }
  return true;
}

function matchesPredicates(item: SearchItem, pred: SearchPredicates, activeScope: SearchScope): boolean {
  if (!matchesScope(item, activeScope, pred)) return false;

  if (pred.currencyFilter && (item.currency ?? "").toUpperCase() !== pred.currencyFilter) {
    return false;
  }
  if (pred.foreignOnly && !(item.currency && item.currency.toUpperCase() !== "CNY")) {
    return false;
  }
  if (pred.statusFilter) {
    if (item.kind !== "entry" || !item.entry) return false;
    if (item.entry.status !== pred.statusFilter) return false;
  }
  if (pred.hasEvidenceOnly && !((item.attachmentCount ?? 0) > 0)) {
    return false;
  }
  if (pred.unsettledOnly) {
    if (item.kind !== "entry" || !item.entry || !isEntryUnsettled(item.entry)) return false;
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

const kindBoost: Record<SearchCategory, number> = {
  command: 8, account: 7, category: 7, page: 6, asset: 5, liability: 5, goal: 4, subscription: 3, entry: 1,
};

function scoreItem(item: SearchItem, pred: SearchPredicates, activeScope: SearchScope, terms: { text: string; numeric: string | null }[]): number {
  if (!matchesPredicates(item, pred, activeScope)) return 0;

  const titleLower = terms.length ? item.title.toLowerCase() : "";
  const subLower = terms.length ? item.subtitle.toLowerCase() : "";
  let total = terms.length === 0 ? 50 : 0;

  for (const { text: term, numeric: numTerm } of terms) {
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

  // 外币/金额作用域优先展示外币账目与外币账户
  if (activeScope === "fx_amount" && item.currency && item.currency.toUpperCase() !== "CNY") {
    total += 25;
  }
  return total + kindBoost[item.kind];
}

const DEFAULT_GROUP_ORDER: SearchCategory[] = [
  "command",
  "account",
  "category",
  "asset",
  "liability",
  "entry",
  "subscription",
  "goal",
  "page",
];

type Ranked = { item: SearchItem; score: number };

function compareMatch(a: Ranked, b: Ranked): number {
  if (a.score !== b.score) return b.score - a.score;
  if (Number.isFinite(a.item.sortTimeMs) && Number.isFinite(b.item.sortTimeMs)) {
    return b.item.sortTimeMs! - a.item.sortTimeMs! || (b.item.sortSubMs ?? 0) - (a.item.sortSubMs ?? 0);
  }
  return a.item.title.localeCompare(b.item.title, "zh-CN");
}

export function searchGroupedItems(
  allItems: SearchItem[],
  rawQuery: string,
  options: { maxEntries?: number; maxPerGroup?: number; scope?: SearchScope } = {},
): SearchGroup[] {
  const { maxEntries = 12, maxPerGroup = 8, scope = "all" } = options;
  const pred = parseSearchPredicates(rawQuery);
  const activeScope = pred.scopePrefix ?? scope;
  const hasAnyPredicate =
    pred.minMinor != null ||
    pred.maxMinor != null ||
    pred.statusFilter != null ||
    pred.hasEvidenceOnly === true ||
    pred.unsettledOnly === true ||
    pred.monthPrefix != null ||
    pred.foreignOnly === true ||
    pred.currencyFilter != null ||
    activeScope !== "all";
  if (pred.textTerms.length === 0 && !hasAnyPredicate) return [];

  const groups: Array<SearchGroup & { topScore: number }> = [];
  const buckets = new Map(DEFAULT_GROUP_ORDER.map((kind) => [kind, {
    matches: [] as Ranked[], count: 0, cap: kind === "entry" ? maxEntries : maxPerGroup, topScore: 0,
  }]));
  const terms = pred.textTerms.map((text) => ({ text, numeric: normalizeNumericTerm(text) }));
  for (const item of allItems) {
    const score = scoreItem(item, pred, activeScope, terms);
    if (score <= 0) continue;
    const bucket = buckets.get(item.kind)!;
    bucket.count++;
    bucket.topScore = Math.max(bucket.topScore, score);
    const { cap, matches } = bucket;
    if (cap === 0) continue;
    const match = { item, score };
    // Keep the best results between batches. Stable sort preserves the input order of exact ties.
    if (cap > 0 && matches.length === cap && compareMatch(match, matches[cap - 1]!) >= 0) continue;
    matches.push(match);
    if (Number.isInteger(cap) && cap > 0 && matches.length >= 2 * cap) {
      matches.sort(compareMatch);
      matches.length = cap;
    } else if (matches.length === cap) {
      matches.sort(compareMatch);
    }
  }
  for (const [kind, bucket] of buckets) {
    if (bucket.count === 0) continue;
    groups.push({
      kind, label: SEARCH_CATEGORY_LABEL[kind], totalMatches: bucket.count,
      items: bucket.matches.sort(compareMatch).slice(0, bucket.cap).map((match) => match.item),
      topScore: bucket.topScore,
    });
  }
  groups.sort((a, b) => b.topScore - a.topScore);
  return groups.map(({ topScore: _topScore, ...group }) => group);
}

// ---- 最近访问（localStorage，每数据集最多置顶 5 条） ----

const RECENT_STORAGE_KEY = "yunshu:global-search-recent:v1";
const VIEW_STYLE_STORAGE_KEY = "yunshu:global-search-view:v1";
const MAX_RECENT = 5;

export function readSearchViewStyle(): SearchViewStyle {
  if (typeof window === "undefined") return "list";
  try {
    return window.localStorage.getItem(VIEW_STYLE_STORAGE_KEY) === "cards" ? "cards" : "list";
  } catch {
    return "list";
  }
}

export function writeSearchViewStyle(style: SearchViewStyle): SearchViewStyle {
  const next: SearchViewStyle = style === "cards" ? "cards" : "list";
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(VIEW_STYLE_STORAGE_KEY, next);
    } catch {
      // ignore storage failures
    }
  }
  return next;
}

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
