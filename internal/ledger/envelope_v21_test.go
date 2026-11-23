package ledger

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"yunshu/internal/model"
)

func TestV21FixturesDecodeWithoutLegacyMeta(t *testing.T) {
	for _, state := range []string{"complete", "empty", "partial", "error"} {
		t.Run(state, func(t *testing.T) {
			raw, err := os.ReadFile(filepath.Join("..", "..", "design", "contract", "fixtures", state+".json"))
			if err != nil {
				t.Fatal(err)
			}
			var env model.Envelope[model.LedgerTodayPayload]
			if err = json.Unmarshal(raw, &env); err != nil {
				t.Fatal(err)
			}
			if env.State != state || env.Timezone != "Asia/Shanghai" || env.DataScope == "" || env.Formula != Formula || env.Refs == nil || env.Warnings == nil || env.Coverage.Sources == nil || env.Coverage.MissingRanges == nil {
				t.Fatalf("invalid envelope: %+v", env)
			}
			if state == "error" {
				if env.Data != nil || env.Error == nil {
					t.Fatal("error requires nil data")
				}
				return
			}
			if env.Data == nil || env.Error != nil {
				t.Fatal("successful state missing data")
			}
			if state == "empty" && (env.Data.Mtd.TotalMinor != nil || env.Data.Pending.AmountMinor != nil || len(env.Data.Daily) != 0) {
				t.Fatalf("empty contains fake values: %+v", env.Data)
			}
			if state == "partial" && (len(env.Coverage.MissingRanges) == 0 || len(env.Warnings) == 0 || len(env.Data.Pending.Items) != 1 || env.Data.Pending.Items[0].Status != "pending") {
				t.Fatalf("partial lost information: %+v", env)
			}
			var expected, actual struct {
				Data map[string]json.RawMessage `json:"data"`
			}
			if err = json.Unmarshal(raw, &expected); err != nil {
				t.Fatal(err)
			}
			encoded, err := json.Marshal(env)
			if err != nil {
				t.Fatal(err)
			}
			if err = json.Unmarshal(encoded, &actual); err != nil {
				t.Fatal(err)
			}
			for k := range actual.Data {
				if _, ok := expected.Data[k]; !ok {
					t.Fatalf("extra Today payload field %s", k)
				}
			}
			if len(actual.Data) != len(expected.Data) {
				t.Fatal("missing Today fields")
			}
		})
	}
}

func TestBusinessDateAndEpochMSAcrossOffsets(t *testing.T) {
	from := time.Date(2026, 11, 1, 0, 0, 0, 0, model.Shanghai)
	end := time.Date(2026, 11, 21, 15, 0, 0, 123456000, model.Shanghai)
	row := func(id, at, status, dir string, amount int64) model.LedgerEntry {
		return model.LedgerEntry{EntryID: id, OccurredAt: at, BusinessDate: "wrong-client-date", Currency: "CNY", AmountMinor: amount, Status: status, Direction: dir}
	}
	d, err := NewSnapshot(end, []model.LedgerEntry{
		row("before", "2026-11-01T00:01:00+09:00", "confirmed", "expense", 2000),
		row("cross", "2026-10-31T19:12:00Z", "confirmed", "expense", 8800),
		row("refund", "2026-11-02T09:00:00+08:00", "confirmed", "refund", 200),
		row("exact", "2026-11-21T07:00:00.123456Z", "confirmed", "expense", 100),
		row("future", "2026-11-21T07:00:00.123457Z", "confirmed", "expense", 99999),
		row("pending", "2026-11-21T13:00:00+08:00", "pending", "expense", 99999),
		row("excluded", "2026-11-21T13:01:00+08:00", "excluded", "expense", 99999),
	}, []model.Source{{SourceID: "src", CoverageStart: strp("2026-11-01"), CoverageEnd: strp("2026-11-21")}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	total, n, ids := d.Sum(from, end.Add(time.Nanosecond), nil)
	if total != 8700 || n != 3 || !reflect.DeepEqual(ids, []string{"cross", "refund", "exact"}) {
		t.Fatalf("total=%d count=%d refs=%v", total, n, ids)
	}
	total, n, _ = d.Sum(from, end, nil)
	if total != 8600 || n != 2 {
		t.Fatalf("exclusive end: %d/%d", total, n)
	}
	env := d.ContractToday()
	if env.State != model.StatePartial || env.Data.Comparison.State != "not_comparable" || env.Data.Comparison.Ratio != nil || env.Error != nil {
		t.Fatalf("business degradation should not be an error: %+v", env)
	}
	t.Log("BUSINESS_DATE_EPOCH_MS_OK refs=cross,refund,exact total_minor=8700")
}

func TestContractEntriesDegradationAndInvalidArguments(t *testing.T) {
	d, err := NewSnapshot(asOf, nil, []model.Source{{CoverageStart: strp("2026-11-01"), CoverageEnd: strp("2026-11-30")}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	future := d.ContractEntries("2026-11-24", "2026-11-30", "all", 10)
	if future.State != model.StatePartial || future.Error != nil || future.Data == nil || future.Data.State != "future_only" || len(future.Data.Rows) != 0 || len(future.Warnings) == 0 || len(future.Coverage.MissingRanges) != 1 || future.Coverage.CoveredDays != 0 {
		t.Fatalf("future query = %+v", future)
	}
	for _, result := range []model.Envelope[model.LedgerEntriesPayload]{
		d.ContractEntries("bad date", "", "all", 10),
		d.ContractEntries("", "", "unknown", 10), d.ContractEntries("", "", "all", 101),
	} {
		if result.State != model.StateError || result.Data != nil || result.Error == nil || result.Error.Code != model.CodeInvalidArgument || result.Error.Retryable {
			t.Fatalf("invalid query = %+v", result)
		}
	}
	reversed := d.ContractEntries("2026-11-09", "2026-11-01", "all", 10)
	if reversed.State != model.StateError || reversed.Data != nil || reversed.Error == nil || reversed.Error.Code != model.CodeInvalidRange || reversed.Error.Retryable {
		t.Fatalf("reversed date range = %+v", reversed)
	}
}

func TestContractLedgerRejectsMixedCurrencyWithoutInventingTotal(t *testing.T) {
	d, err := NewSnapshot(asOf, []model.LedgerEntry{{OccurredAt: "2026-11-10T10:00:00Z", Currency: "USD", Status: "confirmed", Direction: "expense", AmountMinor: 120}}, []model.Source{{}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	env := d.ContractToday()
	if env.State != model.StateError || env.Error == nil || env.Error.Code != "YUNSHU_CURRENCY_MIXED" || env.Data != nil {
		t.Fatalf("mixed=%+v", env)
	}
}
