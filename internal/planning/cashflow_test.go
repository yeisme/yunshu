package planning

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

type cashflowFixture struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	Query       CashflowQuery  `json:"query"`
	Source      CashflowSource `json:"source"`
	Expected    struct {
		EnvelopeState    string  `json:"envelope_state"`
		SafeState        string  `json:"safe_state"`
		SafeAmountMinor  *int64  `json:"safe_amount_minor"`
		Until            *string `json:"until"`
		LowestOn         *string `json:"lowest_on"`
		ClosingLastMinor *int64  `json:"closing_last_minor"`
		RequiredWarning  string  `json:"required_warning"`
	} `json:"expected"`
}

func TestCashflowAcceptanceVectorsAndConservationProperties(t *testing.T) {
	paths, err := filepath.Glob(filepath.Join("testdata", "cashflow", "v-cf-*.json"))
	if err != nil || len(paths) != 5 {
		t.Fatalf("expected 5 cashflow fixtures, got %d (%v)", len(paths), err)
	}
	for _, path := range paths {
		t.Run(filepath.Base(path), func(t *testing.T) {
			raw, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			var fx cashflowFixture
			if err := json.Unmarshal(raw, &fx); err != nil {
				t.Fatal(err)
			}

			env1 := Forecast(fx.Source, fx.Query)
			env2 := Forecast(fx.Source, fx.Query)
			if env1.State != fx.Expected.EnvelopeState {
				t.Fatalf("envelope.State = %q, want %q", env1.State, fx.Expected.EnvelopeState)
			}
			if env1.Data == nil {
				t.Fatal("expected non-nil CashflowResult")
			}

			// Deterministic reproducibility under same as_of (ignoring RequestID).
			env1.RequestID = "fixed"
			env2.RequestID = "fixed"
			b1, _ := json.Marshal(env1)
			b2, _ := json.Marshal(env2)
			if string(b1) != string(b2) {
				t.Fatalf("non-deterministic forecast output:\n%s\nvs\n%s", string(b1), string(b2))
			}

			res := env1.Data
			if res.SafeToSpend.State != fx.Expected.SafeState {
				t.Fatalf("safe_to_spend.state = %q, want %q", res.SafeToSpend.State, fx.Expected.SafeState)
			}
			if fx.Expected.SafeAmountMinor == nil {
				if res.SafeToSpend.AmountMinor != nil {
					t.Fatalf("expected nil safe amount, got %d", *res.SafeToSpend.AmountMinor)
				}
			} else if res.SafeToSpend.AmountMinor == nil || *res.SafeToSpend.AmountMinor != *fx.Expected.SafeAmountMinor {
				t.Fatalf("safe_to_spend = %v, want %d", res.SafeToSpend.AmountMinor, *fx.Expected.SafeAmountMinor)
			}
			if fx.Expected.Until != nil && (res.SafeToSpend.Until == nil || *res.SafeToSpend.Until != *fx.Expected.Until) {
				t.Fatalf("until = %v, want %s", res.SafeToSpend.Until, *fx.Expected.Until)
			}
			if fx.Expected.LowestOn != nil && (res.SafeToSpend.LowestOn == nil || *res.SafeToSpend.LowestOn != *fx.Expected.LowestOn) {
				t.Fatalf("lowest_on = %v, want %s", res.SafeToSpend.LowestOn, *fx.Expected.LowestOn)
			}
			if fx.Expected.RequiredWarning != "" && !slices.Contains(env1.Warnings, fx.Expected.RequiredWarning) {
				t.Fatalf("warnings = %v, missing %q", env1.Warnings, fx.Expected.RequiredWarning)
			}
			if fx.Expected.ClosingLastMinor != nil {
				last := res.Days[len(res.Days)-1].ClosingMinor
				if last == nil || *last != *fx.Expected.ClosingLastMinor {
					t.Fatalf("closing(last) = %v, want %d", last, *fx.Expected.ClosingLastMinor)
				}
			}

			// Property check: Sigma(inflow - outflow) == closing(last) - L0 when anchor present.
			if res.StartingBalanceMinor != nil {
				var net int64
				for _, d := range res.Days {
					net += d.InflowMinor - d.OutflowMinor
				}
				lastClosing := *res.Days[len(res.Days)-1].ClosingMinor
				if lastClosing-*res.StartingBalanceMinor != net {
					t.Fatalf("conservation violated: closing(last)-L0 = %d, sigma(inflow-outflow) = %d", lastClosing-*res.StartingBalanceMinor, net)
				}
			}
		})
	}
}
