package pages

import (
	"fmt"
	"math"
	"sort"
	"time"

	"yunshu/app/model"
)

type RenderMode string

const (
	RenderData    RenderMode = "data"
	RenderEmpty   RenderMode = "empty"
	RenderPartial RenderMode = "partial"
	RenderError   RenderMode = "error"
)

func ModeFor[T any](envelope model.Envelope[T]) RenderMode {
	switch envelope.State {
	case model.StateEmpty:
		return RenderEmpty
	case model.StatePartial:
		return RenderPartial
	case model.StateError:
		return RenderError
	default:
		return RenderData
	}
}

func FormatMinor(minor *int64, currency string) string {
	if minor == nil {
		return "—"
	}
	negative := *minor < 0
	whole, fraction := *minor/100, *minor%100
	if negative {
		whole, fraction = -whole, -fraction
	}
	digits := fmt.Sprintf("%d", whole)
	for i := len(digits) - 3; i > 0; i -= 3 {
		digits = digits[:i] + "," + digits[i:]
	}
	prefix := currency
	if prefix == "CNY" || prefix == "" {
		prefix = "¥"
	}
	if negative {
		prefix = "-" + prefix
	}
	return fmt.Sprintf("%s%s.%02d", prefix, digits, fraction)
}

func ComparisonLabel(c model.Comparison) string {
	switch c.State {
	case "comparable":
		if c.DeltaMinor == nil {
			return "可比"
		}
		if *c.DeltaMinor > 0 {
			return "↑ 涨"
		}
		if *c.DeltaMinor < 0 {
			return "↓ 跌"
		}
		return "持平"
	case "zero_base":
		return "上月为 0，百分比不可用"
	default:
		if c.Reason != "" {
			return c.Reason
		}
		return "暂不可比"
	}
}

func EmptyMessage[T any](envelope model.Envelope[T]) string {
	if ModeFor(envelope) == RenderEmpty {
		return "还没有账单"
	}
	if ModeFor(envelope) == RenderError {
		if envelope.Error != nil {
			return envelope.Error.Message
		}
		return "读取本地账本失败"
	}
	return ""
}

// CoverageFraction returns the proportion of the requested coverage window
// that has a known source. The envelope only carries covered days and missing
// date ranges, so the denominator is derived from those two pieces of data.
// Malformed ranges are ignored rather than being treated as covered days.
func CoverageFraction(c model.Coverage) float32 {
	covered := c.CoveredDays
	if covered < 0 {
		covered = 0
	}
	type dateSpan struct{ from, to time.Time }
	spans := make([]dateSpan, 0, len(c.MissingRanges))
	for _, span := range c.MissingRanges {
		from, errFrom := time.Parse("2006-01-02", span.From)
		to, errTo := time.Parse("2006-01-02", span.To)
		if errFrom != nil || errTo != nil || to.Before(from) {
			continue
		}
		spans = append(spans, dateSpan{from: from, to: to})
	}
	sort.Slice(spans, func(i, j int) bool { return spans[i].from.Before(spans[j].from) })
	missing := 0
	if len(spans) > 0 {
		missing = 0
		start, end := spans[0].from, spans[0].to
		for _, span := range spans[1:] {
			if !span.from.After(end.AddDate(0, 0, 1)) {
				if span.to.After(end) {
					end = span.to
				}
				continue
			}
			missing += int(end.Sub(start).Hours()/24) + 1
			start, end = span.from, span.to
		}
		missing += int(end.Sub(start).Hours()/24) + 1
	}
	total := covered + missing
	if total == 0 {
		return 0
	}
	return float32(covered) / float32(total)
}

// dailyCoordinates leaves NaN breaks for unknown, future and no-record days.
// A genuine observed zero still produces a drawable coordinate.
func dailyCoordinates(points []model.DailyPoint) (xs, ys []float32, observed int) {
	xs = make([]float32, len(points))
	ys = make([]float32, len(points))
	minValue, maxValue := float64(0), float64(0)
	for i, point := range points {
		if len(points) > 1 {
			xs[i] = float32(i) / float32(len(points)-1)
		}
		ys[i] = float32(math.NaN())
		if point.State == "observed" && point.AmountMinor != nil {
			value := float64(*point.AmountMinor)
			minValue, maxValue = math.Min(minValue, value), math.Max(maxValue, value)
			observed++
		}
	}
	span := max(maxValue-minValue, 1)
	for i, point := range points {
		if point.State == "observed" && point.AmountMinor != nil {
			ys[i] = 0.08 + 0.84*float32((float64(*point.AmountMinor)-minValue)/span)
		}
	}
	return xs, ys, observed
}
