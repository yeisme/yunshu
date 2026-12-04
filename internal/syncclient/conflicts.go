package syncclient

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

const (
	ActionSyncConflictAccept = "sync.conflict.accept"
	ActionSyncConflictReopen = "sync.conflict.reopen"
)

type conflictStatusTransition struct {
	ConflictID string `json:"conflict_id"`
	Status     string `json:"status"`
}

// AcceptConflicts marks the given recorded sync conflicts as "accepted" in
// SQLite and appends an immutable hash-chained audit_events record.
// Empty ids returns (0, nil). Already-accepted conflicts are treated idempotently.
func (c *Client) AcceptConflicts(ctx context.Context, ids []string) (int, error) {
	return c.transitionConflictStatuses(ctx, ids, "recorded", "accepted", ActionSyncConflictAccept)
}

// ReopenConflicts marks the given accepted sync conflicts back to "recorded" in
// SQLite and appends an immutable hash-chained audit_events record.
// Empty ids returns (0, nil). Already-recorded conflicts are treated idempotently.
func (c *Client) ReopenConflicts(ctx context.Context, ids []string) (int, error) {
	return c.transitionConflictStatuses(ctx, ids, "accepted", "recorded", ActionSyncConflictReopen)
}

func (c *Client) transitionConflictStatuses(
	ctx context.Context,
	ids []string,
	fromStatus string,
	toStatus string,
	auditAction string,
) (int, error) {
	if c == nil || c.store == nil {
		return 0, errors.New("syncclient: client is not initialized")
	}
	if len(ids) == 0 {
		return 0, nil
	}

	cleaned := make([]string, 0, len(ids))
	seen := make(map[string]struct{}, len(ids))
	for _, raw := range ids {
		id := strings.TrimSpace(raw)
		if id == "" {
			return 0, app.NewError(app.CodeInvalidArgument, false, "conflict_id 不能为空")
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		cleaned = append(cleaned, id)
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	nowStr := c.clock().In(model.Shanghai).Format(time.RFC3339Nano)
	actorID := strings.TrimSpace(c.deviceID)
	if actorID == "" {
		actorID = "local-user"
	}

	var updatedCount int
	err := c.store.WithTx(ctx, func(tx *sql.Tx) error {
		updatedIDs := make([]string, 0, len(cleaned))
		beforeStates := make([]conflictStatusTransition, 0, len(cleaned))
		afterStates := make([]conflictStatusTransition, 0, len(cleaned))

		for _, id := range cleaned {
			var curStatus string
			err := tx.QueryRowContext(ctx, `SELECT status FROM sync_conflicts WHERE conflict_id = ?`, id).Scan(&curStatus)
			if errors.Is(err, sql.ErrNoRows) {
				return app.NewError(app.CodeNotFound, false, fmt.Sprintf("找不到冲突记录: %s", id)).WithDetail("conflict_id", id)
			}
			if err != nil {
				return err
			}
			if curStatus == toStatus {
				continue
			}
			if curStatus != fromStatus {
				return app.NewError(
					app.CodeInvalidArgument,
					false,
					fmt.Sprintf("冲突 %s 当前状态为 %s，无法变更为 %s", id, curStatus, toStatus),
				).WithDetail("conflict_id", id)
			}

			res, err := tx.ExecContext(
				ctx,
				`UPDATE sync_conflicts SET status = ? WHERE conflict_id = ? AND status = ?`,
				toStatus, id, fromStatus,
			)
			if err != nil {
				return err
			}
			rowsAffected, err := res.RowsAffected()
			if err != nil {
				return err
			}
			if rowsAffected > 0 {
				updatedIDs = append(updatedIDs, id)
				beforeStates = append(beforeStates, conflictStatusTransition{ConflictID: id, Status: curStatus})
				afterStates = append(afterStates, conflictStatusTransition{ConflictID: id, Status: toStatus})
			}
		}

		if len(updatedIDs) == 0 {
			return nil
		}

		if _, err := (app.SQLAuditWriter{}).Append(ctx, tx, app.AuditRecord{
			ActorID:        actorID,
			ActorType:      "user",
			Entrypoint:     "ui",
			Action:         auditAction,
			PermissionUsed: "C",
			ResourceRefs:   updatedIDs,
			EvidenceRefs:   []string{},
			BeforeHash:     app.HashSnapshot(beforeStates),
			AfterHash:      app.HashSnapshot(afterStates),
			OccurredAt:     nowStr,
		}); err != nil {
			return err
		}

		updatedCount = len(updatedIDs)
		return nil
	})
	if err != nil {
		return 0, err
	}
	return updatedCount, nil
}

// OverrideConflictFields applies explicit per-field user choices ("local" | "remote")
// on a recorded or accepted sync conflict, writes the merged state through
// applyEntitySnapshotTx, appends an outgoing 'update' changelog row (so Push
// converges remote devices) + an immutable audit_events entry, and marks the
// conflict as "overridden".
func (c *Client) OverrideConflictFields(ctx context.Context, conflictID string, choices []ConflictFieldChoice) (OverrideConflictResult, error) {
	if c == nil || c.store == nil {
		return OverrideConflictResult{}, errors.New("syncclient: client is not initialized")
	}
	cid := strings.TrimSpace(conflictID)
	if cid == "" {
		return OverrideConflictResult{}, app.NewError(app.CodeInvalidArgument, false, "conflict_id 不能为空").WithDetail("field", "conflict_id")
	}
	if len(choices) == 0 {
		return OverrideConflictResult{}, app.NewError(app.CodeInvalidArgument, false, "choices 不能为空").WithDetail("field", "choices")
	}

	normalized := make([]ConflictFieldChoice, 0, len(choices))
	seenFields := make(map[string]struct{}, len(choices))
	for _, ch := range choices {
		field := strings.TrimSpace(ch.Field)
		if field == "" {
			return OverrideConflictResult{}, app.NewError(app.CodeInvalidArgument, false, "choice.field 不能为空").WithDetail("field", "choices")
		}
		if nonMergeableFields[field] {
			return OverrideConflictResult{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("字段 %q 为系统派生字段，不可覆盖", field)).WithDetail("field", field)
		}
		side := strings.ToLower(strings.TrimSpace(ch.Side))
		if side != "local" && side != "remote" {
			return OverrideConflictResult{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("无效的覆盖方向 %q（须为 local 或 remote）", ch.Side)).WithDetail("field", "side")
		}
		if _, dup := seenFields[field]; dup {
			return OverrideConflictResult{}, app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("重复覆盖字段 %q", field)).WithDetail("field", field)
		}
		seenFields[field] = struct{}{}
		normalized = append(normalized, ConflictFieldChoice{Field: field, Side: side})
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	nowStr := c.clock().In(model.Shanghai).Format(time.RFC3339Nano)
	actorID := strings.TrimSpace(c.deviceID)
	if actorID == "" {
		actorID = "local-user"
	}

	var result OverrideConflictResult
	err := c.store.WithTx(ctx, func(tx *sql.Tx) error {
		var rec ConflictRecord
		var fieldsRaw, localRaw, remoteRaw, mergedRaw string
		err := tx.QueryRowContext(ctx, `
			SELECT conflict_id, entity_type, entity_id, base_revision, server_revision, resolved_revision,
			       local_device_id, remote_device_id, winner_device_id, conflicting_fields_json,
			       local_snapshot_json, remote_snapshot_json, merged_snapshot_json,
			       audit_id, resolution, status, created_at
			FROM sync_conflicts
			WHERE conflict_id = ?`, cid,
		).Scan(
			&rec.ConflictID, &rec.EntityType, &rec.EntityID, &rec.BaseRevision, &rec.ServerRevision, &rec.ResolvedRevision,
			&rec.LocalDeviceID, &rec.RemoteDeviceID, &rec.WinnerDeviceID, &fieldsRaw,
			&localRaw, &remoteRaw, &mergedRaw,
			&rec.AuditID, &rec.Resolution, &rec.Status, &rec.CreatedAt,
		)
		if errors.Is(err, sql.ErrNoRows) {
			return app.NewError(app.CodeNotFound, false, fmt.Sprintf("找不到冲突记录: %s", cid)).WithDetail("conflict_id", cid)
		}
		if err != nil {
			return err
		}
		if rec.Status != "recorded" && rec.Status != "accepted" && rec.Status != "overridden" {
			return app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("冲突 %s 当前状态为 %s，不可覆盖字段", cid, rec.Status)).WithDetail("conflict_id", cid)
		}
		if !isKnownSyncEntityType(rec.EntityType) {
			return app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("实体类型 %s 暂不支持字段覆盖", rec.EntityType)).WithDetail("entity_type", rec.EntityType)
		}

		if err := json.Unmarshal([]byte(fieldsRaw), &rec.ConflictingFields); err != nil {
			return err
		}
		localMap, err := decodeJSONMap([]byte(localRaw))
		if err != nil {
			return fmt.Errorf("decode local_snapshot: %w", err)
		}
		remoteMap, err := decodeJSONMap([]byte(remoteRaw))
		if err != nil {
			return fmt.Errorf("decode remote_snapshot: %w", err)
		}

		var mergedMap map[string]any
		if curRaw, ok, loadErr := loadCurrentEntitySnapshotTx(ctx, tx, rec.EntityType, rec.EntityID); loadErr != nil {
			return loadErr
		} else if ok {
			mergedMap, err = decodeJSONMap(curRaw)
			if err != nil {
				return err
			}
		} else {
			mergedMap, err = decodeJSONMap([]byte(mergedRaw))
			if err != nil {
				return fmt.Errorf("decode merged_snapshot: %w", err)
			}
		}

		conflictFieldIndex := make(map[string]int, len(rec.ConflictingFields))
		for i, fc := range rec.ConflictingFields {
			conflictFieldIndex[fc.Field] = i
		}

		for _, ch := range normalized {
			if isImmutableFieldForEntity(rec.EntityType, ch.Field) {
				return app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("主键或不可变字段 %q 不可覆盖", ch.Field)).WithDetail("field", ch.Field)
			}
			_, inConflict := conflictFieldIndex[ch.Field]
			_, inLocal := localMap[ch.Field]
			_, inRemote := remoteMap[ch.Field]
			if !inConflict && !inLocal && !inRemote {
				return app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("冲突记录中不存在字段 %q", ch.Field)).WithDetail("field", ch.Field)
			}

			if ch.Side == "local" {
				if val, ok := localMap[ch.Field]; ok {
					mergedMap[ch.Field] = val
				} else {
					delete(mergedMap, ch.Field)
				}
			} else {
				if val, ok := remoteMap[ch.Field]; ok {
					mergedMap[ch.Field] = val
				} else {
					delete(mergedMap, ch.Field)
				}
			}

			if idx, ok := conflictFieldIndex[ch.Field]; ok {
				fc := &rec.ConflictingFields[idx]
				fc.Winner = ch.Side
				if ch.Side == "local" {
					fc.WinningValue = normalizeForJSON(localMap[ch.Field])
					fc.LosingValue = normalizeForJSON(remoteMap[ch.Field])
				} else {
					fc.WinningValue = normalizeForJSON(remoteMap[ch.Field])
					fc.LosingValue = normalizeForJSON(localMap[ch.Field])
				}
			}
		}

		var maxChRev int64
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(revision), 0) FROM changelog WHERE entity_type = ? AND entity_id = ?`, rec.EntityType, rec.EntityID).Scan(&maxChRev); err != nil {
			return err
		}
		resolvedRev := max(rec.ResolvedRevision, rec.ServerRevision, maxChRev) + 1
		if resolvedRev <= 0 {
			resolvedRev = 1
		}

		switch rec.EntityType {
		case "ledger_entry":
			reconcileLedgerEntryInvariants(mergedMap, localMap, remoteMap, false, nowStr)
		case "goal":
			reconcileGoalInvariants(mergedMap)
		case "planning_task":
			reconcilePlanningTaskInvariants(mergedMap, localMap, remoteMap, false, nowStr)
		case "entity_appearance":
			reconcileEntityAppearanceInvariants(mergedMap)
		case "entity_memo":
			reconcileEntityMemoInvariants(mergedMap)
		}
		mergedMap["revision"] = resolvedRev
		if _, hasUpd := mergedMap["updated_at"]; hasUpd || localMap["updated_at"] != nil || remoteMap["updated_at"] != nil {
			mergedMap["updated_at"] = nowStr
		}

		mergedJSON, err := json.Marshal(mergedMap)
		if err != nil {
			return err
		}

		auditIdemKey := fmt.Sprintf("sync_override:%s:%d", cid, resolvedRev)
		auditEntry, hydrated, err := applyEntitySnapshotTx(
			ctx, tx,
			rec.EntityType, rec.EntityID,
			"update", resolvedRev,
			mergedJSON, nil,
			ActionSyncConflictOverride, PermissionSyncLWW,
			[]string{rec.EntityID, cid}, []string{cid},
			auditIdemKey, actorID, nowStr,
			false,
		)
		if err != nil {
			return err
		}
		if !hydrated {
			return app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("实体 %s/%s 缺少依赖，无法写入覆盖结果", rec.EntityType, rec.EntityID))
		}

		// Emit outgoing 'update' changelog row (NOT tagged in sync_applied_changelog_seqs)
		// so the next Push propagates the overridden snapshot to remote devices.
		payloadBytes, err := json.Marshal(struct {
			After json.RawMessage `json:"after"`
		}{After: json.RawMessage(mergedJSON)})
		if err != nil {
			return err
		}
		changeID := "chg_" + model.NewRequestID()
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO changelog(
				change_id, entity_type, entity_id, op, revision, payload_json,
				audit_id, idempotency_key, actor_id, entrypoint, occurred_at
			) VALUES (?, ?, ?, 'update', ?, ?, ?, ?, ?, 'ui', ?)`,
			changeID, rec.EntityType, rec.EntityID, resolvedRev, string(payloadBytes),
			auditEntry.AuditID, auditIdemKey, actorID, nowStr,
		); err != nil {
			return err
		}

		updatedFieldsJSON, err := json.Marshal(rec.ConflictingFields)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE sync_conflicts
			SET resolved_revision = ?, conflicting_fields_json = ?, merged_snapshot_json = ?, status = 'overridden'
			WHERE conflict_id = ?`,
			resolvedRev, string(updatedFieldsJSON), string(mergedJSON), cid,
		); err != nil {
			return err
		}

		rec.ResolvedRevision = resolvedRev
		rec.LocalSnapshot = json.RawMessage(localRaw)
		rec.RemoteSnapshot = json.RawMessage(remoteRaw)
		rec.MergedSnapshot = json.RawMessage(mergedJSON)
		rec.AuditID = auditEntry.AuditID
		rec.Status = "overridden"

		result = OverrideConflictResult{
			ConflictID:       cid,
			EntityType:       rec.EntityType,
			EntityID:         rec.EntityID,
			ResolvedRevision: resolvedRev,
			Status:           "overridden",
			AuditID:          auditEntry.AuditID,
			Conflict:         rec,
		}
		return nil
	})
	if err != nil {
		return OverrideConflictResult{}, err
	}
	return result, nil
}

func isImmutableFieldForEntity(entityType, field string) bool {
	switch field {
	case "entry_id", "lineage_id", "source_id", "dedupe_key",
		"subscription_id", "goal_id", "account_id", "venture_id",
		"rule_id", "budget_id", "task_id", "subtask_id",
		"recurring_id", "appearance_id", "memo_id", "snapshot_id",
		"base_currency", "quote_currency":
		return true
	case "category_id":
		return entityType == "category"
	default:
		return false
	}
}

// ---- Hub Device & Session Management ----

type hubDeviceWire struct {
	DeviceID       string `json:"device_id"`
	DeviceName     string `json:"device_name"`
	Platform       string `json:"platform"`
	DevicePlatform string `json:"device_platform"`
	Status         string `json:"status"`
	CreatedAt      string `json:"created_at"`
	LastSeenAt     string `json:"last_seen_at"`
	RevokedAt      string `json:"revoked_at"`
}

type hubSessionWire struct {
	SessionID        string `json:"session_id"`
	DeviceID         string `json:"device_id"`
	DeviceName       string `json:"device_name"`
	Status           string `json:"status"`
	CreatedAt        string `json:"created_at"`
	ExpiresAt        string `json:"expires_at"`
	RefreshExpiresAt string `json:"refresh_expires_at"`
	AccessExpiresAt  string `json:"access_expires_at"`
	RevokedAt        string `json:"revoked_at"`
}

// ListDevices queries GET /v1/devices on the configured Sync Hub.
func (c *Client) ListDevices(ctx context.Context) ([]HubDevice, error) {
	if c == nil || c.store == nil {
		return nil, errors.New("syncclient: client is not initialized")
	}
	c.mu.Lock()
	defer c.mu.Unlock()

	var resp struct {
		Devices []hubDeviceWire `json:"devices"`
	}
	if err := c.doAuthedJSON(ctx, http.MethodGet, "/v1/devices", nil, &resp); err != nil {
		return nil, err
	}
	out := make([]HubDevice, 0, len(resp.Devices))
	for _, d := range resp.Devices {
		plat := strings.TrimSpace(d.Platform)
		if plat == "" {
			plat = strings.TrimSpace(d.DevicePlatform)
		}
		out = append(out, HubDevice{
			DeviceID:   d.DeviceID,
			DeviceName: d.DeviceName,
			Platform:   plat,
			Status:     d.Status,
			CreatedAt:  d.CreatedAt,
			LastSeenAt: d.LastSeenAt,
			RevokedAt:  d.RevokedAt,
			Current:    d.DeviceID != "" && d.DeviceID == c.deviceID,
		})
	}
	return out, nil
}

// RevokeDevice calls POST /v1/devices/{id}/revoke on the configured Sync Hub.
func (c *Client) RevokeDevice(ctx context.Context, deviceID string) error {
	if c == nil || c.store == nil {
		return errors.New("syncclient: client is not initialized")
	}
	id := strings.TrimSpace(deviceID)
	if id == "" || strings.ContainsAny(id, "/\\") || strings.Contains(id, "..") {
		return app.NewError(app.CodeInvalidArgument, false, "device_id 无效").WithDetail("field", "device_id")
	}
	c.mu.Lock()
	defer c.mu.Unlock()

	return c.doAuthedJSON(ctx, http.MethodPost, "/v1/devices/"+url.PathEscape(id)+"/revoke", struct{}{}, nil)
}

// ListSessions queries GET /v1/auth/sessions on the configured Sync Hub.
func (c *Client) ListSessions(ctx context.Context) ([]HubSession, error) {
	if c == nil || c.store == nil {
		return nil, errors.New("syncclient: client is not initialized")
	}
	c.mu.Lock()
	defer c.mu.Unlock()

	var resp struct {
		Sessions []hubSessionWire `json:"sessions"`
	}
	if err := c.doAuthedJSON(ctx, http.MethodGet, "/v1/auth/sessions", nil, &resp); err != nil {
		return nil, err
	}
	out := make([]HubSession, 0, len(resp.Sessions))
	for _, s := range resp.Sessions {
		exp := strings.TrimSpace(s.ExpiresAt)
		if exp == "" {
			exp = strings.TrimSpace(s.RefreshExpiresAt)
		}
		if exp == "" {
			exp = strings.TrimSpace(s.AccessExpiresAt)
		}
		out = append(out, HubSession{
			SessionID:  s.SessionID,
			DeviceID:   s.DeviceID,
			DeviceName: s.DeviceName,
			Status:     s.Status,
			CreatedAt:  s.CreatedAt,
			ExpiresAt:  exp,
			RevokedAt:  s.RevokedAt,
			Current:    s.SessionID != "" && s.SessionID == c.sessionID,
		})
	}
	return out, nil
}

// RevokeSession calls POST /v1/auth/sessions/revoke on the configured Sync Hub.
func (c *Client) RevokeSession(ctx context.Context, sessionID string) error {
	if c == nil || c.store == nil {
		return errors.New("syncclient: client is not initialized")
	}
	id := strings.TrimSpace(sessionID)
	if id == "" {
		return app.NewError(app.CodeInvalidArgument, false, "session_id 不能为空").WithDetail("field", "session_id")
	}
	c.mu.Lock()
	defer c.mu.Unlock()

	return c.doAuthedJSON(ctx, http.MethodPost, "/v1/auth/sessions/revoke", map[string]string{"session_id": id}, nil)
}
