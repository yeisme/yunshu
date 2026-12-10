package syncclient

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

// ListConflicts returns all persisted sync conflicts for this profile ordered newest first.
func (c *Client) ListConflicts(ctx context.Context) ([]SyncConflict, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	out := []SyncConflict{}
	err := c.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := EnsureSyncSchemaTx(ctx, tx); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `
			SELECT conflict_id, profile_id, entity_type, entity_id, local_rev, remote_rev,
			       base_json, local_json, remote_json, merged_json, conflict_fields_json,
			       status, resolution_json, created_at, resolved_at
			FROM sync_conflicts
			WHERE profile_id = ?
			ORDER BY created_at DESC, conflict_id DESC`, c.profileID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			sc, serr := scanSyncConflict(rows)
			if serr != nil {
				return serr
			}
			out = append(out, sc)
		}
		return rows.Err()
	})
	return out, err
}

// AcceptConflict marks an open conflict as accepted (confirming the LWW merged state)
// and appends an immutable hash-chained audit_events row.
func (c *Client) AcceptConflict(ctx context.Context, conflictID string) (SyncConflict, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	id := strings.TrimSpace(conflictID)
	if id == "" {
		return SyncConflict{}, errors.New("syncclient: conflict_id is required")
	}
	nowStr := c.nowShanghai().Format(time.RFC3339Nano)
	var updated SyncConflict

	err := c.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := EnsureSyncSchemaTx(ctx, tx); err != nil {
			return err
		}
		sc, err := loadConflictByIDTx(ctx, tx, c.profileID, id)
		if err != nil {
			return err
		}
		if sc.Status != "open" {
			updated = sc
			return nil
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE sync_conflicts
			SET status = 'accepted', resolution_json = merged_json, resolved_at = ?
			WHERE conflict_id = ? AND profile_id = ?`,
			nowStr, id, c.profileID); err != nil {
			return err
		}
		writer := &app.SQLAuditWriter{}
		if _, err := writer.Append(ctx, tx, app.AuditRecord{
			TraceID:        "sync_cnf_" + model.NewRequestID(),
			ActorID:        "local-user",
			ActorType:      "user",
			Entrypoint:     "native",
			Action:         "sync.conflict_accept",
			PermissionUsed: "C",
			ResourceRefs:   []string{sc.EntityType + ":" + sc.EntityID, "conflict:" + id},
			EvidenceRefs:   []string{"conflict:" + id},
			IdempotencyKey: fmt.Sprintf("sync_conflict_accept:%s:%s", id, model.NewRequestID()),
			BeforeHash:     app.HashSnapshot(sc.LocalJSON),
			AfterHash:      app.HashSnapshot(sc.MergedJSON),
			OccurredAt:     nowStr,
		}); err != nil {
			return err
		}
		updated, err = loadConflictByIDTx(ctx, tx, c.profileID, id)
		return err
	})
	return updated, err
}

// OverrideConflict resolves an open conflict by writing the user's chosen fields back into SQLite,
// appending a hash-chained audit_events record AND a new changelog entry so the override propagates
// to all other paired devices on the next PushPull.
func (c *Client) OverrideConflict(ctx context.Context, req OverrideConflictRequest) (SyncConflict, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	id := strings.TrimSpace(req.ConflictID)
	if id == "" {
		return SyncConflict{}, errors.New("syncclient: conflict_id is required")
	}
	nowStr := c.nowShanghai().Format(time.RFC3339Nano)
	var updated SyncConflict

	err := c.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := EnsureSyncSchemaTx(ctx, tx); err != nil {
			return err
		}
		sc, err := loadConflictByIDTx(ctx, tx, c.profileID, id)
		if err != nil {
			return err
		}
		baseMap, _ := decodeJSONMap(sc.BaseJSON)
		localMap, _ := decodeJSONMap(sc.LocalJSON)
		remoteMap, _ := decodeJSONMap(sc.RemoteJSON)
		mergedMap, _ := decodeJSONMap(sc.MergedJSON)

		chosen, err := BuildOverrideSnapshot(baseMap, localMap, remoteMap, mergedMap, req.Strategy, req.ChosenFields)
		if err != nil {
			return err
		}

		// Preserve internal helper metadata from current DB row if any.
		if currentRow, ok, rerr := readEntitySnapshotTx(ctx, tx, sc.EntityType, sc.EntityID); rerr == nil && ok {
			for k, v := range currentRow {
				if isInternalSyncMetaKey(k) {
					if _, exists := chosen[k]; !exists {
						chosen[k] = v
					}
				}
			}
		}

		overrideChangeID := "chg_" + model.NewRequestID()
		if _, err := c.applyEntitySnapshotTx(ctx, tx, sc.EntityType, sc.EntityID, "update", overrideChangeID, chosen, nowStr); err != nil {
			return fmt.Errorf("apply override for %s/%s: %w", sc.EntityType, sc.EntityID, err)
		}

		// Read back canonical row after SQLite write.
		storedSnap := chosen
		if reread, ok, rerr := readEntitySnapshotTx(ctx, tx, sc.EntityType, sc.EntityID); rerr == nil && ok {
			storedSnap = reread
		}
		resRaw, err := json.Marshal(stripInternalKeys(storedSnap))
		if err != nil {
			return err
		}

		var maxRev int
		if err := tx.QueryRowContext(ctx,
			`SELECT COALESCE(MAX(revision), 0) FROM changelog WHERE entity_type = ? AND entity_id = ?`,
			sc.EntityType, sc.EntityID,
		).Scan(&maxRev); err != nil {
			return err
		}
		nextRev := max(maxRev, max(sc.LocalRev, sc.RemoteRev)) + 1

		writer := &app.SQLAuditWriter{}
		idemKey := fmt.Sprintf("sync_conflict_override:%s:%s", id, overrideChangeID)
		auditEntry, err := writer.Append(ctx, tx, app.AuditRecord{
			TraceID:        "sync_ovr_" + model.NewRequestID(),
			ActorID:        "local-user",
			ActorType:      "user",
			Entrypoint:     "native",
			Action:         "sync.conflict_override",
			PermissionUsed: "C",
			ResourceRefs:   []string{sc.EntityType + ":" + sc.EntityID, "conflict:" + id},
			EvidenceRefs:   []string{"conflict:" + id, "strategy:" + req.Strategy},
			IdempotencyKey: idemKey,
			BeforeHash:     app.HashSnapshot(sc.MergedJSON),
			AfterHash:      app.HashSnapshot(resRaw),
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}

		// Append to immutable changelog so next PushPull broadcasts the override to all peers!
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO changelog(
				change_id, entity_type, entity_id, op, revision, payload_json,
				audit_id, idempotency_key, actor_id, entrypoint, occurred_at
			) VALUES (?, ?, ?, 'update', ?, ?, ?, ?, 'local-user', 'native', ?)`,
			overrideChangeID, sc.EntityType, sc.EntityID, nextRev, string(resRaw),
			auditEntry.AuditID, idemKey, nowStr,
		); err != nil {
			return err
		}

		if _, err := tx.ExecContext(ctx, `
			UPDATE sync_conflicts
			SET status = 'overridden', resolution_json = ?, resolved_at = ?
			WHERE conflict_id = ? AND profile_id = ?`,
			string(resRaw), nowStr, id, c.profileID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE sync_entity_state
			SET base_snapshot_json = ?, last_rev = MAX(last_rev, ?), hydrated_at = ?, updated_at = ?
			WHERE profile_id = ? AND entity_type = ? AND entity_id = ?`,
			string(resRaw), nextRev, nowStr, nowStr, c.profileID, sc.EntityType, sc.EntityID); err != nil {
			return err
		}

		updated, err = loadConflictByIDTx(ctx, tx, c.profileID, id)
		return err
	})
	return updated, err
}

func loadConflictByIDTx(ctx context.Context, tx *sql.Tx, profileID, conflictID string) (SyncConflict, error) {
	row := tx.QueryRowContext(ctx, `
		SELECT conflict_id, profile_id, entity_type, entity_id, local_rev, remote_rev,
		       base_json, local_json, remote_json, merged_json, conflict_fields_json,
		       status, resolution_json, created_at, resolved_at
		FROM sync_conflicts
		WHERE profile_id = ? AND conflict_id = ?`, profileID, conflictID)
	sc, err := scanSyncConflict(row)
	if errors.Is(err, sql.ErrNoRows) {
		return SyncConflict{}, ErrConflictNotFound
	}
	return sc, err
}

func scanSyncConflict(scanner interface{ Scan(...any) error }) (SyncConflict, error) {
	var sc SyncConflict
	var baseStr, localStr, remoteStr, mergedStr, fieldsStr string
	var resStr, resolvedAt sql.NullString
	if err := scanner.Scan(
		&sc.ConflictID, &sc.ProfileID, &sc.EntityType, &sc.EntityID,
		&sc.LocalRev, &sc.RemoteRev,
		&baseStr, &localStr, &remoteStr, &mergedStr, &fieldsStr,
		&sc.Status, &resStr, &sc.CreatedAt, &resolvedAt,
	); err != nil {
		return SyncConflict{}, err
	}
	sc.BaseJSON = json.RawMessage(baseStr)
	sc.LocalJSON = json.RawMessage(localStr)
	sc.RemoteJSON = json.RawMessage(remoteStr)
	sc.MergedJSON = json.RawMessage(mergedStr)
	if err := json.Unmarshal([]byte(fieldsStr), &sc.ConflictFields); err != nil {
		sc.ConflictFields = []string{}
	}
	if resStr.Valid {
		sc.ResolutionJSON = json.RawMessage(resStr.String)
	}
	if resolvedAt.Valid {
		sc.ResolvedAt = resolvedAt.String
	}
	return sc, nil
}
