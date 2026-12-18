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
