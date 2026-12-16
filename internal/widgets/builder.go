package widgets

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/ledger"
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
	// v2 additions.
	ContentRev  string // filled from the persisted fingerprint by the Manager
	Producer    string // desktop | yunshud | cli | mobile
	HorizonDays int    // 7 or 14
}

// BuildSnapshot constructs a fresh WidgetSnapshotV1 from real SQLite data, enforcing:
//   - Asia/Shanghai business calendar dates via injected Clock
//   - Unknown != 0 (nil *_minor pointers & explicit state="empty"|"partial"|"complete")
//   - PrivacyMasked=true strips all *_minor pointers and masks KNOWN amounts only
//     (unknown placeholders like "未设预算" / "金额待定" are preserved, design §5.3.1 rule 5)
//   - CNY reporting currency uses the effective-RMB dataset path (design §5.3.4)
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

	ccy := normalizeCurrency(opts.Currency)
	staleAfter := opts.StaleAfterSec
	if staleAfter <= 0 {
		staleAfter = DefaultStaleAfterSec
	}
	horizonDays := NormalizeHorizonDays(opts.HorizonDays)
	presets := normalizePresets(opts.QuickPresets)
	profileID := profileIDOr(opts.ProfileID)
	producer := strings.TrimSpace(opts.Producer)
	switch producer {
	case ProducerDesktop, ProducerYunshud, ProducerCLI, ProducerMobile:
	default:
		producer = ProducerDesktop
	}
	cal := MonthCalendar(asOf)

	// The immutable dataset snapshot is the single source of effective-RMB amounts.
	ds, err := st.Dataset(asOf)
	if err != nil {
		return WidgetSnapshotV1{}, fmt.Errorf("widgets: load dataset: %w", err)
	}

	appSvc := app.New(st, app.WithClock(opts.Clock))
	budgetReport, err := appSvc.BudgetStatus(ctx, monthStr)
	if err != nil {
		// A ledger holding an unconvertible currency still has to render a widget:
		// degrade to "budget unknown" (partial) instead of failing the whole snapshot.
		// Unknown != 0, so the card reports 未设预算 rather than a fake ¥0.
		if app.ErrorCode(err) != app.CodeCurrencyMixed {
			return WidgetSnapshotV1{}, fmt.Errorf("widgets: budget status: %w", err)
		}
		budgetReport = app.BudgetStatusReport{Month: monthStr, Categories: []app.BudgetProgress{}}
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
		monthCounted      int
		excludedCount     int
		pendingCount      int
		todayEntryCount   int
		lastAccountID     string
		lastAccountName   string
		recentEntries     []WidgetEntryItem
		syncSummary       WidgetSyncSummary
		upcomingBills     []WidgetUpcomingItem
	)

	err = st.WithReadTx(ctx, func(tx *sql.Tx) error {
		if ccy == "CNY" {
			// F5 fix: effective-RMB口径, identical to Today().Data.Mtd.TotalMinor.
			if mtd := ds.MonthSpend().TotalMinor; mtd != nil {
				monthExpenseMinor = *mtd
			}
			monthCounted = countConvertibleMonthEntries(ds, asOf)
			todayExpenseMinor, _, _ = ds.Sum(dayStart(asOf), dayStart(asOf).AddDate(0, 0, 1), nil)
			totalConfirmed, cerr := countConfirmedMonthRows(ctx, tx, asOf)
			if cerr != nil {
				return cerr
			}
			if totalConfirmed > monthCounted {
				excludedCount = totalConfirmed - monthCounted
			}
		} else {
			// v1 same-currency SQL path is preserved for non-CNY reporting currencies.
			rows, qerr := tx.QueryContext(ctx, `
				SELECT business_date, direction, amount_minor, currency
				FROM ledger_entries
				WHERE status = 'confirmed'
				  AND business_date >= ? AND business_date <= ?
				  AND direction IN ('expense', 'refund')`,
				monthStart, asOfDate)
			if qerr != nil {
				return qerr
			}
			for rows.Next() {
				var bDate, dir, entryCcy string
				var amt int64
				if err := rows.Scan(&bDate, &dir, &amt, &entryCcy); err != nil {
					rows.Close()
					return err
				}
				if entryCcy != ccy {
					excludedCount++
					continue
				}
				monthCounted++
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
		}
		if monthExpenseMinor < 0 {
			monthExpenseMinor = 0
		}
		if todayExpenseMinor < 0 {
			todayExpenseMinor = 0
		}

		// Pending review count (all namespaces, unchanged from v1).
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM ledger_entries WHERE status = 'pending'`).Scan(&pendingCount); err != nil {
			return err
		}
		// Confirmed expense+refund entries booked on the snapshot business date.
		if err := tx.QueryRowContext(ctx, `
			SELECT COUNT(*) FROM ledger_entries
			WHERE status = 'confirmed' AND business_date = ? AND direction IN ('expense','refund')`,
			asOfDate).Scan(&todayEntryCount); err != nil {
			return err
		}
		// Most recent manual entry's account (design §5.3.2 last_account_*).
		if err := tx.QueryRowContext(ctx, `
			SELECT COALESCE(e.account_id, ''), COALESCE(a.name, '')
			FROM ledger_entries e
			LEFT JOIN ledger_accounts a ON a.account_id = e.account_id
			WHERE e.source_id GLOB 'src_manual_[0-9]*'
			ORDER BY e.rowid DESC LIMIT 1`).Scan(&lastAccountID, &lastAccountName); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}

		// Recent 5 active (confirmed or pending) entries.
		recentRows, err := tx.QueryContext(ctx, `
			SELECT e.entry_id, COALESCE(e.merchant_name, ''), COALESCE(c.name, '未分类'),
			       e.direction, e.amount_minor, e.currency, e.status, e.business_date,
			       COALESCE(e.category_id, ''), e.occurred_at
			FROM ledger_entries e
			LEFT JOIN category c ON c.category_id = e.category_id
			WHERE e.status IN ('confirmed', 'pending')
			ORDER BY e.occurred_at_epoch_ms DESC, e.entry_id DESC
			LIMIT 5`)
		if err != nil {
			return err
		}
		for recentRows.Next() {
			var id, merchant, catName, dir, entryCcy, status, bDate, catID, occurredAt string
			var amt int64
			if err := recentRows.Scan(&id, &merchant, &catName, &dir, &amt, &entryCcy, &status, &bDate, &catID, &occurredAt); err != nil {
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
				CategoryID:   catID,
				CategoryTone: CategoryTone(catID, ""),
				OccurredAt:   occurredAt,
			})
		}
		recentRows.Close()
		if err := recentRows.Err(); err != nil {
			return err
		}

		// Recurring expense cashflows due inside the horizon window.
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
					due, daysLeft, ok := nextRecurringDue(anchor, endDate.String, cadence, asOf, horizonDays)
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
						DeepLink:    recurringDeepLink(rid),
						Urgency:     Urgency(daysLeft),
					})
				}
				rRows.Close()
			}
		}

		// Sync summary (from opts or local sync_* tables when installed).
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

	// Subscription renewals inside [asOfDate, asOfDate + horizon].
	todayMidnight := dayStart(asOf)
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
		dueMidnight := dayStart(dueTime)
		daysLeft := int(dueMidnight.Sub(todayMidnight).Hours() / 24)
		if daysLeft < 0 || daysLeft > horizonDays {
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
			DeepLink:    subscriptionDeepLink(sub.SubscriptionID),
			Urgency:     Urgency(daysLeft),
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

	// Budget card strictly in the reporting currency (never mix currencies).
	budgetCard := buildBudgetCard(budgetReport, ccy, monthExpenseMinor, cal)

	// Today card strictly obeying Unknown != 0.
	todayCard := WidgetTodayCard{
		State:           "empty",
		MonthSpendText:  "—",
		TodaySpendText:  "—",
		SafeToSpendText: "—",
		PendingCount:    pendingCount,

		DailyAllowanceText: "未设预算",
		DailySafeText:      "未设预算",
		DailySafeState:     "unknown",
		TodayEntryCount:    todayEntryCount,
		ExcludedCount:      excludedCount,
		LastAccountID:      lastAccountID,
		LastAccountName:    lastAccountName,
	}

	hasOverallBudget := budgetCard.LimitMinor != nil
	if monthCounted > 0 || hasOverallBudget {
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
			// No overall budget configured -> safe-to-spend is genuinely unknown.
			todayCard.SafeToSpendMinor = nil
			todayCard.SafeToSpendText = "未设预算"
			todayCard.State = "partial"
		}
	}

	var limitForDaily int64
	if hasOverallBudget {
		limitForDaily = *budgetCard.LimitMinor
	}
	daily := DailySafe(hasOverallBudget, limitForDaily, monthExpenseMinor, todayExpenseMinor, cal.DaysLeft)
	todayCard.DailySafeState = daily.State
	if daily.AllowanceMinor != nil {
		todayCard.DailyAllowanceMinor = daily.AllowanceMinor
		todayCard.DailyAllowanceText = FormatMoney(*daily.AllowanceMinor, ccy)
	}
	if daily.SafeMinor != nil {
		todayCard.DailySafeMinor = daily.SafeMinor
		todayCard.DailySafeText = FormatMoney(*daily.SafeMinor, ccy)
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
		SyncSummary:   finalizeSyncSummary(syncSummary),

		ContentRev:          opts.ContentRev,
		Timezone:            SnapshotTimezone,
		Producer:            producer,
		UpcomingHorizonDays: horizonDays,
	}

	if opts.PrivacyMasked {
		snap = ApplyPrivacyMask(snap)
	}
	return snap, nil
}

// ApplyPrivacyMask returns a privacy-hardened copy of snap (design §5.3.2 / I2):
//   - every *_minor becomes nil, i.e. is omitted from JSON at any nesting level
//   - every KNOWN monetary display string becomes maskCurrencyText(ccy)
//   - unknown placeholders ("未设预算", "金额待定", "—") are preserved verbatim
//   - quick-preset deep links are rebuilt without any amount parameter
func ApplyPrivacyMask(snap WidgetSnapshotV1) WidgetSnapshotV1 {
	masked := maskCurrencyText(snap.Currency)
	snap.PrivacyMasked = true

	if snap.Today.MonthExpenseMinor != nil {
		snap.Today.MonthSpendText = masked
	}
	if snap.Today.TodayExpenseMinor != nil {
		snap.Today.TodaySpendText = masked
	}
	if snap.Today.SafeToSpendMinor != nil {
		snap.Today.SafeToSpendText = masked
	}
	if snap.Today.DailyAllowanceMinor != nil {
		snap.Today.DailyAllowanceText = masked
	}
	if snap.Today.DailySafeMinor != nil {
		snap.Today.DailySafeText = masked
	}
	snap.Today.MonthExpenseMinor = nil
	snap.Today.TodayExpenseMinor = nil
	snap.Today.SafeToSpendMinor = nil
	snap.Today.DailyAllowanceMinor = nil
	snap.Today.DailySafeMinor = nil

	// Unknown placeholders ("未设预算" / "未设总预算") stay verbatim: only KNOWN
	// amounts are masked (design §5.3.1 rule 5).
	switch {
	case snap.Plan.RemainingMinor != nil && *snap.Plan.RemainingMinor < 0:
		snap.Plan.RemainingText = "已超支 " + masked
	case snap.Plan.RemainingMinor != nil:
		snap.Plan.RemainingText = "剩余 " + masked
	}
	snap.Plan.LimitMinor = nil
	snap.Plan.SpentMinor = nil
	snap.Plan.RemainingMinor = nil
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
			if b.AmountMinor != nil {
				b.DisplayText = maskCurrencyText(b.Currency)
			}
			b.AmountMinor = nil
			bills[i] = b
		}
		snap.UpcomingBills = bills
	}

	if len(snap.RecentEntries) > 0 {
		entries := make([]WidgetEntryItem, len(snap.RecentEntries))
		for i, e := range snap.RecentEntries {
			if e.AmountMinor != nil {
				e.DisplayText = masked
			}
			e.AmountMinor = nil
			entries[i] = e
		}
		snap.RecentEntries = entries
	}

	if len(snap.QuickPresets) > 0 {
		presets := make([]WidgetQuickPreset, len(snap.QuickPresets))
		for i, p := range snap.QuickPresets {
			p.AmountMinor = nil
			p.DeepLink = presetDeepLink(p.Direction, p.CategoryID, p.AccountID, nil, p.Confirm)
			presets[i] = p
		}
		snap.QuickPresets = presets
	}
	return snap
}

func buildBudgetCard(report app.BudgetStatusReport, ccy string, monthExpense int64, cal Calendar) WidgetBudgetCard {
	card := WidgetBudgetCard{
		State:           "empty",
		RemainingText:   "未设预算",
		TopCategories:   []WidgetCategoryProgress{},
		DaysInMonth:     cal.DaysInMonth,
		DayOfMonth:      cal.Day,
		DaysLeft:        cal.DaysLeft,
		MonthElapsedBP:  ElapsedBP(cal.Day, cal.DaysInMonth),
		MonthElapsedPct: ElapsedPercent(cal.Day, cal.DaysInMonth),
		Pace:            "unknown",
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
			CategoryID:   c.CategoryID,
			Name:         name,
			UsedPercent:  roundBPToPercent(c.UsageBp),
			SpentText:    FormatMoney(c.SpentMinor, ccy),
			Status:       c.Status,
			UsedBP:       c.UsageBp,
			CategoryTone: CategoryTone(c.CategoryID, ""),
		})
	}

	if report.Overall != nil && report.Overall.Enabled && report.Overall.Currency == ccy {
		effLimit := report.Overall.EffectiveLimitMinor
		if effLimit <= 0 {
			effLimit = report.Overall.LimitMinor
		}
		spent := monthExpense
		rem := effLimit - spent
		usedBP := RatioBP(spent, effLimit)
		remText := "剩余 " + FormatMoney(rem, ccy)
		if rem < 0 {
			remText = "已超支 " + FormatMoney(-rem, ccy)
		}
		card.State = "complete"
		card.LimitMinor = &effLimit
		card.SpentMinor = &spent
		card.RemainingMinor = &rem
		card.UsedPercent = roundBPToPercent(usedBP)
		card.UsedBP = usedBP
		card.RemainingText = remText
		card.Pace = Pace(true, usedBP, card.MonthElapsedBP)
	} else if len(card.TopCategories) > 0 {
		card.State = "partial"
		card.RemainingText = "未设总预算"
	}

	return card
}

// countConvertibleMonthEntries counts entries that MonthSpend actually aggregates.
func countConvertibleMonthEntries(ds *ledger.Dataset, asOf time.Time) int {
	if ds == nil {
		return 0
	}
	start := time.Date(asOf.Year(), asOf.Month(), 1, 0, 0, 0, 0, model.Shanghai)
	end := start.AddDate(0, 1, 0)
	if asOf.Before(end) {
		end = asOf
	}
	_, n, _ := ds.Sum(start, end.Add(time.Nanosecond), nil)
	return n
}

// countConfirmedMonthRows counts every confirmed expense/refund row inside the
// same instant window used by MonthSpend, including non-convertible currencies.
func countConfirmedMonthRows(ctx context.Context, tx *sql.Tx, asOf time.Time) (int, error) {
	start := time.Date(asOf.Year(), asOf.Month(), 1, 0, 0, 0, 0, model.Shanghai)
	var n int
	err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM ledger_entries
		WHERE status = 'confirmed'
		  AND direction IN ('expense','refund')
		  AND occurred_at_epoch_ms >= ? AND occurred_at_epoch_ms <= ?`,
		start.UnixMilli(), asOf.UnixMilli()).Scan(&n)
	return n, err
}

func dayStart(t time.Time) time.Time {
	sh := t.In(model.Shanghai)
	return time.Date(sh.Year(), sh.Month(), sh.Day(), 0, 0, 0, 0, model.Shanghai)
}

func subscriptionDeepLink(id string) string {
	return "yunshu://subscriptions?id=" + url.QueryEscape(id)
}

func recurringDeepLink(id string) string {
	return "yunshu://recurring?id=" + url.QueryEscape(id)
}

// presetDeepLink builds the quick-add deep link. amount may be nil (unknown).
// Parameter order is stable so masked snapshots stay byte-identical apart from
// the dropped amount_minor parameter.
func presetDeepLink(direction, categoryID, accountID string, amount *int64, confirm bool) string {
	var b strings.Builder
	b.WriteString("yunshu://quick-add?direction=")
	b.WriteString(url.QueryEscape(direction))
	if categoryID != "" {
		b.WriteString("&category=")
		b.WriteString(url.QueryEscape(categoryID))
	}
	if accountID != "" {
		b.WriteString("&account=")
		b.WriteString(url.QueryEscape(accountID))
	}
	if amount != nil {
		b.WriteString("&amount_minor=")
		b.WriteString(strconv.FormatInt(*amount, 10))
	}
	if confirm {
		b.WriteString("&confirm=1")
	}
	b.WriteString("&source=widget")
	return b.String()
}

// normalizePresets fills deep links, tones and confirm defaults for every preset.
func normalizePresets(in []WidgetQuickPreset) []WidgetQuickPreset {
	if len(in) == 0 {
		in = DefaultQuickPresets()
	}
	out := make([]WidgetQuickPreset, len(in))
	for i, p := range in {
		p.Direction = strings.TrimSpace(p.Direction)
		if p.Direction == "" {
			p.Direction = "expense"
		}
		p.CategoryID = strings.TrimSpace(p.CategoryID)
		p.AccountID = strings.TrimSpace(p.AccountID)
		p.CategoryTone = PresetTone(p.CategoryID, p.Direction)
		p.DeepLink = presetDeepLink(p.Direction, p.CategoryID, p.AccountID, p.AmountMinor, p.Confirm)
		// The label must never carry an amount (design §5.3.2).
		p.Label = strings.TrimSpace(p.Label)
		out[i] = p
	}
	return out
}

func normalizePrefs(prefs WidgetPrefs) WidgetPrefs {
	out := prefs
	out.Currency = normalizeCurrency(prefs.Currency)
	out.UpcomingHorizonDays = NormalizeHorizonDays(prefs.UpcomingHorizonDays)
	out.QuickPresets = normalizePresets(prefs.QuickPresets)
	return out
}

// finalizeSyncSummary derives hub_reachable (null when unknown) and issue.
func finalizeSyncSummary(s WidgetSyncSummary) WidgetSyncSummary {
	if strings.TrimSpace(s.Mode) == "" {
		s.Mode = "local_only"
	}
	if strings.TrimSpace(s.Status) == "" {
		s.Status = "idle"
	}
	switch {
	case s.OpenConflictsCount > 0:
		s.Issue = "conflict"
	case s.Status == "revoked":
		s.Issue = "revoked"
	case s.Status == "error":
		s.Issue = "error"
	case s.Mode != "paired" || s.Status == "disconnected":
		s.Issue = "disconnected"
	default:
		s.Issue = "none"
	}

	switch {
	case s.Mode != "paired":
		s.HubReachable = nil
	case s.Status == "revoked" || s.Status == "error" || s.Status == "disconnected":
		reachable := false
		s.HubReachable = &reachable
	case (s.Status == "idle" || s.Status == "syncing") && strings.TrimSpace(s.LastSyncedAt) != "":
		reachable := true
		s.HubReachable = &reachable
	default:
		reachable := false
		s.HubReachable = &reachable
	}
	return s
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
	today := dayStart(asOf)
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
