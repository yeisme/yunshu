package main

import (
	"encoding/json"
	"testing"
	"time"

	"yunshu/internal/model"
)

func TestLedgerRolloutSameSQLiteSnapshot(t *testing.T) {
	for _, scenario := range []struct{ name, state, currency string }{
		{"empty", model.StateEmpty, ""},
		{"covered_zero", model.StateComplete, ""},
		{"partial", model.StatePartial, "CNY"},
		{"mixed_currency", model.StateError, "USD"},
		{"read_error", model.StateError, ""},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			s := testStore(t)
			installTestStore(t, s)
			if scenario.name == "covered_zero" {
				importCSV(t, s, "date,amount,merchant\n2026-11-01,9.00,start\n2026-11-21,7.00,end\n")
			}
			if scenario.currency != "" {
				importCSV(t, s, "date,amount,merchant,status,currency\n2026-11-02,10.00,confirmed,confirmed,"+scenario.currency+"\n2026-11-02,-2.00,refund,confirmed,CNY\n2026-11-02,7.00,pending,,CNY\n")
			}
			if scenario.name == "read_error" {
				if err := s.Close(); err != nil {
					t.Fatal(err)
				}
			}
			l := envelopeLedger{}
			clockCalls := 0
			realClock = func() time.Time { clockCalls++; return testAsOf.Add(time.Duration(clockCalls-1) * time.Second) }
			read := func(flag string) []any {
				t.Setenv("YUNSHU_LEGACY_LEDGER", flag)
				clockCalls = 0
				today := l.Today()
				if clockCalls != 1 || today.AsOf != testAsOf.Format(time.RFC3339) || today.State != scenario.state {
					t.Fatalf("flag=%q: clock=%d today=%+v", flag, clockCalls, today)
				}
				return []any{today, l.MonthSpend(), l.MonthlyTrend(), l.Compare(), l.DailyExpense(), l.WeeklyExpense(), l.CategoryBreakdown(), l.PendingQueue(), l.Entries("", "", "all", 10)}
			}
			// No writers are active, so both sets of reads see identical contents.
			legacy, shared := read("1"), read("")
			for i := range shared {
				if old, now := rolloutWire(t, legacy[i]), rolloutWire(t, shared[i]); old != now {
					t.Fatalf("intent %d differs:\nlegacy: %s\nshared: %s", i, old, now)
				}
			}
			t.Logf("SAME_SNAPSHOT_EQUAL case=%s state=%s intents=%d except=request_id", scenario.name, scenario.state, len(shared))
		})
	}
}

func rolloutWire(t *testing.T, value any) string {
	t.Helper()
	wire, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(wire, &fields); err != nil {
		t.Fatal(err)
	}
	if len(fields["request_id"]) < len(`"req_"`) {
		t.Fatal("request_id missing")
	}
	delete(fields, "request_id")
	wire, err = json.Marshal(fields)
	if err != nil {
		t.Fatal(err)
	}
	return string(wire)
}
