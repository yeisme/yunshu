import { parseQuickEntryLocal } from "@/components/yunshu/entry/NLPQuickEntryBar";

type Handler = (args: unknown[]) => unknown;

/**
 * v2.0.0 浏览器预览垫片（M2 + M3 全量交互支持）：
 * - 在 `bun run dev:web` / 4173 预览 / CDP 审计时提供真实可交互的账户余额联动、成对转账、
 *   信用卡账单与一键还款、订阅一键扣款、月度现金流瀑布、投资持仓交易与行情刷新、拆分/标签与 AI 配置状态。
 */
export function createPreviewV2Handlers(): Record<string, Handler> {
  let seq = 1;
  const accountBalances: Array<{
    account_id: string;
    name: string;
    account_type: string;
    institution: string | null;
    currency: string;
    last4: string | null;
    card_network: string | null;
    status: string;
    balance_mode: string;
    include_in_net_worth: boolean;
    opening_balance_minor: number | null;
    opening_balance_date: string | null;
    anchor_balance_minor: number | null;
    anchor_date: string | null;
    anchor_source: string;
    ledger_delta_minor: number;
    computed_balance_minor: number | null;
    credit_limit_minor: number | null;
    statement_day: number | null;
    due_day: number | null;
    billed_minor: number | null;
    unbilled_minor: number | null;
    available_credit_minor: number | null;
    days_until_due: number | null;
  }> = [
    {
      account_id: "acct_cmb_debit",
      name: "招行一卡通",
      account_type: "bank",
      institution: "招商银行",
      currency: "CNY",
      last4: "6288",
      card_network: "unionpay",
      status: "active",
      balance_mode: "computed_from_ledger",
      include_in_net_worth: true,
      opening_balance_minor: 5200000,
      opening_balance_date: "2026-11-01",
      anchor_balance_minor: 5200000,
      anchor_date: "2026-11-01",
      anchor_source: "snapshot",
      ledger_delta_minor: 685000,
      computed_balance_minor: 5885000,
      credit_limit_minor: null,
      statement_day: null,
      due_day: null,
      billed_minor: null,
      unbilled_minor: null,
      available_credit_minor: null,
      days_until_due: null,
    },
    {
      account_id: "acct_wechat",
      name: "微信零钱",
      account_type: "wallet",
      institution: "微信支付",
      currency: "CNY",
      last4: null,
      card_network: null,
      status: "active",
      balance_mode: "computed_from_ledger",
      include_in_net_worth: true,
      opening_balance_minor: 480000,
      opening_balance_date: "2026-11-01",
      anchor_balance_minor: 480000,
      anchor_date: "2026-11-01",
      anchor_source: "opening",
      ledger_delta_minor: -124500,
      computed_balance_minor: 355500,
      credit_limit_minor: null,
      statement_day: null,
      due_day: null,
      billed_minor: null,
      unbilled_minor: null,
      available_credit_minor: null,
      days_until_due: null,
    },
    {
      account_id: "acct_alipay",
      name: "支付宝余额宝",
      account_type: "wallet",
      institution: "支付宝",
      currency: "CNY",
      last4: null,
      card_network: null,
      status: "active",
      balance_mode: "computed_from_ledger",
      include_in_net_worth: true,
      opening_balance_minor: 1920000,
      opening_balance_date: "2026-11-01",
      anchor_balance_minor: 1920000,
      anchor_date: "2026-11-01",
      anchor_source: "snapshot",
      ledger_delta_minor: -70500,
      computed_balance_minor: 1849500,
      credit_limit_minor: null,
      statement_day: null,
      due_day: null,
      billed_minor: null,
      unbilled_minor: null,
      available_credit_minor: null,
      days_until_due: null,
    },
    {
      account_id: "acct_cmb_credit",
      name: "招行经典白信用卡",
      account_type: "card",
      institution: "招商银行",
      currency: "CNY",
      last4: "9042",
      card_network: "unionpay_visa",
      status: "active",
      balance_mode: "computed_from_ledger",
      include_in_net_worth: true,
      opening_balance_minor: -642000,
      opening_balance_date: "2026-11-01",
      anchor_balance_minor: -642000,
      anchor_date: "2026-11-01",
      anchor_source: "snapshot",
      ledger_delta_minor: -185000,
      computed_balance_minor: -827000,
      credit_limit_minor: 8000000,
      statement_day: 5,
      due_day: 23,
      billed_minor: 642000,
      unbilled_minor: 185000,
      available_credit_minor: 7173000,
      days_until_due: 4,
    },
    {
      account_id: "acct_huatai_sec",
      name: "华泰证券主账户",
      account_type: "investment",
      institution: "华泰证券",
      currency: "CNY",
      last4: "3109",
      card_network: null,
      status: "active",
      balance_mode: "manual",
      include_in_net_worth: true,
      opening_balance_minor: 11640000,
      opening_balance_date: "2026-11-20",
      anchor_balance_minor: 11640000,
      anchor_date: "2026-11-20",
      anchor_source: "snapshot",
      ledger_delta_minor: 0,
      computed_balance_minor: 11640000,
      credit_limit_minor: null,
      statement_day: null,
      due_day: null,
      billed_minor: null,
      unbilled_minor: null,
      available_credit_minor: null,
      days_until_due: null,
    },
  ];

  const transfers: Array<Record<string, unknown>> = [];
  const subChargeLinks: Array<Record<string, unknown>> = [];

  const positions = [
    {
      instrument_id: "ins_510300",
      symbol: "510300.SH",
      market: "CN_A",
      name: "沪深300 ETF",
      asset_class: "equity",
      currency: "CNY",
      shares: "28000",
      avg_cost_minor: 412,
      total_cost_minor: 11536000,
      latest_price_minor: 416,
      market_value_minor: 11648000,
      unrealized_pnl_minor: 112000,
      unrealized_pnl_ratio: 0.0097,
      realized_pnl_minor: 0,
      dividend_total_minor: 185000,
      price_as_of: "2026-11-30",
    },
    {
      instrument_id: "ins_511010",
      symbol: "511010.SH",
      market: "CN_A",
      name: "国债 ETF",
      asset_class: "fixed_income",
      currency: "CNY",
      shares: "600",
      avg_cost_minor: 13520,
      total_cost_minor: 8112000,
      latest_price_minor: 13680,
      market_value_minor: 8208000,
      unrealized_pnl_minor: 96000,
      unrealized_pnl_ratio: 0.0118,
      realized_pnl_minor: 0,
      dividend_total_minor: 62000,
      price_as_of: "2026-11-30",
    },
    {
      instrument_id: "ins_qqq",
      symbol: "QQQ",
      market: "US",
      name: "Invesco QQQ Trust",
      asset_class: "equity",
      currency: "USD",
      shares: "25",
      avg_cost_minor: 48200,
      total_cost_minor: 1205000,
      latest_price_minor: 51240,
      market_value_minor: 1281000,
      unrealized_pnl_minor: 76000,
      unrealized_pnl_ratio: 0.0631,
      realized_pnl_minor: 0,
      dividend_total_minor: 8200,
      price_as_of: "2026-11-30",
    },
  ];

  const tags: Array<{ tag_id: string; name: string; color_token: string; archived_at: string | null }> = [
    { tag_id: "tag_dining", name: "聚餐", color_token: "amber", archived_at: null },
    { tag_id: "tag_travel", name: "旅行", color_token: "blue", archived_at: null },
    { tag_id: "tag_reimburse", name: "可报销", color_token: "green", archived_at: null },
  ];
  const entrySplits = new Map<string, Array<Record<string, unknown>>>();
  const entryTags = new Map<string, string[]>();

  const aiConfig = {
    enabled: false,
    provider: "none" as "none" | "ollama" | "openai_compatible",
    base_url: "http://127.0.0.1:11434",
    model: "qwen2.5:7b",
    has_api_key: false,
  };

  const buildAccountSummary = () => {
    let assetsMinor = 0;
    let liabMinor = 0;
    let unknownCount = 0;
    for (const a of accountBalances) {
      if (a.computed_balance_minor == null) {
        unknownCount++;
      } else if (a.computed_balance_minor >= 0) {
        assetsMinor += a.computed_balance_minor;
      } else {
        liabMinor += Math.abs(a.computed_balance_minor);
      }
    }
    return {
      items: accountBalances.map((a) => ({ ...a })),
      total_assets_minor: assetsMinor,
      total_liabilities_minor: liabMinor,
      net_worth_minor: assetsMinor - liabMinor,
      unknown_balance_count: unknownCount,
    };
  };

  return {
    "Accounts.ListAccountBalances": () => buildAccountSummary(),
    "Accounts.ReconcileBalance": ([rawReq]) => {
      const req = (rawReq ?? {}) as Record<string, unknown>;
      const id = String(req.account_id ?? "");
      const actual = Number(req.actual_balance_minor ?? 0);
      const found = accountBalances.find((a) => a.account_id === id);
      if (found) {
        found.anchor_balance_minor = actual;
        found.anchor_source = "snapshot";
        found.ledger_delta_minor = 0;
        found.computed_balance_minor = actual;
      }
      return {
        snapshot_id: `abs_prev_${++seq}`,
        account: found ? { ...found } : null,
      };
    },
    "Accounts.CreateUnifiedAccount": ([rawReq]) => {
      const req = (rawReq ?? {}) as Record<string, unknown>;
      const id = `acct_prev_${++seq}`;
      const isCredit = req.kind === "credit_debt";
      const opening =
        typeof req.opening_balance_minor === "number"
          ? isCredit
            ? -Math.abs(req.opening_balance_minor)
            : req.opening_balance_minor
          : null;
      const item = {
        account_id: id,
        name: String(req.name ?? "新账户"),
        account_type: String(req.account_type ?? (isCredit ? "card" : "bank")),
        institution: req.institution ? String(req.institution) : null,
        currency: String(req.currency ?? "CNY"),
        last4: req.last4 ? String(req.last4) : null,
        card_network: null,
        status: "active",
        balance_mode: String(req.balance_mode ?? "computed_from_ledger"),
        include_in_net_worth: true,
        opening_balance_minor: opening,
        opening_balance_date: String(req.opening_balance_date ?? "2026-11-30"),
        anchor_balance_minor: opening,
        anchor_date: String(req.opening_balance_date ?? "2026-11-30"),
        anchor_source: opening != null ? "opening" : "none",
        ledger_delta_minor: 0,
        computed_balance_minor: opening,
        credit_limit_minor: typeof req.credit_limit_minor === "number" ? req.credit_limit_minor : null,
        statement_day: typeof req.statement_day === "number" ? req.statement_day : null,
        due_day: typeof req.due_day === "number" ? req.due_day : null,
        billed_minor: isCredit && opening != null ? Math.abs(opening) : null,
        unbilled_minor: isCredit ? 0 : null,
        available_credit_minor: null,
        days_until_due: isCredit ? 12 : null,
      };
      accountBalances.push(item);
      return { account_id: id, account: item };
    },
    "Transfers.CreateTransfer": ([rawReq]) => {
      const req = (rawReq ?? {}) as Record<string, unknown>;
      const fromId = String(req.from_account_id ?? "");
      const toId = String(req.to_account_id ?? "");
      const amt = Number(req.amount_minor ?? 0);
      const toAmt = typeof req.to_amount_minor === "number" ? req.to_amount_minor : amt;
      const from = accountBalances.find((a) => a.account_id === fromId);
      const to = accountBalances.find((a) => a.account_id === toId);
      if (from && from.computed_balance_minor != null) {
        from.computed_balance_minor -= amt;
        from.ledger_delta_minor -= amt;
      }
      if (to && to.computed_balance_minor != null) {
        to.computed_balance_minor += toAmt;
        to.ledger_delta_minor += toAmt;
        if (to.billed_minor != null) {
          to.billed_minor = Math.max(0, to.billed_minor - toAmt);
        }
      }
      const rec = {
        transfer_group_id: `tfr_prev_${++seq}`,
        from_account_id: fromId,
        to_account_id: toId,
        amount_minor: amt,
        currency: String(req.currency ?? "CNY"),
        business_date: String(req.business_date ?? "2026-11-30"),
      };
      transfers.unshift(rec);
      return rec;
    },
    "Transfers.ListTransfers": () => ({ items: transfers, total: transfers.length }),
    "Subscriptions.BookCharge": ([rawReq]) => {
      const req = (rawReq ?? {}) as Record<string, unknown>;
      const acct = accountBalances.find((a) => a.account_id === String(req.account_id ?? ""));
      const amt = Number(req.amount_minor ?? 0);
      if (acct && acct.computed_balance_minor != null) {
        acct.computed_balance_minor -= amt;
      }
      const link = {
        link_id: `scl_prev_${++seq}`,
        subscription_id: String(req.subscription_id ?? ""),
        billing_cycle_key: String(req.billing_cycle_key ?? "2026-11"),
        entry_id: `ent_prev_sub_${seq}`,
        booked_amount_minor: amt,
        currency: String(req.currency ?? "CNY"),
        booked_at: new Date().toISOString(),
      };
      subChargeLinks.unshift(link);
      return link;
    },
    "Subscriptions.ListChargeLinks": ([subId]) =>
      subChargeLinks.filter((l) => !subId || l.subscription_id === subId),
    "Cashflow.MonthlyCenter": ([month]) => ({
      month: String(month || "2026-11"),
      currency: "CNY",
      income_minor: 2450000,
      fixed_expense_minor: 368000,
      discretionary_expense_minor: 384471,
      total_expense_minor: 752471,
      net_savings_minor: 1697529,
      savings_rate: 1697529 / 2450000,
      anomalies: [
        {
          category_id: "cat_dining",
          category_name: "餐饮聚会",
          current_minor: 214000,
          rolling_avg_minor: 152000,
          deviation_ratio: 0.408,
        },
      ],
    }),
    "Investments.Portfolio": () => {
      const cnyPositions = positions.filter((p) => p.currency === "CNY");
      const totalVal = cnyPositions.reduce((s, p) => s + p.market_value_minor, 0);
      const totalCost = cnyPositions.reduce((s, p) => s + p.total_cost_minor, 0);
      const totalDiv = cnyPositions.reduce((s, p) => s + p.dividend_total_minor, 0);
      return {
        positions: positions.map((p) => ({ ...p })),
        total_market_value_minor: totalVal,
        total_cost_minor: totalCost,
        total_unrealized_pnl_minor: totalVal - totalCost,
        total_dividend_minor: totalDiv,
      };
    },
    "Investments.RecordTrade": ([rawReq]) => {
      const req = (rawReq ?? {}) as Record<string, unknown>;
      const pos = positions.find((p) => p.instrument_id === String(req.instrument_id ?? ""));
      const amt = Number(req.amount_minor ?? 0);
      if (pos) {
        if (req.trade_type === "buy") {
          pos.total_cost_minor += amt;
          pos.market_value_minor += amt;
          pos.shares = String(Number(pos.shares) + Number(req.quantity_decimal ?? 0));
        } else if (req.trade_type === "sell") {
          pos.market_value_minor = Math.max(0, pos.market_value_minor - amt);
          pos.shares = String(Math.max(0, Number(pos.shares) - Number(req.quantity_decimal ?? 0)));
        } else if (req.trade_type === "dividend") {
          pos.dividend_total_minor += amt;
        }
        pos.unrealized_pnl_minor = pos.market_value_minor - pos.total_cost_minor;
      }
      return { trade_id: `trd_prev_${++seq}` };
    },
    "Investments.RefreshQuotes": () => ({ updated: positions.length, failed: 0 }),
    "QuickEntry.ParseText": ([rawReq]) => {
      const req = (rawReq ?? {}) as Record<string, unknown>;
      return parseQuickEntryLocal(String(req.text ?? ""), "2026-11-30");
    },
    "QuickEntry.GetAIConfig": () => ({ ...aiConfig }),
    "QuickEntry.SaveAIConfig": ([rawReq]) => {
      const req = (rawReq ?? {}) as Record<string, unknown>;
      aiConfig.enabled = Boolean(req.enabled);
      aiConfig.provider = (req.provider as typeof aiConfig.provider) ?? "none";
      if (req.base_url) aiConfig.base_url = String(req.base_url);
      if (req.model) aiConfig.model = String(req.model);
      if (req.api_key) aiConfig.has_api_key = true;
      return { ...aiConfig };
    },
    "Tags.ListTags": () => tags.map((t) => ({ ...t })),
    "Tags.UpsertTag": ([rawReq]) => {
      const req = (rawReq ?? {}) as Record<string, unknown>;
      const name = String(req.name ?? "").trim();
      const existing = tags.find((t) => t.name === name);
      if (existing) return existing;
      const created = {
        tag_id: `tag_prev_${++seq}`,
        name,
        color_token: String(req.color_token ?? "blue"),
        archived_at: null,
      };
      tags.push(created);
      return created;
    },
    "Tags.SetEntryTags": ([entryId, tagIds]) => {
      const ids = Array.isArray(tagIds) ? tagIds.map(String) : [];
      entryTags.set(String(entryId), ids);
      return tags.filter((t) => ids.includes(t.tag_id));
    },
    "Ledger.ListEntrySplits": ([entryId]) => entrySplits.get(String(entryId)) ?? [],
    "Ledger.SaveEntrySplits": ([entryId, rawReq]) => {
      const req = (rawReq ?? {}) as { splits?: Array<Record<string, unknown>> };
      const list = (req.splits ?? []).map((s, idx) => ({
        split_id: `spl_prev_${++seq}_${idx}`,
        ...s,
      }));
      entrySplits.set(String(entryId), list);
      return { splits: list };
    },
  };
}
