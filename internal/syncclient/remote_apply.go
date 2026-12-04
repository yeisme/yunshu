package syncclient

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

func (c *Client) applyRemoteChangeLocked(ctx context.Context, ch serverChangeRecord) (applied bool, skippedSelf bool, conflictOut *ConflictRecord, err error) {
	// Check if this change is already applied (e.g. our own previously pushed mutation).
	var lastPushed int64
	var existingSrvRev, existingSrvSeq int64
	var baseSnapJSON string
	var hasState bool
	var unpushedSeqs []int64
	var latestLocalTS string
	var latestLocalChangeID string
	var latestLocalOp string

	err = c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT last_pushed_local_seq FROM sync_state WHERE profile_id = ?`, c.profileID).Scan(&lastPushed); err != nil {
			return err
		}

		err := tx.QueryRowContext(ctx, `
			SELECT server_revision, last_server_seq, base_snapshot_json
			FROM sync_entity_state
			WHERE entity_type = ? AND entity_id = ?`, ch.EntityType, ch.EntityID,
		).Scan(&existingSrvRev, &existingSrvSeq, &baseSnapJSON)
		if err == nil {
			hasState = true
		} else if !errors.Is(err, sql.ErrNoRows) {
			return err
		}

		if ch.EntityType != EntityTypeSyncConflict {
			rows, err := tx.QueryContext(ctx, `
				SELECT seq, change_id, op, occurred_at
				FROM changelog
				WHERE seq > ?
				  AND seq NOT IN (SELECT local_seq FROM sync_applied_changelog_seqs)
				  AND entity_type = ? AND entity_id = ?
				ORDER BY seq ASC`, lastPushed, ch.EntityType, ch.EntityID)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var seq int64
				var chID, op, occ string
				if err := rows.Scan(&seq, &chID, &op, &occ); err != nil {
					return err
				}
				unpushedSeqs = append(unpushedSeqs, seq)
				latestLocalChangeID = chID
				latestLocalOp = op
				latestLocalTS = occ
			}
			return rows.Err()
		}
		return nil
	})
	if err != nil {
		return false, false, nil, err
	}

	// Self-originated change already reflected locally -> advance cursor only.
	if ch.DeviceID == c.deviceID && ((hasState && existingSrvRev >= ch.Revision) || ch.EntityType == EntityTypeSyncConflict) {
		if ch.EntityType == EntityTypeSyncConflict {
			var confExists bool
			_ = c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
				return tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sync_conflicts WHERE conflict_id = ?)`, ch.EntityID).Scan(&confExists)
			})
			if confExists {
				return false, true, nil, c.advanceCursorOnly(ctx, ch.Seq)
			}
		} else {
			return false, true, nil, c.advanceCursorOnly(ctx, ch.Seq)
		}
	}

	// Decrypt E2E payload using RAM data_key + entity AAD.
	plainBytes, err := c.keys.Decrypt(ch.EntityType, ch.EntityID, ch.KeyVersion, ch.Ciphertext, ch.Nonce)
	if err != nil {
		return false, false, nil, fmt.Errorf("decrypt seq=%d (%s/%s): %w", ch.Seq, ch.EntityType, ch.EntityID, err)
	}
	var env encryptedEntityEnvelope
	if err := json.Unmarshal(plainBytes, &env); err != nil {
		return false, false, nil, fmt.Errorf("decode decrypted envelope seq=%d: %w", ch.Seq, err)
	}

	remoteTS := env.ClientUpdatedAt
	if remoteTS == "" && ch.ClientUpdatedAt != nil {
		remoteTS = *ch.ClientUpdatedAt
	}
	if remoteTS == "" {
		remoteTS = ch.CreatedAt
	}

	nowStr := c.nowRFC3339()

	// Fast path: no unpushed local edits on this entity_id -> check natural-key
	// collisions first (entity_appearance, entity_memo, budget), then apply if winning.
	if len(unpushedSeqs) == 0 {
		appliedFast := true
		err = c.store.WithTx(ctx, func(tx *sql.Tx) error {
			nat, natErr := findNaturalKeyConflictTx(ctx, tx, ch.EntityType, ch.EntityID, env.Snapshot, lastPushed)
			if natErr != nil {
				return natErr
			}
			perm := PermissionSyncPull
			refs := []string{ch.EntityID}
			if nat != nil {
				remoteWriteTS := extractSnapshotUpdatedAt(env.Snapshot)
				if remoteWriteTS == "" {
					remoteWriteTS = remoteTS
				}
				if compareNaturalKeyLWW(nat.UpdatedAt, remoteWriteTS, nat.EntityID, ch.EntityID) {
					// Local natural-key row wins: keep local PK & state, mark remote change seen.
					appliedFast = false
					localHash := app.HashSnapshot(json.RawMessage(nat.SnapshotJSON))
					if _, aErr := (app.SQLAuditWriter{}).Append(ctx, tx, app.AuditRecord{
						ActorID:        c.deviceID,
						ActorType:      "system",
						Entrypoint:     "scheduler",
						Action:         ActionSyncPullApply,
						PermissionUsed: PermissionSyncLWW,
						ResourceRefs:   []string{nat.EntityID, ch.EntityID},
						EvidenceRefs:   []string{ch.ChangeID},
						IdempotencyKey: fmt.Sprintf("sync_pull_nat_keep:%s:%d", ch.ChangeID, ch.Seq),
						BeforeHash:     localHash,
						AfterHash:      localHash,
						OccurredAt:     nowStr,
					}); aErr != nil {
						return aErr
					}
					if _, sErr := tx.ExecContext(ctx, `
						INSERT INTO sync_entity_state(
							entity_type, entity_id, server_revision, last_server_seq,
							last_synced_local_seq, base_snapshot_json, hydrated_at, last_updated_at
						) VALUES (?, ?, ?, ?, 0, ?, ?, ?)
						ON CONFLICT(entity_type, entity_id) DO UPDATE SET
							server_revision = excluded.server_revision,
							last_server_seq = excluded.last_server_seq,
							base_snapshot_json = excluded.base_snapshot_json,
							hydrated_at = excluded.hydrated_at,
							last_updated_at = excluded.last_updated_at`,
						ch.EntityType, ch.EntityID, ch.Revision, ch.Seq,
						normalizeRawJSON(env.Snapshot), nowStr, nowStr,
					); sErr != nil {
						return sErr
					}
					_, uErr := tx.ExecContext(ctx, `
						UPDATE sync_state
						SET last_pulled_seq = MAX(last_pulled_seq, ?), updated_at = ?
						WHERE profile_id = ?`, ch.Seq, nowStr, c.profileID)
					return uErr
				}
				// Remote wins over local natural-key row: suppress any stale unpushed changelog for nat.EntityID.
				perm = PermissionSyncLWW
				refs = []string{ch.EntityID, nat.EntityID}
				for _, seq := range nat.UnpushedSeqs {
					if _, sErr := tx.ExecContext(ctx, `INSERT OR IGNORE INTO sync_applied_changelog_seqs(local_seq) VALUES(?)`, seq); sErr != nil {
						return sErr
					}
				}
			}

			auditIdemKey := fmt.Sprintf("sync_pull:%s:%d", ch.ChangeID, ch.Seq)
			_, hydrated, err := applyEntitySnapshotTx(
				ctx, tx,
				ch.EntityType, ch.EntityID,
				env.LocalOp, ch.Revision,
				env.Snapshot, env.Extra,
				ActionSyncPullApply, perm,
				refs, []string{ch.ChangeID},
				auditIdemKey, c.deviceID, nowStr,
				ch.EntityType != EntityTypeSyncConflict,
			)
			if err != nil {
				return err
			}
			if ch.EntityType != EntityTypeSyncConflict {
				var hydratedAt any
				if hydrated {
					hydratedAt = nowStr
				}
				if _, err := tx.ExecContext(ctx, `
					INSERT INTO sync_entity_state(
						entity_type, entity_id, server_revision, last_server_seq,
						last_synced_local_seq, base_snapshot_json, hydrated_at, last_updated_at
					) VALUES (?, ?, ?, ?, 0, ?, ?, ?)
					ON CONFLICT(entity_type, entity_id) DO UPDATE SET
						server_revision = excluded.server_revision,
						last_server_seq = excluded.last_server_seq,
						base_snapshot_json = excluded.base_snapshot_json,
						hydrated_at = excluded.hydrated_at,
						last_updated_at = excluded.last_updated_at`,
					ch.EntityType, ch.EntityID, ch.Revision, ch.Seq,
					normalizeRawJSON(env.Snapshot), hydratedAt, nowStr,
				); err != nil {
					return err
				}
			}
			_, err = tx.ExecContext(ctx, `
				UPDATE sync_state
				SET last_pulled_seq = MAX(last_pulled_seq, ?), updated_at = ?
				WHERE profile_id = ?`, ch.Seq, nowStr, c.profileID)
			return err
		})
		if err != nil {
			return false, false, nil, err
		}
		return appliedFast, false, nil, nil
	}

	// Conflict path: remote change collided with unpushed local mutation(s) on the same entity.
	// Perform field-level LWW merge, record audit with permission_used="sync.lww", persist a
	// sync_conflict record, and queue the rebased entity + conflict record into sync_outbox
	// so both sides converge AND both sides can pull the conflict record.
	var localSnapJSON []byte
	err = c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		raw, ok, lErr := loadCurrentEntitySnapshotTx(ctx, tx, ch.EntityType, ch.EntityID)
		if lErr != nil {
			return lErr
		}
		if ok {
			localSnapJSON = raw
		}
		return nil
	})
	if err != nil {
		return false, false, nil, err
	}

	resolvedRev := ch.Revision + 1
	outcome, err := mergeSnapshotsLWW(
		ch.EntityType,
		[]byte(baseSnapJSON), localSnapJSON, env.Snapshot,
		latestLocalTS, remoteTS,
		c.deviceID, ch.DeviceID,
		resolvedRev, nowStr,
	)
	if err != nil {
		return false, false, nil, fmt.Errorf("lww merge %s/%s: %w", ch.EntityType, ch.EntityID, err)
	}
	if outcome.MergedEqualsRemote {
		resolvedRev = ch.Revision
	}

	conflictID := "conf_" + model.NewRequestID()
	var createdConflict *ConflictRecord

	err = c.store.WithTx(ctx, func(tx *sql.Tx) error {
		auditIdemKey := fmt.Sprintf("sync_lww:%s:%s:%d", conflictID, ch.ChangeID, ch.Seq)
		refs := []string{ch.EntityID}
		if len(outcome.ConflictingFields) > 0 {
			refs = append(refs, conflictID)
		}
		evRefs := []string{ch.ChangeID}
		if latestLocalChangeID != "" {
			evRefs = append(evRefs, latestLocalChangeID)
		}

		// 1. Apply merged state locally + immutable hash-chained audit with permission_used="sync.lww".
		auditEntry, hydrated, err := applyEntitySnapshotTx(
			ctx, tx,
			ch.EntityType, ch.EntityID,
			latestLocalOp, resolvedRev,
			outcome.MergedJSON, env.Extra,
			ActionSyncConflictResolve, PermissionSyncLWW,
			refs, evRefs,
			auditIdemKey, c.deviceID, nowStr,
			true,
		)
		if err != nil {
			return err
		}

		// 2. Mark old unpushed local changelog seqs for this entity as superseded so they
		//    will not be re-pushed with the stale base_revision.
		for _, seq := range unpushedSeqs {
			if _, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO sync_applied_changelog_seqs(local_seq) VALUES(?)`, seq); err != nil {
				return err
			}
		}

		// 3. Update entity sync baseline to server head (ch.Revision).
		var hydratedAt any
		if hydrated {
			hydratedAt = nowStr
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO sync_entity_state(
				entity_type, entity_id, server_revision, last_server_seq,
				last_synced_local_seq, base_snapshot_json, hydrated_at, last_updated_at
			) VALUES (?, ?, ?, ?, 0, ?, ?, ?)
			ON CONFLICT(entity_type, entity_id) DO UPDATE SET
				server_revision = excluded.server_revision,
				last_server_seq = excluded.last_server_seq,
				base_snapshot_json = excluded.base_snapshot_json,
				hydrated_at = excluded.hydrated_at,
				last_updated_at = excluded.last_updated_at`,
			ch.EntityType, ch.EntityID, ch.Revision, ch.Seq,
			normalizeRawJSON(env.Snapshot), hydratedAt, nowStr,
		); err != nil {
			return err
		}

		// 4. Persist durable conflict record locally if any same-field collision occurred.
		var outboxChanges []serverPushChange
		var outboxMeta []outboxEntityMeta

		if !outcome.MergedEqualsRemote {
			srvOp := mapToServerOp(ch.Revision, latestLocalOp)
			mergedEnv := encryptedEntityEnvelope{
				SchemaVersion:   1,
				EntityType:      ch.EntityType,
				EntityID:        ch.EntityID,
				Op:              srvOp,
				LocalOp:         latestLocalOp,
				ClientUpdatedAt: nowStr,
				DeviceID:        c.deviceID,
				Snapshot:        json.RawMessage(outcome.MergedJSON),
				Extra:           env.Extra,
			}
			plainMerged, err := json.Marshal(mergedEnv)
			if err != nil {
				return err
			}
			ct, nonce, keyVer, err := c.keys.Encrypt(ch.EntityType, ch.EntityID, plainMerged)
			if err != nil {
				return err
			}
			outboxChanges = append(outboxChanges, serverPushChange{
				EntityType:      ch.EntityType,
				EntityID:        ch.EntityID,
				Op:              srvOp,
				BaseRevision:    ch.Revision,
				Ciphertext:      ct,
				Nonce:           nonce,
				KeyVersion:      keyVer,
				ClientUpdatedAt: nowStr,
			})
			outboxMeta = append(outboxMeta, outboxEntityMeta{
				EntityType:   ch.EntityType,
				EntityID:     ch.EntityID,
				MaxLocalSeq:  0,
				SnapshotJSON: json.RawMessage(outcome.MergedJSON),
				UpdatedAt:    nowStr,
			})
		}

		if len(outcome.ConflictingFields) > 0 {
			conf := ConflictRecord{
				ConflictID:        conflictID,
				EntityType:        ch.EntityType,
				EntityID:          ch.EntityID,
				BaseRevision:      existingSrvRev,
				ServerRevision:    ch.Revision,
				ResolvedRevision:  resolvedRev,
				LocalDeviceID:     c.deviceID,
				RemoteDeviceID:    ch.DeviceID,
				WinnerDeviceID:    outcome.WinnerDeviceID,
				ConflictingFields: outcome.ConflictingFields,
				LocalSnapshot:     json.RawMessage(normalizeRawJSON(localSnapJSON)),
				RemoteSnapshot:    json.RawMessage(normalizeRawJSON(env.Snapshot)),
				MergedSnapshot:    json.RawMessage(normalizeRawJSON(outcome.MergedJSON)),
				AuditID:           auditEntry.AuditID,
				Resolution:        "lww",
				Status:            "recorded",
				CreatedAt:         nowStr,
			}
			if err := upsertConflictTx(ctx, tx, conf); err != nil {
				return err
			}
			confCopy := conf
			createdConflict = &confCopy

			confSnap, err := json.Marshal(conf)
			if err != nil {
				return err
			}
			confEnv := encryptedEntityEnvelope{
				SchemaVersion:   1,
				EntityType:      EntityTypeSyncConflict,
				EntityID:        conf.ConflictID,
				Op:              "create",
				LocalOp:         "create",
				ClientUpdatedAt: nowStr,
				DeviceID:        c.deviceID,
				Snapshot:        confSnap,
			}
			plainConf, err := json.Marshal(confEnv)
			if err != nil {
				return err
			}
			ct, nonce, keyVer, err := c.keys.Encrypt(EntityTypeSyncConflict, conf.ConflictID, plainConf)
			if err != nil {
				return err
			}
			outboxChanges = append(outboxChanges, serverPushChange{
				EntityType:      EntityTypeSyncConflict,
				EntityID:        conf.ConflictID,
				Op:              "create",
				BaseRevision:    0,
				Ciphertext:      ct,
				Nonce:           nonce,
				KeyVersion:      keyVer,
				ClientUpdatedAt: nowStr,
			})
			outboxMeta = append(outboxMeta, outboxEntityMeta{
				EntityType:   EntityTypeSyncConflict,
				EntityID:     conf.ConflictID,
				MaxLocalSeq:  0,
				SnapshotJSON: confSnap,
				UpdatedAt:    nowStr,
			})
		}

		// 5. Enqueue rebased merged state + encrypted conflict record into sync_outbox so both
		//    devices converge and both devices pull the conflict record.
		if len(outboxChanges) > 0 {
			idemKey := "rebase_" + model.NewRequestID()
			reqPayload := serverPushRequest{
				IdempotencyKey: idemKey,
				Changes:        outboxChanges,
			}
			reqJSON, err := json.Marshal(reqPayload)
			if err != nil {
				return err
			}
			metaJSON, err := json.Marshal(outboxMeta)
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO sync_outbox(idempotency_key, max_local_seq, request_json, entity_meta_json, created_at)
				VALUES(?, 0, ?, ?, ?)`,
				idemKey, string(reqJSON), string(metaJSON), nowStr,
			); err != nil {
				return err
			}
		}

		_, err = tx.ExecContext(ctx, `
			UPDATE sync_state
			SET last_pulled_seq = MAX(last_pulled_seq, ?), updated_at = ?
			WHERE profile_id = ?`, ch.Seq, nowStr, c.profileID)
		return err
	})
	if err != nil {
		return false, false, nil, err
	}
	return true, false, createdConflict, nil
}
