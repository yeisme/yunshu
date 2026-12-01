package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/model"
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
			       l.source_id, l.content_hash, l.locator, l.raw_label, l.imported_at,
			       s.settlement_currency, s.settlement_amount_minor, s.settlement_mode, s.settlement_date,
			       s.effective_rate_num, s.effective_rate_den, s.fx_snapshot_id, s.rate_ref
			FROM ledger_entries e
			JOIN ledger_entry_metadata m USING(entry_id)
			LEFT JOIN lineage_records l ON l.lineage_id = e.lineage_id
			LEFT JOIN entry_settlement s ON s.settlement_id = (
				SELECT x.settlement_id FROM entry_settlement x
				WHERE x.entry_id = e.entry_id AND x.superseded_at IS NULL
				ORDER BY x.created_at DESC, x.rowid DESC LIMIT 1)` + pageWhere + `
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
			var sCur, sMode, sDate, sSnap, sRef sql.NullString
			var sAmount, sNum, sDen sql.NullInt64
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
				&sCur, &sAmount, &sMode, &sDate, &sNum, &sDen, &sSnap, &sRef,
			); err != nil {
				return err
			}
			assignNullStr(&s.CategoryID, cat)
			assignNullStr(&s.MerchantName, merchant)
			assignNullStr(&s.Note, note)
			assignNullStr(&s.PendingReason, pendingReason)
			assignNullStr(&s.ConfirmedAt, confirmedAt)
			assignNullStr(&s.ExcludedReason, excludedReason)
			assignNullStr(&s.ImportBatchID, importBatch)
			assignNullStr(&s.ExternalRef, externalRef)
			assignNullStr(&s.VoidedAt, voidedAt)
			assignNullStr(&s.VoidReason, voidReason)
			assignNullStr(&s.UpdatedAt, updatedAt)
			assignNullStr(&s.SettlementCurrency, sCur)
			assignNullStr(&s.SettlementMode, sMode)
			assignNullStr(&s.SettlementDate, sDate)
			assignNullStr(&s.FXSnapshotID, sSnap)
			assignNullStr(&s.SettlementRateRef, sRef)
			assignNullInt(&s.SettlementAmountMinor, sAmount)
			assignNullInt(&s.EffectiveRateNum, sNum)
			assignNullInt(&s.EffectiveRateDen, sDen)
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
				assignNullStr(&ls.RawLabel, linRawLabel)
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
