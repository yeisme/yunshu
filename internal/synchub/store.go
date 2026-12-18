package synchub

import (
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"yunshu/internal/kdf"
	"yunshu/internal/model"

	_ "modernc.org/sqlite"
)

var (
	profileIDPattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)
	sha256HexPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

// VaultMeta holds the persisted hub configuration and authentication verifier.
type VaultMeta struct {
	HubID           string
	HubName         string
	KDFSalt         []byte
	KDFParams       KDFParams
	ServerAuthSalt  []byte
	ServerAuthHash  []byte
	SeparateE2EE    bool
	E2EEKDFSalt     []byte
	WebEnabled      bool
	WrappedDataKey  string
	WrappedKeyNonce string
	WrappedKeyHash  string
	CreatedAt       string
	UpdatedAt       string
}

// StoreOption configures HubStore behavior (mainly for tests).
type StoreOption func(*HubStore)

// WithKDFParams overrides the default Argon2id parameters when initializing a vault.
func WithKDFParams(params KDFParams) StoreOption {
	return func(s *HubStore) {
		s.kdfParams = params
	}
}

// WithTokenTTLs overrides the access and refresh token lifetimes.
func WithTokenTTLs(accessTTL, refreshTTL time.Duration) StoreOption {
	return func(s *HubStore) {
		if accessTTL > 0 {
			s.accessTTL = accessTTL
		}
		if refreshTTL > 0 {
			s.refreshTTL = refreshTTL
		}
	}
}

// HubStore persists zero-registration vault metadata, devices, sessions, opaque sync envelopes, and encrypted blobs.
type HubStore struct {
	db         *sql.DB
	dataDir    string
	clock      func() time.Time
	kdfParams  KDFParams
	accessTTL  time.Duration
	refreshTTL time.Duration
}

// OpenHubStore opens (or creates) hub.db inside dataDir with WAL + synchronous=FULL + foreign_keys=1.
func OpenHubStore(dataDir string, clock func() time.Time, opts ...StoreOption) (*HubStore, error) {
	if clock == nil {
		return nil, ErrClockRequired
	}
	dir := strings.TrimSpace(dataDir)
	if dir == "" {
		return nil, fmt.Errorf("%w: data_dir is required", ErrInvalidArgument)
	}
	absDir, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(absDir, 0o700); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Join(absDir, "blobs"), 0o700); err != nil {
		return nil, err
	}

	dbPath := filepath.Join(absDir, "hub.db")
	db, err := sql.Open("sqlite", sqliteFileURI(dbPath, "_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(2)&_txlock=immediate"))
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	st := &HubStore{
		db:         db,
		dataDir:    absDir,
		clock:      clock,
		kdfParams:  DefaultKDFParams(),
		accessTTL:  15 * time.Minute,
		refreshTTL: 30 * 24 * time.Hour,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(st)
		}
	}
	if err := st.kdfParams.Validate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	if err := st.migrate(context.Background()); err != nil {
		_ = db.Close()
		return nil, err
	}
	return st, nil
}

func sqliteFileURI(path, query string) string {
	p := filepath.ToSlash(path)
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	u := url.URL{Scheme: "file", Path: p, RawQuery: query}
	return u.String()
}

// Close closes the underlying SQLite connection.
func (s *HubStore) Close() error {
	if s == nil || s.db == nil {
		return nil
	}
	return s.db.Close()
}

// DataDir returns the absolute data directory path.
func (s *HubStore) DataDir() string {
	return s.dataDir
}

func (s *HubStore) nowShanghai() time.Time {
	return s.clock().In(model.Shanghai)
}

func (s *HubStore) migrate(ctx context.Context) error {
	const ddl = `
CREATE TABLE IF NOT EXISTS vault_meta (
	id INTEGER PRIMARY KEY CHECK (id = 1),
	hub_id TEXT NOT NULL,
	hub_name TEXT NOT NULL,
	kdf_salt BLOB NOT NULL,
	kdf_memory_kib INTEGER NOT NULL,
	kdf_iterations INTEGER NOT NULL,
	kdf_parallelism INTEGER NOT NULL,
	kdf_key_len INTEGER NOT NULL,
	server_auth_salt BLOB NOT NULL,
	server_auth_hash BLOB NOT NULL,
	separate_e2ee INTEGER NOT NULL DEFAULT 0,
	e2ee_kdf_salt BLOB,
	web_enabled INTEGER NOT NULL DEFAULT 0,
	wrapped_data_key TEXT NOT NULL DEFAULT '',
	wrapped_key_nonce TEXT NOT NULL DEFAULT '',
	wrapped_key_hash TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS devices (
	device_id TEXT PRIMARY KEY,
	client_device_id TEXT NOT NULL DEFAULT '',
	device_name TEXT NOT NULL,
	platform TEXT NOT NULL,
	status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
	created_at TEXT NOT NULL,
	last_seen_at TEXT NOT NULL,
	last_ip TEXT NOT NULL DEFAULT '',
	revoked_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_devices_client_id ON devices(client_device_id, status);

CREATE TABLE IF NOT EXISTS sessions (
	session_id TEXT PRIMARY KEY,
	device_id TEXT NOT NULL REFERENCES devices(device_id),
	access_token_hash TEXT NOT NULL UNIQUE,
	access_expires_at TEXT NOT NULL,
	refresh_token_hash TEXT NOT NULL UNIQUE,
	refresh_expires_at TEXT NOT NULL,
	status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
	auth_method TEXT NOT NULL DEFAULT 'proof',
	network_zone TEXT NOT NULL DEFAULT 'public',
	client_ip TEXT NOT NULL DEFAULT '',
	user_agent TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	last_used_at TEXT NOT NULL,
	revoked_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_sessions_device_status ON sessions(device_id, status);

CREATE TABLE IF NOT EXISTS automation_tokens (
	token_id TEXT PRIMARY KEY CHECK (token_id GLOB 'atk_?*'),
	label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 64),
	token_hash TEXT NOT NULL UNIQUE,
	scopes_json TEXT NOT NULL CHECK (json_valid(scopes_json)),
	force_masked INTEGER NOT NULL DEFAULT 0 CHECK (force_masked IN (0,1)),
	created_by_device_id TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL CHECK (status IN ('active','revoked')),
	created_at TEXT NOT NULL,
	expires_at TEXT NOT NULL DEFAULT '',
	last_used_at TEXT NOT NULL DEFAULT '',
	last_ip TEXT NOT NULL DEFAULT '',
	revoked_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_automation_tokens_status ON automation_tokens(status, created_at);

CREATE TABLE IF NOT EXISTS login_challenges (
	challenge_id TEXT PRIMARY KEY,
	nonce TEXT NOT NULL UNIQUE,
	client_ip TEXT NOT NULL DEFAULT '',
	network_zone TEXT NOT NULL DEFAULT 'public',
	expires_at TEXT NOT NULL,
	consumed_at TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_challenges_expires ON login_challenges(expires_at);

CREATE TABLE IF NOT EXISTS device_login_requests (
	request_id TEXT PRIMARY KEY,
	user_code TEXT NOT NULL,
	poll_secret_hash TEXT NOT NULL UNIQUE,
	device_name TEXT NOT NULL,
	platform TEXT NOT NULL,
	client_device_id TEXT NOT NULL DEFAULT '',
	requested_scope TEXT NOT NULL DEFAULT 'full',
	client_ip TEXT NOT NULL DEFAULT '',
	network_zone TEXT NOT NULL DEFAULT 'public',
	user_agent TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'consumed')),
	decided_by_device_id TEXT NOT NULL DEFAULT '',
	decided_by_session_id TEXT NOT NULL DEFAULT '',
	decided_at TEXT NOT NULL DEFAULT '',
	issued_session_id TEXT NOT NULL DEFAULT '',
	issued_payload_json TEXT NOT NULL DEFAULT '',
	expires_at TEXT NOT NULL,
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_device_login_status_expires ON device_login_requests(status, expires_at);

CREATE TABLE IF NOT EXISTS webauthn_credentials (
	credential_id TEXT PRIMARY KEY,
	device_id TEXT NOT NULL DEFAULT '',
	label TEXT NOT NULL,
	rp_id TEXT NOT NULL,
	public_key_cose BLOB NOT NULL,
	cose_alg INTEGER NOT NULL,
	sign_count INTEGER NOT NULL DEFAULT 0,
	aaguid TEXT NOT NULL DEFAULT '',
	transports_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(transports_json)),
	backup_eligible INTEGER NOT NULL DEFAULT 0 CHECK (backup_eligible IN (0, 1)),
	backup_state INTEGER NOT NULL DEFAULT 0 CHECK (backup_state IN (0, 1)),
	status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
	created_at TEXT NOT NULL,
	last_used_at TEXT NOT NULL DEFAULT '',
	revoked_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_webauthn_creds_status ON webauthn_credentials(status, created_at);

CREATE TABLE IF NOT EXISTS webauthn_challenges (
	challenge_id TEXT PRIMARY KEY,
	challenge TEXT NOT NULL UNIQUE,
	kind TEXT NOT NULL CHECK (kind IN ('register', 'login', 'step_up')),
	rp_id TEXT NOT NULL,
	origin TEXT NOT NULL DEFAULT '',
	device_id TEXT NOT NULL DEFAULT '',
	session_id TEXT NOT NULL DEFAULT '',
	client_ip TEXT NOT NULL DEFAULT '',
	expires_at TEXT NOT NULL,
	consumed_at TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_webauthn_challenges_expires ON webauthn_challenges(expires_at);

CREATE TABLE IF NOT EXISTS remote_approval_requests (
	approval_id TEXT PRIMARY KEY,
	agent_key_id TEXT NOT NULL,
	agent_name TEXT NOT NULL DEFAULT '',
	channel TEXT NOT NULL DEFAULT 'mcp',
	action TEXT NOT NULL,
	target_id TEXT NOT NULL DEFAULT '',
	expected_revision INTEGER NOT NULL DEFAULT 0,
	arguments_json TEXT NOT NULL CHECK (json_valid(arguments_json)),
	summary_json TEXT NOT NULL CHECK (json_valid(summary_json)),
	summary_hash TEXT NOT NULL,
	state TEXT NOT NULL CHECK (state IN ('pending', 'approved', 'rejected', 'expired', 'executed', 'failed')),
	decided_by_device_id TEXT NOT NULL DEFAULT '',
	decided_by_session_id TEXT NOT NULL DEFAULT '',
	decision_reason TEXT NOT NULL DEFAULT '',
	passkey_verified INTEGER NOT NULL DEFAULT 0 CHECK (passkey_verified IN (0, 1)),
	decided_at TEXT NOT NULL DEFAULT '',
	audit_id TEXT NOT NULL DEFAULT '',
	receipt_json TEXT NOT NULL DEFAULT '',
	error_message TEXT NOT NULL DEFAULT '',
	client_ip TEXT NOT NULL DEFAULT '',
	network_zone TEXT NOT NULL DEFAULT 'public',
	expires_at TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_remote_approvals_state_created ON remote_approval_requests(state, created_at);
CREATE INDEX IF NOT EXISTS idx_remote_approvals_agent ON remote_approval_requests(agent_key_id, created_at);

CREATE TABLE IF NOT EXISTS agent_nodes (
	node_id TEXT PRIMARY KEY,
	agent_key_id TEXT NOT NULL,
	agent_name TEXT NOT NULL DEFAULT '',
	hostname TEXT NOT NULL DEFAULT '',
	platform TEXT NOT NULL DEFAULT '',
	version TEXT NOT NULL DEFAULT '',
	capabilities_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(capabilities_json)),
	status TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'busy', 'offline')),
	current_run_id TEXT NOT NULL DEFAULT '',
	client_ip TEXT NOT NULL DEFAULT '',
	network_zone TEXT NOT NULL DEFAULT 'public',
	last_heartbeat_at TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_nodes_key ON agent_nodes(agent_key_id, last_heartbeat_at);

CREATE TABLE IF NOT EXISTS agent_routines (
	routine_id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	template_kind TEXT NOT NULL DEFAULT 'custom',
	executor_kind TEXT NOT NULL CHECK (executor_kind IN ('builtin', 'remote_agent')),
	target_agent_key_id TEXT NOT NULL DEFAULT '',
	trigger_kind TEXT NOT NULL CHECK (trigger_kind IN ('cron', 'event', 'manual')),
	cron_expr TEXT NOT NULL DEFAULT '',
	event_name TEXT NOT NULL DEFAULT '',
	config_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(config_json)),
	enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
	last_run_at TEXT NOT NULL DEFAULT '',
	next_run_at TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_routines_enabled_next ON agent_routines(enabled, next_run_at);

CREATE TABLE IF NOT EXISTS agent_routine_runs (
	run_id TEXT PRIMARY KEY,
	routine_id TEXT NOT NULL REFERENCES agent_routines(routine_id) ON DELETE CASCADE,
	trigger_source TEXT NOT NULL DEFAULT 'manual',
	executor_kind TEXT NOT NULL CHECK (executor_kind IN ('builtin', 'remote_agent')),
	claimed_by_node_id TEXT NOT NULL DEFAULT '',
	claimed_by_key_id TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
	summary_text TEXT NOT NULL DEFAULT '',
	result_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(result_json)),
	audit_id TEXT NOT NULL DEFAULT '',
	error_message TEXT NOT NULL DEFAULT '',
	started_at TEXT NOT NULL DEFAULT '',
	finished_at TEXT NOT NULL DEFAULT '',
	duration_ms INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_routine_runs_routine ON agent_routine_runs(routine_id, created_at);
CREATE INDEX IF NOT EXISTS idx_agent_routine_runs_status ON agent_routine_runs(status, created_at);

CREATE TABLE IF NOT EXISTS guest_passes (
	pass_id TEXT PRIMARY KEY,
	label TEXT NOT NULL,
	token_hash TEXT NOT NULL UNIQUE,
	profile_id TEXT NOT NULL DEFAULT 'default',
	account_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(account_ids_json)),
	redact_merchants INTEGER NOT NULL DEFAULT 1 CHECK (redact_merchants IN (0, 1)),
	redact_notes INTEGER NOT NULL DEFAULT 1 CHECK (redact_notes IN (0, 1)),
	redact_card_digits INTEGER NOT NULL DEFAULT 1 CHECK (redact_card_digits IN (0, 1)),
	max_uses INTEGER NOT NULL DEFAULT 0 CHECK (max_uses >= 0),
	use_count INTEGER NOT NULL DEFAULT 0 CHECK (use_count >= 0),
	allowed_zones_json TEXT NOT NULL DEFAULT '["loopback","lan","tailscale","public"]' CHECK (json_valid(allowed_zones_json)),
	created_by_device_id TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired')),
	expires_at TEXT NOT NULL,
	last_used_at TEXT NOT NULL DEFAULT '',
	last_ip TEXT NOT NULL DEFAULT '',
	revoked_at TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_guest_passes_status_expires ON guest_passes(status, expires_at);

CREATE TABLE IF NOT EXISTS security_policies (
	policy_id TEXT PRIMARY KEY,
	subject_kind TEXT NOT NULL CHECK (subject_kind IN ('global', 'device_session', 'agent_key', 'ingress_token', 'guest_pass')),
	subject_id TEXT NOT NULL DEFAULT '',
	allowed_zones_json TEXT NOT NULL DEFAULT '["loopback","lan","tailscale","public"]' CHECK (json_valid(allowed_zones_json)),
	daily_quota INTEGER NOT NULL DEFAULT 0 CHECK (daily_quota >= 0),
	rpm_limit INTEGER NOT NULL DEFAULT 0 CHECK (rpm_limit >= 0),
	auto_trip_failures INTEGER NOT NULL DEFAULT 0 CHECK (auto_trip_failures >= 0),
	require_passkey_for_c_level INTEGER NOT NULL DEFAULT 0 CHECK (require_passkey_for_c_level IN (0, 1)),
	require_passkey_for_freeze INTEGER NOT NULL DEFAULT 0 CHECK (require_passkey_for_freeze IN (0, 1)),
	tripped_at TEXT NOT NULL DEFAULT '',
	tripped_reason TEXT NOT NULL DEFAULT '',
	updated_at TEXT NOT NULL,
	UNIQUE(subject_kind, subject_id)
);

CREATE TABLE IF NOT EXISTS security_events (
	event_id TEXT PRIMARY KEY,
	event_type TEXT NOT NULL,
	severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
	principal_kind TEXT NOT NULL DEFAULT '',
	subject_id TEXT NOT NULL DEFAULT '',
	actor_label TEXT NOT NULL DEFAULT '',
	client_ip TEXT NOT NULL DEFAULT '',
	network_zone TEXT NOT NULL DEFAULT 'public',
	detail_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json)),
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_security_events_created ON security_events(created_at);
CREATE INDEX IF NOT EXISTS idx_security_events_subject ON security_events(subject_id, created_at);

CREATE TABLE IF NOT EXISTS sync_envelopes (
	seq INTEGER PRIMARY KEY AUTOINCREMENT,
	change_id TEXT NOT NULL UNIQUE,
	device_id TEXT NOT NULL REFERENCES devices(device_id),
	profile_id TEXT NOT NULL,
	entity_type TEXT NOT NULL,
	entity_id TEXT NOT NULL,
	op TEXT NOT NULL,
	client_rev INTEGER NOT NULL,
	envelope_ver INTEGER NOT NULL,
	nonce TEXT NOT NULL,
	ciphertext TEXT NOT NULL,
	occurred_at TEXT NOT NULL,
	received_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sync_envelopes_profile_seq ON sync_envelopes(profile_id, seq);

CREATE TABLE IF NOT EXISTS sync_blobs (
	profile_id TEXT NOT NULL,
	sha256 TEXT NOT NULL,
	size_bytes INTEGER NOT NULL,
	device_id TEXT NOT NULL,
	created_at TEXT NOT NULL,
	PRIMARY KEY (profile_id, sha256)
);
`
	if _, err := s.db.ExecContext(ctx, ddl); err != nil {
		return err
	}
	return s.ensureSessionMetadataColumns(ctx)
}

func (s *HubStore) ensureSessionMetadataColumns(ctx context.Context) error {
	rows, err := s.db.QueryContext(ctx, `PRAGMA table_info(sessions)`)
	if err != nil {
		return err
	}
	existing := make(map[string]bool)
	for rows.Next() {
		var cid int
		var name, colType string
		var notNull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err != nil {
			_ = rows.Close()
			return err
		}
		existing[name] = true
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if err := rows.Err(); err != nil {
		return err
	}

	additions := []struct {
		name string
		stmt string
	}{
		{"auth_method", `ALTER TABLE sessions ADD COLUMN auth_method TEXT NOT NULL DEFAULT 'proof'`},
		{"network_zone", `ALTER TABLE sessions ADD COLUMN network_zone TEXT NOT NULL DEFAULT 'public'`},
		{"client_ip", `ALTER TABLE sessions ADD COLUMN client_ip TEXT NOT NULL DEFAULT ''`},
		{"user_agent", `ALTER TABLE sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT ''`},
	}
	for _, col := range additions {
		if existing[col.name] {
			continue
		}
		if _, err := s.db.ExecContext(ctx, col.stmt); err != nil {
			return err
		}
	}
	return nil
}

// InitVault initializes (or updates if overwrite=true) the single personal vault metadata row.
func (s *HubStore) InitVault(ctx context.Context, hubName, password string, separateE2EE, webEnabled, overwrite bool) (VaultMeta, error) {
	if strings.TrimSpace(password) == "" {
		return VaultMeta{}, fmt.Errorf("%w: password cannot be empty", ErrInvalidArgument)
	}
	name := strings.TrimSpace(hubName)
	if name == "" {
		name = "Yunshu Personal Hub"
	}

	existing, err := s.GetMeta(ctx)
	if err == nil && !overwrite {
		return existing, fmt.Errorf("%w: vault already initialized", ErrConflict)
	}
	if err != nil && !errors.Is(err, ErrVaultNotInit) {
		return VaultMeta{}, err
	}

	kdfSalt, err := RandomBytes(16)
	if err != nil {
		return VaultMeta{}, err
	}
	serverSalt, err := RandomBytes(16)
	if err != nil {
		return VaultMeta{}, err
	}
	var e2eeSalt []byte
	if separateE2EE {
		e2eeSalt, err = RandomBytes(16)
		if err != nil {
			return VaultMeta{}, err
		}
	}

	authKey, kek, err := DeriveFromPassword(password, kdfSalt, s.kdfParams)
	if err != nil {
		return VaultMeta{}, err
	}
	defer kdf.ZeroBytes(authKey)
	defer kdf.ZeroBytes(kek)

	authHash, err := HashAuthKey(authKey, serverSalt, s.kdfParams)
	if err != nil {
		return VaultMeta{}, err
	}
	defer kdf.ZeroBytes(authHash)

	hubID, err := RandomPrefixedID("hub_")
	if err != nil {
		return VaultMeta{}, err
	}
	nowStr := s.nowShanghai().Format(time.RFC3339)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return VaultMeta{}, err
	}
	defer tx.Rollback()

	_, err = tx.ExecContext(ctx, `
INSERT INTO vault_meta (
	id, hub_id, hub_name, kdf_salt, kdf_memory_kib, kdf_iterations, kdf_parallelism, kdf_key_len,
	server_auth_salt, server_auth_hash, separate_e2ee, e2ee_kdf_salt, web_enabled,
	wrapped_data_key, wrapped_key_nonce, wrapped_key_hash, created_at, updated_at
) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', '', ?, ?)
ON CONFLICT(id) DO UPDATE SET
	hub_id = excluded.hub_id,
	hub_name = excluded.hub_name,
	kdf_salt = excluded.kdf_salt,
	kdf_memory_kib = excluded.kdf_memory_kib,
	kdf_iterations = excluded.kdf_iterations,
	kdf_parallelism = excluded.kdf_parallelism,
	kdf_key_len = excluded.kdf_key_len,
	server_auth_salt = excluded.server_auth_salt,
	server_auth_hash = excluded.server_auth_hash,
	separate_e2ee = excluded.separate_e2ee,
	e2ee_kdf_salt = excluded.e2ee_kdf_salt,
	web_enabled = excluded.web_enabled,
	wrapped_data_key = '',
	wrapped_key_nonce = '',
	wrapped_key_hash = '',
	updated_at = excluded.updated_at`,
		hubID, name, kdfSalt, s.kdfParams.MemoryKiB, s.kdfParams.Iterations, s.kdfParams.Parallelism, s.kdfParams.KeyLen,
		serverSalt, authHash, boolToInt(separateE2EE), e2eeSalt, boolToInt(webEnabled), nowStr, nowStr,
	)
	if err != nil {
		return VaultMeta{}, err
	}
	if err := tx.Commit(); err != nil {
		return VaultMeta{}, err
	}
	return s.GetMeta(ctx)
}

// RotatePassword updates the vault's access password verifier and revokes all active sessions.
func (s *HubStore) RotatePassword(ctx context.Context, newPassword string) error {
	if strings.TrimSpace(newPassword) == "" {
		return fmt.Errorf("%w: password cannot be empty", ErrInvalidArgument)
	}
	meta, err := s.GetMeta(ctx)
	if err != nil {
		return err
	}
	authKey, kek, err := DeriveFromPassword(newPassword, meta.KDFSalt, meta.KDFParams)
	if err != nil {
		return err
	}
	defer kdf.ZeroBytes(authKey)
	defer kdf.ZeroBytes(kek)

	newServerSalt, err := RandomBytes(16)
	if err != nil {
		return err
	}
	newAuthHash, err := HashAuthKey(authKey, newServerSalt, meta.KDFParams)
	if err != nil {
		return err
	}
	defer kdf.ZeroBytes(newAuthHash)

	nowStr := s.nowShanghai().Format(time.RFC3339)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	if _, err := tx.ExecContext(ctx, `
		UPDATE vault_meta
		SET server_auth_salt = ?, server_auth_hash = ?, updated_at = ?
		WHERE id = 1`,
		newServerSalt, newAuthHash, nowStr,
	); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE sessions
		SET status = 'revoked', revoked_at = ?
		WHERE status = 'active'`,
		nowStr,
	); err != nil {
		return err
	}
	return tx.Commit()
}

// SetWebEnabled toggles web_enabled in vault_meta.
func (s *HubStore) SetWebEnabled(ctx context.Context, enabled bool) error {
	if _, err := s.GetMeta(ctx); err != nil {
		return err
	}
	nowStr := s.nowShanghai().Format(time.RFC3339)
	_, err := s.db.ExecContext(ctx, `UPDATE vault_meta SET web_enabled = ?, updated_at = ? WHERE id = 1`, boolToInt(enabled), nowStr)
	return err
}

// GetMeta returns the persisted vault metadata or ErrVaultNotInit if uninitialized.
func (s *HubStore) GetMeta(ctx context.Context) (VaultMeta, error) {
	var m VaultMeta
	var sepInt, webInt int
	var par uint32
	err := s.db.QueryRowContext(ctx, `
		SELECT hub_id, hub_name, kdf_salt, kdf_memory_kib, kdf_iterations, kdf_parallelism, kdf_key_len,
		       server_auth_salt, server_auth_hash, separate_e2ee, e2ee_kdf_salt, web_enabled,
		       wrapped_data_key, wrapped_key_nonce, wrapped_key_hash, created_at, updated_at
		FROM vault_meta WHERE id = 1`,
	).Scan(
		&m.HubID, &m.HubName, &m.KDFSalt,
		&m.KDFParams.MemoryKiB, &m.KDFParams.Iterations, &par, &m.KDFParams.KeyLen,
		&m.ServerAuthSalt, &m.ServerAuthHash, &sepInt, &m.E2EEKDFSalt, &webInt,
		&m.WrappedDataKey, &m.WrappedKeyNonce, &m.WrappedKeyHash, &m.CreatedAt, &m.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return VaultMeta{}, ErrVaultNotInit
	}
	if err != nil {
		return VaultMeta{}, err
	}
	m.KDFParams.Parallelism = uint8(par)
	m.SeparateE2EE = sepInt != 0
	m.WebEnabled = webInt != 0
	return m, nil
}

// SetWrappedDataKey stores the wrapped E2EE DataKey if empty, or rotates it if expectedPrevHash matches.
func (s *HubStore) SetWrappedDataKey(ctx context.Context, wrappedKey, nonce, expectedPrevHash string) error {
	if strings.TrimSpace(wrappedKey) == "" || strings.TrimSpace(nonce) == "" {
		return fmt.Errorf("%w: wrapped_data_key and wrapped_key_nonce are required", ErrInvalidArgument)
	}
	if _, err := base64.RawURLEncoding.DecodeString(wrappedKey); err != nil {
		return fmt.Errorf("%w: invalid wrapped_data_key base64url", ErrInvalidArgument)
	}
	if nb, err := base64.RawURLEncoding.DecodeString(nonce); err != nil || len(nb) != 12 {
		return fmt.Errorf("%w: wrapped_key_nonce must be 12-byte base64url", ErrInvalidArgument)
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var curKey, curNonce, curHash string
	err = tx.QueryRowContext(ctx, `SELECT wrapped_data_key, wrapped_key_nonce, wrapped_key_hash FROM vault_meta WHERE id = 1`).Scan(&curKey, &curNonce, &curHash)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrVaultNotInit
	}
	if err != nil {
		return err
	}

	newHash := SHA256Hex([]byte(wrappedKey + "|" + nonce))
	if curKey == "" {
		if expectedPrevHash != "" {
			return fmt.Errorf("%w: expected_prev_hash mismatch on empty key", ErrConflict)
		}
	} else {
		if curKey == wrappedKey && curNonce == nonce {
			return tx.Commit()
		}
		if expectedPrevHash == "" || curHash != expectedPrevHash {
			return fmt.Errorf("%w: wrapped data key already exists and expected_prev_hash does not match", ErrConflict)
		}
	}

	nowStr := s.nowShanghai().Format(time.RFC3339)
	if _, err := tx.ExecContext(ctx, `
		UPDATE vault_meta
		SET wrapped_data_key = ?, wrapped_key_nonce = ?, wrapped_key_hash = ?, updated_at = ?
		WHERE id = 1`,
		wrappedKey, nonce, newHash, nowStr,
	); err != nil {
		return err
	}
	return tx.Commit()
}

// RegisterDeviceAndSession registers (or updates an active matching client_device_id) device and issues a session token pair.
func (s *HubStore) RegisterDeviceAndSession(ctx context.Context, deviceName, platform, clientDeviceID, clientIP, wrappedKey, wrappedNonce string) (PairResponse, error) {
	name := strings.TrimSpace(deviceName)
	if name == "" {
		name = "Yunshu Client"
	}
	plat := strings.TrimSpace(platform)
	if plat == "" {
		plat = "unknown"
	}
	cid := strings.TrimSpace(clientDeviceID)

	now := s.nowShanghai()
	nowStr := now.Format(time.RFC3339)
	accessExp := now.Add(s.accessTTL).Format(time.RFC3339)
	refreshExp := now.Add(s.refreshTTL).Format(time.RFC3339)

	accessToken, err := RandomToken(32)
	if err != nil {
		return PairResponse{}, err
	}
	refreshToken, err := RandomToken(32)
	if err != nil {
		return PairResponse{}, err
	}
	sessionID, err := RandomPrefixedID("ses_")
	if err != nil {
		return PairResponse{}, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return PairResponse{}, err
	}
	defer tx.Rollback()

	var hubID, curWrapped, curNonce string
	err = tx.QueryRowContext(ctx, `SELECT hub_id, wrapped_data_key, wrapped_key_nonce FROM vault_meta WHERE id = 1`).Scan(&hubID, &curWrapped, &curNonce)
	if errors.Is(err, sql.ErrNoRows) {
		return PairResponse{}, ErrVaultNotInit
	}
	if err != nil {
		return PairResponse{}, err
	}

	if curWrapped == "" && strings.TrimSpace(wrappedKey) != "" && strings.TrimSpace(wrappedNonce) != "" {
		if _, err := base64.RawURLEncoding.DecodeString(wrappedKey); err != nil {
			return PairResponse{}, fmt.Errorf("%w: invalid wrapped_data_key", ErrInvalidArgument)
		}
		if nb, err := base64.RawURLEncoding.DecodeString(wrappedNonce); err != nil || len(nb) != 12 {
			return PairResponse{}, fmt.Errorf("%w: invalid wrapped_key_nonce", ErrInvalidArgument)
		}
		newHash := SHA256Hex([]byte(wrappedKey + "|" + wrappedNonce))
		if _, err := tx.ExecContext(ctx, `
			UPDATE vault_meta
			SET wrapped_data_key = ?, wrapped_key_nonce = ?, wrapped_key_hash = ?, updated_at = ?
			WHERE id = 1`,
			wrappedKey, wrappedNonce, newHash, nowStr,
		); err != nil {
			return PairResponse{}, err
		}
		curWrapped = wrappedKey
		curNonce = wrappedNonce
	}

	var deviceID string
	if cid != "" {
		err = tx.QueryRowContext(ctx, `
			SELECT device_id FROM devices
			WHERE client_device_id = ? AND status = 'active'
			LIMIT 1`, cid).Scan(&deviceID)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return PairResponse{}, err
		}
	}
	if deviceID == "" {
		deviceID, err = RandomPrefixedID("dev_")
		if err != nil {
			return PairResponse{}, err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO devices (device_id, client_device_id, device_name, platform, status, created_at, last_seen_at, last_ip, revoked_at)
			VALUES (?, ?, ?, ?, 'active', ?, ?, ?, '')`,
			deviceID, cid, name, plat, nowStr, nowStr, clientIP,
		); err != nil {
			return PairResponse{}, err
		}
	} else {
		if _, err := tx.ExecContext(ctx, `
			UPDATE devices
			SET device_name = ?, platform = ?, last_seen_at = ?, last_ip = ?
			WHERE device_id = ?`,
			name, plat, nowStr, clientIP, deviceID,
		); err != nil {
			return PairResponse{}, err
		}
	}

	zone := ClassifyNetworkZone(clientIP)
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO sessions (session_id, device_id, access_token_hash, access_expires_at, refresh_token_hash, refresh_expires_at, status, auth_method, network_zone, client_ip, user_agent, created_at, last_used_at, revoked_at)
		VALUES (?, ?, ?, ?, ?, ?, 'active', 'proof', ?, ?, '', ?, ?, '')`,
		sessionID, deviceID, HashToken(accessToken), accessExp, HashToken(refreshToken), refreshExp, zone, clientIP, nowStr, nowStr,
	); err != nil {
		return PairResponse{}, err
	}

	var headSeq int64
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(seq), 0) FROM sync_envelopes`).Scan(&headSeq); err != nil {
		return PairResponse{}, err
	}

	if err := tx.Commit(); err != nil {
		return PairResponse{}, err
	}

	return PairResponse{
		HubID:            hubID,
		DeviceID:         deviceID,
		SessionID:        sessionID,
		AccessToken:      accessToken,
		AccessExpiresAt:  accessExp,
		RefreshToken:     refreshToken,
		RefreshExpiresAt: refreshExp,
		WrappedDataKey:   curWrapped,
		WrappedKeyNonce:  curNonce,
		HeadSeq:          headSeq,
	}, nil
}

// AuthenticateAccessToken validates an access token, enforcing expiry and device/session revocation.
func (s *HubStore) AuthenticateAccessToken(ctx context.Context, rawToken, clientIP string) (*Principal, error) {
	tok := strings.TrimSpace(rawToken)
	if tok == "" {
		return nil, ErrAuthInvalid
	}
	hash := HashToken(tok)
	now := s.nowShanghai()
	nowStr := now.Format(time.RFC3339)

	var hubID, deviceID, deviceName, sessionID, sesStatus, devStatus, expStr, authMethod, storedIP, storedZone string
	err := s.db.QueryRowContext(ctx, `
		SELECT v.hub_id, s.device_id, d.device_name, s.session_id, s.status, d.status, s.access_expires_at, s.auth_method, s.client_ip, s.network_zone
		FROM sessions s
		JOIN devices d ON d.device_id = s.device_id
		JOIN vault_meta v ON v.id = 1
		WHERE s.access_token_hash = ?`, hash).Scan(
		&hubID, &deviceID, &deviceName, &sessionID, &sesStatus, &devStatus, &expStr, &authMethod, &storedIP, &storedZone,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrAuthInvalid
	}
	if err != nil {
		return nil, err
	}
	if devStatus != "active" || sesStatus != "active" {
		return nil, ErrDeviceRevoked
	}
	expTime, err := time.Parse(time.RFC3339, expStr)
	if err != nil || !now.Before(expTime) {
		return nil, ErrAuthInvalid
	}
	effectiveIP := strings.TrimSpace(clientIP)
	if effectiveIP == "" {
		effectiveIP = storedIP
	}
	zone := ClassifyNetworkZone(effectiveIP)
	if effectiveIP == "" && storedZone != "" {
		zone = storedZone
	}
	if clientIP != "" {
		_, _ = s.db.ExecContext(ctx, `UPDATE devices SET last_seen_at = ?, last_ip = ? WHERE device_id = ?`, nowStr, clientIP, deviceID)
		_, _ = s.db.ExecContext(ctx, `UPDATE sessions SET last_used_at = ?, client_ip = ?, network_zone = ? WHERE session_id = ?`, nowStr, clientIP, zone, sessionID)
	} else {
		_, _ = s.db.ExecContext(ctx, `UPDATE devices SET last_seen_at = ? WHERE device_id = ?`, nowStr, deviceID)
		_, _ = s.db.ExecContext(ctx, `UPDATE sessions SET last_used_at = ? WHERE session_id = ?`, nowStr, sessionID)
	}

	return &Principal{
		Kind:        PrincipalDeviceSession,
		HubID:       hubID,
		SubjectID:   deviceID,
		DeviceID:    deviceID,
		SessionID:   sessionID,
		ActorLabel:  deviceName,
		Scopes:      sessionScopes(),
		PasskeyUsed: authMethod == "passkey",
		NetworkZone: zone,
		ClientIP:    effectiveIP,
	}, nil
}

// RotateRefreshSession verifies a refresh token, rotates both tokens, and rejects revoked devices.
func (s *HubStore) RotateRefreshSession(ctx context.Context, rawRefresh, clientIP string) (PairResponse, error) {
	tok := strings.TrimSpace(rawRefresh)
	if tok == "" {
		return PairResponse{}, ErrAuthInvalid
	}
	hash := HashToken(tok)
	now := s.nowShanghai()
	nowStr := now.Format(time.RFC3339)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return PairResponse{}, err
	}
	defer tx.Rollback()

	var hubID, curWrapped, curNonce string
	var deviceID, sessionID, sesStatus, devStatus, expStr string
	err = tx.QueryRowContext(ctx, `
		SELECT v.hub_id, v.wrapped_data_key, v.wrapped_key_nonce,
		       s.device_id, s.session_id, s.status, d.status, s.refresh_expires_at
		FROM sessions s
		JOIN devices d ON d.device_id = s.device_id
		JOIN vault_meta v ON v.id = 1
		WHERE s.refresh_token_hash = ?`, hash).Scan(
		&hubID, &curWrapped, &curNonce,
		&deviceID, &sessionID, &sesStatus, &devStatus, &expStr,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return PairResponse{}, ErrAuthInvalid
	}
	if err != nil {
		return PairResponse{}, err
	}
	if devStatus != "active" || sesStatus != "active" {
		return PairResponse{}, ErrDeviceRevoked
	}
	expTime, err := time.Parse(time.RFC3339, expStr)
	if err != nil || !now.Before(expTime) {
		return PairResponse{}, ErrAuthInvalid
	}

	newAccess, err := RandomToken(32)
	if err != nil {
		return PairResponse{}, err
	}
	newRefresh, err := RandomToken(32)
	if err != nil {
		return PairResponse{}, err
	}
	accessExp := now.Add(s.accessTTL).Format(time.RFC3339)
	refreshExp := now.Add(s.refreshTTL).Format(time.RFC3339)

	if clientIP != "" {
		if _, err := tx.ExecContext(ctx, `
			UPDATE sessions
			SET access_token_hash = ?, access_expires_at = ?,
			    refresh_token_hash = ?, refresh_expires_at = ?,
			    client_ip = ?, network_zone = ?, last_used_at = ?
			WHERE session_id = ?`,
			HashToken(newAccess), accessExp, HashToken(newRefresh), refreshExp, clientIP, ClassifyNetworkZone(clientIP), nowStr, sessionID,
		); err != nil {
			return PairResponse{}, err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE devices SET last_seen_at = ?, last_ip = ? WHERE device_id = ?`, nowStr, clientIP, deviceID); err != nil {
			return PairResponse{}, err
		}
	} else {
		if _, err := tx.ExecContext(ctx, `
			UPDATE sessions
			SET access_token_hash = ?, access_expires_at = ?,
			    refresh_token_hash = ?, refresh_expires_at = ?,
			    last_used_at = ?
			WHERE session_id = ?`,
			HashToken(newAccess), accessExp, HashToken(newRefresh), refreshExp, nowStr, sessionID,
		); err != nil {
			return PairResponse{}, err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE devices SET last_seen_at = ? WHERE device_id = ?`, nowStr, deviceID); err != nil {
			return PairResponse{}, err
		}
	}

	var headSeq int64
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(seq), 0) FROM sync_envelopes`).Scan(&headSeq); err != nil {
		return PairResponse{}, err
	}
	if err := tx.Commit(); err != nil {
		return PairResponse{}, err
	}

	return PairResponse{
		HubID:            hubID,
		DeviceID:         deviceID,
		SessionID:        sessionID,
		AccessToken:      newAccess,
		AccessExpiresAt:  accessExp,
		RefreshToken:     newRefresh,
		RefreshExpiresAt: refreshExp,
		WrappedDataKey:   curWrapped,
		WrappedKeyNonce:  curNonce,
		HeadSeq:          headSeq,
	}, nil
}

// RevokeSession revokes a single session by ID.
func (s *HubStore) RevokeSession(ctx context.Context, sessionID string) error {
	nowStr := s.nowShanghai().Format(time.RFC3339)
	res, err := s.db.ExecContext(ctx, `
		UPDATE sessions SET status = 'revoked', revoked_at = ?
		WHERE session_id = ? AND status = 'active'`, nowStr, sessionID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		// Check if session exists at all
		var exists int
		if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM sessions WHERE session_id = ?`, sessionID).Scan(&exists); err != nil {
			return err
		}
		if exists == 0 {
			return ErrNotFound
		}
	}
	return nil
}

// RevokeDevice immediately marks a device and all its sessions as revoked.
func (s *HubStore) RevokeDevice(ctx context.Context, deviceID string) error {
	id := strings.TrimSpace(deviceID)
	if id == "" {
		return fmt.Errorf("%w: device_id is required", ErrInvalidArgument)
	}
	nowStr := s.nowShanghai().Format(time.RFC3339)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	res, err := tx.ExecContext(ctx, `
		UPDATE devices
		SET status = 'revoked', revoked_at = CASE WHEN revoked_at = '' THEN ? ELSE revoked_at END
		WHERE device_id = ?`, nowStr, id)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrNotFound
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE sessions
		SET status = 'revoked', revoked_at = CASE WHEN revoked_at = '' THEN ? ELSE revoked_at END
		WHERE device_id = ? AND status = 'active'`, nowStr, id); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE automation_tokens
		SET status = 'revoked', revoked_at = CASE WHEN revoked_at = '' THEN ? ELSE revoked_at END
		WHERE created_by_device_id = ? AND status = 'active'`, nowStr, id); err != nil {
		return err
	}
	return tx.Commit()
}

// ListDevices lists all registered devices ordered by most recently seen.
func (s *HubStore) ListDevices(ctx context.Context, currentDeviceID string) ([]DeviceRecord, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT device_id, device_name, platform, status, created_at, last_seen_at, last_ip, revoked_at
		FROM devices
		ORDER BY created_at ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []DeviceRecord{}
	for rows.Next() {
		var d DeviceRecord
		if err := rows.Scan(&d.DeviceID, &d.DeviceName, &d.Platform, &d.Status, &d.CreatedAt, &d.LastSeenAt, &d.LastIP, &d.RevokedAt); err != nil {
			return nil, err
		}
		d.Current = currentDeviceID != "" && d.DeviceID == currentDeviceID
		out = append(out, d)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// CountDevices returns total and active device counts.
func (s *HubStore) CountDevices(ctx context.Context) (total int, active int, err error) {
	err = s.db.QueryRowContext(ctx, `
		SELECT COUNT(*), COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0)
		FROM devices`).Scan(&total, &active)
	return total, active, err
}

// ValidateProfileID checks that a sync profile ID is safe for both SQL and filesystem paths.
func ValidateProfileID(profileID string) (string, error) {
	p := strings.TrimSpace(profileID)
	if p == "" {
		p = DefaultProfileID
	}
	if !profileIDPattern.MatchString(p) {
		return "", fmt.Errorf("%w: invalid profile_id", ErrInvalidArgument)
	}
	return p, nil
}

// PushEnvelopes inserts encrypted envelopes idempotently on change_id.
func (s *HubStore) PushEnvelopes(ctx context.Context, deviceID, profileID string, envelopes []PushEnvelope) (PushResponse, error) {
	prof, err := ValidateProfileID(profileID)
	if err != nil {
		return PushResponse{}, err
	}
	for i, env := range envelopes {
		if strings.TrimSpace(env.ChangeID) == "" ||
			strings.TrimSpace(env.EntityType) == "" ||
			strings.TrimSpace(env.EntityID) == "" ||
			strings.TrimSpace(env.Op) == "" ||
			strings.TrimSpace(env.Nonce) == "" ||
			strings.TrimSpace(env.Ciphertext) == "" ||
			strings.TrimSpace(env.OccurredAt) == "" {
			return PushResponse{}, fmt.Errorf("%w: envelope[%d] missing required fields", ErrInvalidArgument, i)
		}
		if env.EnvelopeVer != 0 && env.EnvelopeVer != 2 {
			return PushResponse{}, fmt.Errorf("%w: envelope[%d] unsupported envelope_ver %d", ErrInvalidArgument, i, env.EnvelopeVer)
		}
		if nb, err := base64.RawURLEncoding.DecodeString(env.Nonce); err != nil || len(nb) != 12 {
			return PushResponse{}, fmt.Errorf("%w: envelope[%d] nonce must be 12-byte base64url", ErrInvalidArgument, i)
		}
		if _, err := base64.RawURLEncoding.DecodeString(env.Ciphertext); err != nil {
			return PushResponse{}, fmt.Errorf("%w: envelope[%d] ciphertext must be base64url", ErrInvalidArgument, i)
		}
	}

	nowStr := s.nowShanghai().Format(time.RFC3339Nano)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return PushResponse{}, err
	}
	defer tx.Rollback()

	accepted := make([]AcceptedEnvelope, 0, len(envelopes))
	duplicates := make([]string, 0)

	for _, env := range envelopes {
		ver := env.EnvelopeVer
		if ver == 0 {
			ver = 2
		}
		var existingSeq int64
		err := tx.QueryRowContext(ctx, `SELECT seq FROM sync_envelopes WHERE change_id = ?`, env.ChangeID).Scan(&existingSeq)
		if err == nil {
			duplicates = append(duplicates, env.ChangeID)
			continue
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return PushResponse{}, err
		}

		res, err := tx.ExecContext(ctx, `
			INSERT INTO sync_envelopes (change_id, device_id, profile_id, entity_type, entity_id, op, client_rev, envelope_ver, nonce, ciphertext, occurred_at, received_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			env.ChangeID, deviceID, prof, env.EntityType, env.EntityID, env.Op, env.ClientRev, ver, env.Nonce, env.Ciphertext, env.OccurredAt, nowStr,
		)
		if err != nil {
			return PushResponse{}, err
		}
		seq, err := res.LastInsertId()
		if err != nil {
			return PushResponse{}, err
		}
		accepted = append(accepted, AcceptedEnvelope{ChangeID: env.ChangeID, Seq: seq})
	}

	var headSeq int64
	if err := tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(seq), 0) FROM sync_envelopes WHERE profile_id = ?`, prof).Scan(&headSeq); err != nil {
		return PushResponse{}, err
	}
	if err := tx.Commit(); err != nil {
		return PushResponse{}, err
	}

	return PushResponse{
		Accepted:     accepted,
		DuplicateIDs: duplicates,
		HeadSeq:      headSeq,
	}, nil
}

// PullEnvelopes returns envelopes ordered by seq ASC strictly after sinceSeq, clamped to 1..500.
func (s *HubStore) PullEnvelopes(ctx context.Context, profileID string, sinceSeq int64, limit int) (PullResponse, error) {
	prof, err := ValidateProfileID(profileID)
	if err != nil {
		return PullResponse{}, err
	}
	if sinceSeq < 0 {
		sinceSeq = 0
	}
	if limit <= 0 || limit > MaxPullLimit {
		limit = MaxPullLimit
	}

	var headSeq int64
	if err := s.db.QueryRowContext(ctx, `SELECT COALESCE(MAX(seq), 0) FROM sync_envelopes WHERE profile_id = ?`, prof).Scan(&headSeq); err != nil {
		return PullResponse{}, err
	}

	rows, err := s.db.QueryContext(ctx, `
		SELECT seq, change_id, device_id, profile_id, entity_type, entity_id, op, client_rev, envelope_ver, nonce, ciphertext, occurred_at
		FROM sync_envelopes
		WHERE profile_id = ? AND seq > ?
		ORDER BY seq ASC
		LIMIT ?`, prof, sinceSeq, limit+1)
	if err != nil {
		return PullResponse{}, err
	}
	defer rows.Close()

	envelopes := make([]PullEnvelope, 0)
	for rows.Next() {
		var e PullEnvelope
		if err := rows.Scan(&e.Seq, &e.ChangeID, &e.DeviceID, &e.ProfileID, &e.EntityType, &e.EntityID, &e.Op, &e.ClientRev, &e.EnvelopeVer, &e.Nonce, &e.Ciphertext, &e.OccurredAt); err != nil {
			return PullResponse{}, err
		}
		envelopes = append(envelopes, e)
	}
	if err := rows.Err(); err != nil {
		return PullResponse{}, err
	}

	hasMore := false
	if len(envelopes) > limit {
		hasMore = true
		envelopes = envelopes[:limit]
	}

	nextSeq := sinceSeq
	if len(envelopes) > 0 {
		nextSeq = envelopes[len(envelopes)-1].Seq
	}

	return PullResponse{
		Envelopes: envelopes,
		NextSeq:   nextSeq,
		HeadSeq:   headSeq,
		HasMore:   hasMore,
	}, nil
}

func (s *HubStore) safeBlobPath(profileID, sha string) (string, string, error) {
	prof, err := ValidateProfileID(profileID)
	if err != nil {
		return "", "", err
	}
	cleanSHA := strings.TrimSpace(sha)
	if !sha256HexPattern.MatchString(cleanSHA) {
		return "", "", fmt.Errorf("%w: blob id must be 64 lowercase hex chars", ErrInvalidArgument)
	}
	baseDir := filepath.Join(s.dataDir, "blobs")
	target := filepath.Join(baseDir, prof, cleanSHA+".enc")
	rel, err := filepath.Rel(baseDir, target)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return "", "", fmt.Errorf("%w: invalid blob path", ErrInvalidArgument)
	}
	return prof, target, nil
}

// PutBlob persists an opaque encrypted blob atomically and records its metadata.
func (s *HubStore) PutBlob(ctx context.Context, deviceID, profileID, sha string, data []byte) (BlobUploadResponse, error) {
	if int64(len(data)) > MaxBlobBytes {
		return BlobUploadResponse{}, ErrPayloadTooLarge
	}
	prof, target, err := s.safeBlobPath(profileID, sha)
	if err != nil {
		return BlobUploadResponse{}, err
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		return BlobUploadResponse{}, err
	}

	var existingSize int64
	err = s.db.QueryRowContext(ctx, `SELECT size_bytes FROM sync_blobs WHERE profile_id = ? AND sha256 = ?`, prof, sha).Scan(&existingSize)
	if err == nil {
		if _, statErr := os.Stat(target); statErr == nil {
			return BlobUploadResponse{SHA256: sha, SizeBytes: existingSize, Created: false}, nil
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return BlobUploadResponse{}, err
	}

	tmp, err := os.CreateTemp(filepath.Dir(target), ".tmp-blob-*")
	if err != nil {
		return BlobUploadResponse{}, err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = tmp.Close()
			_ = os.Remove(tmpName)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		return BlobUploadResponse{}, err
	}
	if err := tmp.Close(); err != nil {
		return BlobUploadResponse{}, err
	}
	if err := os.Rename(tmpName, target); err != nil {
		return BlobUploadResponse{}, err
	}
	cleanup = false

	nowStr := s.nowShanghai().Format(time.RFC3339)
	sizeBytes := int64(len(data))
	if _, err := s.db.ExecContext(ctx, `
		INSERT INTO sync_blobs (profile_id, sha256, size_bytes, device_id, created_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(profile_id, sha256) DO UPDATE SET size_bytes = excluded.size_bytes`,
		prof, sha, sizeBytes, deviceID, nowStr,
	); err != nil {
		return BlobUploadResponse{}, err
	}

	return BlobUploadResponse{
		SHA256:    sha,
		SizeBytes: sizeBytes,
		Created:   true,
	}, nil
}

// GetBlob reads an encrypted blob from disk after verifying profile and SHA-256 hex path safety.
func (s *HubStore) GetBlob(ctx context.Context, profileID, sha string) ([]byte, error) {
	prof, target, err := s.safeBlobPath(profileID, sha)
	if err != nil {
		return nil, err
	}
	var sizeBytes int64
	err = s.db.QueryRowContext(ctx, `SELECT size_bytes FROM sync_blobs WHERE profile_id = ? AND sha256 = ?`, prof, sha).Scan(&sizeBytes)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	data, err := os.ReadFile(target)
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return data, nil
}

// HasBlob checks whether an encrypted blob exists.
func (s *HubStore) HasBlob(ctx context.Context, profileID, sha string) (int64, bool, error) {
	prof, target, err := s.safeBlobPath(profileID, sha)
	if err != nil {
		return 0, false, err
	}
	var sizeBytes int64
	err = s.db.QueryRowContext(ctx, `SELECT size_bytes FROM sync_blobs WHERE profile_id = ? AND sha256 = ?`, prof, sha).Scan(&sizeBytes)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, err
	}
	if _, err := os.Stat(target); errors.Is(err, os.ErrNotExist) {
		return 0, false, nil
	}
	return sizeBytes, true, nil
}

// SyncState returns the sync state summary for the authenticated device.
func (s *HubStore) SyncState(ctx context.Context, deviceID string) (SyncStateResponse, error) {
	meta, err := s.GetMeta(ctx)
	if err != nil {
		return SyncStateResponse{}, err
	}
	var headSeq, envCount, blobCount int64
	if err := s.db.QueryRowContext(ctx, `SELECT COALESCE(MAX(seq), 0), COUNT(*) FROM sync_envelopes`).Scan(&headSeq, &envCount); err != nil {
		return SyncStateResponse{}, err
	}
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM sync_blobs`).Scan(&blobCount); err != nil {
		return SyncStateResponse{}, err
	}
	resp := SyncStateResponse{
		HubID:           meta.HubID,
		HeadSeq:         headSeq,
		EnvelopeCount:   envCount,
		BlobCount:       blobCount,
		WrappedDataKey:  meta.WrappedDataKey,
		WrappedKeyNonce: meta.WrappedKeyNonce,
		KDFSalt:         base64.RawURLEncoding.EncodeToString(meta.KDFSalt),
		KDFParams:       meta.KDFParams,
		DeviceID:        deviceID,
	}
	if len(meta.E2EEKDFSalt) > 0 {
		resp.E2EEKDFSalt = base64.RawURLEncoding.EncodeToString(meta.E2EEKDFSalt)
	}
	return resp, nil
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}
