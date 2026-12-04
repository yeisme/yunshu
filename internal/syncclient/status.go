package syncclient

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"

	"yunshu/internal/obs"
)

// ---- Complete Round-Trip PushPull ----

// PushPull executes a complete bidirectional sync round-trip:
//  1. Pushes local pending changelog / outbox changes (handling 409 revision conflicts by
//     pulling remote changes, running field-level LWW merge + sync.lww audit + conflict record,
//     and rebasing onto the latest server revision).
//  2. Pulls any remaining remote changes incrementally from after=<cursor>.
//  3. Pushes any rebase/conflict records generated during Pull and advances the cursor.
//
// Returns pushed count, pulled count, and conflict count.
func (c *Client) PushPull(ctx context.Context) (PushPullResult, error) {
	c.mu.Lock()
	defer c.mu.Unlock()

	if !c.keys.Unlocked() {
		return PushPullResult{}, ErrKeyLocked
	}

	out := PushPullResult{Conflicts: []ConflictRecord{}}

	const maxConflictRounds = 5
	for round := 0; round < maxConflictRounds; round++ {
		pRes, err := c.pushLocked(ctx, "")
		out.PushedCount += pRes.PushedCount
		if pRes.ServerSeq > out.ServerSeq {
			out.ServerSeq = pRes.ServerSeq
		}
		if err == nil {
			break
		}
		var revConflict *RevisionConflictError
		if !errors.As(err, &revConflict) {
			return out, err
		}

		// Server rejected with 409 YUNSHU_REVISION_CONFLICT: discard stale outbox payload
		// (keeping local changelog untouched), pull latest remote state to run field-level LWW
		// merge + sync.lww audit + conflict record, then retry push on the next loop round.
		if err := c.clearStaleOutboxLocked(ctx); err != nil {
			return out, err
		}
		pullRes, pullErr := c.pullLocked(ctx)
		out.PulledCount += pullRes.PulledCount
		out.ConflictCount += pullRes.ConflictCount
		out.Conflicts = append(out.Conflicts, pullRes.Conflicts...)
		out.CursorSeq = pullRes.CursorSeq
		if pullRes.ServerSeq > out.ServerSeq {
			out.ServerSeq = pullRes.ServerSeq
		}
		if pullErr != nil {
			return out, pullErr
		}
		if round == maxConflictRounds-1 {
			return out, fmt.Errorf("syncclient: exceeded max conflict resolution rounds (%d)", maxConflictRounds)
		}
	}

	// Pull any changes produced by other devices (and advance cursor past our own push).
	pullRes, err := c.pullLocked(ctx)
	out.PulledCount += pullRes.PulledCount
	out.ConflictCount += pullRes.ConflictCount
	out.Conflicts = append(out.Conflicts, pullRes.Conflicts...)
	out.CursorSeq = pullRes.CursorSeq
	if pullRes.ServerSeq > out.ServerSeq {
		out.ServerSeq = pullRes.ServerSeq
	}
	if err != nil {
		return out, err
	}

	// If Pull detected any conflict and enqueued rebase/conflict items into outbox, push them now.
	hasOutbox, _ := c.hasOutboxLocked(ctx)
	if hasOutbox {
		pRes, err := c.pushLocked(ctx, "")
		out.PushedCount += pRes.PushedCount
		if pRes.ServerSeq > out.ServerSeq {
			out.ServerSeq = pRes.ServerSeq
		}
		if err != nil {
			return out, err
		}
		// Advance cursor past our just-pushed rebase/conflict records.
		tailPull, err := c.pullLocked(ctx)
		if err == nil {
			out.PulledCount += tailPull.PulledCount
			out.CursorSeq = tailPull.CursorSeq
			if tailPull.ServerSeq > out.ServerSeq {
				out.ServerSeq = tailPull.ServerSeq
			}
		}
	}

	nowStr := c.nowRFC3339()
	out.SyncedAt = nowStr
	_ = c.store.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			UPDATE sync_state
			SET last_synced_at = ?, last_server_seq = MAX(last_server_seq, ?), last_error = '', updated_at = ?
			WHERE profile_id = ?`, nowStr, out.ServerSeq, nowStr, c.profileID)
		return err
	})
	obs.Default().Logger("sync").Info("sync_push_pull_completed",
		slog.String("event", "sync_push_pull_completed"),
		slog.Int("pushed_count", out.PushedCount),
		slog.Int("pulled_count", out.PulledCount),
		slog.Int("conflict_count", out.ConflictCount),
		slog.Int64("server_seq", out.ServerSeq),
	)
	return out, nil
}

func (c *Client) hasOutboxLocked(ctx context.Context) (bool, error) {
	var n int
	err := c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM sync_outbox`).Scan(&n)
	})
	return n > 0, err
}

// ---- Read-only Status & Conflicts Queries ----

// pendingLocalCursor finds newly committed, locally authored changes. Excluding
// applied rows prevents pulls and sync bookkeeping from waking the watcher again.
func (c *Client) pendingLocalCursor(ctx context.Context, seen int64) (int64, error) {
	var cursor int64
	err := c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(seq), 0) FROM changelog
			WHERE seq > MAX(?, (SELECT last_pushed_local_seq FROM sync_state WHERE profile_id = ?))
			AND seq NOT IN (SELECT local_seq FROM sync_applied_changelog_seqs)`,
			seen, c.profileID).Scan(&cursor)
	})
	return cursor, err
}

// Status returns the current local sync status, pending changelog count, conflict count,
// and (best-effort) remote server_seq when authenticated.
func (c *Client) Status(ctx context.Context) (Status, error) {
	c.mu.Lock()
	defer c.mu.Unlock()

	var st Status
	err := c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var lastSynced sql.NullString
		var lastPushed int64
		if err := tx.QueryRowContext(ctx, `
			SELECT server_url, user_id, email, device_id, device_name,
			       last_pulled_seq, last_pushed_local_seq, last_server_seq, last_synced_at, last_error
			FROM sync_state WHERE profile_id = ?`, c.profileID).Scan(
			&st.ServerURL, &st.UserID, &st.Email, &st.DeviceID, &st.DeviceName,
			&st.CursorSeq, &lastPushed, &st.ServerSeq, &lastSynced, &st.LastError,
		); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if lastSynced.Valid && strings.TrimSpace(lastSynced.String) != "" {
			v := lastSynced.String
			st.LastSyncedAt = &v
		}
		if err := tx.QueryRowContext(ctx, `
			SELECT COUNT(*) FROM changelog
			WHERE seq > ? AND seq NOT IN (SELECT local_seq FROM sync_applied_changelog_seqs)`, lastPushed).Scan(&st.PendingChanges); err != nil {
			return err
		}
		var outboxCount int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM sync_outbox`).Scan(&outboxCount); err != nil {
			return err
		}
		if st.PendingChanges == 0 && outboxCount > 0 {
			st.PendingChanges = outboxCount
		}
		return tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM sync_conflicts`).Scan(&st.ConflictCount)
	})
	if err != nil {
		return Status{}, err
	}

	if st.ServerURL == "" {
		st.ServerURL = c.serverURL
	}
	st.Configured = st.ServerURL != ""
	st.Authenticated = c.custody.HasAccessToken()
	st.E2EUnlocked = c.keys.Unlocked()
	st.TokenCustody = c.custody.Mode()

	// Best-effort refresh of server_seq via GET /v1/sync/state when online & authenticated.
	if st.Configured && st.Authenticated {
		var remoteState serverStateResponse
		if err := c.doAuthedJSON(ctx, http.MethodGet, "/v1/sync/state", nil, &remoteState); err == nil {
			if remoteState.ServerSeq > st.ServerSeq {
				st.ServerSeq = remoteState.ServerSeq
			}
		}
	}
	return st, nil
}

// Conflicts returns recorded sync conflicts from local SQLite ordered newest-first.
// limit <= 0 returns all recorded conflicts.
func (c *Client) Conflicts(ctx context.Context, limit int) ([]ConflictRecord, error) {
	out := []ConflictRecord{}
	err := c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		query := `
			SELECT conflict_id, entity_type, entity_id, base_revision, server_revision, resolved_revision,
			       local_device_id, remote_device_id, winner_device_id, conflicting_fields_json,
			       local_snapshot_json, remote_snapshot_json, merged_snapshot_json,
			       audit_id, resolution, status, created_at
			FROM sync_conflicts
			ORDER BY created_at DESC, conflict_id DESC`
		var rows *sql.Rows
		var err error
		if limit > 0 {
			rows, err = tx.QueryContext(ctx, query+` LIMIT ?`, limit)
		} else {
			rows, err = tx.QueryContext(ctx, query)
		}
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var rec ConflictRecord
			var fieldsRaw, localRaw, remoteRaw, mergedRaw string
			if err := rows.Scan(
				&rec.ConflictID, &rec.EntityType, &rec.EntityID, &rec.BaseRevision, &rec.ServerRevision, &rec.ResolvedRevision,
				&rec.LocalDeviceID, &rec.RemoteDeviceID, &rec.WinnerDeviceID, &fieldsRaw,
				&localRaw, &remoteRaw, &mergedRaw,
				&rec.AuditID, &rec.Resolution, &rec.Status, &rec.CreatedAt,
			); err != nil {
				return err
			}
			_ = json.Unmarshal([]byte(fieldsRaw), &rec.ConflictingFields)
			if rec.ConflictingFields == nil {
				rec.ConflictingFields = []FieldConflict{}
			}
			rec.LocalSnapshot = json.RawMessage(localRaw)
			rec.RemoteSnapshot = json.RawMessage(remoteRaw)
			rec.MergedSnapshot = json.RawMessage(mergedRaw)
			out = append(out, rec)
		}
		return rows.Err()
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// PendingOutboxRequests returns the currently queued encrypted push requests (read-only helper
// for testing and diagnostics). Contains only ciphertext, never keys or tokens.
func (c *Client) PendingOutboxCount(ctx context.Context) (int, error) {
	var n int
	err := c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM sync_outbox`).Scan(&n)
	})
	return n, err
}
