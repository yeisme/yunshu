package model

// MonthReview is the shared read model for the calendar, printed folio and
// local image exports. Money is in CNY minor units at the selected cutoff.
type MonthReview struct {
	Month      string          `json:"month"`
	AsOf       string          `json:"as_of"`
	Totals     ReviewTotals    `json:"totals"`
	Days       []ReviewDay     `json:"days"`
	Categories []CategoryShare `json:"categories"`
	Comparison Comparison      `json:"comparison"`
	Coverage   Coverage        `json:"coverage"`
}

type ReviewDay struct {
	Date    string       `json:"date"`
	State   string       `json:"state"` // observed | no_record | unavailable | future
	Covered bool         `json:"covered"`
	Totals  ReviewTotals `json:"totals"`
}

// EntryCount follows MonthSpend: priced confirmed expenses and refunds only.
// Other directions/statuses are separate so pending and unpriced entries are
// discoverable without adding their values to confirmed subtotals.
type ReviewTotals struct {
	ExpenseMinor    int64 `json:"expense_minor"`
	RefundMinor     int64 `json:"refund_minor"`
	IncomeMinor     int64 `json:"income_minor"`
	NetExpenseMinor int64 `json:"net_expense_minor"`
	BalanceMinor    int64 `json:"balance_minor"`
	EntryCount      int   `json:"entry_count"`
	IncomeCount     int   `json:"income_count"`
	PendingCount    int   `json:"pending_count"`
	MissingFXCount  int   `json:"missing_fx_count"`
	TransferCount   int   `json:"transfer_count"`
	ExcludedCount   int   `json:"excluded_count"`
}
