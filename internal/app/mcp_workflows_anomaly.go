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

// --- R/D/C: anomalies.list / triage_draft / confirm_triage ---

// AnomalyQuery filters persisted event_cases (spec/agent-api.md §3).
type AnomalyQuery struct {
	Status   string `json:"status,omitempty"`
	Severity string `json:"severity,omitempty"`
	Kind     string `json:"kind,omitempty"`
	Since    string `json:"since,omitempty"`
	Cursor   string `json:"cursor,omitempty"`
	PageSize int    `json:"page_size,omitempty"`
}

// AnomalyQueryResult is returned by App.QueryAnomalies.
type AnomalyQueryResult struct {
	Items      []model.EventCase `json:"items"`
	Total      int               `json:"total"`
	NextCursor *string           `json:"next_cursor"`
	Coverage   model.Coverage    `json:"coverage"`
	AsOf       time.Time         `json:"-"`
}

type anomalyCursor struct {
	DetectedAt string `json:"d"`
	CaseID     string `json:"i"`
}

// QueryAnomalies queries event_cases newest-first with cursor pagination.
func (a *App) QueryAnomalies(ctx context.Context, q AnomalyQuery) (AnomalyQueryResult, error) {
	if err := a.requireStore(); err != nil {
		return AnomalyQueryResult{}, err
	}
	asOf := a.now().In(model.Shanghai)

	status := strings.ToLower(strings.TrimSpace(q.Status))
	switch status {
	case "", "all", "detected", "open", "resolved", "ignored", "observing", "archived":
	default:
		return AnomalyQueryResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的异常状态: %q", q.Status)).WithDetail("field", "status")
	}
	severity := strings.ToLower(strings.TrimSpace(q.Severity))
	switch severity {
	case "", "all", "urgent", "attention", "notice":
	default:
		return AnomalyQueryResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的异常级别: %q", q.Severity)).WithDetail("field", "severity")
	}
	kind := strings.ToLower(strings.TrimSpace(q.Kind))
	sinceT, hasSince, err := parseRangeBoundary("since", q.Since, false)
	if err != nil {
		return AnomalyQueryResult{}, err
	}
	pageSize, err := normalizePageSize(q.PageSize)
	if err != nil {
		return AnomalyQueryResult{}, err
	}

	var cur *anomalyCursor
	if strings.TrimSpace(q.Cursor) != "" {
		c, err := decodeCursor[anomalyCursor]("ecur_", strings.TrimSpace(q.Cursor))
		if err != nil || c.CaseID == "" {
			return AnomalyQueryResult{}, NewError(CodeInvalidArgument, false, "cursor 无效或已损坏").WithDetail("field", "cursor")
		}
		cur = &c
	}

	out := AnomalyQueryResult{Items: []model.EventCase{}, Coverage: model.EmptyCoverage(), AsOf: asOf}
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		sources, err := loadSourcesTx(ctx, tx)
		if err != nil {
			return err
		}
		out.Coverage = computeCoverage(sources, earliestCoverageStart(sources, asOf), dayStartShanghai(asOf))

		rows, err := tx.QueryContext(ctx, `
			SELECT case_id, kind, severity, status, resource_refs, dedupe_key, detected_at, revision
			FROM event_cases
			ORDER BY detected_at DESC, case_id DESC`)
		if err != nil {
			return err
		}
		defer rows.Close()

		var matched []model.EventCase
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
			if status != "" && status != "all" && c.Status != status {
				continue
			}
			if severity != "" && severity != "all" && c.Severity != severity {
				continue
			}
			if kind != "" && c.Kind != kind {
				continue
			}
			if hasSince {
				dt, ok, err := parseRangeBoundary("detected_at", c.DetectedAt, false)
				if err != nil || !ok || dt.Before(sinceT) {
					continue
				}
			}
			matched = append(matched, c)
		}
		if err := rows.Err(); err != nil {
			return err
		}

		out.Total = len(matched)
		for _, item := range matched {
			if cur != nil {
				if item.DetectedAt > cur.DetectedAt || (item.DetectedAt == cur.DetectedAt && item.CaseID >= cur.CaseID) {
					continue
				}
			}
			if len(out.Items) == pageSize {
				last := out.Items[len(out.Items)-1]
				next := encodeCursor("ecur_", anomalyCursor{DetectedAt: last.DetectedAt, CaseID: last.CaseID})
				out.NextCursor = &next
				break
			}
			out.Items = append(out.Items, item)
		}
		return nil
	})
	if err != nil {
		return AnomalyQueryResult{}, MapError(err)
	}
	return out, nil
}

// AnomalyTriageDraftRequest creates a D-level staged triage proposal for an anomaly.
type AnomalyTriageDraftRequest struct {
	AnomalyID      string   `json:"anomaly_id"`
	Disposition    string   `json:"disposition"` // ignore|link|split|request_review
	Links          []string `json:"links,omitempty"`
	Note           string   `json:"note,omitempty"`
	IdempotencyKey string   `json:"idempotency_key"`
	ActorType      string   `json:"actor_type,omitempty"`
	ActorID        string   `json:"actor_id,omitempty"`
	Entrypoint     string   `json:"entrypoint,omitempty"`
	TraceID        string   `json:"trace_id,omitempty"`
}

// AnomalyTriageDraftResult is returned by DraftAnomalyTriage.
type AnomalyTriageDraftResult struct {
	TriageDraftID       string          `json:"triage_draft_id"`
	AnomalyID           string          `json:"anomaly_id"`
	ExpectedRevision    int             `json:"expected_revision"`
	ProposedDisposition string          `json:"proposed_disposition"`
	TargetStatus        string          `json:"target_status"`
	Links               []string        `json:"links"`
	Note                string          `json:"note"`
	Evidence            []string        `json:"evidence"`
	Before              model.EventCase `json:"before"`
	AuditID             string          `json:"audit_id"`
	AfterHash           string          `json:"after_hash"`
	EventHash           string          `json:"event_hash"`
	OccurredAt          string          `json:"occurred_at"`
	IdempotentReplay    bool            `json:"idempotent_replay"`
}

// ConfirmAnomalyTriageRequest confirms a staged anomaly triage draft using a
// single-use confirmation_token and expected_revision.
type ConfirmAnomalyTriageRequest struct {
	TriageDraftID     string `json:"triage_draft_id"`
	ConfirmationToken string `json:"confirmation_token"`
	ExpectedRevision  int    `json:"expected_revision"`
	ActorType         string `json:"actor_type,omitempty"`
	ActorID           string `json:"actor_id,omitempty"`
	Entrypoint        string `json:"entrypoint,omitempty"`
	TraceID           string `json:"trace_id,omitempty"`
}

// ConfirmAnomalyTriageResult is returned by ConfirmAnomalyTriage.
type ConfirmAnomalyTriageResult struct {
	AnomalyID      string          `json:"anomaly_id"`
	TriageRecordID string          `json:"triage_record_id"`
	Disposition    string          `json:"disposition"`
	Status         string          `json:"status"`
	Revision       int             `json:"revision"`
	Anomaly        model.EventCase `json:"anomaly"`
	TokenID        string          `json:"token_id"`
	ConfirmedBy    string          `json:"confirmed_by"`
	AuditID        string          `json:"audit_id"`
	BeforeHash     string          `json:"before_hash"`
	AfterHash      string          `json:"after_hash"`
	PrevEventHash  string          `json:"prev_event_hash,omitempty"`
	EventHash      string          `json:"event_hash"`
	ChangeID       string          `json:"change_id"`
	ChangeSeq      int64           `json:"change_seq"`
	OccurredAt     string          `json:"occurred_at"`
}

type anomalyTriageStoredPayload struct {
	Disposition string   `json:"disposition"`
	Links       []string `json:"links"`
	Note        string   `json:"note"`
}

func targetStatusForDisposition(disposition string) (string, error) {
	switch disposition {
	case "ignore":
		return "ignored", nil
	case "link", "split":
		return "resolved", nil
	case "request_review":
		return "observing", nil
	default:
		return "", NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的异常处置方式: %q（可选 ignore|link|split|request_review）", disposition)).WithDetail("field", "disposition")
	}
}

// DraftAnomalyTriage creates a D-level triage proposal without modifying event_cases.
func (a *App) DraftAnomalyTriage(ctx context.Context, req AnomalyTriageDraftRequest) (AnomalyTriageDraftResult, error) {
	if err := a.requireStore(); err != nil {
		return AnomalyTriageDraftResult{}, err
	}
	anomalyID := strings.TrimSpace(req.AnomalyID)
	if anomalyID == "" {
		return AnomalyTriageDraftResult{}, NewError(CodeInvalidArgument, false, "anomaly_id 必填").WithDetail("field", "anomaly_id")
	}
	key, err := validateIdempotencyKey(req.IdempotencyKey)
	if err != nil {
		return AnomalyTriageDraftResult{}, err
	}
	disposition := strings.ToLower(strings.TrimSpace(req.Disposition))
	targetStatus, err := targetStatusForDisposition(disposition)
	if err != nil {
		return AnomalyTriageDraftResult{}, err
	}
	links, err := cleanIDFilter("links", req.Links)
	if err != nil {
		return AnomalyTriageDraftResult{}, err
	}
	if links == nil {
		links = []string{}
	}
	if (disposition == "link" || disposition == "split") && len(links) == 0 {
		return AnomalyTriageDraftResult{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("disposition=%s 必须提供至少一个 links 引用", disposition)).WithDetail("field", "links")
	}
	note := strings.TrimSpace(req.Note)
	if len(note) > 4096 {
		return AnomalyTriageDraftResult{}, NewError(CodeInvalidArgument, false, "note 长度超过 4096 字节上限").WithDetail("field", "note")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return AnomalyTriageDraftResult{}, err
	}

	payload := anomalyTriageStoredPayload{
		Disposition: disposition,
		Links:       links,
		Note:        note,
	}
	inputHash := HashSnapshot(struct {
		Action     string                     `json:"action"`
		AnomalyID  string                     `json:"anomaly_id"`
		ActorType  string                     `json:"actor_type"`
		ActorID    string                     `json:"actor_id"`
		Entrypoint string                     `json:"entrypoint"`
		Payload    anomalyTriageStoredPayload `json:"payload"`
	}{Action: ActionAnomalyTriageDraft, AnomalyID: anomalyID, ActorType: actor.Type, ActorID: actor.ID, Entrypoint: actor.Entrypoint, Payload: payload})

	nowStr := a.now().In(model.Shanghai).Format(time.RFC3339Nano)
	var out AnomalyTriageDraftResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureMCPWorkflowSchema(ctx, tx); err != nil {
			return err
		}
		if saved, hit, err := lookupIdempotency[AnomalyTriageDraftResult](ctx, tx, ActionAnomalyTriageDraft, key, inputHash); err != nil {
			return err
		} else if hit {
			saved.IdempotentReplay = true
			out = saved
			return nil
		}

		before, err := loadAnomalyTx(ctx, tx, anomalyID)
		if err != nil {
			return err
		}
		if before.Status == "archived" {
			return NewError(CodeInvalidArgument, false, "已归档异常不可再分诊").WithDetail("anomaly_id", anomalyID)
		}

		draftID := "trgd_" + model.NewRequestID()
		evidence := append([]string{}, before.ResourceRefs...)
		seenEv := map[string]bool{}
		for _, r := range evidence {
			seenEv[r] = true
		}
		for _, l := range links {
			if !seenEv[l] {
				evidence = append(evidence, l)
				seenEv[l] = true
			}
		}

		payloadBytes, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		previewBytes, err := json.Marshal(struct {
			Before       model.EventCase `json:"before"`
			TargetStatus string          `json:"target_status"`
			Evidence     []string        `json:"evidence"`
		}{Before: before, TargetStatus: targetStatus, Evidence: evidence})
		if err != nil {
			return err
		}

		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionAnomalyTriageDraft,
			PermissionUsed:   "D",
			ResourceRefs:     []string{anomalyID, draftID},
			EvidenceRefs:     evidence,
			IdempotencyKey:   key,
			ExpectedRevision: before.Revision,
			BeforeHash:       HashSnapshot(before),
			AfterHash:        HashSnapshot(payload),
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		if _, err := tx.ExecContext(ctx, `
			INSERT INTO app_workflow_drafts(
				draft_id, kind, target_id, base_revision, state, idempotency_key,
				actor_type, actor_id, entrypoint, payload_json, preview_json,
				audit_id, applied_audit_id, created_at, updated_at
			) VALUES (?, 'anomaly_triage', ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
			draftID, anomalyID, before.Revision, key,
			actor.Type, actor.ID, actor.Entrypoint, string(payloadBytes), string(previewBytes),
			auditEntry.AuditID, nowStr, nowStr,
		); err != nil {
			return err
		}

		out = AnomalyTriageDraftResult{
			TriageDraftID:       draftID,
			AnomalyID:           anomalyID,
			ExpectedRevision:    before.Revision,
			ProposedDisposition: disposition,
			TargetStatus:        targetStatus,
			Links:               links,
			Note:                note,
			Evidence:            evidence,
			Before:              before,
			AuditID:             auditEntry.AuditID,
			AfterHash:           auditEntry.AfterHash,
			EventHash:           auditEntry.EventHash,
			OccurredAt:          nowStr,
			IdempotentReplay:    false,
		}
		return saveIdempotency(ctx, tx, ActionAnomalyTriageDraft, key, actor, inputHash, out, nowStr)
	})
	if err != nil {
		return AnomalyTriageDraftResult{}, MapError(err)
	}
	return out, nil
}

// ConfirmAnomalyTriage confirms a staged anomaly triage draft using a single-use
// confirmation_token and expected_revision without deleting or overwriting history.
func (a *App) ConfirmAnomalyTriage(ctx context.Context, req ConfirmAnomalyTriageRequest) (ConfirmAnomalyTriageResult, error) {
	if err := a.requireStore(); err != nil {
		return ConfirmAnomalyTriageResult{}, err
	}
	draftID := strings.TrimSpace(req.TriageDraftID)
	if strings.TrimSpace(req.ConfirmationToken) == "" {
		return ConfirmAnomalyTriageResult{}, requireConfirmationError(ActionConfirmAnomalyTriage, draftID, req.ExpectedRevision)
	}
	if draftID == "" {
		return ConfirmAnomalyTriageResult{}, NewError(CodeInvalidArgument, false, "triage_draft_id 必填").WithDetail("field", "triage_draft_id")
	}
	if req.ExpectedRevision <= 0 {
		return ConfirmAnomalyTriageResult{}, NewError(CodeInvalidArgument, false, "expected_revision 必须为正整数").WithDetail("field", "expected_revision")
	}
	actor, err := a.resolveActorFields(req.ActorType, req.ActorID, req.Entrypoint, req.TraceID)
	if err != nil {
		return ConfirmAnomalyTriageResult{}, err
	}

	now := a.now().In(model.Shanghai)
	nowStr := now.Format(time.RFC3339Nano)

	var out ConfirmAnomalyTriageResult
	err = a.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := ensureMCPWorkflowSchema(ctx, tx); err != nil {
			return err
		}
		if err := checkTokenNotReusedOrInvalidTx(ctx, tx, req.ConfirmationToken, ActionConfirmAnomalyTriage, draftID, req.ExpectedRevision, now); err != nil {
			return err
		}

		draft, err := loadWorkflowDraftTx(ctx, tx, draftID, "anomaly_triage")
		if err != nil {
			return err
		}
		if draft.State != "pending" {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("异常分诊草稿 %s 当前状态为 %s，无法确认", draftID, draft.State)).WithDetail("triage_draft_id", draftID)
		}

		before, err := loadAnomalyTx(ctx, tx, draft.TargetID)
		if err != nil {
			return err
		}
		if before.Revision != draft.BaseRevision {
			return NewError(CodeRevisionConflict, false, fmt.Sprintf("异常 %s 在预览后已变更（草稿基于 revision=%d，当前 revision=%d），请重新预览", draft.TargetID, draft.BaseRevision, before.Revision)).
				WithDetail("anomaly_id", draft.TargetID)
		}

		summaryHash := HashSnapshot(struct {
			DraftID     string          `json:"draft_id"`
			TargetID    string          `json:"target_id"`
			PayloadJSON string          `json:"payload_json"`
			Anomaly     model.EventCase `json:"anomaly"`
		}{DraftID: draft.DraftID, TargetID: draft.TargetID, PayloadJSON: draft.PayloadJSON, Anomaly: before})

		tok, err := verifyConfirmationTokenTx(ctx, tx, req.ConfirmationToken, ActionConfirmAnomalyTriage, draftID, req.ExpectedRevision, before.Revision, summaryHash, now)
		if err != nil {
			return err
		}

		var payload anomalyTriageStoredPayload
		if err := json.Unmarshal([]byte(draft.PayloadJSON), &payload); err != nil {
			return err
		}
		targetStatus, err := targetStatusForDisposition(payload.Disposition)
		if err != nil {
			return err
		}

		mergedRefs := append([]string{}, before.ResourceRefs...)
		seen := map[string]bool{}
		for _, r := range mergedRefs {
			seen[r] = true
		}
		for _, l := range payload.Links {
			if !seen[l] {
				mergedRefs = append(mergedRefs, l)
				seen[l] = true
			}
		}

		after := before
		after.Status = targetStatus
		after.ResourceRefs = mergedRefs
		after.Revision = before.Revision + 1

		mergedRefsJSON, err := json.Marshal(mergedRefs)
		if err != nil {
			return err
		}

		// 1. Update event_cases via CAS (NEVER DELETE).
		res, err := tx.ExecContext(ctx, `
			UPDATE event_cases
			SET status = ?, resource_refs = ?, revision = revision + 1
			WHERE case_id = ? AND revision = ?`,
			after.Status, string(mergedRefsJSON), before.CaseID, req.ExpectedRevision,
		)
		if err != nil {
			return err
		}
		if n, err := res.RowsAffected(); err != nil {
			return err
		} else if n != 1 {
			return NewError(CodeRevisionConflict, false, "并发处置异常导致版本冲突").WithDetail("anomaly_id", before.CaseID)
		}

		// 2. Hash-chained audit event.
		auditKey := "confirm:" + tok.TokenID
		beforeHash := HashSnapshot(before)
		afterHash := HashSnapshot(after)
		auditEntry, err := a.auditWriter.Append(ctx, tx, AuditRecord{
			TraceID:          actor.TraceID,
			ActorID:          actor.ID,
			ActorType:        actor.Type,
			Entrypoint:       actor.Entrypoint,
			Action:           ActionAnomalyConfirmTriage,
			PermissionUsed:   "C",
			ResourceRefs:     []string{before.CaseID, draftID},
			EvidenceRefs:     append([]string{draft.AuditID, tok.TokenID}, mergedRefs...),
			IdempotencyKey:   auditKey,
			ExpectedRevision: req.ExpectedRevision,
			BeforeHash:       beforeHash,
			AfterHash:        afterHash,
			OccurredAt:       nowStr,
		})
		if err != nil {
			return err
		}

		// 3. Append immutable triage history record.
		triageRecordID := "trgr_" + model.NewRequestID()
		linksJSON, err := json.Marshal(payload.Links)
		if err != nil {
			return err
		}
		beforeJSON, err := json.Marshal(before)
		if err != nil {
			return err
		}
		afterJSON, err := json.Marshal(after)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO anomaly_triage_records(
				triage_record_id, case_id, triage_draft_id, disposition, links_json, note,
				before_json, after_json, revision_before, revision_after, audit_id, occurred_at
			) VALUES (?, ?, ?, ?, ?, nullif(?, ''), ?, ?, ?, ?, ?, ?)`,
			triageRecordID, before.CaseID, draftID, payload.Disposition, string(linksJSON), payload.Note,
			string(beforeJSON), string(afterJSON), before.Revision, after.Revision, auditEntry.AuditID, nowStr,
		); err != nil {
			return err
		}

		// 4. Mark draft applied & append changelog.
		if _, err := tx.ExecContext(ctx, `
			UPDATE app_workflow_drafts
			SET state = 'applied', applied_audit_id = ?, updated_at = ?
			WHERE draft_id = ? AND state = 'pending'`,
			auditEntry.AuditID, nowStr, draftID,
		); err != nil {
			return err
		}

		changePayload := struct {
			TriageRecordID string          `json:"triage_record_id"`
			TriageDraftID  string          `json:"triage_draft_id"`
			Disposition    string          `json:"disposition"`
			Links          []string        `json:"links"`
			Note           string          `json:"note,omitempty"`
			Before         model.EventCase `json:"before"`
			After          model.EventCase `json:"after"`
			TokenID        string          `json:"token_id"`
			ConfirmedBy    string          `json:"confirmed_by"`
		}{
			TriageRecordID: triageRecordID, TriageDraftID: draftID, Disposition: payload.Disposition,
			Links: payload.Links, Note: payload.Note, Before: before, After: after,
			TokenID: tok.TokenID, ConfirmedBy: tok.IssuedBy,
		}
		changeID, changeSeq, err := appendChangelog(ctx, tx, "anomaly", before.CaseID, "status_change", after.Revision, changePayload, auditEntry.AuditID, auditKey, actor, nowStr)
		if err != nil {
			return err
		}

		// 5. Burn confirmation token atomically.
		if err := consumeConfirmationTokenTx(ctx, tx, tok.TokenID, auditEntry.AuditID, nowStr); err != nil {
			return err
		}

		out = ConfirmAnomalyTriageResult{
			AnomalyID:      before.CaseID,
			TriageRecordID: triageRecordID,
			Disposition:    payload.Disposition,
			Status:         after.Status,
			Revision:       after.Revision,
			Anomaly:        after,
			TokenID:        tok.TokenID,
			ConfirmedBy:    tok.IssuedBy,
			AuditID:        auditEntry.AuditID,
			BeforeHash:     auditEntry.BeforeHash,
			AfterHash:      auditEntry.AfterHash,
			PrevEventHash:  auditEntry.PrevEventHash,
			EventHash:      auditEntry.EventHash,
			ChangeID:       changeID,
			ChangeSeq:      changeSeq,
			OccurredAt:     nowStr,
		}
		return nil
	})
	if err != nil {
		return ConfirmAnomalyTriageResult{}, MapError(err)
	}
	return out, nil
}
