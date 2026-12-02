package store

import (
	"database/sql"
	"testing"
)

func rejectsSQL(t *testing.T, db *sql.DB, q string, args ...any) {
	t.Helper()
	if _, err := db.Exec(q, args...); err == nil {
		t.Fatalf("constraint accepted: %s %v", q, args)
	}
}

func TestV2EntityConstraints(t *testing.T) {
	db := testStore(t).db
	execSQL(t, db, `INSERT INTO ledger_sources VALUES('s','fixture','csv',NULL,NULL,NULL,'active');
 INSERT INTO ledger_accounts(account_id,name,account_type,institution,currency,status,source_id) VALUES('acct_fixture','fixture','cash',NULL,'CNY','active','s')`)
	t.Run("goals", func(t *testing.T) {
		const q = `INSERT INTO goals(goal_id,name,currency,target_date,funds_needed_by,priority_rank,status) VALUES(?,'fixture','CNY','2027-01-01','2026-12-01',3,?)`
		for _, status := range []string{"draft", "paused", "achieved", "converted", "cancelled", "active"} {
			execSQL(t, db, q, "goal_"+status, status)
		}
		execSQL(t, db, q, "goal_achieved2", "achieved")
		rejectsSQL(t, db, q, "goal_overdue", "overdue")
		execSQL(t, db, `UPDATE goals SET status='achieved' WHERE goal_id='goal_active'`)
		execSQL(t, db, q, "goal_overdue", "overdue")
	})
	t.Run("subscriptions", func(t *testing.T) {
		execSQL(t, db, `INSERT INTO subscriptions(subscription_id,source_id,merchant_name,currency,billing_period,lifecycle_status) VALUES('sub_test','s','test','CNY','unknown','suspected_stopped')`)
		var blank bool
		if err := db.QueryRow(`SELECT plan_name IS NULL AND price_minor IS NULL AND account_id IS NULL FROM subscriptions`).Scan(&blank); err != nil || !blank {
			t.Fatalf("null fields: %v %v", blank, err)
		}
		rejectsSQL(t, db, `UPDATE subscriptions SET lifecycle_status='paused'`)
		rejectsSQL(t, db, `UPDATE subscriptions SET lifecycle_status='cancelled_pending'`)
	})
	t.Run("event_cases", func(t *testing.T) {
		const q = `INSERT INTO event_cases(case_id,kind,severity,status,resource_refs,dedupe_key,detected_at) VALUES(?,'duplicate','attention',?,'["led_test"]','fingerprint','2026-11-20')`
		execSQL(t, db, q, "case_watch", "observing")
		rejectsSQL(t, db, q, "case_duplicate", "open")
		execSQL(t, db, `UPDATE event_cases SET status='open'`)
		rejectsSQL(t, db, `UPDATE event_cases SET severity='warning'`)
		execSQL(t, db, `UPDATE event_cases SET status='archived'`)
		execSQL(t, db, q, "case_new", "detected")
	})
	t.Run("health_readings", func(t *testing.T) {
		const q = `INSERT INTO health_readings(reading_id,source_id,metric,observed_at,unit,quality,status) VALUES(?,'s',?,'2026-11-20T11:00:00+08:00','minutes','invalid','excluded')`
		execSQL(t, db, q, "rd_duration", "sleep_duration")
		execSQL(t, db, q, "rd_start", "sleep_start")
		rejectsSQL(t, db, q, "rd_sleep", "sleep")
		var n int
		if err := db.QueryRow(`SELECT count(*) FROM health_readings WHERE value_decimal IS NULL`).Scan(&n); err != nil || n != 2 {
			t.Fatalf("null values=%d: %v", n, err)
		}
	})
	t.Run("assets_liabilities", func(t *testing.T) {
		const a = `INSERT INTO assets(asset_id,asset_type,account_id,currency,valuation_status) VALUES(?,'cash','acct_fixture','CNY','unavailable')`
		execSQL(t, db, a, "ast_fixture")
		rejectsSQL(t, db, a, "asset_old")
		const l = `INSERT INTO liabilities(liability_id,liability_type,billed_minor,unbilled_known,repayment,currency,link_status) VALUES(?,'credit_card',1800,0,'{"method":"manual"}','CNY','unlinked')`
		execSQL(t, db, l, "lia_fixture")
		rejectsSQL(t, db, l, "liab_old")
		rejectsSQL(t, db, `UPDATE liabilities SET unbilled_minor=0`)
		execSQL(t, db, `UPDATE liabilities SET unbilled_known=1, unbilled_minor=0`)
	})
	t.Run("audit_events", func(t *testing.T) {
		const q = `INSERT INTO audit_events(audit_id,trace_id,actor_id,actor_type,entrypoint,action,permission_used,resource_refs,evidence_refs,expected_revision,before_hash,after_hash,event_hash,occurred_at) VALUES(?,'trace','actor',?,'native','change','C','[]','[]',1,'a','b',?,'2026-11-20')`
		for _, actor := range []string{"user", "agent", "scheduler", "system", "rule"} {
			execSQL(t, db, q, "aud_"+actor, actor, actor)
		}
		rejectsSQL(t, db, q, "aud_other", "other", "other")
		rejectsSQL(t, db, `DELETE FROM audit_events`)
		rejectsSQL(t, db, `UPDATE audit_events SET actor_id='changed'`)
	})
}

func TestCSVStableSourceReplayAndCrossSourceCandidate(t *testing.T) {
	s := testStore(t)
	i := NewImporter(s)
	const header = "date,amount,merchant,note,status,external_ref\n"
	i.ConfigureSource("src_a")
	first, err := i.PreviewCSV(header + "2026-11-20,88.00,ＡＣＭＥ,original,confirmed,txn-1\n")
	if err != nil {
		t.Fatal(err)
	}
	r, err := i.CommitImport(first)
	if err != nil || r.Imported != 1 {
		t.Fatalf("import first=%+v: %v", r, err)
	}
	replay, err := i.PreviewCSV(header + "2026-11-20,88.00,acme,new export,confirmed,txn-1\n")
	if err != nil {
		t.Fatal(err)
	}
	r, err = i.CommitImport(replay)
	if err != nil || r.Imported != 0 || r.Duplicates != 1 {
		t.Fatalf("hard replay=%+v: %v", r, err)
	}
	i.ConfigureSource("src_b")
	other, err := i.PreviewCSV(header + "2026-11-20,88.00,acme,another source,confirmed,txn-1\n")
	if err != nil {
		t.Fatal(err)
	}
	if e := other.Drafts[0].Entry; e.Status != "pending" || e.PendingReason == nil || *e.PendingReason != "duplicate_candidate" {
		t.Fatalf("candidate preview=%+v", e)
	}
	r, err = i.CommitImport(other)
	if err != nil || r.Imported != 1 {
		t.Fatalf("cross source=%+v: %v", r, err)
	}
	rows, err := s.Entries()
	if err != nil || len(rows) != 2 {
		t.Fatalf("entries=%v: %v", rows, err)
	}
	if rows[0].MatchFingerprint != rows[1].MatchFingerprint || rows[0].SourceID == rows[1].SourceID {
		t.Fatalf("candidate rows=%+v", rows)
	}
	var pending int
	if err := s.db.QueryRow(`SELECT count(*) FROM ledger_entries WHERE status='pending' AND pending_reason='duplicate_candidate' AND confirmed_at IS NULL`).Scan(&pending); err != nil || pending != 1 {
		t.Fatalf("pending=%d: %v", pending, err)
	}
	// Direct SQL proves the composite constraint exists independently of importer logic.
	id := rows[0].EntryID
	rejectsSQL(t, s.db, `UPDATE ledger_entries SET source_id=(SELECT source_id FROM ledger_entries WHERE entry_id<>?) WHERE entry_id=?`, id, id)
	t.Log("SOURCE_REF_REPLAY_OK CROSS_SOURCE_DUPLICATE_CANDIDATE_OK")
}
