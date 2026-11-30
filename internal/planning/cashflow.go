package planning

import (
	"sort"
	"strings"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

// CashflowFormula is the immutable formula identifier recorded in cashflow envelopes.
const CashflowFormula = "cashflow-forecast-v1"

// BalanceAnchor represents one confirmed account balance snapshot.
type BalanceAnchor struct {
	SnapshotID        string `json:"snapshot_id"`
	AccountID         string `json:"account_id"`
	AsOf              string `json:"as_of"`
	BalanceMinor      int64  `json:"balance_minor"`
	Currency          string `json:"currency"`
	SourceRef         string `json:"source_ref"`
	StaleAfterSeconds int64  `json:"stale_after_seconds"`
}

// RecurringCashflow describes a deterministic repeating inflow or outflow schedule.
type RecurringCashflow struct {
	RecurringID string `json:"recurring_id"`
	Kind        string `json:"kind"` // income|expense
	Label       string `json:"label"`
	AmountMinor int64  `json:"amount_minor"`
	Currency    string `json:"currency"`
	Cadence     string `json:"cadence"`     // weekly|biweekly|monthly|quarterly|yearly
	AnchorDate  string `json:"anchor_date"` // YYYY-MM-DD
	EndDate     string `json:"end_date,omitempty"`
	Status      string `json:"status"` // active|paused|ended
	SourceRef   string `json:"source_ref,omitempty"`
}

// CashflowSubscription projects active subscription renewals without inventing unknown cycles.
type CashflowSubscription struct {
	SubscriptionID  string `json:"subscription_id"`
	MerchantName    string `json:"merchant_name"`
	PriceMinor      *int64 `json:"price_minor"`
	Currency        string `json:"currency"`
	BillingPeriod   string `json:"billing_period"` // weekly|monthly|quarterly|half_yearly|yearly|irregular|unknown
	NextRenewalAt   string `json:"next_renewal_at,omitempty"`
	LifecycleStatus string `json:"lifecycle_status"` // trial|active|cancelled_pending_end|suspected_stopped|ended
}

// CashflowSource provides confirmed balance anchors, recurring schedules, and subscriptions.
type CashflowSource struct {
	DataScope     string                 `json:"data_scope"`
	Anchors       []BalanceAnchor        `json:"anchors"`
	Recurring     []RecurringCashflow    `json:"recurring"`
	Subscriptions []CashflowSubscription `json:"subscriptions"`
}

// CashflowQuery selects forecast as_of, horizon window (30 or 90 days), and reporting currency.
type CashflowQuery struct {
	AsOf        string `json:"as_of"`
	HorizonDays int    `json:"horizon_days"` // 30 | 90
	Currency    string `json:"currency"`
}

// CashflowEvent is one dated projected inflow or outflow item linked to its source fact.
type CashflowEvent struct {
	EventDate   string `json:"event_date"`
	SourceKind  string `json:"source_kind"` // recurring|subscription
	SourceID    string `json:"source_id"`
	Direction   string `json:"direction"` // income|expense
	Label       string `json:"label"`
	AmountMinor int64  `json:"amount_minor"`
	Currency    string `json:"currency"`
}

// CashflowDay is one calendar day inside the Asia/Shanghai forecast horizon.
type CashflowDay struct {
	BusinessDate string `json:"business_date"`
	InflowMinor  int64  `json:"inflow_minor"`
	OutflowMinor int64  `json:"outflow_minor"`
	ClosingMinor *int64 `json:"closing_minor"` // nil when anchor is unavailable
	State        string `json:"state"`         // projected|unavailable
}

// SafeToSpend reports the lowest balance floor before the next known inflow.
type SafeToSpend struct {
	State            string  `json:"state"` // observed|partial|unavailable
	AmountMinor      *int64  `json:"amount_minor"`
	Currency         string  `json:"currency"`
	Until            *string `json:"until"`
	LowestOn         *string `json:"lowest_on"`
	UnavailableCause string  `json:"unavailable_cause,omitempty"`
}

// CashflowResult holds the projected daily curve, itemized events, and Safe-to-Spend floor.
type CashflowResult struct {
	Currency             string          `json:"currency"`
	HorizonDays          int             `json:"horizon_days"`
	StartingBalanceMinor *int64          `json:"starting_balance_minor"`
	Days                 []CashflowDay   `json:"days"`
	Events               []CashflowEvent `json:"events"`
	SafeToSpend          SafeToSpend     `json:"safe_to_spend"`
}

func parseShanghaiDateOnly(raw string) (time.Time, bool) {
	s := strings.TrimSpace(raw)
	if len(s) >= 10 {
		if t, err := time.ParseInLocation(time.DateOnly, s[:10], model.Shanghai); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

func daysInMonth(year int, month time.Month) int {
	return time.Date(year, month+1, 0, 0, 0, 0, 0, model.Shanghai).Day()
}

// addMonthsClamped shifts anchorDate by months while clamping the day of month
// (e.g. Jan 31 + 1 month -> Feb 28/29).
func addMonthsClamped(anchorDay int, startYear int, startMonth time.Month, deltaMonths int) time.Time {
	mZero := int(startMonth) - 1 + deltaMonths
	y := startYear + mZero/12
	m := time.Month(mZero%12 + 1)
	d := anchorDay
	maxD := daysInMonth(y, m)
	if d > maxD {
		d = maxD
	}
	return time.Date(y, m, d, 0, 0, 0, 0, model.Shanghai)
}

func generateCadenceDates(cadence string, anchorDate, horizonStart, horizonEnd time.Time, endLimit *time.Time) []time.Time {
	effectiveEnd := horizonEnd
	if endLimit != nil && endLimit.Before(effectiveEnd) {
		effectiveEnd = *endLimit
	}
	if effectiveEnd.Before(horizonStart) {
		return nil
	}

	var out []time.Time
	switch cadence {
	case "weekly":
		stepDays := 7
		d := anchorDate
		if d.Before(horizonStart) {
			diffDays := int(horizonStart.Sub(d) / (24 * time.Hour))
			k := (diffDays + stepDays - 1) / stepDays
			d = d.AddDate(0, 0, k*stepDays)
		}
		for !d.After(effectiveEnd) {
			if !d.Before(horizonStart) {
				out = append(out, d)
			}
			d = d.AddDate(0, 0, stepDays)
		}
	case "biweekly":
		stepDays := 14
		d := anchorDate
		if d.Before(horizonStart) {
			diffDays := int(horizonStart.Sub(d) / (24 * time.Hour))
			k := (diffDays + stepDays - 1) / stepDays
			d = d.AddDate(0, 0, k*stepDays)
		}
		for !d.After(effectiveEnd) {
			if !d.Before(horizonStart) {
				out = append(out, d)
			}
			d = d.AddDate(0, 0, stepDays)
		}
	case "monthly", "quarterly", "half_yearly", "yearly":
		stepMonths := 1
		switch cadence {
		case "quarterly":
			stepMonths = 3
		case "half_yearly":
			stepMonths = 6
		case "yearly":
			stepMonths = 12
		}
		anchorDay := anchorDate.Day()
		for step := 0; ; step += stepMonths {
			d := addMonthsClamped(anchorDay, anchorDate.Year(), anchorDate.Month(), step)
			if d.After(effectiveEnd) {
				break
			}
			if !d.Before(horizonStart) {
				out = append(out, d)
			}
		}
	}
	return out
}

func appendUniqueString(dst []string, seen map[string]bool, val string) []string {
	if !seen[val] {
		seen[val] = true
		return append(dst, val)
	}
	return dst
}

// Forecast deterministically computes the 30/90-day cashflow trajectory and
// Safe-to-Spend floor purely from persisted balance anchors, active recurring
// schedules, and active subscriptions without ever modifying ledger actuals.
func Forecast(src CashflowSource, q CashflowQuery) model.Envelope[CashflowResult] {
	horizonDays := q.HorizonDays
	if horizonDays == 0 {
		horizonDays = 30
	}
	asOfTime, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(q.AsOf))
	if err != nil {
		return ledger.ReadError[CashflowResult](time.Date(2026, 11, 29, 0, 0, 0, 0, model.Shanghai), "plan", CashflowFormula, ledger.ErrInvalidArgument)
	}
	asOfTime = asOfTime.In(model.Shanghai)

	if horizonDays != 30 && horizonDays != 90 {
		return ledger.ReadError[CashflowResult](asOfTime, "plan", CashflowFormula, ledger.ErrInvalidArgument)
	}

	currency := strings.TrimSpace(q.Currency)
	if currency == "" {
		currency = "CNY"
	}
	scope := strings.TrimSpace(src.DataScope)
	if scope == "" {
		scope = "cashflow"
	}

	horizonStart := time.Date(asOfTime.Year(), asOfTime.Month(), asOfTime.Day(), 0, 0, 0, 0, model.Shanghai)
	horizonEnd := horizonStart.AddDate(0, 0, horizonDays-1)

	seenRefs := map[string]bool{}
	seenWarnings := map[string]bool{}
	refs := []string{}
	warnings := []string{}

	var startingBalance int64
	hasValidAnchor := false
	hasStaleAnchor := false
	hasMixedAnchor := false
	for _, a := range src.Anchors {
		if a.Currency != currency {
			hasMixedAnchor = true
			continue
		}
		anchorTime, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(a.AsOf))
		if err != nil || anchorTime.After(asOfTime) {
			continue
		}
		if a.StaleAfterSeconds > 0 && asOfTime.Sub(anchorTime) > time.Duration(a.StaleAfterSeconds)*time.Second {
			hasStaleAnchor = true
			warnings = appendUniqueString(warnings, seenWarnings, "anchor_stale:"+a.SnapshotID)
			continue
		}
		hasValidAnchor = true
		startingBalance += a.BalanceMinor
		refs = appendUniqueString(refs, seenRefs, a.SnapshotID)
	}

	if hasMixedAnchor {
		warnings = appendUniqueString(warnings, seenWarnings, "currency_mixed")
	}

	days := make([]CashflowDay, horizonDays)
	for i := 0; i < horizonDays; i++ {
		d := horizonStart.AddDate(0, 0, i)
		days[i] = CashflowDay{
			BusinessDate: d.Format(time.DateOnly),
			State:        "unavailable",
		}
	}

	if !hasValidAnchor {
		cause := "missing_balance_anchor"
		if hasStaleAnchor {
			cause = "balance_anchor_stale"
		}
		result := CashflowResult{
			Currency:    currency,
			HorizonDays: horizonDays,
			Days:        days,
			Events:      []CashflowEvent{},
			SafeToSpend: SafeToSpend{
				State:            "unavailable",
				Currency:         currency,
				UnavailableCause: cause,
			},
		}
		cov := model.EmptyCoverage()
		return model.Envelope[CashflowResult]{
			RequestID: model.NewRequestID(),
			State:     model.StateEmpty,
			Data:      &result,
			AsOf:      asOfTime.Format(time.RFC3339Nano),
			Timezone:  model.Shanghai.String(),
			DataScope: scope,
			Coverage:  cov,
			Formula:   CashflowFormula,
			Refs:      refs,
			Warnings:  warnings,
		}
	}

	events := []CashflowEvent{}
	partial := hasMixedAnchor

	// Project active recurring cashflows.
	recurringSorted := append([]RecurringCashflow{}, src.Recurring...)
	sort.Slice(recurringSorted, func(i, j int) bool { return recurringSorted[i].RecurringID < recurringSorted[j].RecurringID })
	for _, r := range recurringSorted {
		if r.Status != "active" || r.AmountMinor <= 0 {
			continue
		}
		if r.Currency != currency {
			partial = true
			warnings = appendUniqueString(warnings, seenWarnings, "currency_mixed")
			continue
		}
		anchorDate, ok := parseShanghaiDateOnly(r.AnchorDate)
		if !ok {
			partial = true
			warnings = appendUniqueString(warnings, seenWarnings, "period_unknown")
			continue
		}
		var endLimit *time.Time
		if strings.TrimSpace(r.EndDate) != "" {
			if el, ok := parseShanghaiDateOnly(r.EndDate); ok {
				endLimit = &el
			}
		}
		dates := generateCadenceDates(r.Cadence, anchorDate, horizonStart, horizonEnd, endLimit)
		if len(dates) == 0 && r.Cadence != "weekly" && r.Cadence != "biweekly" && r.Cadence != "monthly" && r.Cadence != "quarterly" && r.Cadence != "yearly" {
			partial = true
			warnings = appendUniqueString(warnings, seenWarnings, "period_unknown")
			continue
		}
		dir := "expense"
		if r.Kind == "income" {
			dir = "income"
		}
		refs = appendUniqueString(refs, seenRefs, r.RecurringID)
		for _, d := range dates {
			events = append(events, CashflowEvent{
				EventDate:   d.Format(time.DateOnly),
				SourceKind:  "recurring",
				SourceID:    r.RecurringID,
				Direction:   dir,
				Label:       r.Label,
				AmountMinor: r.AmountMinor,
				Currency:    currency,
			})
		}
	}

	// Project active subscriptions.
	subsSorted := append([]CashflowSubscription{}, src.Subscriptions...)
	sort.Slice(subsSorted, func(i, j int) bool { return subsSorted[i].SubscriptionID < subsSorted[j].SubscriptionID })
	for _, sub := range subsSorted {
		if sub.LifecycleStatus != "active" && sub.LifecycleStatus != "trial" {
			continue
		}
		if sub.Currency != currency {
			partial = true
			warnings = appendUniqueString(warnings, seenWarnings, "currency_mixed")
			continue
		}
		if sub.BillingPeriod == "irregular" || sub.BillingPeriod == "unknown" || sub.PriceMinor == nil {
			partial = true
			warnings = appendUniqueString(warnings, seenWarnings, "period_unknown")
			continue
		}
		anchorDate, ok := parseShanghaiDateOnly(sub.NextRenewalAt)
		if !ok {
			partial = true
			warnings = appendUniqueString(warnings, seenWarnings, "period_unknown")
			continue
		}
		dates := generateCadenceDates(sub.BillingPeriod, anchorDate, horizonStart, horizonEnd, nil)
		refs = appendUniqueString(refs, seenRefs, sub.SubscriptionID)
		for _, d := range dates {
			events = append(events, CashflowEvent{
				EventDate:   d.Format(time.DateOnly),
				SourceKind:  "subscription",
				SourceID:    sub.SubscriptionID,
				Direction:   "expense",
				Label:       sub.MerchantName,
				AmountMinor: *sub.PriceMinor,
				Currency:    currency,
			})
		}
	}

	sort.Slice(events, func(i, j int) bool {
		if events[i].EventDate != events[j].EventDate {
			return events[i].EventDate < events[j].EventDate
		}
		if events[i].Direction != events[j].Direction {
			return events[i].Direction < events[j].Direction
		}
		if events[i].SourceKind != events[j].SourceKind {
			return events[i].SourceKind < events[j].SourceKind
		}
		return events[i].SourceID < events[j].SourceID
	})

	dayIdx := make(map[string]int, horizonDays)
	for i := range days {
		dayIdx[days[i].BusinessDate] = i
	}
	for _, ev := range events {
		idx, ok := dayIdx[ev.EventDate]
		if !ok {
			continue
		}
		if ev.Direction == "income" {
			days[idx].InflowMinor += ev.AmountMinor
		} else {
			days[idx].OutflowMinor += ev.AmountMinor
		}
	}

	running := startingBalance
	for i := range days {
		running += days[i].InflowMinor - days[i].OutflowMinor
		closing := running
		days[i].ClosingMinor = &closing
		days[i].State = "projected"
	}

	// Next known inflow date after D0 (if any), else end of horizon.
	untilDate := days[len(days)-1].BusinessDate
	untilIdx := len(days) - 1
	for i := 1; i < len(days); i++ {
		if days[i].InflowMinor > 0 {
			untilDate = days[i].BusinessDate
			untilIdx = i
			break
		}
	}

	minClosing := *days[0].ClosingMinor
	lowestOn := days[0].BusinessDate
	for i := 1; i <= untilIdx; i++ {
		if *days[i].ClosingMinor < minClosing {
			minClosing = *days[i].ClosingMinor
			lowestOn = days[i].BusinessDate
		}
	}

	safeState := "observed"
	envelopeState := model.StateComplete
	if partial {
		safeState = "partial"
		envelopeState = model.StatePartial
	}
	startBalCopy := startingBalance
	safeAmount := minClosing
	cov := model.EmptyCoverage()
	cov.CoveredDays = horizonDays

	result := CashflowResult{
		Currency:             currency,
		HorizonDays:          horizonDays,
		StartingBalanceMinor: &startBalCopy,
		Days:                 days,
		Events:               events,
		SafeToSpend: SafeToSpend{
			State:       safeState,
			AmountMinor: &safeAmount,
			Currency:    currency,
			Until:       &untilDate,
			LowestOn:    &lowestOn,
		},
	}

	return model.Envelope[CashflowResult]{
		RequestID: model.NewRequestID(),
		State:     envelopeState,
		Data:      &result,
		AsOf:      asOfTime.Format(time.RFC3339Nano),
		Timezone:  model.Shanghai.String(),
		DataScope: scope,
		Coverage:  cov,
		Formula:   CashflowFormula,
		Refs:      refs,
		Warnings:  warnings,
	}
}
