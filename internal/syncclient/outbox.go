package syncclient

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type outboxItem struct {
	ChangeID     string
	ChangelogSeq int64
	EntityType   string
	EntityID     string
	Op           string
	ClientRev    int
	PayloadJSON  string
	OccurredAt   string
}

// EnqueueLocalChangelog scans new immutable changelog rows (seq > last_pushed_changelog_seq),
// hydrates complete canonical SQLite snapshots for each changed entity, and inserts them
// idempotently into sync_outbox for encrypted push.
func (c *Client) EnqueueLocalChangelog(ctx context.Context) (int, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	enqueued := 0
	nowStr := c.nowShanghai().Format(time.RFC3339Nano)

	err := c.store.WithTx(ctx, func(tx *sql.Tx) error {
		if err := EnsureSyncSchemaTx(ctx, tx); err != nil {
			return err
		}
		var lastSeq int64
		err := tx.QueryRowContext(ctx,
			`SELECT last_pushed_changelog_seq FROM sync_state WHERE profile_id = ?`,
			c.profileID,
		).Scan(&lastSeq)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotPaired
		}
		if err != nil {
			return err
		}

		rows, err := tx.QueryContext(ctx, `
			SELECT seq, change_id, entity_type, entity_id, op, revision, payload_json, occurred_at
			FROM changelog
			WHERE seq > ?
			ORDER BY seq ASC`, lastSeq)
		if err != nil {
			return err
		}
		var items []outboxItem
		for rows.Next() {
			var it outboxItem
			if err := rows.Scan(&it.ChangelogSeq, &it.ChangeID, &it.EntityType, &it.EntityID, &it.Op, &it.ClientRev, &it.PayloadJSON, &it.OccurredAt); err != nil {
				rows.Close()
				return err
			}
			items = append(items, it)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}

		maxSeq := lastSeq
		for _, it := range items {
			if it.ChangelogSeq > maxSeq {
				maxSeq = it.ChangelogSeq
			}
			ct := canonicalEntityType(it.EntityType)
			// Hydrate full canonical row from SQLite so peers receive complete schema columns + lineage/blob metadata.
			payloadToSend := it.PayloadJSON
			if snap, ok, rerr := readEntitySnapshotTx(ctx, tx, ct, it.EntityID); rerr == nil && ok {
				depCount, derr := c.enqueueImplicitParentDepsTx(ctx, tx, ct, it.EntityID, snap, it.OccurredAt)
				if derr != nil {
					return derr
				}
				enqueued += depCount
				if raw, merr := json.Marshal(snap); merr == nil {
					payloadToSend = string(raw)
				}
			}

			res, err := tx.ExecContext(ctx, `
				INSERT INTO sync_outbox(change_id, changelog_seq, profile_id, entity_type, entity_id, op, client_rev, payload_json, occurred_at, pushed_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
				ON CONFLICT(change_id) DO NOTHING`,
				it.ChangeID, it.ChangelogSeq, c.profileID, ct, it.EntityID, it.Op, max(1, it.ClientRev), payloadToSend, it.OccurredAt,
			)
			if err != nil {
				return err
			}
			if n, _ := res.RowsAffected(); n > 0 {
				enqueued++
			}
		}

		if maxSeq > lastSeq {
			if _, err := tx.ExecContext(ctx,
				`UPDATE sync_state SET last_pushed_changelog_seq = ? WHERE profile_id = ?`,
				maxSeq, c.profileID); err != nil {
				return err
			}
		}

		// Record any local attachment blobs into sync_blob_state so they are uploaded before/during push.
		if _, err := tx.ExecContext(ctx, `
			INSERT OR IGNORE INTO sync_blob_state(sha256, profile_id, uploaded_at, downloaded_at, size_bytes)
			SELECT sha256, ?, NULL, ?, byte_size FROM attachment_blob`,
			c.profileID, nowStr,
		); err != nil {
			return err
		}
		return nil
	})
	return enqueued, err
}

// enqueueImplicitParentDepsTx ensures implicitly auto-created parent rows (such as
// src_manual_YYYY-MM-DD, src_manual_subscriptions, and acct_manual_cny inserted directly
// by app writers without their own changelog rows) are queued before child envelopes.
func (c *Client) enqueueImplicitParentDepsTx(
	ctx context.Context,
	tx *sql.Tx,
	childType, childID string,
	snap map[string]any,
	occurredAt string,
) (int, error) {
	if snap == nil {
		return 0, nil
	}
	enqueued := 0
	var ensureParent func(parentType, parentID string) error
	ensureParent = func(parentType, parentID string) error {
		parentID = strings.TrimSpace(parentID)
		if parentID == "" || (parentType == childType && parentID == childID) {
			return nil
		}
		var exists int
		if err := tx.QueryRowContext(ctx,
			`SELECT EXISTS(
				SELECT 1 FROM sync_outbox WHERE profile_id = ? AND entity_type = ? AND entity_id = ?
				UNION ALL
				SELECT 1 FROM sync_entity_state WHERE profile_id = ? AND entity_type = ? AND entity_id = ?
			)`,
			c.profileID, parentType, parentID, c.profileID, parentType, parentID,
		).Scan(&exists); err != nil {
			return err
		}
		if exists != 0 {
			return nil
		}

		parentSnap, ok, err := readEntitySnapshotTx(ctx, tx, parentType, parentID)
		if err != nil || !ok {
			return err
		}
		if parentType == "category" {
			if isSys, ok := int64FieldVal(parentSnap, "is_system"); ok && isSys != 0 {
				return nil
			}
		}
		if parentType == "account" {
			if err := ensureParent("source", strField(parentSnap, "source_id")); err != nil {
				return err
			}
		}
		raw, err := json.Marshal(parentSnap)
		if err != nil {
			return err
		}
		depChangeID := "chg_dep_" + parentType + "_" + parentID
		res, err := tx.ExecContext(ctx, `
			INSERT INTO sync_outbox(change_id, changelog_seq, profile_id, entity_type, entity_id, op, client_rev, payload_json, occurred_at, pushed_at)
			VALUES (?, 0, ?, ?, ?, 'create', 1, ?, ?, NULL)
			ON CONFLICT(change_id) DO NOTHING`,
			depChangeID, c.profileID, parentType, parentID, string(raw), occurredAt,
		)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n > 0 {
			enqueued++
		}
		return nil
	}

	if err := ensureParent("source", strField(snap, "source_id")); err != nil {
		return enqueued, err
	}
	if err := ensureParent("account", strField(snap, "account_id")); err != nil {
		return enqueued, err
	}
	if err := ensureParent("category", strField(snap, "category_id")); err != nil {
		return enqueued, err
	}
	return enqueued, nil
}

func (c *Client) flushOutbox(ctx context.Context, state localSyncState, dataKey []byte) (pushedCount int, headSeq int64, blobsUploaded int, err error) {
	// Upload any unuploaded encrypted attachment blobs first so peers can fetch them right away.
	blobsUploaded, err = c.uploadPendingBlobs(ctx, state, dataKey)
	if err != nil {
		return 0, 0, blobsUploaded, err
	}

	batchSize := c.opts.PushBatchSize
	if batchSize <= 0 || batchSize > DefaultPushBatchSize {
		batchSize = DefaultPushBatchSize
	}

	for {
		var pending []outboxItem
		err = c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
			rows, qerr := tx.QueryContext(ctx, `
				SELECT change_id, changelog_seq, entity_type, entity_id, op, client_rev, payload_json, occurred_at
				FROM sync_outbox
				WHERE profile_id = ? AND pushed_at IS NULL
				ORDER BY changelog_seq ASC, rowid ASC
				LIMIT ?`, c.profileID, batchSize)
			if qerr != nil {
				return qerr
			}
			defer rows.Close()
			for rows.Next() {
				var it outboxItem
				if serr := rows.Scan(&it.ChangeID, &it.ChangelogSeq, &it.EntityType, &it.EntityID, &it.Op, &it.ClientRev, &it.PayloadJSON, &it.OccurredAt); serr != nil {
					return serr
				}
				pending = append(pending, it)
			}
			return rows.Err()
		})
		if err != nil {
			return pushedCount, headSeq, blobsUploaded, err
		}
		if len(pending) == 0 {
			break
		}

		wireEnvs := make([]PushEnvelope, 0, len(pending))
		for _, it := range pending {
			nonceB64, ctB64, encErr := EncryptEnvelope(
				dataKey, state.HubID, c.profileID, it.EntityType, it.EntityID, it.ChangeID, []byte(it.PayloadJSON),
			)
			if encErr != nil {
				return pushedCount, headSeq, blobsUploaded, encErr
			}
			wireEnvs = append(wireEnvs, PushEnvelope{
				ChangeID:    it.ChangeID,
				EntityType:  it.EntityType,
				EntityID:    it.EntityID,
				Op:          it.Op,
				ClientRev:   it.ClientRev,
				EnvelopeVer: CurrentEnvelopeVersion,
				Nonce:       nonceB64,
				Ciphertext:  ctB64,
				OccurredAt:  it.OccurredAt,
			})
		}

		req := PushRequest{
			ProfileID: c.profileID,
			Envelopes: wireEnvs,
		}
		var resp PushResponse
		compress := c.opts.CompressPush || len(wireEnvs) >= 8
		if err := c.doAuthJSON(ctx, state, http.MethodPost, "/v1/sync/push", req, compress, &resp); err != nil {
			return pushedCount, headSeq, blobsUploaded, err
		}
		if resp.HeadSeq > headSeq {
			headSeq = resp.HeadSeq
		}

		acked := make(map[string]int64, len(resp.Accepted)+len(resp.DuplicateIDs))
		for _, a := range resp.Accepted {
			acked[a.ChangeID] = a.Seq
		}
		for _, dup := range resp.DuplicateIDs {
			if _, ok := acked[dup]; !ok {
				acked[dup] = resp.HeadSeq
			}
		}

		nowStr := c.nowShanghai().Format(time.RFC3339Nano)
		err = c.store.WithTx(ctx, func(tx *sql.Tx) error {
			for _, it := range pending {
				seq, ok := acked[it.ChangeID]
				if !ok {
					// If server accepted all implicitly without echoing individual IDs, still mark pushed.
					seq = resp.HeadSeq
				}
				if _, uerr := tx.ExecContext(ctx,
					`UPDATE sync_outbox SET pushed_at = ? WHERE change_id = ?`,
					nowStr, it.ChangeID); uerr != nil {
					return uerr
				}
				// Update 3-way merge base snapshot to match what we just pushed.
				snap, _ := extractSnapshotFromPayload([]byte(it.PayloadJSON))
				baseRaw, _ := json.Marshal(stripInternalKeys(snap))
				if _, uerr := tx.ExecContext(ctx, `
					INSERT INTO sync_entity_state(profile_id, entity_type, entity_id, last_seq, last_rev, base_snapshot_json, hydrated_at, updated_at)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?)
					ON CONFLICT(profile_id, entity_type, entity_id) DO UPDATE SET
						last_seq = MAX(sync_entity_state.last_seq, excluded.last_seq),
						last_rev = MAX(sync_entity_state.last_rev, excluded.last_rev),
						base_snapshot_json = excluded.base_snapshot_json,
						hydrated_at = excluded.hydrated_at,
						updated_at = excluded.updated_at`,
					c.profileID, it.EntityType, it.EntityID, seq, it.ClientRev, string(baseRaw), nowStr, nowStr,
				); uerr != nil {
					return uerr
				}
			}
			return nil
		})
		if err != nil {
			return pushedCount, headSeq, blobsUploaded, err
		}
		pushedCount += len(pending)
		if len(pending) < batchSize {
			break
		}
	}
	return pushedCount, headSeq, blobsUploaded, nil
}

func (c *Client) attachmentsDir() (string, bool) {
	if c.opts.AttachmentsDir != "" {
		return c.opts.AttachmentsDir, true
	}
	p := strings.TrimSpace(c.store.Path())
	if p == "" || p == ":memory:" {
		return "", false
	}
	return filepath.Join(filepath.Dir(p), "attachments"), true
}

func (c *Client) uploadPendingBlobs(ctx context.Context, state localSyncState, dataKey []byte) (int, error) {
	attDir, ok := c.attachmentsDir()
	if !ok {
		return 0, nil
	}
	type blobRow struct {
		sha256  string
		relPath string
		size    int64
	}
	var toUpload []blobRow
	err := c.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		rows, qerr := tx.QueryContext(ctx, `
			SELECT b.sha256, b.rel_path, b.byte_size
			FROM attachment_blob b
			LEFT JOIN sync_blob_state s ON s.sha256 = b.sha256
			WHERE s.uploaded_at IS NULL`)
		if qerr != nil {
			return qerr
		}
		defer rows.Close()
		for rows.Next() {
			var r blobRow
			if serr := rows.Scan(&r.sha256, &r.relPath, &r.size); serr != nil {
				return serr
			}
			toUpload = append(toUpload, r)
		}
		return rows.Err()
	})
	if err != nil {
		return 0, err
	}
	uploaded := 0
	for _, b := range toUpload {
		fullPath, err := safeJoinUnder(attDir, b.relPath)
		if err != nil {
			continue
		}
		raw, err := os.ReadFile(fullPath)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				continue
			}
			return uploaded, err
		}
		sealed, err := EncryptBlob(dataKey, state.HubID, c.profileID, b.sha256, raw)
		if err != nil {
			return uploaded, err
		}
		if len(sealed) > MaxBlobBytes {
			return uploaded, fmt.Errorf("syncclient: encrypted blob %s exceeds %d byte limit", b.sha256, MaxBlobBytes)
		}
		if err := c.putEncryptedBlob(ctx, state, b.sha256, sealed); err != nil {
			return uploaded, err
		}
		nowStr := c.nowShanghai().Format(time.RFC3339Nano)
		if err := c.store.WithTx(ctx, func(tx *sql.Tx) error {
			_, uerr := tx.ExecContext(ctx, `
				INSERT INTO sync_blob_state(sha256, profile_id, uploaded_at, size_bytes)
				VALUES (?, ?, ?, ?)
				ON CONFLICT(sha256) DO UPDATE SET
					uploaded_at = excluded.uploaded_at,
					size_bytes = excluded.size_bytes`,
				b.sha256, c.profileID, nowStr, int64(len(sealed)),
			)
			return uerr
		}); err != nil {
			return uploaded, err
		}
		uploaded++
	}
	return uploaded, nil
}

func (c *Client) downloadMissingBlobs(ctx context.Context, state localSyncState, dataKey []byte, refs []blobRef) (int, error) {
	attDir, ok := c.attachmentsDir()
	if !ok || len(refs) == 0 {
		return 0, nil
	}
	downloaded := 0
	seen := make(map[string]struct{}, len(refs))
	for _, ref := range refs {
		if ref.SHA256 == "" {
			continue
		}
		if _, dup := seen[ref.SHA256]; dup {
			continue
		}
		seen[ref.SHA256] = struct{}{}
		destPath, err := safeJoinUnder(attDir, ref.RelPath)
		if err != nil {
			continue
		}
		if _, err := os.Stat(destPath); err == nil {
			continue
		}
		sealed, found, err := c.getEncryptedBlob(ctx, state, ref.SHA256)
		if err != nil {
			return downloaded, err
		}
		if !found {
			continue
		}
		raw, err := DecryptBlob(dataKey, state.HubID, c.profileID, ref.SHA256, sealed)
		if err != nil {
			return downloaded, fmt.Errorf("decrypt blob %s: %w", ref.SHA256, err)
		}
		actualHash := sha256.Sum256(raw)
		if hex.EncodeToString(actualHash[:]) != strings.ToLower(ref.SHA256) {
			return downloaded, fmt.Errorf("%w: downloaded blob %s sha256 mismatch", ErrDecryptFailed, ref.SHA256)
		}
		if err := os.MkdirAll(filepath.Dir(destPath), 0o700); err != nil {
			return downloaded, err
		}
		tmp := destPath + ".tmp"
		if err := os.WriteFile(tmp, raw, 0o600); err != nil {
			return downloaded, err
		}
		if err := os.Rename(tmp, destPath); err != nil {
			_ = os.Remove(tmp)
			return downloaded, err
		}
		nowStr := c.nowShanghai().Format(time.RFC3339Nano)
		if err := c.store.WithTx(ctx, func(tx *sql.Tx) error {
			_, uerr := tx.ExecContext(ctx, `
				INSERT INTO sync_blob_state(sha256, profile_id, downloaded_at, size_bytes)
				VALUES (?, ?, ?, ?)
				ON CONFLICT(sha256) DO UPDATE SET
					downloaded_at = excluded.downloaded_at,
					size_bytes = excluded.size_bytes`,
				ref.SHA256, c.profileID, nowStr, int64(len(raw)),
			)
			return uerr
		}); err != nil {
			return downloaded, err
		}
		downloaded++
	}
	return downloaded, nil
}

func (c *Client) putEncryptedBlob(ctx context.Context, state localSyncState, sha256Hex string, sealed []byte) error {
	httpClient, err := c.httpClientForState(state, defaultHTTPTimeout)
	if err != nil {
		return err
	}
	endpoint := fmt.Sprintf("%s/v1/sync/blobs/%s?profile_id=%s",
		state.HubURL, url.PathEscape(sha256Hex), url.QueryEscape(c.profileID))
	return c.doWithAuthRetry(ctx, state, func(token string) error {
		req, err := http.NewRequestWithContext(ctx, http.MethodPut, endpoint, bytes.NewReader(sealed))
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "application/octet-stream")
		req.Header.Set("Authorization", "Bearer "+token)
		resp, err := httpClient.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		body, err := readBoundedBody(resp.Body, maxJSONRespBytes)
		if err != nil {
			return err
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return decodeAPIError(resp.StatusCode, body)
		}
		return nil
	})
}

func (c *Client) getEncryptedBlob(ctx context.Context, state localSyncState, sha256Hex string) ([]byte, bool, error) {
	httpClient, err := c.httpClientForState(state, defaultHTTPTimeout)
	if err != nil {
		return nil, false, err
	}
	endpoint := fmt.Sprintf("%s/v1/sync/blobs/%s?profile_id=%s",
		state.HubURL, url.PathEscape(sha256Hex), url.QueryEscape(c.profileID))
	var out []byte
	var found bool
	err = c.doWithAuthRetry(ctx, state, func(token string) error {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+token)
		resp, err := httpClient.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode == http.StatusNotFound {
			found = false
			return nil
		}
		body, err := readBoundedBody(resp.Body, MaxBlobBytes+64)
		if err != nil {
			return err
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return decodeAPIError(resp.StatusCode, body)
		}
		out = body
		found = true
		return nil
	})
	return out, found, err
}

func safeJoinUnder(root, relPath string) (string, error) {
	cleanRel := filepath.Clean(filepath.FromSlash(strings.TrimSpace(relPath)))
	if cleanRel == "" || cleanRel == "." || filepath.IsAbs(cleanRel) || strings.HasPrefix(cleanRel, "..") {
		return "", fmt.Errorf("syncclient: unsafe attachment relative path %q", relPath)
	}
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	joined := filepath.Join(absRoot, cleanRel)
	if !strings.HasPrefix(joined, absRoot+string(filepath.Separator)) {
		return "", fmt.Errorf("syncclient: path escapes attachments root")
	}
	return joined, nil
}
