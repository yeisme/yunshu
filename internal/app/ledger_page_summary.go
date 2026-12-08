package app

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/binary"
	"maps"
	"math"
	"slices"
	"strings"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

// EntriesSummary computes all panels over the same filtered rows and read snapshot.
func (a *App) EntriesSummary(ctx context.Context, q LedgerPageQuery) (LedgerSummary, error) {
	if err := a.requireStore(); err != nil {
		return LedgerSummary{}, err
	}
	now := a.now()
	v, err := newLedgerView(q, now)
	if err != nil {
		return LedgerSummary{}, err
	}
	var out LedgerSummary
	err = a.withLedgerRead(ctx, v, now, func(tx *sql.Tx, cache *store.ReadCache, domain string) error {
		key := v.summaryKey(domain)
		if cache != nil {
			if saved, ok := cache.Get(key).(LedgerSummary); ok {
				out = saved.clone()
				out.AsOf = v.query.AsOf
				return nil
			}
		}
		out = LedgerSummary{AsOf: v.query.AsOf, StatusCounts: map[string]int{}, AccountNames: []string{}, Groups: []LedgerCategoryGroup{}, Merchants: []LedgerMerchantSummary{}}
		if err := v.aggregateSummary(ctx, tx, cache, &out); err != nil {
			return err
		}
		if cache != nil {
			cache.Put(key, out.clone())
			cache.Put("count/"+domain, out.Total)
		}
		return nil
	})
	if err != nil {
		return LedgerSummary{}, MapError(err)
	}
	return out, nil
}

func cloneSummaryPtr[T any](v *T) *T {
	if v == nil {
		return nil
	}
	value := *v
	return &value
}
func (s LedgerSummary) clone() LedgerSummary {
	s.TotalMinor = cloneSummaryPtr(s.TotalMinor)
	s.CurrentMinor = cloneSummaryPtr(s.CurrentMinor)
	s.PreviousMinor = cloneSummaryPtr(s.PreviousMinor)
	s.PendingAmountMinor = cloneSummaryPtr(s.PendingAmountMinor)
	s.ExcludedAmountMinor = cloneSummaryPtr(s.ExcludedAmountMinor)
	s.PendingCurrency = cloneSummaryPtr(s.PendingCurrency)
	s.ExcludedCurrency = cloneSummaryPtr(s.ExcludedCurrency)
	s.StatusCounts = maps.Clone(s.StatusCounts)
	s.AccountNames = slices.Clone(s.AccountNames)
	s.Daily = slices.Clone(s.Daily)
	s.Groups = slices.Clone(s.Groups)
	for i := range s.Groups {
		s.Groups[i].TotalMinor = cloneSummaryPtr(s.Groups[i].TotalMinor)
	}
	s.Merchants = slices.Clone(s.Merchants)
	for i := range s.Merchants {
		m := &s.Merchants[i]
		m.CategoryID = cloneSummaryPtr(m.CategoryID)
		m.PrevMinor = cloneSummaryPtr(m.PrevMinor)
	}
	return s
}

// Group identical dimensions inside SQLite so only subtotals cross the driver.
// Old rows have no merchant/day dimension. The latest priced row for a merchant
// is needed only among the categories represented in its eligible time window.
const summaryProjection = `SELECT e.status,e.currency,e.direction,e.account_id,e.category_id,
 CASE WHEN e.business_date BETWEEN ? AND ? THEN e.business_date ELSE '' END AS day,
 CASE WHEN e.status='confirmed' AND e.direction IN ('expense','refund') AND e.business_date BETWEEN ? AND ? THEN coalesce(e.merchant_name,'') ELSE '' END AS merchant,
 CASE WHEN e.currency='CNY' THEN e.amount_minor ELSE (SELECT CASE WHEN x.settlement_currency='CNY' THEN x.settlement_amount_minor END FROM entry_settlement x WHERE x.entry_id=e.entry_id AND x.superseded_at IS NULL ORDER BY x.created_at DESC,x.rowid DESC LIMIT 1) END AS cny,
 e.amount_minor,e.entry_id,e.occurred_at_epoch_ms,e.occurred_at,
 e.entry_id IN (SELECT entity_id FROM attachment_link WHERE entity_type='entry' AND removed_at IS NULL) AS evidence`

// Split a non-negative integer sum into limbs. A heterogeneous queue has no
// displayed amount, even if its combined native amounts exceed int64. Only
// check for overflow once currency and direction are known to be uniform.
type summaryQueue struct {
	currency, direction string
	mixed, overflow     bool
	amountMinor         int64
}

func (q *summaryQueue) add(currency, direction string, hi, lo int64) {
	if q.currency == "" {
		q.currency, q.direction = currency, direction
	}
	if q.currency != currency || q.direction != direction {
		q.mixed = true
	}
	if q.mixed || q.overflow {
		return
	}
	const base = int64(1 << 32)
	if hi > math.MaxInt64/base {
		q.overflow = true
		return
	}
	v, err := checkedAddInt64(hi*base, lo)
	if err == nil {
		q.amountMinor, err = checkedAddInt64(q.amountMinor, v)
	}
	q.overflow = err != nil
}
func (q *summaryQueue) values() (*string, *int64, error) {
	if q.currency == "" || q.mixed {
		return nil, nil, nil
	}
	if q.overflow {
		return nil, nil, NewError(model.CodeAmountOverflow, false, "金额超出 int64 范围")
	}
	return &q.currency, &q.amountMinor, nil
}

// summaryBucket is either one immutable Dataset entry or a group of SQL rows
// sharing every dimension. Both sources feed the same financial arithmetic.
type summaryBucket struct {
	status, currency, direction, account, day, merchant, latest string
	category                                                    sql.NullString
	count, evidence, missing                                    int
	nativeHigh, nativeLow, amountMinor                          int64
}

type merchantSubtotal struct {
	LedgerMerchantSummary
	previousMinor int64
	latest        string
}

// A fixed-width, big-endian timestamp precedes the unique ID so comparisons
// preserve SQLite's instant/sub-millisecond/ID ordering (including before 1970).
func merchantOrderKey(e *model.LedgerEntry) string {
	at, _ := time.Parse(time.RFC3339Nano, e.OccurredAt) // parsed when the Dataset was built
	var key [12]byte
	binary.BigEndian.PutUint64(key[:8], uint64(e.OccurredAtEpochMS)^(1<<63))
	binary.BigEndian.PutUint32(key[8:], uint32(at.Nanosecond()%1_000_000))
	return string(key[:]) + e.EntryID
}

func summaryNames(ctx context.Context, tx *sql.Tx, query string) (map[string]string, error) {
	rows, err := tx.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var id, name string
		if err := rows.Scan(&id, &name); err != nil {
			return nil, err
		}
		out[id] = name
	}
	return out, rows.Err()
}

func (v *ledgerView) aggregateSummary(ctx context.Context, tx *sql.Tx, cache *store.ReadCache, out *LedgerSummary) error {
	days, byDate, err := v.prepareDays(ctx, tx)
	if err != nil {
		return err
	}
	n := len(days)
	today, start := days[n-1].Date, days[n-30].Date
	earliest := days[n-60].Date
	for _, d := range days[n-60 : n-30] {
		if !d.covered {
			earliest = start
			break
		}
	}
	var accounts, categories map[string]string
	var snapshot *ledger.Dataset
	var rawLabels map[string]string
	if v.allVisible && len(v.filters) == 0 && cache != nil {
		snapshot, rawLabels = cache.Dataset()
		if snapshot != nil && snapshot.AsOf().Format(time.DateOnly) != v.asOf.Format(time.DateOnly) {
			snapshot = nil
		}
	}
	accounts, err = summaryNames(ctx, tx, `SELECT account_id,name FROM account UNION ALL SELECT account_id,name FROM ledger_accounts l WHERE NOT EXISTS(SELECT 1 FROM account a WHERE a.account_id=l.account_id)`)
	if err != nil {
		return err
	}
	categories, err = summaryNames(ctx, tx, "SELECT category_id,name FROM category")
	if err != nil {
		return err
	}
	missingGroups := map[string]bool{}
	groups := map[string]*LedgerCategoryGroup{}
	names := map[string]bool{}
	merchants := map[string]*merchantSubtotal{}
	var pending, excluded summaryQueue
	consume := func(row summaryBucket) error {
		out.Total += row.count
		out.StatusCounts[row.status] += row.count
		out.EvidenceCount += row.evidence
		names[accounts[row.account]] = true
		switch row.status {
		case "pending":
			pending.add(row.currency, row.direction, row.nativeHigh, row.nativeLow)
		case "excluded", "voided":
			excluded.add(row.currency, row.direction, row.nativeHigh, row.nativeLow)
			// A voided-only queue still exposes an excluded count of zero.
			if _, ok := out.StatusCounts["excluded"]; !ok {
				out.StatusCounts["excluded"] = 0
			}
		}
		id := row.category.String
		g := groups[id]
		if g == nil {
			name, ok := categories[id]
			if !ok {
				name = "未归类"
			}
			g = &LedgerCategoryGroup{CategoryID: id, CategoryName: name, TotalMinor: new(int64)}
			if !row.category.Valid {
				g.CategoryID = "uncategorized"
			}
			groups[id] = g
		}
		g.Count += row.count
		d := byDate[row.day]
		if row.status == "pending" && row.direction == "expense" && d != nil {
			d.pendingMissing += row.missing
			d.PendingMinor, err = checkedAddInt64(d.PendingMinor, row.amountMinor)
			if err != nil {
				return err
			}
		}
		if row.status != "confirmed" || row.direction != "expense" && row.direction != "refund" {
			return nil
		}
		if row.direction == "refund" {
			row.amountMinor = -row.amountMinor
		}
		out.MissingFX += row.missing
		// Keep the partial priced sum for the group even when some rates are missing.
		*g.TotalMinor, err = checkedAddInt64(*g.TotalMinor, row.amountMinor)
		if err != nil {
			return err
		}
		if row.missing > 0 {
			missingGroups[g.CategoryID] = true
		}
		if d != nil {
			d.pricedMissing += row.missing
			d.Count += row.count - row.missing
			d.ConfirmedMinor, err = checkedAddInt64(d.ConfirmedMinor, row.amountMinor)
			if err != nil {
				return err
			}
			if d.Count > 0 {
				d.State = "observed"
			}
		}
		if row.merchant == "" {
			return nil
		}
		out.MerchantMissingFX += row.missing
		m := merchants[row.merchant]
		if m == nil {
			m = &merchantSubtotal{LedgerMerchantSummary: LedgerMerchantSummary{Merchant: row.merchant}}
			merchants[row.merchant] = m
		}
		if row.latest > m.latest {
			m.latest = row.latest
			m.CategoryID = nil
			if row.category.Valid {
				m.CategoryID = cloneSummaryPtr(&row.category.String)
			}
		}
		if row.day >= start {
			m.NowMinor, err = checkedAddInt64(m.NowMinor, row.amountMinor)
			m.Count += row.count - row.missing
		} else {
			m.previousMinor, err = checkedAddInt64(m.previousMinor, row.amountMinor)
		}
		if err != nil {
			return err
		}
		return nil
	}
	if snapshot != nil {
		seed := snapshot.SeedData()
		for i := range seed.Entries {
			if i%1024 == 0 {
				if err := ctx.Err(); err != nil {
					return err
				}
			}
			e := &seed.Entries[i]
			var cat sql.NullString
			if e.CategoryID != nil {
				cat = sql.NullString{String: *e.CategoryID, Valid: true}
			}
			amountMinor := e.AmountMinor
			missing := 0
			if e.Currency != "CNY" {
				amountMinor = 0
				missing = 1
				if e.SettlementCurrency != nil && *e.SettlementCurrency == "CNY" && e.SettlementAmountMinor != nil {
					amountMinor = *e.SettlementAmountMinor
					missing = 0
				}
			}
			day := e.BusinessDate
			merchant, latest := "", ""
			if day >= earliest && day <= today && e.MerchantName != nil && e.Status == "confirmed" && (e.Direction == "expense" || e.Direction == "refund") {
				merchant = *e.MerchantName
				if raw, ok := rawLabels[e.EntryID]; ok {
					merchant = raw
				}
				if merchant != "" && missing == 0 {
					latest = merchantOrderKey(e)
				}
			}
			evidence := 0
			if e.AttachmentCount > 0 {
				evidence = 1
			}
			if err := consume(summaryBucket{status: e.Status, currency: e.Currency, direction: e.Direction, account: e.AccountID, day: day, merchant: merchant, latest: latest, category: cat, count: 1, evidence: evidence, missing: missing, nativeHigh: e.AmountMinor >> 32, nativeLow: e.AmountMinor & 0xffffffff, amountMinor: amountMinor}); err != nil {
				return err
			}
		}
	} else {
		query := "WITH base AS (" + summaryProjection + v.from(0) + v.where() + `) SELECT status,currency,direction,account_id,category_id,day,merchant,count(*),sum(evidence),
 sum(CASE WHEN status IN ('pending','excluded','voided') THEN amount_minor >> 32 ELSE 0 END),
 sum(CASE WHEN status IN ('pending','excluded','voided') THEN amount_minor & 4294967295 ELSE 0 END),
 coalesce(sum(CASE WHEN (status='confirmed' AND direction IN ('expense','refund')) OR (day!='' AND status='pending' AND direction='expense') THEN cny END),0),
 count(CASE WHEN cny IS NULL THEN 1 END),
 coalesce(max(CASE WHEN merchant!='' AND cny IS NOT NULL THEN printf('%d%016x%06d',occurred_at_epoch_ms>=0,occurred_at_epoch_ms,` + strings.ReplaceAll(ledgerSubMS, "e.occurred_at", "occurred_at") + `)||entry_id END),'')
 FROM base GROUP BY status,currency,direction,account_id,category_id,day,merchant`
		args := append([]any{days[0].Date, today, earliest, today}, v.args...)
		rows, err := tx.QueryContext(ctx, query, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var row summaryBucket
			if err := rows.Scan(&row.status, &row.currency, &row.direction, &row.account, &row.category, &row.day, &row.merchant, &row.count, &row.evidence, &row.nativeHigh, &row.nativeLow, &row.amountMinor, &row.missing, &row.latest); err != nil {
				return err
			}
			if err := consume(row); err != nil {
				return err
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}
	}
	out.PendingCurrency, out.PendingAmountMinor, err = pending.values()
	if err != nil {
		return err
	}
	out.ExcludedCurrency, out.ExcludedAmountMinor, err = excluded.values()
	if err != nil {
		return err
	}
	for name := range names {
		out.AccountNames = append(out.AccountNames, name)
	}
	slices.Sort(out.AccountNames)
	for _, g := range groups {
		out.Groups = append(out.Groups, *g)
	}
	slices.SortFunc(out.Groups, func(a, b LedgerCategoryGroup) int {
		return cmp.Or(strings.Compare(a.CategoryName, b.CategoryName), strings.Compare(a.CategoryID, b.CategoryID))
	})
	var total int64
	for i := range out.Groups {
		g := &out.Groups[i]
		total, err = checkedAddInt64(total, *g.TotalMinor)
		if err != nil {
			return err
		}
		if missingGroups[g.CategoryID] {
			g.TotalMinor = nil
		}
	}
	if out.MissingFX == 0 {
		out.TotalMinor = &total
	}
	if err := v.finishDays(days, out); err != nil {
		return err
	}
	for _, m := range merchants {
		if m.NowMinor > 0 {
			if out.PrevCovered {
				m.PrevMinor = &m.previousMinor
			}
			out.Merchants = append(out.Merchants, m.LedgerMerchantSummary)
		}
	}
	slices.SortFunc(out.Merchants, func(a, b LedgerMerchantSummary) int {
		return cmp.Or(cmp.Compare(b.NowMinor, a.NowMinor), strings.Compare(a.Merchant, b.Merchant))
	})
	if len(out.Merchants) > 8 {
		out.MerchantRestCount = len(out.Merchants) - 8
		for _, m := range out.Merchants[8:] {
			out.MerchantRestMinor, err = checkedAddInt64(out.MerchantRestMinor, m.NowMinor)
			if err != nil {
				return err
			}
		}
		out.Merchants = slices.Clone(out.Merchants[:8])
	}
	return nil
}

type ledgerSummaryDay struct {
	LedgerDaySummary
	pricedMissing, pendingMissing int
	covered                       bool
}

func (v *ledgerView) prepareDays(ctx context.Context, tx *sql.Tx) ([]ledgerSummaryDay, map[string]*ledgerSummaryDay, error) {
	sources, err := loadSourcesTx(ctx, tx)
	if err != nil {
		return nil, nil, err
	}
	today := dayStartShanghai(v.asOf)
	dayCount := max(60, v.query.Days)
	days := make([]ledgerSummaryDay, dayCount)
	byDate := make(map[string]*ledgerSummaryDay, dayCount)
	for i := range days {
		d := &days[i]
		d.Date = today.AddDate(0, 0, i+1-dayCount).Format(time.DateOnly)
		d.State = "gap"
		if (v.query.From == "" || d.Date >= v.query.From) && (v.query.To == "" || d.Date <= v.query.To) {
			for _, s := range sources {
				if s.CoverageStart != nil && s.CoverageEnd != nil && *s.CoverageStart <= d.Date && d.Date <= *s.CoverageEnd {
					d.covered = true
					d.State = "no_record"
					break
				}
			}
		}
		byDate[d.Date] = d
	}
	return days, byDate, nil
}
func (v *ledgerView) finishDays(days []ledgerSummaryDay, out *LedgerSummary) error {
	dayCount := len(days)
	var err error
	var current, previous int64
	var previousCovered, previousMissing int
	out.PrevCovered = true
	for i, d := range days {
		if i >= dayCount-v.query.Days {
			out.Daily = append(out.Daily, d.LedgerDaySummary)
			if d.State != "gap" {
				out.DailyCoveredDays++
			}
			out.DailyTotalMinor, err = checkedAddInt64(out.DailyTotalMinor, d.ConfirmedMinor)
			if err != nil {
				return err
			}
			out.DailyMissingFX += d.pricedMissing + d.pendingMissing
		}
		switch {
		case i >= dayCount-30:
			current, err = checkedAddInt64(current, d.ConfirmedMinor)
			if d.State != "gap" {
				out.CurrentCoveredDays++
			}
			out.CurrentMissingFX += d.pricedMissing
		case i >= dayCount-60:
			previous, err = checkedAddInt64(previous, d.ConfirmedMinor)
			if d.State != "gap" {
				previousCovered++
			}
			previousMissing += d.pricedMissing
			out.PrevCovered = out.PrevCovered && d.covered
		}
		if err != nil {
			return err
		}
	}
	if out.CurrentMissingFX == 0 && out.CurrentCoveredDays > 0 {
		out.CurrentMinor = &current
	}
	if out.CurrentCoveredDays == 30 && previousCovered == 30 && out.CurrentMissingFX == 0 && previousMissing == 0 && previous > 0 {
		out.PreviousMinor = &previous
	}
	return nil
}
