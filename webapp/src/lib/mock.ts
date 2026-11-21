// mock 数据（前端工程没有后端）：字段名全部是 spec/domain-model.md 的 snake_case。
// 两个数据集与 web/ 的 Go mock 一一对应（同一个确定性生成器，逐条相同）：
//   real 真实快照：2026-11-20 导入的 4 条腾讯云账单（稀疏，上月无记录）
//   demo 演示数据：按 v10 演示画像生成的半年账本（可比月份、完整图表）
// 目标与资产负债：design/visual-v10 引擎导出的快照（= plan-v10-goals §11 验收向量）。
import type { Account, Category, LedgerEntry, PlanFixture, Source } from "./contract";
import planFixture from "./mock-plan.json";

/** 规划快照：JSON 推断出的类型较宽，按契约类型收窄。阈值只写了有意义的两端，另外两端补 null（与 Go 序列化一致）。 */
export const plan: PlanFixture = {
  ...(planFixture as PlanFixture),
  thresholds: Object.fromEntries(
    Object.entries(planFixture.thresholds).map(([k, v]) => [k, { green_below: null, red_from: null, green_from: null, red_below: null, ...v }]),
  ) as unknown as PlanFixture["thresholds"],
};

export interface Dataset {
  key: "real" | "demo";
  label: string;
  description: string;
  /** RFC 3339，Asia/Shanghai */
  as_of: string;
  entries: LedgerEntry[];
  accounts: Record<string, Account>;
  categories: Category[];
  sources: Source[];
  /** 月税后到手收入口径；null = 不知道（不猜） */
  income_minor: number | null;
  debt_service_minor: number;
  income_basis: string;
}

export const SYSTEM_CATEGORIES: Category[] = [
  ["cat_housing", "居住"], ["cat_food", "餐饮"], ["cat_transport", "交通"], ["cat_subscription", "订阅"], ["cat_cloud", "云服务"],
  ["cat_software", "软件"], ["cat_shopping", "购物"], ["cat_health", "健康"], ["cat_family", "家庭"], ["cat_other", "其他"],
].map(([category_id, name], i) => ({ category_id: category_id!, name: name!, kind: "expense", is_system: true, sort_order: i + 1, status: "active" }));

interface Spec {
  at: string; // 本地时间 "YYYY-MM-DD HH:mm"
  minor: number;
  merchant: string;
  category: string; // "" = 未归类
  account: string;
  source: string;
  status: "confirmed" | "pending" | "excluded";
  reason?: string;
}

const H = 3600_000;
const iso = (t: number) => new Date(t + 8 * H).toISOString().slice(0, 19) + "+08:00";
const local = (at: string) => Date.parse(`${at.replace(" ", "T")}:00+08:00`);

function build(key: Dataset["key"], specs: Spec[]): LedgerEntry[] {
  const rows = specs.map((s, i) => {
    const t = local(s.at);
    const id = String(i + 1).padStart(4, "0");
    const e: LedgerEntry = {
      entry_id: `led_${key}_${id}`, occurred_at: iso(t), business_date: s.at.slice(0, 10), amount_minor: s.minor, currency: "CNY", direction: "expense",
      account_id: s.account, category_id: s.category || null, merchant_name: s.merchant, note: null, status: s.status,
      pending_reason: s.status === "pending" ? (s.reason ?? null) : null, confirmed_at: s.status === "confirmed" ? iso(t + 26 * H) : null,
      excluded_reason: s.status === "excluded" ? (s.reason ?? null) : null, dedupe_key: `${s.source}|${s.minor}|${s.at.slice(0, 10)}|${s.merchant}`,
      import_batch_id: `imp_${s.source}_01`, lineage_id: `lin_${key}_${id}`, external_ref: null, revision: 1, source_refs: [s.source],
    };
    return { t, e };
  });
  return rows.sort((a, b) => a.t - b.t).map((r) => r.e); // Array.prototype.sort 是稳定排序，与 Go 的 SliceStable 一致
}

const real: Dataset = {
  key: "real", label: "真实快照", description: "2026-11-20 导入的 4 条腾讯云账单；上月没有任何已确认记录",
  as_of: "2026-11-21T15:00:00+08:00", categories: SYSTEM_CATEGORIES, income_minor: null, debt_service_minor: 0, income_basis: "没有工资类入账记录",
  accounts: { acct_cloud: { account_id: "acct_cloud", name: "腾讯云账户", account_type: "service", institution: "腾讯云", currency: "CNY", status: "active", source_id: "src_csv_import" } },
  sources: [{ source_id: "src_csv_import", name: "CSV 导入", source_type: "csv", last_success_at: "2026-11-20T15:00:00+08:00", coverage_start: "2026-11-01", coverage_end: "2026-11-21", status: "active" }],
  entries: build("real", [
    { at: "2026-11-01 10:12", minor: 108800, merchant: "腾讯云", category: "", account: "acct_cloud", source: "src_csv_import", status: "confirmed" },
    { at: "2026-11-03 09:30", minor: 8800, merchant: "腾讯云", category: "", account: "acct_cloud", source: "src_csv_import", status: "confirmed" },
    { at: "2026-11-05 14:05", minor: 2150, merchant: "腾讯云", category: "", account: "acct_cloud", source: "src_csv_import", status: "confirmed" },
    { at: "2026-11-05 14:06", minor: 2150, merchant: "腾讯云", category: "", account: "acct_cloud", source: "src_csv_import", status: "pending", reason: "source_conflict" },
  ]),
};

/** 与 Go 版同一个 64 位 LCG（BigInt 精确回绕），所以两边生成的演示账本逐条相同。 */
class Rng {
  private s: bigint;
  constructor(seed: number) {
    this.s = BigInt(seed);
  }
  next(): bigint {
    this.s = (this.s * 6364136223846793005n + 1442695040888963407n) & 0xffffffffffffffffn;
    return this.s >> 33n;
  }
  f(): number {
    return Number(this.next() % 1_000_000n) / 1_000_000;
  }
  between(lo: number, hi: number): number {
    return hi <= lo ? lo : lo + Number(this.next() % BigInt(hi - lo + 1));
  }
}

function buildDemo(): Dataset {
  const srcOf: Record<string, string> = { acct_cmb_debit: "src_cmb", acct_cmb_card: "src_cmb", acct_alipay: "src_alipay", acct_wechat: "src_wechat" };
  const monthly: [string, string, string, number, number, number][] = [
    ["自如", "cat_housing", "acct_cmb_debit", 5, 380000, 380000], ["国家电网", "cat_housing", "acct_alipay", 15, 12000, 26000],
    ["中国移动", "cat_subscription", "acct_alipay", 1, 8800, 8800], ["Netflix", "cat_subscription", "acct_cmb_card", 12, 6800, 6800],
    ["Spotify", "cat_subscription", "acct_cmb_card", 18, 2200, 2200], ["iCloud", "cat_subscription", "acct_cmb_card", 20, 2100, 2100],
    ["爱奇艺", "cat_subscription", "acct_alipay", 8, 3000, 3000], ["哔哩哔哩", "cat_subscription", "acct_alipay", 22, 2500, 2500],
    ["网易云音乐", "cat_subscription", "acct_alipay", 3, 1500, 1500], ["百度网盘", "cat_subscription", "acct_alipay", 11, 2500, 2500],
    ["Keep", "cat_health", "acct_wechat", 9, 2500, 2500], ["Adobe", "cat_software", "acct_cmb_card", 26, 8800, 8800], ["阿里云", "cat_cloud", "acct_alipay", 2, 9900, 9900],
  ];
  const often: [string, string, string, number, number, number][] = [
    ["盒马", "cat_food", "acct_alipay", 2.4, 6000, 18000], ["美团外卖", "cat_food", "acct_wechat", 3.0, 2800, 5500], ["星巴克", "cat_food", "acct_wechat", 1.6, 3000, 4500],
    ["麦当劳", "cat_food", "acct_wechat", 0.5, 3200, 6200], ["滴滴出行", "cat_transport", "acct_wechat", 2.6, 1600, 4800], ["京东", "cat_shopping", "acct_cmb_card", 0.5, 8000, 90000],
    ["淘宝", "cat_shopping", "acct_alipay", 0.5, 4000, 40000], ["拼多多", "cat_shopping", "acct_wechat", 0.3, 2000, 15000], ["抖音商城", "cat_shopping", "acct_wechat", 0.2, 3000, 20000],
    ["山姆会员商店", "cat_food", "acct_cmb_card", 0.45, 30000, 60000], ["Apple", "cat_software", "acct_cmb_card", 0.3, 600, 3000], ["美团", "cat_food", "acct_wechat", 0.3, 5000, 15000],
  ];
  const asOf = Date.parse("2026-11-21T15:00:00+08:00");
  const wechatEnd = Date.parse("2026-11-18T23:59:00+08:00");
  const r = new Rng(20261121);
  const specs: Spec[] = [];
  for (let day = Date.parse("2026-05-01T00:00:00+08:00"); day < asOf; day += 24 * H) {
    const date = new Date(day + 8 * H).toISOString().slice(0, 10);
    const dom = Number(date.slice(8));
    for (const [merchant, category, account, d, lo, hi] of monthly) {
      if (dom === d) specs.push({ at: `${date} 09:00`, minor: r.between(lo, hi), merchant, category, account, source: srcOf[account]!, status: "confirmed" });
    }
    for (const [merchant, category, account, perWeek, lo, hi] of often) {
      // 先掷骰再判断（与 Go 版求值顺序一致）；微信账单只覆盖到 11-18，之后没有导入。
      if (r.f() < perWeek / 7 && !(account === "acct_wechat" && day > wechatEnd)) {
        const hh = 8 + r.between(0, 13);
        const mm = r.between(0, 59);
        const minor = Math.trunc(r.between(lo, hi) / 10) * 10;
        specs.push({ at: `${date} ${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`, minor, merchant, category, account, source: srcOf[account]!, status: "confirmed" });
      }
    }
  }
  specs.push(
    { at: "2026-06-18 20:15", minor: 199900, merchant: "小米", category: "cat_shopping", account: "acct_cmb_card", source: "src_cmb", status: "confirmed" },
    { at: "2026-07-12 10:00", minor: 8900, merchant: "WPS", category: "cat_software", account: "acct_alipay", source: "src_alipay", status: "confirmed" },
    { at: "2026-11-01 10:12", minor: 108800, merchant: "腾讯云", category: "cat_cloud", account: "acct_cmb_card", source: "src_cmb", status: "confirmed" },
    { at: "2026-11-03 09:30", minor: 8800, merchant: "腾讯云", category: "cat_cloud", account: "acct_cmb_card", source: "src_cmb", status: "confirmed" },
    { at: "2026-11-05 14:05", minor: 2150, merchant: "腾讯云", category: "cat_cloud", account: "acct_cmb_card", source: "src_cmb", status: "confirmed" },
    { at: "2026-11-05 14:06", minor: 2150, merchant: "腾讯云", category: "", account: "acct_alipay", source: "src_alipay", status: "pending", reason: "duplicate_candidate" },
    { at: "2026-11-16 19:40", minor: 45900, merchant: "京东", category: "cat_shopping", account: "acct_cmb_card", source: "src_cmb", status: "pending", reason: "missing_evidence" },
    { at: "2026-11-19 23:05", minor: 3640, merchant: "滴滴出行", category: "", account: "acct_wechat", source: "src_wechat", status: "pending", reason: "amount_inferred" },
    { at: "2026-11-10 12:31", minor: 4200, merchant: "美团外卖", category: "cat_food", account: "acct_wechat", source: "src_wechat", status: "excluded", reason: "duplicate" },
    { at: "2026-11-14 16:20", minor: 12800, merchant: "未知商户 POS 6021", category: "", account: "acct_cmb_card", source: "src_cmb", status: "confirmed" },
  );
  const acct = (account_id: string, name: string, account_type: string, institution: string, source_id: string): Account => ({ account_id, name, account_type, institution, currency: "CNY", status: "active", source_id });
  return {
    key: "demo", label: "演示数据", description: "按 v10 演示画像生成的半年账本：月均支出约 ¥9,600（含房租），用来演示可比月份与完整图表",
    as_of: "2026-11-21T15:00:00+08:00", categories: SYSTEM_CATEGORIES, income_minor: 2400000, debt_service_minor: 131079,
    income_basis: "演示画像：近 6 个完整月工资入账均值 ¥24,000，减月供 ¥1,310.79",
    accounts: {
      acct_cmb_debit: acct("acct_cmb_debit", "招商银行储蓄卡", "bank", "招商银行", "src_cmb"),
      acct_cmb_card: acct("acct_cmb_card", "招商银行信用卡", "card", "招商银行", "src_cmb"),
      acct_alipay: acct("acct_alipay", "支付宝", "wallet", "支付宝", "src_alipay"),
      acct_wechat: acct("acct_wechat", "微信支付", "wallet", "微信", "src_wechat"),
    },
    sources: [
      { source_id: "src_cmb", name: "招商银行账单", source_type: "csv", last_success_at: "2026-11-21T08:00:00+08:00", coverage_start: "2026-05-01", coverage_end: "2026-11-21", status: "active" },
      { source_id: "src_alipay", name: "支付宝账单", source_type: "csv", last_success_at: "2026-11-21T08:00:00+08:00", coverage_start: "2026-05-01", coverage_end: "2026-11-21", status: "active" },
      { source_id: "src_wechat", name: "微信账单", source_type: "csv", last_success_at: "2026-11-18T22:10:00+08:00", coverage_start: "2026-05-01", coverage_end: "2026-11-18", status: "stale" },
    ],
    entries: build("demo", specs),
  };
}

export const DATASETS: Record<Dataset["key"], Dataset> = { real, demo: buildDemo() };
