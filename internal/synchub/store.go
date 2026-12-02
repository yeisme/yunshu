package synchub

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	_ "modernc.org/sqlite"

	"yunshu/internal/syncclient"
)

const hubSchemaSQL = `
CREATE TABLE IF NOT EXISTS hub_users (
	user_id TEXT PRIMARY KEY NOT NULL,
	email TEXT NOT NULL UNIQUE,
	password_hash TEXT NOT NULL,
	wrapped_data_key TEXT NOT NULL,
	kdf_params_json TEXT NOT NULL,
	status TEXT NOT NULL DEFAULT 'active',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS hub_devices (
	device_id TEXT PRIMARY KEY NOT NULL,
	user_id TEXT NOT NULL REFERENCES hub_users(user_id),
	device_name TEXT NOT NULL,
	device_platform TEXT NOT NULL,
	status TEXT NOT NULL DEFAULT 'active',
	last_seen_at TEXT NOT NULL,
	created_at TEXT NOT NULL,
	revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_hub_devices_user ON hub_devices(user_id, status);

CREATE TABLE IF NOT EXISTS hub_sessions (
	session_id TEXT PRIMARY KEY NOT NULL,
	user_id TEXT NOT NULL REFERENCES hub_users(user_id),
	device_id TEXT NOT NULL REFERENCES hub_devices(device_id),
	access_token_hash TEXT NOT NULL UNIQUE,
	refresh_token_hash TEXT NOT NULL UNIQUE,
	access_expires_at TEXT NOT NULL,
	refresh_expires_at TEXT NOT NULL,
	status TEXT NOT NULL DEFAULT 'active',
	created_at TEXT NOT NULL,
	revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_hub_sessions_user ON hub_sessions(user_id, status);
CREATE INDEX IF NOT EXISTS idx_hub_sessions_device ON hub_sessions(device_id, status);

CREATE TABLE IF NOT EXISTS hub_user_sync_state (
	user_id TEXT PRIMARY KEY NOT NULL REFERENCES hub_users(user_id),
	last_seq INTEGER NOT NULL DEFAULT 0,
	last_pushed_at TEXT,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS hub_sync_entities (
	user_id TEXT NOT NULL REFERENCES hub_users(user_id),
	entity_type TEXT NOT NULL,
	entity_id TEXT NOT NULL,
	revision INTEGER NOT NULL,
	status TEXT NOT NULL,
	ciphertext TEXT NOT NULL,
	nonce TEXT NOT NULL,
	key_version INTEGER NOT NULL DEFAULT 1,
	last_seq INTEGER NOT NULL,
	last_device_id TEXT NOT NULL,
	client_updated_at TEXT,
	updated_at TEXT NOT NULL,
	PRIMARY KEY (user_id, entity_type, entity_id)
);

CREATE TABLE IF NOT EXISTS hub_change_log (
	change_id TEXT PRIMARY KEY NOT NULL,
	user_id TEXT NOT NULL REFERENCES hub_users(user_id),
	seq INTEGER NOT NULL,
	device_id TEXT NOT NULL,
	entity_type TEXT NOT NULL,
	entity_id TEXT NOT NULL,
	op TEXT NOT NULL,
	revision INTEGER NOT NULL,
	status TEXT NOT NULL,
	ciphertext TEXT NOT NULL,
	nonce TEXT NOT NULL,
	key_version INTEGER NOT NULL DEFAULT 1,
	idempotency_key TEXT NOT NULL,
	client_updated_at TEXT,
	created_at TEXT NOT NULL,
	UNIQUE (user_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_hub_change_log_user_seq ON hub_change_log(user_id, seq);

CREATE TABLE IF NOT EXISTS hub_sync_idempotency (
	user_id TEXT NOT NULL REFERENCES hub_users(user_id),
	idempotency_key TEXT NOT NULL,
	request_hash TEXT NOT NULL,
	response_json TEXT NOT NULL,
	first_seq INTEGER NOT NULL,
	last_seq INTEGER NOT NULL,
	created_at TEXT NOT NULL,
	PRIMARY KEY (user_id, idempotency_key)
);
`

// hubStore owns the dedicated sync-hub.db SQLite handle.
// It stores ONLY opaque ciphertext blobs, KDF/wrapped-key metadata, and cursors;
// it never opens or touches the user's plaintext yunshu.db.
type hubStore struct {
	db    *sql.DB
	path  string
	clock func() time.Time
}

func openHubStore(path string, clock func() time.Time) (*hubStore, error) {
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("synchub: hub db path is required")
	}
	if clock == nil {
		return nil, errors.New("synchub: clock is required")
	}

	dsn := ":memory:?_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_txlock=immediate"
	if path != ":memory:" {
		absPath, err := filepath.Abs(path)
		if err != nil {
			return nil, fmt.Errorf("synchub: resolve db path: %w", err)
		}
		path = absPath
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			return nil, fmt.Errorf("synchub: create hub directory: %w", err)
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
		return nil, fmt.Errorf("synchub: open sqlite: %w", err)
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	st := &hubStore{
		db:    db,
		path:  path,
		clock: clock,
	}
	if err := st.WithTx(context.Background(), func(tx *sql.Tx) error {
		_, err := tx.ExecContext(context.Background(), hubSchemaSQL)
		return err
	}); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("synchub: init schema: %w", err)
	}
	if path != ":memory:" && runtime.GOOS != "windows" {
		_ = os.Chmod(path, 0o600)
	}
	return st, nil
}

func (s *hubStore) Close() error {
	if s == nil || s.db == nil {
		return nil
	}
	return s.db.Close()
}

func (s *hubStore) Ping(ctx context.Context) error {
	return s.db.PingContext(ctx)
}

func (s *hubStore) Now() time.Time {
	return s.clock().UTC()
}

func (s *hubStore) WithTx(ctx context.Context, fn func(tx *sql.Tx) error) (err error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("synchub: begin tx: %w", err)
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
		return fmt.Errorf("synchub: commit tx: %w", err)
	}
	return nil
}

func (s *hubStore) WithReadTx(ctx context.Context, fn func(tx *sql.Tx) error) (err error) {
	tx, err := s.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return fmt.Errorf("synchub: begin read tx: %w", err)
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
		return fmt.Errorf("synchub: commit read tx: %w", err)
	}
	return nil
}

func (s *hubStore) Counts(ctx context.Context) (users int, devices int, err error) {
	err = s.WithReadTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM hub_users WHERE status = 'active'`).Scan(&users); err != nil {
			return err
		}
		return tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM hub_devices WHERE status = 'active'`).Scan(&devices)
	})
	return users, devices, err
}

func formatTime(t time.Time) string {
	return t.UTC().Format(time.RFC3339Nano)
}

func parseTime(raw string) (time.Time, error) {
	t, err := time.Parse(time.RFC3339Nano, raw)
	if err != nil {
		t, err = time.Parse(time.RFC3339, raw)
		if err != nil {
			return time.Time{}, err
		}
	}
	return t.UTC(), nil
}

func newID(prefix string) (string, error) {
	var buf [16]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "", fmt.Errorf("synchub: rand read: %w", err)
	}
	return prefix + hex.EncodeToString(buf[:]), nil
}

func newOpaqueToken(prefix string) (plain string, hashHex string, err error) {
	var buf [32]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return "", "", fmt.Errorf("synchub: rand read: %w", err)
	}
	plain = prefix + hex.EncodeToString(buf[:])
	return plain, sha256String(plain), nil
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func sha256String(s string) string {
	return sha256Hex([]byte(s))
}

func sha256JSON(v any) (string, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return "", err
	}
	return sha256Hex(b), nil
}

const (
	pwArgon2MemKiB    uint32 = 16384
	pwArgon2Time      uint32 = 1
	pwArgon2Threads   uint8  = 1
	pwArgon2KeyLength uint32 = 32
)

// hashPassword derives a salted Argon2id password verifier using pure-Go RFC 9106 Argon2id.
func hashPassword(password string) (string, error) {
	var salt [16]byte
	if _, err := rand.Read(salt[:]); err != nil {
		return "", fmt.Errorf("synchub: generate salt: %w", err)
	}
	derived := syncclient.Argon2idKey([]byte(password), salt[:], pwArgon2Time, pwArgon2MemKiB, pwArgon2Threads, pwArgon2KeyLength)
	defer syncclient.ZeroBytes(derived)
	return fmt.Sprintf("argon2id$v19$m=%d,t=%d,p=%d$%s$%s",
		pwArgon2MemKiB, pwArgon2Time, pwArgon2Threads,
		hex.EncodeToString(salt[:]),
		hex.EncodeToString(derived),
	), nil
}

func verifyPassword(password, encoded string) bool {
	parts := strings.Split(encoded, "$")
	if len(parts) != 5 || parts[0] != "argon2id" || parts[1] != "v19" {
		return false
	}
	var mem, timeCost uint32
	var threads uint8
	for _, kv := range strings.Split(parts[2], ",") {
		pair := strings.SplitN(kv, "=", 2)
		if len(pair) != 2 {
			return false
		}
		v, err := strconv.ParseUint(pair[1], 10, 32)
		if err != nil {
			return false
		}
		switch pair[0] {
		case "m":
			mem = uint32(v)
		case "t":
			timeCost = uint32(v)
		case "p":
			threads = uint8(v)
		}
	}
	if mem == 0 || timeCost == 0 || threads == 0 {
		return false
	}
	salt, err := hex.DecodeString(parts[3])
	if err != nil || len(salt) == 0 {
		return false
	}
	want, err := hex.DecodeString(parts[4])
	if err != nil || len(want) == 0 {
		return false
	}
	got := syncclient.Argon2idKey([]byte(password), salt, timeCost, mem, threads, uint32(len(want)))
	defer syncclient.ZeroBytes(got)
	return subtle.ConstantTimeCompare(got, want) == 1
}

func isUniqueConstraintError(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "UNIQUE constraint failed") || strings.Contains(msg, "constraint failed")
}
