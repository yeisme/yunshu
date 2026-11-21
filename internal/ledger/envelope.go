package ledger

import (
	"errors"
	"fmt"
	"time"

	"yunshu/internal/model"
)

// Reader is the snapshot boundary shared by desktop clients.
type Reader interface {
	Dataset(asOf time.Time) (*Dataset, error)
}

// TodayEnvelope adapts the existing Today aggregation to the native contract.
// It never re-sums entries or publishes data from a previous request on error.
func TodayEnvelope(reader Reader, asOf time.Time) model.Envelope[model.TodayPayload] {
	d, err := reader.Dataset(asOf)
	if err != nil {
		return TodayError(asOf, err)
	}
	return d.todayEnvelope()
}

const todayFormula = "agg-v1"

func emptyCoverage() model.Coverage {
	return model.Coverage{MissingRanges: []model.DateRange{}, Sources: []model.CoverageSource{}}
}

func TodayError(asOf time.Time, err error) model.Envelope[model.TodayPayload] {
	problem := &model.Error{Code: "YUNSHU_STORAGE_UNAVAILABLE", Message: "读取本地账本失败", Retryable: true}
	var sqliteErr interface{ Code() int }
	if errors.As(err, &sqliteErr) {
		switch sqliteErr.Code() & 0xff {
		case 5, 6: // SQLITE_BUSY, SQLITE_LOCKED, including extended result codes.
			problem.Code, problem.Message = "YUNSHU_STORAGE_BUSY", "本地账本暂时被占用"
		case 11, 26: // SQLITE_CORRUPT, SQLITE_NOTADB.
			problem.Retryable = false
		}
	}
	return model.Envelope[model.TodayPayload]{RequestID: model.NewRequestID(), State: model.StateError,
		AsOf: asOf.In(model.Shanghai).Format(time.RFC3339), Formula: todayFormula,
		Coverage: emptyCoverage(), Refs: []string{}, Warnings: []string{}, Error: problem}
}

func (d *Dataset) todayEnvelope() model.Envelope[model.TodayPayload] {
	screen := d.Today()
	data := model.TodayPayloadFromLegacy(screen.Data)
	envelope := model.Envelope[model.TodayPayload]{RequestID: screen.Meta.RequestID, State: model.StateComplete,
		Data: &data, AsOf: screen.Meta.AsOf, Coverage: d.todayCoverage(), Formula: todayFormula,
		Refs: screen.Meta.SourceRefs, Warnings: screen.Meta.Warnings}
	switch {
	case len(d.sources) == 0:
		envelope.State = model.StateEmpty
		data.Daily, data.Weekly, data.MonthlyTrend = []model.DailyPoint{}, []model.WeekPoint{}, []model.MonthPoint{}
		data.Categories, data.RecentEntries = []model.CategoryShare{}, []model.EntryRow{}
	case len(envelope.Coverage.MissingRanges) > 0:
		envelope.State = model.StatePartial
		first := envelope.Coverage.MissingRanges[0]
		envelope.Warnings = append([]string{fmt.Sprintf("来源覆盖有缺口：%s 至 %s", first.From, first.To)}, envelope.Warnings...)
		// When there is neither coverage nor a confirmed entry in this window,
		// the legacy zero does not represent an observed amount.
		if envelope.Coverage.CoveredDays == 0 && data.Mtd.EntryCount == 0 {
			data.Mtd.TotalMinor, data.Comparison.CurrentMinor = nil, nil
			data.Comparison = model.Comparison{State: "not_comparable", Reason: "本月来源尚未覆盖，暂不可比"}
			data.Categories = []model.CategoryShare{}
		}
	}
	return envelope
}

// The ring measures the union of covered business days through as_of, not the
// number of bills or the sum of coverage across distinct CSV sources.
func (d *Dataset) todayCoverage() model.Coverage {
	coverage := emptyCoverage()
	if len(d.sources) == 0 {
		return coverage
	}
	for _, s := range d.sources {
		coverage.Sources = append(coverage.Sources, model.CoverageSource{SourceID: s.SourceID, Name: s.Name,
			Status: s.Status, CoverageStart: s.CoverageStart, CoverageEnd: s.CoverageEnd, LastSuccessAt: s.LastSuccessAt})
	}
	inGap := false
	for day, end := monthStart(d.asOf), day0(d.asOf); !day.After(end); day = day.AddDate(0, 0, 1) {
		if d.covered(day) {
			coverage.CoveredDays++
			inGap = false
			continue
		}
		date := day.Format("2006-01-02")
		if !inGap {
			coverage.MissingRanges = append(coverage.MissingRanges, model.DateRange{From: date, To: date, Reason: "source_lag"})
			inGap = true
		} else {
			coverage.MissingRanges[len(coverage.MissingRanges)-1].To = date
		}
	}
	return coverage
}
