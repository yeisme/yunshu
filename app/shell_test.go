package main

import (
	"testing"

	"yunshu/app/model"
	"yunshu/app/pages"
)

func TestShellDefaultsToTodayAndNavigatesAllRoutes(t *testing.T) {
	shell := NewShell(func() model.Envelope[model.TodayData] { return model.EmptyToday() })
	if shell.Route() != model.RouteToday {
		t.Fatalf("default route = %s, want %s", shell.Route(), model.RouteToday)
	}
	for i, route := range model.Routes {
		shell.Navigate(route)
		if shell.Route() != route || shell.Selected() != i {
			t.Fatalf("navigation index %d = route %s, selected %d", i, shell.Route(), shell.Selected())
		}
	}
}

func TestTodayEnvelopeStatesChooseDistinctRenderingDecisions(t *testing.T) {
	complete := model.Envelope[model.TodayData]{State: model.StateComplete}
	empty := model.EmptyToday()
	partial := model.Envelope[model.TodayData]{State: model.StatePartial}
	errorState := model.ErrorToday("YUNSHU_TEST", "读取失败", true)

	if pages.ModeFor(complete) != pages.RenderData || pages.ModeFor(partial) != pages.RenderData {
		t.Fatalf("complete and partial should render data")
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
