package app

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/model"
)

const (
	ActionVentureCreate  = "venture.create"
	ActionVentureEdit    = "venture.edit"
	ActionVentureArchive = "venture.archive"
	ActionVentureLink    = "venture.link"
	ActionVentureUnlink  = "venture.unlink"

	ventureMaxShareBp = 10000
)

// VentureWriteRequest carries idempotency, optimistic lock, actor metadata, and
// venture fields for CreateVenture, EditVenture, and ArchiveVenture.
type VentureWriteRequest struct {
	IdempotencyKey   string   `json:"idempotency_key"`
	ExpectedRevision int      `json:"expected_revision,omitempty"`
	ActorType        string   `json:"actor_type,omitempty"`
	ActorID          string   `json:"actor_id,omitempty"`
	Entrypoint       string   `json:"entrypoint,omitempty"`
	TraceID          string   `json:"trace_id,omitempty"`
	Reason           string   `json:"reason,omitempty"`
	EvidenceRefs     []string `json:"evidence_refs,omitempty"`

	Name               string  `json:"name,omitempty"`
	Kind               string  `json:"kind,omitempty"`       // content|service|product|other
	StartedOn          string  `json:"started_on,omitempty"` // YYYY-MM-DD
	EndedOn            *string `json:"ended_on,omitempty"`   // YYYY-MM-DD
	Status             string  `json:"status,omitempty"`     // active|paused|ended
	RevenueTargetMinor *int64  `json:"revenue_target_minor,omitempty"`
	Notes              *string `json:"notes,omitempty"`

	ClearEndedOn       bool `json:"clear_ended_on,omitempty"`
	ClearRevenueTarget bool `json:"clear_revenue_target,omitempty"`
	ClearNotes         bool `json:"clear_notes,omitempty"`
}

// VentureLinkRequest attaches or updates a subject (entry|subscription|asset)
// allocation on a venture. ShareBp is required (0..10000) so callers never
// silently default to 100% (spec/venture-pnl.md §6.1).
type VentureLinkRequest struct {
	IdempotencyKey   string   `json:"idempotency_key"`
	ExpectedRevision int      `json:"expected_revision"`
	ActorType        string   `json:"actor_type,omitempty"`
	ActorID          string   `json:"actor_id,omitempty"`
	Entrypoint       string   `json:"entrypoint,omitempty"`
	TraceID          string   `json:"trace_id,omitempty"`
	Reason           string   `json:"reason,omitempty"`
	EvidenceRefs     []string `json:"evidence_refs,omitempty"`

	SubjectKind string  `json:"subject_kind"` // entry|subscription|asset
	SubjectID   string  `json:"subject_id"`
	Role        string  `json:"role"`        // cost|revenue|both|shared
	ShareBp     *int    `json:"share_bp"`    // required explicit 0..10000
	Attribution string  `json:"attribution"` // direct|allocated (derived if omitted)
	Note        *string `json:"note,omitempty"`
}

// VentureUnlinkRequest detaches a subject link from a venture with optimistic
// locking on the parent venture revision.
type VentureUnlinkRequest struct {
	IdempotencyKey   string   `json:"idempotency_key"`
	ExpectedRevision int      `json:"expected_revision"`
	ActorType        string   `json:"actor_type,omitempty"`
	ActorID          string   `json:"actor_id,omitempty"`
	Entrypoint       string   `json:"entrypoint,omitempty"`
	TraceID          string   `json:"trace_id,omitempty"`
	Reason           string   `json:"reason,omitempty"`
	EvidenceRefs     []string `json:"evidence_refs,omitempty"`
}

// VentureSnapshot is the authoritative persisted state of a venture plus its
// changelog-backed optimistic-locking revision.
type VentureSnapshot struct {
	VentureID          string  `json:"venture_id"`
	Name               string  `json:"name"`
	Kind               string  `json:"kind"`
	StartedOn          string  `json:"started_on"`
	EndedOn            *string `json:"ended_on"`
	Status             string  `json:"status"`
	RevenueTargetMinor *int64  `json:"revenue_target_minor"`
	Notes              *string `json:"notes"`
	CreatedAt          string  `json:"created_at"`
	Revision           int     `json:"revision"`
	UpdatedAt          *string `json:"updated_at"`
}

// VentureLinkSnapshot mirrors one persisted venture_link row.
type VentureLinkSnapshot struct {
	LinkID      string  `json:"link_id"`
	VentureID   string  `json:"venture_id"`
	SubjectKind string  `json:"subject_kind"`
	SubjectID   string  `json:"subject_id"`
	Role        string  `json:"role"`
	ShareBp     int     `json:"share_bp"`
	Attribution string  `json:"attribution"`
	Note        *string `json:"note"`
}

// VentureWriteResult is the durable receipt returned by CreateVenture,
// EditVenture, and ArchiveVenture.
type VentureWriteResult struct {
	VentureID        string          `json:"venture_id"`
	Status           string          `json:"status"`
	Revision         int             `json:"revision"`
	AuditID          string          `json:"audit_id"`
	BeforeHash       string          `json:"before_hash,omitempty"`
	AfterHash        string          `json:"after_hash"`
	PrevEventHash    string          `json:"prev_event_hash,omitempty"`
	EventHash        string          `json:"event_hash"`
	ChangeID         string          `json:"change_id"`
	ChangeSeq        int64           `json:"change_seq"`
	OccurredAt       string          `json:"occurred_at"`
	IdempotentReplay bool            `json:"idempotent_replay"`
	Venture          VentureSnapshot `json:"venture"`
}

// VentureLinkWriteResult is the durable receipt returned by LinkVentureSubject
// and UnlinkVentureSubject.
type VentureLinkWriteResult struct {
	VentureID        string               `json:"venture_id"`
	LinkID           string               `json:"link_id"`
	Revision         int                  `json:"revision"`
	AuditID          string               `json:"audit_id"`
	BeforeHash       string               `json:"before_hash,omitempty"`
	AfterHash        string               `json:"after_hash"`
	PrevEventHash    string               `json:"prev_event_hash,omitempty"`
	EventHash        string               `json:"event_hash"`
	ChangeID         string               `json:"change_id"`
	ChangeSeq        int64                `json:"change_seq"`
	OccurredAt       string               `json:"occurred_at"`
	IdempotentReplay bool                 `json:"idempotent_replay"`
	Link             *VentureLinkSnapshot `json:"link"`
	Venture          VentureSnapshot      `json:"venture"`
}

// ListVenturesQuery filters persisted ventures.
type ListVenturesQuery struct {
	Status string `json:"status,omitempty"` // ""|all|active|paused|ended
	Kind   string `json:"kind,omitempty"`   // ""|all|content|service|product|other
	Limit  int    `json:"limit,omitempty"`
}

// ListVenturesPayload is returned by App.ListVentures.
type ListVenturesPayload struct {
	Items []VentureSnapshot `json:"items"`
	Total int               `json:"total"`
}

func validVentureKind(k string) bool {
	switch k {
	case "content", "service", "product", "other":
		return true
	default:
		return false
	}
}

func validVentureStatus(s string) bool {
	switch s {
	case "active", "paused", "ended":
		return true
	default:
		return false
	}
}

func validVentureSubjectKind(k string) bool {
	switch k {
	case "entry", "subscription", "asset":
		return true
	default:
		return false
	}
}

func validVentureLinkRole(r string) bool {
	switch r {
	case "cost", "revenue", "both", "shared":
		return true
	default:
		return false
	}
}

func validVentureAttribution(a string) bool {
	switch a {
	case "direct", "allocated":
		return true
	default:
		return false
	}
}

func loadVentureSnapshot(ctx context.Context, tx *sql.Tx, ventureID string) (VentureSnapshot, error) {
	var v VentureSnapshot
	var endedOn, notes sql.NullString
	var revTarget sql.NullInt64
	err := tx.QueryRowContext(ctx, `
		SELECT venture_id, name, kind, started_on, ended_on, status, revenue_target_minor, notes, created_at
		FROM venture
		WHERE venture_id = ?`, ventureID,
	).Scan(&v.VentureID, &v.Name, &v.Kind, &v.StartedOn, &endedOn, &v.Status, &revTarget, &notes, &v.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return VentureSnapshot{}, NewError(CodeNotFound, false, fmt.Sprintf("找不到事业 %s", ventureID)).WithDetail("venture_id", ventureID)
	}
	if err != nil {
		return VentureSnapshot{}, err
	}
	if endedOn.Valid {
		s := endedOn.String
		v.EndedOn = &s
	}
	if revTarget.Valid {
		n := revTarget.Int64
		v.RevenueTargetMinor = &n
	}
	if notes.Valid {
		s := notes.String
		v.Notes = &s
	}
	rev, updatedAt, err := entityRevisionAndUpdated(ctx, tx, "venture", ventureID)
	if err != nil {
		return VentureSnapshot{}, err
	}
	v.Revision = rev
	v.UpdatedAt = updatedAt
	return v, nil
}

func loadVentureLinkSnapshot(ctx context.Context, tx *sql.Tx, ventureID, subjectKind, subjectID string) (*VentureLinkSnapshot, error) {
	var l VentureLinkSnapshot
	var note sql.NullString
	err := tx.QueryRowContext(ctx, `
		SELECT link_id, venture_id, subject_kind, subject_id, role, share_bp, attribution, note
		FROM venture_link
		WHERE venture_id = ? AND subject_kind = ? AND subject_id = ?`,
		ventureID, subjectKind, subjectID,
	).Scan(&l.LinkID, &l.VentureID, &l.SubjectKind, &l.SubjectID, &l.Role, &l.ShareBp, &l.Attribution, &note)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if note.Valid {
		s := note.String
		l.Note = &s
	}
	return &l, nil
}

// CreateVenture creates a new venture row with idempotency, hash-chained audit
// event, and immutable changelog in one transaction.
func (a *App) CreateVenture(ctx context.Context, req VentureWriteRequest) (VentureWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return VentureWriteResult{}, err
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return VentureWriteResult{}, err
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return VentureWriteResult{}, err
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return VentureWriteResult{}, NewError(CodeInvalidArgument, false, "事业名称 name 必填").WithDetail("field", "name")
	}
	kind := strings.ToLower(strings.TrimSpace(req.Kind))
	if !validVentureKind(kind) {
		return VentureWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的事业类型 kind: %q", req.Kind)).WithDetail("field", "kind")
	}
	startedOn, err := validateDateOnly("started_on", req.StartedOn)
	if err != nil {
		return VentureWriteResult{}, err
	}
	if startedOn == "" {
		return VentureWriteResult{}, NewError(CodeInvalidArgument, false, "started_on 必填（YYYY-MM-DD）").WithDetail("field", "started_on")
	}
	endedOn, err := parseOptionalDateOnly("ended_on", req.EndedOn)
	if err != nil {
		return VentureWriteResult{}, err
	}
	if endedOn != nil && *endedOn < startedOn {
		return VentureWriteResult{}, NewError(CodeInvalidArgument, false, "ended_on 不能早于 started_on").WithDetail("field", "ended_on")
	}
	status := strings.ToLower(strings.TrimSpace(req.Status))
	if status == "" {
		status = "active"
	}
	if status != "active" && status != "paused" {
		return VentureWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("新增事业初始状态仅允许 active 或 paused，收到: %q", req.Status)).WithDetail("field", "status")
	}
	if req.RevenueTargetMinor != nil && *req.RevenueTargetMinor < 0 {
		return VentureWriteResult{}, NewError(CodeInvalidArgument, false, "revenue_target_minor 不能为负数").WithDetail("field", "revenue_target_minor")
	}
	notes := trimOptionalString(req.Notes)
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action             string   `json:"action"`
		ActorType          string   `json:"actor_type"`
		ActorID            string   `json:"actor_id"`
		Entrypoint         string   `json:"entrypoint"`
		Name               string   `json:"name"`
		Kind               string   `json:"kind"`
		StartedOn          string   `json:"started_on"`
		EndedOn            *string  `json:"ended_on"`
		Status             string   `json:"status"`
		RevenueTargetMinor *int64   `json:"revenue_target_minor"`
		Notes              *string  `json:"notes"`
		Reason             string   `json:"reason"`
		EvidenceRefs       []string `json:"evidence_refs"`
	}{
		Action:             ActionVentureCreate,
		ActorType:          actor.Type,
		ActorID:            actor.ID,
		Entrypoint:         actor.Entrypoint,
		Name:               name,
		Kind:               kind,
		StartedOn:          startedOn,
		EndedOn:            endedOn,
		Status:             status,
		RevenueTargetMinor: req.RevenueTargetMinor,
		Notes:              notes,
		Reason:             reason,
		EvidenceRefs:       req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var result VentureWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[VentureWriteResult](ctx, tx, ActionVentureCreate, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		ventureID := "vn_" + model.NewRequestID()
		snap := VentureSnapshot{
			VentureID:          ventureID,
			Name:               name,
			Kind:               kind,
			StartedOn:          startedOn,
			EndedOn:            endedOn,
			Status:             status,
			RevenueTargetMinor: req.RevenueTargetMinor,
			Notes:              notes,
			CreatedAt:          nowStr,
			Revision:           1,
			UpdatedAt:          &nowStr,
		}

		// 1. Business write.
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO venture(
				venture_id, name, kind, started_on, ended_on, status, revenue_target_minor, notes, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			snap.VentureID, snap.Name, snap.Kind, snap.StartedOn, nullableStr(snap.EndedOn),
			snap.Status, nullableInt64(snap.RevenueTargetMinor), nullableStr(snap.Notes), snap.CreatedAt,
		); err != nil {
			return err
		}

		// 2. Audit write (same sql.Tx).
		afterHash := HashSnapshot(snap)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:        actor.TraceID,
			ActorID:        actor.ID,
			ActorType:      actor.Type,
			Entrypoint:     actor.Entrypoint,
			Action:         ActionVentureCreate,
			PermissionUsed: "D",
			ResourceRefs:   []string{ventureID},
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
			After  VentureSnapshot `json:"after"`
			Reason string          `json:"reason,omitempty"`
		}{After: snap, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "venture", ventureID, "create", 1, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = VentureWriteResult{
			VentureID:        ventureID,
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
			Venture:          snap,
		}

		// 4. Durable idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, ActionVentureCreate, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return VentureWriteResult{}, MapError(err)
	}
	return result, nil
}

// EditVenture updates mutable fields of a non-ended venture with optimistic
// revision locking, audit chain, and changelog in one transaction.
func (a *App) EditVenture(ctx context.Context, ventureID string, req VentureWriteRequest) (VentureWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return VentureWriteResult{}, err
	}
	ventureID = strings.TrimSpace(ventureID)
	if ventureID == "" {
		return VentureWriteResult{}, NewError(CodeInvalidArgument, false, "venture_id 必填").WithDetail("field", "venture_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return VentureWriteResult{}, err
	}
	if req.ExpectedRevision <= 0 {
		return VentureWriteResult{}, NewError(CodeInvalidArgument, false, "编辑事业必须提供正整数 expected_revision").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return VentureWriteResult{}, err
	}

	name := strings.TrimSpace(req.Name)
	kind := strings.ToLower(strings.TrimSpace(req.Kind))
	if kind != "" && !validVentureKind(kind) {
		return VentureWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的事业类型 kind: %q", req.Kind)).WithDetail("field", "kind")
	}
	startedOn, err := validateDateOnly("started_on", req.StartedOn)
	if err != nil {
		return VentureWriteResult{}, err
	}
	endedOn, err := parseOptionalDateOnly("ended_on", req.EndedOn)
	if err != nil {
		return VentureWriteResult{}, err
	}
	status := strings.ToLower(strings.TrimSpace(req.Status))
	if status != "" && !validVentureStatus(status) {
		return VentureWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的事业状态: %q", req.Status)).WithDetail("field", "status")
	}
	if req.RevenueTargetMinor != nil && *req.RevenueTargetMinor < 0 {
		return VentureWriteResult{}, NewError(CodeInvalidArgument, false, "revenue_target_minor 不能为负数").WithDetail("field", "revenue_target_minor")
	}

	hasMutation := name != "" || kind != "" || startedOn != "" || status != "" ||
		req.EndedOn != nil || req.ClearEndedOn ||
		req.RevenueTargetMinor != nil || req.ClearRevenueTarget ||
		req.Notes != nil || req.ClearNotes
	if !hasMutation {
		return VentureWriteResult{}, NewError(CodeInvalidArgument, false, "至少提供一个待修改字段").WithDetail("field", "name")
	}
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action             string   `json:"action"`
		VentureID          string   `json:"venture_id"`
		ExpectedRevision   int      `json:"expected_revision"`
		ActorType          string   `json:"actor_type"`
		ActorID            string   `json:"actor_id"`
		Entrypoint         string   `json:"entrypoint"`
		Name               string   `json:"name"`
		Kind               string   `json:"kind"`
		StartedOn          string   `json:"started_on"`
		EndedOn            *string  `json:"ended_on"`
		Status             string   `json:"status"`
		RevenueTargetMinor *int64   `json:"revenue_target_minor"`
		Notes              *string  `json:"notes"`
		ClearEndedOn       bool     `json:"clear_ended_on"`
		ClearRevenueTarget bool     `json:"clear_revenue_target"`
		ClearNotes         bool     `json:"clear_notes"`
		Reason             string   `json:"reason"`
		EvidenceRefs       []string `json:"evidence_refs"`
	}{
		Action:             ActionVentureEdit,
		VentureID:          ventureID,
		ExpectedRevision:   req.ExpectedRevision,
		ActorType:          actor.Type,
		ActorID:            actor.ID,
		Entrypoint:         actor.Entrypoint,
		Name:               name,
		Kind:               kind,
		StartedOn:          startedOn,
		EndedOn:            endedOn,
		Status:             status,
		RevenueTargetMinor: req.RevenueTargetMinor,
		Notes:              trimOptionalString(req.Notes),
		ClearEndedOn:       req.ClearEndedOn,
		ClearRevenueTarget: req.ClearRevenueTarget,
		ClearNotes:         req.ClearNotes,
		Reason:             reason,
		EvidenceRefs:       req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var result VentureWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[VentureWriteResult](ctx, tx, ActionVentureEdit, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := loadVentureSnapshot(ctx, tx, ventureID)
		if err != nil {
			return err
		}
		if before.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", req.ExpectedRevision, before.Revision)).
				WithDetail("venture_id", ventureID)
		}
		if before.Status == "ended" {
			return NewError(CodeInvalidArgument, false, "已归档结束的事业不可编辑").WithDetail("venture_id", ventureID)
		}

		after := before
		if name != "" {
			after.Name = name
		}
		if kind != "" {
			after.Kind = kind
		}
		if startedOn != "" {
			after.StartedOn = startedOn
		}
		if req.ClearEndedOn {
			after.EndedOn = nil
		} else if req.EndedOn != nil {
			after.EndedOn = endedOn
		}
		if status != "" {
			after.Status = status
		}
		if req.ClearRevenueTarget {
			after.RevenueTargetMinor = nil
		} else if req.RevenueTargetMinor != nil {
			v := *req.RevenueTargetMinor
			after.RevenueTargetMinor = &v
		}
		if req.ClearNotes {
			after.Notes = nil
		} else if req.Notes != nil {
			after.Notes = trimOptionalString(req.Notes)
		}
		if after.EndedOn != nil && *after.EndedOn < after.StartedOn {
			return NewError(CodeInvalidArgument, false, "ended_on 不能早于 started_on").WithDetail("field", "ended_on")
		}

		after.Revision = before.Revision + 1
		after.UpdatedAt = &nowStr

		// 1. Business write.
		if _, err := tx.ExecContext(ctx, `
			UPDATE venture
			SET name = ?, kind = ?, started_on = ?, ended_on = ?, status = ?, revenue_target_minor = ?, notes = ?
			WHERE venture_id = ?`,
			after.Name, after.Kind, after.StartedOn, nullableStr(after.EndedOn),
			after.Status, nullableInt64(after.RevenueTargetMinor), nullableStr(after.Notes),
			ventureID,
		); err != nil {
			return err
		}

		// 2. Audit write (same sql.Tx).
		beforeHash := HashSnapshot(before)
		afterHash := HashSnapshot(after)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionVentureEdit,
			PermissionUsed:   "C",
			ResourceRefs:     []string{ventureID},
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

		// 3. Changelog write (same sql.Tx).
		changePayload := struct {
			Before VentureSnapshot `json:"before"`
			After  VentureSnapshot `json:"after"`
			Reason string          `json:"reason,omitempty"`
		}{Before: before, After: after, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "venture", ventureID, "update", after.Revision, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = VentureWriteResult{
			VentureID:        ventureID,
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
			Venture:          after,
		}

		// 4. Durable idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, ActionVentureEdit, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return VentureWriteResult{}, MapError(err)
	}
	return result, nil
}

// ArchiveVenture transitions a venture to status="ended" and records ended_on
// if unset. Never deletes the venture or its historical links.
func (a *App) ArchiveVenture(ctx context.Context, ventureID string, req VentureWriteRequest) (VentureWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return VentureWriteResult{}, err
	}
	ventureID = strings.TrimSpace(ventureID)
	if ventureID == "" {
		return VentureWriteResult{}, NewError(CodeInvalidArgument, false, "venture_id 必填").WithDetail("field", "venture_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return VentureWriteResult{}, err
	}
	if req.ExpectedRevision <= 0 {
		return VentureWriteResult{}, NewError(CodeInvalidArgument, false, "归档事业必须提供正整数 expected_revision").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return VentureWriteResult{}, err
	}
	endedOnReq, err := parseOptionalDateOnly("ended_on", req.EndedOn)
	if err != nil {
		return VentureWriteResult{}, err
	}
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		VentureID        string   `json:"venture_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		EndedOn          *string  `json:"ended_on"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{
		Action:           ActionVentureArchive,
		VentureID:        ventureID,
		ExpectedRevision: req.ExpectedRevision,
		ActorType:        actor.Type,
		ActorID:          actor.ID,
		Entrypoint:       actor.Entrypoint,
		EndedOn:          endedOnReq,
		Reason:           reason,
		EvidenceRefs:     req.EvidenceRefs,
	})

	now := a.now().In(model.Shanghai)
	nowStr := now.Format(time.RFC3339Nano)
	today := now.Format(time.DateOnly)

	var result VentureWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[VentureWriteResult](ctx, tx, ActionVentureArchive, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		before, err := loadVentureSnapshot(ctx, tx, ventureID)
		if err != nil {
			return err
		}
		if before.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", req.ExpectedRevision, before.Revision)).
				WithDetail("venture_id", ventureID)
		}
		if before.Status == "ended" {
			return NewError(CodeInvalidArgument, false, "事业已处于结束归档状态").WithDetail("venture_id", ventureID)
		}

		endedOn := endedOnReq
		if endedOn == nil {
			if before.EndedOn != nil {
				v := *before.EndedOn
				endedOn = &v
			} else {
				d := today
				if d < before.StartedOn {
					d = before.StartedOn
				}
				endedOn = &d
			}
		} else if *endedOn < before.StartedOn {
			return NewError(CodeInvalidArgument, false, "ended_on 不能早于 started_on").WithDetail("field", "ended_on")
		}

		after := before
		after.Status = "ended"
		after.EndedOn = endedOn
		after.Revision = before.Revision + 1
		after.UpdatedAt = &nowStr

		// 1. State change (NO DELETE).
		if _, err := tx.ExecContext(ctx, `UPDATE venture SET status = 'ended', ended_on = ? WHERE venture_id = ?`, *endedOn, ventureID); err != nil {
			return err
		}

		// 2. Audit write (same sql.Tx).
		beforeHash := HashSnapshot(before)
		afterHash := HashSnapshot(after)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionVentureArchive,
			PermissionUsed:   "C",
			ResourceRefs:     []string{ventureID},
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

		// 3. Changelog write (same sql.Tx).
		changePayload := struct {
			Intent string          `json:"intent"`
			Before VentureSnapshot `json:"before"`
			After  VentureSnapshot `json:"after"`
			Reason string          `json:"reason,omitempty"`
		}{Intent: "archive", Before: before, After: after, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "venture", ventureID, "status_change", after.Revision, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = VentureWriteResult{
			VentureID:        ventureID,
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
			Venture:          after,
		}

		// 4. Durable idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, ActionVentureArchive, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return VentureWriteResult{}, MapError(err)
	}
	return result, nil
}

// LinkVentureSubject attaches or updates a subject (entry|subscription|asset)
// allocation on a venture inside one SQLite transaction.
//   - Requires idempotency_key, expected_revision (> 0 on parent venture), and explicit share_bp (0..10000).
//   - Enforces cross-venture sum(share_bp) <= 10000 (100%); returns YUNSHU_VENTURE_SHARE_EXCEEDED on breach.
//   - Advances parent venture revision via immutable changelog and chains one audit event.
func (a *App) LinkVentureSubject(ctx context.Context, ventureID string, req VentureLinkRequest) (VentureLinkWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return VentureLinkWriteResult{}, err
	}
	ventureID = strings.TrimSpace(ventureID)
	if ventureID == "" {
		return VentureLinkWriteResult{}, NewError(CodeInvalidArgument, false, "venture_id 必填").WithDetail("field", "venture_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return VentureLinkWriteResult{}, err
	}
	if req.ExpectedRevision <= 0 {
		return VentureLinkWriteResult{}, NewError(CodeInvalidArgument, false, "挂载对象必须提供正整数 expected_revision").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return VentureLinkWriteResult{}, err
	}

	subjectKind := strings.ToLower(strings.TrimSpace(req.SubjectKind))
	if !validVentureSubjectKind(subjectKind) {
		return VentureLinkWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的 subject_kind: %q", req.SubjectKind)).WithDetail("field", "subject_kind")
	}
	subjectID := strings.TrimSpace(req.SubjectID)
	if subjectID == "" {
		return VentureLinkWriteResult{}, NewError(CodeInvalidArgument, false, "subject_id 必填").WithDetail("field", "subject_id")
	}
	role := strings.ToLower(strings.TrimSpace(req.Role))
	if !validVentureLinkRole(role) {
		return VentureLinkWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的 role: %q", req.Role)).WithDetail("field", "role")
	}
	if req.ShareBp == nil {
		return VentureLinkWriteResult{}, NewError(CodeInvalidArgument, false, "share_bp 必填（0..10000），禁止静默默认 100%").WithDetail("field", "share_bp")
	}
	shareBp := *req.ShareBp
	if shareBp < 0 || shareBp > ventureMaxShareBp {
		return VentureLinkWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("share_bp %d 超出合法范围 [0, 10000]", shareBp)).WithDetail("field", "share_bp")
	}
	attribution := strings.ToLower(strings.TrimSpace(req.Attribution))
	if attribution == "" {
		if shareBp < ventureMaxShareBp {
			attribution = "allocated"
		} else {
			attribution = "direct"
		}
	}
	if !validVentureAttribution(attribution) {
		return VentureLinkWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的 attribution: %q", req.Attribution)).WithDetail("field", "attribution")
	}
	note := trimOptionalString(req.Note)
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		VentureID        string   `json:"venture_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		SubjectKind      string   `json:"subject_kind"`
		SubjectID        string   `json:"subject_id"`
		Role             string   `json:"role"`
		ShareBp          int      `json:"share_bp"`
		Attribution      string   `json:"attribution"`
		Note             *string  `json:"note"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{
		Action:           ActionVentureLink,
		VentureID:        ventureID,
		ExpectedRevision: req.ExpectedRevision,
		ActorType:        actor.Type,
		ActorID:          actor.ID,
		Entrypoint:       actor.Entrypoint,
		SubjectKind:      subjectKind,
		SubjectID:        subjectID,
		Role:             role,
		ShareBp:          shareBp,
		Attribution:      attribution,
		Note:             note,
		Reason:           reason,
		EvidenceRefs:     req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var result VentureLinkWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[VentureLinkWriteResult](ctx, tx, ActionVentureLink, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		beforeVenture, err := loadVentureSnapshot(ctx, tx, ventureID)
		if err != nil {
			return err
		}
		if beforeVenture.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", req.ExpectedRevision, beforeVenture.Revision)).
				WithDetail("venture_id", ventureID)
		}

		// Cross-venture share_bp cap check (<= 10000 bp = 100%).
		var otherSum int
		if err := tx.QueryRowContext(ctx, `
			SELECT COALESCE(SUM(share_bp), 0)
			FROM venture_link
			WHERE subject_kind = ? AND subject_id = ? AND venture_id <> ?`,
			subjectKind, subjectID, ventureID,
		).Scan(&otherSum); err != nil {
			return err
		}
		if otherSum+shareBp > ventureMaxShareBp {
			return NewError(
				CodeVentureShareExceeded,
				false,
				fmt.Sprintf("对象 %s/%s 跨事业分摊之和将达到 %d bp（其他事业已占 %d bp），超过 10000 bp (100%%) 上限", subjectKind, subjectID, otherSum+shareBp, otherSum),
			).WithDetail("subject_kind", subjectKind).WithDetail("subject_id", subjectID)
		}

		beforeLink, err := loadVentureLinkSnapshot(ctx, tx, ventureID, subjectKind, subjectID)
		if err != nil {
			return err
		}
		linkID := "vln_" + model.NewRequestID()
		if beforeLink != nil {
			linkID = beforeLink.LinkID
		}

		// 1. Business write (upsert venture_link; SQLite share_cap triggers also guard <= 10000).
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO venture_link(link_id, venture_id, subject_kind, subject_id, role, share_bp, attribution, note)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(venture_id, subject_kind, subject_id) DO UPDATE SET
				role = excluded.role,
				share_bp = excluded.share_bp,
				attribution = excluded.attribution,
				note = excluded.note`,
			linkID, ventureID, subjectKind, subjectID, role, shareBp, attribution, nullableStr(note),
		); err != nil {
			return err
		}

		afterLink := VentureLinkSnapshot{
			LinkID:      linkID,
			VentureID:   ventureID,
			SubjectKind: subjectKind,
			SubjectID:   subjectID,
			Role:        role,
			ShareBp:     shareBp,
			Attribution: attribution,
			Note:        note,
		}
		afterVenture := beforeVenture
		afterVenture.Revision = beforeVenture.Revision + 1
		afterVenture.UpdatedAt = &nowStr

		// 2. Audit write (same sql.Tx).
		beforeHash := HashSnapshot(struct {
			Venture VentureSnapshot      `json:"venture"`
			Link    *VentureLinkSnapshot `json:"link"`
		}{Venture: beforeVenture, Link: beforeLink})
		afterHash := HashSnapshot(struct {
			Venture VentureSnapshot      `json:"venture"`
			Link    *VentureLinkSnapshot `json:"link"`
		}{Venture: afterVenture, Link: &afterLink})

		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionVentureLink,
			PermissionUsed:   "C",
			ResourceRefs:     []string{ventureID, linkID, subjectID},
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

		// 3. Changelog write (same sql.Tx; advances parent venture revision).
		changePayload := struct {
			Intent     string               `json:"intent"`
			BeforeLink *VentureLinkSnapshot `json:"before_link"`
			AfterLink  VentureLinkSnapshot  `json:"after_link"`
			Venture    VentureSnapshot      `json:"venture"`
			Reason     string               `json:"reason,omitempty"`
		}{Intent: "link", BeforeLink: beforeLink, AfterLink: afterLink, Venture: afterVenture, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "venture", ventureID, "update", afterVenture.Revision, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		linkCopy := afterLink
		result = VentureLinkWriteResult{
			VentureID:        ventureID,
			LinkID:           linkID,
			Revision:         afterVenture.Revision,
			AuditID:          auditEntry.AuditID,
			BeforeHash:       auditEntry.BeforeHash,
			AfterHash:        auditEntry.AfterHash,
			PrevEventHash:    auditEntry.PrevEventHash,
			EventHash:        auditEntry.EventHash,
			ChangeID:         changeID,
			ChangeSeq:        changeSeq,
			OccurredAt:       nowStr,
			IdempotentReplay: false,
			Link:             &linkCopy,
			Venture:          afterVenture,
		}

		// 4. Durable idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, ActionVentureLink, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return VentureLinkWriteResult{}, MapError(err)
	}
	return result, nil
}

// UnlinkVentureSubject detaches a subject link from a venture inside one
// transaction, freeing its share_bp allocation for other ventures while
// preserving both the venture and the subject records.
func (a *App) UnlinkVentureSubject(ctx context.Context, ventureID, subjectKind, subjectID string, req VentureUnlinkRequest) (VentureLinkWriteResult, error) {
	if err := a.requireStore(); err != nil {
		return VentureLinkWriteResult{}, err
	}
	ventureID = strings.TrimSpace(ventureID)
	if ventureID == "" {
		return VentureLinkWriteResult{}, NewError(CodeInvalidArgument, false, "venture_id 必填").WithDetail("field", "venture_id")
	}
	subjectKind = strings.ToLower(strings.TrimSpace(subjectKind))
	if !validVentureSubjectKind(subjectKind) {
		return VentureLinkWriteResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的 subject_kind: %q", subjectKind)).WithDetail("field", "subject_kind")
	}
	subjectID = strings.TrimSpace(subjectID)
	if subjectID == "" {
		return VentureLinkWriteResult{}, NewError(CodeInvalidArgument, false, "subject_id 必填").WithDetail("field", "subject_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return VentureLinkWriteResult{}, err
	}
	if req.ExpectedRevision <= 0 {
		return VentureLinkWriteResult{}, NewError(CodeInvalidArgument, false, "取消挂载必须提供正整数 expected_revision").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return VentureLinkWriteResult{}, err
	}
	reason := strings.TrimSpace(req.Reason)

	inputHash := HashSnapshot(struct {
		Action           string   `json:"action"`
		VentureID        string   `json:"venture_id"`
		SubjectKind      string   `json:"subject_kind"`
		SubjectID        string   `json:"subject_id"`
		ExpectedRevision int      `json:"expected_revision"`
		ActorType        string   `json:"actor_type"`
		ActorID          string   `json:"actor_id"`
		Entrypoint       string   `json:"entrypoint"`
		Reason           string   `json:"reason"`
		EvidenceRefs     []string `json:"evidence_refs"`
	}{
		Action:           ActionVentureUnlink,
		VentureID:        ventureID,
		SubjectKind:      subjectKind,
		SubjectID:        subjectID,
		ExpectedRevision: req.ExpectedRevision,
		ActorType:        actor.Type,
		ActorID:          actor.ID,
		Entrypoint:       actor.Entrypoint,
		Reason:           reason,
		EvidenceRefs:     req.EvidenceRefs,
	})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var result VentureLinkWriteResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[VentureLinkWriteResult](ctx, tx, ActionVentureUnlink, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			result = saved
			return nil
		}

		beforeVenture, err := loadVentureSnapshot(ctx, tx, ventureID)
		if err != nil {
			return err
		}
		if beforeVenture.Revision != req.ExpectedRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", req.ExpectedRevision, beforeVenture.Revision)).
				WithDetail("venture_id", ventureID)
		}

		beforeLink, err := loadVentureLinkSnapshot(ctx, tx, ventureID, subjectKind, subjectID)
		if err != nil {
			return err
		}
		if beforeLink == nil {
			return NewError(CodeNotFound, false, fmt.Sprintf("找不到挂载关联 %s/%s/%s", ventureID, subjectKind, subjectID)).
				WithDetail("venture_id", ventureID).WithDetail("subject_id", subjectID)
		}

		// 1. Remove association edge (venture and subject rows stay intact).
		res, err := tx.ExecContext(ctx, `
			DELETE FROM venture_link
			WHERE venture_id = ? AND subject_kind = ? AND subject_id = ?`,
			ventureID, subjectKind, subjectID,
		)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil {
			return err
		} else if n != 1 {
			return NewError(CodeNotFound, false, "关联记录已不存在").WithDetail("venture_id", ventureID)
		}

		afterVenture := beforeVenture
		afterVenture.Revision = beforeVenture.Revision + 1
		afterVenture.UpdatedAt = &nowStr

		// 2. Audit write (same sql.Tx).
		beforeHash := HashSnapshot(struct {
			Venture VentureSnapshot      `json:"venture"`
			Link    *VentureLinkSnapshot `json:"link"`
		}{Venture: beforeVenture, Link: beforeLink})
		afterHash := HashSnapshot(struct {
			Venture VentureSnapshot      `json:"venture"`
			Link    *VentureLinkSnapshot `json:"link"`
		}{Venture: afterVenture, Link: nil})

		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionVentureUnlink,
			PermissionUsed:   "C",
			ResourceRefs:     []string{ventureID, beforeLink.LinkID, subjectID},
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

		// 3. Changelog write (same sql.Tx).
		changePayload := struct {
			Intent     string               `json:"intent"`
			BeforeLink *VentureLinkSnapshot `json:"before_link"`
			Venture    VentureSnapshot      `json:"venture"`
			Reason     string               `json:"reason,omitempty"`
		}{Intent: "unlink", BeforeLink: beforeLink, Venture: afterVenture, Reason: reason}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "venture", ventureID, "update", afterVenture.Revision, changePayload, auditEntry.AuditID, key, actor, nowStr)
		if err != nil {
			return err
		}

		result = VentureLinkWriteResult{
			VentureID:        ventureID,
			LinkID:           beforeLink.LinkID,
			Revision:         afterVenture.Revision,
			AuditID:          auditEntry.AuditID,
			BeforeHash:       auditEntry.BeforeHash,
			AfterHash:        auditEntry.AfterHash,
			PrevEventHash:    auditEntry.PrevEventHash,
			EventHash:        auditEntry.EventHash,
			ChangeID:         changeID,
			ChangeSeq:        changeSeq,
			OccurredAt:       nowStr,
			IdempotentReplay: false,
			Link:             nil,
			Venture:          afterVenture,
		}

		// 4. Durable idempotency receipt (same sql.Tx).
		return saveIdempotency(ctx, tx, ActionVentureUnlink, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		return VentureLinkWriteResult{}, MapError(err)
	}
	return result, nil
}

// GetVenture returns the current persisted snapshot of a venture (with revision).
func (a *App) GetVenture(ctx context.Context, ventureID string) (VentureSnapshot, error) {
	if err := a.requireStore(); err != nil {
		return VentureSnapshot{}, err
	}
	ventureID = strings.TrimSpace(ventureID)
	if ventureID == "" {
		return VentureSnapshot{}, NewError(CodeInvalidArgument, false, "venture_id 必填").WithDetail("field", "venture_id")
	}
	var snap VentureSnapshot
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		snap, err = loadVentureSnapshot(ctx, tx, ventureID)
		return err
	})
	if err != nil {
		return VentureSnapshot{}, MapError(err)
	}
	return snap, nil
}

// ListVentures queries persisted ventures (including archived/ended rows)
// with their current optimistic-locking revisions.
func (a *App) ListVentures(ctx context.Context, q ListVenturesQuery) (ListVenturesPayload, error) {
	if err := a.requireStore(); err != nil {
		return ListVenturesPayload{}, err
	}
	status := strings.ToLower(strings.TrimSpace(q.Status))
	if status != "" && status != "all" && !validVentureStatus(status) {
		return ListVenturesPayload{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的事业状态过滤: %q", q.Status)).WithDetail("field", "status")
	}
	kind := strings.ToLower(strings.TrimSpace(q.Kind))
	if kind != "" && kind != "all" && !validVentureKind(kind) {
		return ListVenturesPayload{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的事业类型过滤: %q", q.Kind)).WithDetail("field", "kind")
	}
	limit, err := normalizeListLimit(q.Limit)
	if err != nil {
		return ListVenturesPayload{}, err
	}

	var conds []string
	var args []any
	if status != "" && status != "all" {
		conds = append(conds, "status = ?")
		args = append(args, status)
	}
	if kind != "" && kind != "all" {
		conds = append(conds, "kind = ?")
		args = append(args, kind)
	}
	whereClause := ""
	if len(conds) > 0 {
		whereClause = " WHERE " + strings.Join(conds, " AND ")
	}

	out := ListVenturesPayload{Items: []VentureSnapshot{}}
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM venture`+whereClause, args...).Scan(&out.Total); err != nil {
			return err
		}
		queryArgs := append(append([]any{}, args...), limit)
		rows, err := tx.QueryContext(ctx, `
			SELECT venture_id, name, kind, started_on, ended_on, status, revenue_target_minor, notes, created_at
			FROM venture`+whereClause+`
			ORDER BY created_at ASC, venture_id ASC
			LIMIT ?`, queryArgs...,
		)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var v VentureSnapshot
			var endedOn, notes sql.NullString
			var revTarget sql.NullInt64
			if err := rows.Scan(&v.VentureID, &v.Name, &v.Kind, &v.StartedOn, &endedOn, &v.Status, &revTarget, &notes, &v.CreatedAt); err != nil {
				return err
			}
			if endedOn.Valid {
				s := endedOn.String
				v.EndedOn = &s
			}
			if revTarget.Valid {
				n := revTarget.Int64
				v.RevenueTargetMinor = &n
			}
			if notes.Valid {
				s := notes.String
				v.Notes = &s
			}
			out.Items = append(out.Items, v)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		for i := range out.Items {
			rev, updatedAt, err := entityRevisionAndUpdated(ctx, tx, "venture", out.Items[i].VentureID)
			if err != nil {
				return err
			}
			out.Items[i].Revision = rev
			out.Items[i].UpdatedAt = updatedAt
		}
		return nil
	})
	if err != nil {
		return ListVenturesPayload{}, MapError(err)
	}
	return out, nil
}

// ListVentureLinks lists all subject links attached to a venture.
func (a *App) ListVentureLinks(ctx context.Context, ventureID string) ([]VentureLinkSnapshot, error) {
	if err := a.requireStore(); err != nil {
		return nil, err
	}
	ventureID = strings.TrimSpace(ventureID)
	if ventureID == "" {
		return nil, NewError(CodeInvalidArgument, false, "venture_id 必填").WithDetail("field", "venture_id")
	}
	out := []VentureLinkSnapshot{}
	err := a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `
			SELECT link_id, venture_id, subject_kind, subject_id, role, share_bp, attribution, note
			FROM venture_link
			WHERE venture_id = ?
			ORDER BY subject_kind ASC, subject_id ASC, link_id ASC`, ventureID,
		)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var l VentureLinkSnapshot
			var note sql.NullString
			if err := rows.Scan(&l.LinkID, &l.VentureID, &l.SubjectKind, &l.SubjectID, &l.Role, &l.ShareBp, &l.Attribution, &note); err != nil {
				return err
			}
			if note.Valid {
				s := note.String
				l.Note = &s
			}
			out = append(out, l)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, MapError(err)
	}
	return out, nil
}
