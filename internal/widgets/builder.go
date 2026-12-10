package widgets

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

// BuildOptions configures BuildSnapshot.
type BuildOptions struct {
	Clock         func() time.Time
	Currency      string
	PrivacyMasked bool
	QuickPresets  []WidgetQuickPreset
	StaleAfterSec int
	ProfileID     string
	SyncSummary   *WidgetSyncSummary
}

// BuildSnapshot constructs a fresh WidgetSnapshotV1 from real SQLite data, enforcing:
//   - Asia/Shanghai business calendar dates via injected Clock
//   - Single reporting currency (never adds across mixed currencies)
//   - Unknown != 0 (nil *_minor pointers & explicit state="empty"|"partial"|"complete")
//   - PrivacyMasked=true strips all *_minor pointers and masks all display strings as "¥••••"
func BuildSnapshot(ctx context.Context, st *store.Store, opts BuildOptions) (WidgetSnapshotV1, error) {
	if st == nil {
		return WidgetSnapshotV1{}, errors.New("widgets: store is required")
	}
	if opts.Clock == nil {
		return WidgetSnapshotV1{}, errors.New("widgets: clock is required")
	}
	if ctx == nil {
		ctx = context.Background()
	}

	asOf := opts.Clock().In(model.Shanghai)
	asOfDate := asOf.Format(time.DateOnly)
	monthStr := asOf.Format("2006-01")
	monthStart := monthStr + "-01"

	ccy := strings.ToUpper(strings.TrimSpace(opts.Currency))
	if len(ccy) != 3 {
		ccy = "CNY"
	}
	staleAfter := opts.StaleAfterSec
	if staleAfter <= 0 {
		staleAfter = DefaultStaleAfterSec
	}
	presets := opts.QuickPresets
	if len(presets) == 0 {
		presets = DefaultQuickPresets()
	}
	profileID := strings.TrimSpace(opts.ProfileID)
	if profileID == "" {
		profileID = "default"
	}

	// Ensure dataset snapshot loads cleanly (validates store consistency at asOf).
	if _, err := st.Dataset(asOf); err != nil {
		return WidgetSnapshotV1{}, fmt.Errorf("widgets: load dataset: %w", err)
	}

	appSvc := app.New(st, app.WithClock(opts.Clock))
	budgetReport, err := appSvc.BudgetStatus(ctx, monthStr)
	if err != nil {
		return WidgetSnapshotV1{}, fmt.Errorf("widgets: budget status: %w", err)
	}
	subsResult, err := appSvc.QuerySubscriptions(ctx, app.SubscriptionQuery{
		Status:   "all",
		PageSize: 100,
	})
	if err != nil {
		return WidgetSnapshotV1{}, fmt.Errorf("widgets: query subscriptions: %w", err)
	}

	var (
		monthExpenseMinor int64
		todayExpenseMinor int64
		ccyConfirmedCount int
		pendingCount      int
		recentEntries     []WidgetEntryItem
		syncSummary       WidgetSyncSummary
		upcomingBills     []WidgetUpcomingItem
	)

	err = st.WithReadTx(ctx, func(tx *sql.Tx) error {
		// 1. Single-currency confirmed expense/refund aggregates for current month & today.
		rows, err := tx.QueryContext(ctx, `
			SELECT business_date, direction, amount_minor
			FROM ledger_entries
			WHERE status = 'confirmed'
			  AND currency = ?
			  AND business_date >= ? AND business_date <= ?
			  AND direction IN ('expense', 'refund')`,
			ccy, monthStart, asOfDate)
		if err != nil {
			return err
		}
		for rows.Next() {
			var bDate, dir string
			var amt int64
			if err := rows.Scan(&bDate, &dir, &amt); err != nil {
				rows.Close()
				return err
			}
			ccyConfirmedCount++
			delta := amt
			if dir == "refund" {
				delta = -amt
			}
			monthExpenseMinor += delta
			if bDate == asOfDate {
				todayExpenseMinor += delta
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		if monthExpenseMinor < 0 {
			monthExpenseMinor = 0
		}
		if todayExpenseMinor < 0 {
			todayExpenseMinor = 0
		}

		// 2. Pending entries count.
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM ledger_entries WHERE status = 'pending'`).Scan(&pendingCount); err != nil {
			return err
		}

		// 3. Recent 5 active (confirmed or pending) entries.
		recentRows, err := tx.QueryContext(ctx, `
			SELECT e.entry_id, COALESCE(e.merchant_name, ''), COALESCE(c.name, '未分类'),
			       e.direction, e.amount_minor, e.currency, e.status, e.business_date
			FROM ledger_entries e
			LEFT JOIN category c ON c.category_id = e.category_id
			WHERE e.status IN ('confirmed', 'pending')
			ORDER BY e.occurred_at_epoch_ms DESC, e.entry_id DESC
			LIMIT 5`)
		if err != nil {
			return err
		}
		for recentRows.Next() {
			var id, merchant, catName, dir, entryCcy, status, bDate string
			var amt int64
			if err := recentRows.Scan(&id, &merchant, &catName, &dir, &amt, &entryCcy, &status, &bDate); err != nil {
				recentRows.Close()
				return err
			}
			if strings.TrimSpace(merchant) == "" {
				merchant = catName
			}
			amtCopy := amt
			recentEntries = append(recentEntries, WidgetEntryItem{
				EntryID:      id,
				Merchant:     merchant,
				CategoryName: catName,
				Direction:    dir,
				AmountMinor:  &amtCopy,
				DisplayText:  formatSignedMoney(amt, entryCcy, dir),
				Status:       status,
				BusinessDate: bDate,
			})
		}
		recentRows.Close()
		if err := recentRows.Err(); err != nil {
			return err
		}

		// 4. Recurring expense cashflows due in next 14 days (in addition to subscriptions).
		if hasTableTx(ctx, tx, "recurring_cashflow") {
			rRows, rerr := tx.QueryContext(ctx, `
				SELECT recurring_id, label, amount_minor, currency, cadence, anchor_date, end_date
				FROM recurring_cashflow
				WHERE status = 'active' AND kind = 'expense'`)
			if rerr == nil {
				for rRows.Next() {
					var rid, label, rCcy, cadence, anchor string
					var endDate sql.NullString
					var amt int64
					if err := rRows.Scan(&rid, &label, &amt, &rCcy, &cadence, &anchor, &endDate); err != nil {
						rRows.Close()
						return err
					}
					due, daysLeft, ok := nextRecurringDue(anchor, endDate.String, cadence, asOf, 14)
					if !ok {
						continue
					}
					amtCopy := amt
					upcomingBills = append(upcomingBills, WidgetUpcomingItem{
						ID:          rid,
						Kind:        "recurring",
						Title:       label,
						DueDate:     due,
						DaysLeft:    daysLeft,
						AmountMinor: &amtCopy,
						DisplayText: FormatMoney(amt, rCcy),
						Currency:    rCcy,
					})
				}
				rRows.Close()
			}
		}

		// 5. Sync summary (from opts or local sync_* tables when installed).
		if opts.SyncSummary != nil {
			syncSummary = *opts.SyncSummary
		} else {
			syncSummary = loadSyncSummaryTx(ctx, tx, profileID)
		}
		return nil
	})
	if err != nil {
		return WidgetSnapshotV1{}, err
	}

	// Build upcoming subscription bills within [asOfDate, asOfDate + 14 days].
	todayMidnight := time.Date(asOf.Year(), asOf.Month(), asOf.Day(), 0, 0, 0, 0, model.Shanghai)
	for _, sub := range subsResult.Items {
		if sub.LifecycleStatus == "ended" || sub.LifecycleStatus == "suspected_stopped" {
			continue
		}
		if sub.NextRenewalAt == nil || strings.TrimSpace(*sub.NextRenewalAt) == "" {
			continue
		}
		dueTime, ok := parseShanghaiDateOrTimestamp(*sub.NextRenewalAt)
		if !ok {
			continue
		}
		dueMidnight := time.Date(dueTime.Year(), dueTime.Month(), dueTime.Day(), 0, 0, 0, 0, model.Shanghai)
		daysLeft := int(dueMidnight.Sub(todayMidnight).Hours() / 24)
		if daysLeft < 0 || daysLeft > 14 {
			continue
		}
		title := sub.MerchantName
		if sub.PlanName != nil && strings.TrimSpace(*sub.PlanName) != "" {
			title = fmt.Sprintf("%s · %s", sub.MerchantName, strings.TrimSpace(*sub.PlanName))
		}
		var amtPtr *int64
		amtText := "金额待定"
		if sub.PriceMinor != nil {
			v := *sub.PriceMinor
			amtPtr = &v
			amtText = FormatMoney(v, sub.Currency)
		}
		upcomingBills = append(upcomingBills, WidgetUpcomingItem{
			ID:          sub.SubscriptionID,
			Kind:        "subscription",
			Title:       title,
			DueDate:     dueMidnight.Format(time.DateOnly),
			DaysLeft:    daysLeft,
			AmountMinor: amtPtr,
			DisplayText: amtText,
			Currency:    sub.Currency,
		})
	}
	sort.Slice(upcomingBills, func(i, j int) bool {
		if upcomingBills[i].DaysLeft != upcomingBills[j].DaysLeft {
			return upcomingBills[i].DaysLeft < upcomingBills[j].DaysLeft
		}
		return upcomingBills[i].ID < upcomingBills[j].ID
	})
	if len(upcomingBills) > 5 {
		upcomingBills = upcomingBills[:5]
	}

	// Build Budget card strictly in reporting currency (never mix currencies).
	budgetCard := buildBudgetCard(budgetReport, ccy, monthExpenseMinor)

	// Build Today card strictly obeying Unknown != 0.
	todayCard := WidgetTodayCard{
		State:           "empty",
		MonthSpendText:  "—",
		TodaySpendText:  "—",
		SafeToSpendText: "—",
		PendingCount:    pendingCount,
	}

	hasOverallBudget := budgetCard.LimitMinor != nil
	if ccyConfirmedCount > 0 || hasOverallBudget {
		mCopy := monthExpenseMinor
		tCopy := todayExpenseMinor
		todayCard.MonthExpenseMinor = &mCopy
		todayCard.MonthSpendText = FormatMoney(monthExpenseMinor, ccy)
		todayCard.TodayExpenseMinor = &tCopy
		todayCard.TodaySpendText = FormatMoney(todayExpenseMinor, ccy)

		if hasOverallBudget {
			safe := *budgetCard.LimitMinor - monthExpenseMinor
			if safe < 0 {
				safe = 0
			}
			todayCard.SafeToSpendMinor = &safe
			todayCard.SafeToSpendText = FormatMoney(safe, ccy)
			todayCard.State = "complete"
		} else {
			// No overall budget configured -> safe-to-spend is genuinely unknown (nil, never fake 0).
			todayCard.SafeToSpendMinor = nil
			todayCard.SafeToSpendText = "未设预算"
			todayCard.State = "partial"
		}
	}

	if recentEntries == nil {
		recentEntries = []WidgetEntryItem{}
	}
	if upcomingBills == nil {
		upcomingBills = []WidgetUpcomingItem{}
	}

	snap := WidgetSnapshotV1{
		SchemaVersion: SnapshotSchemaVersion,
		GeneratedAt:   asOf.Format(time.RFC3339),
		AsOfDate:      asOfDate,
		StaleAfterSec: staleAfter,
		Currency:      ccy,
		PrivacyMasked: false,
		Today:         todayCard,
		Plan:          budgetCard,
		UpcomingBills: upcomingBills,
		RecentEntries: recentEntries,
		QuickPresets:  presets,
		SyncSummary:   syncSummary,
	}

	if opts.PrivacyMasked {
		snap = ApplyPrivacyMask(snap)
	}
	return snap, nil
}

// ApplyPrivacyMask returns a privacy-hardened copy of snap where all *_minor pointers are nil
// (omitted from JSON) and all monetary display strings are masked as "¥••••" (or "<sym>••••").
func ApplyPrivacyMask(snap WidgetSnapshotV1) WidgetSnapshotV1 {
	masked := maskCurrencyText(snap.Currency)
	snap.PrivacyMasked = true

	snap.Today.MonthExpenseMinor = nil
	snap.Today.TodayExpenseMinor = nil
	snap.Today.SafeToSpendMinor = nil
	snap.Today.MonthSpendText = masked
	snap.Today.TodaySpendText = masked
	snap.Today.SafeToSpendText = masked

	snap.Plan.LimitMinor = nil
	snap.Plan.SpentMinor = nil
	if snap.Plan.State != "empty" {
		snap.Plan.RemainingText = "剩余 " + masked
	} else {
		snap.Plan.RemainingText = masked
	}
	if len(snap.Plan.TopCategories) > 0 {
		cats := make([]WidgetCategoryProgress, len(snap.Plan.TopCategories))
		for i, c := range snap.Plan.TopCategories {
			c.SpentText = masked
			cats[i] = c
		}
		snap.Plan.TopCategories = cats
	}

	if len(snap.UpcomingBills) > 0 {
		bills := make([]WidgetUpcomingItem, len(snap.UpcomingBills))
		for i, b := range snap.UpcomingBills {
			b.AmountMinor = nil
			b.DisplayText = maskCurrencyText(b.Currency)
			bills[i] = b
		}
		snap.UpcomingBills = bills
	}

	if len(snap.RecentEntries) > 0 {
		entries := make([]WidgetEntryItem, len(snap.RecentEntries))
		for i, e := range snap.RecentEntries {
			e.AmountMinor = nil
			e.DisplayText = masked
			entries[i] = e
		}
		snap.RecentEntries = entries
	}
	return snap
}

func buildBudgetCard(report app.BudgetStatusReport, ccy string, singleCcyMonthExpense int64) WidgetBudgetCard {
	card := WidgetBudgetCard{
		State:         "empty",
		RemainingText: "未设预算",
		TopCategories: []WidgetCategoryProgress{},
	}

	var matchingCats []app.BudgetProgress
	for _, cat := range report.Categories {
		if !cat.Enabled || cat.Currency != ccy {
			continue
		}
		matchingCats = append(matchingCats, cat)
	}
	sort.Slice(matchingCats, func(i, j int) bool {
		if matchingCats[i].UsageBp != matchingCats[j].UsageBp {
			return matchingCats[i].UsageBp > matchingCats[j].UsageBp
		}
		if matchingCats[i].SpentMinor != matchingCats[j].SpentMinor {
			return matchingCats[i].SpentMinor > matchingCats[j].SpentMinor
		}
		return matchingCats[i].CategoryID < matchingCats[j].CategoryID
	})
	limit := min(3, len(matchingCats))
	for i := 0; i < limit; i++ {
		c := matchingCats[i]
		name := c.CategoryName
		if name == "" {
			name = c.CategoryID
		}
		card.TopCategories = append(card.TopCategories, WidgetCategoryProgress{
			CategoryID:  c.CategoryID,
			Name:        name,
			UsedPercent: roundBPToPercent(c.UsageBp),
			SpentText:   FormatMoney(c.SpentMinor, ccy),
			Status:      c.Status,
		})
	}

	if report.Overall != nil && report.Overall.Enabled && report.Overall.Currency == ccy {
		effLimit := report.Overall.EffectiveLimitMinor
		if effLimit <= 0 {
			effLimit = report.Overall.LimitMinor
		}
		spent := singleCcyMonthExpense
		rem := effLimit - spent
		usedPct := 0
		if effLimit > 0 {
			usedPct = int((spent*100 + effLimit/2) / effLimit)
			if usedPct < 0 {
				usedPct = 0
			}
		}
		remText := "剩余 " + FormatMoney(rem, ccy)
		if rem < 0 {
			remText = "已超支 " + FormatMoney(-rem, ccy)
		}
		card.State = "complete"
		card.LimitMinor = &effLimit
		card.SpentMinor = &spent
		card.UsedPercent = usedPct
		card.RemainingText = remText
	} else if len(card.TopCategories) > 0 {
		card.State = "partial"
		card.RemainingText = "未设总预算"
	}

	return card
}

func roundBPToPercent(bp int) int {
	if bp <= 0 {
		return 0
	}
	return (bp + 50) / 100
}

func hasTableTx(ctx context.Context, tx *sql.Tx, name string) bool {
	var ok bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?)`, name).Scan(&ok); err != nil {
		return false
	}
	return ok
}

func loadSyncSummaryTx(ctx context.Context, tx *sql.Tx, profileID string) WidgetSyncSummary {
	summary := WidgetSyncSummary{
		Mode:   "local_only",
		Status: "idle",
	}
	if !hasTableTx(ctx, tx, "sync_state") {
		return summary
	}
	var hubID, hubURL, status, lastSynced string
	err := tx.QueryRowContext(ctx,
		`SELECT hub_id, hub_url, status, last_synced_at FROM sync_state WHERE profile_id = ?`,
		profileID,
	).Scan(&hubID, &hubURL, &status, &lastSynced)
	if err == nil {
		if hubID != "" && hubURL != "" && status != "disconnected" {
			summary.Mode = "paired"
		}
		if status != "" {
			summary.Status = status
		}
		summary.LastSyncedAt = lastSynced
	}
	if hasTableTx(ctx, tx, "sync_outbox") {
		_ = tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM sync_outbox WHERE profile_id = ? AND pushed_at IS NULL`,
			profileID,
		).Scan(&summary.PendingPushCount)
	}
	if hasTableTx(ctx, tx, "sync_conflicts") {
		_ = tx.QueryRowContext(ctx,
			`SELECT COUNT(*) FROM sync_conflicts WHERE profile_id = ? AND status = 'open'`,
			profileID,
		).Scan(&summary.OpenConflictsCount)
	}
	return summary
}

func parseShanghaiDateOrTimestamp(raw string) (time.Time, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Time{}, false
	}
	if len(s) == 10 {
		if t, err := time.ParseInLocation(time.DateOnly, s, model.Shanghai); err == nil {
			return t, true
		}
	}
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t.In(model.Shanghai), true
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t.In(model.Shanghai), true
	}
	if len(s) >= 10 {
		if t, err := time.ParseInLocation(time.DateOnly, s[:10], model.Shanghai); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

func nextRecurringDue(anchorStr, endStr, cadence string, asOf time.Time, horizonDays int) (string, int, bool) {
	anchor, err := time.ParseInLocation(time.DateOnly, strings.TrimSpace(anchorStr), model.Shanghai)
	if err != nil {
		return "", 0, false
	}
	var endLimit time.Time
	hasEnd := false
	if strings.TrimSpace(endStr) != "" {
		if t, err := time.ParseInLocation(time.DateOnly, strings.TrimSpace(endStr), model.Shanghai); err == nil {
			endLimit = t
			hasEnd = true
		}
	}
	today := time.Date(asOf.Year(), asOf.Month(), asOf.Day(), 0, 0, 0, 0, model.Shanghai)
	maxDate := today.AddDate(0, 0, horizonDays)

	cur := anchor
	for steps := 0; steps < 2000 && cur.Before(today); steps++ {
		next, ok := stepCadence(cur, cadence)
		if !ok || !next.After(cur) {
			return "", 0, false
		}
		cur = next
	}
	if cur.Before(today) || cur.After(maxDate) {
		return "", 0, false
	}
	if hasEnd && cur.After(endLimit) {
		return "", 0, false
	}
	daysLeft := int(cur.Sub(today).Hours() / 24)
	return cur.Format(time.DateOnly), daysLeft, true
}

func stepCadence(d time.Time, cadence string) (time.Time, bool) {
	switch cadence {
	case "weekly":
		return d.AddDate(0, 0, 7), true
	case "biweekly":
		return d.AddDate(0, 0, 14), true
	case "monthly":
		return d.AddDate(0, 1, 0), true
	case "quarterly":
		return d.AddDate(0, 3, 0), true
	case "half_yearly":
		return d.AddDate(0, 6, 0), true
	case "yearly":
		return d.AddDate(1, 0, 0), true
	default:
		return time.Time{}, false
	}
}

// CurrencySymbol maps common ISO 4217 currency codes to compact display symbols.
func CurrencySymbol(ccy string) string {
	switch strings.ToUpper(strings.TrimSpace(ccy)) {
	case "CNY", "JPY":
		return "¥"
	case "USD":
		return "$"
	case "HKD":
		return "HK$"
	case "EUR":
		return "€"
	case "GBP":
		return "£"
	case "SGD":
		return "S$"
	case "AUD":
		return "A$"
	case "CAD":
		return "C$"
	default:
		if ccy == "" {
			return "¥"
		}
		return strings.ToUpper(strings.TrimSpace(ccy)) + " "
	}
}

func maskCurrencyText(ccy string) string {
	sym := CurrencySymbol(ccy)
	if strings.HasSuffix(sym, " ") {
		return "••••"
	}
	return sym + "••••"
}

// FormatMoney formats an exact int64 minor-unit integer using pure integer arithmetic (zero floats!).
func FormatMoney(minor int64, ccy string) string {
	neg := minor < 0
	absVal := minor
	if neg {
		absVal = -absVal
	}
	exp, ok := model.CurrencyExponent(strings.ToUpper(strings.TrimSpace(ccy)))
	if !ok {
		exp = 2
	}
	sym := CurrencySymbol(ccy)
	prefix := ""
	if neg {
		prefix = "-"
	}
	if exp == 0 {
		return prefix + sym + formatThousands(absVal)
	}
	scale := int64(1)
	for i := 0; i < exp; i++ {
		scale *= 10
	}
	whole := absVal / scale
	frac := absVal % scale
	fracStr := strconv.FormatInt(frac, 10)
	if len(fracStr) < exp {
		fracStr = strings.Repeat("0", exp-len(fracStr)) + fracStr
	}
	return prefix + sym + formatThousands(whole) + "." + fracStr
}

func formatSignedMoney(minor int64, ccy, direction string) string {
	base := FormatMoney(minor, ccy)
	switch direction {
	case "expense":
		return "-" + base
	case "income", "refund":
		return "+" + base
	default:
		return base
	}
}

func formatThousands(n int64) string {
	s := strconv.FormatInt(n, 10)
	if len(s) <= 3 {
		return s
	}
	var b strings.Builder
	rem := len(s) % 3
	if rem > 0 {
		b.WriteString(s[:rem])
		if len(s) > rem {
			b.WriteByte(',')
		}
	}
	for i := rem; i < len(s); i += 3 {
		if i > rem {
			b.WriteByte(',')
		}
		b.WriteString(s[i : i+3])
	}
	return b.String()
}
