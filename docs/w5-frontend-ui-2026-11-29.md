# W5-5 Wave 5 Craft UI Integration (2026-11-29)

## Summary

- **Today Safe-to-Spend & Cashflow Runway (`web/src/lib/cashflow-view.ts`, `web/src/components/yunshu/CashflowRunwayStrip.tsx`, `web/src/pages/Today.tsx`)**:
  - Wired `Planner.forecastCashflow(horizonDays)` (`30` / `90` day toggle) into `Today.tsx` via `CashflowRunwayStrip`.
  - Computes integer-minor SVG runway trajectory, zero baseline, and lowest-day marker with privacy masking (`MoneyCell`), `cashflow-forecast-v1` formula attribution, upcoming cashflow events, and honest `unavailable`/`partial` degradation without faking 0 for unknown anchors.

- **⌘K Offline Quick-Capture (`web/src/lib/quick-capture.ts`, `web/src/components/yunshu/search/GlobalSearchPalette.tsx`)**:
  - Added deterministic natural-language capture detection (`looksLikeQuickCapture`) triggering `Importer.parseQuickCapture(query, asOf)` cleanly inside `GlobalSearchPalette`.
  - Displays structured date, direction, merchant, rule/category, and `MoneyCell` amount preview, saving strictly as a `status = "pending"` draft via `createEntry` (`toCreateEntryRequest`).

- **Ledger 报销闭环 Drawer (`web/src/lib/reimbursement.ts`, `web/src/components/yunshu/ReimbursementDrawer.tsx`, `web/src/pages/Ledger.tsx`)**:
  - Added toolbar action `报销闭环` opening `ReimbursementDrawer` (`SheetContent size="md"`).
  - Supports `gross` (`agg-v1`) vs `net_of_reimbursement` (`agg-net-reimb-v1`) basis comparison, isolated `在途应收` display, claim status badges, and claim lifecycle controls (create draft, attach expense, submit, reject/write off).

- **Browser Preview Parity (`web/src/lib/mygo-preview.ts`)**:
  - Registered preview handlers for `Planner.ForecastCashflow`, `Importer.ParseQuickCapture`, and `Reimbursements.*`.

## Verification

- `(cd web && bun run typecheck && bun test && bun run build:web)`
- `(cd web && node tools/a11y-audit.mjs --dark && node tools/layout-audit.mjs --dark && node tools/m4-interaction-audit.mjs --dark)`
- `./tools/gate/pr-open.sh T-yunshu-w5-fe --allowed ... --local`
