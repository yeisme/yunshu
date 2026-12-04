package syncclient

import (
	"context"
	"database/sql"
	"strings"
)

// syncClientSchemaDDL installs local sync metadata tables idempotently.
// Security invariant: NO access tokens, NO refresh tokens, NO master_key,
// and NO plaintext data_key columns exist anywhere in SQLite.
const syncClientSchemaDDL = `
CREATE TABLE IF NOT EXISTS sync_state (
    profile_id TEXT PRIMARY KEY NOT NULL DEFAULT 'default',
    server_url TEXT NOT NULL DEFAULT '',
    user_id TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    device_id TEXT NOT NULL DEFAULT '',
    device_name TEXT NOT NULL DEFAULT '',
    session_id TEXT NOT NULL DEFAULT '',
    wrapped_data_key TEXT NOT NULL DEFAULT '',
    kdf_params_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(kdf_params_json)),
    key_version INTEGER NOT NULL DEFAULT 1 CHECK (key_version > 0),
    last_pulled_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_pulled_seq >= 0),
    last_pushed_local_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_pushed_local_seq >= 0),
    last_server_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_server_seq >= 0),
    last_synced_at TEXT,
    last_error TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_entity_state (
    entity_type TEXT NOT NULL CHECK (length(trim(entity_type)) > 0),
    entity_id TEXT NOT NULL CHECK (length(trim(entity_id)) > 0),
    server_revision INTEGER NOT NULL DEFAULT 0 CHECK (server_revision >= 0),
    last_server_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_server_seq >= 0),
    last_synced_local_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_synced_local_seq >= 0),
    base_snapshot_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(base_snapshot_json)),
    hydrated_at TEXT,
    last_updated_at TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (entity_type, entity_id)
);

CREATE TABLE IF NOT EXISTS sync_outbox (
    batch_id INTEGER PRIMARY KEY AUTOINCREMENT,
    idempotency_key TEXT NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 8 AND 200),
    max_local_seq INTEGER NOT NULL DEFAULT 0 CHECK (max_local_seq >= 0),
    request_json TEXT NOT NULL CHECK (json_valid(request_json)),
    entity_meta_json TEXT NOT NULL CHECK (json_valid(entity_meta_json)),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_applied_changelog_seqs (
    local_seq INTEGER PRIMARY KEY NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_conflicts (
    conflict_id TEXT PRIMARY KEY NOT NULL CHECK (conflict_id GLOB 'conf_?*'),
    entity_type TEXT NOT NULL CHECK (length(trim(entity_type)) > 0),
    entity_id TEXT NOT NULL CHECK (length(trim(entity_id)) > 0),
    base_revision INTEGER NOT NULL DEFAULT 0,
    server_revision INTEGER NOT NULL DEFAULT 0,
    resolved_revision INTEGER NOT NULL DEFAULT 0,
    local_device_id TEXT NOT NULL DEFAULT '',
    remote_device_id TEXT NOT NULL DEFAULT '',
    winner_device_id TEXT NOT NULL DEFAULT '',
    conflicting_fields_json TEXT NOT NULL CHECK (json_valid(conflicting_fields_json)),
    local_snapshot_json TEXT NOT NULL CHECK (json_valid(local_snapshot_json)),
    remote_snapshot_json TEXT NOT NULL CHECK (json_valid(remote_snapshot_json)),
    merged_snapshot_json TEXT NOT NULL CHECK (json_valid(merged_snapshot_json)),
    audit_id TEXT NOT NULL DEFAULT '',
    resolution TEXT NOT NULL DEFAULT 'lww',
    status TEXT NOT NULL DEFAULT 'recorded',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sync_conflicts_created ON sync_conflicts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sync_conflicts_entity ON sync_conflicts(entity_type, entity_id);
`

func normalizeProfileID(profileID string) string {
	p := strings.TrimSpace(profileID)
	if p == "" {
		return "default"
	}
	return p
}

func ensureSyncSchemaTx(ctx context.Context, tx *sql.Tx, profileID, nowStr string) error {
	if _, err := tx.ExecContext(ctx, syncClientSchemaDDL); err != nil {
		return err
	}
	hasHydratedAt, err := syncEntityStateHasColumnTx(ctx, tx, "hydrated_at")
	if err != nil {
		return err
	}
	if !hasHydratedAt {
		if _, err := tx.ExecContext(ctx, `ALTER TABLE sync_entity_state ADD COLUMN hydrated_at TEXT`); err != nil {
			return err
		}
	}
	pid := normalizeProfileID(profileID)
	_, err = tx.ExecContext(ctx, `
		INSERT OR IGNORE INTO sync_state(profile_id, updated_at)
		VALUES(?, ?)`, pid, nowStr)
	return err
}

func syncEntityStateHasColumnTx(ctx context.Context, tx *sql.Tx, colName string) (bool, error) {
	rows, err := tx.QueryContext(ctx, `PRAGMA table_info(sync_entity_state)`)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, colType string
		var notNull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err != nil {
			return false, err
		}
		if name == colName {
			return true, nil
		}
	}
	return false, rows.Err()
}
