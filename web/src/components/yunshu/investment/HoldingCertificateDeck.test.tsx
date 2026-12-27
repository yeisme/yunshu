import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PrivacyProvider } from "@/lib/privacy";
import { ThemeProvider } from "@/lib/theme";
import type { AssetValuation, InvestmentTradeRow, PortfolioPosition } from "@/mygo";
import {
  HoldingCertificateDeck,
  buildHoldingCertificates,
  formatTradeTypeLabel,
  resolveCertificateTradesState,
} from "./HoldingCertificateDeck";

function renderWithProviders(node: ReactNode): string {
  return renderToStaticMarkup(
    <ThemeProvider>
      <PrivacyProvider>{node}</PrivacyProvider>
    </ThemeProvider>,
  );
}

function makeAsset(overrides: Partial<AssetValuation> = {}): AssetValuation {
  return {
    asset_id: "ast_csi300",
    name: "沪深300 ETF",
    asset_class: "equity",
    asset_type: "security",
    liquidity: "T+1",
    currency: "CNY",
    market_value_minor: 5200000,
    cost_minor: 4500000,
    valuation_source: "manual",
    valuation_status: "observed",
    valuation_at: "2026-12-18",
    stale_days: 0,
    stale_after_days: null,
    goal_id: null,
    auto_inflow_minor: null,
    ...overrides,
  };
}

function makePosition(overrides: Partial<PortfolioPosition> = {}): PortfolioPosition {
  return {
    audit_id: "aud_1",
    event_hash: "h1",
    change_id: "chg_1",
    idempotent_replay: false,
    instrument_id: "inst_510300",
    symbol: "510300",
    market: "CN",
    name: "沪深300 ETF",
    asset_class: "equity",
    currency: "CNY",
    account_id: "acct_broker",
    linked_asset_id: "ast_csi300",
    status: "active",
    shares: "12000",
    avg_cost_minor: 375,
    total_cost_minor: 4500000,
    latest_price_minor: 433,
    market_value_minor: 5200000,
    unrealized_pnl_minor: 700000,
    unrealized_pnl_ratio: 0.1556,
    realized_pnl_minor: 0,
    dividend_total_minor: 85000,
    quote_as_of: "2026-12-18",
    ...overrides,
  };
}

describe("HoldingCertificateDeck helpers & SSR contract", () => {
  test("buildHoldingCertificates sorts descending by market value, dedupes linked positions, and assigns NO.01..N", () => {
    const items = buildHoldingCertificates(
      [
        makeAsset({
          asset_id: "ast_bond",
          name: "国债逆回购",
          asset_class: "fixed_income",
          market_value_minor: 2000000,
          cost_minor: 2000000,
        }),
        makeAsset({ asset_id: "ast_csi300", name: "沪深300 ETF", market_value_minor: 5200000 }),
      ],
      [
        makePosition(),
        makePosition({
          instrument_id: "inst_nasdaq",
          linked_asset_id: undefined,
          symbol: "QQQ",
          market: "US",
          name: "纳指100 ETF",
          currency: "USD",
          market_value_minor: 8000000,
          total_cost_minor: 6500000,
          unrealized_pnl_minor: 1500000,
          unrealized_pnl_ratio: 0.2308,
        }),
      ],
    );

    expect(items.length).toBe(3);
    expect(items[0]?.name).toBe("纳指100 ETF");
    expect(items[0]?.serialNo).toBe("NO. 01");
    expect(items[1]?.name).toBe("沪深300 ETF");
    expect(items[1]?.serialNo).toBe("NO. 02");
    expect(items[1]?.instrumentId).toBe("inst_510300");
    expect(items[2]?.name).toBe("国债逆回购");
    expect(items[2]?.serialNo).toBe("NO. 03");
  });

  test("formatTradeTypeLabel maps trade directions cleanly", () => {
    expect(formatTradeTypeLabel("buy")).toBe("买入");
    expect(formatTradeTypeLabel("sell")).toBe("卖出");
    expect(formatTradeTypeLabel("dividend")).toBe("分红");
    expect(formatTradeTypeLabel("custom")).toBe("custom");
  });

  test("renders portrait paper double-frame certificate with brass badge and porcelain trade back", () => {
    const items = buildHoldingCertificates([makeAsset()], [makePosition()]);
    const trades = new Map<string, InvestmentTradeRow[]>([
      [
        "inst_510300",
        [
          {
            trade_id: "tr_1",
            instrument_id: "inst_510300",
            trade_type: "buy",
            trade_date: "2026-11-10",
            quantity_decimal: "5000",
            unit_price_minor: 380,
            amount_minor: 1900000,
            fee_minor: 500,
            currency: "CNY",
            note: "",
            voided_at: null,
            created_at: "2026-11-10T09:30:00Z",
          },
        ],
      ],
    ]);

    const html = renderWithProviders(
      <HoldingCertificateDeck
        items={items}
        tradesByInstrument={trades}
        onCheckin={() => {}}
        onRecordTrade={() => {}}
      />,
    );

    for (const token of [
      'data-shape="portrait"',
      "ys-mat-paper",
      "ys-double-frame",
      "ys-double-frame-inner",
      "ys-mat-brass",
      "ys-mat-porcelain",
      'data-back-kind="certificate"',
      'data-testid="holding-cert-back-brass-badge"',
      'data-testid="holding-cert-trade-stub"',
      "NO. 01",
      "沪深300 ETF",
      "510300 · CN",
      "买入",
      'data-testid="holding-cert-flip-btn"',
      'data-testid="holding-cert-trade-btn"',
    ]) {
      expect(html.includes(token)).toBe(true);
    }
    expect(html.split("</button>").every((part) => (part.match(/<button\b/g)?.length ?? 0) <= 1)).toBe(true);
    const back = html.split('data-back-kind="certificate"')[1]!.split("</button>")[0]!;
    const icons = back.match(/<svg[^>]+data-ink="[^"]+"[^>]*>/g) ?? [];
    expect(icons.map(tag => tag.match(/data-ink="([^"]+)"/)?.[1])).toEqual([
      "scroll", "coins", "layers", "savings", "scale", "history", "schedule", "pie",
    ]);
    for (const icon of icons) {
      expect(icon.includes("size-3.5")).toBe(true);
      expect(icon.includes('stroke-width="1.75"')).toBe(true);
      expect(icon.includes('aria-hidden="true"')).toBe(true);
    }
    expect(back.includes("手工盘点")).toBe(true);
    expect(back.includes("¥19,000.00")).toBe(true);
    expect(back.includes("组合市值占比")).toBe(true);
  });

  test("unlinked positions use the quote label and omit dividend and transaction marks when absent", () => {
    const asset = makePosition({ linked_asset_id: undefined, dividend_total_minor: 0 });
    const html = renderWithProviders(
      <HoldingCertificateDeck items={buildHoldingCertificates([], [asset])} initialFlipped
        tradesByInstrument={new Map([[asset.instrument_id, []]])} />,
    );
    expect(html.includes("行情")).toBe(true);
    expect(html.includes("market_quote")).toBe(false);
    expect(html.includes("累计分红")).toBe(false);
    expect(html.includes('data-ink="savings"')).toBe(false);
    expect(html.includes('data-ink="file-verified"')).toBe(true);
    expect(html.includes('data-ink="receipt"')).toBe(true);
    expect(html.includes("近期成交存根")).toBe(false);
  });

  test("manual holding without trades renders archival stub with sapling watermark, check-in stamp, and real portfolio weight bar without fabricating returns", () => {
    const items = buildHoldingCertificates([
      makeAsset({
        asset_id: "ast_manual",
        name: "易方达沪深300",
        market_value_minor: 3900000,
        cost_minor: null,
        valuation_at: "2026-11-20",
      }),
      makeAsset({
        asset_id: "ast_other",
        name: "货币基金",
        asset_class: "fixed_income",
        market_value_minor: 6100000,
        cost_minor: null,
        valuation_at: "2026-11-20",
      }),
    ]);

    const html = renderWithProviders(
      <HoldingCertificateDeck items={items} initialFlipped />,
    );

    expect(html.includes('data-back-kind="certificate"')).toBe(true);
    expect(html.includes('data-testid="holding-cert-snapshot-stub"')).toBe(true);
    expect(html.includes('data-print="sapling"')).toBe(true);
    expect(html.includes("-right-2 -bottom-2")).toBe(false);
    expect(html.includes("11-20 盘点")).toBe(true);
    expect(html.includes("成本待录入")).toBe(true);
    expect(html.includes("手动盘点持仓 · 无独立交易流水")).toBe(true);
    expect(html.includes("组合市值占比")).toBe(true);
    expect(html.includes("61.0%")).toBe(true);
    expect(html.includes("width:61%")).toBe(true);
  });

  test("distinguishes trade read failure with retry action from manual holding and empty instrument, and recovers cleanly to 3 trade rows", () => {
    expect(
      resolveCertificateTradesState({ instrumentId: "inst_510300", loading: false, error: true, trades: undefined }),
    ).toBe("error");
    expect(
      resolveCertificateTradesState({ instrumentId: null, loading: false, error: false, trades: undefined }),
    ).toBe("manual_only");
    expect(
      resolveCertificateTradesState({ instrumentId: "inst_510300", loading: false, error: false, trades: [] }),
    ).toBe("empty_instrument");

    const items = buildHoldingCertificates([makeAsset()], [makePosition()]);
    const failedHtml = renderWithProviders(
      <HoldingCertificateDeck
        items={items}
        initialFlipped
        tradesErrorByInstrument={new Set(["inst_510300"])}
      />,
    );
    expect(failedHtml.includes('data-testid="holding-cert-trades-error"')).toBe(true);
    expect(failedHtml.includes("成交记录读取失败")).toBe(true);
    expect(failedHtml.includes('data-testid="holding-cert-trades-retry-btn"')).toBe(true);
    expect(failedHtml.includes("暂无逐笔成交")).toBe(false);

    // After retry resolves with 3 trade rows, error clears and all 3 rows print in aligned stub
    const recoveredTrades = new Map<string, InvestmentTradeRow[]>([
      [
        "inst_510300",
        [
          {
            trade_id: "tr_1",
            instrument_id: "inst_510300",
            trade_type: "buy",
            trade_date: "2026-11-10",
            quantity_decimal: "5000",
            unit_price_minor: 380,
            amount_minor: 1900000,
            fee_minor: 500,
            currency: "CNY",
            note: "",
            voided_at: null,
            created_at: "2026-11-10T09:30:00Z",
          },
          {
            trade_id: "tr_2",
            instrument_id: "inst_510300",
            trade_type: "dividend",
            trade_date: "2026-11-18",
            quantity_decimal: "0",
            unit_price_minor: 0,
            amount_minor: 45000,
            fee_minor: 0,
            currency: "CNY",
            note: "",
            voided_at: null,
            created_at: "2026-11-18T09:30:00Z",
          },
          {
            trade_id: "tr_3",
            instrument_id: "inst_510300",
            trade_type: "sell",
            trade_date: "2026-11-25",
            quantity_decimal: "1000",
            unit_price_minor: 420,
            amount_minor: 420000,
            fee_minor: 100,
            currency: "CNY",
            note: "",
            voided_at: null,
            created_at: "2026-11-25T09:30:00Z",
          },
        ],
      ],
    ]);
    const recoveredHtml = renderWithProviders(
      <HoldingCertificateDeck items={items} initialFlipped tradesByInstrument={recoveredTrades} />,
    );
    expect(recoveredHtml.includes('data-testid="holding-cert-trade-stub"')).toBe(true);
    expect(recoveredHtml.includes('data-testid="holding-cert-trades-error"')).toBe(false);
    expect(recoveredHtml.includes("买入")).toBe(true);
    expect(recoveredHtml.includes("分红")).toBe(true);
    expect(recoveredHtml.includes("卖出")).toBe(true);
    expect(recoveredHtml.match(/data-ink="schedule"/g)?.length).toBe(3);
  });

  test("privacy mode masks back-face cost, trade amounts, and portfolio weight bar width", () => {
    const global = globalThis as Record<string, unknown>;
    const before = global.window;
    try {
      global.window = {
        matchMedia: () => ({ matches: false }),
        localStorage: { getItem: (key: string) => (key === "yunshu:privacy-mask" ? "1" : null) },
      };
      const items = buildHoldingCertificates([makeAsset({ cost_minor: 4500000 })]);
      const html = renderWithProviders(<HoldingCertificateDeck items={items} initialFlipped />);
      expect(html.includes("¥")).toBe(false);
      expect(html.includes("width:0%")).toBe(true);
      const position = makePosition();
      const trade: InvestmentTradeRow = {
        trade_id: "buy-1", instrument_id: position.instrument_id, trade_type: "buy", trade_date: "2026-11-10",
        quantity_decimal: "5000", unit_price_minor: 380, amount_minor: 1900000, fee_minor: 500, currency: "CNY",
        note: "", voided_at: null, created_at: "2026-11-10T09:30:00Z",
      };
      const traded = renderWithProviders(
        <HoldingCertificateDeck items={buildHoldingCertificates([makeAsset()], [position])} initialFlipped
          tradesByInstrument={new Map([[position.instrument_id, [trade]]])} />,
      );
      expect(traded.includes("买入")).toBe(true);
      expect(traded.includes("width:0%")).toBe(true);
      expect(/¥|12000 份|19,000|100\.0%|width:100%/.test(traded)).toBe(false);
    } finally {
      if (before === undefined) delete global.window;
      else global.window = before;
    }
  });

  test("renders portrait GhostDeck when there are no holdings", () => {
    const html = renderWithProviders(
      <HoldingCertificateDeck items={[]} onAddHolding={() => {}} onCreateInstrument={() => {}} />,
    );
    expect(html.includes("ys-ghost-deck")).toBe(true);
    expect(html.includes('data-shape="portrait"')).toBe(true);
    expect(html.includes("持仓凭证")).toBe(true);
  });
});
