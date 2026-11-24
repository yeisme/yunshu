-- Yunshu Sync Server Schema v1 (001_init.sql)
-- Pure-Go SQLite (modernc.org/sqlite), WAL mode, PRAGMA foreign_keys = ON.
-- Hard rules:
--   1. Secrets (passwords, access/refresh/email tokens) are NEVER stored in plaintext.
--   2. E2E wrapped_data_key and sync ciphertext are stored opaque; server cannot decrypt.
--   3. No physical deletion of users, sessions, sync entities, change_log, or audit_events.
--   4. Every sync write atomically commits sync_entity + change_log + audit_events + sync_idempotency.

CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY NOT NULL CHECK (version > 0),
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    applied_at TEXT NOT NULL CHECK (length(trim(applied_at)) > 0)
);

-- ============================================================================
-- A. Account & Session Tables
-- ============================================================================

CREATE TABLE IF NOT EXISTS app_user (
    user_id TEXT PRIMARY KEY NOT NULL CHECK (user_id GLOB 'usr_?*'),
    email TEXT NOT NULL UNIQUE CHECK (
        email = lower(trim(email))
        AND length(email) >= 3
        AND instr(email, '@') > 1
        AND instr(email, ' ') = 0
    ),
    password_hash TEXT NOT NULL CHECK (length(password_hash) >= 59),
    wrapped_data_key TEXT NOT NULL CHECK (length(trim(wrapped_data_key)) > 0),
    kdf_params_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(kdf_params_json) AND json_type(kdf_params_json) = 'object'),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'locked', 'disabled')),
    email_verified_at TEXT,
    password_changed_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS device (
    device_id TEXT PRIMARY KEY NOT NULL CHECK (device_id GLOB 'dev_?*'),
    user_id TEXT NOT NULL REFERENCES app_user(user_id) ON DELETE RESTRICT,
    name TEXT NOT NULL CHECK (length(trim(name)) > 0),
    platform TEXT NOT NULL DEFAULT 'macos' CHECK (platform IN ('macos', 'ios', 'android', 'linux', 'windows', 'cli', 'other')),
    public_key TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
    last_seen_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    revoked_at TEXT,
    CHECK ((status = 'active') = (revoked_at IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_device_user_status ON device(user_id, status);

CREATE TABLE IF NOT EXISTS session (
    session_id TEXT PRIMARY KEY NOT NULL CHECK (session_id GLOB 'ses_?*'),
    user_id TEXT NOT NULL REFERENCES app_user(user_id) ON DELETE RESTRICT,
    device_id TEXT NOT NULL REFERENCES device(device_id) ON DELETE RESTRICT,
    access_token_hash TEXT NOT NULL UNIQUE CHECK (length(access_token_hash) = 64),
    refresh_token_hash TEXT NOT NULL UNIQUE CHECK (length(refresh_token_hash) = 64),
    access_expires_at TEXT NOT NULL,
    refresh_expires_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'rotated')),
    revoked_at TEXT,
    revoke_reason TEXT,
    ip_addr TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    last_used_at TEXT NOT NULL,
    CHECK ((status = 'active') = (revoked_at IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_session_user_status ON session(user_id, status);
CREATE INDEX IF NOT EXISTS idx_session_device ON session(device_id);

CREATE TABLE IF NOT EXISTS email_token (
    token_id TEXT PRIMARY KEY NOT NULL CHECK (token_id GLOB 'etk_?*'),
    user_id TEXT NOT NULL REFERENCES app_user(user_id) ON DELETE RESTRICT,
    purpose TEXT NOT NULL CHECK (purpose IN ('verify_email', 'reset_password', 'change_email')),
    token_hash TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
    expires_at TEXT NOT NULL,
    consumed_at TEXT,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_email_token_user_purpose ON email_token(user_id, purpose, expires_at);

-- Persistent brute-force lockout state keyed by normalized email + client IP.
CREATE TABLE IF NOT EXISTS login_attempt (
    attempt_key TEXT PRIMARY KEY NOT NULL CHECK (length(attempt_key) > 0),
    email TEXT NOT NULL,
    ip_addr TEXT NOT NULL,
    failed_count INTEGER NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
    first_failed_at TEXT NOT NULL,
    last_failed_at TEXT NOT NULL,
    locked_until TEXT
);

CREATE INDEX IF NOT EXISTS idx_login_attempt_locked_until ON login_attempt(locked_until);

-- ============================================================================
-- B. Sync, Changelog & Idempotency Tables
-- ============================================================================

-- Per-user monotonic sequence counter to prevent cross-tenant sequence leakage.
CREATE TABLE IF NOT EXISTS user_sync_state (
    user_id TEXT PRIMARY KEY NOT NULL REFERENCES app_user(user_id) ON DELETE RESTRICT,
    last_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
    last_pushed_at TEXT,
    updated_at TEXT NOT NULL
);

-- Current materialized head revision for each synced entity (no physical delete; void = status change).
CREATE TABLE IF NOT EXISTS sync_entity (
    user_id TEXT NOT NULL REFERENCES app_user(user_id) ON DELETE RESTRICT,
    entity_type TEXT NOT NULL CHECK (length(trim(entity_type)) > 0),
    entity_id TEXT NOT NULL CHECK (length(trim(entity_id)) > 0),
    revision INTEGER NOT NULL CHECK (revision > 0),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'voided')),
    ciphertext TEXT NOT NULL CHECK (length(ciphertext) > 0),
    nonce TEXT NOT NULL DEFAULT '',
    key_version INTEGER NOT NULL DEFAULT 1 CHECK (key_version > 0),
    last_seq INTEGER NOT NULL CHECK (last_seq > 0),
    last_device_id TEXT NOT NULL REFERENCES device(device_id) ON DELETE RESTRICT,
    client_updated_at TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, entity_type, entity_id)
);

CREATE INDEX IF NOT EXISTS idx_sync_entity_user_type_status ON sync_entity(user_id, entity_type, status);

-- Append-only ordered change_log per user for pull synchronization.
CREATE TABLE IF NOT EXISTS change_log (
    change_id TEXT PRIMARY KEY NOT NULL CHECK (change_id GLOB 'chg_?*'),
    user_id TEXT NOT NULL REFERENCES app_user(user_id) ON DELETE RESTRICT,
    seq INTEGER NOT NULL CHECK (seq > 0),
    device_id TEXT NOT NULL REFERENCES device(device_id) ON DELETE RESTRICT,
    entity_type TEXT NOT NULL CHECK (length(trim(entity_type)) > 0),
    entity_id TEXT NOT NULL CHECK (length(trim(entity_id)) > 0),
    op TEXT NOT NULL CHECK (op IN ('create', 'update', 'upsert', 'void')),
    revision INTEGER NOT NULL CHECK (revision > 0),
    status TEXT NOT NULL CHECK (status IN ('active', 'voided')),
    ciphertext TEXT NOT NULL CHECK (length(ciphertext) > 0),
    nonce TEXT NOT NULL DEFAULT '',
    key_version INTEGER NOT NULL DEFAULT 1 CHECK (key_version > 0),
    idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 200),
    client_updated_at TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (user_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_change_log_user_seq ON change_log(user_id, seq);
CREATE INDEX IF NOT EXISTS idx_change_log_user_entity ON change_log(user_id, entity_type, entity_id, revision);

-- Push idempotency receipts (guarantees exact-once replay and conflict detection on payload mismatch).
CREATE TABLE IF NOT EXISTS sync_idempotency (
    user_id TEXT NOT NULL REFERENCES app_user(user_id) ON DELETE RESTRICT,
    idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 200),
    request_hash TEXT NOT NULL CHECK (length(request_hash) = 64),
    response_json TEXT NOT NULL CHECK (json_valid(response_json) AND json_type(response_json) = 'object'),
    first_seq INTEGER NOT NULL CHECK (first_seq > 0),
    last_seq INTEGER NOT NULL CHECK (last_seq >= first_seq),
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, idempotency_key)
);

-- ============================================================================
-- C. Append-Only Hash-Chained Audit Trail
-- ============================================================================

CREATE TABLE IF NOT EXISTS audit_events (
    audit_seq INTEGER PRIMARY KEY AUTOINCREMENT,
    audit_id TEXT NOT NULL UNIQUE CHECK (audit_id GLOB 'aud_?*'),
    user_id TEXT REFERENCES app_user(user_id) ON DELETE RESTRICT,
    device_id TEXT REFERENCES device(device_id) ON DELETE RESTRICT,
    actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'device', 'system')),
    actor_id TEXT NOT NULL CHECK (length(trim(actor_id)) > 0),
    action TEXT NOT NULL CHECK (length(trim(action)) > 0),
    resource_refs_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(resource_refs_json) AND json_type(resource_refs_json) = 'array'),
    idempotency_key TEXT,
    before_hash TEXT NOT NULL CHECK (length(before_hash) = 64),
    after_hash TEXT NOT NULL CHECK (length(after_hash) = 64),
    prev_event_hash TEXT NOT NULL,
    event_hash TEXT NOT NULL UNIQUE CHECK (length(event_hash) = 64),
    occurred_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_events_user_seq ON audit_events(user_id, audit_seq);
CREATE INDEX IF NOT EXISTS idx_audit_events_action ON audit_events(action, occurred_at);

-- ============================================================================
-- D. Immutability & No-Physical-Delete Guards
-- ============================================================================

CREATE TRIGGER IF NOT EXISTS app_user_no_delete
BEFORE DELETE ON app_user
BEGIN
    SELECT RAISE(ABORT, 'YUNSHU_PHYSICAL_DELETE_FORBIDDEN');
END;

CREATE TRIGGER IF NOT EXISTS device_no_delete
BEFORE DELETE ON device
BEGIN
    SELECT RAISE(ABORT, 'YUNSHU_PHYSICAL_DELETE_FORBIDDEN');
END;

CREATE TRIGGER IF NOT EXISTS session_no_delete
BEFORE DELETE ON session
BEGIN
    SELECT RAISE(ABORT, 'YUNSHU_PHYSICAL_DELETE_FORBIDDEN');
END;

CREATE TRIGGER IF NOT EXISTS sync_entity_no_delete
BEFORE DELETE ON sync_entity
BEGIN
    SELECT RAISE(ABORT, 'YUNSHU_PHYSICAL_DELETE_FORBIDDEN');
END;

CREATE TRIGGER IF NOT EXISTS change_log_no_update
BEFORE UPDATE ON change_log
BEGIN
    SELECT RAISE(ABORT, 'YUNSHU_IMMUTABLE_CHANGE_LOG');
END;

CREATE TRIGGER IF NOT EXISTS change_log_no_delete
BEFORE DELETE ON change_log
BEGIN
    SELECT RAISE(ABORT, 'YUNSHU_IMMUTABLE_CHANGE_LOG');
END;

CREATE TRIGGER IF NOT EXISTS audit_events_no_update
BEFORE UPDATE ON audit_events
BEGIN
    SELECT RAISE(ABORT, 'YUNSHU_IMMUTABLE_AUDIT');
END;

CREATE TRIGGER IF NOT EXISTS audit_events_no_delete
BEFORE DELETE ON audit_events
BEGIN
    SELECT RAISE(ABORT, 'YUNSHU_IMMUTABLE_AUDIT');
END;
