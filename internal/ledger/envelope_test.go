package ledger

import (
	"errors"
	"reflect"
	"testing"
	"time"

	"yunshu/internal/model"
)

var asOf = time.Date(2026, 11, 21, 15, 0, 0, 0, model.Shanghai)

type snapshotReader func(time.Time) (*Dataset, error)

func (r snapshotReader) Dataset(at time.Time) (*Dataset, error) { return r(at) }

func TestTodayEnvelopeEmptyVersusObservedZero(t *testing.T) {
	read := func(sources []model.Source) model.Envelope[model.LedgerTodayPayload] {
		return TodayEnvelope(snapshotReader(func(at time.Time) (*Dataset, error) {
			if at != asOf {
				t.Fatalf("snapshot as_of=%s", at)
			}
			return NewSnapshot(at, nil, sources, nil)
		}), asOf)
	}
	empty := read(nil)
	if empty.State != model.StateEmpty || empty.Error != nil || empty.Data == nil || empty.Data.Mtd.TotalMinor != nil || empty.Coverage.CoveredDays != 0 || !reflect.DeepEqual(empty.Data.Daily, []model.DailyPoint{}) {
		t.Fatalf("empty=%+v", empty)
	}
	full := read([]model.Source{{SourceID: "src_full", CoverageStart: strp("2026-11-01"), CoverageEnd: strp("2026-11-21")}})
	if full.State != model.StateComplete || full.Error != nil || full.Data == nil || full.Data.Mtd.TotalMinor == nil || *full.Data.Mtd.TotalMinor != 0 || full.Coverage.CoveredDays != 21 || len(full.Coverage.MissingRanges) != 0 {
		t.Fatalf("covered zero should be complete: %+v", full)
	}
	t.Logf("complete: total_minor=%d covered_days=%d", *full.Data.Mtd.TotalMinor, full.Coverage.CoveredDays)
}

func TestTodayEnvelopeUnionsSourceDatesAndPreservesGaps(t *testing.T) {
	sources := []model.Source{
		{CoverageStart: strp("2026-10-01"), CoverageEnd: strp("2026-11-05")},
		{CoverageStart: strp("2026-11-03"), CoverageEnd: strp("2026-11-07")},
		{CoverageStart: strp("2026-11-10"), CoverageEnd: strp("2026-12-31")},
	}
	d, err := NewSnapshot(asOf, nil, sources, nil)
	if err != nil {
		t.Fatal(err)
	}
	env := d.todayEnvelope()
	want := []model.DateRange{{From: "2026-11-08", To: "2026-11-09", Reason: "source_lag"}}
	if env.State != model.StatePartial || len(env.Warnings) == 0 || env.Coverage.CoveredDays != 19 || !reflect.DeepEqual(want, env.Coverage.MissingRanges) {
		t.Fatalf("partial=%+v", env)
	}
	for _, p := range env.Data.Daily {
		if p.BusinessDate == "2026-11-08" && (p.State != "unavailable" || p.AmountMinor != nil) {
			t.Fatalf("gap filled as data: %+v", p)
		}
	}
}

func TestTodayEnvelopeNeverReturnsPreviousDataOnError(t *testing.T) {
	reader := snapshotReader(func(time.Time) (*Dataset, error) { return nil, errors.New("backend failed") })
	got := TodayEnvelope(reader, asOf)
	if got.RequestID == "" || got.AsOf != asOf.Format(time.RFC3339) || got.Formula != "agg-v1" || got.State != model.StateError || got.Data != nil || got.Error == nil || got.Error.Code != "YUNSHU_STORAGE_UNAVAILABLE" || !got.Error.Retryable {
		t.Fatalf("error=%+v", got)
	}
}
