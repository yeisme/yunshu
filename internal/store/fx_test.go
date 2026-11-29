package store

import (
	"context"
	"database/sql"
	"strings"
	"testing"

	"yunshu/internal/model"
)

func insertAuditRowForFXTest(t *testing.T, tx *sql.Tx, auditID string) {
	t.Helper()
	_, err := tx.Exec(`INSERT INTO audit_events(audit_id,trace_id,actor_id,actor_type,entrypoint,action,permission_used,resource_refs,evidence_refs,event_hash,occurred_at) VALUES(?,'tr_fx','owner','user','cli','fx.snapshot_record','C','[]','[]',?, '2026-11-29T10:00:00+08:00')`,
		auditID, "hash_"+auditID)
	if err != nil {
		t.Fatal(err)
	}
}

func TestFXSnapshotStoreImmutabilityConstraintsAndLookupPlan(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)

	// Verify idx_fx_lookup is used without TEMP B-TREE for snapshot point-in-time lookup.
	plan := queryPlan(t, s.db, `
		SELECT snapshot_id FROM fx_rate_snapshot
		WHERE base_currency = ? AND quote_currency = ? AND rate_timestamp_epoch_ms <= ?
		ORDER BY rate_timestamp_epoch_ms DESC, rowid DESC LIMIT 1`,
		"USD", "CNY", int64(1764384000000),
	)
	if !planHas(plan, "idx_fx_lookup") || planHas(plan, "TEMP B-TREE") {
		t.Fatalf("unexpected query plan for idx_fx_lookup: %q", plan)
	}

	// Insert two USD->CNY snapshots using different RFC3339 offsets (+08:00 vs Z)
	// and verify chronological lookup selects the latest <= conversion_as_of.
	if err := s.WithTx(ctx, func(tx *sql.Tx) error {
		insertAuditRowForFXTest(t, tx, "aud_fx_1")
		insertAuditRowForFXTest(t, tx, "aud_fx_2")

		// 2026-11-29T08:00:00+08:00 == 2026-11-29T00:00:00Z
		if err := InsertFXSnapshotTx(ctx, tx, model.FXRateSnapshot{
			SnapshotID:           "fx_001",
			BaseCurrency:         "USD",
			QuoteCurrency:        "CNY",
			RateNum:              71000,
			RateDen:              10000,
			RateRef:              "boc:2026-11-29T08:00",
			RateTimestamp:        "2026-11-29T08:00:00+08:00",
			RateTimestampEpochMS: 1795910400000,
			StaleAfterSeconds:    86400,
			RoundingMode:         "half_away_from_zero",
			ConfirmedBy:          "owner",
			AuditID:              "aud_fx_1",
			CreatedAt:            "2026-11-29T08:05:00+08:00",
		}); err != nil {
			return err
		}

		// 2026-11-29T01:00:00Z == 2026-11-29T09:00:00+08:00 (1 hour later)
		return InsertFXSnapshotTx(ctx, tx, model.FXRateSnapshot{
			SnapshotID:           "fx_002",
			BaseCurrency:         "USD",
			QuoteCurrency:        "CNY",
			RateNum:              71234,
			RateDen:              10000,
			RateRef:              "boc:2026-11-29T09:00",
			RateTimestamp:        "2026-11-29T01:00:00Z",
			RateTimestampEpochMS: 1795914000000,
			StaleAfterSeconds:    86400,
			RoundingMode:         "half_away_from_zero",
			ConfirmedBy:          "owner",
			AuditID:              "aud_fx_2",
			CreatedAt:            "2026-11-29T09:05:00+08:00",
		})
	}); err != nil {
		t.Fatal(err)
	}

	if err := s.WithReadTx(ctx, func(tx *sql.Tx) error {
		// At 08:30+08:00 (1795912200000), only fx_001 qualifies.
		early, err := FindLatestFXSnapshotTx(ctx, tx, "USD", "CNY", 1795912200000)
		if err != nil || early == nil || early.SnapshotID != "fx_001" {
			t.Fatalf("early lookup = %+v, err=%v", early, err)
		}
		// At 09:30+08:00 (1795915800000), fx_002 wins.
		latest, err := FindLatestFXSnapshotTx(ctx, tx, "USD", "CNY", 1795915800000)
		if err != nil || latest == nil || latest.SnapshotID != "fx_002" {
			t.Fatalf("latest lookup = %+v, err=%v", latest, err)
		}
		// Inverse CNY->USD must return nil (never inverted).
		inverse, err := FindLatestFXSnapshotTx(ctx, tx, "CNY", "USD", 1795915800000)
		if err != nil || inverse != nil {
			t.Fatalf("inverse lookup must be nil, got %+v, err=%v", inverse, err)
		}
		list, err := ListFXSnapshotsTx(ctx, tx, "USD", "CNY")
		if err != nil || len(list) != 2 || list[0].SnapshotID != "fx_002" {
			t.Fatalf("list snapshots = %+v, err=%v", list, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// Immutability triggers must block both UPDATE and DELETE.
	if _, err := s.db.Exec(`UPDATE fx_rate_snapshot SET rate_num = 99999 WHERE snapshot_id = 'fx_001'`); err == nil || !strings.Contains(err.Error(), "immutable") {
		t.Fatalf("expected immutable trigger error on UPDATE, got %v", err)
	}
	if _, err := s.db.Exec(`DELETE FROM fx_rate_snapshot WHERE snapshot_id = 'fx_001'`); err == nil || !strings.Contains(err.Error(), "immutable") {
		t.Fatalf("expected immutable trigger error on DELETE, got %v", err)
	}

	// Schema CHECK constraints reject same-currency, non-positive rate, and non-positive stale_after_seconds.
	if err := s.WithTx(ctx, func(tx *sql.Tx) error {
		insertAuditRowForFXTest(t, tx, "aud_fx_bad")
		return InsertFXSnapshotTx(ctx, tx, model.FXRateSnapshot{
			SnapshotID:           "fx_bad_same",
			BaseCurrency:         "CNY",
			QuoteCurrency:        "CNY",
			RateNum:              1,
			RateDen:              1,
			RateRef:              "bad",
			RateTimestamp:        "2026-11-29T08:00:00+08:00",
			RateTimestampEpochMS: 1795910400000,
			StaleAfterSeconds:    60,
			RoundingMode:         "half_away_from_zero",
			ConfirmedBy:          "owner",
			AuditID:              "aud_fx_bad",
			CreatedAt:            "2026-11-29T08:00:00+08:00",
		})
	}); err == nil {
		t.Fatal("expected CHECK failure for base_currency == quote_currency")
	}
}
