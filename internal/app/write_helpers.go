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

// writeActorFields carries the common actor/idempotency/revision fields shared by domain write requests.
type writeActorFields struct {
	IdempotencyKey   string
	ExpectedRevision int
	ActorType        string
	ActorID          string
	Entrypoint       string
	TraceID          string
}

// preparedWrite holds validated store/idempotency/actor/clock context for a transactional write.
type preparedWrite struct {
	key    string
	actor  resolvedActor
	now    time.Time
	nowStr string
}

func (a *App) prepareWrite(meta writeActorFields, requireRev bool, revErrMsg string) (preparedWrite, error) {
	if err := a.requireStore(); err != nil {
		return preparedWrite{}, err
	}
	key, err := validateIdempotencyKey(meta.IdempotencyKey)
	if err != nil {
		return preparedWrite{}, err
	}
	if requireRev && meta.ExpectedRevision <= 0 {
		return preparedWrite{}, NewError(CodeInvalidArgument, false, revErrMsg).WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(meta.ActorType, meta.ActorID, meta.Entrypoint, meta.TraceID)
	if err != nil {
		return preparedWrite{}, err
	}
	now := a.now().In(model.Shanghai)
	return preparedWrite{
		key:    key,
		actor:  actor,
		now:    now,
		nowStr: now.Format(time.RFC3339Nano),
	}, nil
}

func requireEntityID(field, raw string) (string, error) {
	id := strings.TrimSpace(raw)
	if id == "" {
		return "", NewError(CodeInvalidArgument, false, field+" 必填").WithDetail("field", field)
	}
	return id, nil
}

func checkExpectedRevision(detailField, entityID string, actual, expected int) error {
	if actual != expected {
		return NewError(CodeRevisionConflict, false, fmt.Sprintf("版本冲突：期望 revision=%d，当前 revision=%d", expected, actual)).
			WithDetail(detailField, entityID)
	}
	return nil
}

func normalizeCurrencyOrDefault(raw, defaultCurrency string) (string, error) {
	c := strings.ToUpper(strings.TrimSpace(raw))
	if c == "" {
		c = defaultCurrency
	}
	if !validCurrency(c) {
		return "", NewError(CodeInvalidArgument, false, fmt.Sprintf("币种格式无效: %q", c)).WithDetail("field", "currency")
	}
	return c, nil
}

func requireRowExists(ctx context.Context, tx *sql.Tx, query, arg, notFoundMsg, detailField string) error {
	var exists bool
	if err := tx.QueryRowContext(ctx, query, arg).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		return NewError(CodeNotFound, false, notFoundMsg).WithDetail(detailField, arg)
	}
	return nil
}

// runIdempotentTx executes one audited write transaction with durable idempotency replay and MapError wrapping.
func runIdempotentTx[R any](
	ctx context.Context,
	a *App,
	action, key string,
	actor resolvedActor,
	inputHash, nowStr string,
	markReplay func(*R),
	fn func(tx *sql.Tx) (R, error),
) (R, error) {
	var result R
	err := a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if saved, hit, err := lookupIdempotency[R](ctx, tx, action, key, inputHash); err != nil {
			return err
		} else if hit {
			if markReplay != nil {
				markReplay(&saved)
			}
			result = saved
			return nil
		}
		out, err := fn(tx)
		if err != nil {
			return err
		}
		result = out
		return saveIdempotency(ctx, tx, action, key, actor, inputHash, result, nowStr)
	})
	if err != nil {
		var zero R
		return zero, MapError(err)
	}
	return result, nil
}

// auditChangeSpec describes the paired audit_events + changelog append executed inside a write tx.
type auditChangeSpec struct {
	Action           string
	Permission       string
	EntityType       string
	EntityID         string
	Op               string
	Revision         int
	ExpectedRevision int
	AuditKey         string
	ResourceRefs     []string
	EvidenceRefs     []string
	BeforeHash       string
	AfterHash        string
	ChangePayload    any
}

// committedAudit carries the durable audit + changelog receipt fields returned by write endpoints.
type committedAudit struct {
	Audit     AuditEntry
	ChangeID  string
	ChangeSeq int64
}

func (a *App) commitAuditAndChangelog(
	ctx context.Context,
	tx *sql.Tx,
	w preparedWrite,
	spec auditChangeSpec,
) (committedAudit, error) {
	refs := spec.ResourceRefs
	if len(refs) == 0 {
		refs = []string{spec.EntityID}
	}
	auditKey := spec.AuditKey
	if auditKey == "" {
		auditKey = w.key
	}
	auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
		TraceID:          w.actor.TraceID,
		ActorID:          w.actor.ID,
		ActorType:        w.actor.Type,
		Entrypoint:       w.actor.Entrypoint,
		Action:           spec.Action,
		PermissionUsed:   spec.Permission,
		ResourceRefs:     refs,
		EvidenceRefs:     spec.EvidenceRefs,
		IdempotencyKey:   auditKey,
		ExpectedRevision: spec.ExpectedRevision,
		BeforeHash:       spec.BeforeHash,
		AfterHash:        spec.AfterHash,
		OccurredAt:       w.nowStr,
	})
	if err != nil {
		return committedAudit{}, err
	}
	changeID, changeSeq, err := appendChangelog(
		ctx, tx, spec.EntityType, spec.EntityID, spec.Op, spec.Revision,
		spec.ChangePayload, auditEntry.AuditID, w.key, w.actor, w.nowStr,
	)
	if err != nil {
		return committedAudit{}, err
	}
	return committedAudit{Audit: auditEntry, ChangeID: changeID, ChangeSeq: changeSeq}, nil
}

// loadRowOrNotFound maps sql.ErrNoRows to a domain CodeNotFound error.
func mapNotFoundErr(err error, msg, detailField, id string) error {
	if errors.Is(err, sql.ErrNoRows) {
		return NewError(CodeNotFound, false, msg).WithDetail(detailField, id)
	}
	return err
}
