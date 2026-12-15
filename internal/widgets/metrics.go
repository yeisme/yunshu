package widgets

import (
	"math/big"
	"time"
	"unicode/utf8"

	"yunshu/internal/model"
)

// This file implements design §5.3.3: every derived ratio / pace / daily-allowance
// value is produced by pure integer arithmetic. No float ever enters an amount,
// a ratio field or a comparison.

// Calendar describes the Shanghai business calendar position of asOf.
type Calendar struct {
	Day         int // 1..31
	DaysInMonth int // 28..31
	DaysLeft    int // days_in_month - day + 1, >= 1 (includes today)
}

// MonthCalendar resolves day / days_in_month / days_left in Asia/Shanghai.
func MonthCalendar(asOf time.Time) Calendar {
	sh := asOf.In(model.Shanghai)
	day := sh.Day()
	dim := time.Date(sh.Year(), sh.Month(), 1, 0, 0, 0, 0, model.Shanghai).AddDate(0, 1, -1).Day()
	daysLeft := dim - day + 1
	if daysLeft < 1 {
		daysLeft = 1
	}
	return Calendar{Day: day, DaysInMonth: dim, DaysLeft: daysLeft}
}

// ElapsedBP is floor(day*10000/days_in_month), clamped to 0..10000.
func ElapsedBP(day, daysInMonth int) int {
	bp := floorRatioBig(int64(day)*10000, int64(daysInMonth))
	return clampInt(bp, 0, 10000)
}

// ElapsedPercent is floor(day*100/days_in_month), clamped to 0..100.
func ElapsedPercent(day, daysInMonth int) int {
	pct := floorRatioBig(int64(day)*100, int64(daysInMonth))
	return clampInt(pct, 0, 100)
}

// RatioBP is round_half_up(part*10000/whole) using math/big so that
// part*10000 cannot overflow int64 for realistic ledgers.
// A non-positive whole yields 0 (unknown, never a fake ratio).
func RatioBP(part, whole int64) int {
	if whole <= 0 {
		return 0
	}
	return roundHalfUpBig(part, 10000, whole)
}

// Pace classifies spend velocity against elapsed time (design §5.3.3).
// Boundaries are inclusive on both sides: +500 => ahead, -1000 => under.
func Pace(budgetComplete bool, usedBP, elapsedBP int) string {
	switch {
	case !budgetComplete:
		return "unknown"
	case usedBP >= 10000:
		return "over"
	case usedBP-elapsedBP >= 500:
		return "ahead"
	case usedBP-elapsedBP <= -1000:
		return "under"
	default:
		return "on_track"
	}
}

// DailySafeResult is the §5.3.3 daily-allowance derivation.
// Unknown budget state yields nil allowances and nil safe (Unknown != 0).
type DailySafeResult struct {
	State          string // unknown | available | over_today | exhausted
	AllowanceMinor *int64
	SafeMinor      *int64
}

// DailySafe derives the daily allowance and the remaining safe-to-spend for today.
//
//	spentBeforeToday := max(0, monthSpent - todaySpent)
//	if !budgetComplete:      state=unknown, no allowance/safe
//	elif limit-spentBeforeToday <= 0: allowance=0, safe=0, state=exhausted
//	else: allowance = floor((limit-spentBeforeToday)/daysLeft)
//	      safe = allowance - todaySpent
//	      state = safe >= 0 ? available : over_today
func DailySafe(budgetComplete bool, limitMinor, monthSpentMinor, todaySpentMinor int64, daysLeft int) DailySafeResult {
	if !budgetComplete {
		return DailySafeResult{State: "unknown"}
	}
	if daysLeft < 1 {
		daysLeft = 1
	}
	spentBeforeToday := monthSpentMinor - todaySpentMinor
	if spentBeforeToday < 0 {
		spentBeforeToday = 0
	}
	budgetLeft := limitMinor - spentBeforeToday
	if budgetLeft <= 0 {
		zero := int64(0)
		return DailySafeResult{State: "exhausted", AllowanceMinor: &zero, SafeMinor: &zero}
	}
	allowance := big.NewInt(budgetLeft)
	allowance.Div(allowance, big.NewInt(int64(daysLeft)))
	if !allowance.IsInt64() {
		allowance = big.NewInt(0)
	}
	allow := allowance.Int64()
	safe := allow - todaySpentMinor
	state := "available"
	if safe < 0 {
		state = "over_today"
	}
	allowCopy := allow
	safeCopy := safe
	return DailySafeResult{State: state, AllowanceMinor: &allowCopy, SafeMinor: &safeCopy}
}

// Urgency maps days_left to the widget countdown chip enum.
func Urgency(daysLeft int) string {
	switch {
	case daysLeft <= 0:
		return "due_today"
	case daysLeft <= 3:
		return "within_3d"
	default:
		return "later"
	}
}

// AmountTier resolves the amount font tier from a formatted amount string
// (design §5.2.3). Length is counted in Unicode code points, so "¥" and every
// thousands separator count as 1.
type AmountTier struct {
	Name       string // kpi | t22 | t19 | t16
	AndroidSP  int
	WebPX      int
	CodePoints int
}

// AmountTierFor returns the font tier for a formatted amount string.
//
//	L <= 9  -> kpi (26sp / 28px)
//	L <= 11 -> 22
//	L <= 13 -> 19
//	else    -> 16
func AmountTierFor(text string) AmountTier {
	n := utf8.RuneCountInString(text)
	switch {
	case n <= 9:
		return AmountTier{Name: "kpi", AndroidSP: 26, WebPX: 28, CodePoints: n}
	case n <= 11:
		return AmountTier{Name: "t22", AndroidSP: 22, WebPX: 22, CodePoints: n}
	case n <= 13:
		return AmountTier{Name: "t19", AndroidSP: 19, WebPX: 19, CodePoints: n}
	default:
		return AmountTier{Name: "t16", AndroidSP: 16, WebPX: 16, CodePoints: n}
	}
}

func floorRatioBig(num, den int64) int {
	if den <= 0 {
		return 0
	}
	q := new(big.Int).Quo(big.NewInt(num), big.NewInt(den))
	if !q.IsInt64() {
		return 0
	}
	return int(q.Int64())
}

// roundHalfUpBig computes round_half_up(part*scale/whole) for positive whole.
func roundHalfUpBig(part, scale, whole int64) int {
	if whole <= 0 {
		return 0
	}
	num := new(big.Int).Mul(big.NewInt(part), big.NewInt(scale))
	// add whole/2 before dividing: ties round away from zero for positive part.
	half := big.NewInt(whole / 2)
	if num.Sign() < 0 {
		num.Sub(num, half)
	} else {
		num.Add(num, half)
	}
	q := num.Quo(num, big.NewInt(whole))
	if !q.IsInt64() {
		return 0
	}
	return int(q.Int64())
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}
