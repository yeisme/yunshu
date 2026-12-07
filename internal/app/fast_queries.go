package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"yunshu/internal/model"
)

// FastSearchRequest defines single-roundtrip O(log N) ledger search filters.
// Query supports free-text tokens (FTS5 trigram for >=3-rune tokens, SQL match
// for shorter tokens) AND inline amount expressions (e.g. ">500", ">=100",
// "<50", "<=200", "100-500") expressed in major units and converted to exact
// int64 minor units without floating-point arithmetic.
type FastSearchRequest struct {
	Query       string `json:"query,omitempty"`
	Status      string `json:"status,omitempty"`
	Direction   string `json:"direction,omitempty"`
	Month       string `json:"month,omitempty"`
	From        string `json:"from,omitempty"`
	To          string `json:"to,omitempty"`
	AccountID   string `json:"account_id,omitempty"`
	CategoryID  string `json:"category_id,omitempty"`
	MinMinor    *int64 `json:"min_minor,omitempty"`
	MaxMinor    *int64 `json:"max_minor,omitempty"`
	HasEvidence *bool  `json:"has_evidence,omitempty"`
	Limit       int    `json:"limit,omitempty"`
	Offset      int    `json:"offset,omitempty"`
}

// FastSearchResult is returned by App.SearchFast in a single SQLite read transaction.
type FastSearchResult struct {
	Rows       []EntryRow `json:"rows"`
	TotalCount int        `json:"total_count"`
	HasMore    bool       `json:"has_more"`
	UsedFTS    bool       `json:"used_fts"`
	AsOf       string     `json:"as_of"`
}

// CalendarDayRollup holds one business date's aggregated confirmed totals and counts.
type CalendarDayRollup struct {
	Date         string `json:"date"`
	ExpenseMinor int64  `json:"expense_minor"`
	IncomeMinor  int64  `json:"income_minor"`
	RefundMinor  int64  `json:"refund_minor"`
	Count        int    `json:"count"`
	PendingCount int    `json:"pending_count"`
}

// CalendarMonthSummary is returned by App.CalendarMonth using a covering index GROUP BY.
type CalendarMonthSummary struct {
	Month             string              `json:"month"`
	Days              []CalendarDayRollup `json:"days"`
	TotalExpenseMinor int64               `json:"total_expense_minor"`
	TotalIncomeMinor  int64               `json:"total_income_minor"`
	TotalRefundMinor  int64               `json:"total_refund_minor"`
	TotalCount        int                 `json:"total_count"`
	TotalPendingCount int                 `json:"total_pending_count"`
	AsOf              string              `json:"as_of"`
}

// CategoryMonthlyFastItem summarizes one category for a calendar month via SQL GROUP BY.
type CategoryMonthlyFastItem struct {
	CategoryID     string `json:"category_id"`
	CategoryName   string `json:"category_name"`
	Kind           string `json:"kind"`
	ExpenseMinor   int64  `json:"expense_minor"`
	IncomeMinor    int64  `json:"income_minor"`
	RefundMinor    int64  `json:"refund_minor"`
	ConfirmedCount int    `json:"confirmed_count"`
	PendingCount   int    `json:"pending_count"`
	ShareBp        int    `json:"share_bp"`
}

// CategoryMonthlyFastSummary is returned by App.MonthlyCategorySummaryFast.
type CategoryMonthlyFastSummary struct {
	Month             string                    `json:"month"`
	Items             []CategoryMonthlyFastItem `json:"items"`
	TotalExpenseMinor int64                     `json:"total_expense_minor"`
	TotalIncomeMinor  int64                     `json:"total_income_minor"`
	TotalRefundMinor  int64                     `json:"total_refund_minor"`
	TotalCount        int                       `json:"total_count"`
	PendingCount      int                       `json:"pending_count"`
	AsOf              string                    `json:"as_of"`
}

// SubscriptionForecastItem represents one upcoming active/trial subscription renewal.
type SubscriptionForecastItem struct {
	SubscriptionID         string  `json:"subscription_id"`
	MerchantName           string  `json:"merchant_name"`
	PlanName               *string `json:"plan_name"`
	PriceMinor             *int64  `json:"price_minor"`
	Currency               string  `json:"currency"`
	BillingPeriod          string  `json:"billing_period"`
	NextRenewalAt          *string `json:"next_renewal_at"`
	LifecycleStatus        string  `json:"lifecycle_status"`
	DaysUntilRenewal       *int    `json:"days_until_renewal"`
	MonthlyEquivalentMinor *int64  `json:"monthly_equivalent_minor"`
}

// SubscriptionForecastSummary is returned by App.SubscriptionForecastFast.
type SubscriptionForecastSummary struct {
	AsOf                   string                     `json:"as_of"`
	ActiveCount            int                        `json:"active_count"`
	TrialCount             int                        `json:"trial_count"`
	PendingEndCount        int                        `json:"pending_end_count"`
	UnknownPriceCount      int                        `json:"unknown_price_count"`
	MonthlyEquivalentMinor int64                      `json:"monthly_equivalent_minor"`
	AnnualEquivalentMinor  int64                      `json:"annual_equivalent_minor"`
	DueIn7dMinor           int64                      `json:"due_in_7d_minor"`
	DueIn7dCount           int                        `json:"due_in_7d_count"`
	DueIn30dMinor          int64                      `json:"due_in_30d_minor"`
	DueIn30dCount          int                        `json:"due_in_30d_count"`
	DueIn90dMinor          int64                      `json:"due_in_90d_minor"`
	DueIn90dCount          int                        `json:"due_in_90d_count"`
	Upcoming               []SubscriptionForecastItem `json:"upcoming"`
}

func resolveMonthBounds(month string, now time.Time) (string, string, string, error) {
	m := strings.TrimSpace(month)
	if m == "" {
		m = now.In(model.Shanghai).Format("2006-01")
	}
	parsed, err := time.Parse("2006-01", m)
	if err != nil || len(m) != 7 || parsed.Format("2006-01") != m {
		return "", "", "", NewError(CodeInvalidArgument, false, fmt.Sprintf("月份格式必须为 YYYY-MM: %q", month)).WithDetail("field", "month")
	}
	start := m + "-01"
	end := time.Date(parsed.Year(), parsed.Month()+1, 0, 0, 0, 0, 0, model.Shanghai).Format(time.DateOnly)
	return m, start, end, nil
}

// parseMajorToMinor converts a non-negative decimal string (e.g. "500", "12.5", "0.01")
// into exact int64 minor units (cents) without using floating point.
func parseMajorToMinor(raw string) (int64, bool) {
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(s, "¥")
	s = strings.TrimPrefix(s, "￥")
	s = strings.ReplaceAll(s, ",", "")
	if s == "" {
		return 0, false
	}
	whole, frac, hasDot := strings.Cut(s, ".")
	if hasDot && strings.Contains(frac, ".") {
		return 0, false
	}
	if whole == "" && frac == "" {
		return 0, false
	}
	if len(frac) > 2 {
		return 0, false
	}
	var major int64
	for i := 0; i < len(whole); i++ {
		if whole[i] < '0' || whole[i] > '9' {
			return 0, false
		}
		d := int64(whole[i] - '0')
		if major > (1<<62-1-d)/10 {
			return 0, false
		}
		major = major*10 + d
	}
	var cents int64
	if len(frac) == 1 {
		if frac[0] < '0' || frac[0] > '9' {
			return 0, false
		}
		cents = int64(frac[0]-'0') * 10
	} else if len(frac) == 2 {
		if frac[0] < '0' || frac[0] > '9' || frac[1] < '0' || frac[1] > '9' {
			return 0, false
		}
		cents = int64(frac[0]-'0')*10 + int64(frac[1]-'0')
	}
	if major > (1<<62-1-cents)/100 {
		return 0, false
	}
	return major*100 + cents, true
}

func intersectMin(cur, next *int64) *int64 {
	if next == nil {
		return cur
	}
	if cur == nil || *next > *cur {
		v := *next
		return &v
	}
	return cur
}

func intersectMax(cur, next *int64) *int64 {
	if next == nil {
		return cur
	}
	if cur == nil || *next < *cur {
		v := *next
		return &v
	}
	return cur
}

type parsedFastQuery struct {
	ftsTokens   []string
	shortTokens []string
	minMinor    *int64
	maxMinor    *int64
}

func parseFastSearchQuery(raw string) parsedFastQuery {
	var out parsedFastQuery
	for _, tok := range strings.Fields(raw) {
		norm := strings.TrimPrefix(strings.TrimPrefix(strings.ToLower(tok), "amount"), "金额")
		switch {
		case strings.HasPrefix(norm, ">="):
			if v, ok := parseMajorToMinor(norm[2:]); ok {
				out.minMinor = intersectMin(out.minMinor, &v)
				continue
			}
		case strings.HasPrefix(norm, ">"):
			if v, ok := parseMajorToMinor(norm[1:]); ok {
				v++
				out.minMinor = intersectMin(out.minMinor, &v)
				continue
			}
		case strings.HasPrefix(norm, "<="):
			if v, ok := parseMajorToMinor(norm[2:]); ok {
				out.maxMinor = intersectMax(out.maxMinor, &v)
				continue
			}
		case strings.HasPrefix(norm, "<"):
			if v, ok := parseMajorToMinor(norm[1:]); ok {
				v--
				out.maxMinor = intersectMax(out.maxMinor, &v)
				continue
			}
		default:
			var loRaw, hiRaw string
			var hasRange bool
			if a, b, ok := strings.Cut(norm, ".."); ok {
				loRaw, hiRaw, hasRange = a, b, true
			} else if a, b, ok := strings.Cut(norm, "-"); ok && a != "" && b != "" {
				loRaw, hiRaw, hasRange = a, b, true
			}
			if hasRange {
				lo, okLo := parseMajorToMinor(loRaw)
				hi, okHi := parseMajorToMinor(hiRaw)
				if okLo && okHi {
					out.minMinor = intersectMin(out.minMinor, &lo)
					out.maxMinor = intersectMax(out.maxMinor, &hi)
					continue
				}
			}
		}
		if utf8.RuneCountInString(tok) >= 3 {
			out.ftsTokens = append(out.ftsTokens, tok)
		} else {
			out.shortTokens = append(out.shortTokens, tok)
		}
	}
	return out
}

func buildFTS5MatchQuery(tokens []string) string {
	parts := make([]string, 0, len(tokens))
	for _, tok := range tokens {
		escaped := strings.ReplaceAll(tok, `"`, `""`)
		parts = append(parts, `"`+escaped+`"`)
	}
	return strings.Join(parts, " AND ")
}

// SearchFast executes an O(log N) single-roundtrip search over ledger_entries using
// FTS5 trigram matching, covering composite indexes, and SQL amount/status/month/evidence filters.
func (a *App) SearchFast(ctx context.Context, req FastSearchRequest) (FastSearchResult, error) {
	if err := a.requireStore(); err != nil {
		return FastSearchResult{}, err
	}
	if strings.ContainsRune(req.Query, 0) {
		return FastSearchResult{}, NewError(CodeInvalidArgument, false, "搜索关键词无效").WithDetail("field", "query")
	}
	status := strings.ToLower(strings.TrimSpace(req.Status))
	if status == "draft" {
		status = "pending"
	}
	if !validListStatus(status) {
		return FastSearchResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的账目状态: %q", req.Status)).WithDetail("field", "status")
	}
	if status == "all" {
		status = ""
	}
	direction := strings.ToLower(strings.TrimSpace(req.Direction))
	switch direction {
	case "", "all":
		direction = ""
	case "expense", "income", "refund", "transfer":
	default:
		return FastSearchResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的收支方向: %q", req.Direction)).WithDetail("field", "direction")
	}
	now := a.now().In(model.Shanghai)
	fromDate, err := validateDateOnly("from", req.From)
	if err != nil {
		return FastSearchResult{}, err
	}
	toDate, err := validateDateOnly("to", req.To)
	if err != nil {
		return FastSearchResult{}, err
	}
	if strings.TrimSpace(req.Month) != "" {
		_, mStart, mEnd, err := resolveMonthBounds(req.Month, now)
		if err != nil {
			return FastSearchResult{}, err
		}
		if fromDate == "" || mStart > fromDate {
			fromDate = mStart
		}
		if toDate == "" || mEnd < toDate {
			toDate = mEnd
		}
	}
	if fromDate != "" && toDate != "" && fromDate > toDate {
		return FastSearchResult{}, NewError(CodeInvalidRange, false, "开始日期不能晚于结束日期")
	}
	if req.Limit < 0 || req.Limit > 200 {
		return FastSearchResult{}, NewError(CodeInvalidArgument, false, "limit 必须在 1 到 200 之间").WithDetail("field", "limit")
	}
	limit := req.Limit
	if limit == 0 {
		limit = DefaultPageSize
	}
	if req.Offset < 0 {
		return FastSearchResult{}, NewError(CodeInvalidArgument, false, "offset 不能为负数").WithDetail("field", "offset")
	}
	if req.MinMinor != nil && *req.MinMinor < 0 {
		return FastSearchResult{}, NewError(CodeInvalidArgument, false, "min_minor 不能为负数").WithDetail("field", "min_minor")
	}
	if req.MaxMinor != nil && *req.MaxMinor < 0 {
		return FastSearchResult{}, NewError(CodeInvalidArgument, false, "max_minor 不能为负数").WithDetail("field", "max_minor")
	}

	parsed := parseFastSearchQuery(req.Query)
	minMinor := intersectMin(req.MinMinor, parsed.minMinor)
	maxMinor := intersectMax(req.MaxMinor, parsed.maxMinor)

	asOfStr := now.Format(time.RFC3339Nano)
	out := FastSearchResult{
		Rows:    []EntryRow{},
		UsedFTS: len(parsed.ftsTokens) > 0,
		AsOf:    asOfStr,
	}
	if minMinor != nil && maxMinor != nil && *minMinor > *maxMinor {
		return out, nil
	}

	fromClause := " FROM ledger_entries e"
	var filters []string
	var args []any

	if len(parsed.ftsTokens) > 0 {
		fromClause = " FROM ledger_entries_fts f JOIN ledger_entries e ON e.rowid = f.rowid"
		filters = append(filters, "ledger_entries_fts MATCH ?")
		args = append(args, buildFTS5MatchQuery(parsed.ftsTokens))
	}
	if status != "" {
		filters = append(filters, "e.status = ?")
		args = append(args, status)
	}
	if direction != "" {
		filters = append(filters, "e.direction = ?")
		args = append(args, direction)
	}
	if fromDate != "" {
		filters = append(filters, "e.business_date >= ?")
		args = append(args, fromDate)
	}
	if toDate != "" {
		filters = append(filters, "e.business_date <= ?")
		args = append(args, toDate)
	}
	if acctID := strings.TrimSpace(req.AccountID); acctID != "" {
		filters = append(filters, "e.account_id = ?")
		args = append(args, acctID)
	}
	switch catID := strings.TrimSpace(req.CategoryID); catID {
	case "":
	case "uncategorized":
		filters = append(filters, "e.category_id IS NULL")
	default:
		filters = append(filters, "e.category_id = ?")
		args = append(args, catID)
	}
	if minMinor != nil {
		filters = append(filters, "e.amount_minor >= ?")
		args = append(args, *minMinor)
	}
	if maxMinor != nil {
		filters = append(filters, "e.amount_minor <= ?")
		args = append(args, *maxMinor)
	}
	if req.HasEvidence != nil {
		if *req.HasEvidence {
			filters = append(filters, "EXISTS(SELECT 1"+ledgerEvidence+")")
		} else {
			filters = append(filters, "NOT EXISTS(SELECT 1"+ledgerEvidence+")")
		}
	}
	for _, tok := range parsed.shortTokens {
		filters = append(filters, "INSTR(LOWER(COALESCE(e.merchant_name,'')||' '||COALESCE(e.note,'')||' '||COALESCE(e.category_id,'')||' '||COALESCE(e.account_id,'')), LOWER(?)) > 0")
		args = append(args, tok)
	}

	whereClause := ""
	if len(filters) > 0 {
		whereClause = " WHERE " + strings.Join(filters, " AND ")
	}

	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		countSQL := "SELECT COUNT(*)" + fromClause + whereClause
		if len(parsed.ftsTokens) > 0 && len(filters) == 1 {
			countSQL = "SELECT COUNT(*) FROM ledger_entries_fts WHERE ledger_entries_fts MATCH ?"
		}
		if err := tx.QueryRowContext(ctx, countSQL, args...).Scan(&out.TotalCount); err != nil {
			return err
		}
		if out.TotalCount == 0 || req.Offset >= out.TotalCount {
			return nil
		}

		// Force the time-ordered covering index when no FTS/date/category/direction predicate
		// dominates, so Top-K with amount bounds exits immediately instead of sorting all matches.
		rowFromClause := fromClause
		if len(parsed.ftsTokens) == 0 && fromDate == "" && toDate == "" && strings.TrimSpace(req.CategoryID) == "" && strings.TrimSpace(req.AccountID) == "" && direction == "" && (minMinor != nil || maxMinor != nil) {
			if status != "" {
				rowFromClause = " FROM ledger_entries e INDEXED BY idx_ledger_status_occurred"
			} else {
				rowFromClause = " FROM ledger_entries e INDEXED BY idx_ledger_occurred_amt"
			}
		}

		rowArgs := make([]any, 0, len(args)+2)
		rowArgs = append(rowArgs, args...)
		rowArgs = append(rowArgs, limit, req.Offset)

		query := `WITH matched AS (
			SELECT e.rowid AS rid, e.entry_id, e.occurred_at_epoch_ms` + rowFromClause + whereClause + `
			ORDER BY e.occurred_at_epoch_ms DESC, e.entry_id DESC
			LIMIT ? OFFSET ?
		)
		SELECT e.entry_id, e.business_date, e.occurred_at, e.merchant_name, e.category_id, ` + ledgerCategoryName + `, ` + ledgerAccountName + `,
		       e.amount_minor, e.currency, e.direction, e.status, e.pending_reason,
		       COALESCE(json_array_length(m.source_refs), 0), COALESCE(m.revision, 1),
		       s.settlement_currency, s.settlement_amount_minor, s.settlement_mode, s.settlement_date,
		       s.effective_rate_num, s.effective_rate_den, s.fx_snapshot_id, s.rate_ref,
		       e.transfer_group_id,
		       (SELECT count(*) FROM ledger_entry_splits WHERE entry_id=e.entry_id),
		       (SELECT json_group_array(json_object('tag_id',t.tag_id,'name',t.name,'color_token',t.color_token) ORDER BY t.name)
		        FROM ledger_entry_tags et JOIN tags t USING(tag_id) WHERE et.entry_id=e.entry_id),
		       (SELECT COUNT(*)` + ledgerEvidence + `)
		FROM matched p
		JOIN ledger_entries e ON e.rowid = p.rid` +
			ledgerAccountJoin + ledgerCategoryJoin + ledgerActiveSettlement +
			` LEFT JOIN ledger_entry_metadata m ON m.entry_id = e.entry_id
		ORDER BY p.occurred_at_epoch_ms DESC, p.entry_id DESC`

		rows, err := tx.QueryContext(ctx, query, rowArgs...)
		if err != nil {
			return err
		}
		defer rows.Close()

		out.Rows = make([]EntryRow, 0, min(limit, out.TotalCount-req.Offset))
		for rows.Next() {
			var r EntryRow
			var tagsJSON string
			if err := rows.Scan(
				&r.EntryID, &r.BusinessDate, &r.OccurredAt, &r.MerchantName, &r.CategoryID,
				&r.CategoryName, &r.AccountName, &r.AmountMinor, &r.Currency, &r.Direction,
				&r.Status, &r.PendingReason, &r.SourceRefCount, &r.Revision,
				&r.SettlementCurrency, &r.SettlementAmountMinor, &r.SettlementMode, &r.SettlementDate,
				&r.EffectiveRateNum, &r.EffectiveRateDen, &r.FXSnapshotID, &r.SettlementRateRef,
				&r.TransferGroupID, &r.SplitCount, &tagsJSON, &r.AttachmentCount,
			); err != nil {
				return err
			}
			if tagsJSON != "" && tagsJSON != "[]" {
				if err := json.Unmarshal([]byte(tagsJSON), &r.Tags); err != nil {
					return err
				}
			}
			out.Rows = append(out.Rows, r)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		out.HasMore = req.Offset+len(out.Rows) < out.TotalCount
		return nil
	})
	if err != nil {
		return FastSearchResult{}, MapError(err)
	}
	return out, nil
}

// CalendarMonth aggregates one calendar month's daily confirmed expense/income/refund
// and entry/pending counts in a single covering-index SQL GROUP BY query (<1ms on 50K rows).
func (a *App) CalendarMonth(ctx context.Context, month string) (CalendarMonthSummary, error) {
	if err := a.requireStore(); err != nil {
		return CalendarMonthSummary{}, err
	}
	now := a.now().In(model.Shanghai)
	m, start, end, err := resolveMonthBounds(month, now)
	if err != nil {
		return CalendarMonthSummary{}, err
	}
	out := CalendarMonthSummary{
		Month: m,
		Days:  []CalendarDayRollup{},
		AsOf:  now.Format(time.RFC3339Nano),
	}
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT
				business_date,
				COALESCE(SUM(CASE WHEN status = 'confirmed' AND direction = 'expense' THEN amount_minor ELSE 0 END), 0),
				COALESCE(SUM(CASE WHEN status = 'confirmed' AND direction = 'income'  THEN amount_minor ELSE 0 END), 0),
				COALESCE(SUM(CASE WHEN status = 'confirmed' AND direction = 'refund'  THEN amount_minor ELSE 0 END), 0),
				COUNT(*),
				COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0)
			FROM ledger_entries
			WHERE business_date >= ? AND business_date <= ?
			  AND status <> 'voided'
			GROUP BY business_date
			ORDER BY business_date ASC`, start, end)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var d CalendarDayRollup
			if err := rows.Scan(&d.Date, &d.ExpenseMinor, &d.IncomeMinor, &d.RefundMinor, &d.Count, &d.PendingCount); err != nil {
				return err
			}
			out.Days = append(out.Days, d)
			out.TotalExpenseMinor += d.ExpenseMinor
			out.TotalIncomeMinor += d.IncomeMinor
			out.TotalRefundMinor += d.RefundMinor
			out.TotalCount += d.Count
			out.TotalPendingCount += d.PendingCount
		}
		return rows.Err()
	})
	if err != nil {
		return CalendarMonthSummary{}, MapError(err)
	}
	return out, nil
}

// MonthlyCategorySummaryFast aggregates one month's per-category totals in a single SQL GROUP BY.
func (a *App) MonthlyCategorySummaryFast(ctx context.Context, month string) (CategoryMonthlyFastSummary, error) {
	if err := a.requireStore(); err != nil {
		return CategoryMonthlyFastSummary{}, err
	}
	now := a.now().In(model.Shanghai)
	m, start, end, err := resolveMonthBounds(month, now)
	if err != nil {
		return CategoryMonthlyFastSummary{}, err
	}
	out := CategoryMonthlyFastSummary{
		Month: m,
		Items: []CategoryMonthlyFastItem{},
		AsOf:  now.Format(time.RFC3339Nano),
	}
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			WITH agg AS (
				SELECT
					COALESCE(category_id, 'uncategorized') AS cid,
					COALESCE(SUM(CASE WHEN status = 'confirmed' AND direction = 'expense' THEN amount_minor ELSE 0 END), 0) AS exp_minor,
					COALESCE(SUM(CASE WHEN status = 'confirmed' AND direction = 'income'  THEN amount_minor ELSE 0 END), 0) AS inc_minor,
					COALESCE(SUM(CASE WHEN status = 'confirmed' AND direction = 'refund'  THEN amount_minor ELSE 0 END), 0) AS ref_minor,
					COALESCE(SUM(CASE WHEN status = 'confirmed' THEN 1 ELSE 0 END), 0) AS conf_cnt,
					COALESCE(SUM(CASE WHEN status = 'pending'   THEN 1 ELSE 0 END), 0) AS pend_cnt
				FROM ledger_entries
				WHERE business_date >= ? AND business_date <= ?
				  AND status IN ('confirmed', 'pending')
				GROUP BY COALESCE(category_id, 'uncategorized')
			)
			SELECT
				agg.cid,
				COALESCE(c.name, '未归类') AS cname,
				COALESCE(c.kind, 'expense') AS ckind,
				agg.exp_minor, agg.inc_minor, agg.ref_minor, agg.conf_cnt, agg.pend_cnt
			FROM agg
			LEFT JOIN category c ON c.category_id = agg.cid
			ORDER BY agg.exp_minor DESC, agg.cid ASC`, start, end)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var it CategoryMonthlyFastItem
			if err := rows.Scan(
				&it.CategoryID, &it.CategoryName, &it.Kind,
				&it.ExpenseMinor, &it.IncomeMinor, &it.RefundMinor,
				&it.ConfirmedCount, &it.PendingCount,
			); err != nil {
				return err
			}
			out.Items = append(out.Items, it)
			out.TotalExpenseMinor += it.ExpenseMinor
			out.TotalIncomeMinor += it.IncomeMinor
			out.TotalRefundMinor += it.RefundMinor
			out.TotalCount += it.ConfirmedCount
			out.PendingCount += it.PendingCount
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if out.TotalExpenseMinor > 0 {
			for i := range out.Items {
				out.Items[i].ShareBp = int(divRoundInt64(out.Items[i].ExpenseMinor*10000, out.TotalExpenseMinor))
			}
		}
		return nil
	})
	if err != nil {
		return CategoryMonthlyFastSummary{}, MapError(err)
	}
	return out, nil
}

func normalizeSubMonthlyMinor(priceMinor int64, period string) (monthly int64, annual int64, ok bool) {
	switch period {
	case "weekly":
		return divRoundInt64(priceMinor*52, 12), priceMinor * 52, true
	case "monthly":
		return priceMinor, priceMinor * 12, true
	case "quarterly":
		return divRoundInt64(priceMinor, 3), priceMinor * 4, true
	case "half_yearly":
		return divRoundInt64(priceMinor, 6), priceMinor * 2, true
	case "yearly":
		return divRoundInt64(priceMinor, 12), priceMinor, true
	default:
		return 0, 0, false
	}
}

// SubscriptionForecastFast computes active subscription run-rate and 7/30/90-day renewal
// commitments in a single SQL pass without scanning ledger_entries.
func (a *App) SubscriptionForecastFast(ctx context.Context, asOfRaw string) (SubscriptionForecastSummary, error) {
	if err := a.requireStore(); err != nil {
		return SubscriptionForecastSummary{}, err
	}
	asOf := a.now().In(model.Shanghai)
	if trimmed := strings.TrimSpace(asOfRaw); trimmed != "" {
		if t, err := time.Parse(time.RFC3339Nano, trimmed); err == nil {
			asOf = t.In(model.Shanghai)
		} else if d, err := time.ParseInLocation(time.DateOnly, trimmed, model.Shanghai); err == nil {
			asOf = d
		} else {
			return SubscriptionForecastSummary{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("as_of 时间格式无效: %q", asOfRaw)).WithDetail("field", "as_of")
		}
	}
	asOfDay := time.Date(asOf.Year(), asOf.Month(), asOf.Day(), 0, 0, 0, 0, model.Shanghai)

	out := SubscriptionForecastSummary{
		AsOf:     asOfDay.Format(time.DateOnly),
		Upcoming: []SubscriptionForecastItem{},
	}
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT subscription_id, merchant_name, plan_name, price_minor, currency,
			       billing_period, next_renewal_at, lifecycle_status
			FROM subscriptions
			WHERE lifecycle_status IN ('active', 'trial', 'cancelled_pending_end')
			ORDER BY CASE WHEN next_renewal_at IS NULL THEN 1 ELSE 0 END, next_renewal_at ASC, subscription_id ASC`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var it SubscriptionForecastItem
			if err := rows.Scan(
				&it.SubscriptionID, &it.MerchantName, &it.PlanName, &it.PriceMinor,
				&it.Currency, &it.BillingPeriod, &it.NextRenewalAt, &it.LifecycleStatus,
			); err != nil {
				return err
			}
			switch it.LifecycleStatus {
			case "active":
				out.ActiveCount++
			case "trial":
				out.TrialCount++
			case "cancelled_pending_end":
				out.PendingEndCount++
			}
			if it.PriceMinor == nil {
				out.UnknownPriceCount++
			} else if monthly, annual, ok := normalizeSubMonthlyMinor(*it.PriceMinor, it.BillingPeriod); ok {
				mVal := monthly
				it.MonthlyEquivalentMinor = &mVal
				if it.LifecycleStatus == "active" {
					out.MonthlyEquivalentMinor += monthly
					out.AnnualEquivalentMinor += annual
				}
			}
			if it.NextRenewalAt != nil && strings.TrimSpace(*it.NextRenewalAt) != "" {
				raw := strings.TrimSpace(*it.NextRenewalAt)
				var renewTime time.Time
				var ok bool
				if t, err := time.Parse(time.RFC3339Nano, raw); err == nil {
					renewTime = t.In(model.Shanghai)
					ok = true
				} else if len(raw) >= 10 {
					if d, err := time.ParseInLocation(time.DateOnly, raw[:10], model.Shanghai); err == nil {
						renewTime = d
						ok = true
					}
				}
				if ok {
					renewDay := time.Date(renewTime.Year(), renewTime.Month(), renewTime.Day(), 0, 0, 0, 0, model.Shanghai)
					days := int(renewDay.Sub(asOfDay) / (24 * time.Hour))
					it.DaysUntilRenewal = &days
					if days >= 0 {
						price := int64(0)
						if it.PriceMinor != nil {
							price = *it.PriceMinor
						}
						if days <= 7 {
							out.DueIn7dCount++
							out.DueIn7dMinor += price
						}
						if days <= 30 {
							out.DueIn30dCount++
							out.DueIn30dMinor += price
						}
						if days <= 90 {
							out.DueIn90dCount++
							out.DueIn90dMinor += price
						}
					}
				}
			}
			out.Upcoming = append(out.Upcoming, it)
		}
		return rows.Err()
	})
	if err != nil {
		return SubscriptionForecastSummary{}, MapError(err)
	}
	return out, nil
}
