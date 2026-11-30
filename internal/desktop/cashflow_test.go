package desktop

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

func TestDesktopForecastCashflowDemoAndRealModes(t *testing.T) {
	fixed := time.Date(2026, 11, 29, 9, 0, 0, 0, model.Shanghai)

	// Demo dataset returns deterministic 30d & 90d Safe-to-Spend projections.
	demoRT := &fakeRuntime{dataset: DatasetDemo, clock: func() time.Time { return fixed }}
	demoSvc := New(demoRT)
	demo30 := demoSvc.ForecastCashflow(30)
	if demo30.State != model.StateComplete || demo30.Data == nil || len(demo30.Data.Days) != 30 || demo30.Data.SafeToSpend.AmountMinor == nil {
		t.Fatalf("unexpected demo 30d forecast: %+v", demo30)
	}
	demo90 := demoSvc.ForecastCashflow(90)
	if demo90.State != model.StateComplete || demo90.Data == nil || len(demo90.Data.Days) != 90 {
		t.Fatalf("unexpected demo 90d forecast: %+v", demo90)
	}

	// Real dataset without balance anchors -> empty / unavailable with nil SafeToSpend.
	st, err := store.OpenStore(filepath.Join(t.TempDir(), "cashflow_real.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	realRT := &fakeRuntime{dataset: DatasetReal, store: st, clock: func() time.Time { return fixed }}
	realSvc := New(realRT)
	emptyEnv := realSvc.ForecastCashflow(30)
	if emptyEnv.State != model.StateEmpty || emptyEnv.Data == nil || emptyEnv.Data.SafeToSpend.AmountMinor != nil {
		t.Fatalf("expected empty real cashflow without anchors, got %+v", emptyEnv)
	}

	// Seed real balance snapshot + recurring schedule, re-query via desktop Service.
	if err := st.WithTx(context.Background(), func(tx *sql.Tx) error {
		if _, err := tx.Exec(`INSERT INTO ledger_accounts(account_id, name, account_type, currency, status) VALUES('acct_main', '主卡', 'bank', 'CNY', 'active')`); err != nil {
			return err
		}
		if _, err := tx.Exec(`INSERT INTO audit_events(audit_id,trace_id,actor_id,actor_type,entrypoint,action,permission_used,resource_refs,evidence_refs,event_hash,occurred_at) VALUES('aud_cf','tr_cf','owner','user','webview','cashflow.anchor','C','[]','[]','hash_aud_cf','2026-11-29T08:00:00+08:00')`); err != nil {
			return err
		}
		if err := store.InsertBalanceSnapshotTx(context.Background(), tx, store.BalanceSnapshotRecord{
			SnapshotID:        "abs_real_1",
			AccountID:         "acct_main",
			AsOf:              "2026-11-29T08:30:00+08:00",
			AsOfEpochMS:       fixed.Add(-30 * time.Minute).UnixMilli(),
			BalanceMinor:      1000000,
			Currency:          "CNY",
			SourceRef:         "manual:bank",
			StaleAfterSeconds: 86400,
			AuditID:           "aud_cf",
			CreatedAt:         "2026-11-29T08:30:00+08:00",
		}); err != nil {
			return err
		}
		return store.UpsertRecurringCashflowTx(context.Background(), tx, store.RecurringCashflowRecord{
			RecurringID: "rcf_real_rent",
			Kind:        "expense",
			Label:       "房租",
			AmountMinor: 300000,
			Currency:    "CNY",
			Cadence:     "monthly",
			AnchorDate:  "2026-12-04",
			Status:      "active",
			CreatedAt:   "2026-11-29T08:30:00+08:00",
			UpdatedAt:   "2026-11-29T08:30:00+08:00",
		})
	}); err != nil {
		t.Fatal(err)
	}

	realEnv := realSvc.ForecastCashflow(30)
	if realEnv.State != model.StateComplete || realEnv.Data == nil || realEnv.Data.SafeToSpend.AmountMinor == nil || *realEnv.Data.SafeToSpend.AmountMinor != 700000 {
		t.Fatalf("unexpected real forecast after seeding: %+v", realEnv)
	}
}
