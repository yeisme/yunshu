package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"reflect"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

const (
	ActionCategoryCreate  = "category.create"
	ActionCategoryUpdate  = "category.update"
	ActionCategoryArchive = "category.archive"
	ActionCategoryRestore = "category.restore"
	ActionCategoryMerge   = "category.merge"
	ActionCategoryReorder = "category.reorder"
)

var customCategoryIDPattern = regexp.MustCompile(`^cat_[a-z0-9_]{2,48}$`)

// CategoryDetails retains the optional presentation fields edited with a category.
type CategoryDetails struct {
	IconKey            string `json:"icon_key,omitempty"`
	GroupTag           string `json:"group_tag,omitempty"`
	MonthlyBudgetMinor *int64 `json:"monthly_budget_minor,omitempty"`
	Note               string `json:"note,omitempty"`
}

// CategorySnapshot is the authoritative persisted state of a category along with
// its changelog-derived revision and non-voided / confirmed entry aggregates.
type CategorySnapshot struct {
	Details             *CategoryDetails `json:"details,omitempty"`
	CategoryID          string           `json:"category_id"`
	Name                string           `json:"name"`
	Kind                string           `json:"kind"`
	IsSystem            bool             `json:"is_system"`
	SortOrder           int              `json:"sort_order"`
	Status              string           `json:"status"`
	Revision            int              `json:"revision"`
	EntryCount          int              `json:"entry_count"`
	ConfirmedEntryCount int              `json:"confirmed_entry_count"`
	ConfirmedTotalMinor int64            `json:"confirmed_total_minor"`
}

// CategoryWriteRequest carries shared idempotency, optimistic concurrency,
// actor metadata, and payload fields for Create/Update/Archive/Restore/Merge.
type CategoryWriteRequest struct {
	Details          *CategoryDetails `json:"details,omitempty"`
	IdempotencyKey   string           `json:"idempotency_key"`
	ExpectedRevision int              `json:"expected_revision,omitempty"`
	ActorType        string           `json:"actor_type,omitempty"`
	ActorID          string           `json:"actor_id,omitempty"`
	Entrypoint       string           `json:"entrypoint,omitempty"`
	TraceID          string           `json:"trace_id,omitempty"`
	Reason           string           `json:"reason,omitempty"`
	EvidenceRefs     []string         `json:"evidence_refs,omitempty"`

	CategoryID       string `json:"category_id,omitempty"`
	Name             string `json:"name,omitempty"`
	Kind             string `json:"kind,omitempty"`
	SortOrder        *int   `json:"sort_order,omitempty"`
	TargetCategoryID string `json:"target_category_id,omitempty"`
}

func (r CategoryWriteRequest) writeMeta() writeActorFields {
	return writeActorFields{
		IdempotencyKey: r.IdempotencyKey, ExpectedRevision: r.ExpectedRevision,
		ActorType: r.ActorType, ActorID: r.ActorID, Entrypoint: r.Entrypoint, TraceID: r.TraceID,
	}
}

// CategoryWriteResult is the durable receipt returned by category write operations.
type CategoryWriteResult struct {
	CategoryID             string           `json:"category_id"`
	Status                 string           `json:"status"`
	Revision               int              `json:"revision"`
	AuditID                string           `json:"audit_id"`
	BeforeHash             string           `json:"before_hash,omitempty"`
	AfterHash              string           `json:"after_hash"`
	PrevEventHash          string           `json:"prev_event_hash,omitempty"`
	EventHash              string           `json:"event_hash"`
	ChangeID               string           `json:"change_id"`
	ChangeSeq              int64            `json:"change_seq"`
	OccurredAt             string           `json:"occurred_at"`
	IdempotentReplay       bool             `json:"idempotent_replay"`
	Category               CategorySnapshot `json:"category"`
	TargetCategoryID       string           `json:"target_category_id,omitempty"`
	MigratedEntryCount     int              `json:"migrated_entry_count"`
	MigratedConfirmedCount int              `json:"migrated_confirmed_count"`
}

// CategoryReorderItem identifies one category's target sort_order and optimistic lock version.
type CategoryReorderItem struct {
	CategoryID       string `json:"category_id"`
	ExpectedRevision int    `json:"expected_revision"`
	SortOrder        int    `json:"sort_order"`
}

// CategoryReorderRequest carries the atomic batch reorder payload and actor context.
type CategoryReorderRequest struct {
	IdempotencyKey string                `json:"idempotency_key"`
	ActorType      string                `json:"actor_type,omitempty"`
	ActorID        string                `json:"actor_id,omitempty"`
	Entrypoint     string                `json:"entrypoint,omitempty"`
	TraceID        string                `json:"trace_id,omitempty"`
	Reason         string                `json:"reason,omitempty"`
	EvidenceRefs   []string              `json:"evidence_refs,omitempty"`
	Items          []CategoryReorderItem `json:"items"`
}

// ListCategoriesQuery filters categories returned by ListCategories.
type ListCategoriesQuery struct {
	Kind            string `json:"kind,omitempty"` // ""|all|expense|income|transfer
	IncludeArchived bool   `json:"include_archived,omitempty"`
}

// ListCategoriesPayload is the data payload returned by App.ListCategories.
type ListCategoriesPayload struct {
	Items []CategorySnapshot `json:"items"`
	Total int                `json:"total"`
}

func buildCategoryWriteResult(snap CategorySnapshot, c committedAudit, nowStr string) CategoryWriteResult {
	return CategoryWriteResult{
		CategoryID: snap.CategoryID, Status: snap.Status, Revision: snap.Revision,
		AuditID: c.Audit.AuditID, BeforeHash: c.Audit.BeforeHash, AfterHash: c.Audit.AfterHash,
		PrevEventHash: c.Audit.PrevEventHash, EventHash: c.Audit.EventHash,
		ChangeID: c.ChangeID, ChangeSeq: c.ChangeSeq, OccurredAt: nowStr, Category: snap,
	}
}

func validCategoryKind(kind string) bool {
	return kind == "expense" || kind == "income" || kind == "transfer"
}

func validateCategoryName(raw string) (string, error) {
	name := strings.TrimSpace(raw)
	if n := utf8.RuneCountInString(name); n < 1 || n > 64 {
		return "", NewError(CodeInvalidArgument, false, "分类名称长度需为 1 到 64 个字符").WithDetail("field", "name")
	}
	return name, nil
}

func categoryRevisionInTx(ctx context.Context, tx *sql.Tx, categoryID string) (int, error) {
	var rev int
	err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(revision), 1) FROM changelog WHERE entity_type = 'category' AND entity_id = ?`, categoryID).Scan(&rev)
	return rev, err
}

const categoryEntryTotalsSQL = `
	SELECT category_id,
	       COUNT(CASE WHEN status != 'voided' THEN 1 END) AS entry_count,
	       COUNT(CASE WHEN status = 'confirmed' THEN 1 END) AS confirmed_entry_count,
	       SUM(CASE WHEN status = 'confirmed' THEN CASE WHEN direction = 'refund' THEN -amount_minor ELSE amount_minor END END) AS confirmed_total_minor
	FROM ledger_entries`

// The audited after-image already stores these fields transactionally. Older
// categories have no details until edited in the desktop form.
const categoryDetailsSQL = `COALESCE((SELECT json_extract(ch.payload_json,'$.after.details')
 FROM changelog ch WHERE ch.entity_type='category' AND ch.entity_id=c.category_id
 AND json_type(ch.payload_json,'$.after.details')='object' ORDER BY ch.seq DESC LIMIT 1),'null')`

const categorySnapshotSQL = `
	SELECT c.category_id, c.name, c.kind, c.is_system, c.sort_order, c.status,
	       COALESCE(t.entry_count, 0), COALESCE(t.confirmed_entry_count, 0), COALESCE(t.confirmed_total_minor, 0), ` + categoryDetailsSQL + `
	FROM category c
	LEFT JOIN (` + categoryEntryTotalsSQL + `
	WHERE category_id = ? GROUP BY category_id) t ON t.category_id = c.category_id
	WHERE c.category_id = ?`

func loadCategorySnapshot(ctx context.Context, tx *sql.Tx, categoryID string) (CategorySnapshot, error) {
	var s CategorySnapshot
	var details string
	var isSystem int
	err := tx.QueryRowContext(ctx, categorySnapshotSQL, categoryID, categoryID).Scan(
		&s.CategoryID, &s.Name, &s.Kind, &isSystem, &s.SortOrder, &s.Status,
		&s.EntryCount, &s.ConfirmedEntryCount, &s.ConfirmedTotalMinor, &details,
	)
	if err != nil {
		return CategorySnapshot{}, mapNotFoundErr(err, fmt.Sprintf("找不到分类 %s", categoryID), "category_id", categoryID)
	}
	if s.Revision, err = categoryRevisionInTx(ctx, tx, categoryID); err != nil {
		return CategorySnapshot{}, err
	}
	if err := json.Unmarshal([]byte(details), &s.Details); err != nil {
		return CategorySnapshot{}, err
	}
	s.IsSystem = isSystem != 0
	return s, nil
}

// GetCategory reads the current authoritative snapshot of one category.
func (a *App) GetCategory(ctx context.Context, categoryID string) (CategorySnapshot, error) {
	if err := a.requireStore(); err != nil {
		return CategorySnapshot{}, err
	}
	id, err := requireEntityID("category_id", categoryID)
	if err != nil {
		return CategorySnapshot{}, err
	}
	var snap CategorySnapshot
	if err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		snap, err = loadCategorySnapshot(ctx, tx, id)
		return err
	}); err != nil {
		return CategorySnapshot{}, MapError(err)
	}
	return snap, nil
}

func listCategoriesSQL(kind string, includeArchived bool) (string, []any) {
	var conds []string
	var args []any
	if kind != "" && kind != "all" {
		conds = append(conds, "c.kind = ?")
		args = append(args, kind)
	}
	if !includeArchived {
		conds = append(conds, "c.status = 'active'")
	}
	whereClause := ""
	if len(conds) > 0 {
		whereClause = " WHERE " + strings.Join(conds, " AND ")
	}
	return `
		SELECT c.category_id, c.name, c.kind, c.is_system, c.sort_order, c.status,
		       COALESCE((SELECT MAX(ch.revision) FROM changelog ch WHERE ch.entity_type = 'category' AND ch.entity_id = c.category_id), 1),
		       COALESCE(t.entry_count, 0), COALESCE(t.confirmed_entry_count, 0), COALESCE(t.confirmed_total_minor, 0), ` + categoryDetailsSQL + `
		FROM category c
		LEFT JOIN (` + categoryEntryTotalsSQL + `
		WHERE category_id IS NOT NULL GROUP BY category_id) t ON t.category_id = c.category_id` + whereClause + `
		ORDER BY c.kind ASC, c.sort_order ASC, c.name ASC`, args
}

// ListCategories returns categories ordered by kind, sort_order, name with
// changelog-derived revisions and non-voided / confirmed entry aggregates.
func (a *App) ListCategories(ctx context.Context, q ListCategoriesQuery) (ListCategoriesPayload, error) {
	if err := a.requireStore(); err != nil {
		return ListCategoriesPayload{}, err
	}
	kind := strings.ToLower(strings.TrimSpace(q.Kind))
	if kind != "" && kind != "all" && !validCategoryKind(kind) {
		return ListCategoriesPayload{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的分类方向过滤: %q（可选 all|expense|income|transfer）", q.Kind)).WithDetail("field", "kind")
	}

	out := ListCategoriesPayload{Items: []CategorySnapshot{}}
	if err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		querySQL, args := listCategoriesSQL(kind, q.IncludeArchived)
		rows, err := tx.QueryContext(ctx, querySQL, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var s CategorySnapshot
			var details string
			var isSystem int
			if err := rows.Scan(
				&s.CategoryID, &s.Name, &s.Kind, &isSystem, &s.SortOrder, &s.Status,
				&s.Revision, &s.EntryCount, &s.ConfirmedEntryCount, &s.ConfirmedTotalMinor, &details,
			); err != nil {
				return err
			}
			if err := json.Unmarshal([]byte(details), &s.Details); err != nil {
				return err
			}
			s.IsSystem = isSystem != 0
			out.Items = append(out.Items, s)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		out.Total = len(out.Items)
		return nil
	}); err != nil {
		return ListCategoriesPayload{}, MapError(err)
	}
	return out, nil
}

// CreateCategory creates a new custom active category, keeps ledger_categories
// in sync, and writes hash-chained audit_events + changelog + app_idempotency
// atomically in one SQLite transaction.
func (a *App) CreateCategory(ctx context.Context, req CategoryWriteRequest) (CategoryWriteResult, error) {
	w, err := a.prepareWrite(req.writeMeta(), false, "")
	if err != nil {
		return CategoryWriteResult{}, err
	}
	name, err := validateCategoryName(req.Name)
	if err != nil {
		return CategoryWriteResult{}, err
	}
	kind := strings.ToLower(strings.TrimSpace(req.Kind))
	if kind == "" {
		kind = "expense"
	}
	if !validCategoryKind(kind) {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的分类方向: %q", req.Kind)).WithDetail("field", "kind")
	}
	customID := strings.TrimSpace(req.CategoryID)
	if customID != "" && !customCategoryIDPattern.MatchString(customID) {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("category_id 格式无效（需匹配 cat_[a-z0-9_]{2,48}）: %q", customID)).WithDetail("field", "category_id")
	}
	if req.SortOrder != nil && *req.SortOrder < 0 {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, "sort_order 不能为负数").WithDetail("field", "sort_order")
	}
	reason := strings.TrimSpace(req.Reason)

	if req.Details != nil && req.Details.MonthlyBudgetMinor != nil && *req.Details.MonthlyBudgetMinor < 0 {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, "月度参考上限不能为负数")
	}
	inputHash := HashSnapshot(struct {
		Details      *CategoryDetails `json:"details,omitempty"`
		Action       string           `json:"action"`
		ActorType    string           `json:"actor_type"`
		ActorID      string           `json:"actor_id"`
		Entrypoint   string           `json:"entrypoint"`
		CategoryID   string           `json:"category_id"`
		Name         string           `json:"name"`
		Kind         string           `json:"kind"`
		SortOrder    *int             `json:"sort_order"`
		Reason       string           `json:"reason"`
		EvidenceRefs []string         `json:"evidence_refs"`
	}{
		Details: req.Details, Action: ActionCategoryCreate, ActorType: w.actor.Type, ActorID: w.actor.ID, Entrypoint: w.actor.Entrypoint,
		CategoryID: customID, Name: name, Kind: kind, SortOrder: req.SortOrder, Reason: reason, EvidenceRefs: req.EvidenceRefs,
	})

	return runIdempotentTx(ctx, a, ActionCategoryCreate, w.key, w.actor, inputHash, w.nowStr,
		func(r *CategoryWriteResult) { r.IdempotentReplay = true },
		func(tx *sql.Tx) (CategoryWriteResult, error) {
			var nameExists bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM category WHERE lower(trim(name)) = lower(?))`, name).Scan(&nameExists); err != nil {
				return CategoryWriteResult{}, err
			}
			if nameExists {
				return CategoryWriteResult{}, NewError(CodeDuplicate, false, fmt.Sprintf("已存在同名分类: %s", name)).WithDetail("field", "name")
			}

			catID := customID
			if catID != "" {
				var idExists bool
				if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM category WHERE category_id = ?)`, catID).Scan(&idExists); err != nil {
					return CategoryWriteResult{}, err
				}
				if idExists {
					return CategoryWriteResult{}, NewError(CodeDuplicate, false, fmt.Sprintf("分类 ID 已存在: %s", catID)).WithDetail("category_id", catID)
				}
			} else {
				catID = "cat_usr_" + model.NewRequestID()
			}

			var sortOrder int
			if req.SortOrder != nil {
				sortOrder = *req.SortOrder
			} else if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(sort_order), 0) + 1 FROM category WHERE kind = ?`, kind).Scan(&sortOrder); err != nil {
				return CategoryWriteResult{}, err
			}

			if _, err := tx.ExecContext(ctx, `INSERT INTO category(category_id, name, kind, is_system, sort_order, status) VALUES(?, ?, ?, 0, ?, 'active')`, catID, name, kind, sortOrder); err != nil {
				return CategoryWriteResult{}, err
			}
			if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO ledger_categories(category_id) VALUES(?)`, catID); err != nil {
				return CategoryWriteResult{}, err
			}

			snap := CategorySnapshot{Details: req.Details, CategoryID: catID, Name: name, Kind: kind, SortOrder: sortOrder, Status: "active", Revision: 1}
			c, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
				Action: ActionCategoryCreate, Permission: "D", EntityType: "category", EntityID: catID,
				Op: "create", Revision: 1, EvidenceRefs: req.EvidenceRefs, AfterHash: HashSnapshot(snap),
				ChangePayload: struct {
					After  CategorySnapshot `json:"after"`
					Reason string           `json:"reason,omitempty"`
				}{After: snap, Reason: reason},
			})
			if err != nil {
				return CategoryWriteResult{}, err
			}
			return buildCategoryWriteResult(snap, c, w.nowStr), nil
		})
}

// UpdateCategory updates mutable category fields with
// optimistic concurrency control (expected_revision), hash-chained audit logging,
// changelog recording, and idempotency in one SQLite transaction.
func (a *App) UpdateCategory(ctx context.Context, categoryID string, req CategoryWriteRequest) (CategoryWriteResult, error) {
	catID, err := requireEntityID("category_id", categoryID)
	if err != nil {
		return CategoryWriteResult{}, err
	}
	w, err := a.prepareWrite(req.writeMeta(), true, "更新分类必须提供正整数 expected_revision")
	if err != nil {
		return CategoryWriteResult{}, err
	}
	kind := strings.ToLower(strings.TrimSpace(req.Kind))
	if kind != "" && !validCategoryKind(kind) {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的分类方向: %q", req.Kind)).WithDetail("field", "kind")
	}
	var trimmedName string
	if req.Name != "" {
		if trimmedName, err = validateCategoryName(req.Name); err != nil {
			return CategoryWriteResult{}, err
		}
	}
	if req.SortOrder != nil && *req.SortOrder < 0 {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, "sort_order 不能为负数").WithDetail("field", "sort_order")
	}
	if req.Name == "" && req.SortOrder == nil && kind == "" && req.Details == nil {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, "至少提供一个待修改字段（name、sort_order 或 details）").WithDetail("field", "name")
	}
	reason := strings.TrimSpace(req.Reason)

	if req.Details != nil && req.Details.MonthlyBudgetMinor != nil && *req.Details.MonthlyBudgetMinor < 0 {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, "月度参考上限不能为负数")
	}
	inputHash := HashSnapshot(struct {
		Details          *CategoryDetails `json:"details,omitempty"`
		Action           string           `json:"action"`
		CategoryID       string           `json:"category_id"`
		ExpectedRevision int              `json:"expected_revision"`
		ActorType        string           `json:"actor_type"`
		ActorID          string           `json:"actor_id"`
		Entrypoint       string           `json:"entrypoint"`
		Name             string           `json:"name"`
		Kind             string           `json:"kind"`
		SortOrder        *int             `json:"sort_order"`
		Reason           string           `json:"reason"`
		EvidenceRefs     []string         `json:"evidence_refs"`
	}{
		Details: req.Details, Action: ActionCategoryUpdate, CategoryID: catID, ExpectedRevision: req.ExpectedRevision,
		ActorType: w.actor.Type, ActorID: w.actor.ID, Entrypoint: w.actor.Entrypoint,
		Name: trimmedName, Kind: kind, SortOrder: req.SortOrder, Reason: reason, EvidenceRefs: req.EvidenceRefs,
	})

	return runIdempotentTx(ctx, a, ActionCategoryUpdate, w.key, w.actor, inputHash, w.nowStr,
		func(r *CategoryWriteResult) { r.IdempotentReplay = true },
		func(tx *sql.Tx) (CategoryWriteResult, error) {
			before, err := loadCategorySnapshot(ctx, tx, catID)
			if err != nil {
				return CategoryWriteResult{}, err
			}
			if kind != "" && kind != before.Kind {
				return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不允许修改分类方向（当前 %s，请求 %s）", before.Kind, kind)).WithDetail("field", "kind")
			}
			if err := checkExpectedRevision("category_id", catID, before.Revision, req.ExpectedRevision); err != nil {
				return CategoryWriteResult{}, err
			}
			nextName, nextSort := before.Name, before.SortOrder
			if trimmedName != "" {
				nextName = trimmedName
			}
			if req.SortOrder != nil {
				nextSort = *req.SortOrder
			}
			if nextName == before.Name && nextSort == before.SortOrder && (req.Details == nil || reflect.DeepEqual(before.Details, req.Details)) {
				return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, "未修改任何分类属性").WithDetail("category_id", catID)
			}
			if strings.ToLower(nextName) != strings.ToLower(before.Name) || nextName != before.Name {
				var dup bool
				if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM category WHERE category_id != ? AND lower(trim(name)) = lower(?))`, catID, nextName).Scan(&dup); err != nil {
					return CategoryWriteResult{}, err
				}
				if dup {
					return CategoryWriteResult{}, NewError(CodeDuplicate, false, fmt.Sprintf("已存在同名分类: %s", nextName)).WithDetail("field", "name")
				}
			}

			if _, err := tx.ExecContext(ctx, `UPDATE category SET name = ?, sort_order = ? WHERE category_id = ?`, nextName, nextSort, catID); err != nil {
				return CategoryWriteResult{}, err
			}
			after := before
			if req.Details != nil {
				after.Details = req.Details
			}
			after.Name, after.SortOrder, after.Revision = nextName, nextSort, before.Revision+1
			c, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
				Action: ActionCategoryUpdate, Permission: "D", EntityType: "category", EntityID: catID,
				Op: "update", Revision: after.Revision, ExpectedRevision: req.ExpectedRevision,
				EvidenceRefs: req.EvidenceRefs, BeforeHash: HashSnapshot(before), AfterHash: HashSnapshot(after),
				ChangePayload: struct {
					Before CategorySnapshot `json:"before"`
					After  CategorySnapshot `json:"after"`
					Reason string           `json:"reason,omitempty"`
				}{Before: before, After: after, Reason: reason},
			})
			if err != nil {
				return CategoryWriteResult{}, err
			}
			return buildCategoryWriteResult(after, c, w.nowStr), nil
		})
}

func (a *App) setCategoryStatus(
	ctx context.Context,
	categoryID string,
	req CategoryWriteRequest,
	action, targetStatus, revErrMsg, alreadyErrMsg string,
	forbidSystem bool,
) (CategoryWriteResult, error) {
	catID, err := requireEntityID("category_id", categoryID)
	if err != nil {
		return CategoryWriteResult{}, err
	}
	w, err := a.prepareWrite(req.writeMeta(), true, revErrMsg)
	if err != nil {
		return CategoryWriteResult{}, err
	}
	reason := strings.TrimSpace(req.Reason)
	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		CategoryID       string   `json:"category_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{
		Action: action, CategoryID: catID, ExpectedRevision: req.ExpectedRevision,
		ActorType: w.actor.Type, ActorID: w.actor.ID, Entrypoint: w.actor.Entrypoint,
		Reason: reason, EvidenceRefs: req.EvidenceRefs,
	})

	return runIdempotentTx(ctx, a, action, w.key, w.actor, inputHash, w.nowStr,
		func(r *CategoryWriteResult) { r.IdempotentReplay = true },
		func(tx *sql.Tx) (CategoryWriteResult, error) {
			before, err := loadCategorySnapshot(ctx, tx, catID)
			if err != nil {
				return CategoryWriteResult{}, err
			}
			if forbidSystem && before.IsSystem {
				return CategoryWriteResult{}, NewError(CodePermissionDenied, false, "系统内置分类不可归档").WithDetail("category_id", catID)
			}
			if err := checkExpectedRevision("category_id", catID, before.Revision, req.ExpectedRevision); err != nil {
				return CategoryWriteResult{}, err
			}
			if before.Status == targetStatus {
				return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, alreadyErrMsg).WithDetail("category_id", catID)
			}
			if _, err := tx.ExecContext(ctx, `UPDATE category SET status = ? WHERE category_id = ?`, targetStatus, catID); err != nil {
				return CategoryWriteResult{}, err
			}
			after := before
			after.Status, after.Revision = targetStatus, before.Revision+1
			c, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
				Action: action, Permission: "D", EntityType: "category", EntityID: catID,
				Op: "status_change", Revision: after.Revision, ExpectedRevision: req.ExpectedRevision,
				EvidenceRefs: req.EvidenceRefs, BeforeHash: HashSnapshot(before), AfterHash: HashSnapshot(after),
				ChangePayload: struct {
					Before CategorySnapshot `json:"before"`
					After  CategorySnapshot `json:"after"`
					Reason string           `json:"reason,omitempty"`
				}{Before: before, After: after, Reason: reason},
			})
			if err != nil {
				return CategoryWriteResult{}, err
			}
			return buildCategoryWriteResult(after, c, w.nowStr), nil
		})
}

// ArchiveCategory transitions a custom active category to status="archived"
// without ever physically deleting it. System categories cannot be archived.
func (a *App) ArchiveCategory(ctx context.Context, categoryID string, req CategoryWriteRequest) (CategoryWriteResult, error) {
	return a.setCategoryStatus(ctx, categoryID, req, ActionCategoryArchive, "archived", "归档分类必须提供正整数 expected_revision", "分类已处于归档状态", true)
}

// RestoreCategory transitions an archived category back to status="active".
func (a *App) RestoreCategory(ctx context.Context, categoryID string, req CategoryWriteRequest) (CategoryWriteResult, error) {
	return a.setCategoryStatus(ctx, categoryID, req, ActionCategoryRestore, "active", "恢复分类必须提供正整数 expected_revision", "分类已处于启用状态", false)
}

// MergeCategory atomically migrates all non-voided ledger entries from
// sourceCategoryID to req.TargetCategoryID (with per-entry revision bumps,
// review_queue sync, hash-chained entry.edit audit events, and changelog rows),
// archives sourceCategoryID if it is a non-system active category, and records
// the category.merge audit/changelog/idempotency rows in a single SQLite tx.
func (a *App) MergeCategory(ctx context.Context, sourceCategoryID string, req CategoryWriteRequest) (CategoryWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return CategoryWriteResult{}, err
	}
	sourceCategoryID = strings.TrimSpace(sourceCategoryID)
	if sourceCategoryID == "" {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, "source_category_id 必填").WithDetail("field", "category_id")
	}
	targetCategoryID := strings.TrimSpace(req.TargetCategoryID)
	if targetCategoryID == "" {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, "合并分类必须提供 target_category_id").WithDetail("field", "target_category_id")
	}
	if sourceCategoryID == targetCategoryID {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, "源分类与目标分类不能相同").WithDetail("field", "target_category_id")
	}
	w, err := a.prepareWrite(req.writeMeta(), true, "合并分类必须提供正整数 expected_revision")
	if err != nil {
		return CategoryWriteResult{}, err
	}
	reason := strings.TrimSpace(req.Reason)
	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		SourceCategoryID string   `json:"source_category_id"`
		TargetCategoryID string   `json:"target_category_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{
		Action: ActionCategoryMerge, SourceCategoryID: sourceCategoryID, TargetCategoryID: targetCategoryID,
		ExpectedRevision: req.ExpectedRevision, ActorType: w.actor.Type, ActorID: w.actor.ID,
		Entrypoint: w.actor.Entrypoint, Reason: reason, EvidenceRefs: req.EvidenceRefs,
	})
	if w.actor.TraceID == "" {
		w.actor.TraceID = "trace_" + model.NewRequestID()
	}

	return runIdempotentTx(ctx, a, ActionCategoryMerge, w.key, w.actor, inputHash, w.nowStr,
		func(r *CategoryWriteResult) { r.IdempotentReplay = true },
		func(tx *sql.Tx) (CategoryWriteResult, error) {
			sourceBefore, err := loadCategorySnapshot(ctx, tx, sourceCategoryID)
			if err != nil {
				return CategoryWriteResult{}, err
			}
			targetSnap, err := loadCategorySnapshot(ctx, tx, targetCategoryID)
			if err != nil {
				return CategoryWriteResult{}, err
			}
			if targetSnap.Status != "active" {
				return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("目标分类未启用: %s", targetCategoryID)).WithDetail("target_category_id", targetCategoryID)
			}
			if sourceBefore.Kind != targetSnap.Kind {
				return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("仅支持同方向分类合并（%s ≠ %s）", sourceBefore.Kind, targetSnap.Kind)).WithDetail("target_category_id", targetCategoryID)
			}
			if err := checkExpectedRevision("category_id", sourceCategoryID, sourceBefore.Revision, req.ExpectedRevision); err != nil {
				return CategoryWriteResult{}, err
			}

			rows, err := tx.QueryContext(ctx, `
				SELECT entry_id FROM ledger_entries
				WHERE category_id = ? AND status != 'voided'
				ORDER BY occurred_at_epoch_ms ASC, entry_id ASC`, sourceCategoryID)
			if err != nil {
				return CategoryWriteResult{}, err
			}
			var entryIDs []string
			for rows.Next() {
				var id string
				if err := rows.Scan(&id); err != nil {
					rows.Close()
					return CategoryWriteResult{}, err
				}
				entryIDs = append(entryIDs, id)
			}
			if err := rows.Err(); err != nil {
				rows.Close()
				return CategoryWriteResult{}, err
			}
			rows.Close()

			migratedCount, migratedConfirmedCount := 0, 0
			for idx, entryID := range entryIDs {
				before, err := loadEntrySnapshot(ctx, tx, entryID)
				if err != nil {
					return CategoryWriteResult{}, err
				}
				t, err := time.Parse(time.RFC3339Nano, before.OccurredAt)
				if err != nil {
					return CategoryWriteResult{}, err
				}
				after := before
				tgt := targetCategoryID
				after.CategoryID, after.Revision, after.UpdatedAt = &tgt, before.Revision+1, &w.nowStr
				me := after.toModelEntry(t.UnixMilli())
				after.DedupeKey = store.DedupeKey(after.SourceID, me)
				me.DedupeKey = after.DedupeKey
				matchFP := store.MatchFingerprint(me)

				if _, err := tx.ExecContext(ctx, `UPDATE ledger_entries SET category_id = ?, dedupe_key = ?, match_fingerprint = ? WHERE entry_id = ?`,
					targetCategoryID, after.DedupeKey, matchFP, entryID); err != nil {
					return CategoryWriteResult{}, err
				}
				res, err := tx.ExecContext(ctx, `UPDATE ledger_entry_metadata SET revision = revision + 1, updated_at = ? WHERE entry_id = ? AND revision = ?`,
					w.nowStr, entryID, before.Revision)
				if err != nil {
					return CategoryWriteResult{}, err
				}
				if n, err := res.RowsAffected(); err != nil {
					return CategoryWriteResult{}, err
				} else if n != 1 {
					return CategoryWriteResult{}, NewError(CodeRevisionConflict, false, fmt.Sprintf("合并迁移账目 %s 时发生并发版本冲突", entryID)).WithDetail("entry_id", entryID)
				}
				if _, err := tx.ExecContext(ctx, `UPDATE review_queue SET revision = ?, updated_at = ? WHERE draft_id = ? AND status IN ('pending','approved')`,
					after.Revision, w.nowStr, entryID); err != nil {
					return CategoryWriteResult{}, err
				}

				perm := "D"
				if before.Status == "confirmed" {
					perm = "C"
					migratedConfirmedCount++
				}
				migratedCount++
				if _, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
					Action: ActionEntryEdit, Permission: perm, EntityType: "ledger_entry", EntityID: entryID,
					Op: "update", Revision: after.Revision, ExpectedRevision: before.Revision,
					AuditKey:     fmt.Sprintf("%s#merge:%d:%s", w.key, idx, entryID),
					ResourceRefs: []string{entryID, sourceCategoryID, targetCategoryID},
					EvidenceRefs: append([]string{before.LineageID}, req.EvidenceRefs...),
					BeforeHash:   HashSnapshot(before), AfterHash: HashSnapshot(after),
					ChangePayload: struct {
						Before           EntrySnapshot `json:"before"`
						After            EntrySnapshot `json:"after"`
						SourceCategoryID string        `json:"source_category_id"`
						TargetCategoryID string        `json:"target_category_id"`
						Reason           string        `json:"reason,omitempty"`
					}{Before: before, After: after, SourceCategoryID: sourceCategoryID, TargetCategoryID: targetCategoryID, Reason: reason},
				}); err != nil {
					return CategoryWriteResult{}, err
				}
			}

			catOp := "update"
			sourceAfter := sourceBefore
			if !sourceBefore.IsSystem && sourceBefore.Status == "active" {
				if _, err := tx.ExecContext(ctx, `UPDATE category SET status = 'archived' WHERE category_id = ?`, sourceCategoryID); err != nil {
					return CategoryWriteResult{}, err
				}
				sourceAfter.Status = "archived"
				catOp = "status_change"
			}
			sourceAfter.Revision = sourceBefore.Revision + 1
			sourceAfter.EntryCount, sourceAfter.ConfirmedEntryCount, sourceAfter.ConfirmedTotalMinor = 0, 0, 0

			catPerm := "D"
			if migratedConfirmedCount > 0 {
				catPerm = "C"
			}
			c, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
				Action: ActionCategoryMerge, Permission: catPerm, EntityType: "category", EntityID: sourceCategoryID,
				Op: catOp, Revision: sourceAfter.Revision, ExpectedRevision: req.ExpectedRevision,
				ResourceRefs: []string{sourceCategoryID, targetCategoryID}, EvidenceRefs: req.EvidenceRefs,
				BeforeHash: HashSnapshot(sourceBefore), AfterHash: HashSnapshot(sourceAfter),
				ChangePayload: struct {
					Before                 CategorySnapshot `json:"before"`
					After                  CategorySnapshot `json:"after"`
					TargetCategoryID       string           `json:"target_category_id"`
					MigratedEntryCount     int              `json:"migrated_entry_count"`
					MigratedConfirmedCount int              `json:"migrated_confirmed_count"`
					Reason                 string           `json:"reason,omitempty"`
				}{
					Before: sourceBefore, After: sourceAfter, TargetCategoryID: targetCategoryID,
					MigratedEntryCount: migratedCount, MigratedConfirmedCount: migratedConfirmedCount, Reason: reason,
				},
			})
			if err != nil {
				return CategoryWriteResult{}, err
			}
			res := buildCategoryWriteResult(sourceAfter, c, w.nowStr)
			res.TargetCategoryID = targetCategoryID
			res.MigratedEntryCount = migratedCount
			res.MigratedConfirmedCount = migratedConfirmedCount
			return res, nil
		})
}

// ReorderCategories atomically updates sort_order for a batch of categories in
// a single SQLite transaction with per-item expected_revision checks, linked
// audit_events, changelog entries, and idempotency protection.
func (a *App) ReorderCategories(ctx context.Context, req CategoryReorderRequest) ([]CategoryWriteResult, error) {
	w, err := a.prepareWrite(writeActorFields{
		IdempotencyKey: req.IdempotencyKey, ActorType: req.ActorType,
		ActorID: req.ActorID, Entrypoint: req.Entrypoint, TraceID: req.TraceID,
	}, false, "")
	if err != nil {
		return nil, err
	}
	if len(req.Items) == 0 {
		return nil, NewError(CodeInvalidArgument, false, "批量排序至少需要 1 个分类").WithDetail("field", "items")
	}
	cleaned := make([]CategoryReorderItem, len(req.Items))
	seen := make(map[string]bool, len(req.Items))
	for i, item := range req.Items {
		id := strings.TrimSpace(item.CategoryID)
		if id == "" || seen[id] {
			return nil, NewError(CodeInvalidArgument, false, "items 包含空或重复的 category_id").WithDetail("field", "items")
		}
		if item.ExpectedRevision <= 0 {
			return nil, NewError(CodeInvalidArgument, false, fmt.Sprintf("分类 %s 必须提供正整数 expected_revision", id)).WithDetail("category_id", id)
		}
		if item.SortOrder < 0 {
			return nil, NewError(CodeInvalidArgument, false, fmt.Sprintf("分类 %s 的 sort_order 不能为负数", id)).WithDetail("category_id", id)
		}
		seen[id] = true
		cleaned[i] = CategoryReorderItem{CategoryID: id, ExpectedRevision: item.ExpectedRevision, SortOrder: item.SortOrder}
	}
	reason := strings.TrimSpace(req.Reason)
	inputHash := HashSnapshot(struct {
		Action       string                `json:"action"`
		Items        []CategoryReorderItem `json:"items"`
		ActorType    string                `json:"actor_type"`
		ActorID      string                `json:"actor_id"`
		Entrypoint   string                `json:"entrypoint"`
		Reason       string                `json:"reason"`
		EvidenceRefs []string              `json:"evidence_refs"`
	}{
		Action: ActionCategoryReorder, Items: cleaned, ActorType: w.actor.Type,
		ActorID: w.actor.ID, Entrypoint: w.actor.Entrypoint, Reason: reason, EvidenceRefs: req.EvidenceRefs,
	})
	if w.actor.TraceID == "" {
		w.actor.TraceID = "trace_" + model.NewRequestID()
	}

	return runIdempotentTx(ctx, a, ActionCategoryReorder, w.key, w.actor, inputHash, w.nowStr,
		func(saved *[]CategoryWriteResult) {
			for i := range *saved {
				(*saved)[i].IdempotentReplay = true
			}
		},
		func(tx *sql.Tx) ([]CategoryWriteResult, error) {
			batch := make([]CategoryWriteResult, 0, len(cleaned))
			for idx, item := range cleaned {
				before, err := loadCategorySnapshot(ctx, tx, item.CategoryID)
				if err != nil {
					return nil, err
				}
				if before.Revision != item.ExpectedRevision {
					return nil, NewError(CodeRevisionConflict, false, fmt.Sprintf("分类 %s 版本冲突：期望 revision=%d，当前 revision=%d", item.CategoryID, item.ExpectedRevision, before.Revision)).WithDetail("category_id", item.CategoryID)
				}
				if _, err := tx.ExecContext(ctx, `UPDATE category SET sort_order = ? WHERE category_id = ?`, item.SortOrder, item.CategoryID); err != nil {
					return nil, err
				}
				after := before
				after.SortOrder, after.Revision = item.SortOrder, before.Revision+1
				auditKey := w.key
				if len(cleaned) > 1 {
					auditKey = fmt.Sprintf("%s#%d:%s", w.key, idx, item.CategoryID)
				}
				c, err := a.commitAuditAndChangelog(ctx, tx, w, auditChangeSpec{
					Action: ActionCategoryReorder, Permission: "D", EntityType: "category", EntityID: item.CategoryID,
					Op: "update", Revision: after.Revision, ExpectedRevision: item.ExpectedRevision,
					AuditKey: auditKey, EvidenceRefs: req.EvidenceRefs,
					BeforeHash: HashSnapshot(before), AfterHash: HashSnapshot(after),
					ChangePayload: struct {
						Before CategorySnapshot `json:"before"`
						After  CategorySnapshot `json:"after"`
						Reason string           `json:"reason,omitempty"`
					}{Before: before, After: after, Reason: reason},
				})
				if err != nil {
					return nil, err
				}
				batch = append(batch, buildCategoryWriteResult(after, c, w.nowStr))
			}
			return batch, nil
		})
}
