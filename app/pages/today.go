package pages

import (
	"fmt"
	"math"
	"strings"

	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/chart"
	"yunshu/app/model"
)

type RenderMode string

const (
	RenderData  RenderMode = "data"
	RenderEmpty RenderMode = "empty"
	RenderError RenderMode = "error"
)

func ModeFor[T any](envelope model.Envelope[T]) RenderMode {
	switch envelope.State {
	case model.StateEmpty:
		return RenderEmpty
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
	value := *minor
	if negative {
		value = -value
	}
	whole, fraction := value/100, value%100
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
		return "上月为 0"
	default:
		return "暂不可比"
	}
}

func EmptyMessage[T any](envelope model.Envelope[T]) string {
	if ModeFor(envelope) == RenderEmpty {
		return "还没有账单"
	}
	if ModeFor(envelope) == RenderError && envelope.Error != nil {
		return envelope.Error.Message
	}
	return ""
}

func View(c *ui.Context, envelope model.Envelope[model.TodayData]) {
	theme := c.Theme()
	if message := EmptyMessage(envelope); message != "" {
		ui.Column(c).Fill().Center().Gap(10).Children(func() {
			ui.Text(c, message).FontSize(20).Bold()
			if envelope.State == model.StateError {
				ui.Text(c, "请检查本地数据源后重试").FontSize(13).TextColor(theme.TextMuted)
			}
		})
		return
	}
	data := model.TodayData{}
	if envelope.Data != nil {
		data = *envelope.Data
	}
	ui.Column(c).Fill().Gap(18).Padding(28).Children(func() {
		ui.Row(c).AlignItems(ui.Center).Gap(8).Children(func() {
			ui.Text(c, "今日").FontSize(24).Bold()
			ui.Text(c, strings.ToUpper(envelope.State)).FontSize(11).TextColor(theme.TextMuted)
		})
		if len(envelope.Warnings) > 0 {
			ui.Text(c, envelope.Warnings[0]).FontSize(12).TextColor(theme.TextMuted)
		}
		ui.Row(c).Gap(12).Children(func() {
			kpiCard(c, "本月已确认支出", FormatMinor(data.Mtd.TotalMinor, data.Mtd.Currency), ComparisonLabel(data.Comparison), theme)
			kpiCard(c, "数据覆盖度", coverageLabel(envelope.Coverage), "来源", theme)
		})
		ui.Text(c, "日支出").FontSize(14).TextColor(theme.TextMuted)
		sparkline(c, data.Daily, theme)
		ui.Text(c, "最近 3 笔").FontSize(14).TextColor(theme.TextMuted)
		recent(c, data.RecentEntries, data.Mtd.Currency, theme)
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

func sparkline(c *ui.Context, points []model.DailyPoint, theme *ui.Theme) {
	if len(points) == 0 {
		ui.Text(c, "暂无日支出记录").FontSize(13).TextColor(theme.TextMuted)
		return
	}
	xs := make([]float32, len(points))
	ys := make([]float32, len(points))
	maxValue := float64(1)
	for i, point := range points {
		if len(points) > 1 {
			xs[i] = float32(i) / float32(len(points)-1)
		}
		ys[i] = float32(math.NaN())
		if point.State == "observed" && point.AmountMinor != nil {
			maxValue = math.Max(maxValue, float64(*point.AmountMinor))
		}
	}
	for i, point := range points {
		if point.State == "observed" && point.AmountMinor != nil {
			ys[i] = float32(float64(*point.AmountMinor) / maxValue)
		}
	}
	chart.Plot(c, chart.Axes{}, func(area ui.Element) {
		area.Draw(func(p *ui.Painter, r ui.Rect) {
			p.StrokePath(chart.Line(r, xs, ys, chart.CurveMonotone), 2.5, theme.Accent)
		})
	}).Height(120).Background(theme.Background).Radius(8)
}

func recent(c *ui.Context, entries []model.EntryRow, currency string, theme *ui.Theme) {
	if len(entries) == 0 {
		ui.Text(c, "暂无已确认流水").FontSize(13).TextColor(theme.TextMuted)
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
				ui.Text(c, FormatMinor(&entry.AmountMinor, currency)).TextColor(theme.TextMuted)
			})
		}
	})
}
