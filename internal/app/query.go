package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

const (
	// DefaultListLimit is the default page size for ListEntries when Limit == 0.
	DefaultListLimit = 50
	// MaxListLimit caps a single ListEntries page.
	MaxListLimit = 500
)

// ListEntriesQuery filters ledger entries for CLI and MCP read adapters.
type ListEntriesQuery struct {
	From   string `json:"from,omitempty"`   // YYYY-MM-DD (inclusive)
	To     string `json:"to,omitempty"`     // YYYY-MM-DD (inclusive)
	Status string `json:"status,omitempty"` // ""|all|pending|confirmed|excluded|voided
	Limit  int    `json:"limit,omitempty"`  // 0 -> DefaultListLimit (50), max 500
}

// ListEntriesPayload is the data payload returned by App.ListEntries.
type ListEntriesPayload struct {
	Items []EntrySnapshot `json:"items"`
	Total int             `json:"total"`
}

func validListStatus(status string) bool {
	switch status {
	case "", "all", "pending", "confirmed", "excluded", "voided":
		return true
	default:
		return false
	}
}

func validateDateOnly(field, raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", nil
	}
	if _, err := time.ParseInLocation(time.DateOnly, s, model.Shanghai); err != nil {
		return "", NewError(CodeInvalidArgument, false, fmt.Sprintf("%s 日期格式无效（需 YYYY-MM-DD）: %q", field, raw)).WithDetail("field", field)
	}
	return s, nil
}

// ListEntries queries authoritative ledger entries (including voided rows and
// metadata revision/voided_at) through a read-only SQLite snapshot.
func (a *App) ListEntries(ctx context.Context, q ListEntriesQuery) (ListEntriesPayload, error) {
	if err := a.requireStore(); err != nil {
		return ListEntriesPayload{}, err
	}
	from, err := validateDateOnly("from", q.From)
	if err != nil {
		return ListEntriesPayload{}, err
	}
	to, err := validateDateOnly("to", q.To)
	if err != nil {
		return ListEntriesPayload{}, err
	}
	if from != "" && to != "" && from > to {
		return ListEntriesPayload{}, NewError(CodeInvalidRange, false, fmt.Sprintf("开始日期 %s 不能晚于结束日期 %s", from, to))
	}
	status := strings.ToLower(strings.TrimSpace(q.Status))
	if !validListStatus(status) {
		return ListEntriesPayload{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的状态过滤: %q（可选 all|pending|confirmed|excluded|voided）", q.Status)).WithDetail("field", "status")
	}
	limit := q.Limit
	if limit < 0 || limit > MaxListLimit {
		return ListEntriesPayload{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("limit 必须在 1 到 %d 之间", MaxListLimit)).WithDetail("field", "limit")
	}
	if limit == 0 {
		limit = DefaultListLimit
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
	whereClause := ""
	if len(conds) > 0 {
		whereClause = " WHERE " + strings.Join(conds, " AND ")
	}

	out := ListEntriesPayload{Items: []EntrySnapshot{}}
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM ledger_entries e`+whereClause, args...).Scan(&out.Total); err != nil {
			return err
		}

		querySQL := `
			SELECT e.entry_id, e.occurred_at, e.business_date, e.amount_minor, e.currency, e.direction,
			       e.account_id, e.category_id, e.merchant_name, e.note, e.status,
			       e.pending_reason, e.confirmed_at, e.excluded_reason,
			       e.dedupe_key, e.import_batch_id, e.lineage_id, e.external_ref, e.source_id,
			       m.revision, m.source_refs, m.voided_at, m.void_reason, m.updated_at
			FROM ledger_entries e
			JOIN ledger_entry_metadata m USING(entry_id)` + whereClause + `
			ORDER BY e.occurred_at_epoch_ms DESC, e.entry_id DESC
			LIMIT ?`

		queryArgs := append(append([]any{}, args...), limit)
		rows, err := tx.QueryContext(ctx, querySQL, queryArgs...)
		if err != nil {
			return err
		}
		defer rows.Close()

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
			out.Items = append(out.Items, s)
		}
		return rows.Err()
	})
	if err != nil {
		return ListEntriesPayload{}, MapError(err)
	}
	return out, nil
}

// Today returns the shared Today summary Envelope (identical across Webview, Native, CLI, and MCP).
func (a *App) Today(ctx context.Context) model.Envelope[model.LedgerTodayPayload] {
	asOf := a.now().In(model.Shanghai)
	if err := a.requireStore(); err != nil {
		ae := MapError(err)
		return model.ErrorEnvelope[model.LedgerTodayPayload](asOf, ledger.ConfirmedScope, ledger.Formula, model.Error{
			Code:      ae.Code,
			Message:   ae.Message,
			Retryable: ae.Retryable,
		})
	}
	return ledger.TodayEnvelope(a.store, asOf)
}
