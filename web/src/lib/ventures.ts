/**
 * Transitional minimal shim kept solely for untouched `mygo-preview.ts:174` until
 * Wave 3 replaces `mygo-preview.ts` with the live Go HTTP RPC client.
 */
export interface DemoVenturePortfolioAnalyticsShim {
  venture_totals: Array<{ venture_id: string; name: string }>;
  monthly_series: Array<{
    by_venture: Array<{ venture_id: string; revenue_minor: number; cost_minor: number }>;
  }>;
}

export function deriveDemoVenturePortfolioAnalytics(
  _months?: number,
  _asOfYm?: string,
): DemoVenturePortfolioAnalyticsShim {
  return { venture_totals: [], monthly_series: [] };
}
