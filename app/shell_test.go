package main

import (
	"testing"

	"yunshu/app/model"
	"yunshu/app/pages"
)

func TestCoverageFractionMergesMissingRanges(t *testing.T) {
	got := pages.CoverageFraction(model.Coverage{
		CoveredDays: 21,
		MissingRanges: []model.DateRange{
			{From: "2026-11-19", To: "2026-11-21"},
			{From: "2026-11-20", To: "2026-11-22"},
		},
	})
	if got != float32(21)/25 {
		t.Fatalf("coverage fraction = %v, want %v", got, float32(21)/25)
	}
	if got := pages.CoverageFraction(model.Coverage{CoveredDays: 0, MissingRanges: []model.DateRange{{From: "bad", To: "2026-11-01"}}}); got != 0 {
		t.Fatalf("malformed coverage fraction = %v, want 0", got)
	}
}

func TestShellRoutesAllUseSingleWebviewHost(t *testing.T) {
	created := []model.Route{}
	host := pages.NewHostWithLoader(func(route model.Route) error {
		created = append(created, route)
		return nil
	})
	shell := NewShell()
	shell.host = host
	for i, route := range model.Routes {
		if err := shell.NavigateIndex(i); err != nil {
			t.Fatal(err)
		}
		if host.Active() != route || host.LoadedURL(route) != pages.RouteURL(route) {
			t.Fatalf("route index %d = active %s url %q", i, host.Active(), host.LoadedURL(route))
		}
	}
	if len(created) != 1 || created[0] != model.RouteToday {
		t.Fatalf("webview creations = %v, want one initial today view", created)
	}
	for _, route := range model.Routes {
		if !host.Cached(route) {
			t.Fatalf("route %s did not resolve through the shared webview", route)
		}
	}
}

func TestTodayEnvelopeStatesChooseDistinctRenderingDecisions(t *testing.T) {
	complete := model.Envelope[model.TodayData]{State: model.StateComplete}
	empty := model.EmptyToday()
	partial := model.Envelope[model.TodayData]{State: model.StatePartial}
	errorState := model.ErrorToday("YUNSHU_TEST", "读取失败", true)

	if pages.ModeFor(complete) != pages.RenderData || pages.ModeFor(partial) != pages.RenderPartial {
		t.Fatalf("complete and partial must select distinct data modes")
	}
	if pages.ModeFor(empty) != pages.RenderEmpty || pages.EmptyMessage(empty) != "还没有账单" {
		t.Fatalf("empty state must show the empty copy")
	}
	if pages.ModeFor(errorState) != pages.RenderError || pages.EmptyMessage(errorState) != "读取失败" {
		t.Fatalf("error state must show the error message")
	}
}

func TestFormatMinorKeepsNullDistinctFromZero(t *testing.T) {
	zero := int64(0)
	amount := int64(119750)
	if got := pages.FormatMinor(&amount, "CNY"); got != "¥1,197.50" {
		t.Fatalf("formatted amount = %q, want ¥1,197.50", got)
	}
	if got := pages.FormatMinor(&zero, "CNY"); got != "¥0.00" {
		t.Fatalf("formatted zero = %q, want ¥0.00", got)
	}
	if got := pages.FormatMinor(nil, "CNY"); got != "—" {
		t.Fatalf("formatted null = %q, want —", got)
	}
}
