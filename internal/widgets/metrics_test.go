package widgets

import (
	"math"
	"testing"
	"time"

	"yunshu/internal/model"
)

func TestMonthCalendar(t *testing.T) {
	cases := []struct {
		asOf               time.Time
		day, dim, daysLeft int
	}{
		{time.Date(2026, 12, 15, 10, 0, 0, 0, model.Shanghai), 15, 31, 17},
		{time.Date(2026, 12, 1, 0, 0, 0, 0, model.Shanghai), 1, 31, 31},
		{time.Date(2026, 12, 31, 23, 59, 59, 0, model.Shanghai), 31, 31, 1},
		{time.Date(2026, 11, 30, 12, 0, 0, 0, model.Shanghai), 30, 30, 1},
		{time.Date(2026, 4, 30, 12, 0, 0, 0, model.Shanghai), 30, 30, 1},
		{time.Date(2026, 2, 28, 12, 0, 0, 0, model.Shanghai), 28, 28, 1},
		// Leap years: 2024, 2028 and the century leap year 2000.
		{time.Date(2024, 2, 29, 12, 0, 0, 0, model.Shanghai), 29, 29, 1},
		{time.Date(2024, 2, 28, 12, 0, 0, 0, model.Shanghai), 28, 29, 2},
		{time.Date(2028, 2, 29, 0, 0, 0, 0, model.Shanghai), 29, 29, 1},
		{time.Date(2000, 2, 29, 0, 0, 0, 0, model.Shanghai), 29, 29, 1},
		{time.Date(2026, 1, 31, 0, 0, 0, 0, model.Shanghai), 31, 31, 1},
	}
	for _, c := range cases {
		got := MonthCalendar(c.asOf)
		if got.Day != c.day || got.DaysInMonth != c.dim || got.DaysLeft != c.daysLeft {
			t.Errorf("%s: got %+v, want day=%d dim=%d daysLeft=%d",
				c.asOf.Format(time.DateOnly), got, c.day, c.dim, c.daysLeft)
		}
	}

	// A UTC instant must be interpreted on the Shanghai calendar.
	utc := time.Date(2026, 12, 15, 17, 30, 0, 0, time.UTC) // 2026-12-16 01:30 +08:00
	if got := MonthCalendar(utc); got.Day != 16 || got.DaysInMonth != 31 || got.DaysLeft != 16 {
		t.Fatalf("UTC instant must use the Shanghai calendar, got %+v", got)
	}
}

func TestElapsedBases(t *testing.T) {
	if got := ElapsedBP(15, 31); got != 4838 {
		t.Fatalf("ElapsedBP(15,31) = %d, want 4838", got)
	}
	if got := ElapsedPercent(15, 31); got != 48 {
		t.Fatalf("ElapsedPercent(15,31) = %d, want 48", got)
	}
	for _, day := range []int{1, 28, 29, 30, 31} {
		for _, dim := range []int{28, 29, 30, 31} {
			if day > dim {
				continue
			}
			bp := ElapsedBP(day, dim)
			if bp < 0 || bp > 10000 {
				t.Fatalf("ElapsedBP(%d,%d) = %d out of range", day, dim, bp)
			}
			if day == dim && bp != 10000 {
				t.Fatalf("last day must be 10000bp, got %d for %d/%d", bp, day, dim)
			}
			pct := ElapsedPercent(day, dim)
			if pct < 0 || pct > 100 {
				t.Fatalf("ElapsedPercent(%d,%d) = %d out of range", day, dim, pct)
			}
		}
	}
	if got := ElapsedBP(1, 0); got != 0 {
		t.Fatalf("zero days_in_month must not divide by zero, got %d", got)
	}
}

func TestRatioBP(t *testing.T) {
	cases := []struct {
		part, whole int64
		want        int
	}{
		{325140, 600000, 5419}, // design §5.3.6
		{1, 3, 3333},
		{2, 3, 6667},
		{1, 20000, 1}, // exact half rounds up
		{0, 100, 0},
		{100, 100, 10000},
		{150, 100, 15000},
		{10, 0, 0}, // unknown, never a fake ratio
		{math.MaxInt64, math.MaxInt64, 10000},
		{math.MaxInt64, 1, 0}, // out of int range -> 0, never a panic
	}
	for _, c := range cases {
		if got := RatioBP(c.part, c.whole); got != c.want {
			t.Errorf("RatioBP(%d,%d) = %d, want %d", c.part, c.whole, got, c.want)
		}
	}
	// big.Int path must not overflow for amounts that would overflow int64*10000.
	if got := RatioBP(9_200_000_000_000_000, 18_000_000_000_000_000); got != 5111 {
		t.Fatalf("big.Int ratio = %d, want 5111", got)
	}
}

func TestPaceThresholds(t *testing.T) {
	const elapsed = 4838
	cases := []struct {
		name          string
		complete      bool
		used, elapsed int
		want          string
	}{
		{"no budget", false, 0, elapsed, "unknown"},
		{"exactly 10000 => over", true, 10000, elapsed, "over"},
		{"10350 => over", true, 10350, elapsed, "over"},
		{"+499 => on_track", true, elapsed + 499, elapsed, "on_track"},
		{"+500 => ahead", true, elapsed + 500, elapsed, "ahead"},
		{"+581 => ahead (golden)", true, 5419, 4838, "ahead"},
		{"-999 => on_track", true, elapsed - 999, elapsed, "on_track"},
		{"-1000 => under", true, elapsed - 1000, elapsed, "under"},
		{"equal => on_track", true, elapsed, elapsed, "on_track"},
		{"over beats ahead", true, 12000, 1000, "over"},
	}
	for _, c := range cases {
		if got := Pace(c.complete, c.used, c.elapsed); got != c.want {
			t.Errorf("%s: Pace(%v,%d,%d) = %q, want %q", c.name, c.complete, c.used, c.elapsed, got, c.want)
		}
	}
}

func TestDailySafeStates(t *testing.T) {
	t.Run("unknown", func(t *testing.T) {
		got := DailySafe(false, 600000, 325140, 3850, 17)
		if got.State != "unknown" || got.AllowanceMinor != nil || got.SafeMinor != nil {
			t.Fatalf("unknown budget must omit both _minor values: %+v", got)
		}
	})

	t.Run("available", func(t *testing.T) {
		got := DailySafe(true, 600000, 325140, 3850, 17)
		if got.State != "available" {
			t.Fatalf("state = %q, want available", got.State)
		}
		if got.AllowanceMinor == nil || *got.AllowanceMinor != 16394 {
			t.Fatalf("allowance = %v, want 16394", got.AllowanceMinor)
		}
		if got.SafeMinor == nil || *got.SafeMinor != 12544 {
			t.Fatalf("safe = %v, want 12544", got.SafeMinor)
		}
	})

	t.Run("over_today", func(t *testing.T) {
		got := DailySafe(true, 800000, 464500, 39850, 22)
		if got.State != "over_today" {
			t.Fatalf("state = %q, want over_today", got.State)
		}
		if got.AllowanceMinor == nil || *got.AllowanceMinor != 17061 {
			t.Fatalf("allowance = %v, want 17061", got.AllowanceMinor)
		}
		if got.SafeMinor == nil || *got.SafeMinor != -22789 {
			t.Fatalf("safe = %v, want -22789", got.SafeMinor)
		}
	})

	t.Run("exhausted", func(t *testing.T) {
		got := DailySafe(true, 100000, 120000, 500, 5)
		if got.State != "exhausted" {
			t.Fatalf("state = %q, want exhausted", got.State)
		}
		if got.AllowanceMinor == nil || *got.AllowanceMinor != 0 || got.SafeMinor == nil || *got.SafeMinor != 0 {
			t.Fatalf("exhausted must pin both amounts to 0: %+v", got)
		}
	})

	t.Run("exhausted boundary limit == spentBeforeToday", func(t *testing.T) {
		got := DailySafe(true, 100000, 100500, 500, 5)
		if got.State != "exhausted" {
			t.Fatalf("limit == spentBeforeToday must be exhausted, got %q", got.State)
		}
	})

	t.Run("days_left clamped to at least 1", func(t *testing.T) {
		got := DailySafe(true, 100000, 0, 0, 0)
		if got.AllowanceMinor == nil || *got.AllowanceMinor != 100000 {
			t.Fatalf("daysLeft 0 must clamp to 1: %+v", got)
		}
	})

	t.Run("refunds cannot make spentBeforeToday negative", func(t *testing.T) {
		got := DailySafe(true, 100000, 0, 5000, 2)
		// spentBeforeToday = max(0, 0-5000) = 0 -> allowance 50000, safe 45000.
		if got.AllowanceMinor == nil || *got.AllowanceMinor != 50000 || got.SafeMinor == nil || *got.SafeMinor != 45000 {
			t.Fatalf("unexpected clamp result: %+v", got)
		}
	})
}

func TestUrgency(t *testing.T) {
	cases := map[int]string{
		-1: "due_today",
		0:  "due_today",
		1:  "within_3d",
		2:  "within_3d",
		3:  "within_3d",
		4:  "later",
		14: "later",
	}
	for days, want := range cases {
		if got := Urgency(days); got != want {
			t.Errorf("Urgency(%d) = %q, want %q", days, got, want)
		}
	}
}

func TestAmountTierFor(t *testing.T) {
	cases := []struct {
		text string
		tier string
	}{
		{"¥38.50", "kpi"},
		{"¥3,251.40", "kpi"},
		{"¥13,251.40", "t22"},
		{"¥1,234,567.89", "t19"},
		{"¥12,345,678.90", "t16"},
		{"¥••••", "kpi"},
	}
	for _, c := range cases {
		if got := AmountTierFor(c.text); got.Name != c.tier {
			t.Errorf("AmountTierFor(%q) = %q, want %q", c.text, got.Name, c.tier)
		}
	}
}
