import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PrivacyProvider } from "@/lib/privacy";
import { ThemeProvider } from "@/lib/theme";
import type { EntityAppearance, NetWorthPoint } from "@/mygo";
import type { WalletCard } from "@/lib/derive/wallet";
import { NetWorthChart } from "../charts/NetWorthChart";
import type { SpatialAccountBalanceItem } from "./SpatialAccountsGrid";
import {
  WalletCardDeck,
  buildWalletDeckItems,
  computeCreditUtilization,
  formatDueDateMark,
  formatWalletAnchorSource,
  resolveWalletBalanceSourceLabel,
  resolveWalletCalibrationState,
} from "./WalletCardDeck";

function renderWithProviders(node: ReactNode): string {
  return renderToStaticMarkup(
    <ThemeProvider>
      <PrivacyProvider>{node}</PrivacyProvider>
    </ThemeProvider>,
  );
}

function makeWalletCard(overrides: Partial<WalletCard> = {}): WalletCard {
  return {
    account: {
      account_id: "acct_cmb",
      name: "招商银行储蓄卡",
      account_type: "bank",
      institution: "招商银行",
      currency: "CNY",
      last4: "2381",
      card_network: "unionpay",
      status: "active",
      source_id: null,
      opened_on: null,
      closed_on: null,
      revision: 1,
      updated_at: "2026-12-18T10:00:00Z",
    },
    assets: [],
    balanceMinor: 4862040,
    foreignValues: [],
    missingFx: false,
    missingValuation: false,
    staleDays: null,
    stale: false,
    statements: [],
    ...overrides,
  };
}

// The shared chart theme reads CSS variables synchronously, even during SSR.
function renderChart(chart: ReactNode) {
  const global = globalThis as Record<string, unknown>;
  const { document, getComputedStyle } = global;
  try {
    global.document = { documentElement: {} };
    global.getComputedStyle = () => ({ getPropertyValue: () => "" });
    return renderWithProviders(chart);
  } finally {
    if (document === undefined) delete global.document;
    else global.document = document;
    if (getComputedStyle === undefined) delete global.getComputedStyle;
    else global.getComputedStyle = getComputedStyle;
  }
}

const baseline: NetWorthPoint = {
  d: "2026-11-30", assets_minor: 8000000, liabilities_minor: 2000000, nw_minor: 6000000,
  cash_minor: 4000000, fixed_minor: 500000, equity_minor: 2000000, locked_minor: 1000000,
  self_use_minor: 500000, flags: [], checkin_ids: ["valuation-1"],
};

describe("net worth baseline", () => {
  test("one snapshot is a compact three-part comparison with basis controls and proof links", () => {
    const html = renderChart(<NetWorthChart points={[baseline]} height={480} />);
    for (const token of [
      'data-testid="networth-baseline"', 'data-ink="compass"', "min-h-0", "首期基准", baseline.d,
      "¥80,000", "¥20,000", "¥60,000", "width:100.00%", "width:25.00%", "width:75.00%",
      "补充更多月末估值后自动绘出趋势曲线", "networth-toggle-exclude-self-use", "networth-toggle-exclude-locked",
      "networth-checkin-marker-2026-11-30",
    ]) expect(html.includes(token)).toBe(true);
    expect(/净值与资产负债堆叠曲线|min-h-\[|480px|networth-window-/.test(html)).toBe(false);
  });

  test("two dates share a scale, keep negative net worth signed and yield to the chart at three", () => {
    const second = { ...baseline, d: "2026-12-31", liabilities_minor: 10000000, nw_minor: -2000000,
      flags: ["缺估值"], checkin_ids: [] };
    const pair = renderChart(<NetWorthChart points={[baseline, second]} />);
    expect(pair.includes('data-ink="scale"')).toBe(true);
    expect(pair.includes("最新估值")).toBe(true);
    expect(pair.includes("估值有缺项")).toBe(true);
    expect(pair.includes("−¥20,000")).toBe(true);
    expect(pair.match(/width:[\d.]+%/g)).toEqual([
      "width:80.00%", "width:20.00%", "width:60.00%", "width:80.00%", "width:100.00%", "width:20.00%",
    ]);
    const full = renderChart(<NetWorthChart points={[baseline, second, { ...baseline, d: "2027-01-31" }]} />);
    expect(full.includes("净值与资产负债堆叠曲线")).toBe(true);
    expect(full.includes("networth-baseline")).toBe(false);
  });

  test("the opening estimate preserves cents on both sides of the balance sheet", () => {
    const point = { ...baseline, assets_minor: 8000003, liabilities_minor: 2000001, nw_minor: 6000002 };
    const html = renderChart(<NetWorthChart points={[point]} />);
    expect(html.includes("¥80,000.03")).toBe(true);
    expect(html.includes("¥20,000.01")).toBe(true);
    expect(html.includes("¥60,000.02")).toBe(true);
  });

  test("empty snapshots stay unavailable while an observed zero does not divide by zero", () => {
    const empty = renderChart(<NetWorthChart points={[]} />);
    expect(empty.includes("暂无月末净值估值快照")).toBe(true);
    expect(empty.includes("首期基准")).toBe(false);
    const zero = renderChart(<NetWorthChart points={[{
      ...baseline, nw_minor: 0, assets_minor: 0, liabilities_minor: 0, cash_minor: 0,
      fixed_minor: 0, equity_minor: 0, locked_minor: 0, self_use_minor: 0, checkin_ids: [],
    }]} />);
    expect(zero.match(/width:0\.00%/g)?.length).toBe(3);
    expect(/NaN|Infinity|无数据/.test(zero)).toBe(false);
  });

  test("masked snapshots and credit backs expose neither monetary values nor relative sizes", () => {
    const global = globalThis as Record<string, unknown>;
    const before = global.window;
    try {
      global.window = {
        matchMedia: () => ({ matches: false }),
        localStorage: { getItem: (key: string) => key === "yunshu:privacy-mask" ? "1" : null },
      };
      const chart = renderChart(<NetWorthChart points={[baseline]} />);
      const other = { ...baseline, nw_minor: -21300, liabilities_minor: 8021300 };
      expect(chart).toBe(renderChart(<NetWorthChart points={[other]} />));
      expect(chart.match(/••••/g)?.length).toBe(3);
      expect(/¥|width:[\d.]+%|networth-checkin-marker/.test(chart)).toBe(false);
      const dense = renderChart(<NetWorthChart points={[
        baseline, { ...other, d: "2026-12-31" }, { ...baseline, d: "2027-01-31" },
      ]} />);
      expect(dense.includes("净值曲线已隐藏")).toBe(true);
      expect(/¥|净值与资产负债堆叠曲线|networth-checkin-marker/.test(dense)).toBe(false);
      const credit = {
        account_id: "credit", account_type: "card", currency: "CNY", name: "信用卡", status: "active",
        last4: "7706", credit_limit_minor: 100000, billed_minor: 12900, unbilled_minor: 3500, computed_balance_minor: -16400,
      };
      const renderCredit = (row: SpatialAccountBalanceItem) => renderWithProviders(
        <WalletCardDeck items={buildWalletDeckItems([], [row])} appearances={new Map()} initialFlipped />,
      );
      const wallet = renderCredit(credit);
      expect(wallet).toBe(renderCredit({
        ...credit, last4: "3456", credit_limit_minor: 200000, billed_minor: 185000,
        unbilled_minor: 7000, computed_balance_minor: -192000,
      }));
      expect(wallet.includes("本期已出账")).toBe(true);
      expect(/¥|7706|wallet-deck-credit-meter/.test(wallet)).toBe(false);
    } finally {
      if (before === undefined) delete global.window;
      else global.window = before;
    }
  });
});

describe("WalletCardDeck helpers & SSR contract", () => {
  test("buildWalletDeckItems merges wallet cards with live credit balances and excludes archived accounts", () => {
    const liveBalances: SpatialAccountBalanceItem[] = [
      {
        account_id: "acct_cc",
        name: "中信悦卡",
        account_type: "card",
        institution: "中信银行",
        currency: "CNY",
        last4: "7706",
        card_network: "visa",
        status: "active",
        computed_balance_minor: -201490,
        credit_limit_minor: 5000000,
        billed_minor: 150000,
        unbilled_minor: 51490,
        statement_day: 18,
        due_day: 5,
        days_until_due: 4,
      },
      {
        account_id: "acct_archived",
        name: "已注销旧卡",
        account_type: "bank",
        currency: "CNY",
        status: "archived",
        computed_balance_minor: 0,
      },
    ];
    const items = buildWalletDeckItems([makeWalletCard()], liveBalances);
    expect(items.length).toBe(2);
    expect(items[0]?.accountId).toBe("acct_cmb");
    expect(items[1]?.accountId).toBe("acct_cc");
    expect(items[1]?.daysUntilDue).toBe(4);
  });

  test("computeCreditUtilization & formatDueDateMark handle credit cards and edge cases", () => {
    const util = computeCreditUtilization({
      accountType: "card",
      balanceMinor: -200000,
      creditLimitMinor: 1000000,
      billedMinor: 150000,
      unbilledMinor: 50000,
    });
    expect(util?.usedMinor).toBe(200000);
    expect(Math.abs((util?.ratio ?? 0) - 0.2) < 1e-6).toBe(true);

    expect(
      computeCreditUtilization({
        accountType: "bank",
        balanceMinor: 500000,
        creditLimitMinor: null,
        billedMinor: null,
        unbilledMinor: null,
      }),
    ).toBe(null);

    expect(formatDueDateMark({ daysUntilDue: 0, dueDay: 5, dueOn: null })).toBe("今日还款");
    expect(formatDueDateMark({ daysUntilDue: 4, dueDay: 5, dueOn: null })).toBe("4 天后还款");
    expect(formatDueDateMark({ daysUntilDue: null, dueDay: null, dueOn: "2027-01-05" })?.includes("01-05")).toBe(true);
    expect(formatDueDateMark({ daysUntilDue: null, dueDay: 12, dueOn: null })).toBe("每月 12 日还款");
  });

  test("renders landscape enamel ObjectDeck with a printed bridge, credit meter, due mark, and porcelain back", () => {
    const ccBalance: SpatialAccountBalanceItem = {
      account_id: "acct_cc",
      name: "中信悦卡",
      account_type: "card",
      institution: "中信银行",
      currency: "CNY",
      last4: "7706",
      card_network: "visa",
      status: "active",
      computed_balance_minor: -201490,
      credit_limit_minor: 5000000,
      billed_minor: 150000,
      unbilled_minor: 51490,
      statement_day: 18,
      due_day: 5,
      days_until_due: 4,
    };
    const items = buildWalletDeckItems([], [ccBalance]);
    const appearances = new Map<string, EntityAppearance>();
    const html = renderWithProviders(
      <WalletCardDeck
        items={items}
        appearances={appearances}
        onRepayCard={() => {}}
        onReconcile={() => {}}
      />,
    );
    for (const token of [
      'data-shape="landscape"',
      "ys-mat-enamel",
      "ys-enamel ys-wallet-print",
      'data-print="bridge"',
      "ys-mat-porcelain",
      'data-back-kind="wallet"',
      "中信悦卡",
      'data-testid="wallet-deck-credit-meter"',
      'data-testid="wallet-deck-due-mark"',
      "4 天后还款",
      'data-testid="wallet-deck-flip-btn"',
      'data-testid="wallet-deck-repay-btn"',
    ]) {
      expect(html.includes(token)).toBe(true);
    }
    expect(html.split("</button>").every((part) => (part.match(/<button\b/g)?.length ?? 0) <= 1)).toBe(true);
    const back = html.split('data-back-kind="wallet"')[1]!.split("</button>")[0]!;
    expect(Array.from(back.matchAll(/data-ink="([^"]+)"/g), match => match[1])).toEqual([
      "bank", "scale", "receipt", "credit", "schedule", "pen", "wait",
    ]);
    expect(back.includes("18 日 / 5 日")).toBe(true);
    expect(back.includes("wallet-calibration-guide")).toBe(true);
    expect(html.includes("ys-wallet-single")).toBe(true);
  });

  test("renders landscape GhostDeck empty state when items is empty", () => {
    const html = renderWithProviders(
      <WalletCardDeck items={[]} appearances={new Map()} onAddAccount={() => {}} />,
    );
    expect(html.includes("ys-ghost-deck")).toBe(true);
    expect(html.includes('data-shape="landscape"')).toBe(true);
    expect(html.includes("银行卡")).toBe(true);
  });

  test("unifies calibration state across uncalibrated, asset-linked, opening-zero, and snapshot cards with zero contradiction", () => {
    expect(formatWalletAnchorSource("none")).toBe(null);
    expect(formatWalletAnchorSource("opening")).toBe("期初余额");
    expect(formatWalletAnchorSource("snapshot")).toBe("对账快照");

    // 1. Uncalibrated (none + null balance, AND none + 0 balance without assets)
    const uncalibratedBalance: SpatialAccountBalanceItem = {
      account_id: "acct_alipay",
      name: "支付宝余额",
      account_type: "ewallet",
      institution: "支付宝",
      currency: "CNY",
      status: "active",
      computed_balance_minor: null,
      anchor_source: "none",
    };
    const uncalItems = buildWalletDeckItems([], [uncalibratedBalance]);
    expect(resolveWalletBalanceSourceLabel(uncalItems[0]!)).toBe("待校准");
    expect(resolveWalletCalibrationState(uncalItems[0]!).calibrated).toBe(false);

    const uncalZeroItems = buildWalletDeckItems([], [
      { ...uncalibratedBalance, account_id: "acct_alipay_zero", computed_balance_minor: 0 },
    ]);
    expect(resolveWalletCalibrationState(uncalZeroItems[0]!).calibrated).toBe(false);
    expect(resolveWalletCalibrationState(uncalZeroItems[0]!).footerLabel.includes("可以对账")).toBe(false);

    const uncalHtml = renderWithProviders(
      <WalletCardDeck items={uncalItems} appearances={new Map()} initialFlipped onReconcile={() => {}} />,
    );
    expect(uncalHtml.includes('data-back-kind="wallet"')).toBe(true);
    expect(uncalHtml.includes("待校准")).toBe(true);
    expect(uncalHtml.includes("按核对日填写真实余额")).toBe(true);
    expect(uncalHtml.includes("锚点校准（none）")).toBe(false);
    expect(uncalHtml.includes("（none）")).toBe(false);
    expect(uncalHtml.includes("可以对账")).toBe(false);
    expect(uncalHtml.includes("¥0")).toBe(false);
    const readOnly = renderWithProviders(<WalletCardDeck items={uncalItems} appearances={new Map()} initialFlipped />);
    expect(readOnly.includes("按核对日填写真实余额")).toBe(true);
    expect(readOnly.includes("点「校准余额」")).toBe(false);

    // 2. Asset-linked card even when anchor_source is "none" -> calibrated via linked valuation, never self-contradicts
    const assetLinkedCard = makeWalletCard({
      assets: [
        {
          asset_id: "ast_cash_1",
          name: "招行活期存款",
          asset_class: "cash",
          asset_type: "cash",
          liquidity: "T+0",
          currency: "CNY",
          market_value_minor: 4862040,
          cost_minor: null,
          valuation_source: "manual",
          valuation_status: "observed",
          valuation_at: "2026-11-30",
          stale_days: 0,
          stale_after_days: null,
          goal_id: null,
          auto_inflow_minor: null,
        },
      ],
    });
    const linkedItems = buildWalletDeckItems(
      [assetLinkedCard],
      [
        {
          account_id: "acct_cmb",
          name: "招商银行储蓄卡",
          account_type: "bank",
          institution: "招商银行",
          currency: "CNY",
          status: "active",
          computed_balance_minor: 4862040,
          anchor_source: "none",
        },
      ],
    );
    expect(resolveWalletCalibrationState(linkedItems[0]!).kind).toBe("asset_linked");
    const linkedHtml = renderWithProviders(
      <WalletCardDeck items={linkedItems} appearances={new Map()} initialFlipped onReconcile={() => {}} />,
    );
    expect(linkedHtml.includes("关联 1 项估值资产")).toBe(true);
    expect(linkedHtml.includes("关联估值 · 可以对账")).toBe(true);
    expect(linkedHtml.includes("待校准")).toBe(false);
    expect(linkedHtml.includes('data-ink="verified"')).toBe(true);
    expect(linkedHtml.includes('data-ink="clock"')).toBe(true);
    expect(linkedHtml.includes("wallet-calibration-guide")).toBe(false);
    const newest = { ...assetLinkedCard.assets[0]!, asset_id: "newer", valuation_at: "2026-12-20" };
    const twoAssets = buildWalletDeckItems([{ ...assetLinkedCard, assets: [...assetLinkedCard.assets, newest] }]);
    const twoHtml = renderWithProviders(<WalletCardDeck items={twoAssets} appearances={new Map()} initialFlipped />);
    expect(twoHtml.includes("盘点 12-20")).toBe(true);
    expect(twoHtml.includes("盘点 11-30")).toBe(false);

    // 3. Opening zero balance
    const zeroBalance: SpatialAccountBalanceItem = {
      account_id: "acct_wechat",
      name: "微信零钱",
      account_type: "ewallet",
      institution: "微信支付",
      currency: "CNY",
      status: "active",
      computed_balance_minor: 0,
      anchor_source: "opening",
    };
    const zeroItems = buildWalletDeckItems([], [zeroBalance]);
    const zeroHtml = renderWithProviders(
      <WalletCardDeck items={zeroItems} appearances={new Map()} initialFlipped onReconcile={() => {}} />,
    );
    expect(zeroHtml.includes("¥0.00")).toBe(true);
    expect(zeroHtml.includes("期初余额")).toBe(true);
    expect(zeroHtml.includes("已校准 · 可以对账")).toBe(true);

    // 4. Snapshot anchor
    const snapshotItems = buildWalletDeckItems([], [
      { ...zeroBalance, account_id: "acct_snap", computed_balance_minor: 123450, anchor_source: "snapshot" },
    ]);
    const snapState = resolveWalletCalibrationState(snapshotItems[0]!);
    expect(snapState.calibrated).toBe(true);
    expect(snapState.sourceLabel).toBe("对账快照");
    expect(snapState.footerLabel).toBe("已校准 · 可以对账");
  });
});
