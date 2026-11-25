package app

import (
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

const (
	// DefaultPageSize is the default page size for paginated read queries.
	DefaultPageSize = 50
	// MaxPageSize caps a single paginated read query (CONTRACT.md §3.2).
	MaxPageSize = 100
)

// LineageSummary is the non-secret provenance projection for a ledger entry.
type LineageSummary struct {
	LineageID   string  `json:"lineage_id"`
	SourceID    string  `json:"source_id"`
	ContentHash string  `json:"content_hash"`
	Locator     string  `json:"locator"`
	RawLabel    *string `json:"raw_label"`
	ImportedAt  string  `json:"imported_at"`
}

// EntryQuery filters ledger entries with cursor pagination and coverage reporting.
type EntryQuery struct {
	From           string   `json:"from,omitempty"`
	To             string   `json:"to,omitempty"`
	AccountIDs     []string `json:"account_ids,omitempty"`
	CategoryIDs    []string `json:"category_ids,omitempty"`
	Status         string   `json:"status,omitempty"` // ""|all|pending|draft|confirmed|excluded|voided
	Keyword        string   `json:"keyword,omitempty"`
	SearchNotes    bool     `json:"search_notes,omitempty"`
	Cursor         string   `json:"cursor,omitempty"`
	PageSize       int      `json:"page_size,omitempty"`
	IncludeLineage bool     `json:"include_lineage,omitempty"`
}

// EntryQueryItem pairs an authoritative EntrySnapshot with optional lineage metadata.
type EntryQueryItem struct {
	EntrySnapshot
	Lineage *LineageSummary `json:"lineage,omitempty"`
}

// EntryQueryResult is returned by App.QueryEntries.
type EntryQueryResult struct {
	Items      []EntryQueryItem `json:"items"`
	Total      int              `json:"total"`
	NextCursor *string          `json:"next_cursor"`
	Coverage   model.Coverage   `json:"coverage"`
	AsOf       time.Time        `json:"-"`
}

type ledgerCursor struct {
	EpochMS int64  `json:"e"`
	EntryID string `json:"i"`
}

type subCursor struct {
	SortKey string `json:"k"`
	SubID   string `json:"i"`
}

type auditCursor struct {
	RowID int64 `json:"r"`
}

func encodeCursor(prefix string, v any) string {
	raw, err := json.Marshal(v)
	if err != nil {
		return ""
	}
	return prefix + base64.RawURLEncoding.EncodeToString(raw)
}

func decodeCursor[T any](prefix, raw string) (T, error) {
	var zero T
	if !strings.HasPrefix(raw, prefix) {
		return zero, NewError(CodeInvalidArgument, false, "cursor 无效或已损坏").WithDetail("field", "cursor")
	}
	b, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(raw, prefix))
	if err != nil {
		return zero, NewError(CodeInvalidArgument, false, "cursor 无效或已损坏").WithDetail("field", "cursor")
	}
	var out T
	if err := json.Unmarshal(b, &out); err != nil {
		return zero, NewError(CodeInvalidArgument, false, "cursor 无效或已损坏").WithDetail("field", "cursor")
	}
	return out, nil
}

func normalizePageSize(pageSize int) (int, error) {
	if pageSize < 0 || pageSize > MaxPageSize {
		return 0, NewError(CodeInvalidArgument, false, fmt.Sprintf("page_size 必须在 1 到 %d 之间", MaxPageSize)).WithDetail("field", "page_size")
	}
	if pageSize == 0 {
		return DefaultPageSize, nil
	}
	return pageSize, nil
}

func cleanIDFilter(field string, raw []string) ([]string, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	out := make([]string, 0, len(raw))
	seen := make(map[string]bool, len(raw))
	for _, id := range raw {
		s := strings.TrimSpace(id)
		if s == "" {
			return nil, NewError(CodeInvalidArgument, false, fmt.Sprintf("%s 不允许包含空元素", field)).WithDetail("field", field)
		}
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out, nil
}

func parseRangeBoundary(field, raw string, endOfDay bool) (time.Time, bool, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Time{}, false, nil
	}
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t, true, nil
	}
	if d, err := time.ParseInLocation(time.DateOnly, s, model.Shanghai); err == nil {
		if endOfDay {
			return time.Date(d.Year(), d.Month(), d.Day(), 23, 59, 59, 999999999, model.Shanghai), true, nil
		}
		return d, true, nil
	}
	return time.Time{}, false, NewError(CodeInvalidArgument, false, fmt.Sprintf("%s 时间格式无效（需 RFC3339 或 YYYY-MM-DD）: %q", field, raw)).WithDetail("field", field)
}

const querySourcesSQL = `
SELECT s.source_id, s.name, s.source_type, s.last_success_at, s.coverage_start, s.coverage_end, s.status
FROM source s
WHERE json_extract(s.metadata, '$.import_capture_only') IS NOT 1
   OR EXISTS (SELECT 1 FROM ledger_sources l WHERE l.source_id = s.source_id)
UNION ALL
SELECT l.source_id, l.name, l.source_type, l.last_success_at, l.coverage_start, l.coverage_end, l.status
FROM ledger_sources l
LEFT JOIN source s USING(source_id)
WHERE s.source_id IS NULL
ORDER BY source_id`

func loadSourcesTx(ctx context.Context, tx *sql.Tx) ([]model.Source, error) {
	rows, err := tx.QueryContext(ctx, querySourcesSQL)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []model.Source{}
	for rows.Next() {
		var s model.Source
		var last, start, end sql.NullString
		if err := rows.Scan(&s.SourceID, &s.Name, &s.SourceType, &last, &start, &end, &s.Status); err != nil {
			return nil, err
		}
		if last.Valid {
			v := last.String
			s.LastSuccessAt = &v
		}
		if start.Valid {
			v := start.String
			s.CoverageStart = &v
		}
		if end.Valid {
			v := end.String
			s.CoverageEnd = &v
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

func dayStartShanghai(t time.Time) time.Time {
	sh := t.In(model.Shanghai)
	return time.Date(sh.Year(), sh.Month(), sh.Day(), 0, 0, 0, 0, model.Shanghai)
}

func computeCoverage(sources []model.Source, from, to time.Time) model.Coverage {
	cov := model.EmptyCoverage()
	if len(sources) == 0 {
		return cov
	}
	type span struct {
		start time.Time
		end   time.Time
		ok    bool
	}
	spans := make([]span, 0, len(sources))
	for _, s := range sources {
		cov.Sources = append(cov.Sources, model.CoverageSource{
			SourceID:      s.SourceID,
			Name:          s.Name,
			Status:        s.Status,
			CoverageStart: s.CoverageStart,
			CoverageEnd:   s.CoverageEnd,
			LastSuccessAt: s.LastSuccessAt,
		})
		if s.CoverageStart == nil || s.CoverageEnd == nil {
			continue
		}
		st, err1 := time.ParseInLocation(time.DateOnly, *s.CoverageStart, model.Shanghai)
		en, err2 := time.ParseInLocation(time.DateOnly, *s.CoverageEnd, model.Shanghai)
		if err1 == nil && err2 == nil && !en.Before(st) {
			spans = append(spans, span{start: st, end: en, ok: true})
		}
	}
	if from.IsZero() || to.IsZero() || to.Before(from) {
		return cov
	}
	coveredDay := func(day time.Time) bool {
		for _, sp := range spans {
			if sp.ok && !day.Before(sp.start) && !day.After(sp.end) {
				return true
			}
		}
		return false
	}
	inGap := false
	for day, end := dayStartShanghai(from), dayStartShanghai(to); !day.After(end); day = day.AddDate(0, 0, 1) {
		if coveredDay(day) {
			cov.CoveredDays++
			inGap = false
			continue
		}
		date := day.Format(time.DateOnly)
		if !inGap {
			cov.MissingRanges = append(cov.MissingRanges, model.DateRange{From: date, To: date, Reason: "source_lag"})
			inGap = true
		} else {
			cov.MissingRanges[len(cov.MissingRanges)-1].To = date
		}
	}
	return cov
}

func earliestCoverageStart(sources []model.Source, fallback time.Time) time.Time {
	best := dayStartShanghai(fallback)
	for _, s := range sources {
		if s.CoverageStart == nil {
			continue
		}
		if d, err := time.ParseInLocation(time.DateOnly, *s.CoverageStart, model.Shanghai); err == nil && d.Before(best) {
			best = d
		}
	}
	return best
}

// QueryEntries queries ledger entries with full spec/agent-api.md §3 filters,
// keyset cursor pagination, optional lineage metadata, and source coverage.
func (a *App) QueryEntries(ctx context.Context, q EntryQuery) (EntryQueryResult, error) {
	if err := a.requireStore(); err != nil {
		return EntryQueryResult{}, err
	}
	asOf := a.now().In(model.Shanghai)

	from, err := validateDateOnly("from", q.From)
	if err != nil {
		return EntryQueryResult{}, err
	}
	to, err := validateDateOnly("to", q.To)
	if err != nil {
		return EntryQueryResult{}, err
	}
	if from != "" && to != "" && from > to {
		return EntryQueryResult{}, NewError(CodeInvalidRange, false, fmt.Sprintf("开始日期 %s 不能晚于结束日期 %s", from, to))
	}

	accountIDs, err := cleanIDFilter("account_ids", q.AccountIDs)
	if err != nil {
		return EntryQueryResult{}, err
	}
	categoryIDs, err := cleanIDFilter("category_ids", q.CategoryIDs)
	if err != nil {
		return EntryQueryResult{}, err
	}

	status := strings.ToLower(strings.TrimSpace(q.Status))
	if status == "draft" {
		status = "pending"
	}
	if !validListStatus(status) {
		return EntryQueryResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的状态过滤: %q（可选 all|pending|draft|confirmed|excluded|voided）", q.Status)).WithDetail("field", "status")
	}

	pageSize, err := normalizePageSize(q.PageSize)
	if err != nil {
		return EntryQueryResult{}, err
	}

	var cur *ledgerCursor
	if strings.TrimSpace(q.Cursor) != "" {
		c, err := decodeCursor[ledgerCursor]("lcur_", strings.TrimSpace(q.Cursor))
		if err != nil || c.EntryID == "" {
			return EntryQueryResult{}, NewError(CodeInvalidArgument, false, "cursor 无效或已损坏").WithDetail("field", "cursor")
		}
		cur = &c
	}

	var conds []string
	var args []any
	if from != "" {
		conds = append(conds, "e.business_date >= ?")
		args = append(args, from)
	}
	if to != "" {
		conds = append(conds, "e.business_date <= ?")
		args = append(args, to)
	}
	if status != "" && status != "all" {
		conds = append(conds, "e.status = ?")
		args = append(args, status)
	}
	if len(accountIDs) > 0 {
		ph := strings.Repeat("?,", len(accountIDs))
		conds = append(conds, "e.account_id IN ("+ph[:len(ph)-1]+")")
		for _, id := range accountIDs {
			args = append(args, id)
		}
	}
	if len(categoryIDs) > 0 {
		ph := strings.Repeat("?,", len(categoryIDs))
		conds = append(conds, "e.category_id IN ("+ph[:len(ph)-1]+")")
		for _, id := range categoryIDs {
			args = append(args, id)
		}
	}
	if kw := strings.TrimSpace(q.Keyword); kw != "" {
		like := "%" + strings.ToLower(kw) + "%"
		if q.SearchNotes {
			conds = append(conds, "(lower(coalesce(e.merchant_name, '')) LIKE ? OR lower(coalesce(e.note, '')) LIKE ? OR lower(e.entry_id) LIKE ?)")
			args = append(args, like, like, like)
		} else {
			conds = append(conds, "(lower(coalesce(e.merchant_name, '')) LIKE ? OR lower(e.entry_id) LIKE ?)")
			args = append(args, like, like)
		}
	}

	baseWhere := ""
	if len(conds) > 0 {
		baseWhere = " WHERE " + strings.Join(conds, " AND ")
	}

	pageConds := append([]string{}, conds...)
	pageArgs := append([]any{}, args...)
	if cur != nil {
		pageConds = append(pageConds, "(e.occurred_at_epoch_ms < ? OR (e.occurred_at_epoch_ms = ? AND e.entry_id < ?))")
		pageArgs = append(pageArgs, cur.EpochMS, cur.EpochMS, cur.EntryID)
	}
	pageWhere := ""
	if len(pageConds) > 0 {
		pageWhere = " WHERE " + strings.Join(pageConds, " AND ")
	}

	out := EntryQueryResult{Items: []EntryQueryItem{}, Coverage: model.EmptyCoverage(), AsOf: asOf}
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		sources, err := loadSourcesTx(ctx, tx)
		if err != nil {
			return err
		}

		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM ledger_entries e`+baseWhere, args...).Scan(&out.Total); err != nil {
			return err
		}

		querySQL := `
			SELECT e.entry_id, e.occurred_at, e.business_date, e.amount_minor, e.currency, e.direction,
			       e.account_id, e.category_id, e.merchant_name, e.note, e.status,
			       e.pending_reason, e.confirmed_at, e.excluded_reason,
			       e.dedupe_key, e.import_batch_id, e.lineage_id, e.external_ref, e.source_id,
			       m.revision, m.source_refs, m.voided_at, m.void_reason, m.updated_at,
			       e.occurred_at_epoch_ms,
			       l.source_id, l.content_hash, l.locator, l.raw_label, l.imported_at
			FROM ledger_entries e
			JOIN ledger_entry_metadata m USING(entry_id)
			LEFT JOIN lineage_records l ON l.lineage_id = e.lineage_id` + pageWhere + `
			ORDER BY e.occurred_at_epoch_ms DESC, e.entry_id DESC
			LIMIT ?`

		rows, err := tx.QueryContext(ctx, querySQL, append(pageArgs, pageSize+1)...)
		if err != nil {
			return err
		}
		defer rows.Close()

		type scanned struct {
			item    EntryQueryItem
			epochMS int64
		}
		var batch []scanned
		for rows.Next() {
			var s EntrySnapshot
			var cat, merchant, note, pendingReason, confirmedAt, excludedReason, importBatch, externalRef sql.NullString
			var voidedAt, voidReason, updatedAt sql.NullString
			var refsRaw string
			var epochMS int64
			var linSource, linHash, linLocator, linRawLabel, linImported sql.NullString
			if err := rows.Scan(
				&s.EntryID, &s.OccurredAt, &s.BusinessDate, &s.AmountMinor, &s.Currency, &s.Direction,
				&s.AccountID, &cat, &merchant, &note, &s.Status,
				&pendingReason, &confirmedAt, &excludedReason,
				&s.DedupeKey, &importBatch, &s.LineageID, &externalRef, &s.SourceID,
				&s.Revision, &refsRaw, &voidedAt, &voidReason, &updatedAt,
				&epochMS,
				&linSource, &linHash, &linLocator, &linRawLabel, &linImported,
			); err != nil {
				return err
			}
			assignNull := func(dst **string, ns sql.NullString) {
				if ns.Valid {
					v := ns.String
					*dst = &v
				}
			}
			assignNull(&s.CategoryID, cat)
			assignNull(&s.MerchantName, merchant)
			assignNull(&s.Note, note)
			assignNull(&s.PendingReason, pendingReason)
			assignNull(&s.ConfirmedAt, confirmedAt)
			assignNull(&s.ExcludedReason, excludedReason)
			assignNull(&s.ImportBatchID, importBatch)
			assignNull(&s.ExternalRef, externalRef)
			assignNull(&s.VoidedAt, voidedAt)
			assignNull(&s.VoidReason, voidReason)
			assignNull(&s.UpdatedAt, updatedAt)
			if err := json.Unmarshal([]byte(refsRaw), &s.SourceRefs); err != nil {
				return err
			}
			if s.SourceRefs == nil {
				s.SourceRefs = []string{}
			}
			item := EntryQueryItem{EntrySnapshot: s}
			if q.IncludeLineage && linSource.Valid {
				ls := &LineageSummary{
					LineageID:   s.LineageID,
					SourceID:    linSource.String,
					ContentHash: linHash.String,
					Locator:     linLocator.String,
					ImportedAt:  linImported.String,
				}
				assignNull(&ls.RawLabel, linRawLabel)
				item.Lineage = ls
			}
			batch = append(batch, scanned{item: item, epochMS: epochMS})
		}
		if err := rows.Err(); err != nil {
			return err
		}

		if len(batch) > pageSize {
			batch = batch[:pageSize]
			last := batch[len(batch)-1]
			next := encodeCursor("lcur_", ledgerCursor{EpochMS: last.epochMS, EntryID: last.item.EntryID})
			out.NextCursor = &next
		}
		for _, b := range batch {
			out.Items = append(out.Items, b.item)
		}

		covStart := earliestCoverageStart(sources, asOf)
		covEnd := dayStartShanghai(asOf)
		if from != "" {
			if d, err := time.ParseInLocation(time.DateOnly, from, model.Shanghai); err == nil {
				covStart = d
			}
		}
		if to != "" {
			if d, err := time.ParseInLocation(time.DateOnly, to, model.Shanghai); err == nil {
				covEnd = d
			}
		}
		out.Coverage = computeCoverage(sources, covStart, covEnd)
		return nil
	})
	if err != nil {
		return EntryQueryResult{}, MapError(err)
	}
	return out, nil
}

// SubscriptionQuery filters subscriptions for read adapters (spec/agent-api.md §3).
type SubscriptionQuery struct {
	Status       string `json:"status,omitempty"`
	RenewsBefore string `json:"renews_before,omitempty"`
	Merchant     string `json:"merchant,omitempty"`
	Cursor       string `json:"cursor,omitempty"`
	PageSize     int    `json:"page_size,omitempty"`
}

// SubscriptionQueryResult is returned by App.ListSubscriptions.
type SubscriptionQueryResult struct {
	Items      []model.Subscription `json:"items"`
	Total      int                  `json:"total"`
	NextCursor *string              `json:"next_cursor"`
	Coverage   model.Coverage       `json:"coverage"`
	AsOf       time.Time            `json:"-"`
}

func validSubscriptionStatus(s string) bool {
	switch s {
	case "", "all", "trial", "active", "cancelled_pending_end", "suspected_stopped", "ended":
		return true
	default:
		return false
	}
}

// ListSubscriptions queries persisted subscriptions with exact instant renewal
// filtering, nullable unknown prices (nil != 0), and keyset cursor pagination.
func (a *App) QuerySubscriptions(ctx context.Context, q SubscriptionQuery) (SubscriptionQueryResult, error) {
	if err := a.requireStore(); err != nil {
		return SubscriptionQueryResult{}, err
	}
	asOf := a.now().In(model.Shanghai)

	status := strings.ToLower(strings.TrimSpace(q.Status))
	if !validSubscriptionStatus(status) {
		return SubscriptionQueryResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的订阅状态: %q（可选 all|trial|active|cancelled_pending_end|suspected_stopped|ended）", q.Status)).WithDetail("field", "status")
	}

	renewsBefore, hasRenewsBefore, err := parseRangeBoundary("renews_before", q.RenewsBefore, true)
	if err != nil {
		return SubscriptionQueryResult{}, err
	}

	pageSize, err := normalizePageSize(q.PageSize)
	if err != nil {
		return SubscriptionQueryResult{}, err
	}

	var cur *subCursor
	if strings.TrimSpace(q.Cursor) != "" {
		c, err := decodeCursor[subCursor]("scur_", strings.TrimSpace(q.Cursor))
		if err != nil || c.SubID == "" {
			return SubscriptionQueryResult{}, NewError(CodeInvalidArgument, false, "cursor 无效或已损坏").WithDetail("field", "cursor")
		}
		cur = &c
	}

	merchantFilter := strings.ToLower(strings.TrimSpace(q.Merchant))
	out := SubscriptionQueryResult{Items: []model.Subscription{}, Coverage: model.EmptyCoverage(), AsOf: asOf}

	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		sources, err := loadSourcesTx(ctx, tx)
		if err != nil {
			return err
		}
		out.Coverage = computeCoverage(sources, earliestCoverageStart(sources, asOf), dayStartShanghai(asOf))

		rows, err := tx.QueryContext(ctx, `
			SELECT subscription_id, account_id, source_id, merchant_name, plan_name,
			       price_minor, currency, billing_period, next_renewal_at, lifecycle_status, revision
			FROM subscriptions`)
		if err != nil {
			return err
		}
		defer rows.Close()

		type sortableSub struct {
			sub     model.Subscription
			sortKey string
		}
		var filtered []sortableSub
		for rows.Next() {
			var sub model.Subscription
			var acctID, planName, nextRenewal sql.NullString
			var priceMinor sql.NullInt64
			if err := rows.Scan(
				&sub.SubscriptionID, &acctID, &sub.SourceID, &sub.MerchantName, &planName,
				&priceMinor, &sub.Currency, &sub.BillingPeriod, &nextRenewal, &sub.LifecycleStatus, &sub.Revision,
			); err != nil {
				return err
			}
			if acctID.Valid {
				v := acctID.String
				sub.AccountID = &v
			}
			if planName.Valid {
				v := planName.String
				sub.PlanName = &v
			}
			if priceMinor.Valid {
				v := priceMinor.Int64
				sub.PriceMinor = &v
			}
			if nextRenewal.Valid {
				v := nextRenewal.String
				sub.NextRenewalAt = &v
			}

			if status != "" && status != "all" && sub.LifecycleStatus != status {
				continue
			}
			if merchantFilter != "" {
				mHit := strings.Contains(strings.ToLower(sub.MerchantName), merchantFilter)
				pHit := sub.PlanName != nil && strings.Contains(strings.ToLower(*sub.PlanName), merchantFilter)
				if !mHit && !pHit {
					continue
				}
			}

			sortKey := "9999-12-31T23:59:59Z"
			if sub.NextRenewalAt != nil {
				rt, ok, err := parseRangeBoundary("next_renewal_at", *sub.NextRenewalAt, false)
				if err == nil && ok {
					if hasRenewsBefore && rt.After(renewsBefore) {
						continue
					}
					sortKey = rt.UTC().Format(time.RFC3339Nano)
				} else if hasRenewsBefore {
					continue
				}
			} else if hasRenewsBefore {
				continue
			}

			filtered = append(filtered, sortableSub{sub: sub, sortKey: sortKey})
		}
		if err := rows.Err(); err != nil {
			return err
		}

		sort.Slice(filtered, func(i, j int) bool {
			if filtered[i].sortKey != filtered[j].sortKey {
				return filtered[i].sortKey < filtered[j].sortKey
			}
			return filtered[i].sub.SubscriptionID < filtered[j].sub.SubscriptionID
		})

		out.Total = len(filtered)
		for _, item := range filtered {
			if cur != nil {
				if item.sortKey < cur.SortKey || (item.sortKey == cur.SortKey && item.sub.SubscriptionID <= cur.SubID) {
					continue
				}
			}
			if len(out.Items) == pageSize {
				last := out.Items[len(out.Items)-1]
				lastKey := "9999-12-31T23:59:59Z"
				if last.NextRenewalAt != nil {
					if rt, ok, err := parseRangeBoundary("next_renewal_at", *last.NextRenewalAt, false); err == nil && ok {
						lastKey = rt.UTC().Format(time.RFC3339Nano)
					}
				}
				next := encodeCursor("scur_", subCursor{SortKey: lastKey, SubID: last.SubscriptionID})
				out.NextCursor = &next
				break
			}
			out.Items = append(out.Items, item.sub)
		}
		return nil
	})
	if err != nil {
		return SubscriptionQueryResult{}, MapError(err)
	}
	return out, nil
}

// AuditQuery filters immutable audit_events (spec/agent-api.md §3).
type AuditQuery struct {
	Actor      string `json:"actor,omitempty"`
	Action     string `json:"action,omitempty"`
	From       string `json:"from,omitempty"`
	To         string `json:"to,omitempty"`
	ResourceID string `json:"resource_id,omitempty"`
	Cursor     string `json:"cursor,omitempty"`
	PageSize   int    `json:"page_size,omitempty"`
}

// AuditQueryResult is returned by App.QueryAuditEvents (newest-first).
type AuditQueryResult struct {
	Events     []AuditEntry `json:"events"`
	Total      int          `json:"total"`
	NextCursor *string      `json:"next_cursor"`
	AsOf       time.Time    `json:"-"`
}

// QueryAuditEvents queries immutable audit_events newest-first with exact instant
// date-range filtering and opaque cursor pagination.
func (a *App) QueryAuditEvents(ctx context.Context, q AuditQuery) (AuditQueryResult, error) {
	if err := a.requireStore(); err != nil {
		return AuditQueryResult{}, err
	}
	asOf := a.now().In(model.Shanghai)

	fromT, hasFrom, err := parseRangeBoundary("from", q.From, false)
	if err != nil {
		return AuditQueryResult{}, err
	}
	toT, hasTo, err := parseRangeBoundary("to", q.To, true)
	if err != nil {
		return AuditQueryResult{}, err
	}
	if hasFrom && hasTo && fromT.After(toT) {
		return AuditQueryResult{}, NewError(CodeInvalidRange, false, fmt.Sprintf("开始时间 %s 不能晚于结束时间 %s", q.From, q.To))
	}

	pageSize, err := normalizePageSize(q.PageSize)
	if err != nil {
		return AuditQueryResult{}, err
	}

	var cur *auditCursor
	if strings.TrimSpace(q.Cursor) != "" {
		c, err := decodeCursor[auditCursor]("acur_", strings.TrimSpace(q.Cursor))
		if err != nil || c.RowID <= 0 {
			return AuditQueryResult{}, NewError(CodeInvalidArgument, false, "cursor 无效或已损坏").WithDetail("field", "cursor")
		}
		cur = &c
	}

	actorFilter := strings.TrimSpace(q.Actor)
	actionFilter := strings.TrimSpace(q.Action)
	resourceFilter := strings.TrimSpace(q.ResourceID)

	out := AuditQueryResult{Events: []AuditEntry{}, AsOf: asOf}
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT rowid, audit_id, trace_id, actor_id, actor_type, entrypoint, action,
			       permission_used, resource_refs, evidence_refs,
			       coalesce(idempotency_key, ''), coalesce(expected_revision, 0),
			       coalesce(before_hash, ''), coalesce(after_hash, ''),
			       coalesce(prev_event_hash, ''), event_hash, occurred_at
			FROM audit_events
			ORDER BY rowid DESC`)
		if err != nil {
			return err
		}
		defer rows.Close()

		type rowItem struct {
			rowID int64
			entry AuditEntry
		}
		var matched []rowItem
		for rows.Next() {
			var rowID int64
			var e AuditEntry
			var refsRaw, evRaw string
			if err := rows.Scan(
				&rowID, &e.AuditID, &e.TraceID, &e.ActorID, &e.ActorType, &e.Entrypoint, &e.Action,
				&e.PermissionUsed, &refsRaw, &evRaw,
				&e.IdempotencyKey, &e.ExpectedRevision,
				&e.BeforeHash, &e.AfterHash,
				&e.PrevEventHash, &e.EventHash, &e.OccurredAt,
			); err != nil {
				return err
			}
			if err := json.Unmarshal([]byte(refsRaw), &e.ResourceRefs); err != nil {
				return err
			}
			if err := json.Unmarshal([]byte(evRaw), &e.EvidenceRefs); err != nil {
				return err
			}
			if e.ResourceRefs == nil {
				e.ResourceRefs = []string{}
			}
			if e.EvidenceRefs == nil {
				e.EvidenceRefs = []string{}
			}

			if actorFilter != "" && e.ActorID != actorFilter {
				continue
			}
			if actionFilter != "" && e.Action != actionFilter {
				continue
			}
			if resourceFilter != "" {
				found := false
				for _, r := range e.ResourceRefs {
					if r == resourceFilter {
						found = true
						break
					}
				}
				if !found {
					continue
				}
			}
			if hasFrom || hasTo {
				occ, err := time.Parse(time.RFC3339Nano, e.OccurredAt)
				if err != nil {
					continue
				}
				if hasFrom && occ.Before(fromT) {
					continue
				}
				if hasTo && occ.After(toT) {
					continue
				}
			}
			matched = append(matched, rowItem{rowID: rowID, entry: e})
		}
		if err := rows.Err(); err != nil {
			return err
		}

		out.Total = len(matched)
		var lastRowID int64
		for _, m := range matched {
			if cur != nil && m.rowID >= cur.RowID {
				continue
			}
			if len(out.Events) == pageSize {
				next := encodeCursor("acur_", auditCursor{RowID: lastRowID})
				out.NextCursor = &next
				break
			}
			out.Events = append(out.Events, m.entry)
			lastRowID = m.rowID
		}
		return nil
	})
	if err != nil {
		return AuditQueryResult{}, MapError(err)
	}
	return out, nil
}

// ReportQuery configures App.GenerateReport (spec/agent-api.md §3).
type ReportQuery struct {
	Report           string `json:"report"`                      // daily_check|monthly_review|subscription|anomaly|investment
	Period           string `json:"period,omitempty"`            // YYYY-MM-DD (daily_check) or YYYY-MM (others)
	Format           string `json:"format,omitempty"`            // json|markdown|csv
	IncludeSensitive bool   `json:"include_sensitive,omitempty"` // default false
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
	ReportID    string         `json:"report_id"`
	Report      string         `json:"report"`
	Period      string         `json:"period"`
	Format      string         `json:"format"`
	Status      string         `json:"status"` // complete|partial|empty
	Formula     string         `json:"formula"`
	DataScope   string         `json:"data_scope"`
	Coverage    model.Coverage `json:"coverage"`
	Refs        []string       `json:"refs"`
	Warnings    []string       `json:"warnings"`
	AsOf        time.Time      `json:"-"`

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

// GenerateReport produces an honest, coverage-aware report reusing SQLite read
// snapshots and Yunshu's cash-basis confirmed-only integer money semantics.
func (a *App) GenerateReport(ctx context.Context, q ReportQuery) (ReportSnapshot, error) {
	if err := a.requireStore(); err != nil {
		return ReportSnapshot{}, err
	}
	asOf := a.now().In(model.Shanghai)

	reportType := strings.ToLower(strings.TrimSpace(q.Report))
	switch reportType {
	case "daily_check", "monthly_review", "subscription", "anomaly", "investment":
	default:
		return ReportSnapshot{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的报告类型: %q（可选 daily_check|monthly_review|subscription|anomaly|investment）", q.Report)).WithDetail("field", "report")
	}

	format := strings.ToLower(strings.TrimSpace(q.Format))
	if format == "" {
		format = "json"
	}
	switch format {
	case "json", "markdown", "csv":
	default:
		return ReportSnapshot{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的输出格式: %q（可选 json|markdown|csv）", q.Format)).WithDetail("field", "format")
	}

	period := strings.TrimSpace(q.Period)
	switch reportType {
	case "daily_check":
		if period == "" {
			period = asOf.Format(time.DateOnly)
		}
		if _, err := time.ParseInLocation(time.DateOnly, period, model.Shanghai); err != nil {
			return ReportSnapshot{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("daily_check 的 period 需为 YYYY-MM-DD: %q", q.Period)).WithDetail("field", "period")
		}
	default:
		if period == "" {
			period = asOf.Format("2006-01")
		}
		if _, err := time.ParseInLocation("2006-01", period, model.Shanghai); err != nil {
			return ReportSnapshot{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("%s 的 period 需为 YYYY-MM: %q", reportType, q.Period)).WithDetail("field", "period")
		}
	}

	// Keep the report kind and period in the opaque id so a later CLI process can
	// rehydrate an export request without persisting sensitive report contents.
	snap := ReportSnapshot{
		ReportID: "rpt_" + reportType + "_" + strings.ReplaceAll(period, "-", "") + "_" + model.NewRequestID(),
		Report:   reportType,
		Period:   period,
		Format:   format,
		Status:   model.StateComplete,
		Formula:  ledger.Formula,
		Coverage: model.EmptyCoverage(),
		Refs:     []string{},
		Warnings: []string{},
		AsOf:     asOf,
	}

	switch reportType {
	case "daily_check":
		if err := a.buildDailyCheckReport(ctx, &snap, q.IncludeSensitive); err != nil {
			return ReportSnapshot{}, MapError(err)
		}
	case "monthly_review":
		if err := a.buildMonthlyReviewReport(ctx, &snap, q.IncludeSensitive); err != nil {
			return ReportSnapshot{}, MapError(err)
		}
	case "subscription":
		if err := a.buildSubscriptionReport(ctx, &snap); err != nil {
			return ReportSnapshot{}, MapError(err)
		}
	case "anomaly":
		if err := a.buildAnomalyReport(ctx, &snap); err != nil {
			return ReportSnapshot{}, MapError(err)
		}
	case "investment":
		if err := a.buildInvestmentReport(ctx, &snap); err != nil {
			return ReportSnapshot{}, MapError(err)
		}
	}

	return snap, nil
}

func (a *App) loadEntriesWindowTx(ctx context.Context, tx *sql.Tx, fromDate, toDate string) ([]EntrySnapshot, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT e.entry_id, e.occurred_at, e.business_date, e.amount_minor, e.currency, e.direction,
		       e.account_id, e.category_id, e.merchant_name, e.note, e.status,
		       e.pending_reason, e.confirmed_at, e.excluded_reason,
		       e.dedupe_key, e.import_batch_id, e.lineage_id, e.external_ref, e.source_id,
		       m.revision, m.source_refs, m.voided_at, m.void_reason, m.updated_at
		FROM ledger_entries e
		JOIN ledger_entry_metadata m USING(entry_id)
		WHERE e.business_date >= ? AND e.business_date <= ?
		ORDER BY e.occurred_at_epoch_ms DESC, e.entry_id DESC`, fromDate, toDate)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []EntrySnapshot{}
	for rows.Next() {
		var s EntrySnapshot
		var cat, merchant, note, pendingReason, confirmedAt, excludedReason, importBatch, externalRef sql.NullString
		var voidedAt, voidReason, updatedAt sql.NullString
		var refsRaw string
		if err := rows.Scan(
			&s.EntryID, &s.OccurredAt, &s.BusinessDate, &s.AmountMinor, &s.Currency, &s.Direction,
			&s.AccountID, &cat, &merchant, &note, &s.Status,
			&pendingReason, &confirmedAt, &excludedReason,
			&s.DedupeKey, &importBatch, &s.LineageID, &externalRef, &s.SourceID,
			&s.Revision, &refsRaw, &voidedAt, &voidReason, &updatedAt,
		); err != nil {
			return nil, err
		}
		assignNull := func(dst **string, ns sql.NullString) {
			if ns.Valid {
				v := ns.String
				*dst = &v
			}
		}
		assignNull(&s.CategoryID, cat)
		assignNull(&s.MerchantName, merchant)
		assignNull(&s.Note, note)
		assignNull(&s.PendingReason, pendingReason)
		assignNull(&s.ConfirmedAt, confirmedAt)
		assignNull(&s.ExcludedReason, excludedReason)
		assignNull(&s.ImportBatchID, importBatch)
		assignNull(&s.ExternalRef, externalRef)
		assignNull(&s.VoidedAt, voidedAt)
		assignNull(&s.VoidReason, voidReason)
		assignNull(&s.UpdatedAt, updatedAt)
		if err := json.Unmarshal([]byte(refsRaw), &s.SourceRefs); err != nil {
			return nil, err
		}
		if s.SourceRefs == nil {
			s.SourceRefs = []string{}
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

func occurredAfterAsOf(occurredAt string, asOf time.Time) bool {
	t, err := time.Parse(time.RFC3339Nano, occurredAt)
	if err != nil {
		return false
	}
	return t.After(asOf)
}

func checkedAddInt64(a, b int64) (int64, error) {
	if (b > 0 && a > (1<<63-1)-b) || (b < 0 && a < (-1<<63)-b) {
		return 0, NewError("YUNSHU_AMOUNT_OVERFLOW", false, "金额合计超出 int64 范围")
	}
	return a + b, nil
}

func (a *App) buildDailyCheckReport(ctx context.Context, snap *ReportSnapshot, includeSensitive bool) error {
	day, err := time.ParseInLocation(time.DateOnly, snap.Period, model.Shanghai)
	if err != nil {
		return err
	}
	monthStart := time.Date(day.Year(), day.Month(), 1, 0, 0, 0, 0, model.Shanghai)
	monthStartStr := monthStart.Format(time.DateOnly)
	snap.DataScope = fmt.Sprintf("report=daily_check; period=%s; mtd=%s..%s; confirmed_only; currency=CNY", snap.Period, monthStartStr, snap.Period)
	snap.Currency = "CNY"

	return a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		sources, err := loadSourcesTx(ctx, tx)
		if err != nil {
			return err
		}
		if len(sources) == 0 {
			snap.Status = model.StateEmpty
			snap.Entries = []EntrySnapshot{}
			snap.Warnings = append(snap.Warnings, "尚未接入任何账单来源，无法确认当日支出（未知 ≠ 0）")
			return nil
		}

		snap.Coverage = computeCoverage(sources, monthStart, day)
		if day.After(dayStartShanghai(snap.AsOf)) {
			snap.Status = model.StatePartial
			snap.Entries = []EntrySnapshot{}
			snap.Warnings = append(snap.Warnings, fmt.Sprintf("查询日期 %s 晚于当前时刻，不纳入已发生统计", snap.Period))
			return nil
		}

		entries, err := a.loadEntriesWindowTx(ctx, tx, monthStartStr, snap.Period)
		if err != nil {
			return err
		}

		var dayExp, dayInc, mtdExp, pendAmt int64
		pendCurrency := ""
		pendMixed := false
		dayEntries := []EntrySnapshot{}

		for _, e := range entries {
			if occurredAfterAsOf(e.OccurredAt, snap.AsOf) {
				continue
			}
			if e.Status == "confirmed" && (e.Direction == "expense" || e.Direction == "refund") {
				if e.Currency != "CNY" {
					return NewError(CodeCurrencyMixed, false, fmt.Sprintf("账期包含非 CNY 币种 %s，禁止隐式混币种合计", e.Currency))
				}
				delta := e.AmountMinor
				if e.Direction == "refund" {
					delta = -delta
				}
				if mtdExp, err = checkedAddInt64(mtdExp, delta); err != nil {
					return err
				}
				snap.MtdConfirmedCount++
				if e.BusinessDate == snap.Period {
					if dayExp, err = checkedAddInt64(dayExp, delta); err != nil {
						return err
					}
					snap.ConfirmedCount++
					snap.Refs = append(snap.Refs, e.EntryID)
				}
			} else if e.Status == "confirmed" && e.Direction == "income" && e.BusinessDate == snap.Period {
				if e.Currency != "CNY" {
					return NewError(CodeCurrencyMixed, false, fmt.Sprintf("账期包含非 CNY 币种 %s，禁止隐式混币种合计", e.Currency))
				}
				if dayInc, err = checkedAddInt64(dayInc, e.AmountMinor); err != nil {
					return err
				}
				snap.Refs = append(snap.Refs, e.EntryID)
			}

			if e.BusinessDate == snap.Period {
				if e.Status == "pending" {
					snap.PendingCount++
					if pendCurrency == "" {
						pendCurrency = e.Currency
					} else if pendCurrency != e.Currency {
						pendMixed = true
					}
					if !pendMixed {
						if pendAmt, err = checkedAddInt64(pendAmt, e.AmountMinor); err != nil {
							return err
						}
					}
				}
				rowCopy := e
				if !includeSensitive {
					rowCopy.Note = nil
				}
				dayEntries = append(dayEntries, rowCopy)
			}
		}

		snap.Entries = dayEntries
		if len(snap.Coverage.MissingRanges) > 0 {
			snap.Status = model.StatePartial
			first := snap.Coverage.MissingRanges[0]
			snap.Warnings = append(snap.Warnings, fmt.Sprintf("来源覆盖有缺口：%s 至 %s，统计仅包含已覆盖部分", first.From, first.To))
		}
		if snap.Coverage.CoveredDays > 0 || snap.ConfirmedCount > 0 || snap.MtdConfirmedCount > 0 {
			snap.ConfirmedExpense = &dayExp
			snap.ConfirmedIncome = &dayInc
			snap.MtdExpense = &mtdExp
		}
		if !pendMixed {
			snap.PendingAmount = &pendAmt
		} else {
			snap.Warnings = append(snap.Warnings, "当日待确认账目包含多种币种，不合计待确认金额")
		}

		var openReview int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM review_queue WHERE status IN ('pending','approved')`).Scan(&openReview); err == nil {
			snap.PendingReviewCount = openReview
		}
		return nil
	})
}

func (a *App) buildMonthlyReviewReport(ctx context.Context, snap *ReportSnapshot, includeSensitive bool) error {
	monthStart, err := time.ParseInLocation("2006-01", snap.Period, model.Shanghai)
	if err != nil {
		return err
	}
	monthEnd := monthStart.AddDate(0, 1, -1)
	asOfDay := dayStartShanghai(snap.AsOf)
	effectiveEnd := monthEnd
	if asOfDay.Before(effectiveEnd) {
		effectiveEnd = asOfDay
	}

	snap.Currency = "CNY"
	snap.DataScope = fmt.Sprintf("report=monthly_review; period=%s; window=%s..%s; confirmed_only; currency=CNY", snap.Period, monthStart.Format(time.DateOnly), monthEnd.Format(time.DateOnly))

	return a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		sources, err := loadSourcesTx(ctx, tx)
		if err != nil {
			return err
		}
		if len(sources) == 0 {
			snap.Status = model.StateEmpty
			snap.Categories = []ReportCategoryTotal{}
			snap.TopMerchants = []ReportMerchantTotal{}
			snap.Warnings = append(snap.Warnings, "尚未接入任何账单来源，无法生成月度复盘（未知 ≠ 0）")
			return nil
		}

		if monthStart.After(asOfDay) {
			snap.Status = model.StatePartial
			snap.Categories = []ReportCategoryTotal{}
			snap.TopMerchants = []ReportMerchantTotal{}
			snap.Coverage = computeCoverage(sources, monthStart, monthEnd)
			snap.Warnings = append(snap.Warnings, fmt.Sprintf("账期 %s 尚未开始，暂无已发生数据", snap.Period))
			return nil
		}

		snap.Coverage = computeCoverage(sources, monthStart, effectiveEnd)
		entries, err := a.loadEntriesWindowTx(ctx, tx, monthStart.Format(time.DateOnly), effectiveEnd.Format(time.DateOnly))
		if err != nil {
			return err
		}

		var expNet, incTotal, pendAmt int64
		pendCurrency := ""
		pendMixed := false
		catMap := map[string]*ReportCategoryTotal{}
		merchMap := map[string]*ReportMerchantTotal{}

		for _, e := range entries {
			if occurredAfterAsOf(e.OccurredAt, snap.AsOf) {
				continue
			}
			switch e.Status {
			case "confirmed":
				if e.Currency != "CNY" && (e.Direction == "expense" || e.Direction == "refund" || e.Direction == "income") {
					return NewError(CodeCurrencyMixed, false, fmt.Sprintf("月度账期 %s 包含非 CNY 币种 %s，禁止隐式混币种合计", snap.Period, e.Currency))
				}
				if e.Direction == "expense" || e.Direction == "refund" {
					delta := e.AmountMinor
					if e.Direction == "refund" {
						delta = -delta
					}
					if expNet, err = checkedAddInt64(expNet, delta); err != nil {
						return err
					}
					snap.ConfirmedCount++
					snap.Refs = append(snap.Refs, e.EntryID)

					catKey := "uncategorized"
					if e.CategoryID != nil && *e.CategoryID != "" {
						catKey = *e.CategoryID
					}
					ct := catMap[catKey]
					if ct == nil {
						ct = &ReportCategoryTotal{CategoryID: catKey, Currency: "CNY"}
						catMap[catKey] = ct
					}
					if ct.AmountMinor, err = checkedAddInt64(ct.AmountMinor, delta); err != nil {
						return err
					}
					ct.EntryCount++

					mKey := "未知商户"
					if e.MerchantName != nil && strings.TrimSpace(*e.MerchantName) != "" {
						mKey = strings.TrimSpace(*e.MerchantName)
					}
					mt := merchMap[mKey]
					if mt == nil {
						mt = &ReportMerchantTotal{MerchantName: mKey, Currency: "CNY"}
						merchMap[mKey] = mt
					}
					if mt.AmountMinor, err = checkedAddInt64(mt.AmountMinor, delta); err != nil {
						return err
					}
					mt.EntryCount++
				} else if e.Direction == "income" {
					if incTotal, err = checkedAddInt64(incTotal, e.AmountMinor); err != nil {
						return err
					}
					snap.Refs = append(snap.Refs, e.EntryID)
				}
			case "pending":
				snap.PendingCount++
				if pendCurrency == "" {
					pendCurrency = e.Currency
				} else if pendCurrency != e.Currency {
					pendMixed = true
				}
				if !pendMixed {
					if pendAmt, err = checkedAddInt64(pendAmt, e.AmountMinor); err != nil {
						return err
					}
				}
			}
		}

		cats := make([]ReportCategoryTotal, 0, len(catMap))
		for _, v := range catMap {
			cats = append(cats, *v)
		}
		sort.Slice(cats, func(i, j int) bool {
			if cats[i].AmountMinor != cats[j].AmountMinor {
				return cats[i].AmountMinor > cats[j].AmountMinor
			}
			return cats[i].CategoryID < cats[j].CategoryID
		})
		snap.Categories = cats

		merchs := make([]ReportMerchantTotal, 0, len(merchMap))
		for _, v := range merchMap {
			merchs = append(merchs, *v)
		}
		sort.Slice(merchs, func(i, j int) bool {
			if merchs[i].AmountMinor != merchs[j].AmountMinor {
				return merchs[i].AmountMinor > merchs[j].AmountMinor
			}
			return merchs[i].MerchantName < merchs[j].MerchantName
		})
		if len(merchs) > 10 {
			merchs = merchs[:10]
		}
		snap.TopMerchants = merchs

		if len(snap.Coverage.MissingRanges) > 0 {
			snap.Status = model.StatePartial
			first := snap.Coverage.MissingRanges[0]
			snap.Warnings = append(snap.Warnings, fmt.Sprintf("来源覆盖有缺口：%s 至 %s，未覆盖日未补 0", first.From, first.To))
		}
		if effectiveEnd.Before(monthEnd) {
			snap.Warnings = append(snap.Warnings, fmt.Sprintf("本月尚未结束，统计截至 %s", effectiveEnd.Format(time.DateOnly)))
		}
		if snap.Coverage.CoveredDays > 0 || snap.ConfirmedCount > 0 {
			snap.ConfirmedExpense = &expNet
			snap.ConfirmedIncome = &incTotal
		}
		if !pendMixed {
			snap.PendingAmount = &pendAmt
		} else {
			snap.Warnings = append(snap.Warnings, "待确认账目包含多种币种，不合计待确认金额")
		}
		if !includeSensitive {
			snap.Entries = nil
		}
		return nil
	})
}

func (a *App) buildSubscriptionReport(ctx context.Context, snap *ReportSnapshot) error {
	snap.Formula = "subs-v1"
	snap.DataScope = fmt.Sprintf("report=subscription; period=%s", snap.Period)

	res, err := a.QuerySubscriptions(ctx, SubscriptionQuery{PageSize: MaxPageSize})
	if err != nil {
		return err
	}
	snap.Coverage = res.Coverage
	snap.Subscriptions = res.Items
	if res.Total == 0 {
		snap.Status = model.StateEmpty
		snap.Warnings = append(snap.Warnings, "暂无订阅记录（未知 ≠ 0）")
		return nil
	}

	var activeTotal int64
	activeKnown := 0
	currency := ""
	mixedCurrency := false
	for _, sub := range res.Items {
		snap.Refs = append(snap.Refs, sub.SubscriptionID)
		if sub.LifecycleStatus == "active" || sub.LifecycleStatus == "trial" {
			if sub.PriceMinor == nil {
				snap.UnknownPriceSubCnt++
				continue
			}
			if currency == "" {
				currency = sub.Currency
			} else if currency != sub.Currency {
				mixedCurrency = true
			}
			if !mixedCurrency {
				if activeTotal, err = checkedAddInt64(activeTotal, *sub.PriceMinor); err != nil {
					return err
				}
			}
			activeKnown++
		}
	}
	if mixedCurrency {
		snap.Status = model.StatePartial
		snap.Warnings = append(snap.Warnings, "活跃订阅包含多种币种，未跨币种合计")
	} else if activeKnown > 0 {
		snap.Currency = currency
		snap.ActiveSubTotal = &activeTotal
	}
	if snap.UnknownPriceSubCnt > 0 {
		snap.Status = model.StatePartial
		snap.Warnings = append(snap.Warnings, fmt.Sprintf("有 %d 条活跃/试用订阅价格未知，未按 0 计入合计", snap.UnknownPriceSubCnt))
	}
	return nil
}

func (a *App) buildAnomalyReport(ctx context.Context, snap *ReportSnapshot) error {
	snap.Formula = "review-v1"
	snap.DataScope = fmt.Sprintf("report=anomaly; period=%s", snap.Period)

	return a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		sources, err := loadSourcesTx(ctx, tx)
		if err != nil {
			return err
		}
		snap.Coverage = computeCoverage(sources, earliestCoverageStart(sources, snap.AsOf), dayStartShanghai(snap.AsOf))

		rows, err := tx.QueryContext(ctx, `
			SELECT case_id, kind, severity, status, resource_refs, dedupe_key, detected_at, revision
			FROM event_cases
			ORDER BY detected_at DESC, case_id DESC`)
		if err != nil {
			return err
		}
		defer rows.Close()

		cases := []model.EventCase{}
		for rows.Next() {
			var c model.EventCase
			var refsRaw string
			if err := rows.Scan(&c.CaseID, &c.Kind, &c.Severity, &c.Status, &refsRaw, &c.DedupeKey, &c.DetectedAt, &c.Revision); err != nil {
				return err
			}
			if err := json.Unmarshal([]byte(refsRaw), &c.ResourceRefs); err != nil {
				return err
			}
			if c.ResourceRefs == nil {
				c.ResourceRefs = []string{}
			}
			cases = append(cases, c)
			snap.Refs = append(snap.Refs, c.CaseID)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		snap.Anomalies = cases

		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM review_queue WHERE status IN ('pending','approved')`).Scan(&snap.PendingReviewCount); err != nil {
			return err
		}
		if len(cases) == 0 && snap.PendingReviewCount == 0 {
			snap.Status = model.StateEmpty
			return nil
		}
		if len(snap.Coverage.MissingRanges) > 0 {
			snap.Status = model.StatePartial
			snap.Warnings = append(snap.Warnings, "部分来源存在覆盖缺口，异常扫描仅反映已覆盖数据")
		}
		return nil
	})
}

func (a *App) buildInvestmentReport(ctx context.Context, snap *ReportSnapshot) error {
	snap.Formula = "balance-v1"
	snap.DataScope = fmt.Sprintf("report=investment; period=%s; read_only", snap.Period)

	return a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		sources, err := loadSourcesTx(ctx, tx)
		if err != nil {
			return err
		}
		snap.Coverage = computeCoverage(sources, earliestCoverageStart(sources, snap.AsOf), dayStartShanghai(snap.AsOf))

		rows, err := tx.QueryContext(ctx, `
			SELECT asset_id, asset_type, account_id, asset_class, quantity_decimal,
			       market_value_minor, currency, valuation_status, valuation_at, valuation_source_id
			FROM assets
			WHERE asset_type = 'security'
			ORDER BY asset_id ASC`)
		if err != nil {
			return err
		}
		defer rows.Close()

		assets := []model.Asset{}
		var total int64
		observedCount := 0
		staleOrMissing := 0
		currency := ""
		mixed := false

		for rows.Next() {
			var ast model.Asset
			var cls, qty, valAt, valSrc sql.NullString
			var mv sql.NullInt64
			if err := rows.Scan(&ast.AssetID, &ast.AssetType, &ast.AccountID, &cls, &qty, &mv, &ast.Currency, &ast.ValuationStatus, &valAt, &valSrc); err != nil {
				return err
			}
			if cls.Valid {
				v := cls.String
				ast.AssetClass = &v
			}
			if qty.Valid {
				v := qty.String
				ast.QuantityDecimal = &v
			}
			if mv.Valid {
				v := mv.Int64
				ast.MarketValueMinor = &v
			}
			if valAt.Valid {
				v := valAt.String
				ast.ValuationAt = &v
			}
			if valSrc.Valid {
				v := valSrc.String
				ast.ValuationSourceID = &v
			}
			assets = append(assets, ast)
			snap.Refs = append(snap.Refs, ast.AssetID)

			if ast.ValuationStatus != "observed" || ast.MarketValueMinor == nil {
				staleOrMissing++
				continue
			}
			if currency == "" {
				currency = ast.Currency
			} else if currency != ast.Currency {
				mixed = true
			}
			if !mixed {
				if total, err = checkedAddInt64(total, *ast.MarketValueMinor); err != nil {
					return err
				}
			}
			observedCount++
		}
		if err := rows.Err(); err != nil {
			return err
		}

		snap.SecurityAssets = assets
		if len(assets) == 0 {
			snap.Status = model.StateEmpty
			snap.Warnings = append(snap.Warnings, "尚未配置证券持仓数据源，估值未知（不按 0 展示）")
			return nil
		}
		if mixed {
			snap.Status = model.StatePartial
			snap.Warnings = append(snap.Warnings, "持仓包含多种币种且无汇率快照，不跨币种合计")
		} else if observedCount > 0 {
			snap.Currency = currency
			snap.SecurityMarketTotal = &total
		}
		if staleOrMissing > 0 {
			snap.Status = model.StatePartial
			snap.Warnings = append(snap.Warnings, fmt.Sprintf("有 %d 项证券持仓估值过期或缺失，未按 0 计入", staleOrMissing))
		}
		return nil
	})
}
