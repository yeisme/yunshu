package model

import (
	"crypto/rand"
	"encoding/hex"
	"time"
)

// Types returned to the frontend. JSON names follow spec/domain-model.md, spec/aggregation.md and
// spec/ui-contract.md (snake_case), so `mygo generate` emits a TypeScript client whose field names
// are exactly the ones the real backend will return. Nullable values are pointers: null means
// "unknown", never zero.

// Meta is the envelope every aggregation carries (ui-contract §1, aggregation §15).
type Meta struct {
	RequestID      string   `json:"request_id"`
	AsOf           string   `json:"as_of"`
	Timezone       string   `json:"timezone"`
	DataScope      string   `json:"data_scope"`
	CoverageState  string   `json:"coverage_state"` // complete|partial|empty|unavailable|not_comparable|future_only
	FormulaID      string   `json:"formula_id"`
	FormulaVersion string   `json:"formula_version"`
	SourceRefs     []string `json:"source_refs"`
	Warnings       []string `json:"warnings"`
}

// LedgerEntry is domain-model §2.1.
type LedgerEntry struct {
	EntryID        string  `json:"entry_id"`
	OccurredAt     string  `json:"occurred_at"`
	BusinessDate   string  `json:"business_date"`
	AmountMinor    int64   `json:"amount_minor"`
	Currency       string  `json:"currency"`
	Direction      string  `json:"direction"` // expense|income|refund|transfer
	AccountID      string  `json:"account_id"`
	CategoryID     *string `json:"category_id"`
	MerchantName   *string `json:"merchant_name"`
	Note           *string `json:"note"`
	Status         string  `json:"status"`         // pending|confirmed|excluded
	PendingReason  *string `json:"pending_reason"` // missing_evidence|amount_inferred|source_conflict|duplicate_candidate|invalid_mapping
	ConfirmedAt    *string `json:"confirmed_at"`
	ExcludedReason *string `json:"excluded_reason"` // duplicate|not_personal|user_excluded|reversed
	DedupeKey      string  `json:"dedupe_key"`
	ImportBatchID  *string `json:"import_batch_id"`
	LineageID      string  `json:"lineage_id"`
	ExternalRef    *string `json:"external_ref"`
	// Storage projection; omitted from the legacy Importer JSON contract.
	SourceID          string   `json:"-"`
	MatchFingerprint  string   `json:"-"`
	OccurredAtEpochMS int64    `json:"-"`
	Revision          int      `json:"revision"`
	SourceRefs        []string `json:"source_refs"`
	// Active per-entry settlement (schema v11, spec/money-and-currency.md §4.2). Read-only
	// projection; the original AmountMinor/Currency above are never rewritten.
	SettlementCurrency    *string `json:"settlement_currency,omitempty"`
	SettlementAmountMinor *int64  `json:"settlement_amount_minor,omitempty"`
	SettlementMode        *string `json:"settlement_mode,omitempty"` // actual_billed|fx_snapshot
	SettlementDate        *string `json:"settlement_date,omitempty"`
	EffectiveRateNum      *int64  `json:"effective_rate_num,omitempty"`
	EffectiveRateDen      *int64  `json:"effective_rate_den,omitempty"`
	FXSnapshotID          *string `json:"fx_snapshot_id,omitempty"`
	SettlementRateRef     *string `json:"settlement_rate_ref,omitempty"`
	AttachmentCount       int     `json:"attachment_count,omitempty"`
}

// Account is domain-model §3.
type Account struct {
	AccountID   string  `json:"account_id"`
	Name        string  `json:"name"`
	AccountType string  `json:"account_type"` // bank|card|wallet|cash|service|investment|other
	Institution *string `json:"institution"`
	Currency    string  `json:"currency"`
	Status      string  `json:"status"`
	SourceID    *string `json:"source_id"`
}

// Category is domain-model §4.
type Category struct {
	CategoryID string `json:"category_id"`
	Name       string `json:"name"`
	Kind       string `json:"kind"`
	IsSystem   bool   `json:"is_system"`
	SortOrder  int    `json:"sort_order"`
	Status     string `json:"status"`
}

// Source is domain-model §11 (source).
type Source struct {
	SourceID      string  `json:"source_id"`
	Name          string  `json:"name"`
	SourceType    string  `json:"source_type"` // csv|ofx|health_connect|probe|manual|other
	LastSuccessAt *string `json:"last_success_at"`
	CoverageStart *string `json:"coverage_start"`
	CoverageEnd   *string `json:"coverage_end"`
	Status        string  `json:"status"` // active|stale|failed|never_succeeded
}

// MtdExpense is aggregation §2 (mtd_expense). TotalMinor is null when there is no source (empty).
type MtdExpense struct {
	Meta        Meta   `json:"meta"`
	PeriodLabel string `json:"period_label"`
	MonthStart  string `json:"month_start"`
	PeriodEnd   string `json:"period_end"`
	TotalMinor  *int64 `json:"total_minor"`
	Currency    string `json:"currency"`
	EntryCount  int    `json:"entry_count"`
}

// Comparison is aggregation §3 (previous_mtd_expense) in the ui-contract §2 shape.
type Comparison struct {
	State         string   `json:"state"` // comparable|not_comparable|zero_base|unavailable
	CurrentMinor  *int64   `json:"current_minor"`
	PreviousMinor *int64   `json:"previous_minor"`
	DeltaMinor    *int64   `json:"delta_minor"`
	Ratio         *float64 `json:"ratio"`
	Truncated     bool     `json:"truncated"`
	PreviousLabel string   `json:"previous_label"` // e.g. 10-01 至 10-21
	Reason        string   `json:"reason"`
}

// DailyPoint is aggregation §4: observed|no_record|future|unavailable. Amounts only for observed days.
type DailyPoint struct {
	BusinessDate    string `json:"business_date"`
	State           string `json:"state"`
	AmountMinor     *int64 `json:"amount_minor"`
	EntryCount      int    `json:"entry_count"`
	CumulativeMinor *int64 `json:"cumulative_minor"`
}

// WeekPoint is aggregation §5. Weeks run Monday 00:00 to Monday 00:00, Asia/Shanghai.
type WeekPoint struct {
	WeekStart    string `json:"week_start"`
	WeekEnd      string `json:"week_end"`
	State        string `json:"state"` // closed|open|future|no_record|unavailable
	AmountMinor  *int64 `json:"amount_minor"`
	EntryCount   int    `json:"entry_count"`
	MonthOverlap bool   `json:"month_overlap"`
}

// MonthPoint is aggregation §6: observed|zero|missing_coverage|unavailable.
type MonthPoint struct {
	Month      string `json:"month"`
	State      string `json:"state"`
	TotalMinor *int64 `json:"total_minor"`
	IsCurrent  bool   `json:"is_current"`
}

// CategoryShare is aggregation §7 in the ui-contract §4 shape. Uncategorized is a virtual row that is always kept.
type CategoryShare struct {
	CategoryID  string   `json:"category_id"`
	Name        string   `json:"name"`
	AmountMinor int64    `json:"amount_minor"`
	Share       *float64 `json:"share"`
	DeltaMinor  *int64   `json:"delta_minor"`
	Direction   string   `json:"direction"` // up|down|flat|unknown
	EntryCount  int      `json:"entry_count"`
}

// PendingItem and PendingQueue are aggregation §8.
type PendingItem struct {
	EntryID       string  `json:"entry_id"`
	BusinessDate  string  `json:"business_date"`
	MerchantName  *string `json:"merchant_name"`
	AmountMinor   int64   `json:"amount_minor"`
	Currency      string  `json:"currency"`
	Direction     string  `json:"direction,omitempty"` // expense|income|refund|transfer; absent in older snapshots
	PendingReason string  `json:"pending_reason"`
}

type PendingGroup struct {
	Direction   string `json:"direction"` // expense|income|refund|transfer
	Currency    string `json:"currency"`  // ISO 4217 e.g. CNY
	Count       int    `json:"count"`
	AmountMinor int64  `json:"amount_minor"`
}

type PendingQueue struct {
	Count       int            `json:"count"`
	AmountMinor *int64         `json:"amount_minor"`
	Cleared     bool           `json:"cleared"`
	Items       []PendingItem  `json:"items"`
	Groups      []PendingGroup `json:"groups,omitempty"`
	Warnings    []string       `json:"warnings,omitempty"`
}

// EntryRow is one row of the ledger screen (ui-contract §3), also used for "recent entries".
type EntryRow struct {
	EntryID        string  `json:"entry_id"`
	BusinessDate   string  `json:"business_date"`
	OccurredAt     string  `json:"occurred_at"`
	MerchantName   *string `json:"merchant_name"`
	CategoryID     *string `json:"category_id"`
	CategoryName   string  `json:"category_name"`
	AccountName    string  `json:"account_name"`
	AmountMinor    int64   `json:"amount_minor"`
	Currency       string  `json:"currency"`
	Direction      string  `json:"direction"`
	Status         string  `json:"status"`
	PendingReason  *string `json:"pending_reason"`
	SourceRefCount int     `json:"source_ref_count"`
	Revision       int     `json:"revision"`
	// Active per-entry settlement (read-only, omitted when the entry is unsettled).
	SettlementCurrency    *string `json:"settlement_currency,omitempty"`
	SettlementAmountMinor *int64  `json:"settlement_amount_minor,omitempty"`
	SettlementMode        *string `json:"settlement_mode,omitempty"`
	SettlementDate        *string `json:"settlement_date,omitempty"`
	EffectiveRateNum      *int64  `json:"effective_rate_num,omitempty"`
	EffectiveRateDen      *int64  `json:"effective_rate_den,omitempty"`
	FXSnapshotID          *string `json:"fx_snapshot_id,omitempty"`
	SettlementRateRef     *string `json:"settlement_rate_ref,omitempty"`
	AttachmentCount       int     `json:"attachment_count,omitempty"`
}

// EffectiveCNYMinor returns the entry's amount in CNY minor units when it is knowable without a
// new FX conversion: a CNY entry is itself, a foreign entry with an active CNY settlement uses
// the settled amount. ok=false means an unsettled foreign entry (stays YUNSHU_CURRENCY_MIXED).
func (e *LedgerEntry) EffectiveCNYMinor() (int64, bool) {
	return EffectiveMinorIn("CNY", e.Currency, e.AmountMinor, e.SettlementCurrency, e.SettlementAmountMinor)
}

// EffectiveMinorIn generalizes the rule to any target currency (e.g. a reimbursement claim currency).
func EffectiveMinorIn(target, currency string, amountMinor int64, settlementCurrency *string, settlementAmountMinor *int64) (int64, bool) {
	if currency == target {
		return amountMinor, true
	}
	if settlementCurrency != nil && *settlementCurrency == target && settlementAmountMinor != nil {
		return *settlementAmountMinor, true
	}
	return 0, false
}

// SourceCoverage is aggregation §9.
type SourceCoverage struct {
	State    string   `json:"state"` // complete|partial|empty|unknown
	Covered  int      `json:"covered"`
	Required int      `json:"required"`
	Sources  []Source `json:"sources"`
}

// Budget is "本月支出占可支配" for the gauge. Unavailable without an income basis (no guessing).
type Budget struct {
	State            string   `json:"state"` // observed|unavailable
	DisposableMinor  *int64   `json:"disposable_minor"`
	SpentMinor       *int64   `json:"spent_minor"`
	Ratio            *float64 `json:"ratio"`
	Basis            string   `json:"basis"`
	UnavailableCause string   `json:"unavailable_cause"`
}

// TodayData is GET /ui/today (ui-contract §2), plus the series the today page charts.
type TodayData struct {
	PeriodLabel    string          `json:"period_label"`
	Mtd            MtdExpense      `json:"mtd"`
	Comparison     Comparison      `json:"comparison"`
	Pending        PendingQueue    `json:"pending"`
	ConfirmedCount int             `json:"confirmed_count"`
	Daily          []DailyPoint    `json:"daily"`
	Weekly         []WeekPoint     `json:"weekly"`
	MonthlyTrend   []MonthPoint    `json:"monthly_trend"`
	Categories     []CategoryShare `json:"categories"`
	RecentEntries  []EntryRow      `json:"recent_entries"`
	SourceCoverage SourceCoverage  `json:"source_coverage"`
	Budget         Budget          `json:"budget"`
}

type TodayScreen struct {
	Meta Meta      `json:"meta"`
	Data TodayData `json:"data"`
}

type EntriesPage struct {
	Meta Meta       `json:"meta"`
	Rows []EntryRow `json:"rows"`
}

// WorkspaceInfo describes which mock dataset the Go side is serving.
type WorkspaceInfo struct {
	Dataset   string        `json:"dataset"`
	Datasets  []DatasetInfo `json:"datasets"`
	AsOf      string        `json:"as_of"`
	Timezone  string        `json:"timezone"`
	GoVersion string        `json:"go_version"`
	Platform  string        `json:"platform"`
}

type DatasetInfo struct {
	Key         string `json:"key"`
	Label       string `json:"label"`
	Description string `json:"description"`
	EntryCount  int    `json:"entry_count"`
}

// LedgerSeed is data for the explicit historical seed only.
type LedgerSeed struct {
	At         time.Time
	Entries    []LedgerEntry
	Accounts   map[string]Account
	Categories []Category
	Sources    []Source
}

var Shanghai = time.FixedZone("Asia/Shanghai", 8*3600)

func NewRequestID() string {
	var b [6]byte
	_, _ = rand.Read(b[:])
	return "req_" + hex.EncodeToString(b[:])
}
