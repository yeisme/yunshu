package store

import (
	"context"
	"database/sql"
	"strings"
	"testing"
)

func seedReimbursementTestFixtures(t *testing.T, tx *sql.Tx) {
	t.Helper()
	insertAuditRowForFXTest(t, tx, "aud_reimb_add")
	insertAuditRowForFXTest(t, tx, "aud_reimb_rm")
	insertAuditRowForFXTest(t, tx, "aud_reimb_settle")
	if _, err := tx.Exec(`INSERT INTO ledger_sources(source_id,name,source_type,status) VALUES('src_reimb','手动','manual','active')`); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(`INSERT INTO ledger_accounts(account_id,name,account_type,currency,status) VALUES('acct_reimb','招行卡','bank','CNY','active')`); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(`INSERT INTO lineage_records(lineage_id,source_id,content_hash,locator,raw_label,imported_at,raw_row,immutable) VALUES('lin_reimb_1','src_reimb','hash_1','row:1','高铁','2026-11-28','["manual"]',1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(`INSERT INTO lineage_records(lineage_id,source_id,content_hash,locator,raw_label,imported_at,raw_row,immutable) VALUES('lin_reimb_2','src_reimb','hash_2','row:2','公司报销款','2026-11-29','["manual"]',1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(`INSERT INTO ledger_entries(entry_id,occurred_at,occurred_at_epoch_ms,business_date,amount_minor,currency,direction,account_id,status,confirmed_at,dedupe_key,lineage_id,source_id,match_fingerprint) VALUES('led_exp_1','2026-11-28T09:00:00+08:00',1795827600000,'2026-11-28',55300,'CNY','expense','acct_reimb','confirmed','2026-11-28T09:01:00+08:00','ded_exp_1','lin_reimb_1','src_reimb','fp_exp_1')`); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(`INSERT INTO ledger_entries(entry_id,occurred_at,occurred_at_epoch_ms,business_date,amount_minor,currency,direction,account_id,status,confirmed_at,dedupe_key,lineage_id,source_id,match_fingerprint) VALUES('led_inc_1','2026-11-29T11:00:00+08:00',1795921200000,'2026-11-29',55300,'CNY','income','acct_reimb','confirmed','2026-11-29T11:01:00+08:00','ded_inc_1','lin_reimb_2','src_reimb','fp_inc_1')`); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(`INSERT INTO reimbursement_claim(claim_id,title,counterparty,currency,status,revision,created_at,updated_at) VALUES('rc_test_1','北京出差','Acme Corp','CNY','submitted',1,'2026-11-28T10:00:00+08:00','2026-11-28T10:00:00+08:00')`); err != nil {
		t.Fatal(err)
	}
}

func TestReimbursementStoreTombstoneAndImmutabilityTriggers(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)

	if err := s.WithTx(ctx, func(tx *sql.Tx) error {
		seedReimbursementTestFixtures(t, tx)
		if _, err := tx.Exec(`INSERT INTO reimbursement_claim_item(claim_id,entry_id,claimed_minor,added_at,audit_id) VALUES('rc_test_1','led_exp_1',55300,'2026-11-28T10:01:00+08:00','aud_reimb_add')`); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO reimbursement_settlement(settlement_id,claim_id,entry_id,settled_minor,settled_on,audit_id,created_at) VALUES('rs_test_1','rc_test_1','led_inc_1',30000,'2026-11-29','aud_reimb_settle','2026-11-29T11:05:00+08:00')`); err != nil {
			return err
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	assertV10ReimbursementPlan(t, s.db)

	// Physical DELETE and illegal updates must abort via triggers.
	if _, err := s.db.Exec(`DELETE FROM reimbursement_claim_item WHERE claim_id='rc_test_1'`); err == nil || !strings.Contains(err.Error(), "append-only") {
		t.Fatalf("expected append-only delete abort on item, got %v", err)
	}
	if _, err := s.db.Exec(`UPDATE reimbursement_claim_item SET claimed_minor=100 WHERE claim_id='rc_test_1'`); err == nil || !strings.Contains(err.Error(), "tombstone") {
		t.Fatalf("expected tombstone-only abort on amount mutation, got %v", err)
	}
	// One-time valid tombstone succeeds, second update fails.
	if _, err := s.db.Exec(`UPDATE reimbursement_claim_item SET removed_at='2026-11-28T12:00:00+08:00', removed_audit_id='aud_reimb_rm' WHERE claim_id='rc_test_1' AND entry_id='led_exp_1'`); err != nil {
		t.Fatalf("valid tombstone update failed: %v", err)
	}
	if _, err := s.db.Exec(`UPDATE reimbursement_claim_item SET removed_at='2026-11-28T12:05:00+08:00', removed_audit_id='aud_reimb_rm' WHERE claim_id='rc_test_1' AND entry_id='led_exp_1'`); err == nil || !strings.Contains(err.Error(), "tombstone") {
		t.Fatalf("expected second tombstone update abort, got %v", err)
	}

	// Settlements reject both UPDATE and DELETE.
	if _, err := s.db.Exec(`UPDATE reimbursement_settlement SET settled_minor=999 WHERE settlement_id='rs_test_1'`); err == nil || !strings.Contains(err.Error(), "immutable") {
		t.Fatalf("expected settlement update abort, got %v", err)
	}
	if _, err := s.db.Exec(`DELETE FROM reimbursement_settlement WHERE settlement_id='rs_test_1'`); err == nil || !strings.Contains(err.Error(), "immutable") {
		t.Fatalf("expected settlement delete abort, got %v", err)
	}
}
