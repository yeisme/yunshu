# Yunshu v2.0.0 Cross-Module Contract (`CONTRACT-V2`)

> **Authority**: Single source of truth binding Backend (`internal/store`, `internal/app`, `internal/desktop`, `internal/quotes`, `internal/nlp`, `app/`, `web/*.go`, `cmd/yunshu`, `cmd/yunshu-mcp`) and Frontend (`web/src/`, `web/src/mygo.ts`, `web/src/lib/mygo-preview.ts`).
> **Baseline**: Schema `v20` (`main @ 0059b99`). All migrations are strictly additive and forward-only (`v20 -> v21 -> v22 -> v23`).
> **Money & Truth Invariants**:
> 1. All monetary values are `int64` minor units (cents/分). NEVER `float64` for money.
> 2. Unknown balance / valuation / rate / price MUST remain `null` (`nil`), NEVER coerced to `0` (`unknown ≠ 0`).
> 3. Every state-mutating API requires `idempotency_key`, writes an audit event into the hash-chained `audit_events` + `changelog`, and preserves optimistic locking (`expected_revision`) where applicable.
> 4. Zero silent network calls: quote fetching and optional LLM NLP parsing execute ONLY on explicit user trigger.

---

## 1. Navigation & Route Contract (Frontend M1)

### 1.1 Six Flagship Top-Level Routes (+ Settings)

| Primary Route | Chinese Label | Hash | Legacy Hash Aliases (Auto-Redirect / Preserved) |
| --- | --- | --- | --- |
| `overview` | 总览 | `#/overview` | `#/today` → `#/overview`, `#/categories` → `#/overview?view=budget` |
| `ledger` | 流水 | `#/ledger` | `#/ledger` |
| `accounts` | 账户与净值 | `#/accounts` | `#/balance` → `#/accounts` |
| `investments` | 投资 | `#/investments` | — |
| `recurring` | 周期与目标 | `#/recurring` | `#/subs` → `#/recurring?tab=subs`, `#/goals` → `#/recurring?tab=goals` |
| `planning` | 规划与工具 | `#/planning` | `#/ventures` → `#/planning?tab=ventures`, `#/shock` → `#/planning?tab=shock` |
| `settings` | 设置 | `#/settings` | `#/settings` |

Mobile primary bottom capsule (4 + More): `["overview", "ledger", "accounts", "recurring"]` (with `investments`, `planning`, `settings` in More sheet).

---

## 2. Schema `v21` & M2 Backend Contract (Accounts, Transfers, Credit Cards, Subscriptions Book, Loan Schedule, Cashflow Center)

### 2.1 SQLite Migration `v21` (`internal/store/schema_v21.sql`, `internal/store/migration_v21.sql`)

1. **`account` additive columns**:
   - `opening_balance_minor INTEGER` (nullable; `NULL` = unknown)
   - `opening_balance_date TEXT` (nullable `YYYY-MM-DD`)
   - `balance_mode TEXT NOT NULL DEFAULT 'manual' CHECK (balance_mode IN ('computed_from_ledger','manual'))`
   - `credit_limit_minor INTEGER CHECK (credit_limit_minor IS NULL OR credit_limit_minor >= 0)`
   - `statement_day INTEGER CHECK (statement_day IS NULL OR (statement_day BETWEEN 1 AND 28))`
   - `due_day INTEGER CHECK (due_day IS NULL OR (due_day BETWEEN 1 AND 28))`
   - `include_in_net_worth INTEGER NOT NULL DEFAULT 1 CHECK (include_in_net_worth IN (0,1))`
2. **`ledger_entries` additive columns**:
   - `transfer_group_id TEXT` (nullable; paired `outflow`/`inflow` rows share identical `tfr_...` ID)
   - `transfer_role TEXT CHECK (transfer_role IS NULL OR transfer_role IN ('outflow','inflow'))`
   - Index: `CREATE INDEX IF NOT EXISTS idx_ledger_transfer_group ON ledger_entries(transfer_group_id) WHERE transfer_group_id IS NOT NULL;`
   - Index: `CREATE INDEX IF NOT EXISTS idx_ledger_account_date ON ledger_entries(account_id, status, business_date);`
3. **`subscription_charge_links` table**:
   - `link_id TEXT PRIMARY KEY NOT NULL CHECK (link_id GLOB 'scl_?*')`
   - `subscription_id TEXT NOT NULL REFERENCES subscriptions(subscription_id)`
   - `billing_cycle_key TEXT NOT NULL` (e.g. `2026-12` or `2026-12-06`)
   - `entry_id TEXT NOT NULL REFERENCES ledger_entries(entry_id)`
   - `booked_amount_minor INTEGER NOT NULL`
   - `currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]')`
   - `booked_at TEXT NOT NULL`
   - `UNIQUE(subscription_id, billing_cycle_key)`

### 2.2 Bound Go Methods (mirrored in `internal/desktop`, `app/app_bindings.go`, `web/app_bindings.go`)

#### `Accounts` service (extends existing `Accounts`)
- `Accounts.ListAccountBalances(asOf string) (app.AccountBalancesPayload, error)`
  - Returns `AccountBalanceItem[]` with:
    - `account_id`, `name`, `account_type`, `institution`, `currency`, `last4`, `card_network`, `status`, `balance_mode`, `include_in_net_worth`
    - `opening_balance_minor: *int64`, `opening_balance_date: *string`
    - `anchor_balance_minor: *int64`, `anchor_date: *string`, `anchor_source: string` (`snapshot|opening|none`)
    - `ledger_delta_minor: int64` (sum of confirmed entries after anchor: `+income/+refund/+transfer_inflow - expense - transfer_outflow`)
    - `computed_balance_minor: *int64` (`nil` if `anchor_source == "none"` — NEVER 0!)
    - `credit_limit_minor: *int64`, `statement_day: *int`, `due_day: *int`
    - `billed_minor: *int64`, `unbilled_minor: *int64`, `available_credit_minor: *int64`, `days_until_due: *int`
    - `linked_asset_id: *string`, `linked_liability_id: *string`
    - `total_assets_minor: *int64`, `total_liabilities_minor: *int64`, `net_worth_minor: *int64`, `unknown_balance_count: int`
- `Accounts.ReconcileBalance(req app.AccountReconcileRequest) (app.AccountReconcileResult, error)`
  - Inputs: `idempotency_key`, `account_id`, `actual_balance_minor: int64`, `as_of_date: string`, `mode: "snapshot_only" | "adjustment_entry"`, `note?: string`.
  - Appends an immutable `account_balance_snapshot` (and optionally a `confirmed` balance-adjustment entry when `mode == "adjustment_entry"`), enables `computed_from_ledger` if previously unset, returns updated `AccountBalanceItem` + audit receipt.
- `Accounts.CreateUnifiedAccount(req app.UnifiedAccountCreateRequest) (app.UnifiedAccountCreateResult, error)`
  - Single atomic transaction supporting the 3-step Wizard:
    - `kind: "cash_account" | "credit_debt" | "investment_physical"`
    - Creates `account` (with opening balance / credit card billing config) AND auto-creates corresponding linked `assets` or `liabilities` projection when applicable, eliminating dual-form friction while keeping full backward compatibility.

#### `Transfers` service (NEW binding `mygo.BindAs("Transfers", Transfers{})`)
- `Transfers.CreateTransfer(req app.TransferCreateRequest) (app.TransferCreateResult, error)`
  - Inputs: `idempotency_key`, `from_account_id`, `to_account_id`, `amount_minor: int64`, `currency: string`, `to_amount_minor?: int64`, `to_currency?: string`, `business_date: string`, `note?: string`, `kind?: "transfer" | "credit_card_repayment" | "loan_repayment"`, `fee_minor?: int64`.
  - Atomically writes paired `outflow` + `inflow` `ledger_entries` (both `direction="transfer"`, `status="confirmed"`, shared `transfer_group_id`) plus optional fee expense entry, returns both entries + updated balances for both accounts.
- `Transfers.ListTransfers(q app.TransferListQuery) (app.TransferListPayload, error)`
- `Transfers.VoidTransfer(transferGroupID string, req app.WriteRequest) (app.TransferVoidResult, error)`
  - Atomically voids both legs of the transfer pair.

#### `Subscriptions` service (extends existing `Subscriptions`)
- `Subscriptions.BookCharge(req app.SubscriptionBookChargeRequest) (app.SubscriptionBookChargeResult, error)`
  - Inputs: `idempotency_key`, `subscription_id`, `billing_cycle_key` (e.g. `2026-12`), `account_id`, `category_id?: string`, `amount_minor?: int64`, `business_date: string`, `note?: string`.
  - Atomically creates a confirmed `expense` ledger entry, records `subscription_charge_links`, advances subscription `next_billing_date`, and returns the booked entry + link receipt.
- `Subscriptions.ListChargeLinks(subscriptionID string) ([]app.SubscriptionChargeLink, error)`

#### `BalanceSheet` service (extends existing `BalanceSheet`)
- `BalanceSheet.PreviewLoanSchedule(req app.LoanScheduleRequest) (app.LoanScheduleResult, error)`
  - Inputs: `liability_id?: string`, `method: "equal_installment" | "equal_principal" | "fixed_fee"`, `principal_minor: int64`, `annual_rate_bps: int64`, `total_months: int`, `paid_months?: int`, `start_date: string`, `prepayment_minor?: int64`, `prepayment_month?: int`, `prepayment_mode?: "reduce_term" | "reduce_payment"`.
  - Pure deterministic `int64` / `math/big` amortization table: per-month `month_index`, `due_date`, `payment_minor`, `principal_minor`, `interest_minor`, `remaining_principal_minor`, plus `total_interest_minor`, `interest_saved_minor` (when prepayment simulated).

#### `Cashflow` service (NEW binding `mygo.BindAs("Cashflow", Cashflow{})`)
- `Cashflow.MonthlyCenter(month string) (app.CashflowMonthlyCenter, error)`
  - Combines monthly income, fixed/recurring expenses, discretionary expenses, net savings, savings rate (`*float64`), waterfall buckets, category budget progress (with v20 `carry_surplus` rollover), and anomaly flags (categories deviating `>= 30%` vs 3-month rolling average).

---

## 3. Schema `v22` & `v23` — M3 Backend Contract (Investments, Quotes, NLP Quick Entry, Splits/AA, Free Tags)

### 3.1 SQLite Migration `v22` (`internal/store/schema_v22.sql`, `internal/store/migration_v22.sql`)

1. **`investment_instrument`**:
   - `instrument_id TEXT PRIMARY KEY NOT NULL CHECK (instrument_id GLOB 'ins_?*')`
   - `symbol TEXT NOT NULL` (e.g. `510300.SH`, `AAPL`, `00700.HK`, `110011`)
   - `market TEXT NOT NULL CHECK (market IN ('CN_A','CN_FUND','HK','US','CRYPTO','OTHER'))`
   - `name TEXT NOT NULL`
   - `asset_class TEXT NOT NULL CHECK (asset_class IN ('equity','fixed_income','mixed','cash','other'))`
   - `currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]')`
   - `account_id TEXT NOT NULL REFERENCES account(account_id)`
   - `linked_asset_id TEXT REFERENCES assets(asset_id)`
   - `status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived'))`
   - `UNIQUE(account_id, symbol, market)`
2. **`investment_trade`** (append-only / soft-voided with `voided_at`):
   - `trade_id TEXT PRIMARY KEY NOT NULL CHECK (trade_id GLOB 'trd_?*')`
   - `instrument_id TEXT NOT NULL REFERENCES investment_instrument(instrument_id)`
   - `trade_type TEXT NOT NULL CHECK (trade_type IN ('buy','sell','dividend','split','fee','transfer_in','transfer_out'))`
   - `trade_date TEXT NOT NULL`
   - `quantity_decimal TEXT NOT NULL` (exact decimal string via `math/big.Rat`)
   - `unit_price_minor INTEGER` (minor units per unit; nullable for pure dividend/fee)
   - `amount_minor INTEGER NOT NULL` (gross trade amount in instrument currency minor units)
   - `fee_minor INTEGER NOT NULL DEFAULT 0`
   - `currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]')`
   - `linked_entry_id TEXT REFERENCES ledger_entries(entry_id)` (optional cash leg)
   - `note TEXT NOT NULL DEFAULT ''`
   - `voided_at TEXT`
   - `created_at TEXT NOT NULL`
3. **`investment_quote_snapshot`** (append-only):
   - `quote_id TEXT PRIMARY KEY NOT NULL CHECK (quote_id GLOB 'quo_?*')`
   - `instrument_id TEXT NOT NULL REFERENCES investment_instrument(instrument_id)`
   - `price_minor INTEGER NOT NULL CHECK (price_minor >= 0)`
   - `currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]')`
   - `as_of TEXT NOT NULL`
   - `source TEXT NOT NULL` (`manual|csv|public_quote|mcp`)
   - `recorded_at TEXT NOT NULL`

### 3.2 SQLite Migration `v23` (`internal/store/schema_v23.sql`, `internal/store/migration_v23.sql`)

1. **`ledger_entry_splits`**:
   - `split_id TEXT PRIMARY KEY NOT NULL CHECK (split_id GLOB 'spl_?*')`
   - `entry_id TEXT NOT NULL REFERENCES ledger_entries(entry_id)`
   - `category_id TEXT REFERENCES category(category_id)`
   - `amount_minor INTEGER NOT NULL CHECK (amount_minor > 0)`
   - `note TEXT NOT NULL DEFAULT ''`
   - `is_aa_receivable INTEGER NOT NULL DEFAULT 0 CHECK (is_aa_receivable IN (0,1))`
   - `counterparty TEXT` (nullable; e.g. `"小明"`, `"公司报销"`)
   - `reimbursement_id TEXT` (optional link to existing reimbursement workflow)
   - `settled_at TEXT`
   - Index: `CREATE INDEX IF NOT EXISTS idx_entry_splits_entry ON ledger_entry_splits(entry_id);`
2. **`tags` & `ledger_entry_tags`**:
   - `tags`: `tag_id TEXT PRIMARY KEY CHECK (tag_id GLOB 'tag_?*')`, `name TEXT NOT NULL UNIQUE`, `color_token TEXT NOT NULL DEFAULT 'slate'`, `archived_at TEXT`, `created_at TEXT NOT NULL`
   - `ledger_entry_tags`: `entry_id TEXT NOT NULL REFERENCES ledger_entries(entry_id)`, `tag_id TEXT NOT NULL REFERENCES tags(tag_id)`, `PRIMARY KEY(entry_id, tag_id)`
   - Index: `CREATE INDEX IF NOT EXISTS idx_entry_tags_tag ON ledger_entry_tags(tag_id, entry_id);`
3. **Extend `LedgerPageQuery`**: add optional `TagIDs []string` filter (`json:"tag_ids,omitempty"`) and `EntryRow` add `Tags []TagBrief` (`json:"tags,omitempty"`) + `SplitCount int` (`json:"split_count,omitempty"`) + `TransferGroupID *string` (`json:"transfer_group_id,omitempty"`).

### 3.3 Bound Go Services for M3

#### `Investments` service (NEW binding `mygo.BindAs("Investments", Investments{})`)
- `Investments.Portfolio(asOf string) (app.InvestmentPortfolioView, error)`
  - Returns positions with exact decimal `shares`, `avg_cost_minor`, `total_cost_minor`, `latest_price_minor`, `market_value_minor`, `unrealized_pnl_minor`, `unrealized_pnl_ratio`, `realized_pnl_minor`, `dividend_total_minor`, `allocation_buckets`, `stale_count`, `fx_warnings`.
- `Investments.CreateInstrument(req app.InstrumentCreateRequest) (app.InstrumentSnapshot, error)`
- `Investments.RecordTrade(req app.InvestmentTradeRequest) (app.InvestmentTradeResult, error)`
- `Investments.ListTrades(instrumentID string, limit int) ([]app.InvestmentTradeRow, error)`
- `Investments.VoidTrade(tradeID string, req app.WriteRequest) (app.InvestmentTradeResult, error)`
- `Investments.RecordManualQuote(req app.QuoteRecordRequest) (app.QuoteSnapshotRow, error)`
- `Investments.RefreshQuotes(instrumentIDs []string) (app.QuoteRefreshResult, error)`
  - **Explicit user-triggered ONLY**; fetches public quotes via `internal/quotes/` respecting app proxy & timeout, writes `investment_quote_snapshot` + updates linked `assets` valuation; partial failures reported per-symbol cleanly without failing the batch.

#### `QuickEntry` / `NLP` & `Tags` / `Splits` services (NEW bindings `QuickEntry` & `Tags`)
- `QuickEntry.ParseText(req app.NLPParseRequest) (app.NLPParseResult, error)`
  - Default `use_ai: false` → 0ms pure local Chinese NLP parser (`internal/nlp/local_parser.go`): extracts `direction`, `amount_minor`, `currency`, `business_date`, `merchant_name`, `account_id` (fuzzy match against user's accounts), `category_id` (fuzzy match against categories/rules), `tag_names`, `aa_split` (`people_count`, `my_share_minor`, `receivable_minor`), `confidence`, `tokens_matched`, `engine: "local" | "ai"`.
  - When `use_ai: true` AND user has explicitly enabled AI provider in Settings, calls configured Ollama or OpenAI-compatible endpoint with strict timeout and graceful fallback to local parser.
- `QuickEntry.GetAIConfig() (app.AIConfigView, error)` / `QuickEntry.SaveAIConfig(req app.AIConfigSaveRequest) (app.AIConfigView, error)`
  - Stores `enabled`, `provider` (`none|ollama|openai_compatible`), `base_url`, `model` in local preferences; `api_key` masked on read (`has_api_key: bool`) and stored securely.
- `Ledger.SaveEntrySplits(entryID string, req app.EntrySplitsSaveRequest) (app.EntrySplitsSaveResult, error)`
- `Ledger.ListEntrySplits(entryID string) ([]app.EntrySplitRow, error)`
- `Tags.ListTags(includeArchived bool) ([]app.TagItem, error)`
- `Tags.UpsertTag(req app.TagUpsertRequest) (app.TagItem, error)`
- `Tags.SetEntryTags(entryID string, tagIDs []string, idempotencyKey string) ([]app.TagBrief, error)`

---

## 4. Exclusive File Ownership Boundaries (Zero Overlap)

| Track | Owner | Exclusive Write Scope |
| --- | --- | --- |
| **Design Spec** | 1x Herdr Claude (`opus`) in `wt-v20-design-spec` | `spec/UI-SPATIAL-V2.md` ONLY |
| **Backend M2 (Schema v21)** | Herdr Codex (`gpt-6.2-astra` `xhigh`) in `wt-v20-m2-backend` | `internal/store/*v21*`, `internal/store/migration.go`, `internal/store/account_balance*.go`, `internal/app/account_balance*.go`, `internal/app/transfer*.go`, `internal/app/subscription_book*.go`, `internal/app/loan_schedule*.go`, `internal/app/cashflow_center*.go`, `internal/app/account.go`, `internal/desktop/*v21*`, `app/app_bindings.go`, `app/main.go`, `web/app_bindings.go`, `web/main.go` |
| **Backend M3 (Schema v22–23 + CLI/MCP)** | Herdr Codex (`gpt-6.2-astra` `xhigh`) in `wt-v20-m3-backend` | `internal/store/*v22*`, `internal/store/*v23*`, `internal/store/migration.go`, `internal/quotes/**`, `internal/nlp/**`, `internal/app/investment*.go`, `internal/app/splits*.go`, `internal/app/tags*.go`, `internal/app/nlp*.go`, `internal/app/ledger_page*.go`, `internal/desktop/**`, `app/*.go`, `web/*.go`, `cmd/yunshu/**`, `cmd/yunshu-mcp/**` |
| **Frontend M1 → M2 → M3 + Gates** | **Agy (Coordinator & Frontend Lead)** | `web/src/**`, `tools/gate/contracts/visual.mjs`, `web/tools/layout-audit.mjs`, `web/tools/*.mjs`, `spec/UI-BEAUTY-V1.md` (cross-reference note) |
