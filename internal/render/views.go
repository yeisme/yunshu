package render

import (
	"fmt"
	"math"
	"strings"
)

type categoryBarItem struct {
	Name        string
	AmountMinor int64
	EntryCount  int
	Share       float64
}

type merchantRankItem struct {
	Name        string
	Category    string
	AmountMinor int64
	EntryCount  int
	Share       float64
}

type monthlyOverviewData struct {
	Period         string
	Currency       string
	AsOf           string
	DataScope      string
	Warnings       []string
	HasData        bool
	IncomeMinor    int64
	ExpenseMinor   int64
	NetMinor       int64
	ConfirmedCount int
	PendingCount   int
	PendingMinor   int64
	TopCategories  []categoryBarItem
}

func renderMonthlyOverviewSVG(d monthlyOverviewData, width int, p Palette) ([]byte, int) {
	pad := 40.0
	innerW := float64(width) - pad*2
	footerH := 56
	if len(d.Warnings) > 0 {
		footerH = 74
	}

	if !d.HasData {
		height := 420 + footerH
		c := newSVGCanvas(width, height, p)
		y := c.header("月度收支总览", "已确认收支 KPI 与支出分类结构", d.Period, d.AsOf)
		c.emptyStateCard(pad, y, innerW, 240, "本期暂无已确认收支记录", "导入账单或记账确认后，此处将展示月度收支总览与分类占比。")
		c.footer(y+264, d.DataScope, d.Warnings)
		return c.finish(), height
	}

	rowCount := len(d.TopCategories)
	if rowCount == 0 {
		rowCount = 1
	}
	catCardH := 64.0 + float64(rowCount)*50.0 + 16.0
	if d.PendingCount > 0 {
		catCardH += 44.0
	}
	height := int(136+114+20+catCardH+24) + footerH
	c := newSVGCanvas(width, height, p)
	y := c.header("月度收支总览", "已确认现金流口径 · 总收入、总支出、净结余与 Top 5 分类", d.Period, d.AsOf)

	// 3 KPI cards
	gap := 16.0
	kpiW := (innerW - gap*2) / 3.0
	kpiH := 112.0
	c.kpiCard(pad, y, kpiW, kpiH, "总收入", formatMinor(d.IncomeMinor, d.Currency), fmt.Sprintf("已确认 %d 笔收支", d.ConfirmedCount), p.Emerald)
	c.kpiCard(pad+kpiW+gap, y, kpiW, kpiH, "总支出", formatMinor(d.ExpenseMinor, d.Currency), "含退款净冲抵", p.Rose)
	netAccent := p.Emerald
	if d.NetMinor < 0 {
		netAccent = p.Rose
	}
	var savingsSub string
	if d.IncomeMinor > 0 {
		savingsRate := float64(d.NetMinor) / float64(d.IncomeMinor)
		savingsSub = "储蓄率 " + formatPct(savingsRate)
	} else {
		savingsSub = "净结余 = 收入 - 支出"
	}
	c.kpiCard(pad+(kpiW+gap)*2, y, kpiW, kpiH, "净结余", formatSignedMinor(d.NetMinor, d.Currency), savingsSub, netAccent)

	y += kpiH + 20
	c.card(pad, y, innerW, catCardH)
	c.text(pad+22, y+34, "Top 5 支出分类占比", 16, "700", p.Ink, "start", false)
	c.text(pad+innerW-22, y+34, fmt.Sprintf("合计支出 %s", formatMinor(d.ExpenseMinor, d.Currency)), 12.5, "500", p.Muted, "end", true)

	rowY := y + 56
	if len(d.TopCategories) == 0 {
		c.text(pad+22, rowY+20, "本期无支出记录", 13.5, "500", p.Muted, "start", false)
		rowY += 50
	} else {
		for idx, cat := range d.TopCategories {
			color := p.SeriesPalette[idx%len(p.SeriesPalette)]
			right := fmt.Sprintf("%s  ·  %s  (%d笔)", formatMinor(cat.AmountMinor, d.Currency), formatPct(cat.Share), cat.EntryCount)
			c.horizontalBarRow(pad+22, rowY, innerW-44, cat.Name, right, cat.Share, color)
			rowY += 50
		}
	}

	if d.PendingCount > 0 {
		bannerY := rowY + 6
		c.rect(pad+22, bannerY, innerW-44, 34, 8, p.AmberSoft, "", 0)
		bannerText := fmt.Sprintf("待确认提醒：本期另有 %d 笔未确认记录（合计 %s），未计入以上统计", d.PendingCount, formatMinor(d.PendingMinor, d.Currency))
		c.text(pad+34, bannerY+21, bannerText, 12.5, "600", p.Amber, "start", true)
	}

	c.footer(y+catCardH+22, d.DataScope, d.Warnings)
	return c.finish(), height
}

type categoryBreakdownData struct {
	Period            string
	Currency          string
	AsOf              string
	DataScope         string
	Warnings          []string
	HasData           bool
	TotalExpenseMinor int64
	ConfirmedCount    int
	PendingCount      int
	Categories        []categoryBarItem
	TopMerchants      []merchantRankItem
}

func renderCategoryBreakdownSVG(d categoryBreakdownData, width int, p Palette) ([]byte, int) {
	pad := 40.0
	innerW := float64(width) - pad*2
	footerH := 56
	if len(d.Warnings) > 0 {
		footerH = 74
	}

	if !d.HasData {
		height := 420 + footerH
		c := newSVGCanvas(width, height, p)
		y := c.header("分类构成分析", "支出分类环形占比与 Top 3 商户", d.Period, d.AsOf)
		c.emptyStateCard(pad, y, innerW, 240, "本期暂无支出分类数据", "确认支出交易后，此处将展示分类环形图与高频商户分布。")
		c.footer(y+264, d.DataScope, d.Warnings)
		return c.finish(), height
	}

	mainCardH := 330.0
	if len(d.Categories) > 6 {
		mainCardH = 330.0 + float64(len(d.Categories)-6)*36.0
	}
	merchCardH := 148.0
	height := int(136+mainCardH+18+merchCardH+24) + footerH
	c := newSVGCanvas(width, height, p)
	y := c.header("分类构成分析", "已确认支出环形分布、图例占比排行与 Top 3 商户", d.Period, d.AsOf)

	// Donut + Legend Card
	c.card(pad, y, innerW, mainCardH)
	c.text(pad+22, y+34, "分类占比构成", 16, "700", p.Ink, "start", false)
	c.text(pad+innerW-22, y+34, fmt.Sprintf("共 %d 笔支出", d.ConfirmedCount), 12.5, "500", p.Muted, "end", true)

	donutAreaW := innerW * 0.40
	if donutAreaW < 230 {
		donutAreaW = 230
	}
	if donutAreaW > 340 {
		donutAreaW = 340
	}
	cx := pad + donutAreaW/2 + 12
	cy := y + 186
	rOuter := 102.0
	rInner := 62.0

	startDeg := 0.0
	for idx, cat := range d.Categories {
		sweep := cat.Share * 360.0
		if sweep <= 0.1 {
			continue
		}
		endDeg := startDeg + sweep
		color := p.SeriesPalette[idx%len(p.SeriesPalette)]
		dPath := donutArcPath(cx, cy, rOuter, rInner, startDeg, endDeg)
		if dPath != "" {
			c.path(dPath, color, p.Card, 1.5, "")
		}
		startDeg = endDeg
	}
	// Center metric inside donut
	c.text(cx, cy-6, "总支出", 12, "500", p.Muted, "middle", false)
	c.text(cx, cy+18, formatCompactMinor(d.TotalExpenseMinor, d.Currency), 20, "700", p.Ink, "middle", true)

	// Legend list on right side
	legX := pad + donutAreaW + 24
	legW := innerW - donutAreaW - 46
	legY := y + 66
	for idx, cat := range d.Categories {
		color := p.SeriesPalette[idx%len(p.SeriesPalette)]
		c.circle(legX+6, legY+9, 5.5, color, "", 0)
		rightText := fmt.Sprintf("%s  ·  %s", formatMinor(cat.AmountMinor, d.Currency), formatPct(cat.Share))
		availLabelW := (legW - 20) - estimateTextWidth(rightText, 13) - 14.0
		c.text(legX+20, legY+13, truncateToWidth(cat.Name, availLabelW, 13.5), 13.5, "600", p.Ink, "start", false)
		c.text(legX+legW, legY+13, rightText, 13, "600", p.InkSecondary, "end", true)
		c.rect(legX+20, legY+22, legW-20, 6, 3, p.Track, "", 0)
		fillW := (legW - 20) * cat.Share
		if fillW > 0 && fillW < 5 {
			fillW = 5
		}
		if fillW > 0 {
			c.rect(legX+20, legY+22, fillW, 6, 3, color, "", 0)
		}
		legY += 40
	}

	// Top 3 Merchants Card
	my := y + mainCardH + 18
	c.card(pad, my, innerW, merchCardH)
	c.text(pad+22, my+34, "Top 3 支出商户", 16, "700", p.Ink, "start", false)
	if len(d.TopMerchants) == 0 {
		c.text(pad+22, my+78, "暂无可统计的商户名称", 13.5, "400", p.Muted, "start", false)
	} else {
		gap := 14.0
		colW := (innerW - 44 - gap*2) / 3.0
		for idx, m := range d.TopMerchants {
			if idx >= 3 {
				break
			}
			mx := pad + 22 + float64(idx)*(colW+gap)
			c.rect(mx, my+52, colW, 76, 10, p.CardSubtle, p.Border, 1)
			prefix := fmt.Sprintf("#%d  ", idx+1)
			availMerchW := (colW - 28) - estimateTextWidth(prefix, 13.5) - 4.0
			c.text(mx+14, my+76, prefix+truncateToWidth(m.Name, availMerchW, 13.5), 13.5, "700", p.Ink, "start", false)
			c.text(mx+14, my+102, formatMinor(m.AmountMinor, d.Currency), 17, "700", p.Rose, "start", true)
			c.text(mx+colW-14, my+102, fmt.Sprintf("%d笔 · %s", m.EntryCount, formatPct(m.Share)), 11.5, "500", p.Muted, "end", true)
		}
	}

	c.footer(my+merchCardH+22, d.DataScope, d.Warnings)
	return c.finish(), height
}

type cashflowMonthPoint struct {
	Month        string
	HasData      bool
	IncomeMinor  *int64
	ExpenseMinor *int64
	NetMinor     *int64
}

type cashflowTrendData struct {
	Period            string
	Currency          string
	AsOf              string
	DataScope         string
	Warnings          []string
	Months            int
	HasData           bool
	TotalIncomeMinor  int64
	TotalExpenseMinor int64
	TotalNetMinor     int64
	Series            []cashflowMonthPoint
}

func renderCashflowTrendSVG(d cashflowTrendData, width int, p Palette) ([]byte, int) {
	pad := 40.0
	innerW := float64(width) - pad*2
	footerH := 56
	if len(d.Warnings) > 0 {
		footerH = 74
	}

	if !d.HasData {
		height := 420 + footerH
		c := newSVGCanvas(width, height, p)
		y := c.header(fmt.Sprintf("近 %d 月现金流趋势", d.Months), "月度收入/支出双柱与净结余折线（缺失月份断线不补零）", d.Period, d.AsOf)
		c.emptyStateCard(pad, y, innerW, 240, "统计区间内暂无已确认现金流", "确认账单记录后，此处将按月展示收入、支出及净结余变化趋势。")
		c.footer(y+264, d.DataScope, d.Warnings)
		return c.finish(), height
	}

	chartCardH := 370.0
	height := int(136+104+18+chartCardH+24) + footerH
	c := newSVGCanvas(width, height, p)
	y := c.header(fmt.Sprintf("近 %d 月现金流趋势", d.Months), "月度收入/支出双柱与净结余折线（缺失月份严格断线不补零）", d.Period, d.AsOf)

	// Summary KPI strip
	gap := 16.0
	kpiW := (innerW - gap*2) / 3.0
	kpiH := 102.0
	c.kpiCard(pad, y, kpiW, kpiH, fmt.Sprintf("近 %d 月累计收入", d.Months), formatMinor(d.TotalIncomeMinor, d.Currency), "", p.Emerald)
	c.kpiCard(pad+kpiW+gap, y, kpiW, kpiH, fmt.Sprintf("近 %d 月累计支出", d.Months), formatMinor(d.TotalExpenseMinor, d.Currency), "", p.Rose)
	netAccent := p.Emerald
	if d.TotalNetMinor < 0 {
		netAccent = p.Rose
	}
	c.kpiCard(pad+(kpiW+gap)*2, y, kpiW, kpiH, fmt.Sprintf("近 %d 月累计结余", d.Months), formatSignedMinor(d.TotalNetMinor, d.Currency), "", netAccent)

	cy := y + kpiH + 18
	c.card(pad, cy, innerW, chartCardH)

	// Legend at top of chart card
	c.text(pad+22, cy+34, "月度收支与结余走势", 15.5, "700", p.Ink, "start", false)
	lx := pad + innerW - 22
	c.text(lx, cy+33, "净结余", 12, "600", p.Cobalt, "end", false)
	c.line(lx-66, cy+29, lx-46, cy+29, p.Cobalt, 2.5, "")
	c.text(lx-84, cy+33, "支出", 12, "600", p.Rose, "end", false)
	c.rect(lx-126, cy+23, 12, 12, 3, p.Rose, "", 0)
	c.text(lx-144, cy+33, "收入", 12, "600", p.Emerald, "end", false)
	c.rect(lx-186, cy+23, 12, 12, 3, p.Emerald, "", 0)

	// Compute Y-axis bounds across all non-nil values (income, expense, net)
	var maxVal int64 = 10000 // minimum ¥100 scale
	var minVal int64 = 0
	for _, pt := range d.Series {
		if !pt.HasData {
			continue
		}
		if pt.IncomeMinor != nil && *pt.IncomeMinor > maxVal {
			maxVal = *pt.IncomeMinor
		}
		if pt.ExpenseMinor != nil && *pt.ExpenseMinor > maxVal {
			maxVal = *pt.ExpenseMinor
		}
		if pt.NetMinor != nil {
			if *pt.NetMinor > maxVal {
				maxVal = *pt.NetMinor
			}
			if *pt.NetMinor < minVal {
				minVal = *pt.NetMinor
			}
		}
	}
	// Add 15% headroom
	maxVal = maxVal + maxVal/6
	if minVal < 0 {
		minVal = minVal + minVal/6
	}
	span := float64(maxVal - minVal)
	if span <= 0 {
		span = 1
	}

	plotX := pad + 82
	plotY := cy + 58
	plotW := innerW - 108
	plotH := 246.0

	valToY := func(v int64) float64 {
		ratio := float64(v-minVal) / span
		return plotY + plotH - ratio*plotH
	}
	zeroY := valToY(0)

	// 4 horizontal gridlines
	for i := 0; i <= 4; i++ {
		frac := float64(i) / 4.0
		gv := minVal + int64(math.Round(frac*span))
		gy := valToY(gv)
		c.line(plotX, gy, plotX+plotW, gy, p.GridLine, 1, "3,3")
		c.text(plotX-10, gy+4, formatCompactMinor(gv, d.Currency), 11, "500", p.Muted, "end", true)
	}
	// Solid zero baseline
	c.line(plotX, zeroY, plotX+plotW, zeroY, p.Border, 1.5, "")

	n := len(d.Series)
	slotW := plotW / float64(max(1, n))
	barW := math.Min(22.0, slotW*0.28)
	if barW < 8 {
		barW = 8
	}

	// Draw bars & collect net polyline segments (strictly breaking on !pt.HasData)
	type xy struct{ x, y float64 }
	var segments [][]xy
	var curSeg []xy

	for i, pt := range d.Series {
		centerX := plotX + slotW*(float64(i)+0.5)
		monthLabel := pt.Month
		if len(monthLabel) == 7 {
			monthLabel = monthLabel[2:] // YY-MM
		}
		c.text(centerX, plotY+plotH+22, monthLabel, 11.5, "600", p.Muted, "middle", true)

		if !pt.HasData {
			// Strictly break polyline; render honest "缺失" hint instead of zero bar
			if len(curSeg) > 0 {
				segments = append(segments, curSeg)
				curSeg = nil
			}
			c.text(centerX, plotY+plotH+38, "无数据", 10, "500", p.Muted, "middle", false)
			continue
		}

		if pt.IncomeMinor != nil && *pt.IncomeMinor > 0 {
			barTop := valToY(*pt.IncomeMinor)
			c.rect(centerX-barW-2, barTop, barW, zeroY-barTop, 3, p.Emerald, "", 0)
		}
		if pt.ExpenseMinor != nil && *pt.ExpenseMinor > 0 {
			barTop := valToY(*pt.ExpenseMinor)
			c.rect(centerX+2, barTop, barW, zeroY-barTop, 3, p.Rose, "", 0)
		}
		if pt.NetMinor != nil {
			curSeg = append(curSeg, xy{x: centerX, y: valToY(*pt.NetMinor)})
		} else if len(curSeg) > 0 {
			segments = append(segments, curSeg)
			curSeg = nil
		}
	}
	if len(curSeg) > 0 {
		segments = append(segments, curSeg)
	}

	// Draw net trend segments (each contiguous segment is its own path)
	for _, seg := range segments {
		if len(seg) >= 2 {
			var pathBuf strings.Builder
			for idx, pt := range seg {
				if idx == 0 {
					fmt.Fprintf(&pathBuf, "M %.2f %.2f", pt.x, pt.y)
				} else {
					fmt.Fprintf(&pathBuf, " L %.2f %.2f", pt.x, pt.y)
				}
			}
			c.path(pathBuf.String(), "", p.Cobalt, 2.5, "")
		}
		for _, pt := range seg {
			c.circle(pt.x, pt.y, 4.5, p.Card, p.Cobalt, 2.5)
		}
	}

	c.footer(cy+chartCardH+22, d.DataScope, d.Warnings)
	return c.finish(), height
}

type assetClassItem struct {
	Class       string
	Label       string
	AmountMinor int64
	Share       float64
}

type currencyExposureRow struct {
	Currency            string
	CnyAssetsMinor      int64
	CnyLiabilitiesMinor int64
	CnyNetMinor         int64
	AssetCount          int
	LiabilityCount      int
	Share               float64
	FXMissing           bool
}

type accountSummaryRow struct {
	Name        string
	AccountType string
	Currency    string
	Last4       string
	AssetCount  int
	TotalMinor  int64
}

type balanceSheetData struct {
	Currency         string
	AsOf             string
	DataScope        string
	Warnings         []string
	HasData          bool
	NetWorthMinor    int64
	AssetsMinor      int64
	LiabilitiesMinor int64
	LiquidMinor      int64
	AssetClasses     []assetClassItem
	Exposures        []currencyExposureRow
	Accounts         []accountSummaryRow
}

func renderBalanceSheetSVG(d balanceSheetData, width int, p Palette) ([]byte, int) {
	pad := 40.0
	innerW := float64(width) - pad*2
	footerH := 56
	if len(d.Warnings) > 0 {
		footerH = 74
	}

	if !d.HasData {
		height := 420 + footerH
		c := newSVGCanvas(width, height, p)
		y := c.header("资产负债全景", "净值、资产分类结构、币种敞口与账户摘要", "实时快照", d.AsOf)
		c.emptyStateCard(pad, y, innerW, 240, "暂无资产负债记录", "添加资产估值或负债条目后，此处将展示净值结构与币种敞口。")
		c.footer(y+264, d.DataScope, d.Warnings)
		return c.finish(), height
	}

	stackCardH := 138.0
	expRows := max(1, min(len(d.Exposures), 5))
	acctRows := max(1, min(len(d.Accounts), 5))
	bottomCardH := 58.0 + float64(max(expRows, acctRows))*40.0 + 14.0
	height := int(136+112+18+stackCardH+18+bottomCardH+24) + footerH
	c := newSVGCanvas(width, height, p)
	y := c.header("资产负债全景", "人民币折算净值、资产分类堆叠分布、币种敞口与活跃账户摘要", "实时快照", d.AsOf)

	// 3 KPI Cards
	gap := 16.0
	kpiW := (innerW - gap*2) / 3.0
	kpiH := 112.0
	nwAccent := p.Cobalt
	if d.NetWorthMinor < 0 {
		nwAccent = p.Rose
	}
	c.kpiCard(pad, y, kpiW, kpiH, "净资产", formatSignedMinor(d.NetWorthMinor, d.Currency), fmt.Sprintf("流动资产 %s", formatCompactMinor(d.LiquidMinor, d.Currency)), nwAccent)
	c.kpiCard(pad+kpiW+gap, y, kpiW, kpiH, "总资产", formatMinor(d.AssetsMinor, d.Currency), fmt.Sprintf("%d 类资产构成", len(d.AssetClasses)), p.Emerald)
	c.kpiCard(pad+(kpiW+gap)*2, y, kpiW, kpiH, "总负债", formatMinor(d.LiabilitiesMinor, d.Currency), "含分期与信用负债", p.Rose)

	// Stacked Asset Class Bar Card
	sy := y + kpiH + 18
	c.card(pad, sy, innerW, stackCardH)
	c.text(pad+22, sy+34, "资产分类堆叠分布", 15.5, "700", p.Ink, "start", false)

	barX := pad + 22
	barY := sy + 52
	barW := innerW - 44
	c.rect(barX, barY, barW, 24, 6, p.Track, "", 0)
	curX := barX
	for idx, cls := range d.AssetClasses {
		segW := barW * cls.Share
		if segW <= 0.5 {
			continue
		}
		color := p.SeriesPalette[idx%len(p.SeriesPalette)]
		rx := 0.0
		if idx == 0 || idx == len(d.AssetClasses)-1 {
			rx = 4.0
		}
		c.rect(curX, barY, segW, 24, rx, color, "", 0)
		curX += segW
	}

	// Legend pills under stacked bar
	legX := barX
	legY := sy + 104
	for idx, cls := range d.AssetClasses {
		if idx >= 6 {
			break
		}
		color := p.SeriesPalette[idx%len(p.SeriesPalette)]
		itemText := fmt.Sprintf("%s %s", cls.Label, formatPct(cls.Share))
		c.circle(legX+5, legY-4, 4.5, color, "", 0)
		c.text(legX+15, legY, itemText, 12, "600", p.InkSecondary, "start", true)
		legX += estimateTextWidth(itemText, 12) + 32
		if legX > pad+innerW-100 {
			break
		}
	}

	// Bottom two columns: Currency Exposure | Account Summary
	by := sy + stackCardH + 18
	colW := (innerW - gap) / 2.0
	c.card(pad, by, colW, bottomCardH)
	c.text(pad+20, by+34, "币种敞口 (CNY 折算)", 15, "700", p.Ink, "start", false)
	if len(d.Exposures) == 0 {
		c.text(pad+20, by+72, "暂无币种敞口数据", 13, "400", p.Muted, "start", false)
	} else {
		ry := by + 62
		for idx, ex := range d.Exposures {
			if idx >= 5 {
				break
			}
			label := ex.Currency
			if ex.FXMissing {
				label += " (缺汇率)"
			}
			c.text(pad+20, ry+14, label, 13.5, "700", p.Ink, "start", false)
			c.text(pad+colW-20, ry+14, fmt.Sprintf("%s  ·  %s", formatSignedMinor(ex.CnyNetMinor, d.Currency), formatPct(ex.Share)), 12.5, "600", p.InkSecondary, "end", true)
			c.rect(pad+20, ry+22, colW-40, 5, 2.5, p.Track, "", 0)
			fillW := (colW - 40) * math.Max(0, math.Min(1, ex.Share))
			if fillW > 0 {
				c.rect(pad+20, ry+22, fillW, 5, 2.5, p.SeriesPalette[idx%len(p.SeriesPalette)], "", 0)
			}
			ry += 40
		}
	}

	ax := pad + colW + gap
	c.card(ax, by, colW, bottomCardH)
	c.text(ax+20, by+34, "账户摘要", 15, "700", p.Ink, "start", false)
	if len(d.Accounts) == 0 {
		c.text(ax+20, by+72, "暂无关联活跃账户", 13, "400", p.Muted, "start", false)
	} else {
		ry := by + 62
		for idx, acct := range d.Accounts {
			if idx >= 5 {
				break
			}
			title := truncateRunes(acct.Name, 14)
			if acct.Last4 != "" {
				title += " (" + acct.Last4 + ")"
			}
			c.text(ax+20, ry+14, title, 13.5, "600", p.Ink, "start", false)
			c.text(ax+colW-20, ry+14, formatMinor(acct.TotalMinor, acct.Currency), 13, "600", p.InkSecondary, "end", true)
			c.text(ax+20, ry+30, fmt.Sprintf("%s · %s", accountTypeLabel(acct.AccountType), acct.Currency), 11, "400", p.Muted, "start", false)
			ry += 40
		}
	}

	c.footer(by+bottomCardH+22, d.DataScope, d.Warnings)
	return c.finish(), height
}

type shockCurvePoint struct {
	Month        int
	BalanceMinor int64
}

type shockCuttableRow struct {
	Label             string
	MonthlyMinor      int64
	ExtensionMonths   *float64
	PreventsDepletion bool
}

type shockRunwayData struct {
	Currency          string
	AsOf              string
	DataScope         string
	Warnings          []string
	HasData           bool
	UnavailableCause  string
	IncomeStopMonths  int
	RunwayMonths      *float64
	DepletionDate     string
	DepletionNote     string
	LiquidMinor       int64
	RigidMonthlyMinor int64
	MonthlyGapMinor   int64
	Curve             []shockCurvePoint
	Cuttables         []shockCuttableRow
	DeferrableGoals   []string
}

func renderShockRunwaySVG(d shockRunwayData, width int, p Palette) ([]byte, int) {
	pad := 40.0
	innerW := float64(width) - pad*2
	footerH := 56
	if len(d.Warnings) > 0 {
		footerH = 74
	}

	if !d.HasData {
		height := 420 + footerH
		c := newSVGCanvas(width, height, p)
		y := c.header("现金流压力测试", fmt.Sprintf("假设收入中断 %d 个月情景", d.IncomeStopMonths), "压力测试", d.AsOf)
		msg := d.UnavailableCause
		if msg == "" {
			msg = "缺少流动资产或刚性支出基线数据，暂无法计算安全垫 Runway。"
		}
		c.emptyStateCard(pad, y, innerW, 240, "压力测试数据尚未就绪", msg)
		c.footer(y+264, d.DataScope, d.Warnings)
		return c.finish(), height
	}

	chartCardH := 280.0
	cutRows := max(1, min(len(d.Cuttables), 5))
	goalRows := max(1, min(len(d.DeferrableGoals), 5))
	bottomCardH := 58.0 + float64(max(cutRows, goalRows))*36.0 + 16.0
	height := int(136+116+18+chartCardH+18+bottomCardH+24) + footerH
	c := newSVGCanvas(width, height, p)
	y := c.header("现金流压力测试", fmt.Sprintf("假设收入中断 %d 个月 · 资金安全垫 Runway 与应急缓冲", d.IncomeStopMonths), "压力测试", d.AsOf)

	// Top KPI Row: Big Runway KPI + Liquid + Rigid Burn
	gap := 16.0
	kpiW := (innerW - gap*2) / 3.0
	kpiH := 116.0

	runwayText := "> 24 个月"
	runwayAccent := p.Emerald
	if d.RunwayMonths != nil {
		runwayText = fmt.Sprintf("%.1f 个月", *d.RunwayMonths)
		if *d.RunwayMonths < 3 {
			runwayAccent = p.Rose
		} else if *d.RunwayMonths < 6 {
			runwayAccent = p.Amber
		}
	}
	runwaySub := d.DepletionNote
	if d.DepletionDate != "" {
		runwaySub = "预计耗尽日 " + d.DepletionDate
	}
	c.kpiCard(pad, y, kpiW, kpiH, "资金安全垫 Runway", runwayText, runwaySub, runwayAccent)
	c.kpiCard(pad+kpiW+gap, y, kpiW, kpiH, "可用流动资产", formatMinor(d.LiquidMinor, d.Currency), "高流动性现金/活期", p.Cobalt)
	c.kpiCard(pad+(kpiW+gap)*2, y, kpiW, kpiH, "刚性月支出", formatMinor(d.RigidMonthlyMinor, d.Currency), fmt.Sprintf("月度现金缺口 %s", formatCompactMinor(d.MonthlyGapMinor, d.Currency)), p.Rose)

	// Depletion Curve Card
	cy := y + kpiH + 18
	c.card(pad, cy, innerW, chartCardH)
	c.text(pad+22, cy+34, "流动资金耗尽曲线", 15.5, "700", p.Ink, "start", false)
	c.text(pad+innerW-22, cy+34, fmt.Sprintf("0 → %d 月模拟余额", len(d.Curve)-1), 12, "500", p.Muted, "end", true)

	plotX := pad + 82
	plotY := cy + 54
	plotW := innerW - 108
	plotH := 180.0

	var maxBal int64 = d.LiquidMinor
	if maxBal <= 0 {
		maxBal = 10000
	}
	for _, pt := range d.Curve {
		if pt.BalanceMinor > maxBal {
			maxBal = pt.BalanceMinor
		}
	}
	maxBal = maxBal + maxBal/8

	for i := 0; i <= 3; i++ {
		frac := float64(i) / 3.0
		gv := int64(math.Round(frac * float64(maxBal)))
		gy := plotY + plotH - frac*plotH
		c.line(plotX, gy, plotX+plotW, gy, p.GridLine, 1, "3,3")
		c.text(plotX-10, gy+4, formatCompactMinor(gv, d.Currency), 11, "500", p.Muted, "end", true)
	}
	c.line(plotX, plotY+plotH, plotX+plotW, plotY+plotH, p.Border, 1.5, "")

	if len(d.Curve) >= 2 {
		var linePath, areaPath strings.Builder
		denom := float64(len(d.Curve) - 1)
		for idx, pt := range d.Curve {
			px := plotX + plotW*(float64(idx)/denom)
			py := plotY + plotH - (float64(max(int64(0), pt.BalanceMinor))/float64(maxBal))*plotH
			if idx == 0 {
				fmt.Fprintf(&linePath, "M %.2f %.2f", px, py)
				fmt.Fprintf(&areaPath, "M %.2f %.2f L %.2f %.2f", px, plotY+plotH, px, py)
			} else {
				fmt.Fprintf(&linePath, " L %.2f %.2f", px, py)
				fmt.Fprintf(&areaPath, " L %.2f %.2f", px, py)
			}
			if idx == len(d.Curve)-1 {
				fmt.Fprintf(&areaPath, " L %.2f %.2f Z", px, plotY+plotH)
			}
			// X-axis tick labels (every 1 or 2 months)
			step := 1
			if len(d.Curve) > 10 {
				step = 2
			}
			if len(d.Curve) > 18 {
				step = 3
			}
			if idx%step == 0 || idx == len(d.Curve)-1 {
				c.text(px, plotY+plotH+20, fmt.Sprintf("M%d", pt.Month), 11, "600", p.Muted, "middle", true)
			}
		}
		c.path(areaPath.String(), p.CobaltSoft, "", 0, "")
		c.path(linePath.String(), "", p.Cobalt, 2.5, "")
	}

	// Bottom two columns: Cuttable Categories | Deferrable Goals
	by := cy + chartCardH + 18
	colW := (innerW - gap) / 2.0
	c.card(pad, by, colW, bottomCardH)
	c.text(pad+20, by+34, "可削减分类缓冲", 15, "700", p.Ink, "start", false)
	if len(d.Cuttables) == 0 {
		c.text(pad+20, by+70, "暂无可识别的弹性消费分类", 13, "400", p.Muted, "start", false)
	} else {
		ry := by + 62
		for idx, cut := range d.Cuttables {
			if idx >= 5 {
				break
			}
			c.text(pad+20, ry+14, truncateRunes(cut.Label, 14), 13.5, "600", p.Ink, "start", false)
			ext := formatMinor(cut.MonthlyMinor, d.Currency) + "/月"
			if cut.PreventsDepletion {
				ext += " · 可避免见底"
			} else if cut.ExtensionMonths != nil && *cut.ExtensionMonths > 0 {
				ext += fmt.Sprintf(" · +%.1f月", *cut.ExtensionMonths)
			}
			c.text(pad+colW-20, ry+14, ext, 12.5, "600", p.Emerald, "end", true)
			ry += 36
		}
	}

	gx := pad + colW + gap
	c.card(gx, by, colW, bottomCardH)
	c.text(gx+20, by+34, "可顺延人生目标", 15, "700", p.Ink, "start", false)
	if len(d.DeferrableGoals) == 0 {
		c.text(gx+20, by+70, "当前无可顺延的活跃目标", 13, "400", p.Muted, "start", false)
	} else {
		ry := by + 62
		for idx, g := range d.DeferrableGoals {
			if idx >= 5 {
				break
			}
			c.circle(gx+26, ry+10, 4, p.Amber, "", 0)
			c.text(gx+38, ry+14, truncateRunes(g, 20), 13.5, "600", p.Ink, "start", false)
			c.badgeRight(gx+colW-20, ry-2, "可顺延", p.AmberSoft, p.Amber)
			ry += 36
		}
	}

	c.footer(by+bottomCardH+22, d.DataScope, d.Warnings)
	return c.finish(), height
}

type goalProgressRow struct {
	Name                 string
	Category             string
	SavedMinor           int64
	TargetMinor          int64
	RemainMinor          int64
	RequiredMonthlyMinor int64
	Pct                  float64
	TargetDate           string
	ProjectedDate        string
	FeasibilityTier      string
	FeasibilityLabel     string
}

type goalsProgressData struct {
	Currency            string
	AsOf                string
	DataScope           string
	Warnings            []string
	HasData             bool
	TotalSavedMinor     int64
	TotalTargetMinor    int64
	MonthlySurplusMinor int64
	Goals               []goalProgressRow
	AchievedCount       int
}

func renderGoalsProgressSVG(d goalsProgressData, width int, p Palette) ([]byte, int) {
	pad := 40.0
	innerW := float64(width) - pad*2
	footerH := 56
	if len(d.Warnings) > 0 {
		footerH = 74
	}

	if !d.HasData {
		height := 420 + footerH
		c := newSVGCanvas(width, height, p)
		y := c.header("人生目标进度板", "目标储蓄进度、资金缺口与预计达成日", "目标规划", d.AsOf)
		c.emptyStateCard(pad, y, innerW, 240, "暂无进行中的人生目标", "创建购房、购车、教育或备用金等目标后，此处将追踪达成进度。")
		c.footer(y+264, d.DataScope, d.Warnings)
		return c.finish(), height
	}

	rowH := 86.0
	visibleGoals := min(len(d.Goals), 8)
	listCardH := 56.0 + float64(max(1, visibleGoals))*rowH + 14.0
	height := int(136+104+18+listCardH+24) + footerH
	c := newSVGCanvas(width, height, p)
	y := c.header("人生目标进度板", "活跃目标储蓄进度、已存与目标金额、预计达成日", fmt.Sprintf("%d 个活跃目标", len(d.Goals)), d.AsOf)

	gap := 16.0
	kpiW := (innerW - gap*2) / 3.0
	kpiH := 102.0
	var overallPct float64
	if d.TotalTargetMinor > 0 {
		overallPct = float64(d.TotalSavedMinor) / float64(d.TotalTargetMinor)
	}
	c.kpiCard(pad, y, kpiW, kpiH, "目标累计已存", formatMinor(d.TotalSavedMinor, d.Currency), "总体达成率 "+formatPct(overallPct), p.Emerald)
	c.kpiCard(pad+kpiW+gap, y, kpiW, kpiH, "目标资金总额", formatMinor(d.TotalTargetMinor, d.Currency), fmt.Sprintf("已达成 %d 个历史目标", d.AchievedCount), p.Cobalt)
	surplusAccent := p.Emerald
	if d.MonthlySurplusMinor < 0 {
		surplusAccent = p.Rose
	}
	c.kpiCard(pad+(kpiW+gap)*2, y, kpiW, kpiH, "月度可用结余", formatSignedMinor(d.MonthlySurplusMinor, d.Currency), "用于目标定投分配", surplusAccent)

	ly := y + kpiH + 18
	c.card(pad, ly, innerW, listCardH)
	c.text(pad+22, ly+34, "目标进度明细", 15.5, "700", p.Ink, "start", false)

	ry := ly + 56
	for idx, g := range d.Goals {
		if idx >= 8 {
			break
		}
		if idx > 0 {
			c.line(pad+22, ry-8, pad+innerW-22, ry-8, p.GridLine, 1, "")
		}
		c.text(pad+22, ry+16, truncateRunes(g.Name, 22), 14.5, "700", p.Ink, "start", false)

		badgeBg, badgeFg := p.CobaltSoft, p.Cobalt
		switch g.FeasibilityTier {
		case "easy":
			badgeBg, badgeFg = p.EmeraldSoft, p.Emerald
		case "adjust":
			badgeBg, badgeFg = p.AmberSoft, p.Amber
		case "unreal":
			badgeBg, badgeFg = p.RoseSoft, p.Rose
		}
		if g.FeasibilityLabel != "" {
			c.badgeRight(pad+innerW-22, ry, g.FeasibilityLabel, badgeBg, badgeFg)
		}

		// Progress bar
		pct := math.Max(0, math.Min(1, g.Pct))
		barW := innerW - 44
		c.rect(pad+22, ry+30, barW, 10, 5, p.Track, "", 0)
		fillW := barW * pct
		if fillW > 0 && fillW < 6 {
			fillW = 6
		}
		if fillW > 0 {
			c.rect(pad+22, ry+30, fillW, 10, 5, p.SeriesPalette[idx%len(p.SeriesPalette)], "", 0)
		}

		// Sub-metrics under bar
		leftMeta := fmt.Sprintf("已存 %s / 目标 %s (%s)", formatMinor(g.SavedMinor, d.Currency), formatMinor(g.TargetMinor, d.Currency), formatPct(pct))
		c.text(pad+22, ry+60, leftMeta, 12, "500", p.InkSecondary, "start", true)

		dateStr := "预计达成日 待评估"
		if g.ProjectedDate != "" {
			dateStr = "预计达成 " + g.ProjectedDate
		} else if g.TargetDate != "" {
			dateStr = "目标日 " + g.TargetDate
		}
		c.text(pad+innerW-22, ry+60, dateStr, 12, "500", p.Muted, "end", true)

		ry += rowH
	}

	c.footer(ly+listCardH+22, d.DataScope, d.Warnings)
	return c.finish(), height
}

type subscriptionRow struct {
	MerchantName    string
	PlanName        string
	PriceMinor      *int64
	Currency        string
	BillingPeriod   string
	PeriodLabel     string
	NextRenewalDate string
	Status          string
	StatusLabel     string
}

type subscriptionsCalendarData struct {
	Currency          string
	AsOf              string
	DataScope         string
	Warnings          []string
	HasData           bool
	ActiveCount       int
	UnknownPriceCount int
	MonthlyFixedMinor int64
	AnnualFixedMinor  int64
	Items             []subscriptionRow
}

func renderSubscriptionsCalendarSVG(d subscriptionsCalendarData, width int, p Palette) ([]byte, int) {
	pad := 40.0
	innerW := float64(width) - pad*2
	footerH := 56
	if len(d.Warnings) > 0 {
		footerH = 74
	}

	if !d.HasData {
		height := 420 + footerH
		c := newSVGCanvas(width, height, p)
		y := c.header("订阅续费概览", "月均/年化固定成本与近期续费日程", "订阅管理", d.AsOf)
		c.emptyStateCard(pad, y, innerW, 240, "暂无订阅续费记录", "录入活跃订阅或导入账单识别周期扣款后，此处将展示固定成本与续费日历。")
		c.footer(y+264, d.DataScope, d.Warnings)
		return c.finish(), height
	}

	visibleItems := min(len(d.Items), 10)
	rowH := 56.0
	listCardH := 58.0 + float64(max(1, visibleItems))*rowH + 14.0
	height := int(136+104+18+listCardH+24) + footerH
	c := newSVGCanvas(width, height, p)
	y := c.header("订阅续费概览", "活跃订阅月均/年化固定成本与近期续费排期", fmt.Sprintf("%d 项活跃订阅", d.ActiveCount), d.AsOf)

	gap := 16.0
	kpiW := (innerW - gap*2) / 3.0
	kpiH := 102.0
	c.kpiCard(pad, y, kpiW, kpiH, "月均固定成本", formatMinor(d.MonthlyFixedMinor, d.Currency), "仅统计已知价格的活跃订阅", p.Cobalt)
	c.kpiCard(pad+kpiW+gap, y, kpiW, kpiH, "年化固定成本", formatMinor(d.AnnualFixedMinor, d.Currency), "按扣费周期折算全年", p.Rose)
	countSub := "全部价格已知"
	if d.UnknownPriceCount > 0 {
		countSub = fmt.Sprintf("其中 %d 项价格未知（未按 ¥0 计入）", d.UnknownPriceCount)
	}
	c.kpiCard(pad+(kpiW+gap)*2, y, kpiW, kpiH, "活跃订阅数", fmt.Sprintf("%d 项", d.ActiveCount), countSub, p.Emerald)

	ly := y + kpiH + 18
	c.card(pad, ly, innerW, listCardH)
	c.text(pad+22, ly+34, "近期续费列表", 15.5, "700", p.Ink, "start", false)
	c.text(pad+innerW-22, ly+34, "按最近续费时间排序", 12, "500", p.Muted, "end", false)

	ry := ly + 56
	for idx, item := range d.Items {
		if idx >= 10 {
			break
		}
		if idx > 0 {
			c.line(pad+22, ry-6, pad+innerW-22, ry-6, p.GridLine, 1, "")
		}
		// Period badge + price on right
		priceText := "价格未知"
		priceColor := p.Muted
		if item.PriceMinor != nil {
			priceText = formatMinor(*item.PriceMinor, item.Currency)
			priceColor = p.Ink
		}
		priceW := estimateTextWidth(priceText, 14.5)
		rightColBeforeBadge := math.Max(123.0, priceW+14.0)
		badgeRightX := pad + innerW - 22 - rightColBeforeBadge
		badgeW := estimateTextWidth(item.PeriodLabel, 12) + 20
		if badgeW < 48 {
			badgeW = 48
		}
		availTitleW := (badgeRightX - badgeW - 14.0) - (pad + 22)

		fullTitle := item.MerchantName
		if item.PlanName != "" {
			fullTitle += " · " + item.PlanName
		}
		c.text(pad+22, ry+18, truncateToWidth(fullTitle, availTitleW, 14), 14, "600", p.Ink, "start", false)

		renewText := "续费日未知"
		if item.NextRenewalDate != "" {
			renewText = "下次续费 " + item.NextRenewalDate
		}
		c.text(pad+22, ry+38, truncateToWidth(renewText+"  ·  "+item.StatusLabel, availTitleW, 11.5), 11.5, "400", p.Muted, "start", true)

		c.text(pad+innerW-22, ry+22, priceText, 14.5, "700", priceColor, "end", true)

		badgeBg, badgeFg := p.CobaltSoft, p.Cobalt
		switch item.BillingPeriod {
		case "yearly":
			badgeBg, badgeFg = p.AmberSoft, p.Amber
		case "weekly":
			badgeBg, badgeFg = p.RoseSoft, p.Rose
		case "quarterly", "half_yearly":
			badgeBg, badgeFg = p.EmeraldSoft, p.Emerald
		}
		c.badgeRight(badgeRightX, ry+10, item.PeriodLabel, badgeBg, badgeFg)

		ry += rowH
	}

	c.footer(ly+listCardH+22, d.DataScope, d.Warnings)
	return c.finish(), height
}

func accountTypeLabel(t string) string {
	switch t {
	case "bank":
		return "银行账户"
	case "card":
		return "信用卡"
	case "wallet":
		return "电子钱包"
	case "cash":
		return "现金"
	case "service":
		return "服务账户"
	case "investment":
		return "投资账户"
	default:
		return "其他账户"
	}
}

type ventureMonthBar struct {
	Month        string
	RevenueMinor int64
	CostMinor    int64
	NetMinor     int64
}

type ventureRankRow struct {
	Name               string
	Kind               string
	KindLabel          string
	Status             string
	StatusLabel        string
	RevenueMinor       int64
	CostMinor          int64
	NetMinor           int64
	PaybackBp          *int64
	RevenueTargetMinor *int64
	TargetProgressBp   *int64
	BarRatio           float64
}

type venturesOverviewData struct {
	Period               string
	Currency             string
	AsOf                 string
	DataScope            string
	Warnings             []string
	Months               int
	HasData              bool
	VentureCount         int
	ActiveCount          int
	PaidBackCount        int
	LifetimeRevenueMinor int64
	LifetimeCostMinor    int64
	LifetimeNetMinor     int64
	MonthRevenueMinor    int64
	MonthCostMinor       int64
	MonthNetMinor        int64
	MonthlySeries        []ventureMonthBar
	Ventures             []ventureRankRow
}

func renderVenturesOverviewSVG(d venturesOverviewData, width int, p Palette) ([]byte, int) {
	pad := 40.0
	innerW := float64(width) - pad*2
	footerH := 56
	if len(d.Warnings) > 0 {
		footerH = 74
	}

	if !d.HasData {
		height := 420 + footerH
		c := newSVGCanvas(width, height, p)
		y := c.header("事业收入与经营总览", "全部事业累计收入、月度趋势与净收益排行", d.Period, d.AsOf)
		c.emptyStateCard(pad, y, innerW, 240, "暂无事业记录", "创建内容、服务或产品事业并关联收支后，此处将展示累计收入与经营排行。")
		c.footer(y+264, d.DataScope, d.Warnings)
		return c.finish(), height
	}

	chartCardH := 284.0
	visibleVentures := min(len(d.Ventures), 8)
	rowH := 64.0
	rankCardH := 58.0 + float64(max(1, visibleVentures))*rowH + 14.0
	height := int(136+112+18+chartCardH+18+rankCardH+24) + footerH
	c := newSVGCanvas(width, height, p)
	y := c.header(
		"事业收入与经营总览",
		fmt.Sprintf("共 %d 项事业（%d 项活跃）· 全部事业收入、近 %d 月趋势与净收益排行", d.VentureCount, d.ActiveCount, d.Months),
		d.Period,
		d.AsOf,
	)

	// Top 3 KPI cards
	gap := 16.0
	kpiW := (innerW - gap*2) / 3.0
	kpiH := 112.0
	c.kpiCard(
		pad, y, kpiW, kpiH,
		"全部事业总收入",
		formatMinor(d.LifetimeRevenueMinor, d.Currency),
		fmt.Sprintf("累计成本 %s · 共 %d 项事业", formatCompactMinor(d.LifetimeCostMinor, d.Currency), d.VentureCount),
		p.Emerald,
	)
	c.kpiCard(
		pad+kpiW+gap, y, kpiW, kpiH,
		"本月事业收入",
		formatMinor(d.MonthRevenueMinor, d.Currency),
		fmt.Sprintf("%s 净收益 %s", d.Period, formatSignedMinor(d.MonthNetMinor, d.Currency)),
		p.Cobalt,
	)
	netAccent := p.Emerald
	if d.LifetimeNetMinor < 0 {
		netAccent = p.Rose
	}
	c.kpiCard(
		pad+(kpiW+gap)*2, y, kpiW, kpiH,
		"累计净收益",
		formatSignedMinor(d.LifetimeNetMinor, d.Currency),
		fmt.Sprintf("已回本 %d / %d 项事业", d.PaidBackCount, d.VentureCount),
		netAccent,
	)

	// Middle Card: Trailing N-month total venture revenue bar chart
	cy := y + kpiH + 18
	c.card(pad, cy, innerW, chartCardH)
	c.text(pad+22, cy+34, fmt.Sprintf("近 %d 月事业总收入趋势", d.Months), 15.5, "700", p.Ink, "start", false)
	rangeLabel := d.Period
	if len(d.MonthlySeries) > 0 {
		rangeLabel = fmt.Sprintf("%s ~ %s", d.MonthlySeries[0].Month, d.MonthlySeries[len(d.MonthlySeries)-1].Month)
	}
	c.text(pad+innerW-22, cy+34, rangeLabel, 12, "500", p.Muted, "end", true)

	plotX := pad + 82
	plotY := cy + 62
	plotW := innerW - 108
	plotH := 174.0

	var maxRev int64 = 10000 // minimum ¥100 scale
	for _, pt := range d.MonthlySeries {
		if pt.RevenueMinor > maxRev {
			maxRev = pt.RevenueMinor
		}
	}
	maxRev = maxRev + maxRev/5 // 20% headroom for numeric bar labels

	for i := 0; i <= 3; i++ {
		frac := float64(i) / 3.0
		gv := int64(math.Round(frac * float64(maxRev)))
		gy := plotY + plotH - frac*plotH
		c.line(plotX, gy, plotX+plotW, gy, p.GridLine, 1, "3,3")
		c.text(plotX-10, gy+4, formatCompactMinor(gv, d.Currency), 11, "500", p.Muted, "end", true)
	}
	baseY := plotY + plotH
	c.line(plotX, baseY, plotX+plotW, baseY, p.Border, 1.5, "")

	n := len(d.MonthlySeries)
	slotW := plotW / float64(max(1, n))
	barW := math.Min(42.0, slotW*0.48)
	if barW < 14 {
		barW = 14
	}
	for i, pt := range d.MonthlySeries {
		centerX := plotX + slotW*(float64(i)+0.5)
		monthLabel := pt.Month
		if len(monthLabel) == 7 {
			monthLabel = monthLabel[2:] // YY-MM
		}
		c.text(centerX, baseY+22, monthLabel, 11.5, "600", p.Muted, "middle", true)

		if pt.RevenueMinor > 0 {
			ratio := float64(pt.RevenueMinor) / float64(maxRev)
			barH := ratio * plotH
			if barH < 4 {
				barH = 4
			}
			barTop := baseY - barH
			barColor := p.Emerald
			if i == n-1 {
				barColor = p.Cobalt
			}
			c.rect(centerX-barW/2, barTop, barW, barH, 4, barColor, "", 0)
			c.text(centerX, barTop-7, formatCompactMinor(pt.RevenueMinor, d.Currency), 11, "600", p.InkSecondary, "middle", true)
		} else {
			c.rect(centerX-barW/2, baseY-3, barW, 3, 1.5, p.Track, "", 0)
			c.text(centerX, baseY-9, formatCompactMinor(0, d.Currency), 10.5, "500", p.Muted, "middle", true)
		}
	}

	// Bottom Card: Per-venture lifetime revenue & net ranking bars
	ryCard := cy + chartCardH + 18
	c.card(pad, ryCard, innerW, rankCardH)
	c.text(pad+22, ryCard+34, "各事业累计收入与净收益排行", 15.5, "700", p.Ink, "start", false)
	c.text(pad+innerW-22, ryCard+34, "按累计总收入排序", 12, "500", p.Muted, "end", false)

	ry := ryCard + 56
	for idx, v := range d.Ventures {
		if idx >= 8 {
			break
		}
		if idx > 0 {
			c.line(pad+22, ry-6, pad+innerW-22, ry-6, p.GridLine, 1, "")
		}

		revText := "累计收入 " + formatMinor(v.RevenueMinor, d.Currency)
		revW := estimateTextWidth(revText, 13.5)

		var targetChipLabel string
		var targetChipW float64
		if v.TargetProgressBp != nil {
			targetChipLabel = fmt.Sprintf("目标 %.0f%%", float64(*v.TargetProgressBp)/100.0)
			targetChipW = math.Max(44.0, estimateTextWidth(targetChipLabel, 11)+14.0)
		}

		prefix := fmt.Sprintf("#%d  ", idx+1)
		availTitleW := (innerW - 44) - revW - 14.0
		if targetChipW > 0 {
			availTitleW -= targetChipW + 8.0
		}
		leftTitle := prefix + truncateToWidth(v.Name, availTitleW-estimateTextWidth(prefix, 14), 14)
		c.text(pad+22, ry+17, leftTitle, 14, "700", p.Ink, "start", false)
		if targetChipLabel != "" {
			chipBg, chipFg := p.CobaltSoft, p.Cobalt
			if *v.TargetProgressBp >= 10000 {
				chipBg, chipFg = p.EmeraldSoft, p.Emerald
			}
			chipX := pad + 22 + estimateTextWidth(leftTitle, 14) + 8.0
			chipY := ry + 3
			c.rect(chipX, chipY, targetChipW, 18, 9, chipBg, "", 0)
			c.text(chipX+targetChipW/2, chipY+12.5, targetChipLabel, 11, "600", chipFg, "middle", true)
		}

		netText := "支出 " + formatCompactMinor(v.CostMinor, d.Currency) + " · 净收益 " + formatSignedMinor(v.NetMinor, d.Currency)
		netColor := p.Emerald
		if v.NetMinor < 0 {
			netColor = p.Rose
		} else if v.NetMinor == 0 {
			netColor = p.Muted
		}

		meta := v.KindLabel + " · " + v.StatusLabel
		if v.PaybackBp != nil {
			meta += fmt.Sprintf(" · 回本 %.0f%%", float64(*v.PaybackBp)/100.0)
		}
		availMetaW := (innerW - 44) - estimateTextWidth(netText, 11.5) - 14.0
		c.text(pad+22, ry+34, truncateToWidth(meta, availMetaW, 11.5), 11.5, "400", p.Muted, "start", true)

		c.text(pad+innerW-22, ry+17, revText, 13.5, "700", p.Ink, "end", true)
		c.text(pad+innerW-22, ry+34, netText, 11.5, "600", netColor, "end", true)

		// Ranking bar
		barX := pad + 22
		barW := innerW - 44
		barY := ry + 44
		c.rect(barX, barY, barW, 8, 4, p.Track, "", 0)
		fillRatio := math.Max(0, math.Min(1, v.BarRatio))
		fillW := barW * fillRatio
		if fillW > 0 && fillW < 6 {
			fillW = 6
		}
		if fillW > 0 {
			c.rect(barX, barY, fillW, 8, 4, p.SeriesPalette[idx%len(p.SeriesPalette)], "", 0)
		}

		ry += rowH
	}

	c.footer(ryCard+rankCardH+22, d.DataScope, d.Warnings)
	return c.finish(), height
}
