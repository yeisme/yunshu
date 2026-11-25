package sync

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"yunshu/server/internal/store"
)

const (
	MaxPushBatchSize  = 500
	DefaultPullLimit  = 500
	MaxPullLimit      = 500
	MinIdempotencyLen = 8
	MaxIdempotencyLen = 200
)

// ConflictDetail identifies a single entity whose base_revision did not match server head.
type ConflictDetail struct {
	EntityType     string `json:"entity_type"`
	EntityID       string `json:"entity_id"`
	BaseRevision   int64  `json:"base_revision"`
	ServerRevision int64  `json:"server_revision"`
	ServerSeq      int64  `json:"server_seq"`
	Status         string `json:"status"`
}

// Error represents a structured sync domain error (including 409 revision conflicts).
type Error struct {
	HTTPStatus     int
	Code           string
	Message        string
	Retryable      bool
	ServerSeq      int64
	ServerRevision *int64
	Conflicts      []ConflictDetail
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

func ErrInvalidArgument(msg string) *Error {
	return &Error{HTTPStatus: http.StatusBadRequest, Code: "YUNSHU_INVALID_ARGUMENT", Message: msg}
}

func ErrPhysicalDeleteForbidden() *Error {
	return &Error{
		HTTPStatus: http.StatusBadRequest,
		Code:       "YUNSHU_PHYSICAL_DELETE_FORBIDDEN",
		Message:    "physical delete is forbidden; use op=\"void\" to record a status change",
	}
}

func ErrIdempotencyConflict() *Error {
	return &Error{
		HTTPStatus: http.StatusConflict,
		Code:       "YUNSHU_IDEMPOTENCY_CONFLICT",
		Message:    "idempotency_key was already used with a different payload",
	}
}

// PushChange describes one E2E-encrypted entity mutation submitted by a device.
type PushChange struct {
	EntityType      string `json:"entity_type"`
	EntityID        string `json:"entity_id"`
	Op              string `json:"op"` // create | update | upsert | void
	BaseRevision    int64  `json:"base_revision"`
	Ciphertext      string `json:"ciphertext"`
	Nonce           string `json:"nonce,omitempty"`
	KeyVersion      int    `json:"key_version,omitempty"`
	ClientUpdatedAt string `json:"client_updated_at,omitempty"`
}

// PushInput is the request payload for POST /v1/sync/push.
type PushInput struct {
	IdempotencyKey string       `json:"idempotency_key"`
	Changes        []PushChange `json:"changes"`
}

// AppliedChange is the server receipt for a single committed change.
type AppliedChange struct {
	ChangeID   string `json:"change_id"`
	EntityType string `json:"entity_type"`
	EntityID   string `json:"entity_id"`
	Op         string `json:"op"`
	Revision   int64  `json:"revision"`
	Seq        int64  `json:"seq"`
	Status     string `json:"status"`
}

// PushResult is the receipt returned by POST /v1/sync/push.
type PushResult struct {
	IdempotencyKey string          `json:"idempotency_key"`
	Replayed       bool            `json:"replayed"`
	ServerSeq      int64           `json:"server_seq"`
	AuditID        string          `json:"audit_id"`
	Applied        []AppliedChange `json:"applied"`
}

// ChangeRecord is a single ordered item returned by GET /v1/sync/pull.
type ChangeRecord struct {
	ChangeID        string  `json:"change_id"`
	Seq             int64   `json:"seq"`
	DeviceID        string  `json:"device_id"`
	EntityType      string  `json:"entity_type"`
	EntityID        string  `json:"entity_id"`
	Op              string  `json:"op"`
	Revision        int64   `json:"revision"`
	Status          string  `json:"status"`
	Ciphertext      string  `json:"ciphertext"`
	Nonce           string  `json:"nonce,omitempty"`
	KeyVersion      int     `json:"key_version"`
	ClientUpdatedAt *string `json:"client_updated_at,omitempty"`
	CreatedAt       string  `json:"created_at"`
}

// PullResult is the response payload for GET /v1/sync/pull.
type PullResult struct {
	Changes   []ChangeRecord `json:"changes"`
	NextSeq   int64          `json:"next_seq"`
	ServerSeq int64          `json:"server_seq"`
	HasMore   bool           `json:"has_more"`
}

// StateResult is the response payload for GET /v1/sync/state.
type StateResult struct {
	UserID         string           `json:"user_id"`
	ServerSeq      int64            `json:"server_seq"`
	TotalEntities  int64            `json:"total_entities"`
	ActiveEntities int64            `json:"active_entities"`
	VoidedEntities int64            `json:"voided_entities"`
	EntityCounts   map[string]int64 `json:"entity_counts"`
	LastPushedAt   *string          `json:"last_pushed_at"`
	DeviceCount    int64            `json:"device_count"`
}

// Service implements idempotent optimistic-concurrency push, ordered pull, and state summary.
type Service struct {
	store *store.Store
}

// NewService constructs a Sync Service backed by st.
func NewService(st *store.Store) *Service {
	return &Service{store: st}
}

func validateIdempotencyKey(key string) error {
	if len(key) < MinIdempotencyLen || len(key) > MaxIdempotencyLen {
		return ErrInvalidArgument(fmt.Sprintf("idempotency_key is required (%d-%d printable ASCII characters)", MinIdempotencyLen, MaxIdempotencyLen))
	}
	for i := 0; i < len(key); i++ {
		c := key[i]
		if c < 0x21 || c > 0x7e {
			return ErrInvalidArgument("idempotency_key must contain only printable non-whitespace ASCII characters")
		}
	}
	return nil
}

func normalizeChanges(changes []PushChange) ([]PushChange, error) {
	if len(changes) == 0 {
		return nil, ErrInvalidArgument("changes must contain at least one item")
	}
	if len(changes) > MaxPushBatchSize {
		return nil, ErrInvalidArgument(fmt.Sprintf("changes exceeds maximum batch size of %d", MaxPushBatchSize))
	}

	seen := make(map[string]struct{}, len(changes))
	out := make([]PushChange, len(changes))
	for i, c := range changes {
		c.EntityType = strings.TrimSpace(c.EntityType)
		c.EntityID = strings.TrimSpace(c.EntityID)
		c.Op = strings.ToLower(strings.TrimSpace(c.Op))
		if c.EntityType == "" || len(c.EntityType) > 64 {
			return nil, ErrInvalidArgument(fmt.Sprintf("changes[%d].entity_type is required", i))
		}
		if c.EntityID == "" || len(c.EntityID) > 128 {
			return nil, ErrInvalidArgument(fmt.Sprintf("changes[%d].entity_id is required", i))
		}
		if c.BaseRevision < 0 {
			return nil, ErrInvalidArgument(fmt.Sprintf("changes[%d].base_revision must be >= 0", i))
		}

		switch c.Op {
		case "delete", "hard_delete", "remove", "purge":
			return nil, ErrPhysicalDeleteForbidden()
		case "create":
			if c.BaseRevision != 0 {
				return nil, ErrInvalidArgument(fmt.Sprintf("changes[%d]: op=create requires base_revision=0", i))
			}
		case "update", "void":
			if c.BaseRevision < 1 {
				return nil, ErrInvalidArgument(fmt.Sprintf("changes[%d]: op=%s requires base_revision >= 1", i, c.Op))
			}
		case "upsert":
			// base_revision == 0 creates; >= 1 updates.
		default:
			return nil, ErrInvalidArgument(fmt.Sprintf("changes[%d].op must be one of create, update, upsert, void", i))
		}

		if strings.TrimSpace(c.Ciphertext) == "" {
			return nil, ErrInvalidArgument(fmt.Sprintf("changes[%d].ciphertext is required", i))
		}
		if c.KeyVersion == 0 {
			c.KeyVersion = 1
		}
		if c.KeyVersion < 1 {
			return nil, ErrInvalidArgument(fmt.Sprintf("changes[%d].key_version must be >= 1", i))
		}
		if c.ClientUpdatedAt != "" {
			if _, err := store.ParseTime(c.ClientUpdatedAt); err != nil {
				return nil, ErrInvalidArgument(fmt.Sprintf("changes[%d].client_updated_at must be RFC3339", i))
			}
		}

		dupKey := c.EntityType + "\x00" + c.EntityID
		if _, exists := seen[dupKey]; exists {
			return nil, ErrInvalidArgument(fmt.Sprintf("duplicate entity (%s, %s) within a single push batch", c.EntityType, c.EntityID))
		}
		seen[dupKey] = struct{}{}
		out[i] = c
	}
	return out, nil
}

// Push atomically validates idempotency + base_revision and commits sync_entity, change_log,
// audit_events, and sync_idempotency in one SQLite immediate transaction.
func (s *Service) Push(ctx context.Context, userID, deviceID string, in PushInput) (PushResult, error) {
	if err := validateIdempotencyKey(in.IdempotencyKey); err != nil {
		return PushResult{}, err
	}
	changes, err := normalizeChanges(in.Changes)
	if err != nil {
		return PushResult{}, err
	}

	requestHash, err := store.SHA256JSON(changes)
	if err != nil {
		return PushResult{}, fmt.Errorf("hash push payload: %w", err)
	}

	now := s.store.Now()
	nowStr := store.FormatTime(now)
	var result PushResult

	err = s.store.WithTx(ctx, func(tx *sql.Tx) error {
		// 1. Check idempotency table first so retries return original receipt even after revision moved.
		var existingReqHash, existingRespJSON string
		err := tx.QueryRowContext(ctx, `
			SELECT request_hash, response_json
			FROM sync_idempotency
			WHERE user_id = ? AND idempotency_key = ?
		`, userID, in.IdempotencyKey).Scan(&existingReqHash, &existingRespJSON)
		if err == nil {
			if existingReqHash != requestHash {
				return ErrIdempotencyConflict()
			}
			var cached PushResult
			if uerr := json.Unmarshal([]byte(existingRespJSON), &cached); uerr != nil {
				return fmt.Errorf("decode cached push receipt: %w", uerr)
			}
			cached.Replayed = true
			result = cached
			return nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("query sync_idempotency: %w", err)
		}

		// 2. Ensure user_sync_state exists and read current server_seq.
		if _, err := tx.ExecContext(ctx, `
			INSERT OR IGNORE INTO user_sync_state (user_id, last_seq, updated_at) VALUES (?, 0, ?)
		`, userID, nowStr); err != nil {
			return fmt.Errorf("ensure user_sync_state: %w", err)
		}
		var currentSeq int64
		if err := tx.QueryRowContext(ctx, `SELECT last_seq FROM user_sync_state WHERE user_id = ?`, userID).Scan(&currentSeq); err != nil {
			return fmt.Errorf("read user_sync_state: %w", err)
		}

		// 3. Optimistic concurrency check across every change in the batch before mutating anything.
		type beforeSnapshot struct {
			EntityType string `json:"entity_type"`
			EntityID   string `json:"entity_id"`
			Revision   int64  `json:"revision"`
			Status     string `json:"status"`
		}
		beforeList := make([]beforeSnapshot, 0, len(changes))
		var conflicts []ConflictDetail

		for _, c := range changes {
			var (
				srvRev    int64
				srvSeq    int64
				srvStatus string
			)
			err := tx.QueryRowContext(ctx, `
				SELECT revision, last_seq, status
				FROM sync_entity
				WHERE user_id = ? AND entity_type = ? AND entity_id = ?
			`, userID, c.EntityType, c.EntityID).Scan(&srvRev, &srvSeq, &srvStatus)
			if errors.Is(err, sql.ErrNoRows) {
				srvRev = 0
				srvSeq = 0
				srvStatus = "absent"
			} else if err != nil {
				return fmt.Errorf("read sync_entity revision: %w", err)
			}

			if c.BaseRevision != srvRev {
				conflicts = append(conflicts, ConflictDetail{
					EntityType:     c.EntityType,
					EntityID:       c.EntityID,
					BaseRevision:   c.BaseRevision,
					ServerRevision: srvRev,
					ServerSeq:      srvSeq,
					Status:         srvStatus,
				})
				continue
			}
			beforeList = append(beforeList, beforeSnapshot{
				EntityType: c.EntityType,
				EntityID:   c.EntityID,
				Revision:   srvRev,
				Status:     srvStatus,
			})
		}

		if len(conflicts) > 0 {
			firstRev := conflicts[0].ServerRevision
			return &Error{
				HTTPStatus:     http.StatusConflict,
				Code:           "YUNSHU_REVISION_CONFLICT",
				Message:        fmt.Sprintf("base_revision mismatch for %d entity(ies); pull latest changes before retrying", len(conflicts)),
				Retryable:      false,
				ServerSeq:      currentSeq,
				ServerRevision: &firstRev,
				Conflicts:      conflicts,
			}
		}

		// 4. Apply every change: sync_entity + change_log (ordered, monotonic per-user seq).
		applied := make([]AppliedChange, 0, len(changes))
		refs := make([]string, 0, len(changes))
		firstSeq := currentSeq + 1
		seq := currentSeq

		for _, c := range changes {
			seq++
			newRev := c.BaseRevision + 1
			status := "active"
			if c.Op == "void" {
				status = "voided"
			}
			changeID, err := store.NewID("chg_")
			if err != nil {
				return err
			}
			var clientUpdated sql.NullString
			if c.ClientUpdatedAt != "" {
				clientUpdated = sql.NullString{String: c.ClientUpdatedAt, Valid: true}
			}

			if c.BaseRevision == 0 {
				if _, err := tx.ExecContext(ctx, `
					INSERT INTO sync_entity (
						user_id, entity_type, entity_id, revision, status,
						ciphertext, nonce, key_version, last_seq, last_device_id,
						client_updated_at, updated_at
					) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				`, userID, c.EntityType, c.EntityID, newRev, status,
					c.Ciphertext, c.Nonce, c.KeyVersion, seq, deviceID, clientUpdated, nowStr,
				); err != nil {
					return fmt.Errorf("insert sync_entity: %w", err)
				}
			} else {
				res, err := tx.ExecContext(ctx, `
					UPDATE sync_entity
					SET revision = ?, status = ?, ciphertext = ?, nonce = ?, key_version = ?,
					    last_seq = ?, last_device_id = ?, client_updated_at = ?, updated_at = ?
					WHERE user_id = ? AND entity_type = ? AND entity_id = ? AND revision = ?
				`, newRev, status, c.Ciphertext, c.Nonce, c.KeyVersion,
					seq, deviceID, clientUpdated, nowStr,
					userID, c.EntityType, c.EntityID, c.BaseRevision,
				)
				if err != nil {
					return fmt.Errorf("update sync_entity: %w", err)
				}
				if n, _ := res.RowsAffected(); n != 1 {
					return fmt.Errorf("concurrent update race on %s/%s", c.EntityType, c.EntityID)
				}
			}

			if _, err := tx.ExecContext(ctx, `
				INSERT INTO change_log (
					change_id, user_id, seq, device_id, entity_type, entity_id,
					op, revision, status, ciphertext, nonce, key_version,
					idempotency_key, client_updated_at, created_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`, changeID, userID, seq, deviceID, c.EntityType, c.EntityID,
				c.Op, newRev, status, c.Ciphertext, c.Nonce, c.KeyVersion,
				in.IdempotencyKey, clientUpdated, nowStr,
			); err != nil {
				return fmt.Errorf("insert change_log: %w", err)
			}

			applied = append(applied, AppliedChange{
				ChangeID:   changeID,
				EntityType: c.EntityType,
				EntityID:   c.EntityID,
				Op:         c.Op,
				Revision:   newRev,
				Seq:        seq,
				Status:     status,
			})
			refs = append(refs, c.EntityType+":"+c.EntityID)
		}

		// 5. Advance user_sync_state.
		if _, err := tx.ExecContext(ctx, `
			UPDATE user_sync_state SET last_seq = ?, last_pushed_at = ?, updated_at = ? WHERE user_id = ?
		`, seq, nowStr, nowStr, userID); err != nil {
			return fmt.Errorf("update user_sync_state: %w", err)
		}

		// 6. Append hash-chained audit event in the SAME transaction (never stores plaintext payload).
		beforeHash, err := store.SHA256JSON(beforeList)
		if err != nil {
			return err
		}
		afterHash, err := store.SHA256JSON(applied)
		if err != nil {
			return err
		}
		auditID, err := store.AppendAuditTx(ctx, tx, store.AuditInput{
			UserID:         userID,
			DeviceID:       deviceID,
			ActorType:      "device",
			ActorID:        deviceID,
			Action:         "sync.push",
			ResourceRefs:   refs,
			IdempotencyKey: in.IdempotencyKey,
			BeforeHash:     beforeHash,
			AfterHash:      afterHash,
			OccurredAt:     now,
		})
		if err != nil {
			return err
		}

		resObj := PushResult{
			IdempotencyKey: in.IdempotencyKey,
			Replayed:       false,
			ServerSeq:      seq,
			AuditID:        auditID,
			Applied:        applied,
		}
		respBytes, err := json.Marshal(resObj)
		if err != nil {
			return fmt.Errorf("marshal push receipt: %w", err)
		}

		// 7. Persist idempotency receipt in the SAME transaction.
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO sync_idempotency (user_id, idempotency_key, request_hash, response_json, first_seq, last_seq, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)
		`, userID, in.IdempotencyKey, requestHash, string(respBytes), firstSeq, seq, nowStr); err != nil {
			return fmt.Errorf("insert sync_idempotency: %w", err)
		}

		result = resObj
		return nil
	})
	if err != nil {
		return PushResult{}, err
	}
	return result, nil
}

// Pull returns ordered change_log entries for userID with seq > after, up to limit (default/max 500).
func (s *Service) Pull(ctx context.Context, userID string, after int64, limit int) (PullResult, error) {
	if after < 0 {
		return PullResult{}, ErrInvalidArgument("after must be >= 0")
	}
	if limit == 0 {
		limit = DefaultPullLimit
	}
	if limit < 0 {
		return PullResult{}, ErrInvalidArgument("limit must be positive")
	}
	if limit > MaxPullLimit {
		limit = MaxPullLimit
	}

	var serverSeq int64
	changes := make([]ChangeRecord, 0)
	err := s.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		err := tx.QueryRowContext(ctx, `
			SELECT COALESCE(last_seq, 0) FROM user_sync_state WHERE user_id = ?
		`, userID).Scan(&serverSeq)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("query server_seq: %w", err)
		}

		// Query limit+1 rows to determine has_more without a second query.
		rows, err := tx.QueryContext(ctx, `
			SELECT change_id, seq, device_id, entity_type, entity_id,
			       op, revision, status, ciphertext, nonce, key_version,
			       client_updated_at, created_at
			FROM change_log
			WHERE user_id = ? AND seq > ?
			ORDER BY seq ASC
			LIMIT ?
		`, userID, after, limit+1)
		if err != nil {
			return fmt.Errorf("query change_log: %w", err)
		}
		defer rows.Close()

		for rows.Next() {
			var rec ChangeRecord
			var clientUpdated sql.NullString
			if err := rows.Scan(
				&rec.ChangeID, &rec.Seq, &rec.DeviceID, &rec.EntityType, &rec.EntityID,
				&rec.Op, &rec.Revision, &rec.Status, &rec.Ciphertext, &rec.Nonce, &rec.KeyVersion,
				&clientUpdated, &rec.CreatedAt,
			); err != nil {
				return fmt.Errorf("scan change_log: %w", err)
			}
			if clientUpdated.Valid {
				v := clientUpdated.String
				rec.ClientUpdatedAt = &v
			}
			changes = append(changes, rec)
		}
		return rows.Err()
	})
	if err != nil {
		return PullResult{}, err
	}

	hasMore := false
	if len(changes) > limit {
		hasMore = true
		changes = changes[:limit]
	}

	nextSeq := after
	if len(changes) > 0 {
		nextSeq = changes[len(changes)-1].Seq
	}

	return PullResult{
		Changes:   changes,
		NextSeq:   nextSeq,
		ServerSeq: serverSeq,
		HasMore:   hasMore,
	}, nil
}

// State returns server_seq, per-type entity counts, active/voided totals, and last_pushed_at.
func (s *Service) State(ctx context.Context, userID string) (StateResult, error) {
	out := StateResult{
		UserID:       userID,
		EntityCounts: make(map[string]int64),
	}

	err := s.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var lastPushed sql.NullString
		err := tx.QueryRowContext(ctx, `
			SELECT last_seq, last_pushed_at FROM user_sync_state WHERE user_id = ?
		`, userID).Scan(&out.ServerSeq, &lastPushed)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return fmt.Errorf("query user_sync_state: %w", err)
		}
		if lastPushed.Valid && lastPushed.String != "" {
			v := lastPushed.String
			out.LastPushedAt = &v
		}

		rows, err := tx.QueryContext(ctx, `
			SELECT entity_type, status, COUNT(*)
			FROM sync_entity
			WHERE user_id = ?
			GROUP BY entity_type, status
		`, userID)
		if err != nil {
			return fmt.Errorf("query entity_counts: %w", err)
		}
		defer rows.Close()

		for rows.Next() {
			var entityType, status string
			var cnt int64
			if err := rows.Scan(&entityType, &status, &cnt); err != nil {
				return err
			}
			out.TotalEntities += cnt
			if status == "active" {
				out.ActiveEntities += cnt
				out.EntityCounts[entityType] += cnt
			} else {
				out.VoidedEntities += cnt
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}

		if err := tx.QueryRowContext(ctx, `
			SELECT COUNT(*) FROM device WHERE user_id = ? AND status = 'active'
		`, userID).Scan(&out.DeviceCount); err != nil {
			return fmt.Errorf("query device_count: %w", err)
		}
		return nil
	})
	if err != nil {
		return StateResult{}, err
	}

	return out, nil
}
