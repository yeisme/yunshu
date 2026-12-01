# Yunshu v0.3.0 Phase A Frontend: Multi-Currency Entry & Per-Entry CNY Settlement

- **Task ID**: `T-yunshu-v03-fx-settlement-fe`
- **Branch / Worktree**: `wt/v03-fx-settlement-fe` (`main` base `0208a1e`)
- **Date**: 2026-12-01

## Summary

Implemented the Yunshu v0.3.0 Phase A frontend for multi-currency entry creation, inline and post-hoc per-entry CNY settlement (`actual_billed` and `fx_snapshot`), rich `AccountSelect` integration with default account auto-selection, and consistent multi-currency ledger/drawer/today recovery display.

## Scope & Changed Files

- `web/src/lib/fx.ts`: Added zero-float `BigInt` helpers `computeEffectiveRational`, `computeEffectiveRateLabel`, `formatRationalRounded`, `hasCnySettlement`, `isForeignUnsettled`, `formatMinorDecimal`, `formatCurrencyAmount`, `parseMinorAmount`, `formatCurrencyTyping`, `settlementModeLabel`, `formatSettlementSummary`, `currencySymbol`, and `ENTRY_CURRENCY_OPTIONS`.
- `web/src/lib/fx.test.ts`: Added unit tests covering effective rational/rate label derivation (`9900 USD` & `71824 CNY` -> `"7.2549"`, `JPY` exponent `0`, half-away-from-zero rounding), settlement detection, summary formatting, and `BigInt` multi-currency parsing/formatting.
- `web/src/lib/mygo-preview.ts`: Added browser-preview stubs for `FX.LookupDateRate`, `Ledger.ListEntrySettlements`, `Ledger.RecordEntrySettlement`, and optional `settlement` handling inside `Ledger.CreateEntry`.
- `web/src/components/yunshu/entry/entry-service.ts`: Added currency-aware `formatMinorForInput`, `recordEntrySettlement`, `listEntrySettlements`, and preview `settlement` persistence in `createEntry` and `recordEntrySettlement`.
- `web/src/components/yunshu/entry/EntryFormDialog.tsx`: Replaced plain account select with `AccountSelect`, auto-defaulted from `localStorage.getItem("yunshu.default_account_id")`, unlocked 10-currency selection (`CNY`, `USD`, `HKD`, `EUR`, `JPY`, `GBP`, `SGD`, `AUD`, `CAD`, `CHF`) with automatic account-currency sync, and added the inline **"人民币结算"** card (`填实付人民币`, `按当天汇率算` via `FX.lookupDateRate`, and `暂跳过`).
- `web/src/components/yunshu/entry/EntrySettlementDialog.tsx`: Created dialog to record or supersede per-entry CNY settlement (`actual_billed` or `fx_snapshot`) via `Ledger.recordEntrySettlement`, including demo read-only guard and live reload.
- `web/src/components/yunshu/entry/EntryDetailDrawer.tsx`: Added **"外币原币与人民币结算"** card displaying original currency/amount, settled CNY, effective rate, mode, settlement date, rate source, and **"补录 / 更新人民币结算"** button opening `EntrySettlementDialog`.
- `web/src/components/yunshu/entry/EntryLedgerTable.tsx`: Updated desktop and mobile rows to render settled CNY as primary amount (`¥718.24`) with compact mono sub-line (`$99.00 · @7.2549`), and unsettled foreign entries with original amount + `"待结算"` indicator.
- `web/src/components/yunshu/entry/index.ts`: Exported `EntrySettlementDialog`, `listEntrySettlements`, and `recordEntrySettlement`.
- `web/src/pages/Today.tsx`: Surfaced per-entry settlement actions and ledger links inside `MultiCurrencyTodayCard`, rendered settled CNY amounts in recent/pending lists, and mounted `EntrySettlementDialog`.
- `docs/v03-fx-settlement-fe-2026-12-01.md`: Delivery summary.

## Verification & Hard Contracts

- `(cd web && bun run typecheck && bun test && bun run build:web)` — passed (`157 pass, 0 fail, 742 expect() calls`).
- `node tools/a11y-audit.mjs` & `node tools/a11y-audit.mjs --dark` — passed (`ALL_9_ROUTES_PASS`, `staticColors=0`).
- `node tools/layout-audit.mjs` — passed (`LAYOUT_AUDIT_PASS`).
- `node tools/mobile-audit.mjs` — passed (`MOBILE_AUDIT_PASS`, 13 views, 0 overflow, 0 out-of-bounds, 0 squeezed).
- `./tools/gate/pr-open.sh T-yunshu-v03-fx-settlement-fe --allowed ... --local` — full gate (`go`, `fe`, `contracts`, `audits`) passed (`gate.ok == true`).
