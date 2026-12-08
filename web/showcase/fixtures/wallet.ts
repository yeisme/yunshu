import type { WalletCard } from "@/lib/derive/wallet";
import type { EntityAppearance } from "@/mygo";

function card(
  id: string,
  name: string,
  institution: string,
  accountType: string,
  minor: number,
  last4: string | null = null,
  network: string | null = null,
): WalletCard {
  return {
    account: {
      account_id: id,
      name,
      institution,
      account_type: accountType,
      currency: "CNY",
      last4,
      card_network: network,
      status: "active",
      source_id: null,
      opened_on: null,
      closed_on: null,
      revision: 1,
      updated_at: null,
    },
    balanceMinor: minor,
    missingFx: false,
    missingValuation: false,
    stale: false,
    staleDays: null,
    foreignValues: [],
    statements: [],
    assets: [
      {
        asset_id: id + "-balance",
        account_id: id,
        name: name + "余额",
        asset_class: "cash",
        liquidity: "T+0",
        market_value_minor: minor,
        cost_minor: null,
        valuation_source: "statement",
        valuation_at: "2026-11-30",
        stale_after_days: 30,
        stale_days: 0,
        valuation_status: "observed",
        goal_id: null,
        auto_inflow_minor: null,
        currency: "CNY",
      },
    ],
  };
}
const credit = card("credit", "招商银行全币种信用卡", "招商银行", "card", 32000, "3286", "visa");
credit.assets[0]!.name = "信用卡溢缴款";
credit.statements.push({
  liability_id: "nov-statement",
  name: "十一月账单",
  type: "credit_card",
  link_status: "linked",
  balance_minor: 298450,
  billed_minor: 218450,
  unbilled_minor: 80000,
  unbilled_known: true,
  short_term_minor: null,
  annual_rate: null,
  apr: null,
  installment: null,
  due_on: "2026-12-18",
  note: "",
  currency: "CNY",
});
const fx = card("fx", "招行港股 / 美元账户", "招商银行香港", "investment", 1762500, "6172");
Object.assign(fx.assets[0]!, {
  name: "证券账户美元结余",
  currency: "USD",
  original_value_minor: 250000,
  fx_rate_num: 705,
  fx_rate_den: 100,
});
fx.foreignValues.push({
  assetId: fx.assets[0]!.asset_id,
  currency: "USD",
  originalMinor: 250000,
  converted: true,
  snapshotDate: "2026-11-30",
});
export const wallet = [
  credit,
  card("icbc", "工商银行储蓄卡", "中国工商银行", "bank", 4862080, "0915", "unionpay"),
  fx,
  card("wechat", "微信零钱通", "微信支付", "wallet", 486025),
  card("alipay", "支付宝余额宝", "支付宝", "wallet", 1025682),
];
export const appearances = new Map<string, EntityAppearance>(
  wallet.map(({ account }, i) => [
    account.account_id,
    {
      appearance_id: account.account_id,
      entity_type: "account",
      entity_id: account.account_id,
      icon_mode: "auto",
      icon_value: "",
      card_style: ["obsidian", "crimson", "champagne", "emerald", "auto"][i]!,
      updated_at: "",
    },
  ]),
);
