package syncclient

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"yunshu/internal/model"
)

// ---- Outbox & Push ----

type outboxEntityMeta struct {
	EntityType   string          `json:"entity_type"`
	EntityID     string          `json:"entity_id"`
	MaxLocalSeq  int64           `json:"max_local_seq"`
	SnapshotJSON json.RawMessage `json:"snapshot_json"`
	UpdatedAt    string          `json:"updated_at"`
}

type outboxRow struct {
	BatchID        int64
	IdempotencyKey string
	MaxLocalSeq    int64
	Request        serverPushRequest
	Meta           []outboxEntityMeta
}

// Push packs unpushed local changelog mutations into E2E-encrypted batch(es) with
// idempotency_key and base_revision, sending them to POST /v1/sync/push.
// If offline or transport fails, data remains intact in local changelog and sync_outbox
// for automatic catch-up once connectivity returns.
func (c *Client) Push(ctx context.Context) (PushResult, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.pushLocked(ctx, "")
}

// PushWithIdempotencyKey behaves like Push but uses an explicit caller-provided idempotency_key
// for the first newly packed batch (useful for deterministic retries and idempotency verification).
func (c *Client) PushWithIdempotencyKey(ctx context.Context, idempotencyKey string) (PushResult, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.pushLocked(ctx, strings.TrimSpace(idempotencyKey))
}

// ReplayPushRequest re-sends an identical push request with the same idempotency_key (for testing
// exact-once idempotency replay against the server).
func (c *Client) ReplayPushRequest(ctx context.Context, idempotencyKey string, changes []serverPushChange) (PushResult, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	req := serverPushRequest{IdempotencyKey: idempotencyKey, Changes: changes}
	var resp serverPushResponse
	if err := c.doAuthedJSON(ctx, http.MethodPost, "/v1/sync/push", req, &resp); err != nil {
		return PushResult{}, err
	}
	return PushResult{
		PushedCount:    len(resp.Applied),
		BatchesSent:    1,
		Replayed:       resp.Replayed,
		ServerSeq:      resp.ServerSeq,
		IdempotencyKey: resp.IdempotencyKey,
	}, nil
}

func (c *Client) pushLocked(ctx context.Context, overrideKey string) (PushResult, error) {
	if !c.keys.Unlocked() {
		return PushResult{}, ErrKeyLocked
	}
	var total PushResult

	// 1. Flush any previously built un-ACKed encrypted outbox batches first (preserves exact
	//    idempotency_key + ciphertext across offline retries and lost ACKs).
	if err := c.flushOutboxLocked(ctx, &total); err != nil {
		c.recordLastError(ctx, err.Error())
		return total, err
	}

	// 2. Pack new unpushed local changelog rows into encrypted outbox batch(es) and flush.
	if err := c.enqueueLocalChangelogLocked(ctx, overrideKey); err != nil {
		c.recordLastError(ctx, err.Error())
		return total, err
	}
	if err := c.flushOutboxLocked(ctx, &total); err != nil {
		c.recordLastError(ctx, err.Error())
		return total, err
	}

	c.recordLastError(ctx, "")
	return total, nil
}

func (c *Client) enqueueLocalChangelogLocked(ctx context.Context, overrideKey string) error {
	var rows []localChangelogRow
	var serverRevs map[string]int64

	err := c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var lastPushed int64
		if err := tx.QueryRowContext(ctx, `SELECT last_pushed_local_seq FROM sync_state WHERE profile_id = ?`, c.profileID).Scan(&lastPushed); err != nil {
			return err
		}
		qRows, err := tx.QueryContext(ctx, `
			SELECT seq, change_id, entity_type, entity_id, op, revision, payload_json,
			       audit_id, idempotency_key, actor_id, entrypoint, occurred_at
			FROM changelog
			WHERE seq > ?
			  AND seq NOT IN (SELECT local_seq FROM sync_applied_changelog_seqs)
			ORDER BY seq ASC`, lastPushed)
		if err != nil {
			return err
		}
		defer qRows.Close()
		for qRows.Next() {
			var r localChangelogRow
			if err := qRows.Scan(
				&r.Seq, &r.ChangeID, &r.EntityType, &r.EntityID, &r.Op, &r.Revision, &r.PayloadJSON,
				&r.AuditID, &r.IdempotencyKey, &r.ActorID, &r.Entrypoint, &r.OccurredAt,
			); err != nil {
				return err
			}
			rows = append(rows, r)
		}
		if err := qRows.Err(); err != nil {
			return err
		}

		serverRevs = make(map[string]int64, len(rows))
		for _, r := range rows {
			k := entityKey(r.EntityType, r.EntityID)
			if _, ok := serverRevs[k]; ok {
				continue
			}
			var rev int64
			err := tx.QueryRowContext(ctx, `
				SELECT server_revision FROM sync_entity_state
				WHERE entity_type = ? AND entity_id = ?`, r.EntityType, r.EntityID).Scan(&rev)
			if errors.Is(err, sql.ErrNoRows) {
				rev = 0
			} else if err != nil {
				return err
			}
			serverRevs[k] = rev
		}
		return nil
	})
	if err != nil {
		return err
	}
	if len(rows) == 0 {
		return nil
	}

	// Build ordered batches where each batch contains at most one mutation per (entity_type, entity_id).
	// If an entity has multiple unpushed changes, coalesce them unless a never-pushed entity (base_rev=0)
	// transitions to void (which server requires as create@0 then void@1).
	type pendingItem struct {
		entityType      string
		entityID        string
		baseRev         int64
		serverOp        string
		localOp         string
		snapshot        json.RawMessage
		extra           json.RawMessage
		clientUpdatedAt string
		maxLocalSeq     int64
	}

	var batches [][]pendingItem
	currentBatch := make([]pendingItem, 0)
	currentIndex := make(map[string]int)

	flushBatch := func() {
		if len(currentBatch) > 0 {
			batches = append(batches, currentBatch)
			currentBatch = make([]pendingItem, 0)
			currentIndex = make(map[string]int)
		}
	}

	for _, r := range rows {
		snap, extra, err := extractSnapshotFromChangelog(r)
		if err != nil {
			return err
		}
		k := entityKey(r.EntityType, r.EntityID)
		baseRev := serverRevs[k]

		if idx, exists := currentIndex[k]; exists {
			existing := &currentBatch[idx]
			if existing.baseRev == 0 && r.Op == "void" {
				// Server forbids op="void" with base_revision=0: commit the create first, then void@1.
				flushBatch()
				serverRevs[k] = 1
				currentIndex[k] = len(currentBatch)
				currentBatch = append(currentBatch, pendingItem{
					entityType:      r.EntityType,
					entityID:        r.EntityID,
					baseRev:         1,
					serverOp:        "void",
					localOp:         r.Op,
					snapshot:        snap,
					extra:           extra,
					clientUpdatedAt: r.OccurredAt,
					maxLocalSeq:     r.Seq,
				})
				continue
			}
			// Coalesce onto the existing pending item in this batch.
			existing.snapshot = snap
			if len(extra) > 0 {
				existing.extra = extra
			}
			existing.localOp = r.Op
			existing.clientUpdatedAt = r.OccurredAt
			existing.maxLocalSeq = r.Seq
			if r.Op == "void" && existing.baseRev >= 1 {
				existing.serverOp = "void"
			}
			continue
		}

		if len(currentBatch) >= defaultPushBatchLimit {
			flushBatch()
		}

		srvOp := mapToServerOp(baseRev, r.Op)
		currentIndex[k] = len(currentBatch)
		currentBatch = append(currentBatch, pendingItem{
			entityType:      r.EntityType,
			entityID:        r.EntityID,
			baseRev:         baseRev,
			serverOp:        srvOp,
			localOp:         r.Op,
			snapshot:        snap,
			extra:           extra,
			clientUpdatedAt: r.OccurredAt,
			maxLocalSeq:     r.Seq,
		})
	}
	flushBatch()

	nowStr := c.nowRFC3339()
	return c.store.WithTx(ctx, func(tx *sql.Tx) error {
		for bIdx, items := range batches {
			pushChanges := make([]serverPushChange, 0, len(items))
			metaList := make([]outboxEntityMeta, 0, len(items))
			var maxSeq int64
			for _, it := range items {
				env := encryptedEntityEnvelope{
					SchemaVersion:   1,
					EntityType:      it.entityType,
					EntityID:        it.entityID,
					Op:              it.serverOp,
					LocalOp:         it.localOp,
					ClientUpdatedAt: it.clientUpdatedAt,
					DeviceID:        c.deviceID,
					Snapshot:        it.snapshot,
					Extra:           it.extra,
				}
				plainBytes, err := json.Marshal(env)
				if err != nil {
					return err
				}
				ct, nonce, keyVer, err := c.keys.Encrypt(it.entityType, it.entityID, plainBytes)
				if err != nil {
					return err
				}
				pushChanges = append(pushChanges, serverPushChange{
					EntityType:      it.entityType,
					EntityID:        it.entityID,
					Op:              it.serverOp,
					BaseRevision:    it.baseRev,
					Ciphertext:      ct,
					Nonce:           nonce,
					KeyVersion:      keyVer,
					ClientUpdatedAt: normalizeRFC3339(it.clientUpdatedAt, nowStr),
				})
				metaList = append(metaList, outboxEntityMeta{
					EntityType:   it.entityType,
					EntityID:     it.entityID,
					MaxLocalSeq:  it.maxLocalSeq,
					SnapshotJSON: it.snapshot,
					UpdatedAt:    it.clientUpdatedAt,
				})
				if it.maxLocalSeq > maxSeq {
					maxSeq = it.maxLocalSeq
				}
			}

			idemKey := "push_" + model.NewRequestID()
			if bIdx == 0 && overrideKey != "" {
				idemKey = overrideKey
			}
			reqPayload := serverPushRequest{
				IdempotencyKey: idemKey,
				Changes:        pushChanges,
			}
			reqJSON, err := json.Marshal(reqPayload)
			if err != nil {
				return err
			}
			metaJSON, err := json.Marshal(metaList)
			if err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO sync_outbox(idempotency_key, max_local_seq, request_json, entity_meta_json, created_at)
				VALUES(?, ?, ?, ?, ?)`,
				idemKey, maxSeq, string(reqJSON), string(metaJSON), nowStr,
			); err != nil {
				return err
			}
		}
		return nil
	})
}

func normalizeRFC3339(ts, fallback string) string {
	if t, err := parseTimestampFlexible(ts); err == nil {
		return t.UTC().Format(time.RFC3339Nano)
	}
	return fallback
}
