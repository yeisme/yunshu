package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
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

// CategorySnapshot is the authoritative persisted state of a category along with
// its changelog-derived revision and non-voided / confirmed entry aggregates.
type CategorySnapshot struct {
	CategoryID          string `json:"category_id"`
	Name                string `json:"name"`
	Kind                string `json:"kind"`
	IsSystem            bool   `json:"is_system"`
	SortOrder           int    `json:"sort_order"`
	Status              string `json:"status"`
	Revision            int    `json:"revision"`
	EntryCount          int    `json:"entry_count"`
	ConfirmedEntryCount int    `json:"confirmed_entry_count"`
	ConfirmedTotalMinor int64  `json:"confirmed_total_minor"`
}

// CategoryWriteRequest carries shared idempotency, optimistic concurrency,
// actor metadata, and payload fields for Create/Update/Archive/Restore/Merge.
type CategoryWriteRequest struct {
	IdempotencyKey   string   `json:"idempotency_key"`
	ExpectedRevision int      `json:"expected_revision,omitempty"`
	ActorType        string   `json:"actor_type,omitempty"`
	ActorID          string   `json:"actor_id,omitempty"`
	Entrypoint       string   `json:"entrypoint,omitempty"`
	TraceID          string   `json:"trace_id,omitempty"`
	Reason           string   `json:"reason,omitempty"`
	EvidenceRefs     []string `json:"evidence_refs,omitempty"`

	CategoryID       string `json:"category_id,omitempty"`
	Name             string `json:"name,omitempty"`
	Kind             string `json:"kind,omitempty"`
	SortOrder        *int   `json:"sort_order,omitempty"`
	TargetCategoryID string `json:"target_category_id,omitempty"`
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

func validCategoryKind(kind string) bool {
	switch kind {
	case "expense", "income", "transfer":
		return true
	default:
		return false
	}
}

func validateCategoryName(raw string) (string, error) {
	name := strings.TrimSpace(raw)
	n := utf8.RuneCountInString(name)
	if n < 1 || n > 64 {
		return "", NewError(CodeInvalidArgument, false, "分类名称长度需为 1 到 64 个字符").WithDetail("field", "name")
	}
	return name, nil
}

func categoryRevisionInTx(ctx context.Context, tx *sql.Tx, categoryID string) (int, error) {
	var rev int
	err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(revision), 1) FROM changelog WHERE entity_type = 'category' AND entity_id = ?`, categoryID).Scan(&rev)
	return rev, err
}

// categoryEntryTotalsSQL computes, in one pass over ledger_entries grouped by
// category_id, what used to be three correlated subqueries per category: the
// non-voided count, the confirmed count and the confirmed signed total
// (refunds negative). Callers add a WHERE on category_id, served by
// idx_ledger_category (schema v7), so the grouping reads index order.
const categoryEntryTotalsSQL = `
	SELECT category_id,
	       COUNT(CASE WHEN status != 'voided' THEN 1 END) AS entry_count,
	       COUNT(CASE WHEN status = 'confirmed' THEN 1 END) AS confirmed_entry_count,
	       SUM(CASE WHEN status = 'confirmed' THEN CASE WHEN direction = 'refund' THEN -amount_minor ELSE amount_minor END END) AS confirmed_total_minor
	FROM ledger_entries`

// categorySnapshotSQL takes the category ID twice: aggregate filter, then row.
const categorySnapshotSQL = `
	SELECT c.category_id, c.name, c.kind, c.is_system, c.sort_order, c.status,
	       COALESCE(t.entry_count, 0), COALESCE(t.confirmed_entry_count, 0), COALESCE(t.confirmed_total_minor, 0)
	FROM category c
	LEFT JOIN (` + categoryEntryTotalsSQL + `
	WHERE category_id = ? GROUP BY category_id) t ON t.category_id = c.category_id
	WHERE c.category_id = ?`

func loadCategorySnapshot(ctx context.Context, tx *sql.Tx, categoryID string) (CategorySnapshot, error) {
	var s CategorySnapshot
	var isSystem int
	err := tx.QueryRowContext(ctx, categorySnapshotSQL, categoryID, categoryID).Scan(
		&s.CategoryID, &s.Name, &s.Kind, &isSystem, &s.SortOrder, &s.Status,
		&s.EntryCount, &s.ConfirmedEntryCount, &s.ConfirmedTotalMinor,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return CategorySnapshot{}, NewError(CodeNotFound, false, fmt.Sprintf("找不到分类 %s", categoryID)).WithDetail("category_id", categoryID)
	}
	if err != nil {
		return CategorySnapshot{}, err
	}
	rev, err := categoryRevisionInTx(ctx, tx, categoryID)
	if err != nil {
		return CategorySnapshot{}, err
	}
	s.IsSystem = isSystem != 0
	s.Revision = rev
	return s, nil
}

// GetCategory reads the current authoritative snapshot of one category.
func (a *App) GetCategory(ctx context.Context, categoryID string) (CategorySnapshot, error) {
	if err := a.requireStore(); err != nil {
		return CategorySnapshot{}, err
	}
	categoryID = strings.TrimSpace(categoryID)
	if categoryID == "" {
		return CategorySnapshot{}, NewError(CodeInvalidArgument, false, "category_id 必填").WithDetail("field", "category_id")
	}
	var snap CategorySnapshot
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		snap, err = loadCategorySnapshot(ctx, tx, categoryID)
		return err
	})
	if err != nil {
		return CategorySnapshot{}, MapError(err)
	}
	return snap, nil
}

// listCategoriesSQL builds the ListCategories statement for a validated kind
// filter. Entry aggregates come from one categoryEntryTotalsSQL scan; NULL
// category_id rows can never join, so the scan skips them via the index.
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
		       COALESCE(t.entry_count, 0), COALESCE(t.confirmed_entry_count, 0), COALESCE(t.confirmed_total_minor, 0)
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
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		querySQL, args := listCategoriesSQL(kind, q.IncludeArchived)
		rows, err := tx.QueryContext(ctx, querySQL, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var s CategorySnapshot
			var isSystem int
			if err := rows.Scan(
				&s.CategoryID, &s.Name, &s.Kind, &isSystem, &s.SortOrder, &s.Status,
				&s.Revision, &s.EntryCount, &s.ConfirmedEntryCount, &s.ConfirmedTotalMinor,
			); err != nil {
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
	})
	if err != nil {
		return ListCategoriesPayload{}, MapError(err)
	}
	return out, nil
}

// CreateCategory creates a new custom active category, keeps ledger_categories
// in sync, and writes hash-chained audit_events + changelog + app_idempotency
// atomically in one SQLite transaction.
func (a *App) CreateCategory(ctx context.Context, req CategoryWriteRequest) (CategoryWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return CategoryWriteResult{}, err
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return CategoryWriteResult{}, err
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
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

	inputHash := HashSnapshot(struct {
		Action       string   `json:"action"`
		ActorType    string   `json:"actor_type"`
		ActorID      string   `json:"actor_id"`
		Entrypoint   string   `json:"entrypoint"`
		CategoryID   string   `json:"category_id"`
		Name         string   `json:"name"`
		Kind         string   `json:"kind"`
		SortOrder    *int     `json:"sort_order"`
		Reason       string   `json:"reason"`
		EvidenceRefs []string `json:"evidence_refs"`
	}{
		Action:       ActionCategoryCreate,
		ActorType:    actor.Type,
		ActorID:      actor.ID,
		Entrypoint:   actor.Entrypoint,
		CategoryID:   customID,
		Name:         name,
		Kind:         kind,
		SortOrder:    req.SortOrder,
		Reason:       reason,
		EvidenceRefs: req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)

	var result CategoryWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[CategoryWriteResult](ctx, tx, ActionCategoryCreate, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		var nameExists bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM category WHERE lower(trim(name)) = lower(?))`, name).Scan(&nameExists); err != nil {
			return err
		}
		if nameExists {
			return NewError(CodeDuplicate, false, fmt.Sprintf("已存在同名分类: %s", name)).WithDetail("field", "name")
		}

		catID := customID
		if catID != "" {
			var idExists bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM category WHERE category_id = ?)`, catID).Scan(&idExists); err != nil {
				return err
			}
			if idExists {
				return NewError(CodeDuplicate, false, fmt.Sprintf("分类 ID 已存在: %s", catID)).WithDetail("category_id", catID)
			}
		} else {
			catID = "cat_usr_" + model.NewRequestID()
		}

		var sortOrder int
		if req.SortOrder != nil {
			sortOrder = *req.SortOrder
		} else {
			if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(sort_order), 0) + 1 FROM category WHERE kind = ?`, kind).Scan(&sortOrder); err != nil {
				return err
			}
		}

		// 1. Business writes: category + legacy ledger_categories catalogue sync.
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO category(category_id, name, kind, is_system, sort_order, status)
			VALUES(?, ?, ?, 0, ?, 'active')`,
			catID, name, kind, sortOrder,
		); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO ledger_categories(category_id) VALUES(?)`, catID); err != nil {
			return err
		}

		snap := CategorySnapshot{
			CategoryID:          catID,
			Name:                name,
			Kind:                kind,
			IsSystem:            false,
			SortOrder:           sortOrder,
			Status:              "active",
			Revision:            1,
			EntryCount:          0,
			ConfirmedEntryCount: 0,
			ConfirmedTotalMinor: 0,
		}

		// 2. Audit write (same sql.Tx).
		afterHash := HashSnapshot(snap)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionCategoryCreate,
			PermissionUsed: "D",
			ResourceRefs:   []string{catID},
			EvidenceRefs:   req.EvidenceRefs,
			IdempotencyKey: key,
			BeforeHash:     "",
			AfterHash:      afterHash,
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}

		// 3. Changelog write (same sql.Tx).
		changePayload := struct {
			After  CategorySnapshot `json:"after"`
			Reason string           `json:"reason,omitempty"`
		}{After: snap, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "category", catID, "create", 1, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = CategoryWriteResult{
			CategoryID:       catID,
			Status:           snap.Status,
			Revision:         snap.Revision,
			AuditID:          auditEntry.AuditID,
			BeforeHash:       auditEntry.BeforeHash,
			AfterHash:        auditEntry.AfterHash,
			PrevEventHash:    auditEntry.PrevEventHash,
			EventHash:        auditEntry.EventHash,
			ChangeID:         changeID,
			ChangeSeq:        changeSeq,
			OccurredAt:       nowStr,
			IdempotentReplay: false,
			Category:         snap,
		}

		// 4. Durable idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, ActionCategoryCreate, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return CategoryWriteResult{}, MapError(err)
	}
	return result, nil
}

// UpdateCategory updates mutable category fields (name and/or sort_order) with
// optimistic concurrency control (expected_revision), hash-chained audit logging,
// changelog recording, and idempotency in one SQLite transaction.
func (a *App) UpdateCategory(ctx context.Context, categoryID string, req CategoryWriteRequest) (CategoryWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return CategoryWriteResult{}, err
	}
	categoryID = strings.TrimSpace(categoryID)
	if categoryID == "" {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, "category_id 必填").WithDetail("field", "category_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return CategoryWriteResult{}, err
	}
	if req.ExpectedRevision <= 0 {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, "更新分类必须提供正整数 expected_revision").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return CategoryWriteResult{}, err
	}
	kind := strings.ToLower(strings.TrimSpace(req.Kind))
	if kind != "" && !validCategoryKind(kind) {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的分类方向: %q", req.Kind)).WithDetail("field", "kind")
	}
	var trimmedName string
	if req.Name != "" {
		trimmedName, err = validateCategoryName(req.Name)
		if err != nil {
			return CategoryWriteResult{}, err
		}
	}
	if req.SortOrder != nil && *req.SortOrder < 0 {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, "sort_order 不能为负数").WithDetail("field", "sort_order")
	}
	if req.Name == "" && req.SortOrder == nil && kind == "" {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, "至少提供一个待修改字段（name 或 sort_order）").WithDetail("field", "name")
	}
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		CategoryID       string   `json:"category_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		Name             string   `json:"name"`
		Kind             string   `json:"kind"`
		SortOrder        *int     `json:"sort_order"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{
		Action:           ActionCategoryUpdate,
		CategoryID:       categoryID,
		ExpectedRevision: req.ExpectedRevision,
		ActorType:        actor.Type,
		ActorID:          actor.ID,
		Entrypoint:       actor.Entrypoint,
		Name:             trimmedName,
		Kind:             kind,
		SortOrder:        req.SortOrder,
		Reason:           reason,
		EvidenceRefs:     req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)

	var result CategoryWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[CategoryWriteResult](ctx, tx, ActionCategoryUpdate, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := loadCategorySnapshot(ctx, tx, categoryID)
		if err != nil {
			return err
		}
		if kind != "" && kind != before.Kind {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("不允许修改分类方向（当前 %s，请求 %s）", before.Kind, kind)).WithDetail("field", "kind")
		}
		if before.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", req.ExpectedRevision, before.Revision)).WithDetail("category_id", categoryID)
		}

		nextName := before.Name
		if trimmedName != "" {
			nextName = trimmedName
		}
		nextSort := before.SortOrder
		if req.SortOrder != nil {
			nextSort = *req.SortOrder
		}
		if nextName == before.Name && nextSort == before.SortOrder {
			return NewError(CodeInvalidArgument, false, "未修改任何分类属性").WithDetail("category_id", categoryID)
		}

		if strings.ToLower(nextName) != strings.ToLower(before.Name) || nextName != before.Name {
			var dup bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM category WHERE category_id != ? AND lower(trim(name)) = lower(?))`, categoryID, nextName).Scan(&dup); err != nil {
				return err
			}
			if dup {
				return NewError(CodeDuplicate, false, fmt.Sprintf("已存在同名分类: %s", nextName)).WithDetail("field", "name")
			}
		}

		// 1. Business write.
		if _, err := tx.ExecContext(ctx, `UPDATE category SET name = ?, sort_order = ? WHERE category_id = ?`, nextName, nextSort, categoryID); err != nil {
			return err
		}

		after := before
		after.Name = nextName
		after.SortOrder = nextSort
		after.Revision = before.Revision + 1

		// 2. Audit write.
		beforeHash := HashSnapshot(before)
		afterHash := HashSnapshot(after)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionCategoryUpdate,
			PermissionUsed:   "D",
			ResourceRefs:     []string{categoryID},
			EvidenceRefs:     req.EvidenceRefs,
			IdempotencyKey:   key,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       beforeHash,
			AfterHash:        afterHash,
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		// 3. Changelog write.
		changePayload := struct {
			Before CategorySnapshot `json:"before"`
			After  CategorySnapshot `json:"after"`
			Reason string           `json:"reason,omitempty"`
		}{Before: before, After: after, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "category", categoryID, "update", after.Revision, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = CategoryWriteResult{
			CategoryID:       categoryID,
			Status:           after.Status,
			Revision:         after.Revision,
			AuditID:          auditEntry.AuditID,
			BeforeHash:       auditEntry.BeforeHash,
			AfterHash:        auditEntry.AfterHash,
			PrevEventHash:    auditEntry.PrevEventHash,
			EventHash:        auditEntry.EventHash,
			ChangeID:         changeID,
			ChangeSeq:        changeSeq,
			OccurredAt:       nowStr,
			IdempotentReplay: false,
			Category:         after,
		}

		// 4. Durable idempotency receipt.
		return saveIdempotency(ctx, tx, ActionCategoryUpdate, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return CategoryWriteResult{}, MapError(err)
	}
	return result, nil
}

// ArchiveCategory transitions a custom active category to status="archived"
// without ever physically deleting it. System categories cannot be archived.
func (a *App) ArchiveCategory(ctx context.Context, categoryID string, req CategoryWriteRequest) (CategoryWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return CategoryWriteResult{}, err
	}
	categoryID = strings.TrimSpace(categoryID)
	if categoryID == "" {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, "category_id 必填").WithDetail("field", "category_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return CategoryWriteResult{}, err
	}
	if req.ExpectedRevision <= 0 {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, "归档分类必须提供正整数 expected_revision").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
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
		Action:           ActionCategoryArchive,
		CategoryID:       categoryID,
		ExpectedRevision: req.ExpectedRevision,
		ActorType:        actor.Type,
		ActorID:          actor.ID,
		Entrypoint:       actor.Entrypoint,
		Reason:           reason,
		EvidenceRefs:     req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)

	var result CategoryWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[CategoryWriteResult](ctx, tx, ActionCategoryArchive, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := loadCategorySnapshot(ctx, tx, categoryID)
		if err != nil {
			return err
		}
		if before.IsSystem {
			return NewError(CodePermissionDenied, false, "系统内置分类不可归档").WithDetail("category_id", categoryID)
		}
		if before.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", req.ExpectedRevision, before.Revision)).WithDetail("category_id", categoryID)
		}
		if before.Status == "archived" {
			return NewError(CodeInvalidArgument, false, "分类已处于归档状态").WithDetail("category_id", categoryID)
		}

		// 1. Business state change (never physical delete).
		if _, err := tx.ExecContext(ctx, `UPDATE category SET status = 'archived' WHERE category_id = ?`, categoryID); err != nil {
			return err
		}

		after := before
		after.Status = "archived"
		after.Revision = before.Revision + 1

		// 2. Audit write.
		beforeHash := HashSnapshot(before)
		afterHash := HashSnapshot(after)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionCategoryArchive,
			PermissionUsed:   "D",
			ResourceRefs:     []string{categoryID},
			EvidenceRefs:     req.EvidenceRefs,
			IdempotencyKey:   key,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       beforeHash,
			AfterHash:        afterHash,
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		// 3. Changelog write.
		changePayload := struct {
			Before CategorySnapshot `json:"before"`
			After  CategorySnapshot `json:"after"`
			Reason string           `json:"reason,omitempty"`
		}{Before: before, After: after, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "category", categoryID, "status_change", after.Revision, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = CategoryWriteResult{
			CategoryID:       categoryID,
			Status:           after.Status,
			Revision:         after.Revision,
			AuditID:          auditEntry.AuditID,
			BeforeHash:       auditEntry.BeforeHash,
			AfterHash:        auditEntry.AfterHash,
			PrevEventHash:    auditEntry.PrevEventHash,
			EventHash:        auditEntry.EventHash,
			ChangeID:         changeID,
			ChangeSeq:        changeSeq,
			OccurredAt:       nowStr,
			IdempotentReplay: false,
			Category:         after,
		}

		// 4. Durable idempotency receipt.
		return saveIdempotency(ctx, tx, ActionCategoryArchive, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return CategoryWriteResult{}, MapError(err)
	}
	return result, nil
}

// RestoreCategory transitions an archived category back to status="active".
func (a *App) RestoreCategory(ctx context.Context, categoryID string, req CategoryWriteRequest) (CategoryWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return CategoryWriteResult{}, err
	}
	categoryID = strings.TrimSpace(categoryID)
	if categoryID == "" {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, "category_id 必填").WithDetail("field", "category_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return CategoryWriteResult{}, err
	}
	if req.ExpectedRevision <= 0 {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, "恢复分类必须提供正整数 expected_revision").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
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
		Action:           ActionCategoryRestore,
		CategoryID:       categoryID,
		ExpectedRevision: req.ExpectedRevision,
		ActorType:        actor.Type,
		ActorID:          actor.ID,
		Entrypoint:       actor.Entrypoint,
		Reason:           reason,
		EvidenceRefs:     req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)

	var result CategoryWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[CategoryWriteResult](ctx, tx, ActionCategoryRestore, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := loadCategorySnapshot(ctx, tx, categoryID)
		if err != nil {
			return err
		}
		if before.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", req.ExpectedRevision, before.Revision)).WithDetail("category_id", categoryID)
		}
		if before.Status == "active" {
			return NewError(CodeInvalidArgument, false, "分类已处于启用状态").WithDetail("category_id", categoryID)
		}

		// 1. Business state change.
		if _, err := tx.ExecContext(ctx, `UPDATE category SET status = 'active' WHERE category_id = ?`, categoryID); err != nil {
			return err
		}

		after := before
		after.Status = "active"
		after.Revision = before.Revision + 1

		// 2. Audit write.
		beforeHash := HashSnapshot(before)
		afterHash := HashSnapshot(after)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionCategoryRestore,
			PermissionUsed:   "D",
			ResourceRefs:     []string{categoryID},
			EvidenceRefs:     req.EvidenceRefs,
			IdempotencyKey:   key,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       beforeHash,
			AfterHash:        afterHash,
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		// 3. Changelog write.
		changePayload := struct {
			Before CategorySnapshot `json:"before"`
			After  CategorySnapshot `json:"after"`
			Reason string           `json:"reason,omitempty"`
		}{Before: before, After: after, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "category", categoryID, "status_change", after.Revision, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = CategoryWriteResult{
			CategoryID:       categoryID,
			Status:           after.Status,
			Revision:         after.Revision,
			AuditID:          auditEntry.AuditID,
			BeforeHash:       auditEntry.BeforeHash,
			AfterHash:        auditEntry.AfterHash,
			PrevEventHash:    auditEntry.PrevEventHash,
			EventHash:        auditEntry.EventHash,
			ChangeID:         changeID,
			ChangeSeq:        changeSeq,
			OccurredAt:       nowStr,
			IdempotentReplay: false,
			Category:         after,
		}

		// 4. Durable idempotency receipt.
		return saveIdempotency(ctx, tx, ActionCategoryRestore, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return CategoryWriteResult{}, MapError(err)
	}
	return result, nil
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
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return CategoryWriteResult{}, err
	}
	if req.ExpectedRevision <= 0 {
		return CategoryWriteResult{}, NewError(CodeInvalidArgument, false, "合并分类必须提供正整数 expected_revision").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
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
		Action:           ActionCategoryMerge,
		SourceCategoryID: sourceCategoryID,
		TargetCategoryID: targetCategoryID,
		ExpectedRevision: req.ExpectedRevision,
		ActorType:        actor.Type,
		ActorID:          actor.ID,
		Entrypoint:       actor.Entrypoint,
		Reason:           reason,
		EvidenceRefs:     req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	traceID := actor.TraceID
	if traceID == "" {
		traceID = "trace_" + model.NewRequestID()
	}

	var result CategoryWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[CategoryWriteResult](ctx, tx, ActionCategoryMerge, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		sourceBefore, err := loadCategorySnapshot(ctx, tx, sourceCategoryID)
		if err != nil {
			return err
		}
		targetSnap, err := loadCategorySnapshot(ctx, tx, targetCategoryID)
		if err != nil {
			return err
		}
		if targetSnap.Status != "active" {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("目标分类未启用: %s", targetCategoryID)).WithDetail("target_category_id", targetCategoryID)
		}
		if sourceBefore.Kind != targetSnap.Kind {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("仅支持同方向分类合并（%s ≠ %s）", sourceBefore.Kind, targetSnap.Kind)).WithDetail("target_category_id", targetCategoryID)
		}
		if sourceBefore.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", req.ExpectedRevision, sourceBefore.Revision)).WithDetail("category_id", sourceCategoryID)
		}

		// Collect all non-voided entry IDs belonging to sourceCategoryID before mutating.
		rows, err := tx.QueryContext(ctx, `
			SELECT entry_id
			FROM ledger_entries
			WHERE category_id = ? AND status != 'voided'
			ORDER BY occurred_at_epoch_ms ASC, entry_id ASC`,
			sourceCategoryID,
		)
		if err != nil {
			return err
		}
		var entryIDs []string
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return err
			}
			entryIDs = append(entryIDs, id)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()

		migratedCount := 0
		migratedConfirmedCount := 0
		for idx, entryID := range entryIDs {
			before, err := loadEntrySnapshot(ctx, tx, entryID)
			if err != nil {
				return err
			}
			t, err := time.Parse(time.RFC3339Nano, before.OccurredAt)
			if err != nil {
				return err
			}
			epochMS := t.UnixMilli()

			after := before
			tgt := targetCategoryID
			after.CategoryID = &tgt
			after.Revision = before.Revision + 1
			after.UpdatedAt = &nowStr
			me := after.toModelEntry(epochMS)
			after.DedupeKey = store.DedupeKey(after.SourceID, me)
			me.DedupeKey = after.DedupeKey
			matchFP := store.MatchFingerprint(me)

			// 1a. Business update on entry + metadata + review_queue.
			if _, err := tx.ExecContext(ctx, `
				UPDATE ledger_entries
				SET category_id = ?, dedupe_key = ?, match_fingerprint = ?
				WHERE entry_id = ?`,
				targetCategoryID, after.DedupeKey, matchFP, entryID,
			); err != nil {
				return err
			}
			res, err := tx.ExecContext(ctx, `
				UPDATE ledger_entry_metadata
				SET revision = revision + 1, updated_at = ?
				WHERE entry_id = ? AND revision = ?`,
				nowStr, entryID, before.Revision,
			)
			if err != nil {
				return err
			}
			if n, err := res.RowsAffected(); err != nil {
				return err
			} else if n != 1 {
				return NewError(CodeRevisionConflict, false, fmt.Sprintf("合并迁移账目 %s 时发生并发版本冲突", entryID)).WithDetail("entry_id", entryID)
			}
			if _, err := tx.ExecContext(ctx, `
				UPDATE review_queue
				SET revision = ?, updated_at = ?
				WHERE draft_id = ? AND status IN ('pending','approved')`,
				after.Revision, nowStr, entryID,
			); err != nil {
				return err
			}

			// 1b. Per-entry hash-chained audit write (confirmed entries record permission_used="C").
			perm := "D"
			if before.Status == "confirmed" {
				perm = "C"
				migratedConfirmedCount++
			}
			migratedCount++

			entryEvidence := append([]string{before.LineageID}, req.EvidenceRefs...)
			entryAuditKey := fmt.Sprintf("%s#merge:%d:%s", key, idx, entryID)
			entryAudit, err := a.auditWriter.Append(ctx, tx, AuditRecord{
				TraceID:          traceID,
				ActorID:          actor.ID,
				ActorType:        actor.Type,
				Entrypoint:       actor.Entrypoint,
				Action:           ActionEntryEdit,
				PermissionUsed:   perm,
				ResourceRefs:     []string{entryID, sourceCategoryID, targetCategoryID},
				EvidenceRefs:     entryEvidence,
				IdempotencyKey:   entryAuditKey,
				ExpectedRevision: before.Revision,
				BeforeHash:       HashSnapshot(before),
				AfterHash:        HashSnapshot(after),
				OccurredAt:       nowStr,
			})
			if err != nil {
				return err
			}

			// 1c. Per-entry changelog write.
			entryChangePayload := struct {
				Before           EntrySnapshot `json:"before"`
				After            EntrySnapshot `json:"after"`
				SourceCategoryID string        `json:"source_category_id"`
				TargetCategoryID string        `json:"target_category_id"`
				Reason           string        `json:"reason,omitempty"`
			}{
				Before:           before,
				After:            after,
				SourceCategoryID: sourceCategoryID,
				TargetCategoryID: targetCategoryID,
				Reason:           reason,
			}
			if _, _, err := appendChangelog(ctx, tx, "ledger_entry", entryID, "update", after.Revision, entryChangePayload, entryAudit.AuditID, key, actor, nowStr); err != nil {
				return err
			}
		}

		// 2. Archive source category if non-system and active.
		archived := false
		sourceAfter := sourceBefore
		if !sourceBefore.IsSystem && sourceBefore.Status == "active" {
			if _, err := tx.ExecContext(ctx, `UPDATE category SET status = 'archived' WHERE category_id = ?`, sourceCategoryID); err != nil {
				return err
			}
			sourceAfter.Status = "archived"
			archived = true
		}
		sourceAfter.Revision = sourceBefore.Revision + 1
		sourceAfter.EntryCount = 0
		sourceAfter.ConfirmedEntryCount = 0
		sourceAfter.ConfirmedTotalMinor = 0

		// 3. Category-level audit write.
		catPerm := "D"
		if migratedConfirmedCount > 0 {
			catPerm = "C"
		}
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          traceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionCategoryMerge,
			PermissionUsed:   catPerm,
			ResourceRefs:     []string{sourceCategoryID, targetCategoryID},
			EvidenceRefs:     req.EvidenceRefs,
			IdempotencyKey:   key,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       HashSnapshot(sourceBefore),
			AfterHash:        HashSnapshot(sourceAfter),
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		// 4. Category-level changelog write.
		catOp := "update"
		if archived {
			catOp = "status_change"
		}
		catChangePayload := struct {
			Before                 CategorySnapshot `json:"before"`
			After                  CategorySnapshot `json:"after"`
			TargetCategoryID       string           `json:"target_category_id"`
			MigratedEntryCount     int              `json:"migrated_entry_count"`
			MigratedConfirmedCount int              `json:"migrated_confirmed_count"`
			Reason                 string           `json:"reason,omitempty"`
		}{
			Before:                 sourceBefore,
			After:                  sourceAfter,
			TargetCategoryID:       targetCategoryID,
			MigratedEntryCount:     migratedCount,
			MigratedConfirmedCount: migratedConfirmedCount,
			Reason:                 reason,
		}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "category", sourceCategoryID, catOp, sourceAfter.Revision, catChangePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = CategoryWriteResult{
			CategoryID:             sourceCategoryID,
			Status:                 sourceAfter.Status,
			Revision:               sourceAfter.Revision,
			AuditID:                auditEntry.AuditID,
			BeforeHash:             auditEntry.BeforeHash,
			AfterHash:              auditEntry.AfterHash,
			PrevEventHash:          auditEntry.PrevEventHash,
			EventHash:              auditEntry.EventHash,
			ChangeID:               changeID,
			ChangeSeq:              changeSeq,
			OccurredAt:             nowStr,
			IdempotentReplay:       false,
			Category:               sourceAfter,
			TargetCategoryID:       targetCategoryID,
			MigratedEntryCount:     migratedCount,
			MigratedConfirmedCount: migratedConfirmedCount,
		}

		// 5. Durable idempotency receipt.
		return saveIdempotency(ctx, tx, ActionCategoryMerge, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return CategoryWriteResult{}, MapError(err)
	}
	return result, nil
}

// ReorderCategories atomically updates sort_order for a batch of categories in
// a single SQLite transaction with per-item expected_revision checks, linked
// audit_events, changelog entries, and idempotency protection.
func (a *App) ReorderCategories(ctx context.Context, req CategoryReorderRequest) ([]CategoryWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return nil, err
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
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
		cleaned[i] = CategoryReorderItem{
			CategoryID:       id,
			ExpectedRevision: item.ExpectedRevision,
			SortOrder:        item.SortOrder,
		}
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return nil, err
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
		Action:       ActionCategoryReorder,
		Items:        cleaned,
		ActorType:    actor.Type,
		ActorID:      actor.ID,
		Entrypoint:   actor.Entrypoint,
		Reason:       reason,
		EvidenceRefs: req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	traceID := actor.TraceID
	if traceID == "" {
		traceID = "trace_" + model.NewRequestID()
	}

	var results []CategoryWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[[]CategoryWriteResult](ctx, tx, ActionCategoryReorder, key, inputHash); err != nil {
			return err
		} else if hit {
			for i := range saved {
				saved[i].IdempotentReplay = true
			}
			results = saved
			return nil
		}

		batch := make([]CategoryWriteResult, 0, len(cleaned))
		for idx, item := range cleaned {
			before, err := loadCategorySnapshot(ctx, tx, item.CategoryID)
			if err != nil {
				return err
			}
			if before.Revision != item.ExpectedRevision {
				return NewError(CodeRevisionConflict, false, fmt.Sprintf("分类 %s 版本冲突：期望 revision=%d，当前 revision=%d", item.CategoryID, item.ExpectedRevision, before.Revision)).WithDetail("category_id", item.CategoryID)
			}

			// 1. Business update.
			if _, err := tx.ExecContext(ctx, `UPDATE category SET sort_order = ? WHERE category_id = ?`, item.SortOrder, item.CategoryID); err != nil {
				return err
			}

			after := before
			after.SortOrder = item.SortOrder
			after.Revision = before.Revision + 1

			// 2. Per-item hash-chained audit write.
			auditKey := key
			if len(cleaned) > 1 {
				auditKey = fmt.Sprintf("%s#%d:%s", key, idx, item.CategoryID)
			}
			auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
				TraceID:          traceID,
				ActorID:          actor.ID,
				ActorType:        actor.Type,
				Entrypoint:       actor.Entrypoint,
				Action:           ActionCategoryReorder,
				PermissionUsed:   "D",
				ResourceRefs:     []string{item.CategoryID},
				EvidenceRefs:     req.EvidenceRefs,
				IdempotencyKey:   auditKey,
				ExpectedRevision: item.ExpectedRevision,
				BeforeHash:       HashSnapshot(before),
				AfterHash:        HashSnapshot(after),
				OccurredAt:       nowStr,
			})
			if err != nil {
				return err
			}

			// 3. Per-item changelog write.
			changePayload := struct {
				Before CategorySnapshot `json:"before"`
				After  CategorySnapshot `json:"after"`
				Reason string           `json:"reason,omitempty"`
			}{Before: before, After: after, Reason: reason}
			changeID, changeSeq, err := appendChangelog(ctx, tx, "category", item.CategoryID, "update", after.Revision, changePayload, auditEntry.AuditID, key, actor, nowStr)
			if err != nil {
				return err
			}

			batch = append(batch, CategoryWriteResult{
				CategoryID:       item.CategoryID,
				Status:           after.Status,
				Revision:         after.Revision,
				AuditID:          auditEntry.AuditID,
				BeforeHash:       auditEntry.BeforeHash,
				AfterHash:        auditEntry.AfterHash,
				PrevEventHash:    auditEntry.PrevEventHash,
				EventHash:        auditEntry.EventHash,
				ChangeID:         changeID,
				ChangeSeq:        changeSeq,
				OccurredAt:       nowStr,
				IdempotentReplay: false,
				Category:         after,
			})
		}

		results = batch
		// 4. Durable batch idempotency receipt.
		return saveIdempotency(ctx, tx, ActionCategoryReorder, key, actor, inputHash, results, nowStr)
	})
	if err != nil {
		return nil, MapError(err)
	}
	return results, nil
}
