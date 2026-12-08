package app

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"
	"yunshu/internal/model"
)

type EntrySplitInput struct {
	CategoryID      *string `json:"category_id"`
	AmountMinor     int64   `json:"amount_minor"`
	Note            string  `json:"note"`
	IsAAReceivable  bool    `json:"is_aa_receivable"`
	Counterparty    *string `json:"counterparty"`
	ReimbursementID *string `json:"reimbursement_id"`
	SettledAt       *string `json:"settled_at"`
}
type EntrySplitRow struct {
	EntrySplitInput
	SplitID string `json:"split_id"`
	EntryID string `json:"entry_id"`
}
type EntrySplitsSaveRequest struct {
	IdempotencyKey   string            `json:"idempotency_key"`
	ExpectedRevision int               `json:"expected_revision,omitempty"`
	Splits           []EntrySplitInput `json:"splits"`
}
type EntrySplitsSaveResult struct {
	MutationReceipt
	Splits   []EntrySplitRow `json:"splits"`
	Revision int             `json:"revision"`
}
type TagBrief struct {
	TagID      string `json:"tag_id"`
	Name       string `json:"name"`
	ColorToken string `json:"color_token"`
}
type TagItem struct {
	TagBrief
	MutationReceipt
	ArchivedAt *string `json:"archived_at"`
	CreatedAt  string  `json:"created_at"`
}
type TagUpsertRequest struct {
	IdempotencyKey   string `json:"idempotency_key"`
	TagID            string `json:"tag_id,omitempty"`
	Name             string `json:"name"`
	ColorToken       string `json:"color_token,omitempty"`
	Archived         *bool  `json:"archived,omitempty"`
	ExpectedRevision int    `json:"expected_revision,omitempty"`
}

func entrySplits(ctx context.Context, tx *sql.Tx, id string) ([]EntrySplitRow, error) {
	rows, err := tx.QueryContext(ctx, "SELECT split_id,entry_id,category_id,amount_minor,note,is_aa_receivable,counterparty,reimbursement_id,settled_at FROM ledger_entry_splits WHERE entry_id=? ORDER BY rowid", id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []EntrySplitRow{}
	for rows.Next() {
		var r EntrySplitRow
		if err := rows.Scan(&r.SplitID, &r.EntryID, &r.CategoryID, &r.AmountMinor, &r.Note, &r.IsAAReceivable, &r.Counterparty, &r.ReimbursementID, &r.SettledAt); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}
func (a *App) ListEntrySplits(ctx context.Context, id string) ([]EntrySplitRow, error) {
	if err := a.requireStore(); err != nil {
		return nil, err
	}
	var out []EntrySplitRow
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error { var err error; out, err = entrySplits(ctx, tx, id); return err })
	return out, err
}
func (a *App) SaveEntrySplits(ctx context.Context, id string, r EntrySplitsSaveRequest) (EntrySplitsSaveResult, error) {
	return runAccountMutation(ctx, a, "entry.splits_save", WriteRequest{IdempotencyKey: r.IdempotencyKey}, []any{id, r}, func(m accountMutation, out *EntrySplitsSaveResult) error {
		e, err := loadEntrySnapshot(ctx, m.tx, id)
		if err != nil {
			return err
		}
		if r.ExpectedRevision != 0 && e.Revision != r.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, "流水版本已变更")
		}
		remaining := e.AmountMinor
		for _, s := range r.Splits {
			if s.AmountMinor <= 0 || s.AmountMinor > remaining {
				return invalidField("amount_minor")
			}
			remaining -= s.AmountMinor
		}
		if remaining != 0 {
			return invalidField("splits: 拆分总额必须等于流水金额")
		}
		before, err := entrySplits(ctx, m.tx, id)
		if err != nil {
			return err
		}
		if _, err = m.tx.ExecContext(ctx, "DELETE FROM ledger_entry_splits WHERE entry_id=?", id); err != nil {
			return err
		}
		for _, s := range r.Splits {
			row := EntrySplitRow{EntryID: id, SplitID: "spl_" + model.NewRequestID(), EntrySplitInput: s}
			_, err = m.tx.ExecContext(ctx, "INSERT INTO ledger_entry_splits(split_id,entry_id,category_id,amount_minor,note,is_aa_receivable,counterparty,reimbursement_id,settled_at) VALUES(?,?,?,?,?,?,?,?,?)", row.SplitID, id, s.CategoryID, s.AmountMinor, s.Note, s.IsAAReceivable, s.Counterparty, s.ReimbursementID, s.SettledAt)
			if err != nil {
				return err
			}
			out.Splits = append(out.Splits, row)
		}
		out.Revision = e.Revision + 1
		if _, err = m.tx.ExecContext(ctx, "UPDATE ledger_entry_metadata SET revision=?,updated_at=? WHERE entry_id=?", out.Revision, m.now, id); err != nil {
			return err
		}
		out.MutationReceipt, err = m.change(ctx, "entry_splits", id, "update", out.Revision, before, out.Splits)
		return err
	})
}

const tagCols = "tag_id,name,color_token,archived_at,created_at"

func scanTag(s interface{ Scan(...any) error }) (t TagItem, err error) {
	err = s.Scan(&t.TagID, &t.Name, &t.ColorToken, &t.ArchivedAt, &t.CreatedAt)
	return
}
func (a *App) ListTags(ctx context.Context, archived bool) ([]TagItem, error) {
	if err := a.requireStore(); err != nil {
		return nil, err
	}
	out := []TagItem{}
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT "+tagCols+" FROM tags WHERE ? OR archived_at IS NULL ORDER BY name", archived)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			t, err := scanTag(rows)
			if err != nil {
				return err
			}
			out = append(out, t)
		}
		return rows.Err()
	})
	return out, err
}
func (a *App) UpsertTag(ctx context.Context, r TagUpsertRequest) (TagItem, error) {
	return runAccountMutation(ctx, a, "entry.tag_upsert", WriteRequest{IdempotencyKey: r.IdempotencyKey}, r, func(m accountMutation, out *TagItem) error {
		r.Name = strings.TrimSpace(r.Name)
		if r.Name == "" || len(r.Name) > 200 {
			return invalidField("name")
		}
		by, value := "name", r.Name
		if r.TagID != "" {
			by, value = "tag_id", r.TagID
		}
		before, err := scanTag(m.tx.QueryRowContext(ctx, "SELECT "+tagCols+" FROM tags WHERE "+by+"=?", value))
		op := "update"
		rev := 1
		switch {
		case errors.Is(err, sql.ErrNoRows) && r.TagID == "":
			if r.ExpectedRevision != 0 {
				return NewError(CodeRevisionConflict, false, "标签不存在")
			}
			op = "create"
			out.CreatedAt = m.now
			out.ColorToken = "slate"
			out.TagID = "tag_" + model.NewRequestID()
		case err != nil:
			return err
		default:
			*out = before
			rev, _, err = entityRevisionAndUpdated(ctx, m.tx, "tag", out.TagID)
			if err != nil {
				return err
			}
			if r.ExpectedRevision != 0 && r.ExpectedRevision != rev {
				return NewError(CodeRevisionConflict, false, "标签版本已变更")
			}
			rev++
		}
		out.Name = r.Name
		if r.ColorToken != "" {
			out.ColorToken = r.ColorToken
		}
		if r.Archived != nil {
			out.ArchivedAt = nil
			if *r.Archived {
				out.ArchivedAt = &m.now
			}
		}
		_, err = m.tx.ExecContext(ctx, "INSERT INTO tags("+tagCols+") VALUES(?,?,?,?,?) ON CONFLICT(tag_id) DO UPDATE SET name=excluded.name,color_token=excluded.color_token,archived_at=excluded.archived_at", out.TagID, out.Name, out.ColorToken, out.ArchivedAt, out.CreatedAt)
		if err != nil {
			return err
		}
		out.MutationReceipt, err = m.change(ctx, "tag", out.TagID, op, rev, before, *out)
		return err
	})
}

type entryTagResult struct {
	MutationReceipt
	Tags []TagBrief `json:"tags"`
}

func (a *App) SetEntryTags(ctx context.Context, id string, ids []string, key string) ([]TagBrief, error) {
	ids, err := cleanIDFilter("tag_ids", ids)
	if err != nil {
		return nil, err
	}
	slices.Sort(ids)
	result, err := runAccountMutation(ctx, a, "entry.tags_set", WriteRequest{IdempotencyKey: key}, []any{id, ids}, func(m accountMutation, out *entryTagResult) error {
		e, err := loadEntrySnapshot(ctx, m.tx, id)
		if err != nil {
			return err
		}
		if _, err = m.tx.ExecContext(ctx, "DELETE FROM ledger_entry_tags WHERE entry_id=?", id); err != nil {
			return err
		}
		out.Tags = []TagBrief{}
		for _, tid := range ids {
			var t TagBrief
			err = m.tx.QueryRowContext(ctx, "SELECT tag_id,name,color_token FROM tags WHERE tag_id=? AND archived_at IS NULL", tid).Scan(&t.TagID, &t.Name, &t.ColorToken)
			if err != nil {
				return err
			}
			if _, err = m.tx.ExecContext(ctx, "INSERT INTO ledger_entry_tags VALUES(?,?)", id, tid); err != nil {
				return err
			}
			out.Tags = append(out.Tags, t)
		}
		if _, err = m.tx.ExecContext(ctx, "UPDATE ledger_entry_metadata SET revision=revision+1,updated_at=? WHERE entry_id=?", m.now, id); err != nil {
			return err
		}
		out.MutationReceipt, err = m.change(ctx, "entry_tags", id, "update", e.Revision+1, nil, out.Tags)
		return err
	})
	return result.Tags, err
}
