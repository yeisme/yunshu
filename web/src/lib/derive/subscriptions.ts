// 前端推导层（临时）：后端还没有 Subscriptions 服务，这里从 Ledger.Entries 的账目行推出订阅、周期与生命周期。
// 规则逐条对应 spec/aggregation.md §10（年化）与 §11（生命周期），字段名对齐 spec/domain-model.md §6 subscription。
// design/BUILD-PLAN.md C.1 要求统计公式在 Go 侧：Go 补上 Subscriptions 服务后，整份文件迁过去，页面只换数据来源。
import type { EntryRow } from "@/mygo";
import { recognizeBrand } from "@/lib/brands";
import { addDays, addMonths, daysBetween } from "@/lib/format";

export type BillingPeriod = "weekly" | "monthly" | "quarterly" | "half_yearly" | "yearly" | "irregular" | "unknown";
export type Lifecycle = "trial" | "active" | "cancelled_pending_end" | "suspected_stopped" | "ended";

/**
 * 订阅档案：账本推不出来、只能由人声明的字段（试用到期、退订生效、续费方式、涨价通知）。
 * 后端 subscription 表接上前，只在「演示数据」里放一份演示档案，界面一律标「演示」。
 */
export interface SubscriptionProfile {
  merchant_name: string;
  plan_name: string | null;
  renewal: "auto" | "manual";
  category_id?: string | null;
  started_on?: string | null;
  trial_until?: string | null;
  /** 退订生效日（之后再扣就是「已退仍扣」，必须进异常） */
  cancel_effective_at?: string | null;
  /** 只有声明、账本里还没有扣费的订阅（试用中、年付）才需要 */
  billing_period?: BillingPeriod;
  price_minor?: number | null;
  next_renewal_at?: string | null;
  /** 已收到的涨价通知（未来生效） */
  price_change?: { from_minor: number; to_minor: number; effective_on: string; source: string } | null;
  note?: string;
}

export interface Charge {
  entry_id: string;
  date: string;
  amount_minor: number;
  status: "confirmed" | "pending";
  /** 退订生效后的扣费 */
  after_cancel: boolean;
  /** 这一笔比上一期贵（观察到的涨价） */
  price_up: boolean;
}

export interface PriceChange {
  date: string;
  from_minor: number;
  to_minor: number;
  /** true = 通知了、还没扣到；false = 账本里已经扣到了新价 */
  announced: boolean;
  source?: string;
}

export type ForecastKind = "renewal" | "trial_convert" | "after_cancel" | "manual" | "variable";

export interface Forecast {
  date: string;
  /** null = 金额不定（变额账单），不画柱高、不进预计合计 */
  amount_minor: number | null;
  kind: ForecastKind;
  price_up: boolean;
}

export interface Subscription {
  subscription_id: string;
  merchant_name: string;
  plan_name: string | null;
  category_id: string | null;
  /** 订阅 / 固定账单（房租水电） */
  kind: "subscription" | "bill";
  currency: string;
  /** 周期明确且定额时才有；变额或周期未知为 null（§6：未知不猜） */
  price_minor: number | null;
  billing_period: BillingPeriod;
  period_days: number | null;
  started_on: string | null;
  /** 第一笔扣费就是账本最早能看到的那段，可能更早就开始了 */
  started_at_earliest_record: boolean;
  trial_until: string | null;
  next_renewal_at: string | null;
  next_amount_minor: number | null;
  cancel_effective_at: string | null;
  lifecycle_status: Lifecycle;
  renewal: "auto" | "manual";
  charges: Charge[];
  price_changes: PriceChange[];
  forecasts: Forecast[];
  /** §10 年化：只用已确认扣费序列；变额 / 周期未知为 null */
  annualized_minor: number | null;
  monthly_minor: number | null;
  variable: { min: number; max: number } | null;
  /** 连续应扣未扣的期数（≥ 2 视为疑似停扣） */
  missed: number;
  /** 有演示档案参与 */
  declared: boolean;
  /** 最近一笔账本扣费记录的账户名（仅观测，不自动视为显式绑定账户） */
  last_account_name?: string | null;
  note: string | null;
}

/** 扣费趋势取截至业务日的 12 个日历月，累计取账本里全部已确认扣费。 */
export function subscriptionChargeHistory(sub: Pick<Subscription, "charges" | "price_changes">, asOf: string) {
  const from = addMonths(asOf, -11, 1);
  const charges = sub.charges.filter((charge) => charge.date <= asOf).sort((a, b) => a.date.localeCompare(b.date));
  const changes = new Map(
    sub.price_changes
      .filter((change) => !change.announced && change.from_minor !== change.to_minor)
      .map((change) => [`${change.date}:${change.to_minor}`, change]),
  );
  const trend = charges.filter((charge) => charge.date >= from).map((charge) => {
    const key = `${charge.date}:${charge.amount_minor}`;
    const change = charge.status === "confirmed" ? changes.get(key) : undefined;
    if (change) changes.delete(key);
    return { ...charge, change };
  });

  let confirmedTotal = 0;
  let confirmedCount = 0;
  const cumulative: { date: string; total_minor: number }[] = [];
  for (const charge of charges) {
    if (charge.status !== "confirmed") continue;
    confirmedTotal += charge.amount_minor;
    confirmedCount++;
    const last = cumulative.at(-1);
    if (last?.date === charge.date) last.total_minor = confirmedTotal;
    else cumulative.push({ date: charge.date, total_minor: confirmedTotal });
  }

  return { from, trend, cumulative, confirmedTotal, confirmedCount };
}

export interface DeriveResult {
  subs: Subscription[];
  /** 软件 / 云服务类、扣费不规律、没当订阅的商户（提一句，不进列表） */
  irregular: { merchant_name: string; count: number }[];
}

const SUB_CATEGORIES = new Set(["cat_subscription", "cat_software", "cat_cloud"]);
const SUB_BRAND_CATEGORIES = new Set(["subscription", "software", "cloud"]);
const BRAND_TO_CATEGORY: Record<string, string> = {
  subscription: "cat_subscription", software: "cat_software", cloud: "cat_cloud", health: "cat_health", housing: "cat_housing", food: "cat_food",
  transport: "cat_transport", shopping: "cat_shopping",
};

/** 相邻两次扣费的间隔落在哪个周期的容差里（§11：周期差异在容差内才算有周期） */
function periodOf(days: number): BillingPeriod {
  if (days >= 6 && days <= 8) return "weekly";
  if (days >= 26 && days <= 35) return "monthly";
  if (days >= 84 && days <= 98) return "quarterly";
  if (days >= 175 && days <= 190) return "half_yearly";
  if (days >= 355 && days <= 375) return "yearly";
  return "irregular";
}

const PERIOD_MONTHS: Partial<Record<BillingPeriod, number>> = { monthly: 1, quarterly: 3, half_yearly: 6, yearly: 12 };
const PER_YEAR: Partial<Record<BillingPeriod, number>> = { weekly: 52, monthly: 12, quarterly: 4, half_yearly: 2, yearly: 1 };
const PERIOD_DAYS: Partial<Record<BillingPeriod, number>> = { weekly: 7, monthly: 30, quarterly: 91, half_yearly: 182, yearly: 365 };

function advance(date: string, period: BillingPeriod, anchorDay: number): string {
  if (period === "weekly") return addDays(date, 7);
  return addMonths(date, PERIOD_MONTHS[period] ?? 1, anchorDay);
}

const slug = (s: string) => `sub_${Array.from(s).map((c) => (/[a-z0-9]/i.test(c) ? c.toLowerCase() : c.codePointAt(0)!.toString(36))).join("")}`;

/**
 * 从账目行推订阅。asOf = 业务日（含）；earliest = 来源覆盖的最早一天（判断「最早记录」）；
 * horizonDays = 预计扣费的窗口（不进合计，只做提醒）。
 */
export function deriveSubscriptions(rows: EntryRow[], opts: { asOf: string; earliest: string | null; profiles?: SubscriptionProfile[]; horizonDays?: number }): DeriveResult {
  const { asOf, earliest, profiles = [], horizonDays = 30 } = opts;
  const horizonEnd = addDays(asOf, horizonDays);
  const byMerchant = new Map<string, EntryRow[]>();
  for (const r of rows) {
    if (r.direction !== "expense" || !r.merchant_name || (r.status !== "confirmed" && r.status !== "pending") || r.business_date > asOf) continue;
    byMerchant.set(r.merchant_name, [...(byMerchant.get(r.merchant_name) ?? []), r]);
  }
  const profileOf = new Map(profiles.map((p) => [p.merchant_name, p]));
  const names = new Set([...byMerchant.keys(), ...profileOf.keys()]);
  const subs: Subscription[] = [];
  const irregular: DeriveResult["irregular"] = [];

  for (const name of names) {
    const all = [...(byMerchant.get(name) ?? [])].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
    const confirmed = all.filter((r) => r.status === "confirmed");
    const prof = profileOf.get(name);
    const brand = recognizeBrand(name).brand;
    const category = confirmed.find((r) => r.category_id)?.category_id ?? prof?.category_id ?? (brand ? (BRAND_TO_CATEGORY[brand.category] ?? null) : null);
    const subLike = (category != null && SUB_CATEGORIES.has(category)) || (brand != null && SUB_BRAND_CATEGORIES.has(brand.category));

    // ---- 周期（只用已确认扣费序列） ----
    let period: BillingPeriod = "unknown";
    if (confirmed.length >= 2) {
      const span = daysBetween(confirmed[0]!.business_date, confirmed[confirmed.length - 1]!.business_date);
      if (span >= 26) {
        const kinds = new Set(confirmed.slice(1).map((r, i) => periodOf(daysBetween(confirmed[i]!.business_date, r.business_date))));
        period = kinds.size === 1 ? [...kinds][0]! : "irregular";
      }
    }
    if (prof?.billing_period && confirmed.length === 0) period = prof.billing_period;
    const periodic = PER_YEAR[period] != null;
    if (!prof) {
      if (period === "irregular") {
        if (subLike) irregular.push({ merchant_name: name, count: confirmed.length });
        continue;
      }
      if (period === "unknown" && !subLike) continue;
      if (confirmed.length === 0) continue;
    }

    // ---- 价格：定额 / 台阶式涨价 / 变额 ----
    const amounts = confirmed.map((r) => r.amount_minor);
    const runs: { amount: number; len: number; start: number }[] = [];
    amounts.forEach((a, i) => {
      const last = runs[runs.length - 1];
      if (last && last.amount === a) last.len++;
      else runs.push({ amount: a, len: 1, start: i });
    });
    const stepwise = runs.length > 1 && runs.length <= 3 && runs.slice(0, -1).every((r) => r.len >= 2);
    const variable = runs.length > 1 && !stepwise && periodic ? { min: Math.min(...amounts), max: Math.max(...amounts) } : null;
    const priceChanges: PriceChange[] = stepwise
      ? runs.slice(1).map((r, i) => ({ date: confirmed[r.start]!.business_date, from_minor: runs[i]!.amount, to_minor: r.amount, announced: false }))
      : [];
    const upDates = new Set(priceChanges.filter((c) => c.to_minor > c.from_minor).map((c) => c.date));
    let price: number | null = periodic && !variable ? (amounts[amounts.length - 1] ?? prof?.price_minor ?? null) : null;
    if (periodic && confirmed.length === 0) price = prof?.price_minor ?? null;

    // ---- 档案声明 ----
    const cancelAt = prof?.cancel_effective_at ?? null;
    const charges: Charge[] = all.map((r) => ({
      entry_id: r.entry_id,
      date: r.business_date,
      amount_minor: r.amount_minor,
      status: r.status as "confirmed" | "pending",
      after_cancel: cancelAt != null && r.business_date > cancelAt,
      price_up: upDates.has(r.business_date),
    }));
    const announced = prof?.price_change ?? null;
    if (announced) priceChanges.push({ date: announced.effective_on, from_minor: announced.from_minor, to_minor: announced.to_minor, announced: true, source: announced.source });

    // ---- 下次扣费与漏扣（§11：至少两次相邻扣费且在容差内才预计） ----
    const anchorDay = confirmed[0] ? +confirmed[0].business_date.slice(8, 10) : +(prof?.next_renewal_at ?? asOf).slice(8, 10);
    let next: string | null = null;
    let missed = 0;
    if (periodic && confirmed.length >= 2) {
      next = advance(confirmed[confirmed.length - 1]!.business_date, period, anchorDay);
      while (next < asOf) {
        missed++;
        next = advance(next, period, anchorDay);
      }
    } else if (prof?.next_renewal_at) {
      next = prof.next_renewal_at;
    }
    const chargedAfterCancel = charges.some((c) => c.after_cancel);
    const cancelled = cancelAt != null && cancelAt <= asOf;
    const inTrial = prof?.trial_until != null && prof.trial_until >= asOf;
    const lifecycle: Lifecycle = inTrial ? "trial" : cancelled ? "ended" : missed >= 2 ? "suspected_stopped" : "active";
    const priceAt = (d: string) => (announced && d >= announced.effective_on ? announced.to_minor : price);

    // ---- 预计扣费（不进合计）：已退订且没再扣过的不预计；已退仍扣的按「若不处理还会扣」 ----
    const forecasts: Forecast[] = [];
    if (next && !(cancelled && !chargedAfterCancel) && lifecycle !== "suspected_stopped") {
      for (let d = next, guard = 0; d <= horizonEnd && guard < 60; d = advance(d, period === "unknown" ? "monthly" : period, anchorDay), guard++) {
        if (d <= asOf) continue;
        const kind: ForecastKind = cancelled ? "after_cancel" : inTrial && d > (prof?.trial_until ?? "") && guard === 0 ? "trial_convert" : prof?.renewal === "manual" ? "manual" : variable ? "variable" : "renewal";
        const firstAtNewPrice = announced != null && d >= announced.effective_on && !forecasts.some((f) => f.price_up);
        forecasts.push({ date: d, amount_minor: variable ? null : priceAt(d), kind, price_up: firstAtNewPrice });
        if (!periodic) break;
      }
    }

    const perYear = PER_YEAR[period];
    // §10：年化只用已确认扣费序列——只声明、还没扣过的（试用中、年付未续）不年化，界面单独写声明价
    const annualized = perYear != null && price != null && confirmed.length >= 2 ? price * perYear : null;
    const startedOn = confirmed[0]?.business_date ?? prof?.started_on ?? null;
    subs.push({
      subscription_id: slug(name),
      merchant_name: name,
      plan_name: prof?.plan_name ?? null,
      category_id: category,
      kind: category === "cat_housing" ? "bill" : "subscription",
      currency: "CNY",
      price_minor: price,
      billing_period: period,
      period_days: PERIOD_DAYS[period] ?? null,
      started_on: prof?.started_on && (!startedOn || prof.started_on < startedOn) ? prof.started_on : startedOn,
      started_at_earliest_record: earliest != null && startedOn != null && daysBetween(earliest, startedOn) < 31 && !prof?.started_on,
      trial_until: prof?.trial_until ?? null,
      next_renewal_at: forecasts[0]?.date ?? (cancelled && !chargedAfterCancel ? null : next),
      next_amount_minor: forecasts[0]?.amount_minor ?? null,
      cancel_effective_at: cancelAt,
      lifecycle_status: lifecycle,
      renewal: prof?.renewal ?? "auto",
      charges,
      price_changes: priceChanges,
      forecasts,
      annualized_minor: annualized,
      monthly_minor: annualized != null ? Math.round(annualized / 12) : null,
      variable,
      missed,
      declared: prof != null,
      last_account_name: (confirmed[confirmed.length - 1]?.account_name || all[all.length - 1]?.account_name || "").trim() || null,
      note: prof?.note ?? null,
    });
  }

  const weight = (s: Subscription) => (s.charges.some((c) => c.after_cancel) ? 0 : s.lifecycle_status === "trial" ? 1 : s.renewal === "manual" ? 2 : s.price_changes.some((c) => c.to_minor > c.from_minor) ? 3 : s.billing_period === "unknown" ? 5 : 4);
  subs.sort((a, b) => weight(a) - weight(b) || (b.monthly_minor ?? 0) - (a.monthly_minor ?? 0) || a.merchant_name.localeCompare(b.merchant_name, "zh-CN"));
  irregular.sort((a, b) => b.count - a.count);
  return { subs, irregular };
}

/** 演示档案：只在「演示数据」里使用，与演示账本一致（爱奇艺每月 8 日扣费、Netflix 每月 12 日 ¥68）。 */
export const DEMO_PROFILES: SubscriptionProfile[] = [
  { merchant_name: "爱奇艺", plan_name: "黄金会员 · 连续包月", renewal: "auto", cancel_effective_at: "2026-10-12", note: "10-12 在 App 里点了退订，之后仍扣了一期" },
  {
    merchant_name: "Apple Music", plan_name: "个人 · 首月试用", renewal: "auto", category_id: "cat_subscription", started_on: "2026-11-02", trial_until: "2026-12-01",
    billing_period: "monthly", price_minor: 1100, next_renewal_at: "2026-12-02", note: "试用到 12-01，12-02 起自动按月扣",
  },
  {
    merchant_name: "个人域名", plan_name: "年付 · 没开自动续费", renewal: "manual", category_id: "cat_software", billing_period: "yearly", price_minor: 7900,
    next_renewal_at: "2026-12-08", note: "12-08 到期，过期后博客会打不开",
  },
  { merchant_name: "Netflix", plan_name: "标准", renewal: "auto", price_change: { from_minor: 6800, to_minor: 7800, effective_on: "2026-12-12", source: "11-15 官方邮件通知" } },
  { merchant_name: "中国联通", plan_name: "5G 畅爽冰激凌", renewal: "auto", category_id: "cat_subscription", note: "每月 1 日支付宝代扣，与移动及 VPS 同日" },
  { merchant_name: "RackNerd VPS（洛杉矶）", plan_name: "2C2G DC02 节点", renewal: "auto", category_id: "cat_cloud", note: "海外年付云主机，每年 12-01 自动续费" },
  { merchant_name: "搬瓦工 VPS（CN2 GIA）", plan_name: "CN2 GIA-E 节点", renewal: "auto", category_id: "cat_cloud", note: "每季 2 日自动续费，主力海外线路" },
  { merchant_name: "Cloudflare Pro", plan_name: "Pro 站点加速与 WAF", renewal: "auto", category_id: "cat_cloud", note: "每月 8 日信用卡自动续费，与个人域名同日" },
  { merchant_name: "GitHub Copilot", plan_name: "个人开发者", renewal: "auto", category_id: "cat_software", billing_period: "monthly", price_minor: 7000, next_renewal_at: "2026-12-15", note: "演示档案：用于展示软件订阅周期" },
  { merchant_name: "Microsoft 365", plan_name: "个人版", renewal: "auto", category_id: "cat_software", billing_period: "monthly", price_minor: 4900, next_renewal_at: "2026-12-18", note: "演示档案：用于展示软件订阅周期" },
  { merchant_name: "Dropbox", plan_name: "Plus", renewal: "auto", category_id: "cat_cloud", billing_period: "monthly", price_minor: 7900, next_renewal_at: "2026-12-21", note: "演示档案：用于展示云服务周期" },
];

export const PERIOD_TEXT: Record<BillingPeriod, string> = {
  weekly: "每周", monthly: "每月", quarterly: "每季", half_yearly: "每半年", yearly: "每年", irregular: "不规律", unknown: "周期未知",
};

/** 一句话说清周期：每月 12 日 / 每周 / 年付 12-08 / 周期未知（只有 1 笔） */
export function cadenceText(s: Subscription): string {
  if (s.billing_period === "unknown") {
    const n = s.charges.filter((c) => c.status === "confirmed").length;
    return n <= 1 ? `周期未知（只有 ${n} 笔）` : `周期未知（${n} 笔，跨度不到一个周期）`;
  }
  if (s.billing_period === "monthly") return `每月 ${+(s.charges[0]?.date ?? s.next_renewal_at ?? "0000-00-01").slice(8, 10)} 日`;
  if (s.billing_period === "yearly") return `每年 ${(s.next_renewal_at ?? s.charges[0]?.date ?? "").slice(5)}`;
  return PERIOD_TEXT[s.billing_period];
}

export interface ForecastDay {
  date: string;
  /** 对照：往前 30 天的同一位置 */
  prev_date: string;
  renewal: number;
  trial_convert: number;
  after_cancel: number;
  manual: number;
  /** 金额不定的账单（不画柱高） */
  variable: string[];
  prev_actual: number;
  items: { name: string; amount_minor: number | null; kind: ForecastKind; price_up: boolean }[];
  prev_items: { name: string; amount_minor: number }[];
}

export interface ForecastSummary {
  days: ForecastDay[];
  /** 自动扣的预计合计（续费 + 试用转正 + 已退仍扣），不进任何已发生合计 */
  predicted_minor: number;
  manual: { name: string; date: string; amount_minor: number | null }[];
  variable: { name: string; date: string; range: { min: number; max: number } | null }[];
  unknown: string[];
  /** 对照：过去 30 天这些订阅实际已确认扣了多少 */
  prev_actual_minor: number;
  next: { name: string; date: string; amount_minor: number | null; kind: ForecastKind } | null;
}

/** 未来 horizon 天的预计扣费按天聚合，并配上「往前 30 天同位置」的实际扣费做对照。图表只吃这份聚合结果。 */
export function forecastSummary(subs: Subscription[], asOf: string, horizon = 30): ForecastSummary {
  const days: ForecastDay[] = Array.from({ length: horizon }, (_, i) => {
    const date = addDays(asOf, i + 1);
    return { date, prev_date: addDays(date, -horizon), renewal: 0, trial_convert: 0, after_cancel: 0, manual: 0, variable: [], prev_actual: 0, items: [], prev_items: [] };
  });
  const at = new Map(days.map((d) => [d.date, d]));
  const atPrev = new Map(days.map((d) => [d.prev_date, d]));
  const out: ForecastSummary = { days, predicted_minor: 0, manual: [], variable: [], unknown: [], prev_actual_minor: 0, next: null };
  for (const s of subs) {
    if (s.billing_period === "unknown" || s.billing_period === "irregular") out.unknown.push(s.merchant_name);
    for (const f of s.forecasts) {
      const d = at.get(f.date);
      if (!d) continue;
      d.items.push({ name: s.merchant_name, amount_minor: f.amount_minor, kind: f.kind, price_up: f.price_up });
      if (f.kind === "variable") {
        d.variable.push(s.merchant_name);
        out.variable.push({ name: s.merchant_name, date: f.date, range: s.variable });
      } else if (f.kind === "manual") {
        d.manual += f.amount_minor ?? 0;
        out.manual.push({ name: s.merchant_name, date: f.date, amount_minor: f.amount_minor });
      } else {
        d[f.kind] += f.amount_minor ?? 0;
        out.predicted_minor += f.amount_minor ?? 0;
      }
      if (!out.next || f.date < out.next.date) out.next = { name: s.merchant_name, date: f.date, amount_minor: f.amount_minor, kind: f.kind };
    }
    for (const c of s.charges) {
      const d = atPrev.get(c.date);
      if (!d || c.status !== "confirmed") continue;
      d.prev_actual += c.amount_minor;
      d.prev_items.push({ name: s.merchant_name, amount_minor: c.amount_minor });
      out.prev_actual_minor += c.amount_minor;
    }
  }
  return out;
}
