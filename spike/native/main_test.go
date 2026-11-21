package main

import "testing"

func TestMetricsServiceSnapshotUsesConfirmedMinorUnits(t *testing.T) {
	got := (MetricsService{}).Snapshot()
	if got.MonthConfirmedMinor != 119750 {
		t.Fatalf("month confirmed amount = %d, want 119750 minor units", got.MonthConfirmedMinor)
	}
	if len(got.DailyExpenseMinor) != 3 {
		t.Fatalf("daily point count = %d, want 3", len(got.DailyExpenseMinor))
	}
	if got.DailyExpenseMinor[0] != 108800 || got.DailyExpenseMinor[1] != 8800 || got.DailyExpenseMinor[2] != 2150 {
		t.Fatalf("daily points = %v, want [108800 8800 2150]", got.DailyExpenseMinor)
	}
	if got.GoalProgress != 0.84 {
		t.Fatalf("goal progress = %v, want 0.84", got.GoalProgress)
	}
}

func TestFormatCNYUsesTwoMinorDigits(t *testing.T) {
	if got := formatCNY(119750); got != "¥1197.50" {
		t.Fatalf("formatted amount = %q, want ¥1197.50", got)
	}
}
