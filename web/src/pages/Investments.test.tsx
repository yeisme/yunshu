import { describe, expect, test } from "bun:test";
import type { AssetValuation, PortfolioPosition } from "@/mygo";
import { buildHoldingCertificates } from "@/components/yunshu/investment/HoldingCertificateDeck";
import {
  computeAllocationSegments,
  formatPortfolioUnrealizedPill,
  summarizeCertificatesPortfolio,
} from "./Investments";
import { resolveNetWorthBadgeSpec } from "./AssetsLiabilities";
import { pendingReasonBadgeSpec } from "./Ledger";

describe("ART0-15 Investments allocation bar geometry", () => {
  test("preserves exact raw ratio for 1% / 99% split without artificial minimum-width floor", () => {
    const segments = computeAllocationSegments(
      [
        { cls: "equity", label: "权益", minor: 990000, ratio: 0.99 },
        { cls: "fixed_income", label: "固收", minor: 10000, ratio: 0.01 },
      ],
      false,
    );

    expect(segments.length).toBe(2);
    expect(segments[0]?.widthPercent).toBe(99);
    expect(segments[0]?.isSliver).toBe(false);
    expect(segments[1]?.widthPercent).toBe(1);
    expect(segments[1]?.isSliver).toBe(true);
    expect((segments[0]?.widthPercent ?? 0) + (segments[1]?.widthPercent ?? 0)).toBe(100);
  });

  test("privacy mode zeroes segment widths and hides sliver flags", () => {
    const segments = computeAllocationSegments(
      [
        { cls: "equity", label: "权益", minor: 990000, ratio: 0.99 },
        { cls: "fixed_income", label: "固收", minor: 10000, ratio: 0.01 },
      ],
      true,
    );

    expect(segments[0]?.widthPercent).toBe(0);
    expect(segments[1]?.widthPercent).toBe(0);
    expect(segments[1]?.isSliver).toBe(false);
  });

  test("handles zero and out-of-range ratios cleanly", () => {
    const segments = computeAllocationSegments(
      [{ cls: "cash", label: "现金", minor: 0, ratio: 0 }],
      false,
    );
    expect(segments[0]?.widthPercent).toBe(0);
    expect(segments[0]?.isSliver).toBe(false);
  });
});

describe("ART0-09 AssetsLiabilities net worth badge discipline", () => {
  test("returns baseline date stamp instead of bogus +0.0% delta on single-point series", () => {
    expect(resolveNetWorthBadgeSpec([], 0)).toBe(null);
    expect(
      resolveNetWorthBadgeSpec([{ d: "2026-11-30", nw_minor: 50000000 }], 0),
    ).toEqual({ kind: "baseline", label: "首期基准 · 11-30" });
    expect(
      resolveNetWorthBadgeSpec(
        [
          { d: "2026-11-30", nw_minor: 50000000 },
          { d: "2026-11-30", nw_minor: 50000000 },
        ],
        0,
      ),
    ).toEqual({ kind: "baseline", label: "首期基准 · 11-30" });
  });

  test("returns flat/up/down delta only when at least two distinct dates exist", () => {
    expect(
      resolveNetWorthBadgeSpec(
        [
          { d: "2026-10-31", nw_minor: 50000000 },
          { d: "2026-11-30", nw_minor: 50000000 },
        ],
        0,
      ),
    ).toEqual({ kind: "delta", state: "flat", ratio: 0 });

    expect(
      resolveNetWorthBadgeSpec(
        [
          { d: "2026-10-31", nw_minor: 50000000 },
          { d: "2026-11-30", nw_minor: 55000000 },
        ],
        5000000,
      ),
    ).toEqual({ kind: "delta", state: "up", ratio: 0.1 });

    expect(
      resolveNetWorthBadgeSpec(
        [
          { d: "2026-10-31", nw_minor: 50000000 },
          { d: "2026-11-30", nw_minor: 45000000 },
        ],
        -5000000,
      ),
    ).toEqual({ kind: "delta", state: "down", ratio: -0.1 });
  });
});

describe("ART1-07 Investments unified deduplicated portfolio summary", () => {
  test("includes standalone positions in summary with identical total value & weight denominator as certificate deck, and computes partial-cost PnL honestly", () => {
    const manualAsset: AssetValuation = {
      asset_id: "ast_bond",
      name: "国债基金",
      asset_class: "fixed_income",
      asset_type: "security",
      liquidity: "T+1",
      currency: "CNY",
      market_value_minor: 3000000,
      cost_minor: null,
      valuation_source: "manual",
      valuation_status: "observed",
      valuation_at: "2026-11-30",
      stale_days: 0,
      stale_after_days: null,
      goal_id: null,
      auto_inflow_minor: null,
    };
    const standalonePos: PortfolioPosition = {
      audit_id: "aud_2",
      event_hash: "h2",
      change_id: "chg_2",
      idempotent_replay: false,
      instrument_id: "inst_qqq",
      symbol: "QQQ",
      market: "US",
      name: "纳指100 ETF",
      asset_class: "equity",
      currency: "CNY",
      account_id: "acct_broker",
      linked_asset_id: undefined,
      status: "active",
      shares: "100",
      avg_cost_minor: 60000,
      total_cost_minor: 6000000,
      latest_price_minor: 70000,
      market_value_minor: 7000000,
      unrealized_pnl_minor: 1000000,
      unrealized_pnl_ratio: 1000000 / 6000000,
      realized_pnl_minor: 0,
      dividend_total_minor: 0,
      quote_as_of: "2026-11-30",
    };

    const certs = buildHoldingCertificates([manualAsset], [standalonePos]);
    const summary = summarizeCertificatesPortfolio(certs);

    expect(summary.totalCount).toBe(2);
    expect(summary.totalValue).toBe(10000000);
    expect(certs[0]?.weightRatio).toBe(0.7);
    expect(certs[1]?.weightRatio).toBe(0.3);
    expect(summary.alloc[0]?.cls).toBe("equity");
    expect(summary.alloc[0]?.ratio).toBe(0.7);
    expect(summary.alloc[1]?.cls).toBe("fixed_income");
    expect(summary.alloc[1]?.ratio).toBe(0.3);
    // PnL computed strictly over known-cost holding (70k - 60k = +10k), never subtracting 60k from 100k!
    expect(summary.knownCostCount).toBe(1);
    expect(summary.valuedCount).toBe(2);
    expect(summary.totalCost).toBe(6000000);
    expect(summary.unrealized).toBe(1000000);
    // Privacy mode masks BOTH unrealized amount and returnRatio percentage
    expect(formatPortfolioUnrealizedPill(summary.unrealized, summary.returnRatio, false)).toBe(
      "+¥10,000.00 (16.7%)",
    );
    expect(formatPortfolioUnrealizedPill(summary.unrealized, summary.returnRatio, true)).toBe("••••");
  });
});

describe("ART0-10 / ART1-08 Ledger pending reason stamps", () => {
  test("assigns canonical PENDING_REASON labels matching receipt cards", () => {
    const conflict = pendingReasonBadgeSpec("source_conflict");
    const inferred = pendingReasonBadgeSpec("amount_inferred");
    const missing = pendingReasonBadgeSpec("missing_evidence");
    const duplicate = pendingReasonBadgeSpec("duplicate_candidate");
    const invalid = pendingReasonBadgeSpec("invalid_mapping");
    const fallback = pendingReasonBadgeSpec(null);

    expect(conflict.label).toBe("来源不一致");
    expect(inferred.label).toBe("金额推断");
    expect(missing.label).toBe("缺凭据");
    expect(duplicate.label).toBe("疑似重复");
    expect(invalid.label).toBe("归类冲突");
    expect(fallback.label).toBe("待人工确认");
  });
});
