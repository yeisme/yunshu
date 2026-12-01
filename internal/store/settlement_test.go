package store

import (
	"context"
	"database/sql"
	"testing"
	"time"

	"yunshu/internal/model"
)

func seedEntryForSettlementTest(t *testing.T, s *Store, entryID, currency string, amount int64) {
	t.Helper()
	err := s.WithTx(context.Background(), func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT OR IGNORE INTO ledger_sources(source_id,name,source_type,status) VALUES('src_stl','手动','manual','active')`); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT OR IGNORE INTO ledger_accounts(account_id,name,account_type,currency,status,source_id) VALUES('acct_usd','USD卡','card','USD','active','src_stl')`); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT OR IGNORE INTO lineage_records(lineage_id,source_id,content_hash,locator,imported_at,raw_row) VALUES('lin_stl','src_stl','h1','loc1','2026-11-20T10:00:00+08:00','{}')`); err != nil {
			return err
		}
		if _, err := tx.Exec(`
			INSERT INTO ledger_entries(
				entry_id,occurred_at,occurred_at_epoch_ms,business_date,amount_minor,currency,
				direction,account_id,status,confirmed_at,dedupe_key,lineage_id,source_id,match_fingerprint
			) VALUES(?, '2026-11-20T10:00:00+08:00', 1795140000000, '2026-11-20', ?, ?, 'expense', 'acct_usd', 'confirmed', '2026-11-20T10:01:00+08:00', ?, 'lin_stl', 'src_stl', ?)`,
			entryID, amount, currency, "ded_"+entryID, "fp_"+entryID,
		); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO ledger_entry_metadata(entry_id,revision,source_refs) VALUES(?,1,'["src_stl"]')`, entryID); err != nil {
			return err
		}
		_, err := tx.Exec(`INSERT OR IGNORE INTO audit_events(audit_id,trace_id,actor_id,actor_type,entrypoint,action,permission_used,resource_refs,evidence_refs,event_hash,occurred_at) VALUES('aud_stl_1','tr1','user1','user','native','entry.settlement_record','C','["led_usd_1"]','["lin_stl"]','eh1','2026-11-20T10:02:00+08:00')`)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestEntrySettlementTriggersAndEntriesJoin(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)
	seedEntryForSettlementTest(t, s, "led_usd_1", "USD", 9900)

	rateRef := "cmb:visa-9900"
	sourceRef := "bill-202611"
	stl1 := model.EntrySettlement{
		SettlementID:          "stl_1",
		EntryID:               "led_usd_1",
		SettlementCurrency:    "CNY",
		SettlementAmountMinor: 71824,
		SettlementMode:        "actual_billed",
		SettlementDate:        "2026-11-20",
		EffectiveRateNum:      17956,
		EffectiveRateDen:      2475,
		RateRef:               &rateRef,
		SourceRef:             &sourceRef,
		AuditID:               "aud_stl_1",
		CreatedAt:             "2026-11-20T10:02:00+08:00",
	}

	if err := s.WithTx(ctx, func(tx *sql.Tx) error {
		prev, err := InsertEntrySettlementTx(ctx, tx, stl1)
		if err != nil || prev != nil {
			t.Fatalf("first insert prev=%+v err=%v", prev, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// Verify Store.Entries() and Store.Dataset() project active settlement in one query.
	rows, err := s.Entries()
	if err != nil || len(rows) != 1 {
		t.Fatalf("Entries() = %+v, err=%v", rows, err)
	}
	if rows[0].SettlementCurrency == nil || *rows[0].SettlementCurrency != "CNY" ||
		rows[0].SettlementAmountMinor == nil || *rows[0].SettlementAmountMinor != 71824 ||
		rows[0].EffectiveRateNum == nil || *rows[0].EffectiveRateNum != 17956 ||
		rows[0].EffectiveRateDen == nil || *rows[0].EffectiveRateDen != 2475 {
		t.Fatalf("Entries() missing active settlement fields: %+v", rows[0])
	}
	ds, err := s.Dataset(time.Date(2026, 11, 25, 12, 0, 0, 0, model.Shanghai))
	if err != nil {
		t.Fatal(err)
	}
	mtd := ds.MonthSpend()
	if mtd.TotalMinor == nil || *mtd.TotalMinor != 71824 {
		t.Fatalf("Dataset.MonthSpend() with settled USD = %+v, want 71824", mtd)
	}

	// Supersede stl_1 with stl_2 cleanly.
	stl2 := stl1
	stl2.SettlementID = "stl_2"
	stl2.SettlementAmountMinor = 72000
	stl2.EffectiveRateNum = 80
	stl2.EffectiveRateDen = 11
	stl2.CreatedAt = "2026-11-21T09:00:00+08:00"
	if err := s.WithTx(ctx, func(tx *sql.Tx) error {
		prev, err := InsertEntrySettlementTx(ctx, tx, stl2)
		if err != nil {
			return err
		}
		if prev == nil || prev.SettlementID != "stl_1" || prev.SupersededBy == nil || *prev.SupersededBy != "stl_2" {
			t.Fatalf("unexpected superseded prev: %+v", prev)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	// Verify immutability triggers: DELETE forbidden, arbitrary UPDATE forbidden, double-supersede forbidden.
	if _, err := s.db.Exec(`DELETE FROM entry_settlement WHERE settlement_id = 'stl_1'`); err == nil {
		t.Fatal("expected DELETE on entry_settlement to be rejected by trigger")
	}
	if _, err := s.db.Exec(`UPDATE entry_settlement SET settlement_amount_minor = 1 WHERE settlement_id = 'stl_2'`); err == nil {
		t.Fatal("expected UPDATE of settlement_amount_minor to be rejected by trigger")
	}
	if _, err := s.db.Exec(`UPDATE entry_settlement SET superseded_at = '2026-11-22T00:00:00Z', superseded_by = 'stl_2' WHERE settlement_id = 'stl_1'`); err == nil {
		t.Fatal("expected second supersede on already-superseded row to be rejected by trigger")
	}
	if _, err := s.db.Exec(`INSERT INTO entry_settlement(settlement_id,entry_id,settlement_currency,settlement_amount_minor,settlement_mode,settlement_date,effective_rate_num,effective_rate_den,audit_id,created_at) VALUES('stl_dup','led_usd_1','CNY',100,'actual_billed','2026-11-21',1,1,'aud_stl_1','2026-11-21T10:00:00+08:00')`); err == nil {
		t.Fatal("expected duplicate active settlement for (entry_id, settlement_currency) to fail unique index")
	}

	if err := s.WithReadTx(ctx, func(tx *sql.Tx) error {
		history, err := ListEntrySettlementsTx(ctx, tx, "led_usd_1")
		if err != nil {
			return err
		}
		if len(history) != 2 || history[0].SettlementID != "stl_2" || history[1].SettlementID != "stl_1" {
			t.Fatalf("history = %+v", history)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}
