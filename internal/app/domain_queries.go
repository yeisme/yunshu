package app

import (
	"time"

	"yunshu/internal/model"
)

// The domain read queries and reports are split by use case:
//
//	query_common.go         cursors, filter helpers, source coverage
//	query_entries.go        QueryEntries
//	query_subscriptions.go  QuerySubscriptions
//	query_audit.go          QueryAuditEvents
//	reports.go              GenerateReport and its shared helpers
//	reports_ledger.go       daily_check and monthly_review reports
//	reports_holdings.go     subscription, anomaly and investment reports
//
// This file holds the shared page-size bounds and the report DTOs.
// ReportSnapshot stays here because tools/gate/contracts/go-source/money.go
// allowlists its legacy money field names by this file path.

const (
	// DefaultPageSize is the default page size for paginated read queries.
	DefaultPageSize = 50
	// MaxPageSize caps a single paginated read query (CONTRACT.md §3.2).
	MaxPageSize = 100
)

// ReportQuery configures App.GenerateReport (spec/agent-api.md §3).
type ReportQuery struct {
	Report            string `json:"report"`                      // daily_check|monthly_review|subscription|anomaly|investment
	Period            string `json:"period,omitempty"`            // YYYY-MM-DD (daily_check) or YYYY-MM (others)
	Format            string `json:"format,omitempty"`            // json|markdown|csv
	IncludeSensitive  bool   `json:"include_sensitive,omitempty"` // default false
	ReportingCurrency string `json:"reporting_currency,omitempty"`
}

// ReportCategoryTotal aggregates confirmed net spend for a category in int64 minor units.
type ReportCategoryTotal struct {
	CategoryID  string `json:"category_id"`
	AmountMinor int64  `json:"amount_minor"`
	Currency    string `json:"currency"`
	EntryCount  int    `json:"entry_count"`
}

// ReportMerchantTotal aggregates confirmed net spend for a merchant in int64 minor units.
type ReportMerchantTotal struct {
	MerchantName string `json:"merchant_name"`
	AmountMinor  int64  `json:"amount_minor"`
	Currency     string `json:"currency"`
	EntryCount   int    `json:"entry_count"`
}

// ReportSnapshot is the domain-level structured report produced by App.GenerateReport.
type ReportSnapshot struct {
	ReportID  string         `json:"report_id"`
	Report    string         `json:"report"`
	Period    string         `json:"period"`
	Format    string         `json:"format"`
	Status    string         `json:"status"` // complete|partial|empty
	Formula   string         `json:"formula"`
	DataScope string         `json:"data_scope"`
	Coverage  model.Coverage `json:"coverage"`
	Refs      []string       `json:"refs"`
	Warnings  []string       `json:"warnings"`
	AsOf      time.Time      `json:"-"`

	// Report-type specific structured facts (exact int64 minor units; nil = unknown, never 0).
	Currency            string                `json:"currency,omitempty"`
	ConfirmedExpense    *int64                `json:"confirmed_expense_minor"`
	ConfirmedIncome     *int64                `json:"confirmed_income_minor"`
	ConfirmedCount      int                   `json:"confirmed_count"`
	PendingCount        int                   `json:"pending_count"`
	PendingAmount       *int64                `json:"pending_amount_minor"`
	MtdExpense          *int64                `json:"mtd_expense_minor,omitempty"`
	MtdConfirmedCount   int                   `json:"mtd_confirmed_count,omitempty"`
	Categories          []ReportCategoryTotal `json:"categories,omitempty"`
	TopMerchants        []ReportMerchantTotal `json:"top_merchants,omitempty"`
	Entries             []EntrySnapshot       `json:"entries,omitempty"`
	Subscriptions       []model.Subscription  `json:"subscriptions,omitempty"`
	ActiveSubTotal      *int64                `json:"active_subscription_known_total_minor,omitempty"`
	UnknownPriceSubCnt  int                   `json:"unknown_price_subscription_count,omitempty"`
	Anomalies           []model.EventCase     `json:"anomalies,omitempty"`
	PendingReviewCount  int                   `json:"pending_review_count,omitempty"`
	SecurityAssets      []model.Asset         `json:"security_assets,omitempty"`
	SecurityMarketTotal *int64                `json:"security_market_value_minor,omitempty"`
}
