package main

import (
	"fmt"
	"log"
	"math"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/chart"
)

// Metrics is the small, confirmed-only payload returned by the bound service.
// Amounts are integer minor units so the view never recomputes money.
type Metrics struct {
	MonthConfirmedMinor int64
	DailyExpenseMinor   []int64
	GoalProgress        float32
}

// MetricsService is deliberately ordinary Go. mygo.Bind exposes Snapshot to
// the web side, while the native view calls the same method directly.
type MetricsService struct{}

func (MetricsService) Snapshot() Metrics {
	return Metrics{
		MonthConfirmedMinor: 119750,
		DailyExpenseMinor:   []int64{108800, 8800, 2150},
		GoalProgress:        0.84,
	}
}

type todayView struct {
	metrics MetricsService
}

func (s *todayView) view(c *ui.Context) {
	metrics := s.metrics.Snapshot()
	theme := c.Theme()
	ui.Column(c).Fill().Gap(20).Padding(32).Children(func() {
		ui.Text(c, "本月已确认").FontSize(15).TextColor(theme.TextMuted)
		ui.Text(c, formatCNY(metrics.MonthConfirmedMinor)).FontSize(30).Bold()

		ui.Text(c, "日支出趋势").FontSize(15).TextColor(theme.TextMuted).Margin(0, 0, 0, 8)
		lineChart(c, metrics.DailyExpenseMinor, theme)

		ui.Text(c, "目标完成").FontSize(15).TextColor(theme.TextMuted).Margin(0, 12, 0, 8)
		ringProgress(c, metrics.GoalProgress, theme)
	})
}

func formatCNY(minor int64) string {
	return fmt.Sprintf("¥%d.%02d", minor/100, minor%100)
}

func lineChart(c *ui.Context, values []int64, theme *ui.Theme) {
	yValues := make([]float64, len(values))
	for i, value := range values {
		yValues[i] = float64(value)
	}
	_, hi := chart.Extent(yValues...)
	y := chart.NewLinear(0, math.Max(hi, 1))
	x := make([]float32, len(values))
	yFractions := make([]float32, len(values))
	for i, value := range yValues {
		if len(values) > 1 {
			x[i] = float32(i) / float32(len(values)-1)
		}
		yFractions[i] = y.At(value)
	}

	chart.Plot(c, chart.Axes{}, func(area ui.Element) {
		area.Draw(func(p *ui.Painter, r ui.Rect) {
			p.StrokePath(chart.Line(r, x, yFractions, chart.CurveMonotone), 3, theme.Accent)
		})
	}).Height(150).Background(theme.Background).Radius(8)
}

func ringProgress(c *ui.Context, progress float32, theme *ui.Theme) {
	ui.Box(c).Size(112, 112).Draw(func(p *ui.Painter, r ui.Rect) {
		cx, cy := r.X+r.W/2, r.Y+r.H/2
		radius := min(r.W, r.H)/2 - 12
		background := (&ui.Path{}).Circle(cx, cy, radius)
		p.StrokePath(background, 12, theme.Border)
		progressPath := (&ui.Path{}).Circle(cx, cy, radius).Trim(0, progress)
		p.StrokePath(progressPath, 12, theme.Accent)
		p.Text(cx-20, cy+6, fmt.Sprintf("%d%%", int(progress*100)), 20, theme.Text)
	})
}

func min(a, b float32) float32 {
	if a < b {
		return a
	}
	return b
}

func main() {
	service := MetricsService{}
	mygo.Bind(service)
	app := &todayView{metrics: service}

	mygo.App.WhenReady(func() {
		mygo.NewWindow(mygo.WindowOptions{
			Title:   "云枢 Native Spike",
			Width:   480,
			Height:  560,
			Content: ui.View(app.view),
		})
	})

	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
