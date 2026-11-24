package store

import (
	"context"
	"database/sql"
	"strings"
	"testing"
	"time"
)

func TestStoreMigrateIdempotentAndSchema(t *testing.T) {
	ctx := context.Background()
	st, err := Open(":memory:")
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer st.Close()

	// Second Migrate must be a safe no-op.
	if err := st.Migrate(ctx); err != nil {
		t.Fatalf("second Migrate failed: %v", err)
	}

	ver, err := st.SchemaVersion(ctx)
	if err != nil || ver != 1 {
		t.Fatalf("expected schema_version=1, got %d (err=%v)", ver, err)
	}

	var fk int
	if err := st.DB().QueryRowContext(ctx, `PRAGMA foreign_keys`).Scan(&fk); err != nil || fk != 1 {
		t.Fatalf("expected PRAGMA foreign_keys=1, got %d (err=%v)", fk, err)
	}

	var integrity string
	if err := st.DB().QueryRowContext(ctx, `PRAGMA integrity_check`).Scan(&integrity); err != nil || integrity != "ok" {
		t.Fatalf("expected integrity_check=ok, got %q (err=%v)", integrity, err)
	}

	requiredTables := []string{
		"schema_migrations",
		"app_user",
		"device",
		"session",
		"email_token",
		"login_attempt",
		"user_sync_state",
		"sync_entity",
		"change_log",
		"sync_idempotency",
		"audit_events",
	}
	for _, tbl := range requiredTables {
		var name string
		err := st.DB().QueryRowContext(ctx, `SELECT name FROM sqlite_master WHERE type='table' AND name=?`, tbl).Scan(&name)
		if err != nil {
			t.Fatalf("required table %q missing: %v", tbl, err)
		}
	}
}

func TestStoreNoPhysicalDeleteTriggers(t *testing.T) {
	ctx := context.Background()
	st, err := Open(":memory:")
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer st.Close()

	now := FormatTime(time.Date(2026, 11, 24, 10, 0, 0, 0, time.UTC))
	pwHash := strings.Repeat("x", 60)
	h1 := SHA256String("tok1")
	h2 := SHA256String("tok2")

	err = st.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO app_user (user_id, email, password_hash, wrapped_data_key, kdf_params_json, status, password_changed_at, created_at, updated_at)
			VALUES ('usr_1', 'a@example.com', ?, 'wdk', '{}', 'active', ?, ?, ?)
		`, pwHash, now, now, now); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO device (device_id, user_id, name, platform, status, last_seen_at, created_at)
			VALUES ('dev_1', 'usr_1', 'Mac mini', 'macos', 'active', ?, ?)
		`, now, now); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO session (session_id, user_id, device_id, access_token_hash, refresh_token_hash, access_expires_at, refresh_expires_at, status, created_at, last_used_at)
			VALUES ('ses_1', 'usr_1', 'dev_1', ?, ?, ?, ?, 'active', ?, ?)
		`, h1, h2, now, now, now, now); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO sync_entity (user_id, entity_type, entity_id, revision, status, ciphertext, nonce, key_version, last_seq, last_device_id, updated_at)
			VALUES ('usr_1', 'ledger_entry', 'led_1', 1, 'active', 'cipher', 'n', 1, 1, 'dev_1', ?)
		`, now); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO change_log (change_id, user_id, seq, device_id, entity_type, entity_id, op, revision, status, ciphertext, nonce, key_version, idempotency_key, created_at)
			VALUES ('chg_1', 'usr_1', 1, 'dev_1', 'ledger_entry', 'led_1', 'create', 1, 'active', 'cipher', 'n', 1, 'idem-key-00000001', ?)
		`, now); err != nil {
			return err
		}
		_, err := AppendAuditTx(ctx, tx, AuditInput{
			UserID:       "usr_1",
			DeviceID:     "dev_1",
			ActorType:    "device",
			ActorID:      "dev_1",
			Action:       "sync.push",
			ResourceRefs: []string{"ledger_entry:led_1"},
			OccurredAt:   time.Date(2026, 11, 24, 10, 0, 0, 0, time.UTC),
		})
		return err
	})
	if err != nil {
		t.Fatalf("seed failed: %v", err)
	}

	forbiddenStatements := []string{
		`DELETE FROM sync_entity WHERE entity_id = 'led_1'`,
		`DELETE FROM change_log WHERE change_id = 'chg_1'`,
		`UPDATE change_log SET ciphertext = 'tampered' WHERE change_id = 'chg_1'`,
		`DELETE FROM audit_events`,
		`UPDATE audit_events SET action = 'tampered'`,
		`DELETE FROM session WHERE session_id = 'ses_1'`,
		`DELETE FROM device WHERE device_id = 'dev_1'`,
		`DELETE FROM app_user WHERE user_id = 'usr_1'`,
	}
	for _, stmt := range forbiddenStatements {
		if _, err := st.DB().ExecContext(ctx, stmt); err == nil {
			t.Fatalf("expected trigger abort for %q, but succeeded", stmt)
		}
	}
}

func TestStoreAuditChainIntegrityAndRollback(t *testing.T) {
	ctx := context.Background()
	st, err := Open(":memory:")
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer st.Close()

	t0 := time.Date(2026, 11, 24, 10, 0, 0, 0, time.UTC)
	for i := 0; i < 3; i++ {
		err := st.WithTx(ctx, func(tx *sql.Tx) error {
			_, err := AppendAuditTx(ctx, tx, AuditInput{
				ActorType:    "system",
				ActorID:      "test",
				Action:       "test.event",
				ResourceRefs: []string{"res_1"},
				OccurredAt:   t0.Add(time.Duration(i) * time.Second),
			})
			return err
		})
		if err != nil {
			t.Fatalf("AppendAuditTx %d failed: %v", i, err)
		}
	}

	// Simulate an errored transaction and confirm rollback leaves audit count unchanged.
	_ = st.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := AppendAuditTx(ctx, tx, AuditInput{
			ActorType:  "system",
			ActorID:    "test",
			Action:     "test.rollback",
			OccurredAt: t0.Add(10 * time.Second),
		}); err != nil {
			return err
		}
		return sql.ErrTxDone
	})

	count, err := st.VerifyAuditChain(ctx)
	if err != nil {
		t.Fatalf("VerifyAuditChain failed: %v", err)
	}
	if count != 3 {
		t.Fatalf("expected 3 verified audit events, got %d", count)
	}
}
