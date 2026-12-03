package render

import (
	"fmt"
	"math"

	"yunshu/internal/app"
)

func renderAnnualReviewSVG(r app.AnnualReviewReport, req RenderRequest, p Palette, asOf, scope string, warnings []string) ([]byte, int) {
	const pad = 40.0
	w := float64(req.Width) - 2*pad
	categories := r.TopCategories[:min(5, len(r.TopCategories))]
	categoryHeight := float64(62 + max(1, len(categories))*46)
	height := int(136 + 108 + 16 + 234 + 16 + categoryHeight + 16 + 94 + 72)
	c := newSVGCanvas(req.Width, height, p)
	y := c.header("年度财务年鉴", "已确认收支 · 人民币", req.Period, asOf)
	cardW := (w - 24) / 3
	rate := "储蓄率 · 无收入基数"
	if r.TotalIncomeMinor > 0 {
		rate = "储蓄率 " + formatPct(float64(r.SavingsRateBp)/10000)
	}
	netColor := p.Emerald
	if r.NetSavingsMinor < 0 {
		netColor = p.Rose
	}
	kpiValue := func(v int64) string {
		value := formatMinor(v, "CNY")
		if estimateTextWidth(value, 26) > cardW-36 {
			return formatCompactMinor(v, "CNY")
		}
		return value
	}
	c.kpiCard(pad, y, cardW, 108, "全年总收入", kpiValue(r.TotalIncomeMinor), fmt.Sprintf("有记录的月份 %d / 12", r.ActiveMonths), p.Emerald)
	c.kpiCard(pad+cardW+12, y, cardW, 108, "全年总支出", kpiValue(r.TotalExpenseMinor), "已冲抵退款", p.Rose)
	c.kpiCard(pad+2*(cardW+12), y, cardW, 108, "净结余", kpiValue(r.NetSavingsMinor), rate, netColor)
	y += 124
	c.card(pad, y, w, 234)
	c.text(pad+22, y+34, "月度收支", 16, "700", p.Ink, "start", false)
	c.badgeRight(pad+w-90, y+14, "收入", p.EmeraldSoft, p.Emerald)
	c.badgeRight(pad+w-22, y+14, "支出", p.RoseSoft, p.Rose)
	drawAnnualMonths(c, pad+22, y+54, w-44, 140, r.MonthlySeries)
	if r.ActiveMonths == 0 {
		c.text(pad+w/2, y+120, "本年度暂无已确认收支记录", 14, "500", p.Muted, "middle", false)
	}
	y += 250
	c.card(pad, y, w, categoryHeight)
	c.text(pad+22, y+34, "Top 5 支出分类占比", 16, "700", p.Ink, "start", false)
	if len(categories) == 0 {
		c.text(pad+22, y+76, "本年度暂无分类净支出", 13, "500", p.Muted, "start", false)
	}
	for i, cat := range categories {
		name := cat.CategoryName
		if req.RedactSensitive {
			name = fmt.Sprintf("分类 #%d", i+1)
		}
		share := float64(cat.ShareBp) / 10000
		c.horizontalBarRow(pad+22, y+54+float64(i)*46, w-44, truncateRunes(name, 15), formatMinor(cat.ExpenseMinor, "CNY")+"  ·  "+formatPct(share), share, p.SeriesPalette[i])
	}
	y += categoryHeight + 16
	c.card(pad, y, w, 94)
	c.text(pad+22, y+30, "事业总收入", 15, "700", p.Ink, "start", false)
	c.text(pad+22, y+68, kpiValue(r.Ventures.TotalRevenueMinor), 24, "700", p.Cobalt, "start", true)
	label := fmt.Sprintf("共 %d 项事业", r.Ventures.VentureCount)
	if r.Ventures.TopVentureName != "" {
		if req.RedactSensitive {
			label += " · 名称已脱敏"
		} else {
			label += " · 收入最高：" + truncateRunes(r.Ventures.TopVentureName, 14)
		}
	}
	c.text(pad+w-22, y+65, label, 13, "500", p.Muted, "end", false)
	c.footer(y+110, scope, warnings)
	return c.finish(), height
}

// Income and net expense share a zero line; refund-heavy months extend below it.
func drawAnnualMonths(c *svgCanvas, x, y, w, h float64, months []app.AnnualMonthPoint) {
	var hi, lo int64
	for _, m := range months {
		hi = max(hi, m.IncomeMinor, m.ExpenseMinor)
		lo = min(lo, m.ExpenseMinor)
	}
	span := max(1.0, float64(hi)-float64(lo))
	base := y + h*float64(hi)/span
	if hi == 0 && lo == 0 {
		base = y + h
	}
	// Reserve a gutter for the shared CNY scale, including a negative refund tick.
	axisX := x + 54
	tick := func(at float64, minor int64) {
		c.text(axisX-6, at+4, formatCompactMinor(minor, "CNY"), 10, "500", c.p.Muted, "end", true)
		c.line(axisX, at, x+w, at, c.p.GridLine, 1, "3 4")
	}
	if hi > 0 && base-y > 16 {
		tick(y, hi)
	}
	if lo < 0 && y+h-base > 16 {
		tick(y+h, lo)
	}
	c.text(axisX-6, base+4, "0", 10, "500", c.p.Muted, "end", true)
	c.line(axisX, base, x+w, base, c.p.Border, 1, "")
	w -= 54
	x = axisX
	slot := w / 12
	bar := math.Min(18, slot*0.32)
	for i, m := range months {
		cx := x + (float64(i)+0.5)*slot
		draw := func(left float64, minor int64, color string) {
			if minor == 0 {
				return
			}
			top := base - h*float64(minor)/span
			c.rect(left, min(base, top), bar, math.Abs(top-base), 2, color, "", 0)
		}
		draw(cx-bar-1, m.IncomeMinor, c.p.Emerald)
		draw(cx+1, m.ExpenseMinor, c.p.Rose)
		c.text(cx, y+h+22, fmt.Sprintf("%d月", i+1), 11, "500", c.p.Muted, "middle", true)
	}
}
