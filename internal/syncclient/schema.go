package syncclient

import (
	"context"
	"database/sql"
	"errors"
)

const syncSchemaDDL = `
CREATE TABLE IF NOT EXISTS sync_state (
    profile_id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(profile_id)) > 0),
    hub_id TEXT NOT NULL DEFAULT '',
    hub_url TEXT NOT NULL DEFAULT '',
    hub_name TEXT NOT NULL DEFAULT '',
    cert_fp TEXT NOT NULL DEFAULT '',
    device_id TEXT NOT NULL DEFAULT '',
    session_id TEXT NOT NULL DEFAULT '',
    separate_e2ee INTEGER NOT NULL DEFAULT 0 CHECK (separate_e2ee IN (0, 1)),
    kdf_salt TEXT NOT NULL DEFAULT '',
    kdf_params_json TEXT NOT NULL DEFAULT '{}',
    wrapped_data_key TEXT NOT NULL DEFAULT '',
    wrapped_key_nonce TEXT NOT NULL DEFAULT '',
    last_pushed_changelog_seq INTEGER NOT NULL DEFAULT 0,
    last_pulled_seq INTEGER NOT NULL DEFAULT 0,
    last_synced_at TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'idle',
    last_error TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS sync_outbox (
    change_id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(change_id)) > 0),
    changelog_seq INTEGER NOT NULL,
    profile_id TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    op TEXT NOT NULL,
    client_rev INTEGER NOT NULL CHECK (client_rev > 0),
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    occurred_at TEXT NOT NULL,
    pushed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sync_outbox_pending ON sync_outbox(profile_id, pushed_at, changelog_seq);

CREATE TABLE IF NOT EXISTS sync_entity_state (
    profile_id TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    last_seq INTEGER NOT NULL DEFAULT 0,
    last_rev INTEGER NOT NULL DEFAULT 0,
    base_snapshot_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(base_snapshot_json)),
    hydrated_at TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (profile_id, entity_type, entity_id)
);
CREATE INDEX IF NOT EXISTS idx_sync_entity_unhydrated ON sync_entity_state(profile_id, hydrated_at);

CREATE TABLE IF NOT EXISTS sync_deferred_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    change_id TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    op TEXT NOT NULL,
    client_rev INTEGER NOT NULL,
    payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
    reason TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    replayed_at TEXT,
    UNIQUE(profile_id, change_id)
);
CREATE INDEX IF NOT EXISTS idx_sync_deferred_pending ON sync_deferred_queue(profile_id, replayed_at, id);

CREATE TABLE IF NOT EXISTS sync_conflicts (
    conflict_id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(conflict_id)) > 0),
    profile_id TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    local_rev INTEGER NOT NULL,
    remote_rev INTEGER NOT NULL,
    base_json TEXT NOT NULL CHECK (json_valid(base_json)),
    local_json TEXT NOT NULL CHECK (json_valid(local_json)),
    remote_json TEXT NOT NULL CHECK (json_valid(remote_json)),
    merged_json TEXT NOT NULL CHECK (json_valid(merged_json)),
    conflict_fields_json TEXT NOT NULL CHECK (json_valid(conflict_fields_json)),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'overridden')),
    resolution_json TEXT CHECK (resolution_json IS NULL OR json_valid(resolution_json)),
    created_at TEXT NOT NULL,
    resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sync_conflicts_open ON sync_conflicts(profile_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS sync_blob_state (
    sha256 TEXT PRIMARY KEY NOT NULL,
    profile_id TEXT NOT NULL,
    uploaded_at TEXT,
    downloaded_at TEXT,
    size_bytes INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sync_blob_profile ON sync_blob_state(profile_id, uploaded_at, downloaded_at);

-- sync_hub_candidates keeps every hub address handed out by the pairing URI for
-- the local profile, together with its roaming rank and last probe evidence, so
-- the client can fail over between LAN and Tailscale (design v2 §4.4.5).
CREATE TABLE IF NOT EXISTS sync_hub_candidates (
    profile_id TEXT NOT NULL,
    url TEXT NOT NULL CHECK (length(trim(url)) > 0),
    kind TEXT NOT NULL DEFAULT '',
    rank INTEGER NOT NULL DEFAULT 0,
    last_ok_at TEXT NOT NULL DEFAULT '',
    last_fail_at TEXT NOT NULL DEFAULT '',
    fail_count INTEGER NOT NULL DEFAULT 0,
    last_latency_ms INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (profile_id, url)
);
CREATE INDEX IF NOT EXISTS idx_sync_hub_candidates_rank ON sync_hub_candidates(profile_id, rank, url);
`

// EnsureSyncSchema idempotently installs all local sync tables on db.
func EnsureSyncSchema(ctx context.Context, db *sql.DB) error {
	if db == nil {
		return errors.New("syncclient: db handle is nil")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	_, err := db.ExecContext(ctx, syncSchemaDDL)
	return err
}

// EnsureSyncSchemaTx idempotently installs all local sync tables inside an active SQLite transaction.
func EnsureSyncSchemaTx(ctx context.Context, tx *sql.Tx) error {
	if tx == nil {
		return errors.New("syncclient: tx handle is nil")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	_, err := tx.ExecContext(ctx, syncSchemaDDL)
	return err
}
