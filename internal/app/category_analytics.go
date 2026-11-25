package app

import (
	"context"
	"database/sql"
	"fmt"
	"sort"
	"strings"
	"time"

	"yunshu/internal/model"
)

const (
	// DefaultAnalyticsMonths is the default multi-month series length when Months == 0.
	DefaultAnalyticsMonths = 6
	// MaxAnalyticsMonths caps the multi-month series length.
	MaxAnalyticsMonths = 24
	// UncategorizedCategoryID is the virtual category ID for entries with NULL category_id.
	UncategorizedCategoryID = "uncategorized"
	uncategorizedLabel      = "未归类"
	unknownMerchantLabel    = "未知商户"
	maxTopMerchantsPerCat   = 5
)

// CategoryAnalyticsQuery defines filters for App.CategoryAnalytics.
type CategoryAnalyticsQuery struct {
	From      string `json:"from,omitempty"`      // YYYY-MM-DD (inclusive); defaults to start of To's month
	To        string `json:"to,omitempty"`        // YYYY-MM-DD (inclusive); defaults to current Shanghai business date
	Direction string `json:"direction,omitempty"` // expense|income (default expense)
	Months    int    `json:"months,omitempty"`    // default 6, max 24
}

// CategoryMerchantShare summarizes a top merchant within one category.
type CategoryMerchantShare struct {
	MerchantName string   `json:"merchant_name"`
	AmountMinor  int64    `json:"amount_minor"`
	EntryCount   int      `json:"entry_count"`
	Share        *float64 `json:"share"`
}

// CategoryMetricItem summarizes one category's confirmed metrics, period-over-period
// deltas, and top merchants. All monetary amounts are exact int64 minor units.
type CategoryMetricItem struct {
	CategoryID   string                  `json:"category_id"`
	Name         string                  `json:"name"`
	Kind         string                  `json:"kind"`
	Status       string                  `json:"status"`
	IsSystem     bool                    `json:"is_system"`
	AmountMinor  int64                   `json:"amount_minor"`
	Share        *float64                `json:"share"`
	EntryCount   int                     `json:"entry_count"`
	AvgMinor     *int64                  `json:"avg_minor"`
	MaxMinor     *int64                  `json:"max_minor"`
	PrevMinor    *int64                  `json:"prev_minor"`
	DeltaMinor   *int64                  `json:"delta_minor"`
	DeltaRatio   *float64                `json:"delta_ratio"`
	TopMerchants []CategoryMerchantShare `json:"top_merchants"`
}

// CategoryMonthBucket represents one calendar month in the multi-month category series.
// When Covered is false, TotalMinor is strictly nil (never a fabricated 0).
type CategoryMonthBucket struct {
	Month      string           `json:"month"`
	Covered    bool             `json:"covered"`
	TotalMinor *int64           `json:"total_minor"`
	ByCategory map[string]int64 `json:"by_category"`
}

// CategoryAnalyticsPayload is the authoritative category analytics projection
// computed over confirmed entries only in pure int64 minor units.
type CategoryAnalyticsPayload struct {
	From                string                `json:"from"`
	To                  string                `json:"to"`
	PrevFrom            string                `json:"prev_from"`
	PrevTo              string                `json:"prev_to"`
	Direction           string                `json:"direction"`
	Currency            string                `json:"currency"`
	TotalConfirmedMinor int64                 `json:"total_confirmed_minor"`
	ConfirmedCount      int                   `json:"confirmed_count"`
	PendingCount        int                   `json:"pending_count"`
	PendingMinor        int64                 `json:"pending_minor"`
	UncategorizedMinor  int64                 `json:"uncategorized_minor"`
	UncategorizedCount  int                   `json:"uncategorized_count"`
	CategorizedRatio    *float64              `json:"categorized_ratio"`
	Top3Share           *float64              `json:"top3_share"`
	ActiveCategoryCount int                   `json:"active_category_count"`
	Categories          []CategoryMetricItem  `json:"categories"`
	MonthlySeries       []CategoryMonthBucket `json:"monthly_series"`
}

type categoryMetaRow struct {
	CategoryID string
	Name       string
	Kind       string
	IsSystem   bool
	SortOrder  int
	Status     string
}

type sourceCoverageSpan struct {
	Start string
	End   string
}

type analyticsEntryRow struct {
	BusinessDate string
	AmountMinor  int64
	Currency     string
	Direction    string
	CategoryID   *string
	MerchantName *string
	Status       string
}

func divRoundInt64(num, den int64) int64 {
	q := num / den
	r := num % den
	if r < 0 {
		if -2*r >= den {
			q--
		}
	} else if 2*r >= den {
		q++
	}
	return q
}

func computePreviousSpan(fromTime, toTime time.Time) (string, string) {
	// If the range is an MTD or single-month span starting on day 1, compare
	// against the matching span in the prior calendar month (spec/aggregation.md §3).
	if fromTime.Day() == 1 && fromTime.Year() == toTime.Year() && fromTime.Month() == toTime.Month() {
		prevStart := fromTime.AddDate(0, -1, 0)
		lastDayOfPrev := fromTime.AddDate(0, 0, -1)
		lastDayOfCurr := fromTime.AddDate(0, 1, -1)
		var prevEnd time.Time
		if toTime.Day() == lastDayOfCurr.Day() || toTime.Day() > lastDayOfPrev.Day() {
			prevEnd = lastDayOfPrev
		} else {
			prevEnd = time.Date(prevStart.Year(), prevStart.Month(), toTime.Day(), 0, 0, 0, 0, model.Shanghai)
		}
		return prevStart.Format(time.DateOnly), prevEnd.Format(time.DateOnly)
	}
	days := int(toTime.Sub(fromTime)/(24*time.Hour)) + 1
	prevEnd := fromTime.AddDate(0, 0, -1)
	prevStart := prevEnd.AddDate(0, 0, -(days - 1))
	return prevStart.Format(time.DateOnly), prevEnd.Format(time.DateOnly)
}

func sourcesCoverRange(spans []sourceCoverageSpan, from, to string) bool {
	for _, sp := range spans {
		if sp.Start != "" && sp.End != "" && sp.Start <= to && sp.End >= from {
			return true
		}
	}
	return false
}

func signedAnalyticsAmount(direction string, amountMinor int64) int64 {
	if direction == "refund" {
		return -amountMinor
	}
	return amountMinor
}

// CategoryAnalytics computes confirmed-only category breakdowns, period-over-period
// deltas, uncategorized ratio, top merchants, and coverage-aware multi-month series
// in a single consistent read-only SQLite snapshot.
func (a *App) CategoryAnalytics(ctx context.Context, q CategoryAnalyticsQuery) (CategoryAnalyticsPayload, error) {
	if err := a.requireStore(); err != nil {
		return CategoryAnalyticsPayload{}, err
	}
	from, err := validateDateOnly("from", q.From)
	if err != nil {
		return CategoryAnalyticsPayload{}, err
	}
	to, err := validateDateOnly("to", q.To)
	if err != nil {
		return CategoryAnalyticsPayload{}, err
	}
	asOf := a.now().In(model.Shanghai)
	if to == "" {
		to = asOf.Format(time.DateOnly)
	}
	if from == "" {
		from = to[:7] + "-01"
	}
	if from > to {
		return CategoryAnalyticsPayload{}, NewError(CodeInvalidRange, false, fmt.Sprintf("开始日期 %s 不能晚于结束日期 %s", from, to))
	}

	direction := strings.ToLower(strings.TrimSpace(q.Direction))
	if direction == "" {
		direction = "expense"
	}
	if direction != "expense" && direction != "income" {
		return CategoryAnalyticsPayload{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的分析方向: %q（仅支持 expense|income）", q.Direction)).WithDetail("field", "direction")
	}

	months := q.Months
	if months == 0 {
		months = DefaultAnalyticsMonths
	}
	if months < 0 || months > MaxAnalyticsMonths {
		return CategoryAnalyticsPayload{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("months 必须在 1 到 %d 之间", MaxAnalyticsMonths)).WithDetail("field", "months")
	}

	fromTime, _ := time.ParseInLocation(time.DateOnly, from, model.Shanghai)
	toTime, _ := time.ParseInLocation(time.DateOnly, to, model.Shanghai)
	prevFrom, prevTo := computePreviousSpan(fromTime, toTime)

	// Build oldest-first month windows ending at toTime's calendar month.
	anchorMonthStart := time.Date(toTime.Year(), toTime.Month(), 1, 0, 0, 0, 0, model.Shanghai)
	type monthWindow struct {
		month string
		start string
		end   string
	}
	monthWindows := make([]monthWindow, months)
	for i := 0; i < months; i++ {
		mStart := anchorMonthStart.AddDate(0, -(months - 1 - i), 0)
		mEnd := mStart.AddDate(0, 1, -1)
		endStr := mEnd.Format(time.DateOnly)
		if i == months-1 && endStr > to {
			endStr = to
		}
		monthWindows[i] = monthWindow{
			month: mStart.Format("2006-01"),
			start: mStart.Format(time.DateOnly),
			end:   endStr,
		}
	}

	earliest := from
	if prevFrom < earliest {
		earliest = prevFrom
	}
	if monthWindows[0].start < earliest {
		earliest = monthWindows[0].start
	}

	var (
		catMeta map[string]categoryMetaRow
		spans   []sourceCoverageSpan
		entries []analyticsEntryRow
	)

	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		// 1. Load all categories (active and archived, so historical sums reconcile).
		catMeta = make(map[string]categoryMetaRow)
		cRows, err := tx.QueryContext(ctx, `SELECT category_id, name, kind, is_system, sort_order, status FROM category`)
		if err != nil {
			return err
		}
		for cRows.Next() {
			var cm categoryMetaRow
			var isSys int
			if err := cRows.Scan(&cm.CategoryID, &cm.Name, &cm.Kind, &isSys, &cm.SortOrder, &cm.Status); err != nil {
				cRows.Close()
				return err
			}
			cm.IsSystem = isSys != 0
			catMeta[cm.CategoryID] = cm
		}
		if err := cRows.Err(); err != nil {
			cRows.Close()
			return err
		}
		cRows.Close()

		// 2. Load source coverage spans (normalized `source` + legacy `ledger_sources` fallback).
		sRows, err := tx.QueryContext(ctx, `
			SELECT coverage_start, coverage_end
			FROM source
			WHERE coverage_start IS NOT NULL AND coverage_end IS NOT NULL
			UNION ALL
			SELECT l.coverage_start, l.coverage_end
			FROM ledger_sources l
			LEFT JOIN source s USING(source_id)
			WHERE s.source_id IS NULL
			  AND l.coverage_start IS NOT NULL AND l.coverage_end IS NOT NULL`)
		if err != nil {
			return err
		}
		for sRows.Next() {
			var sp sourceCoverageSpan
			if err := sRows.Scan(&sp.Start, &sp.End); err != nil {
				sRows.Close()
				return err
			}
			spans = append(spans, sp)
		}
		if err := sRows.Err(); err != nil {
			sRows.Close()
			return err
		}
		sRows.Close()

		// 3. Load confirmed & pending entries matching direction across [earliest, to].
		dirClause := "direction IN ('expense', 'refund')"
		if direction == "income" {
			dirClause = "direction = 'income'"
		}
		eRows, err := tx.QueryContext(ctx, `
			SELECT business_date, amount_minor, currency, direction, category_id, merchant_name, status
			FROM ledger_entries
			WHERE status IN ('confirmed', 'pending')
			  AND `+dirClause+`
			  AND business_date >= ?
			  AND business_date <= ?
			ORDER BY occurred_at_epoch_ms ASC, entry_id ASC`,
			earliest, to,
		)
		if err != nil {
			return err
		}
		for eRows.Next() {
			var r analyticsEntryRow
			var catNS, merchNS sql.NullString
			if err := eRows.Scan(&r.BusinessDate, &r.AmountMinor, &r.Currency, &r.Direction, &catNS, &merchNS, &r.Status); err != nil {
				eRows.Close()
				return err
			}
			if catNS.Valid {
				v := catNS.String
				r.CategoryID = &v
			}
			if merchNS.Valid {
				v := merchNS.String
				r.MerchantName = &v
			}
			entries = append(entries, r)
		}
		if err := eRows.Err(); err != nil {
			eRows.Close()
			return err
		}
		eRows.Close()
		return nil
	})
	if err != nil {
		return CategoryAnalyticsPayload{}, MapError(err)
	}

	type merchantAcc struct {
		amount int64
		count  int
	}
	type catAcc struct {
		amountMinor int64
		entryCount  int
		maxMinor    int64
		hasMax      bool
		prevMinor   int64
		merchants   map[string]*merchantAcc
	}
	accMap := make(map[string]*catAcc)
	getAcc := func(cid string) *catAcc {
		acc, ok := accMap[cid]
		if !ok {
			acc = &catAcc{merchants: make(map[string]*merchantAcc)}
			accMap[cid] = acc
		}
		return acc
	}

	// Determine canonical currency from confirmed entries in [from, to] first so
	// previous-period and monthly buckets never mix currencies regardless of row order.
	var currency string
	for _, e := range entries {
		if e.Status == "confirmed" && e.BusinessDate >= from && e.BusinessDate <= to {
			if currency == "" {
				currency = e.Currency
			} else if currency != e.Currency {
				return CategoryAnalyticsPayload{}, NewError(CodeCurrencyMixed, false, fmt.Sprintf("查询区间包含混合币种（%s 与 %s），请先按单一币种过滤", currency, e.Currency))
			}
		}
	}
	if currency == "" {
		currency = a.config.DefaultCurrency
	}

	var (
		totalConfirmedMinor int64
		confirmedCount      int
		pendingCount        int
		pendingMinor        int64
		uncategorizedMinor  int64
		uncategorizedCount  int
		prevConfirmedCount  int
	)

	// Month bucket accumulators indexed by YYYY-MM.
	type monthAcc struct {
		total      int64
		entryCount int
		byCat      map[string]int64
	}
	monthMap := make(map[string]*monthAcc, len(monthWindows))
	for _, mw := range monthWindows {
		monthMap[mw.month] = &monthAcc{byCat: make(map[string]int64)}
	}

	for _, e := range entries {
		cid := UncategorizedCategoryID
		if e.CategoryID != nil && strings.TrimSpace(*e.CategoryID) != "" {
			cid = *e.CategoryID
		}

		// Current period [from, to].
		if e.BusinessDate >= from && e.BusinessDate <= to {
			if e.Status == "pending" {
				pendingCount++
				pendingMinor += e.AmountMinor
			} else if e.Status == "confirmed" {
				amt := signedAnalyticsAmount(e.Direction, e.AmountMinor)
				totalConfirmedMinor += amt
				confirmedCount++

				acc := getAcc(cid)
				acc.amountMinor += amt
				acc.entryCount++
				if !acc.hasMax || amt > acc.maxMinor {
					acc.maxMinor = amt
					acc.hasMax = true
				}
				if cid == UncategorizedCategoryID {
					uncategorizedMinor += amt
					uncategorizedCount++
				}

				mName := unknownMerchantLabel
				if e.MerchantName != nil && strings.TrimSpace(*e.MerchantName) != "" {
					mName = strings.TrimSpace(*e.MerchantName)
				}
				ma, ok := acc.merchants[mName]
				if !ok {
					ma = &merchantAcc{}
					acc.merchants[mName] = ma
				}
				ma.amount += amt
				ma.count++
			}
		}

		// Previous comparison period [prevFrom, prevTo] (confirmed only, same currency).
		if e.Status == "confirmed" && e.Currency == currency && e.BusinessDate >= prevFrom && e.BusinessDate <= prevTo {
			amt := signedAnalyticsAmount(e.Direction, e.AmountMinor)
			prevConfirmedCount++
			acc := getAcc(cid)
			acc.prevMinor += amt
		}

		// Multi-month series (confirmed only, same currency).
		if e.Status == "confirmed" && e.Currency == currency && len(e.BusinessDate) >= 7 {
			ym := e.BusinessDate[:7]
			if ma, ok := monthMap[ym]; ok {
				amt := signedAnalyticsAmount(e.Direction, e.AmountMinor)
				ma.total += amt
				ma.entryCount++
				ma.byCat[cid] += amt
			}
		}
	}

	prevCovered := prevConfirmedCount > 0 || sourcesCoverRange(spans, prevFrom, prevTo)

	// Build sorted CategoryMetricItem list for categories with confirmed activity in [from, to].
	type sortableItem struct {
		item      CategoryMetricItem
		sortOrder int
	}
	sortable := make([]sortableItem, 0, len(accMap))
	activeCategoryCount := 0

	for cid, acc := range accMap {
		if acc.entryCount == 0 {
			continue
		}
		isUncat := cid == UncategorizedCategoryID
		meta, hasMeta := catMeta[cid]

		name := cid
		kind := direction
		status := "active"
		isSystem := false
		sortOrder := 999998
		if isUncat {
			name = uncategorizedLabel
			sortOrder = 999999
		} else if hasMeta {
			name = meta.Name
			kind = meta.Kind
			status = meta.Status
			isSystem = meta.IsSystem
			sortOrder = meta.SortOrder
		}

		if !isUncat {
			activeCategoryCount++
		}

		var share *float64
		if totalConfirmedMinor != 0 {
			s := float64(acc.amountMinor) / float64(totalConfirmedMinor)
			share = &s
		}

		avg := divRoundInt64(acc.amountMinor, int64(acc.entryCount))
		maxVal := acc.maxMinor

		var prevPtr, deltaPtr *int64
		var deltaRatio *float64
		if prevCovered {
			p := acc.prevMinor
			d := acc.amountMinor - p
			prevPtr = &p
			deltaPtr = &d
			if p != 0 {
				r := float64(d) / float64(p)
				deltaRatio = &r
			}
		}

		merchants := make([]CategoryMerchantShare, 0, len(acc.merchants))
		for mName, ma := range acc.merchants {
			var mShare *float64
			if acc.amountMinor != 0 {
				s := float64(ma.amount) / float64(acc.amountMinor)
				mShare = &s
			}
			merchants = append(merchants, CategoryMerchantShare{
				MerchantName: mName,
				AmountMinor:  ma.amount,
				EntryCount:   ma.count,
				Share:        mShare,
			})
		}
		sort.Slice(merchants, func(i, j int) bool {
			if merchants[i].AmountMinor != merchants[j].AmountMinor {
				return merchants[i].AmountMinor > merchants[j].AmountMinor
			}
			return merchants[i].MerchantName < merchants[j].MerchantName
		})
		if len(merchants) > maxTopMerchantsPerCat {
			merchants = merchants[:maxTopMerchantsPerCat]
		}

		sortable = append(sortable, sortableItem{
			item: CategoryMetricItem{
				CategoryID:   cid,
				Name:         name,
				Kind:         kind,
				Status:       status,
				IsSystem:     isSystem,
				AmountMinor:  acc.amountMinor,
				Share:        share,
				EntryCount:   acc.entryCount,
				AvgMinor:     &avg,
				MaxMinor:     &maxVal,
				PrevMinor:    prevPtr,
				DeltaMinor:   deltaPtr,
				DeltaRatio:   deltaRatio,
				TopMerchants: merchants,
			},
			sortOrder: sortOrder,
		})
	}

	sort.Slice(sortable, func(i, j int) bool {
		if sortable[i].item.AmountMinor != sortable[j].item.AmountMinor {
			return sortable[i].item.AmountMinor > sortable[j].item.AmountMinor
		}
		if sortable[i].sortOrder != sortable[j].sortOrder {
			return sortable[i].sortOrder < sortable[j].sortOrder
		}
		if sortable[i].item.Name != sortable[j].item.Name {
			return sortable[i].item.Name < sortable[j].item.Name
		}
		return sortable[i].item.CategoryID < sortable[j].item.CategoryID
	})

	categories := make([]CategoryMetricItem, len(sortable))
	for i := range sortable {
		categories[i] = sortable[i].item
	}

	var categorizedRatio *float64
	var top3Share *float64
	if totalConfirmedMinor != 0 {
		cr := float64(totalConfirmedMinor-uncategorizedMinor) / float64(totalConfirmedMinor)
		categorizedRatio = &cr

		var top3Sum int64
		limit := 3
		if len(categories) < limit {
			limit = len(categories)
		}
		for i := 0; i < limit; i++ {
			if categories[i].AmountMinor > 0 {
				top3Sum += categories[i].AmountMinor
			}
		}
		ts := float64(top3Sum) / float64(totalConfirmedMinor)
		top3Share = &ts
	}

	// Build coverage-aware MonthlySeries (uncovered months strictly have Covered=false, TotalMinor=nil).
	series := make([]CategoryMonthBucket, len(monthWindows))
	for i, mw := range monthWindows {
		ma := monthMap[mw.month]
		covered := ma.entryCount > 0 || sourcesCoverRange(spans, mw.start, mw.end)
		if !covered {
			series[i] = CategoryMonthBucket{
				Month:      mw.month,
				Covered:    false,
				TotalMinor: nil,
				ByCategory: map[string]int64{},
			}
			continue
		}
		total := ma.total
		series[i] = CategoryMonthBucket{
			Month:      mw.month,
			Covered:    true,
			TotalMinor: &total,
			ByCategory: ma.byCat,
		}
	}

	return CategoryAnalyticsPayload{
		From:                from,
		To:                  to,
		PrevFrom:            prevFrom,
		PrevTo:              prevTo,
		Direction:           direction,
		Currency:            currency,
		TotalConfirmedMinor: totalConfirmedMinor,
		ConfirmedCount:      confirmedCount,
		PendingCount:        pendingCount,
		PendingMinor:        pendingMinor,
		UncategorizedMinor:  uncategorizedMinor,
		UncategorizedCount:  uncategorizedCount,
		CategorizedRatio:    categorizedRatio,
		Top3Share:           top3Share,
		ActiveCategoryCount: activeCategoryCount,
		Categories:          categories,
		MonthlySeries:       series,
	}, nil
}
