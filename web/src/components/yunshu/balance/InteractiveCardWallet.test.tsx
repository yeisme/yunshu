import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CARD_STYLE_OPTIONS } from "@/lib/appearance-service";
import type { WalletCard } from "@/lib/derive/wallet";
import { PrivacyProvider } from "@/lib/privacy";
import { ThemeProvider } from "@/lib/theme";
import type { EntityAppearance } from "@/mygo";
import { InteractiveCardWallet, resolveNextWalletCardId } from "./InteractiveCardWallet";

const account: WalletCard["account"] = { account_id: "acct", name: "外币信用卡", account_type: "card", institution: "招商银行", currency: "USD",
  last4: "1234", card_network: "visa", status: "active", source_id: null, opened_on: null, closed_on: null, revision: 1, updated_at: null };
const empty: WalletCard = { account, assets: [], balanceMinor: null, foreignValues: [], missingFx: false, missingValuation: false,
  stale: false, staleDays: null, statements: [] };
const valued: WalletCard = { ...empty, balanceMinor: 7654, stale: true, staleDays: 8, missingFx: true,
  assets: [{ asset_id: "usd", name: "外币资产", asset_class: "cash", liquidity: "T+0", market_value_minor: 7654, cost_minor: null,
    valuation_source: "statement", valuation_at: "2026-11-30", stale_after_days: 5, stale_days: 8, valuation_status: "stale",
    goal_id: null, auto_inflow_minor: null, currency: "USD", original_value_minor: 1045 }],
  foreignValues: [{ assetId: "usd", currency: "USD", originalMinor: 1045, converted: true, snapshotDate: "2026-12-01" }],
  statements: [{ liability_id: "cc", name: "日元账单", type: "credit_card", link_status: "linked", balance_minor: null,
    billed_minor: 56789, unbilled_minor: 9999, unbilled_known: false, short_term_minor: null, annual_rate: null,
    apr: null, installment: null, due_on: "2026-12-10", note: "", currency: "JPY" }] };

function wallet(cards: WalletCard[], appearances = new Map<string, EntityAppearance>()) {
  return renderToStaticMarkup(<ThemeProvider><PrivacyProvider>
    <InteractiveCardWallet cards={cards} appearances={appearances} onViewAsset={() => {}} />
  </PrivacyProvider></ThemeProvider>);
}

test("collapsed enamel faces use native buttons, account identity, and the real original-currency statement", () => {
  const html = wallet([valued, { ...empty, account: { ...account, account_id: "no-link", institution: null, name: "备用金" } }]);
  for (const part of ['aria-expanded="false"', 'data-testid="wallet-card-acct"', 'data-enamel="brand"', '--brand-h:', 'data-enamel="obsidian"',
    '--n:2', '--i:1', 'ys-wallet-print', 'ys-enamel-muted', '未关联资产，暂无余额', '¥76.54', 'USD 10.45', '汇率快照 12-01',
    '部分资产缺汇率，未计入', '估值过期 8 天', '缺汇率快照', 'JPY 56,789', '12-10 到期', '未出账', '•••• 1234', 'Visa']) expect(html.includes(part)).toBe(true);
  expect(html.includes('9,999')).toBe(false);
  expect(html.includes('data-slot="card"')).toBe(false);
  expect(html.match(/<button /g)?.length).toBe(2);
  expect(html.split('</button>').every((part) => (part.match(/<button /g)?.length ?? 0) <= 1)).toBe(true);
});

test("all persisted enamel choices use registered swatches, including legacy crimson", () => {
  for (const { id, swatchClass } of CARD_STYLE_OPTIONS) {
    const saved: EntityAppearance = { appearance_id: "style", entity_type: "account", entity_id: "acct", icon_mode: "none", icon_value: "", card_style: id, updated_at: "" };
    const finish = id === "crimson" ? "cinnabar" : id;
    expect(swatchClass).toBe("ys-swatch-" + finish);
    expect(wallet([empty], new Map([["acct", saved]])).includes('data-enamel="' + (id === "auto" ? "brand" : finish) + '"')).toBe(true);
  }
});

test("mask covers converted balances, original amounts, statement amounts and card digits", () => {
  const g = globalThis as Record<string, unknown>;
  const previous = g.window;
  try {
    g.window = { matchMedia: () => ({ matches: false }), localStorage: { getItem: (key: string) => key === "yunshu:privacy-mask" ? "1" : null } };
    const html = wallet([valued]);
    expect(html.includes('data-privacy-masked="true"')).toBe(true);
    for (const part of ['76.54', '10.45', '56,789', '1234']) expect(html.includes(part)).toBe(false);
  } finally {
    if (previous === undefined) delete g.window;
    else g.window = previous;
  }
});

test("keyboard traversal resolves ArrowDown, ArrowUp, Home, End, Escape and renders accessible live status", () => {
  const cards: WalletCard[] = [
    valued,
    { ...empty, account: { ...account, account_id: "acct-2", name: "备用金" } },
    { ...empty, account: { ...account, account_id: "acct-3", name: "零钱通" } },
  ];
  expect(resolveNextWalletCardId(cards, null, "ArrowDown")).toBe("acct");
  expect(resolveNextWalletCardId(cards, "acct", "ArrowDown")).toBe("acct-2");
  expect(resolveNextWalletCardId(cards, "acct-3", "ArrowDown")).toBe("acct-3");

  expect(resolveNextWalletCardId(cards, null, "ArrowUp")).toBe("acct-3");
  expect(resolveNextWalletCardId(cards, "acct-2", "ArrowUp")).toBe("acct");
  expect(resolveNextWalletCardId(cards, "acct", "ArrowUp")).toBe("acct");

  expect(resolveNextWalletCardId(cards, "acct-2", "Home")).toBe("acct");
  expect(resolveNextWalletCardId(cards, "acct-2", "End")).toBe("acct-3");
  expect(resolveNextWalletCardId(cards, "acct-2", "Escape")).toBe(null);
  expect(resolveNextWalletCardId(cards, null, "Escape")).toBe(undefined);
  expect(resolveNextWalletCardId(cards, "acct-2", "Tab")).toBe(undefined);
  expect(resolveNextWalletCardId([], null, "ArrowDown")).toBe(undefined);

  expect(wallet([]).includes("暂无启用的账户")).toBe(true);
  const html = wallet(cards);
  expect(html.includes('data-testid="interactive-card-wallet"')).toBe(true);
  expect(html.includes('aria-live="polite"')).toBe(true);
});
