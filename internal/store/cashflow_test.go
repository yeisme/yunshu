package store

import (
	"context"
	"database/sql"
	"strings"
	"testing"
)

func TestCashflowStoreSnapshotsRecurringAndPlan(t *testing.T) {
	ctx := context.Background()
	s := testStore(t)

	plan := queryPlan(t, s.db, `
		SELECT snapshot_id FROM account_balance_snapshot
		WHERE account_id = ? AND as_of_epoch_ms <= ?
		ORDER BY as_of_epoch_ms DESC, rowid DESC LIMIT 1`,
		"acct_bank", int64(1795914000000),
	)
	if !planHas(plan, "idx_balance_snapshot_account") || planHas(plan, "TEMP B-TREE") {
		t.Fatalf("unexpected query plan: %q", plan)
	}

	if err := s.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT INTO ledger_accounts(account_id, name, account_type, currency, status) VALUES('acct_bank', '招商储蓄卡', 'bank', 'CNY', 'active')`); err != nil {
			return err
		}
		insertAuditRowForFXTest(t, tx, "aud_abs_1")
		insertAuditRowForFXTest(t, tx, "aud_abs_2")
		if err := InsertBalanceSnapshotTx(ctx, tx, BalanceSnapshotRecord{
			SnapshotID:        "abs_1",
			AccountID:         "acct_bank",
			AsOf:              "2026-11-28T08:00:00+08:00",
			AsOfEpochMS:       1795824000000,
			BalanceMinor:      500000,
			Currency:          "CNY",
			SourceRef:         "manual:bank",
			StaleAfterSeconds: 86400,
			AuditID:           "aud_abs_1",
			CreatedAt:         "2026-11-28T08:00:00+08:00",
		}); err != nil {
			return err
		}
		if err := InsertBalanceSnapshotTx(ctx, tx, BalanceSnapshotRecord{
			SnapshotID:        "abs_2",
			AccountID:         "acct_bank",
			AsOf:              "2026-11-29T08:00:00+08:00",
			AsOfEpochMS:       1795910400000,
			BalanceMinor:      1000000,
			Currency:          "CNY",
			SourceRef:         "manual:bank",
			StaleAfterSeconds: 86400,
			AuditID:           "aud_abs_2",
			CreatedAt:         "2026-11-29T08:00:00+08:00",
		}); err != nil {
			return err
		}
		if err := UpsertRecurringCashflowTx(ctx, tx, RecurringCashflowRecord{
			RecurringID: "rcf_rent",
			Kind:        "expense",
			Label:       "房租",
			AmountMinor: 300000,
			Currency:    "CNY",
			Cadence:     "monthly",
			AnchorDate:  "2026-12-04",
			Status:      "active",
			CreatedAt:   "2026-11-29T08:00:00+08:00",
			UpdatedAt:   "2026-11-29T08:00:00+08:00",
		}); err != nil {
			return err
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	if err := s.WithReadTx(ctx, func(tx *sql.Tx) error {
		latest, err := LatestBalanceSnapshotsTx(ctx, tx, 1795914000000)
		if err != nil || len(latest) != 1 || latest[0].SnapshotID != "abs_2" {
			t.Fatalf("latest snapshots = %+v, err=%v", latest, err)
		}
		recurring, err := ListActiveRecurringCashflowsTx(ctx, tx)
		if err != nil || len(recurring) != 1 || recurring[0].RecurringID != "rcf_rent" {
			t.Fatalf("recurring = %+v, err=%v", recurring, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}

	if _, err := s.db.Exec(`UPDATE account_balance_snapshot SET balance_minor = 1 WHERE snapshot_id = 'abs_1'`); err == nil || !strings.Contains(err.Error(), "immutable") {
		t.Fatalf("expected immutable UPDATE failure, got %v", err)
	}
	if _, err := s.db.Exec(`DELETE FROM account_balance_snapshot WHERE snapshot_id = 'abs_1'`); err == nil || !strings.Contains(err.Error(), "immutable") {
		t.Fatalf("expected immutable DELETE failure, got %v", err)
	}

	// Verify changelog emission for account_balance_snapshot and recurring_cashflow (create -> update).
	if err := s.WithTx(ctx, func(tx *sql.Tx) error {
		if err := RecordBalanceSnapshotTx(ctx, tx, BalanceSnapshotRecord{
			SnapshotID:        "abs_auto_audit",
			AccountID:         "acct_bank",
			AsOf:              "2026-11-30T08:00:00+08:00",
			AsOfEpochMS:       1795996800000,
			BalanceMinor:      1200000,
			Currency:          "CNY",
			SourceRef:         "manual:bank",
			StaleAfterSeconds: 86400,
			CreatedAt:         "2026-11-30T08:00:00+08:00",
		}); err != nil {
			return err
		}
		return UpsertRecurringCashflowTx(ctx, tx, RecurringCashflowRecord{
			RecurringID: "rcf_rent",
			Kind:        "expense",
			Label:       "房租（涨价后）",
			AmountMinor: 320000,
			Currency:    "CNY",
			Cadence:     "monthly",
			AnchorDate:  "2026-12-04",
			Status:      "active",
			CreatedAt:   "2026-11-29T08:00:00+08:00",
			UpdatedAt:   "2026-11-30T09:00:00+08:00",
		})
	}); err != nil {
		t.Fatalf("second cashflow tx: %v", err)
	}

	var absCount int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM changelog WHERE entity_type = 'account_balance_snapshot' AND op = 'create' AND revision = 1`).Scan(&absCount); err != nil || absCount != 3 {
		t.Fatalf("expected 3 account_balance_snapshot changelog rows, got %d (err=%v)", absCount, err)
	}

	rows, err := s.db.Query(`SELECT op, revision FROM changelog WHERE entity_type = 'recurring_cashflow' AND entity_id = 'rcf_rent' ORDER BY seq ASC`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var ops []string
	var revs []int
	for rows.Next() {
		var op string
		var rev int
		if err := rows.Scan(&op, &rev); err != nil {
			t.Fatal(err)
		}
		ops = append(ops, op)
		revs = append(revs, rev)
	}
	if len(ops) != 2 || ops[0] != "create" || revs[0] != 1 || ops[1] != "update" || revs[1] != 2 {
		t.Fatalf("unexpected recurring_cashflow changelog ops=%v revs=%v", ops, revs)
	}
}
