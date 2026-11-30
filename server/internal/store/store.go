package store

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"
	"yunshu/server/migrations"
)

const currentSchemaVersion = 1

// Store owns the pure-Go SQLite database connection, migrations, clock, and audit chain.
type Store struct {
	db      *sql.DB
	path    string
	clockMu sync.RWMutex
	nowFn   func() time.Time
}

// Open opens (or creates) a pure-Go SQLite database at path (or ":memory:") and applies migrations.
func Open(path string) (*Store, error) {
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("database path is required")
	}

	dsn := ":memory:?_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_txlock=immediate"
	if path != ":memory:" {
		absPath, err := filepath.Abs(path)
		if err != nil {
			return nil, fmt.Errorf("resolve db path: %w", err)
		}
		path = absPath
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			return nil, fmt.Errorf("create db directory: %w", err)
		}
		p := filepath.ToSlash(path)
		if !strings.HasPrefix(p, "/") {
			p = "/" + p
		}
		u := url.URL{
			Scheme:   "file",
			Path:     p,
			RawQuery: "_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)&_txlock=immediate",
		}
		dsn = u.String()
	}

	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	// SQLite allows one writer at a time; a single pooled connection guarantees
	// deterministic serialization, shared :memory: state, and zero SQLITE_BUSY flakiness.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	s := &Store{
		db:    db,
		path:  path,
		nowFn: func() time.Time { return time.Now().UTC() },
	}
	if err := s.Migrate(context.Background()); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("migrate sqlite: %w", err)
	}
	return s, nil
}

// DB exposes the underlying *sql.DB for internal query paths.
func (s *Store) DB() *sql.DB { return s.db }

// Path returns the configured database path.
func (s *Store) Path() string { return s.path }

// Close closes the database handle.
func (s *Store) Close() error { return s.db.Close() }

// Ping verifies database connectivity.
func (s *Store) Ping(ctx context.Context) error { return s.db.PingContext(ctx) }

// Now returns the current UTC timestamp (injectable for deterministic tests).
func (s *Store) Now() time.Time {
	s.clockMu.RLock()
	fn := s.nowFn
	s.clockMu.RUnlock()
	return fn().UTC()
}

// SetClock overrides the clock used by services backed by this Store (intended for tests).
func (s *Store) SetClock(fn func() time.Time) {
	s.clockMu.Lock()
	if fn == nil {
		s.nowFn = func() time.Time { return time.Now().UTC() }
	} else {
		s.nowFn = fn
	}
	s.clockMu.Unlock()
}

// FormatTime formats a UTC timestamp using RFC3339Nano for lossless ordering and comparison.
func FormatTime(t time.Time) string {
	return t.UTC().Format(time.RFC3339Nano)
}

// ParseTime parses an RFC3339 / RFC3339Nano timestamp into UTC.
func ParseTime(raw string) (time.Time, error) {
	t, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		t, err = time.Parse(time.RFC3339, raw)
		if err != nil {
			return time.Time{}, err
		}
	}
	return t.UTC(), nil
}

// Migrate applies schema migrations idempotently inside a single transaction.
func (s *Store) Migrate(ctx context.Context) error {
	return s.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `
			CREATE TABLE IF NOT EXISTS schema_migrations (
				version INTEGER PRIMARY KEY NOT NULL CHECK (version > 0),
				name TEXT NOT NULL CHECK (length(trim(name)) > 0),
				applied_at TEXT NOT NULL CHECK (length(trim(applied_at)) > 0)
			);
		`); err != nil {
			return fmt.Errorf("ensure schema_migrations: %w", err)
		}

		var version int
		if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(version), 0) FROM schema_migrations`).Scan(&version); err != nil {
			return fmt.Errorf("read schema version: %w", err)
		}
		if version >= currentSchemaVersion {
			return nil
		}

		if _, err := tx.ExecContext(ctx, migrations.InitSQL); err != nil {
			return fmt.Errorf("apply 001_init.sql: %w", err)
		}
		if _, err := tx.ExecContext(ctx,
			`INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)`,
			currentSchemaVersion, "001_init.sql", FormatTime(s.Now()),
		); err != nil {
			return fmt.Errorf("record schema migration: %w", err)
		}
		return nil
	})
}

// SchemaVersion returns the highest applied migration version.
func (s *Store) SchemaVersion(ctx context.Context) (int, error) {
	var v int
	if err := s.db.QueryRowContext(ctx, `SELECT COALESCE(MAX(version), 0) FROM schema_migrations`).Scan(&v); err != nil {
		return 0, err
	}
	return v, nil
}

// WithTx executes fn inside an immediate SQLite transaction, rolling back on error or panic.
func (s *Store) WithTx(ctx context.Context, fn func(tx *sql.Tx) error) (err error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin tx: %w", err)
	}
	defer func() {
		if p := recover(); p != nil {
			_ = tx.Rollback()
			panic(p)
		}
		if err != nil {
			_ = tx.Rollback()
		}
	}()
	if err = fn(tx); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return fmt.Errorf("commit tx: %w", err)
	}
	return nil
}

// WithReadTx executes fn inside one consistent read-only SQLite snapshot.
// Keeping related reads on the same transaction prevents a concurrent push
// from producing a response whose cursor and server sequence describe
// different database states.
func (s *Store) WithReadTx(ctx context.Context, fn func(tx *sql.Tx) error) (err error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return fmt.Errorf("begin read tx: %w", err)
	}
	defer func() {
		if p := recover(); p != nil {
			_ = tx.Rollback()
			panic(p)
		}
		if err != nil {
			_ = tx.Rollback()
		}
	}()
	if err = fn(tx); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return fmt.Errorf("commit read tx: %w", err)
	}
	return nil
}

// NewID generates a cryptographically random prefixed identifier (128 bits of entropy).
func NewID(prefix string) (string, error) {
	var buf [16]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "", fmt.Errorf("rand read: %w", err)
	}
	return prefix + hex.EncodeToString(buf[:]), nil
}

// NewOpaqueToken generates a 256-bit cryptographically random token and returns (plaintext, sha256Hex).
func NewOpaqueToken(prefix string) (string, string, error) {
	var buf [32]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "", "", fmt.Errorf("rand read: %w", err)
	}
	plain := prefix + hex.EncodeToString(buf[:])
	return plain, SHA256String(plain), nil
}

// SHA256Hex returns the lowercase hex SHA-256 digest of b.
func SHA256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// SHA256String returns the lowercase hex SHA-256 digest of s.
func SHA256String(s string) string {
	return SHA256Hex([]byte(s))
}

// SHA256JSON hashes the deterministic JSON encoding of v (nil hashes as "null").
func SHA256JSON(v any) (string, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return "", err
	}
	return SHA256Hex(b), nil
}

// NullJSONHash is SHA-256 of JSON `null` (used for before_hash on creates).
var NullJSONHash = SHA256String("null")

// AuditInput describes an append-only audit event written inside a business transaction.
type AuditInput struct {
	UserID         string
	DeviceID       string
	ActorType      string // user, device, system
	ActorID        string
	Action         string
	ResourceRefs   []string
	IdempotencyKey string
	BeforeHash     string
	AfterHash      string
	OccurredAt     time.Time
}

type auditCanonical struct {
	AuditID        string   `json:"audit_id"`
	UserID         string   `json:"user_id,omitempty"`
	DeviceID       string   `json:"device_id,omitempty"`
	ActorType      string   `json:"actor_type"`
	ActorID        string   `json:"actor_id"`
	Action         string   `json:"action"`
	ResourceRefs   []string `json:"resource_refs"`
	IdempotencyKey string   `json:"idempotency_key,omitempty"`
	BeforeHash     string   `json:"before_hash"`
	AfterHash      string   `json:"after_hash"`
	PrevEventHash  string   `json:"prev_event_hash"`
	OccurredAt     string   `json:"occurred_at"`
}

// AppendAuditTx appends a hash-chained audit event inside an active SQLite transaction.
func AppendAuditTx(ctx context.Context, tx *sql.Tx, in AuditInput) (string, error) {
	auditID, err := NewID("aud_")
	if err != nil {
		return "", err
	}
	refs := in.ResourceRefs
	if refs == nil {
		refs = []string{}
	}
	refsBytes, err := json.Marshal(refs)
	if err != nil {
		return "", fmt.Errorf("marshal resource_refs: %w", err)
	}
	beforeHash := in.BeforeHash
	if beforeHash == "" {
		beforeHash = NullJSONHash
	}
	afterHash := in.AfterHash
	if afterHash == "" {
		afterHash = NullJSONHash
	}
	occurredAt := FormatTime(in.OccurredAt)

	var prevHash string
	err = tx.QueryRowContext(ctx, `SELECT event_hash FROM audit_events ORDER BY audit_seq DESC LIMIT 1`).Scan(&prevHash)
	if errors.Is(err, sql.ErrNoRows) {
		prevHash = ""
	} else if err != nil {
		return "", fmt.Errorf("read audit head: %w", err)
	}

	canonical := auditCanonical{
		AuditID:        auditID,
		UserID:         in.UserID,
		DeviceID:       in.DeviceID,
		ActorType:      in.ActorType,
		ActorID:        in.ActorID,
		Action:         in.Action,
		ResourceRefs:   refs,
		IdempotencyKey: in.IdempotencyKey,
		BeforeHash:     beforeHash,
		AfterHash:      afterHash,
		PrevEventHash:  prevHash,
		OccurredAt:     occurredAt,
	}
	eventHash, err := SHA256JSON(canonical)
	if err != nil {
		return "", fmt.Errorf("hash audit event: %w", err)
	}

	var userID, deviceID, idemKey sql.NullString
	if in.UserID != "" {
		userID = sql.NullString{String: in.UserID, Valid: true}
	}
	if in.DeviceID != "" {
		deviceID = sql.NullString{String: in.DeviceID, Valid: true}
	}
	if in.IdempotencyKey != "" {
		idemKey = sql.NullString{String: in.IdempotencyKey, Valid: true}
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO audit_events (
			audit_id, user_id, device_id, actor_type, actor_id, action,
			resource_refs_json, idempotency_key, before_hash, after_hash,
			prev_event_hash, event_hash, occurred_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, auditID, userID, deviceID, in.ActorType, in.ActorID, in.Action,
		string(refsBytes), idemKey, beforeHash, afterHash, prevHash, eventHash, occurredAt,
	); err != nil {
		return "", fmt.Errorf("insert audit_events: %w", err)
	}
	return auditID, nil
}

// VerifyAuditChain checks hash continuity across all rows in audit_events.
func (s *Store) VerifyAuditChain(ctx context.Context) (int, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT audit_id, user_id, device_id, actor_type, actor_id, action,
		       resource_refs_json, idempotency_key, before_hash, after_hash,
		       prev_event_hash, event_hash, occurred_at
		FROM audit_events
		ORDER BY audit_seq ASC
	`)
	if err != nil {
		return 0, err
	}
	defer rows.Close()

	expectedPrev := ""
	count := 0
	for rows.Next() {
		var (
			auditID, actorType, actorID, action, refsJSON string
			beforeHash, afterHash, prevHash, eventHash    string
			occurredAt                                    string
			userID, deviceID, idemKey                     sql.NullString
		)
		if err := rows.Scan(
			&auditID, &userID, &deviceID, &actorType, &actorID, &action,
			&refsJSON, &idemKey, &beforeHash, &afterHash,
			&prevHash, &eventHash, &occurredAt,
		); err != nil {
			return count, err
		}
		if prevHash != expectedPrev {
			return count, fmt.Errorf("audit chain broken at %s: prev_event_hash mismatch", auditID)
		}
		var refs []string
		if err := json.Unmarshal([]byte(refsJSON), &refs); err != nil {
			return count, fmt.Errorf("audit %s invalid resource_refs_json: %w", auditID, err)
		}
		canonical := auditCanonical{
			AuditID:        auditID,
			UserID:         userID.String,
			DeviceID:       deviceID.String,
			ActorType:      actorType,
			ActorID:        actorID,
			Action:         action,
			ResourceRefs:   refs,
			IdempotencyKey: idemKey.String,
			BeforeHash:     beforeHash,
			AfterHash:      afterHash,
			PrevEventHash:  prevHash,
			OccurredAt:     occurredAt,
		}
		wantHash, err := SHA256JSON(canonical)
		if err != nil {
			return count, err
		}
		if wantHash != eventHash {
			return count, fmt.Errorf("audit %s event_hash tampered", auditID)
		}
		expectedPrev = eventHash
		count++
	}
	return count, rows.Err()
}
