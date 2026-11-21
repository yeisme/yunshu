package model

import "time"

const (
	StateComplete = "complete"
	StateEmpty    = "empty"
	StatePartial  = "partial"
	StateError    = "error"
)

type Route string

const (
	RouteToday         Route = "/today"
	RouteLedger        Route = "/ledger"
	RouteReview        Route = "/review"
	RouteSubscriptions Route = "/subscriptions"
	RouteGoals         Route = "/goals"
	RouteBalance       Route = "/balance"
)

var Routes = []Route{RouteToday, RouteLedger, RouteReview, RouteSubscriptions, RouteGoals, RouteBalance}

func (r Route) Label() string {
	switch r {
	case RouteToday:
		return "今日"
	case RouteLedger:
		return "账本"
	case RouteReview:
		return "回顾"
	case RouteSubscriptions:
		return "订阅"
	case RouteGoals:
		return "目标"
	case RouteBalance:
		return "资产负债"
	default:
		return string(r)
	}
}

func (r Route) IsNative() bool { return r == RouteToday }

type Envelope[T any] struct {
	RequestID string   `json:"request_id"`
	State     string   `json:"state"`
	Data      *T       `json:"data"`
	AsOf      string   `json:"as_of"`
	Coverage  Coverage `json:"coverage"`
	Formula   string   `json:"formula"`
	Refs      []string `json:"refs"`
	Warnings  []string `json:"warnings"`
	Error     *Error   `json:"error"`
}

type Coverage struct {
	CoveredDays   int              `json:"covered_days"`
	MissingRanges []DateRange      `json:"missing_ranges"`
	Sources       []CoverageSource `json:"sources"`
}

type DateRange struct {
	From   string `json:"from"`
	To     string `json:"to"`
	Reason string `json:"reason"`
}

type CoverageSource struct {
	SourceID      string  `json:"source_id"`
	Name          string  `json:"name"`
	Status        string  `json:"status"`
	CoverageStart *string `json:"coverage_start"`
	CoverageEnd   *string `json:"coverage_end"`
	LastSuccessAt *string `json:"last_success_at"`
}

type Error struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	Retryable bool   `json:"retryable"`
}

type MtdExpense struct {
	TotalMinor *int64 `json:"total_minor"`
	Currency   string `json:"currency"`
}

type Comparison struct {
	State        string   `json:"state"`
	CurrentMinor *int64   `json:"current_minor"`
	DeltaMinor   *int64   `json:"delta_minor"`
	Ratio        *float64 `json:"ratio"`
	Reason       string   `json:"reason"`
}

type DailyPoint struct {
	BusinessDate string `json:"business_date"`
	State        string `json:"state"`
	AmountMinor  *int64 `json:"amount_minor"`
}

type EntryRow struct {
	EntryID      string  `json:"entry_id"`
	OccurredAt   string  `json:"occurred_at"`
	MerchantName *string `json:"merchant_name"`
	AmountMinor  int64   `json:"amount_minor"`
	Currency     string  `json:"currency"`
	Status       string  `json:"status"`
}

type TodayData struct {
	PeriodLabel   string       `json:"period_label"`
	Mtd           MtdExpense   `json:"mtd"`
	Comparison    Comparison   `json:"comparison"`
	Daily         []DailyPoint `json:"daily"`
	RecentEntries []EntryRow   `json:"recent_entries"`
}

func EmptyToday() Envelope[TodayData] {
	return Envelope[TodayData]{RequestID: "req_empty", State: StateEmpty, Data: &TodayData{Daily: []DailyPoint{}, RecentEntries: []EntryRow{}}, AsOf: time.Now().Format(time.RFC3339), Refs: []string{}, Warnings: []string{}}
}

func ErrorToday(code, message string, retryable bool) Envelope[TodayData] {
	return Envelope[TodayData]{RequestID: "req_error", State: StateError, Refs: []string{}, Warnings: []string{}, Error: &Error{Code: code, Message: message, Retryable: retryable}}
}
