package syncclient

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
)

// ---- Pull & Field-Level LWW Conflict Resolution ----

// Pull incrementally fetches encrypted changes using GET /v1/sync/pull?after=<cursor>,
// decrypts payloads with the in-memory data_key, applies them to the local SQLite database
// (resolving concurrent same-field edits via field-level LWW + audit permission_used="sync.lww"),
// and advances the local cursor.
func (c *Client) Pull(ctx context.Context) (PullResult, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.pullLocked(ctx)
}

func (c *Client) pullLocked(ctx context.Context) (PullResult, error) {
	if !c.keys.Unlocked() {
		return PullResult{}, ErrKeyLocked
	}
	res := PullResult{Conflicts: []ConflictRecord{}}

	var cursor int64
	if err := c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT last_pulled_seq FROM sync_state WHERE profile_id = ?`, c.profileID).Scan(&cursor)
	}); err != nil {
		return PullResult{}, err
	}

	var allChanges []serverChangeRecord
	for {
		path := fmt.Sprintf("/v1/sync/pull?after=%s&limit=%d", url.QueryEscape(strconv.FormatInt(cursor, 10)), defaultPullBatchLimit)
		var page serverPullResponse
		if err := c.doAuthedJSON(ctx, http.MethodGet, path, nil, &page); err != nil {
			c.recordLastError(ctx, err.Error())
			return res, err
		}
		if page.ServerSeq > res.ServerSeq {
			res.ServerSeq = page.ServerSeq
		}
		allChanges = append(allChanges, page.Changes...)
		if page.NextSeq > cursor {
			cursor = page.NextSeq
		}
		if !page.HasMore {
			break
		}
	}

	// For non-venture entities with multiple remote revisions in the same pull window,
	// coalesce to the latest revision per (entity_type, entity_id) so a burst of remote
	// edits resolves cleanly against local unpushed edits in a single LWW merge.
	latestSeqByEntity := make(map[string]int64, len(allChanges))
	for _, ch := range allChanges {
		if ch.EntityType == EntityTypeSyncConflict || ch.EntityType == "venture" {
			continue
		}
		k := entityKey(ch.EntityType, ch.EntityID)
		if ch.Seq > latestSeqByEntity[k] {
			latestSeqByEntity[k] = ch.Seq
		}
	}

	for _, ch := range allChanges {
		if ch.EntityType != EntityTypeSyncConflict && ch.EntityType != "venture" {
			if latestSeqByEntity[entityKey(ch.EntityType, ch.EntityID)] > ch.Seq {
				if err := c.advanceCursorOnly(ctx, ch.Seq); err != nil {
					return res, err
				}
				continue
			}
		}
		applied, skippedSelf, conflictRec, err := c.applyRemoteChangeLocked(ctx, ch)
		if err != nil {
			c.recordLastError(ctx, err.Error())
			return res, err
		}
		if skippedSelf {
			res.SkippedSelf++
		} else if applied {
			res.PulledCount++
		}
		if conflictRec != nil {
			res.ConflictCount++
			res.Conflicts = append(res.Conflicts, *conflictRec)
		}
		if ch.Seq > cursor {
			cursor = ch.Seq
		}
	}

	if _, err := c.rehydrateDeferredLocked(ctx); err != nil {
		c.recordLastError(ctx, err.Error())
		return res, err
	}

	// Persist cursor and server_seq even if pull returned 0 changes.
	nowStr := c.nowRFC3339()
	if err := c.store.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			UPDATE sync_state
			SET last_pulled_seq = MAX(last_pulled_seq, ?),
			    last_server_seq = MAX(last_server_seq, ?),
			    last_error = '',
			    updated_at = ?
			WHERE profile_id = ?`,
			cursor, res.ServerSeq, nowStr, c.profileID,
		)
		return err
	}); err != nil {
		return res, err
	}
	res.CursorSeq = cursor

	return res, nil
}

func (c *Client) advanceCursorOnly(ctx context.Context, seq int64) error {
	return c.store.WithTx(ctx, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			UPDATE sync_state
			SET last_pulled_seq = MAX(last_pulled_seq, ?), updated_at = ?
			WHERE profile_id = ?`, seq, c.nowRFC3339(), c.profileID)
		return err
	})
}
