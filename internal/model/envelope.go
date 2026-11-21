package model

const (
	StateComplete = "complete"
	StateEmpty    = "empty"
	StatePartial  = "partial"
	StateError    = "error"
)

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

// MtdPayload and TodayPayload omit the legacy nested Meta.
type MtdPayload struct {
	PeriodLabel string `json:"period_label"`
	MonthStart  string `json:"month_start"`
	PeriodEnd   string `json:"period_end"`
	TotalMinor  *int64 `json:"total_minor"`
	Currency    string `json:"currency"`
	EntryCount  int    `json:"entry_count"`
}

// TodayPayload is the ledger.today data without nested Meta.
type TodayPayload struct {
	PeriodLabel    string          `json:"period_label"`
	Mtd            MtdPayload      `json:"mtd"`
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

func TodayPayloadFromLegacy(data TodayData) TodayPayload {
	m := data.Mtd
	return TodayPayload{PeriodLabel: data.PeriodLabel, Mtd: MtdPayload{
		PeriodLabel: m.PeriodLabel, MonthStart: m.MonthStart, PeriodEnd: m.PeriodEnd,
		TotalMinor: m.TotalMinor, Currency: m.Currency, EntryCount: m.EntryCount},
		Comparison: data.Comparison, Pending: data.Pending, ConfirmedCount: data.ConfirmedCount,
		Daily: data.Daily, Weekly: data.Weekly, MonthlyTrend: data.MonthlyTrend,
		Categories: data.Categories, RecentEntries: data.RecentEntries, SourceCoverage: data.SourceCoverage, Budget: data.Budget}
}
