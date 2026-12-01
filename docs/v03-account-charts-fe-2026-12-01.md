# Yunshu v0.3.0 Phase B Frontend — Account Analytics Charts & Ledger Account Drilldown (`account-charts-fe`, 2026-12-01)

## Summary
Implemented pure integer-minor account spend analytics, interactive spend-share & 6-month trend charts in Settings -> Accounts, and direct account-to-Ledger drilldown filtering on `wt/v03-account-charts-fe` (base `3d8bc9e`).

## Changes (Strict Write Scope)
1. **Pure Account Analytics Derivation** (`web/src/lib/derive/account-analytics.ts`):
   - `resolveSettledCnyMinor`: resolves confirmed expense rows in CNY minor units (`effective_cny_minor` or `amount_minor` for CNY; `effective_cny_minor` or `settlement_amount_minor` when `settlement_currency === "CNY"` for foreign currencies), returning `null` for unsettled foreign entries so raw foreign minor units are never mixed across currencies.
   - `deriveAccountAnalytics`: computes per-account settled CNY totals, `shareBps` (`0..10000`) via pure `BigInt` (`computeShareBpsBigInt` / `formatShareBps`), `unsettledForeignCount`, chronological 6-month CNY settled spend per top account, and active-only account structure by currency & `account_type` (excluding `archived` accounts).
2. **Unit Tests** (`web/src/lib/derive/account-analytics.test.ts`):
   - 7 tests (59 assertions) covering CNY & settled USD (`effective_cny_minor` and `settlement_amount_minor`), unsettled USD (`unsettledForeignCount` without mixing raw minor), exclusion of `pending`/`voided`/non-`expense` entries, 6-month chronological ordering across year boundaries, empty entries, and archived-account exclusion from active structure.
3. **Charts Panel** (`web/src/components/yunshu/charts/AccountAnalyticsCharts.tsx`):
   - Dual-panel hairline layout using CSS semantic tokens (`var(--chart-1..5)`, `var(--primary)`, `var(--warning)`, `var(--border)` — zero `#hex` literals, zero `rgb(...)` inline styles, zero gradients).
   - Interactive horizontal spend share bars with `tabular-nums`, unsettled FX warning badges, and click-to-drilldown `onSelectAccount(account_id, name)`.
   - 6-month chronological stacked SVG column chart with integer-minor Y-axis (`formatChartMoneyAxis`), interactive account legend filter pills, and hover/focus/click month breakdown.
   - Graceful empty state (`data-testid="account-analytics-empty"`) when accounts exist with zero confirmed expenses.
4. **Settings & Ledger Drilldown Wiring**:
   - `web/src/components/yunshu/account/AccountsSection.tsx`: replaced raw `r.amount_minor` summation in `spendStats` and manual structure summary with `deriveAccountAnalytics`, rendered `AccountAnalyticsCharts`, and wired `onSelectAccount`.
   - `web/src/App.tsx`, `web/src/pages/Settings.tsx`, `web/src/pages/Ledger.tsx`: minimal callback wiring (`onOpenLedgerForAccount` -> `initialAccountId` / `onConsumeInitialAccount` + `ledger-clear-account-filter` pill) without altering `NAV[].label`.

## Verification
- `cd web && bun run typecheck && bun test && bun run build`: exit 0 (`164 pass, 0 fail` across 21 test files; `AccountAnalyticsCharts` & `Settings` built cleanly).
- Frontend contracts (`hex.mjs`, `visual.mjs`, `money-frontend.mjs`): all 0 errors.
- CDP audits (`layout-audit.mjs`, `mobile-audit.mjs --route settings`, `a11y-audit.mjs`): `LAYOUT_AUDIT_PASS`, `MOBILE_AUDIT_PASS`, `ALL_9_ROUTES_PASS`.
- Visual QA & drilldown verified in headless Chrome across light desktop (1440×900), dark desktop (1440×900), mobile (390×844), real-dataset empty state, and `account-chart-row-acct_alipay` -> `#/ledger` filtered state.
