package app

import "yunshu/internal/model"

// LedgerPageQuery selects a desktop ledger view. AsOf fixes its inclusive cutoff.
// Desc defaults to true for business_date and false for other sort columns.
type LedgerPageQuery struct {
	From         string   `json:"from,omitempty"`
	To           string   `json:"to,omitempty"`
	Status       string   `json:"status,omitempty"`
	Keyword      string   `json:"keyword,omitempty"`
	AccountID    string   `json:"account_id,omitempty"`
	CategoryID   string   `json:"category_id,omitempty"`
	MerchantName string   `json:"merchant_name,omitempty"`
	AsOf         string   `json:"as_of,omitempty"`
	Cursor       string   `json:"cursor,omitempty"`
	Sort         string   `json:"sort,omitempty"`
	Desc         *bool    `json:"desc,omitempty"`
	HasEvidence  *bool    `json:"has_evidence,omitempty"`
	TagIDs       []string `json:"tag_ids,omitempty"`
	EntryIDs     []string `json:"entry_ids,omitempty"`
	PageSize     int      `json:"page_size,omitempty"`
	Days         int      `json:"days,omitempty"`
}

type EntryRow struct {
	model.EntryRow
	Tags            []TagBrief `json:"tags,omitempty"`
	SplitCount      int        `json:"split_count,omitempty"`
	TransferGroupID *string    `json:"transfer_group_id,omitempty"`
}
type LedgerPage struct {
	Rows       []EntryRow `json:"rows"`
	Total      int        `json:"total"`
	NextCursor *string    `json:"next_cursor"`
	AsOf       string     `json:"as_of"`
}

type LedgerSummary struct {
	PendingAmountMinor  *int64                  `json:"pending_amount_minor"`
	PendingCurrency     *string                 `json:"pending_currency"`
	ExcludedAmountMinor *int64                  `json:"excluded_amount_minor"`
	ExcludedCurrency    *string                 `json:"excluded_currency"`
	AsOf                string                  `json:"as_of"`
	Total               int                     `json:"total"`
	TotalMinor          *int64                  `json:"total_minor"`
	MissingFX           int                     `json:"missing_fx"`
	StatusCounts        map[string]int          `json:"status_counts"`
	EvidenceCount       int                     `json:"evidence_count"`
	AccountNames        []string                `json:"account_names"`
	Daily               []LedgerDaySummary      `json:"daily"`
	Merchants           []LedgerMerchantSummary `json:"merchants"`
	MerchantRestMinor   int64                   `json:"merchant_rest_minor"`
	MerchantRestCount   int                     `json:"merchant_rest_count"`
	MerchantMissingFX   int                     `json:"merchant_missing_fx"`
	PrevCovered         bool                    `json:"prev_covered"`
	CurrentMinor        *int64                  `json:"current_minor"`
	PreviousMinor       *int64                  `json:"previous_minor"`
	CurrentCoveredDays  int                     `json:"current_covered_days"`
	CurrentMissingFX    int                     `json:"current_missing_fx"`
	DailyMissingFX      int                     `json:"daily_missing_fx"`
	DailyCoveredDays    int                     `json:"daily_covered_days"`
	DailyTotalMinor     int64                   `json:"daily_total_minor"`
	Groups              []LedgerCategoryGroup   `json:"groups"`
}

type LedgerDaySummary struct {
	Date           string `json:"date"`
	State          string `json:"state"`
	ConfirmedMinor int64  `json:"confirmed_minor"`
	PendingMinor   int64  `json:"pending_minor"`
	Count          int    `json:"count"`
}

type LedgerMerchantSummary struct {
	Merchant   string  `json:"merchant"`
	CategoryID *string `json:"category_id"`
	NowMinor   int64   `json:"now_minor"`
	PrevMinor  *int64  `json:"prev_minor"`
	Count      int     `json:"count"`
}

type LedgerCategoryGroup struct {
	CategoryID   string `json:"category_id"`
	CategoryName string `json:"category_name"`
	Count        int    `json:"count"`
	TotalMinor   *int64 `json:"total_minor"`
}
