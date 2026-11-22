package pages

import (
	"fmt"
	"math"
	"sort"
	"time"

	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/chart"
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

func View(c *ui.Context, envelope model.Envelope[model.TodayData]) {
	theme := c.Theme()
	if envelope.State == "" {
		ui.Text(c, "正在读取账本…").TextColor(theme.TextMuted)
		return
	}
	if message := EmptyMessage(envelope); message != "" {
		ui.Column(c).Fill().Center().Gap(10).Children(func() {
			ui.Text(c, message).FontSize(20).Bold()
			if envelope.State == model.StateError && envelope.Error != nil && envelope.Error.Retryable {
				ui.Text(c, "请检查本地数据源后重试").FontSize(13).TextColor(theme.TextMuted)
			}
		})
		return
	}
	if envelope.Data == nil {
		ui.Text(c, "今日数据不可用").TextColor(theme.TextMuted)
		return
	}
	data := *envelope.Data
	ui.Column(c).FillWidth().Gap(18).Padding(28).Children(func() {
		ui.Row(c).AlignItems(ui.Center).Gap(8).Children(func() {
			ui.Text(c, "今日").FontSize(24).Bold()
			label := "数据完整"
			if ModeFor(envelope) == RenderPartial {
				label = "数据不完整"
			}
			ui.Text(c, label).FontSize(12).TextColor(theme.TextMuted)
		})
		for _, warning := range envelope.Warnings {
			if warning != data.Comparison.Reason { // The KPI already displays this comparison.
				ui.Text(c, warning).FontSize(12).TextColor(theme.TextMuted)
			}
		}
		ui.Row(c).FillWidth().Gap(0).Children(func() {
			ui.Column(c).Grow(64).Gap(14).Padding(0, 18, 0, 0).BorderWidth(0, 1, 0, 0).BorderColor(theme.Border).Children(func() {
				ui.Row(c).Gap(12).Children(func() {
					kpiCard(c, "本月已确认支出", FormatMinor(data.Mtd.TotalMinor, data.Mtd.Currency), ComparisonLabel(data.Comparison), theme)
				})
				ui.Text(c, "日支出").FontSize(14).TextColor(theme.TextMuted)
				sparkline(c, data.Daily, theme)
				ui.Text(c, "最近 3 笔").FontSize(14).TextColor(theme.TextMuted)
				recent(c, data.RecentEntries, theme)
			})
			ui.Column(c).Grow(36).Gap(14).Padding(0, 0, 0, 18).Children(func() {
				coverageCard(c, envelope.Coverage, theme)
				ui.Text(c, fmt.Sprintf("待处理 %d 条", data.Pending.Count)).FontSize(14).Bold()
				pending(c, data.Pending.Items, theme)
			})
		})
	})
}

func kpiCard(c *ui.Context, title, value, badge string, theme *ui.Theme) {
	ui.Column(c).Grow(1).Gap(5).Padding(16).Background(theme.Background).Radius(10).Children(func() {
		ui.Text(c, title).FontSize(12).TextColor(theme.TextMuted)
		ui.Text(c, value).FontSize(30).Bold()
		ui.Text(c, badge).FontSize(12).TextColor(theme.TextMuted)
	})
}

func coverageLabel(c model.Coverage) string {
	if len(c.MissingRanges) == 0 && c.CoveredDays > 0 {
		return fmt.Sprintf("%d 天", c.CoveredDays)
	}
	return fmt.Sprintf("%d 天，存在缺口", c.CoveredDays)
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

func coverageCard(c *ui.Context, coverage model.Coverage, theme *ui.Theme) {
	fraction := CoverageFraction(coverage)
	ui.Column(c).Grow(1).Gap(5).Padding(16).Background(theme.Background).Radius(10).Children(func() {
		ui.Text(c, "数据覆盖度").FontSize(12).TextColor(theme.TextMuted)
		ui.Row(c).Gap(14).AlignItems(ui.Center).Children(func() {
			coverageRing(c, fraction, theme)
			ui.Column(c).Gap(4).Children(func() {
				ui.Text(c, fmt.Sprintf("%.0f%%", fraction*100)).FontSize(24).Bold()
				ui.Text(c, coverageLabel(coverage)).FontSize(12).TextColor(theme.TextMuted)
			})
		})
	})
}

func pending(c *ui.Context, items []model.EntryRow, theme *ui.Theme) {
	if len(items) == 0 {
		ui.Text(c, "暂无待处理事项").FontSize(13).TextColor(theme.TextMuted)
		return
	}
	for _, item := range items[:min(3, len(items))] {
		name := "未命名商户"
		if item.MerchantName != nil && *item.MerchantName != "" {
			name = *item.MerchantName
		}
		ui.Row(c).Gap(12).Children(func() {
			ui.Text(c, name).Grow(1)
			ui.Text(c, "待确认").TextColor(theme.TextMuted)
			ui.Text(c, entryAmount(item)).TextColor(theme.TextMuted)
		})
	}
}

func coverageRing(c *ui.Context, fraction float32, theme *ui.Theme) {
	ui.Box(c).Width(76).Height(76).Draw(func(p *ui.Painter, r ui.Rect) {
		centerX, centerY := r.X+r.W/2, r.Y+r.H/2
		radius := float32(r.W/2 - 7)
		background := (&ui.Path{}).Circle(centerX, centerY, radius)
		p.StrokePath(background, 10, theme.Border)
		if fraction <= 0 {
			return
		}
		if fraction > 1 {
			fraction = 1
		}
		progress := (&ui.Path{}).Circle(centerX, centerY, radius).Trim(0, fraction)
		p.StrokePath(progress, 10, theme.Accent)
	})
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

func sparkline(c *ui.Context, points []model.DailyPoint, theme *ui.Theme) {
	xs, ys, observed := dailyCoordinates(points)
	if observed == 0 {
		ui.Text(c, "暂无日支出记录").FontSize(13).TextColor(theme.TextMuted)
		return
	}
	chart.Plot(c, chart.Axes{}, func(area ui.Element) {
		area.Draw(func(p *ui.Painter, r ui.Rect) {
			p.StrokePath(chart.Line(r, xs, ys, chart.CurveMonotone), 2.5, theme.Accent)
			// A one-day observation must be visible even when no line can be drawn.
			for i, y := range ys {
				if !math.IsNaN(float64(y)) {
					p.FillPath((&ui.Path{}).Circle(chart.X(r, xs[i]), chart.Y(r, y), 3), theme.Accent)
				}
			}
		})
	}).Height(120).Background(theme.Background).Radius(8)
}

func recent(c *ui.Context, entries []model.EntryRow, theme *ui.Theme) {
	if len(entries) == 0 {
		ui.Text(c, "暂无流水").FontSize(13).TextColor(theme.TextMuted)
		return
	}
	limit := len(entries)
	if limit > 3 {
		limit = 3
	}
	ui.Column(c).Gap(4).Children(func() {
		for _, entry := range entries[:limit] {
			name := "未命名商户"
			if entry.MerchantName != nil && *entry.MerchantName != "" {
				name = *entry.MerchantName
			}
			ui.Row(c).Gap(12).Children(func() {
				ui.Text(c, name).Grow(1)
				if entry.Status == "pending" {
					ui.Text(c, "待确认").TextColor(theme.TextMuted)
				}
				if entry.Status == "excluded" {
					ui.Text(c, "不计入").TextColor(theme.TextMuted)
				}
				ui.Text(c, entryAmount(entry)).TextColor(theme.TextMuted)
			})
		}
	})
}

func entryAmount(row model.EntryRow) string {
	minor := row.AmountMinor
	if row.Direction == "refund" {
		minor = -minor
	}
	return FormatMinor(&minor, row.Currency)
}
