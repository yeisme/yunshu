package pages

import (
	"math"
	"testing"

	"yunshu/app/model"
)

func TestDailyCoordinatesBreakOnGapsButPlotObservedZero(t *testing.T) {
	zero, expense := int64(0), int64(125)
	points := []model.DailyPoint{
		{State: "observed", AmountMinor: &zero},
		{State: "unavailable"},
		{State: "observed", AmountMinor: &expense},
		{State: "no_record"},
		{State: "future"},
	}
	xs, ys, observed := dailyCoordinates(points)
	if observed != 2 || xs[2] != 0.5 || math.IsNaN(float64(ys[0])) || math.IsNaN(float64(ys[2])) {
		t.Fatalf("observed points (including real zero) not plotted: xs=%v ys=%v n=%d", xs, ys, observed)
	}
	for _, i := range []int{1, 3, 4} {
		if !math.IsNaN(float64(ys[i])) {
			t.Fatalf("day %d (%s) must break the line; ys=%v", i, points[i].State, ys)
		}
	}
	t.Log("SPARKLINE_GAPS_OK unknown_and_missing=NaN observed_zero=plotted")
}
