package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

const (
	ActionClassificationRuleCreate = "rule.create"
	ActionClassificationRuleUpdate = "rule.update"
	ActionClassificationRuleApply  = "rule.apply"

	rulePreviewSampleLimit = 8
)

// ClassificationRuleSnapshot is the persisted state of a classification rule
// enriched with its target category display metadata.
type ClassificationRuleSnapshot struct {
	RuleID         string `json:"rule_id"`
	MatcherType    string `json:"matcher_type"`
	MatcherValue   string `json:"matcher_value"`
	CategoryID     string `json:"category_id"`
	CategoryName   string `json:"category_name"`
	CategoryKind   string `json:"category_kind"`
	Priority       int    `json:"priority"`
	Enabled        bool   `json:"enabled"`
	ConfirmedCount int    `json:"confirmed_count"`
	CreatedBy      string `json:"created_by"`
	Revision       int    `json:"revision"`
	CreatedAt      string `json:"created_at"`
	UpdatedAt      string `json:"updated_at"`
}

func (s ClassificationRuleSnapshot) toStoreRecord() store.ClassificationRuleRecord {
	return store.ClassificationRuleRecord{
		RuleID:         s.RuleID,
		MatcherType:    s.MatcherType,
		MatcherValue:   s.MatcherValue,
		CategoryID:     s.CategoryID,
		Priority:       s.Priority,
		Enabled:        s.Enabled,
		ConfirmedCount: s.ConfirmedCount,
		CreatedBy:      s.CreatedBy,
		Revision:       s.Revision,
		CreatedAt:      s.CreatedAt,
		UpdatedAt:      s.UpdatedAt,
	}
}

// ListClassificationRulesQuery filters persisted classification rules.
type ListClassificationRulesQuery struct {
	IncludeDisabled bool   `json:"include_disabled,omitempty"`
	MatcherType     string `json:"matcher_type,omitempty"`
	CategoryID      string `json:"category_id,omitempty"`
	Limit           int    `json:"limit,omitempty"`
}

// ListClassificationRulesPayload is returned by App.ListClassificationRules.
type ListClassificationRulesPayload struct {
	Items []ClassificationRuleSnapshot `json:"items"`
	Total int                          `json:"total"`
}

// ClassificationRuleWriteRequest carries idempotency, optimistic concurrency,
// actor metadata, and rule fields for CreateClassificationRule and UpdateClassificationRule.
type ClassificationRuleWriteRequest struct {
	IdempotencyKey   string   `json:"idempotency_key"`
	ExpectedRevision int      `json:"expected_revision,omitempty"`
	ActorType        string   `json:"actor_type,omitempty"`
	ActorID          string   `json:"actor_id,omitempty"`
	Entrypoint       string   `json:"entrypoint,omitempty"`
	TraceID          string   `json:"trace_id,omitempty"`
	Reason           string   `json:"reason,omitempty"`
	EvidenceRefs     []string `json:"evidence_refs,omitempty"`

	MatcherType  string `json:"matcher_type,omitempty"`
	MatcherValue string `json:"matcher_value,omitempty"`
	CategoryID   string `json:"category_id,omitempty"`
	Priority     *int   `json:"priority,omitempty"`
	Enabled      *bool  `json:"enabled,omitempty"`
	CreatedBy    string `json:"created_by,omitempty"`
}

// ClassificationRuleWriteResult is the durable receipt returned by rule write operations.
type ClassificationRuleWriteResult struct {
	RuleID           string                     `json:"rule_id"`
	Revision         int                        `json:"revision"`
	AuditID          string                     `json:"audit_id"`
	BeforeHash       string                     `json:"before_hash,omitempty"`
	AfterHash        string                     `json:"after_hash"`
	PrevEventHash    string                     `json:"prev_event_hash,omitempty"`
	EventHash        string                     `json:"event_hash"`
	ChangeID         string                     `json:"change_id"`
	ChangeSeq        int64                      `json:"change_seq"`
	OccurredAt       string                     `json:"occurred_at"`
	IdempotentReplay bool                       `json:"idempotent_replay"`
	Rule             ClassificationRuleSnapshot `json:"rule"`
}

// ClassificationRulePreviewRequest specifies an existing rule_id or a draft rule to dry-run.
type ClassificationRulePreviewRequest struct {
	RuleID       string `json:"rule_id,omitempty"`
	MatcherType  string `json:"matcher_type,omitempty"`
	MatcherValue string `json:"matcher_value,omitempty"`
	CategoryID   string `json:"category_id,omitempty"`
	Priority     *int   `json:"priority,omitempty"`
}

// ClassificationRulePreviewSample summarizes one matched ledger entry (capped at 8).
type ClassificationRulePreviewSample struct {
	EntryID             string   `json:"entry_id"`
	BusinessDate        string   `json:"business_date"`
	MerchantName        string   `json:"merchant_name"`
	SourceID            string   `json:"source_id"`
	AmountMinor         int64    `json:"amount_minor"`
	Currency            string   `json:"currency"`
	Direction           string   `json:"direction"`
	Status              string   `json:"status"`
	CurrentCategoryID   *string  `json:"current_category_id"`
	CurrentCategoryName string   `json:"current_category_name"`
	TargetCategoryID    string   `json:"target_category_id"`
	WillRewrite         bool     `json:"will_rewrite"`
	Conflict            bool     `json:"conflict"`
	ConflictRuleIDs     []string `json:"conflict_rule_ids,omitempty"`
}

// ClassificationRuleConflictPeer identifies an enabled rule competing in the same tier.
type ClassificationRuleConflictPeer struct {
	RuleID       string `json:"rule_id"`
	MatcherType  string `json:"matcher_type"`
	MatcherValue string `json:"matcher_value"`
	CategoryID   string `json:"category_id"`
	CategoryName string `json:"category_name"`
	Priority     int    `json:"priority"`
}

// ClassificationRulePreviewResult reports dry-run match counts, pending rewrites,
// competing enabled rules, and up to 8 sample rows without mutating SQLite.
type ClassificationRulePreviewResult struct {
	RuleID             string                            `json:"rule_id,omitempty"`
	MatcherType        string                            `json:"matcher_type"`
	MatcherValue       string                            `json:"matcher_value"`
	CategoryID         string                            `json:"category_id"`
	CategoryName       string                            `json:"category_name"`
	Priority           int                               `json:"priority"`
	MatchedTotal       int                               `json:"matched_total"`
	PendingRewrite     int                               `json:"pending_rewrite"`
	ConflictEntryCount int                               `json:"conflict_entry_count"`
	ConflictRules      []ClassificationRuleConflictPeer  `json:"conflict_rules"`
	Samples            []ClassificationRulePreviewSample `json:"samples"`
}

// ClassificationRuleApplyRequest carries idempotency and actor context for ApplyClassificationRule.
type ClassificationRuleApplyRequest struct {
	IdempotencyKey   string   `json:"idempotency_key"`
	ExpectedRevision int      `json:"expected_revision,omitempty"`
	ActorType        string   `json:"actor_type,omitempty"`
	ActorID          string   `json:"actor_id,omitempty"`
	Entrypoint       string   `json:"entrypoint,omitempty"`
	TraceID          string   `json:"trace_id,omitempty"`
	Reason           string   `json:"reason,omitempty"`
	EvidenceRefs     []string `json:"evidence_refs,omitempty"`
}

// ClassificationRuleApplyResult is the durable receipt of applying a classification rule
// to eligible pending or uncategorized ledger entries inside one transaction.
type ClassificationRuleApplyResult struct {
	RuleID           string                     `json:"rule_id"`
	CategoryID       string                     `json:"category_id"`
	UpdatedCount     int                        `json:"updated_count"`
	SkippedConflict  int                        `json:"skipped_conflict"`
	UpdatedEntryIDs  []string                   `json:"updated_entry_ids"`
	ConflictEntryIDs []string                   `json:"conflict_entry_ids"`
	AuditIDs         []string                   `json:"audit_ids"`
	ChangeIDs        []string                   `json:"change_ids"`
	ConfirmedCount   int                        `json:"confirmed_count"`
	OccurredAt       string                     `json:"occurred_at"`
	IdempotentReplay bool                       `json:"idempotent_replay"`
	Rule             ClassificationRuleSnapshot `json:"rule"`
}

func loadActiveCategoryMeta(ctx context.Context, tx *sql.Tx, categoryID string) (string, string, error) {
	var name, kind, status string
	err := tx.QueryRowContext(ctx, `
		SELECT name, kind, status
		FROM category
		WHERE category_id = ?`, categoryID,
	).Scan(&name, &kind, &status)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", NewError(CodeNotFound, false, fmt.Sprintf("找不到分类 %s", categoryID)).WithDetail("category_id", categoryID)
	}
	if err != nil {
		return "", "", err
	}
	if status != "active" {
		return "", "", NewError(CodeInvalidArgument, false, fmt.Sprintf("分类 %s 已归档，不可用于归类规则", categoryID)).WithDetail("category_id", categoryID)
	}
	return name, kind, nil
}

func loadClassificationRuleSnapshot(ctx context.Context, tx *sql.Tx, ruleID string) (ClassificationRuleSnapshot, error) {
	var s ClassificationRuleSnapshot
	var enabled int
	var catName, catKind sql.NullString
	err := tx.QueryRowContext(ctx, `
		SELECT r.rule_id, r.matcher_type, r.matcher_value, r.category_id,
		       COALESCE(c.name, r.category_id), COALESCE(c.kind, 'expense'),
		       r.priority, r.enabled, r.confirmed_count, r.created_by, r.revision, r.created_at, r.updated_at
		FROM classification_rule r
		LEFT JOIN category c ON c.category_id = r.category_id
		WHERE r.rule_id = ?`, ruleID,
	).Scan(
		&s.RuleID, &s.MatcherType, &s.MatcherValue, &s.CategoryID,
		&catName, &catKind,
		&s.Priority, &enabled, &s.ConfirmedCount, &s.CreatedBy, &s.Revision, &s.CreatedAt, &s.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return ClassificationRuleSnapshot{}, NewError(CodeNotFound, false, fmt.Sprintf("找不到归类规则 %s", ruleID)).WithDetail("rule_id", ruleID)
	}
	if err != nil {
		return ClassificationRuleSnapshot{}, err
	}
	s.Enabled = enabled != 0
	if catName.Valid {
		s.CategoryName = catName.String
	}
	if catKind.Valid {
		s.CategoryKind = catKind.String
	}
	return s, nil
}

func loadClassificationRuleSnapshots(ctx context.Context, tx *sql.Tx, includeDisabled bool) ([]ClassificationRuleSnapshot, error) {
	query := `
		SELECT r.rule_id, r.matcher_type, r.matcher_value, r.category_id,
		       COALESCE(c.name, r.category_id), COALESCE(c.kind, 'expense'),
		       r.priority, r.enabled, r.confirmed_count, r.created_by, r.revision, r.created_at, r.updated_at
		FROM classification_rule r
		LEFT JOIN category c ON c.category_id = r.category_id`
	if !includeDisabled {
		query += ` WHERE r.enabled = 1`
	}
	query += `
		ORDER BY r.enabled DESC, r.priority ASC,
		         CASE r.matcher_type WHEN 'merchant_exact' THEN 0 WHEN 'source_exact' THEN 1 ELSE 2 END ASC,
		         r.created_at ASC, r.rule_id ASC`
	rows, err := tx.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []ClassificationRuleSnapshot{}
	for rows.Next() {
		var s ClassificationRuleSnapshot
		var enabled int
		if err := rows.Scan(
			&s.RuleID, &s.MatcherType, &s.MatcherValue, &s.CategoryID,
			&s.CategoryName, &s.CategoryKind,
			&s.Priority, &enabled, &s.ConfirmedCount, &s.CreatedBy, &s.Revision, &s.CreatedAt, &s.UpdatedAt,
		); err != nil {
			return nil, err
		}
		s.Enabled = enabled != 0
		out = append(out, s)
	}
	return out, rows.Err()
}

func isUncategorizedID(catID *string) bool {
	if catID == nil {
		return true
	}
	v := strings.TrimSpace(*catID)
	return v == "" || v == "uncategorized"
}

func rulesPotentiallyOverlap(a, b store.ClassificationRuleRecord) bool {
	if a.MatcherType != b.MatcherType {
		return false
	}
	va := strings.ToLower(store.NormalizeClassificationMatcherValue(a.MatcherType, a.MatcherValue))
	vb := strings.ToLower(store.NormalizeClassificationMatcherValue(b.MatcherType, b.MatcherValue))
	if va == "" || vb == "" {
		return false
	}
	switch a.MatcherType {
	case store.MatcherMerchantExact, store.MatcherSourceExact:
		return va == vb
	case store.MatcherMerchantContains:
		return strings.Contains(va, vb) || strings.Contains(vb, va)
	default:
		return false
	}
}

// ListClassificationRules lists persisted classification rules filtered optionally by
// enabled flag, matcher_type, and category_id.
func (a *App) ListClassificationRules(ctx context.Context, q ListClassificationRulesQuery) (ListClassificationRulesPayload, error) {
	if err := a.requireStore(); err != nil {
		return ListClassificationRulesPayload{}, err
	}
	matcherType := strings.TrimSpace(q.MatcherType)
	if matcherType != "" && matcherType != "all" && !store.ValidClassificationMatcherType(matcherType) {
		return ListClassificationRulesPayload{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的匹配类型 matcher_type: %q", q.MatcherType)).WithDetail("field", "matcher_type")
	}
	categoryID := strings.TrimSpace(q.CategoryID)
	limit, err := normalizeListLimit(q.Limit)
	if err != nil {
		return ListClassificationRulesPayload{}, err
	}

	var conds []string
	var args []any
	if !q.IncludeDisabled {
		conds = append(conds, "r.enabled = 1")
	}
	if matcherType != "" && matcherType != "all" {
		conds = append(conds, "r.matcher_type = ?")
		args = append(args, matcherType)
	}
	if categoryID != "" {
		conds = append(conds, "r.category_id = ?")
		args = append(args, categoryID)
	}
	whereClause := ""
	if len(conds) > 0 {
		whereClause = " WHERE " + strings.Join(conds, " AND ")
	}

	out := ListClassificationRulesPayload{Items: []ClassificationRuleSnapshot{}}
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		querySQL := `
			SELECT r.rule_id, r.matcher_type, r.matcher_value, r.category_id,
			       COALESCE(c.name, r.category_id), COALESCE(c.kind, 'expense'),
			       r.priority, r.enabled, r.confirmed_count, r.created_by, r.revision, r.created_at, r.updated_at
			FROM classification_rule r
			LEFT JOIN category c ON c.category_id = r.category_id` + whereClause + `
			ORDER BY r.enabled DESC, r.priority ASC,
			         CASE r.matcher_type WHEN 'merchant_exact' THEN 0 WHEN 'source_exact' THEN 1 ELSE 2 END ASC,
			         r.created_at ASC, r.rule_id ASC
			LIMIT ?`
		argsWithLimit := append(append([]any{}, args...), limit)
		rows, err := tx.QueryContext(ctx, querySQL, argsWithLimit...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var s ClassificationRuleSnapshot
			var enabled int
			if err := rows.Scan(
				&s.RuleID, &s.MatcherType, &s.MatcherValue, &s.CategoryID,
				&s.CategoryName, &s.CategoryKind,
				&s.Priority, &enabled, &s.ConfirmedCount, &s.CreatedBy, &s.Revision, &s.CreatedAt, &s.UpdatedAt,
			); err != nil {
				return err
			}
			s.Enabled = enabled != 0
			out.Items = append(out.Items, s)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		countSQL := `SELECT COUNT(*) FROM classification_rule r` + whereClause
		if err := tx.QueryRowContext(ctx, countSQL, args...).Scan(&out.Total); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return ListClassificationRulesPayload{}, MapError(err)
	}
	return out, nil
}

// CreateClassificationRule validates and persists a new classification rule with
// idempotency, hash-chained audit event, and immutable changelog in one transaction.
func (a *App) CreateClassificationRule(ctx context.Context, req ClassificationRuleWriteRequest) (ClassificationRuleWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return ClassificationRuleWriteResult{}, err
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return ClassificationRuleWriteResult{}, err
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return ClassificationRuleWriteResult{}, err
	}
	matcherType := strings.TrimSpace(req.MatcherType)
	if !store.ValidClassificationMatcherType(matcherType) {
		return ClassificationRuleWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的匹配类型 matcher_type: %q", req.MatcherType)).WithDetail("field", "matcher_type")
	}
	matcherValue := store.NormalizeClassificationMatcherValue(matcherType, req.MatcherValue)
	if matcherValue == "" {
		return ClassificationRuleWriteResult{}, NewError(CodeInvalidArgument, false, "matcher_value 不能为空").WithDetail("field", "matcher_value")
	}
	categoryID := strings.TrimSpace(req.CategoryID)
	if categoryID == "" {
		return ClassificationRuleWriteResult{}, NewError(CodeInvalidArgument, false, "category_id 必填").WithDetail("field", "category_id")
	}
	priority := 100
	if req.Priority != nil {
		if *req.Priority < 0 {
			return ClassificationRuleWriteResult{}, NewError(CodeInvalidArgument, false, "priority 不能为负数").WithDetail("field", "priority")
		}
		priority = *req.Priority
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	createdBy := strings.TrimSpace(req.CreatedBy)
	if createdBy == "" {
		createdBy = "user"
	}
	if !store.ValidClassificationRuleCreator(createdBy) {
		return ClassificationRuleWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的 created_by: %q", req.CreatedBy)).WithDetail("field", "created_by")
	}
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action       string   `json:"action"`
		ActorType    string   `json:"actor_type"`
		ActorID      string   `json:"actor_id"`
		Entrypoint   string   `json:"entrypoint"`
		MatcherType  string   `json:"matcher_type"`
		MatcherValue string   `json:"matcher_value"`
		CategoryID   string   `json:"category_id"`
		Priority     int      `json:"priority"`
		Enabled      bool     `json:"enabled"`
		CreatedBy    string   `json:"created_by"`
		Reason       string   `json:"reason"`
		EvidenceRefs []string `json:"evidence_refs"`
	}{
		Action:       ActionClassificationRuleCreate,
		ActorType:    actor.Type,
		ActorID:      actor.ID,
		Entrypoint:   actor.Entrypoint,
		MatcherType:  matcherType,
		MatcherValue: matcherValue,
		CategoryID:   categoryID,
		Priority:     priority,
		Enabled:      enabled,
		CreatedBy:    createdBy,
		Reason:       reason,
		EvidenceRefs: req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var result ClassificationRuleWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[ClassificationRuleWriteResult](ctx, tx, ActionClassificationRuleCreate, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		catName, catKind, err := loadActiveCategoryMeta(ctx, tx, categoryID)
		if err != nil {
			return err
		}

		ruleID := "rule_" + model.NewRequestID()
		enabledInt := 0
		if enabled {
			enabledInt = 1
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO classification_rule(
				rule_id, matcher_type, matcher_value, category_id, priority, enabled, confirmed_count, created_by, revision, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 1, ?, ?)`,
			ruleID, matcherType, matcherValue, categoryID, priority, enabledInt, createdBy, nowStr, nowStr,
		); err != nil {
			return err
		}

		snap := ClassificationRuleSnapshot{
			RuleID:         ruleID,
			MatcherType:    matcherType,
			MatcherValue:   matcherValue,
			CategoryID:     categoryID,
			CategoryName:   catName,
			CategoryKind:   catKind,
			Priority:       priority,
			Enabled:        enabled,
			ConfirmedCount: 0,
			CreatedBy:      createdBy,
			Revision:       1,
			CreatedAt:      nowStr,
			UpdatedAt:      nowStr,
		}

		afterHash := HashSnapshot(snap)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionClassificationRuleCreate,
			PermissionUsed: "D",
			ResourceRefs:   []string{ruleID},
			EvidenceRefs:   req.EvidenceRefs,
			IdempotencyKey: key,
			BeforeHash:     "",
			AfterHash:      afterHash,
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}

		changePayload := struct {
			After  ClassificationRuleSnapshot `json:"after"`
			Reason string                     `json:"reason,omitempty"`
		}{After: snap, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "classification_rule", ruleID, "create", 1, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = ClassificationRuleWriteResult{
			RuleID:           ruleID,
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
			Rule:             snap,
		}

		return saveIdempotency(ctx, tx, ActionClassificationRuleCreate, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return ClassificationRuleWriteResult{}, MapError(err)
	}
	return result, nil
}

// UpdateClassificationRule updates mutable fields of a classification rule using
// optimistic revision locking, audit chain, and changelog in one transaction.
func (a *App) UpdateClassificationRule(ctx context.Context, ruleID string, req ClassificationRuleWriteRequest) (ClassificationRuleWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return ClassificationRuleWriteResult{}, err
	}
	ruleID = strings.TrimSpace(ruleID)
	if ruleID == "" {
		return ClassificationRuleWriteResult{}, NewError(CodeInvalidArgument, false, "rule_id 必填").WithDetail("field", "rule_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return ClassificationRuleWriteResult{}, err
	}
	if req.ExpectedRevision <= 0 {
		return ClassificationRuleWriteResult{}, NewError(CodeInvalidArgument, false, "更新归类规则必须提供正整数 expected_revision").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return ClassificationRuleWriteResult{}, err
	}

	matcherType := strings.TrimSpace(req.MatcherType)
	if matcherType != "" && !store.ValidClassificationMatcherType(matcherType) {
		return ClassificationRuleWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的匹配类型 matcher_type: %q", req.MatcherType)).WithDetail("field", "matcher_type")
	}
	if req.Priority != nil && *req.Priority < 0 {
		return ClassificationRuleWriteResult{}, NewError(CodeInvalidArgument, false, "priority 不能为负数").WithDetail("field", "priority")
	}
	categoryID := strings.TrimSpace(req.CategoryID)
	if req.MatcherValue != "" && strings.TrimSpace(req.MatcherValue) == "" {
		return ClassificationRuleWriteResult{}, NewError(CodeInvalidArgument, false, "matcher_value 不能为空").WithDetail("field", "matcher_value")
	}
	if matcherType == "" && req.MatcherValue == "" && categoryID == "" && req.Priority == nil && req.Enabled == nil {
		return ClassificationRuleWriteResult{}, NewError(CodeInvalidArgument, false, "至少提供一个待修改字段").WithDetail("field", "matcher_value")
	}
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		RuleID           string   `json:"rule_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		MatcherType      string   `json:"matcher_type"`
		MatcherValue     string   `json:"matcher_value"`
		CategoryID       string   `json:"category_id"`
		Priority         *int     `json:"priority"`
		Enabled          *bool    `json:"enabled"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{
		Action:           ActionClassificationRuleUpdate,
		RuleID:           ruleID,
		ExpectedRevision: req.ExpectedRevision,
		ActorType:        actor.Type,
		ActorID:          actor.ID,
		Entrypoint:       actor.Entrypoint,
		MatcherType:      matcherType,
		MatcherValue:     req.MatcherValue,
		CategoryID:       categoryID,
		Priority:         req.Priority,
		Enabled:          req.Enabled,
		Reason:           reason,
		EvidenceRefs:     req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var result ClassificationRuleWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[ClassificationRuleWriteResult](ctx, tx, ActionClassificationRuleUpdate, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := loadClassificationRuleSnapshot(ctx, tx, ruleID)
		if err != nil {
			return err
		}
		if before.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", req.ExpectedRevision, before.Revision)).
				WithDetail("rule_id", ruleID)
		}

		after := before
		if matcherType != "" {
			after.MatcherType = matcherType
		}
		if req.MatcherValue != "" {
			after.MatcherValue = req.MatcherValue
		}
		after.MatcherValue = store.NormalizeClassificationMatcherValue(after.MatcherType, after.MatcherValue)
		if after.MatcherValue == "" {
			return NewError(CodeInvalidArgument, false, "matcher_value 不能为空").WithDetail("field", "matcher_value")
		}
		if categoryID != "" && categoryID != before.CategoryID {
			catName, catKind, err := loadActiveCategoryMeta(ctx, tx, categoryID)
			if err != nil {
				return err
			}
			after.CategoryID = categoryID
			after.CategoryName = catName
			after.CategoryKind = catKind
		}
		if req.Priority != nil {
			after.Priority = *req.Priority
		}
		if req.Enabled != nil {
			after.Enabled = *req.Enabled
		}
		if after.MatcherType == before.MatcherType &&
			after.MatcherValue == before.MatcherValue &&
			after.CategoryID == before.CategoryID &&
			after.Priority == before.Priority &&
			after.Enabled == before.Enabled {
			return NewError(CodeInvalidArgument, false, "未修改任何规则属性").WithDetail("rule_id", ruleID)
		}

		after.Revision = before.Revision + 1
		after.UpdatedAt = nowStr

		enabledInt := 0
		if after.Enabled {
			enabledInt = 1
		}
		res, err := tx.ExecContext(ctx, `
			UPDATE classification_rule
			SET matcher_type = ?, matcher_value = ?, category_id = ?, priority = ?, enabled = ?, revision = revision + 1, updated_at = ?
			WHERE rule_id = ? AND revision = ?`,
			after.MatcherType, after.MatcherValue, after.CategoryID, after.Priority, enabledInt, nowStr, ruleID, req.ExpectedRevision,
		)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil {
			return err
		} else if n != 1 {
			return NewError(CodeRevisionConflict, false, "并发编辑导致版本冲突").WithDetail("rule_id", ruleID)
		}

		beforeHash := HashSnapshot(before)
		afterHash := HashSnapshot(after)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionClassificationRuleUpdate,
			PermissionUsed:   "D",
			ResourceRefs:     []string{ruleID},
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

		changePayload := struct {
			Before ClassificationRuleSnapshot `json:"before"`
			After  ClassificationRuleSnapshot `json:"after"`
			Reason string                     `json:"reason,omitempty"`
		}{Before: before, After: after, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "classification_rule", ruleID, "update", after.Revision, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = ClassificationRuleWriteResult{
			RuleID:           ruleID,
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
			Rule:             after,
		}

		return saveIdempotency(ctx, tx, ActionClassificationRuleUpdate, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return ClassificationRuleWriteResult{}, MapError(err)
	}
	return result, nil
}

// PreviewClassificationRule performs a read-only dry-run of an existing or draft rule
// across persisted non-voided ledger entries, reporting matched counts, pending rewrites,
// competing enabled rules, and up to 8 sample rows.
func (a *App) PreviewClassificationRule(ctx context.Context, req ClassificationRulePreviewRequest) (ClassificationRulePreviewResult, error) {
	if err := a.requireStore(); err != nil {
		return ClassificationRulePreviewResult{}, err
	}
	if req.Priority != nil && *req.Priority < 0 {
		return ClassificationRulePreviewResult{}, NewError(CodeInvalidArgument, false, "priority 不能为负数").WithDetail("field", "priority")
	}

	var out ClassificationRulePreviewResult
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		ruleID := strings.TrimSpace(req.RuleID)
		var candidate ClassificationRuleSnapshot
		needCategoryCheck := false

		if ruleID != "" {
			existing, err := loadClassificationRuleSnapshot(ctx, tx, ruleID)
			if err != nil {
				return err
			}
			candidate = existing
			if mt := strings.TrimSpace(req.MatcherType); mt != "" {
				candidate.MatcherType = mt
			}
			if req.MatcherValue != "" {
				candidate.MatcherValue = req.MatcherValue
			}
			if cid := strings.TrimSpace(req.CategoryID); cid != "" && cid != candidate.CategoryID {
				candidate.CategoryID = cid
				needCategoryCheck = true
			}
			if req.Priority != nil {
				candidate.Priority = *req.Priority
			}
		} else {
			candidate = ClassificationRuleSnapshot{
				RuleID:       "rule_preview_draft",
				MatcherType:  strings.TrimSpace(req.MatcherType),
				MatcherValue: req.MatcherValue,
				CategoryID:   strings.TrimSpace(req.CategoryID),
				Priority:     100,
				Enabled:      true,
				CreatedBy:    "user",
				Revision:     1,
				CreatedAt:    a.now().In(model.Shanghai).Format(time.RFC3339Nano),
			}
			if req.Priority != nil {
				candidate.Priority = *req.Priority
			}
			needCategoryCheck = true
		}

		if !store.ValidClassificationMatcherType(candidate.MatcherType) {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的匹配类型 matcher_type: %q", candidate.MatcherType)).WithDetail("field", "matcher_type")
		}
		candidate.MatcherValue = store.NormalizeClassificationMatcherValue(candidate.MatcherType, candidate.MatcherValue)
		if candidate.MatcherValue == "" {
			return NewError(CodeInvalidArgument, false, "matcher_value 不能为空").WithDetail("field", "matcher_value")
		}
		if candidate.CategoryID == "" {
			return NewError(CodeInvalidArgument, false, "category_id 必填").WithDetail("field", "category_id")
		}
		if needCategoryCheck {
			catName, catKind, err := loadActiveCategoryMeta(ctx, tx, candidate.CategoryID)
			if err != nil {
				return err
			}
			candidate.CategoryName = catName
			candidate.CategoryKind = catKind
		}
		candidate.Enabled = true

		enabledSnaps, err := loadClassificationRuleSnapshots(ctx, tx, false)
		if err != nil {
			return err
		}

		peerByID := make(map[string]ClassificationRuleSnapshot, len(enabledSnaps))
		evalRecords := make([]store.ClassificationRuleRecord, 0, len(enabledSnaps)+1)
		candRec := candidate.toStoreRecord()
		replaced := false
		for _, s := range enabledSnaps {
			if s.RuleID == candidate.RuleID {
				evalRecords = append(evalRecords, candRec)
				replaced = true
				continue
			}
			peerByID[s.RuleID] = s
			evalRecords = append(evalRecords, s.toStoreRecord())
		}
		if !replaced {
			evalRecords = append(evalRecords, candRec)
		}

		conflictPeerIDs := make(map[string]struct{})
		candSpec := store.ClassificationMatcherSpecificity(candRec.MatcherType)
		for _, peer := range enabledSnaps {
			if peer.RuleID == candidate.RuleID {
				continue
			}
			if peer.Priority == candRec.Priority &&
				store.ClassificationMatcherSpecificity(peer.MatcherType) == candSpec &&
				peer.CategoryID != candRec.CategoryID &&
				rulesPotentiallyOverlap(candRec, peer.toStoreRecord()) {
				conflictPeerIDs[peer.RuleID] = struct{}{}
			}
		}

		rows, err := tx.QueryContext(ctx, `
			SELECT e.entry_id, e.business_date, COALESCE(e.merchant_name, ''), e.source_id,
			       e.amount_minor, e.currency, e.direction, e.status,
			       e.category_id, COALESCE(c.name, '未归类')
			FROM ledger_entries e
			LEFT JOIN category c ON c.category_id = e.category_id
			WHERE e.status != 'voided'
			ORDER BY e.occurred_at_epoch_ms DESC, e.entry_id DESC`,
		)
		if err != nil {
			return err
		}
		defer rows.Close()

		samples := make([]ClassificationRulePreviewSample, 0, rulePreviewSampleLimit)
		matchedTotal := 0
		pendingRewrite := 0
		conflictEntryCount := 0

		for rows.Next() {
			var entryID, businessDate, merchant, sourceID, currency, direction, status, curCatName string
			var amountMinor int64
			var curCatID sql.NullString
			if err := rows.Scan(
				&entryID, &businessDate, &merchant, &sourceID,
				&amountMinor, &currency, &direction, &status,
				&curCatID, &curCatName,
			); err != nil {
				return err
			}

			if !store.RuleMatchesEntry(candRec, merchant, sourceID) {
				continue
			}
			matchedTotal++

			var curCatPtr *string
			if curCatID.Valid && strings.TrimSpace(curCatID.String) != "" {
				v := curCatID.String
				curCatPtr = &v
			}

			matchRes := store.MatchClassificationRule(evalRecords, merchant, sourceID)
			if matchRes.Conflict {
				conflictEntryCount++
				for _, id := range matchRes.ConflictRuleIDs {
					if id != candidate.RuleID {
						conflictPeerIDs[id] = struct{}{}
					}
				}
			}

			eligible := status != "excluded" &&
				(status == "pending" || isUncategorizedID(curCatPtr)) &&
				(curCatPtr == nil || *curCatPtr != candidate.CategoryID) &&
				categoryCompatibleWithDirection(candidate.CategoryKind, direction)

			willRewrite := eligible && !matchRes.Conflict && matchRes.Matched && matchRes.Rule != nil && matchRes.Rule.RuleID == candidate.RuleID
			if willRewrite {
				pendingRewrite++
			}

			if len(samples) < rulePreviewSampleLimit {
				samples = append(samples, ClassificationRulePreviewSample{
					EntryID:             entryID,
					BusinessDate:        businessDate,
					MerchantName:        merchant,
					SourceID:            sourceID,
					AmountMinor:         amountMinor,
					Currency:            currency,
					Direction:           direction,
					Status:              status,
					CurrentCategoryID:   curCatPtr,
					CurrentCategoryName: curCatName,
					TargetCategoryID:    candidate.CategoryID,
					WillRewrite:         willRewrite,
					Conflict:            matchRes.Conflict,
					ConflictRuleIDs:     matchRes.ConflictRuleIDs,
				})
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}

		conflictPeers := make([]ClassificationRuleConflictPeer, 0, len(conflictPeerIDs))
		for id := range conflictPeerIDs {
			if peer, ok := peerByID[id]; ok {
				conflictPeers = append(conflictPeers, ClassificationRuleConflictPeer{
					RuleID:       peer.RuleID,
					MatcherType:  peer.MatcherType,
					MatcherValue: peer.MatcherValue,
					CategoryID:   peer.CategoryID,
					CategoryName: peer.CategoryName,
					Priority:     peer.Priority,
				})
			}
		}
		slices.SortFunc(conflictPeers, func(x, y ClassificationRuleConflictPeer) int {
			if x.Priority != y.Priority {
				return x.Priority - y.Priority
			}
			return strings.Compare(x.RuleID, y.RuleID)
		})

		storedRuleID := ruleID
		out = ClassificationRulePreviewResult{
			RuleID:             storedRuleID,
			MatcherType:        candidate.MatcherType,
			MatcherValue:       candidate.MatcherValue,
			CategoryID:         candidate.CategoryID,
			CategoryName:       candidate.CategoryName,
			Priority:           candidate.Priority,
			MatchedTotal:       matchedTotal,
			PendingRewrite:     pendingRewrite,
			ConflictEntryCount: conflictEntryCount,
			ConflictRules:      conflictPeers,
			Samples:            samples,
		}
		return nil
	})
	if err != nil {
		return ClassificationRulePreviewResult{}, MapError(err)
	}
	return out, nil
}

// ApplyClassificationRule atomically applies an enabled rule to matching non-voided
// entries that are currently pending or uncategorized, skipping conflicted matches without
// guessing, incrementing confirmed_count, and recording audit_events + changelog.
func (a *App) ApplyClassificationRule(ctx context.Context, ruleID string, req ClassificationRuleApplyRequest) (ClassificationRuleApplyResult, error) {
	if err := a.requireStore(); err != nil {
		return ClassificationRuleApplyResult{}, err
	}
	ruleID = strings.TrimSpace(ruleID)
	if ruleID == "" {
		return ClassificationRuleApplyResult{}, NewError(CodeInvalidArgument, false, "rule_id 必填").WithDetail("field", "rule_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return ClassificationRuleApplyResult{}, err
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return ClassificationRuleApplyResult{}, err
	}
	reason := strings.TrimSpace(req.Reason)
	if reason == "" {
		reason = fmt.Sprintf("应用归类规则 %s", ruleID)
	}

	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		RuleID           string   `json:"rule_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{
		Action:           ActionClassificationRuleApply,
		RuleID:           ruleID,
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

	var result ClassificationRuleApplyResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[ClassificationRuleApplyResult](ctx, tx, ActionClassificationRuleApply, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		beforeRule, err := loadClassificationRuleSnapshot(ctx, tx, ruleID)
		if err != nil {
			return err
		}
		if !beforeRule.Enabled {
			return NewError(CodeInvalidArgument, false, fmt.Sprintf("规则 %s 已禁用，无法执行应用", ruleID)).WithDetail("rule_id", ruleID)
		}
		if req.ExpectedRevision > 0 && beforeRule.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", req.ExpectedRevision, beforeRule.Revision)).
				WithDetail("rule_id", ruleID)
		}
		_, catKind, err := loadActiveCategoryMeta(ctx, tx, beforeRule.CategoryID)
		if err != nil {
			return err
		}

		enabledSnaps, err := loadClassificationRuleSnapshots(ctx, tx, false)
		if err != nil {
			return err
		}
		evalRecords := make([]store.ClassificationRuleRecord, len(enabledSnaps))
		for i, s := range enabledSnaps {
			evalRecords[i] = s.toStoreRecord()
		}
		targetRec := beforeRule.toStoreRecord()

		rows, err := tx.QueryContext(ctx, `
			SELECT entry_id, COALESCE(merchant_name, ''), source_id, direction, status, category_id
			FROM ledger_entries
			WHERE status IN ('pending', 'confirmed')
			ORDER BY occurred_at_epoch_ms ASC, entry_id ASC`,
		)
		if err != nil {
			return err
		}
		var toUpdateIDs []string
		conflictEntryIDs := []string{}
		for rows.Next() {
			var entryID, merchant, sourceID, direction, status string
			var curCatID sql.NullString
			if err := rows.Scan(&entryID, &merchant, &sourceID, &direction, &status, &curCatID); err != nil {
				rows.Close()
				return err
			}
			if !store.RuleMatchesEntry(targetRec, merchant, sourceID) {
				continue
			}
			var curCatPtr *string
			if curCatID.Valid && strings.TrimSpace(curCatID.String) != "" {
				v := curCatID.String
				curCatPtr = &v
			}
			if status != "pending" && !isUncategorizedID(curCatPtr) {
				continue
			}
			if curCatPtr != nil && *curCatPtr == beforeRule.CategoryID {
				continue
			}
			if !categoryCompatibleWithDirection(catKind, direction) {
				continue
			}

			matchRes := store.MatchClassificationRule(evalRecords, merchant, sourceID)
			if matchRes.Conflict {
				conflictEntryIDs = append(conflictEntryIDs, entryID)
				continue
			}
			if !matchRes.Matched || matchRes.Rule == nil || matchRes.Rule.RuleID != ruleID {
				continue
			}
			toUpdateIDs = append(toUpdateIDs, entryID)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()

		updatedEntryIDs := make([]string, 0, len(toUpdateIDs))
		auditIDs := make([]string, 0, len(toUpdateIDs)+1)
		changeIDs := make([]string, 0, len(toUpdateIDs)+1)

		for idx, entryID := range toUpdateIDs {
			beforeEntry, err := loadEntrySnapshot(ctx, tx, entryID)
			if err != nil {
				return err
			}
			afterEntry := beforeEntry
			cat := beforeRule.CategoryID
			afterEntry.CategoryID = &cat
			afterEntry.Revision = beforeEntry.Revision + 1
			afterEntry.UpdatedAt = &nowStr

			if _, err := tx.ExecContext(ctx, `UPDATE ledger_entries SET category_id = ? WHERE entry_id = ?`, cat, entryID); err != nil {
				return err
			}
			res, err := tx.ExecContext(ctx, `
				UPDATE ledger_entry_metadata
				SET revision = revision + 1, updated_at = ?
				WHERE entry_id = ? AND revision = ?`,
				nowStr, entryID, beforeEntry.Revision,
			)
			if err != nil {
				return err
			}
			if n, err := res.RowsAffected(); err != nil {
				return err
			} else if n != 1 {
				return NewError(CodeRevisionConflict, false, fmt.Sprintf("账目 %s 并发版本冲突", entryID)).WithDetail("entry_id", entryID)
			}
			if _, err := tx.ExecContext(ctx, `
				UPDATE review_queue
				SET revision = ?, updated_at = ?
				WHERE draft_id = ? AND status IN ('pending','approved')`,
				afterEntry.Revision, nowStr, entryID,
			); err != nil {
				return err
			}

			perm := "D"
			if beforeEntry.Status == "confirmed" {
				perm = "C"
			}
			entryAuditKey := fmt.Sprintf("%s#entry:%d:%s", key, idx, entryID)
			evidence := append([]string{beforeEntry.LineageID, ruleID}, req.EvidenceRefs...)
			auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
				TraceID:          traceID,
				ActorID:          actor.ID,
				ActorType:        actor.Type,
				Entrypoint:       actor.Entrypoint,
				Action:           ActionClassificationRuleApply,
				PermissionUsed:   perm,
				ResourceRefs:     []string{entryID, ruleID},
				EvidenceRefs:     evidence,
				IdempotencyKey:   entryAuditKey,
				ExpectedRevision: beforeEntry.Revision,
				BeforeHash:       HashSnapshot(beforeEntry),
				AfterHash:        HashSnapshot(afterEntry),
				OccurredAt:       nowStr,
			})
			if err != nil {
				return err
			}

			entryChangePayload := struct {
				RuleID string        `json:"rule_id"`
				Before EntrySnapshot `json:"before"`
				After  EntrySnapshot `json:"after"`
				Reason string        `json:"reason,omitempty"`
			}{RuleID: ruleID, Before: beforeEntry, After: afterEntry, Reason: reason}
			changeID, _, err := appendChangelog(ctx, tx, "ledger_entry", entryID, "update", afterEntry.Revision, entryChangePayload, auditEntry.AuditID, key, actor, nowStr)
			if err != nil {
				return err
			}

			updatedEntryIDs = append(updatedEntryIDs, entryID)
			auditIDs = append(auditIDs, auditEntry.AuditID)
			changeIDs = append(changeIDs, changeID)
		}

		afterRule := beforeRule
		if len(updatedEntryIDs) > 0 {
			if _, err := tx.ExecContext(ctx, `
				UPDATE classification_rule
				SET confirmed_count = confirmed_count + ?, updated_at = ?
				WHERE rule_id = ?`, len(updatedEntryIDs), nowStr, ruleID,
			); err != nil {
				return err
			}
			afterRule, err = loadClassificationRuleSnapshot(ctx, tx, ruleID)
			if err != nil {
				return err
			}
			ruleEvidence := append([]string{ruleID}, req.EvidenceRefs...)
			ruleAudit, err := a.auditWriter.Append(ctx, tx, AuditRecord{
				TraceID:          traceID,
				ActorID:          actor.ID,
				ActorType:        actor.Type,
				Entrypoint:       actor.Entrypoint,
				Action:           ActionClassificationRuleApply,
				PermissionUsed:   "D",
				ResourceRefs:     []string{ruleID},
				EvidenceRefs:     ruleEvidence,
				IdempotencyKey:   key,
				ExpectedRevision: beforeRule.Revision,
				BeforeHash:       HashSnapshot(beforeRule),
				AfterHash:        HashSnapshot(afterRule),
				OccurredAt:       nowStr,
			})
			if err != nil {
				return err
			}
			ruleChangePayload := struct {
				UpdatedCount     int                        `json:"updated_count"`
				SkippedConflict  int                        `json:"skipped_conflict"`
				UpdatedEntryIDs  []string                   `json:"updated_entry_ids"`
				ConflictEntryIDs []string                   `json:"conflict_entry_ids,omitempty"`
				Before           ClassificationRuleSnapshot `json:"before"`
				After            ClassificationRuleSnapshot `json:"after"`
				Reason           string                     `json:"reason,omitempty"`
			}{
				UpdatedCount:     len(updatedEntryIDs),
				SkippedConflict:  len(conflictEntryIDs),
				UpdatedEntryIDs:  updatedEntryIDs,
				ConflictEntryIDs: conflictEntryIDs,
				Before:           beforeRule,
				After:            afterRule,
				Reason:           reason,
			}
			ruleChangeID, _, err := appendChangelog(ctx, tx, "classification_rule", ruleID, "update", afterRule.Revision, ruleChangePayload, ruleAudit.AuditID, key, actor, nowStr)
			if err != nil {
				return err
			}
			auditIDs = append(auditIDs, ruleAudit.AuditID)
			changeIDs = append(changeIDs, ruleChangeID)
		}

		result = ClassificationRuleApplyResult{
			RuleID:           ruleID,
			CategoryID:       beforeRule.CategoryID,
			UpdatedCount:     len(updatedEntryIDs),
			SkippedConflict:  len(conflictEntryIDs),
			UpdatedEntryIDs:  updatedEntryIDs,
			ConflictEntryIDs: conflictEntryIDs,
			AuditIDs:         auditIDs,
			ChangeIDs:        changeIDs,
			ConfirmedCount:   afterRule.ConfirmedCount,
			OccurredAt:       nowStr,
			IdempotentReplay: false,
			Rule:             afterRule,
		}

		return saveIdempotency(ctx, tx, ActionClassificationRuleApply, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return ClassificationRuleApplyResult{}, MapError(err)
	}
	return result, nil
}
