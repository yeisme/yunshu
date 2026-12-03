package render

import (
	"fmt"
	"html"
	"math"
	"strings"
)

type svgCanvas struct {
	b      strings.Builder
	width  int
	height int
	p      Palette
}

func newSVGCanvas(width, height int, p Palette) *svgCanvas {
	c := &svgCanvas{
		width:  width,
		height: height,
		p:      p,
	}
	c.b.Grow(16 * 1024)
	c.b.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` + "\n")
	fmt.Fprintf(&c.b,
		`<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 %d %d">`+"\n",
		width, height, width, height,
	)
	c.b.WriteString("<defs>\n<style><![CDATA[\n")
	fmt.Fprintf(&c.b, "text { font-family: %s; }\n", editorialFontStack)
	c.b.WriteString(".num { font-variant-numeric: tabular-nums; }\n")
	c.b.WriteString("]]></style>\n</defs>\n")
	fmt.Fprintf(&c.b, `<rect x="0" y="0" width="%d" height="%d" fill="%s"/>`+"\n", width, height, p.Canvas)
	return c
}

func (c *svgCanvas) finish() []byte {
	c.b.WriteString("</svg>\n")
	return []byte(c.b.String())
}

func esc(s string) string {
	return html.EscapeString(s)
}

func (c *svgCanvas) rect(x, y, w, h, rx float64, fill, stroke string, strokeWidth float64) {
	if w < 0 {
		w = 0
	}
	if h < 0 {
		h = 0
	}
	fmt.Fprintf(&c.b, `<rect x="%.2f" y="%.2f" width="%.2f" height="%.2f"`, x, y, w, h)
	if rx > 0 {
		fmt.Fprintf(&c.b, ` rx="%.2f" ry="%.2f"`, rx, rx)
	}
	if fill != "" {
		fmt.Fprintf(&c.b, ` fill="%s"`, esc(fill))
	} else {
		c.b.WriteString(` fill="none"`)
	}
	if stroke != "" && strokeWidth > 0 {
		fmt.Fprintf(&c.b, ` stroke="%s" stroke-width="%.2f"`, esc(stroke), strokeWidth)
	}
	c.b.WriteString("/>\n")
}

func (c *svgCanvas) line(x1, y1, x2, y2 float64, stroke string, strokeWidth float64, dash string) {
	fmt.Fprintf(&c.b, `<line x1="%.2f" y1="%.2f" x2="%.2f" y2="%.2f" stroke="%s" stroke-width="%.2f"`,
		x1, y1, x2, y2, esc(stroke), strokeWidth)
	if dash != "" {
		fmt.Fprintf(&c.b, ` stroke-dasharray="%s"`, esc(dash))
	}
	c.b.WriteString("/>\n")
}

func (c *svgCanvas) circle(cx, cy, r float64, fill, stroke string, strokeWidth float64) {
	fmt.Fprintf(&c.b, `<circle cx="%.2f" cy="%.2f" r="%.2f"`, cx, cy, r)
	if fill != "" {
		fmt.Fprintf(&c.b, ` fill="%s"`, esc(fill))
	} else {
		c.b.WriteString(` fill="none"`)
	}
	if stroke != "" && strokeWidth > 0 {
		fmt.Fprintf(&c.b, ` stroke="%s" stroke-width="%.2f"`, esc(stroke), strokeWidth)
	}
	c.b.WriteString("/>\n")
}

func (c *svgCanvas) path(d, fill, stroke string, strokeWidth float64, dash string) {
	fmt.Fprintf(&c.b, `<path d="%s"`, esc(d))
	if fill != "" {
		fmt.Fprintf(&c.b, ` fill="%s"`, esc(fill))
	} else {
		c.b.WriteString(` fill="none"`)
	}
	if stroke != "" && strokeWidth > 0 {
		fmt.Fprintf(&c.b, ` stroke="%s" stroke-width="%.2f" stroke-linecap="round" stroke-linejoin="round"`, esc(stroke), strokeWidth)
	}
	if dash != "" {
		fmt.Fprintf(&c.b, ` stroke-dasharray="%s"`, esc(dash))
	}
	c.b.WriteString("/>\n")
}

func (c *svgCanvas) text(x, y float64, content string, size float64, weight string, fill, anchor string, tabular bool) {
	fmt.Fprintf(&c.b, `<text x="%.2f" y="%.2f" font-size="%.1f" font-weight="%s" fill="%s"`,
		x, y, size, esc(weight), esc(fill))
	if anchor != "" && anchor != "start" {
		fmt.Fprintf(&c.b, ` text-anchor="%s"`, esc(anchor))
	}
	if tabular {
		c.b.WriteString(` class="num"`)
	}
	fmt.Fprintf(&c.b, `>%s</text>`+"\n", esc(content))
}

func (c *svgCanvas) card(x, y, w, h float64) {
	c.rect(x, y, w, h, 14, c.p.Card, c.p.Border, 1)
}

func (c *svgCanvas) badge(x, y float64, label, bg, fg string) float64 {
	estW := estimateTextWidth(label, 12) + 20
	if estW < 48 {
		estW = 48
	}
	c.rect(x, y, estW, 24, 12, bg, "", 0)
	c.text(x+estW/2, y+16, label, 12, "600", fg, "middle", false)
	return estW
}

func (c *svgCanvas) badgeRight(rightX, y float64, label, bg, fg string) float64 {
	estW := estimateTextWidth(label, 12) + 20
	if estW < 48 {
		estW = 48
	}
	x := rightX - estW
	c.rect(x, y, estW, 24, 12, bg, "", 0)
	c.text(x+estW/2, y+16, label, 12, "600", fg, "middle", false)
	return estW
}

func (c *svgCanvas) header(title, subtitle, periodBadge, asOf string) float64 {
	pad := 40.0
	// Brand eyebrow
	c.text(pad, 38, "YUNSHU · EDITORIAL STUDIO", 11, "600", c.p.Muted, "start", false)
	if asOf != "" {
		c.text(float64(c.width)-pad, 38, "截止 "+asOf, 11, "500", c.p.Muted, "end", true)
	}
	// Main title
	c.text(pad, 74, title, 28, "700", c.p.Ink, "start", false)
	if subtitle != "" {
		c.text(pad, 98, subtitle, 13, "400", c.p.Muted, "start", false)
	}
	if periodBadge != "" {
		c.badgeRight(float64(c.width)-pad, 52, periodBadge, c.p.CobaltSoft, c.p.Cobalt)
	}
	// Hairline divider
	c.line(pad, 116, float64(c.width)-pad, 116, c.p.Border, 1, "")
	return 136
}

func (c *svgCanvas) footer(y float64, dataScope string, warnings []string) {
	pad := 40.0
	w := float64(c.width) - pad*2
	c.line(pad, y, pad+w, y, c.p.Border, 1, "")
	curY := y + 22
	if len(warnings) > 0 {
		warnText := "提示：" + truncateRunes(strings.Join(warnings, "；"), 96)
		c.text(pad, curY, warnText, 11.5, "500", c.p.Amber, "start", false)
		curY += 18
	}
	scopeLine := "数据口径：" + truncateRunes(dataScope, 108)
	c.text(pad, curY, scopeLine, 11, "400", c.p.Muted, "start", true)
}

func (c *svgCanvas) kpiCard(x, y, w, h float64, label, value, sub, accent string) {
	c.card(x, y, w, h)
	if accent != "" {
		c.rect(x+16, y+16, 4, 18, 2, accent, "", 0)
		c.text(x+28, y+30, label, 13, "600", c.p.Muted, "start", false)
	} else {
		c.text(x+18, y+30, label, 13, "600", c.p.Muted, "start", false)
	}
	valColor := c.p.Ink
	if accent != "" {
		valColor = accent
	}
	valSize := 26.0
	if len(value) > 14 {
		valSize = 22.0
	}
	c.text(x+18, y+68, value, valSize, "700", valColor, "start", true)
	if sub != "" {
		c.text(x+18, y+h-16, truncateRunes(sub, 34), 12, "400", c.p.Muted, "start", true)
	}
}

func (c *svgCanvas) emptyStateCard(x, y, w, h float64, title, message string) {
	c.card(x, y, w, h)
	cx := x + w/2
	cy := y + h/2 - 14
	c.circle(cx, cy-26, 22, c.p.CardSubtle, c.p.Border, 1.5)
	c.text(cx, cy-20, "—", 18, "600", c.p.Muted, "middle", false)
	c.text(cx, cy+18, title, 18, "700", c.p.Ink, "middle", false)
	c.text(cx, cy+44, message, 13, "400", c.p.Muted, "middle", false)
}

func (c *svgCanvas) horizontalBarRow(x, y, w float64, label, rightText string, ratio float64, barColor string) {
	if ratio < 0 {
		ratio = 0
	}
	if ratio > 1 {
		ratio = 1
	}
	rightW := estimateTextWidth(rightText, 13)
	availLabelW := w - rightW - 16.0
	c.text(x, y+14, truncateToWidth(label, availLabelW, 13.5), 13.5, "600", c.p.Ink, "start", false)
	c.text(x+w, y+14, rightText, 13, "600", c.p.InkSecondary, "end", true)
	trackY := y + 24
	c.rect(x, trackY, w, 10, 5, c.p.Track, "", 0)
	fillW := w * ratio
	if fillW > 0 && fillW < 6 {
		fillW = 6
	}
	if fillW > 0 {
		c.rect(x, trackY, fillW, 10, 5, barColor, "", 0)
	}
}

// donutArcPath returns an SVG path for an annular sector from startDeg to endDeg (clockwise, 0 deg = 12 o'clock).
func donutArcPath(cx, cy, rOuter, rInner, startDeg, endDeg float64) string {
	sweep := endDeg - startDeg
	if sweep >= 359.99 {
		sweep = 359.95
	}
	if sweep <= 0.01 {
		return ""
	}
	toRad := func(deg float64) float64 {
		return (deg - 90.0) * math.Pi / 180.0
	}
	a0 := toRad(startDeg)
	a1 := toRad(startDeg + sweep)
	largeArc := 0
	if sweep > 180 {
		largeArc = 1
	}

	x0Outer := cx + rOuter*math.Cos(a0)
	y0Outer := cy + rOuter*math.Sin(a0)
	x1Outer := cx + rOuter*math.Cos(a1)
	y1Outer := cy + rOuter*math.Sin(a1)

	x1Inner := cx + rInner*math.Cos(a1)
	y1Inner := cy + rInner*math.Sin(a1)
	x0Inner := cx + rInner*math.Cos(a0)
	y0Inner := cy + rInner*math.Sin(a0)

	return fmt.Sprintf(
		"M %.2f %.2f A %.2f %.2f 0 %d 1 %.2f %.2f L %.2f %.2f A %.2f %.2f 0 %d 0 %.2f %.2f Z",
		x0Outer, y0Outer,
		rOuter, rOuter, largeArc, x1Outer, y1Outer,
		x1Inner, y1Inner,
		rInner, rInner, largeArc, x0Inner, y0Inner,
	)
}

func estimateTextWidth(s string, fontSize float64) float64 {
	var width float64
	for _, r := range s {
		if r > 0x7F {
			width += fontSize * 1.02
		} else {
			width += fontSize * 0.62
		}
	}
	return width
}

func truncateRunes(s string, maxRunes int) string {
	if maxRunes <= 0 {
		return ""
	}
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	if maxRunes <= 1 {
		return "…"
	}
	return string(runes[:maxRunes-1]) + "…"
}

// truncateToWidth trims s on rune boundaries so its estimated rendered width at fontSize fits within maxWidthPx.
func truncateToWidth(s string, maxWidthPx, fontSize float64) string {
	if maxWidthPx <= 0 || fontSize <= 0 {
		return ""
	}
	if estimateTextWidth(s, fontSize) <= maxWidthPx {
		return s
	}
	ellW := estimateTextWidth("…", fontSize)
	if maxWidthPx <= ellW {
		return "…"
	}
	limit := maxWidthPx - ellW
	var used float64
	var out []rune
	for _, r := range s {
		cw := fontSize * 0.62
		if r > 0x7F {
			cw = fontSize * 1.02
		}
		if used+cw > limit {
			break
		}
		used += cw
		out = append(out, r)
	}
	if len(out) == 0 {
		return "…"
	}
	return string(out) + "…"
}

func currencySymbol(currency string) string {
	switch strings.ToUpper(strings.TrimSpace(currency)) {
	case "", "CNY", "RMB":
		return "¥"
	case "USD":
		return "$"
	case "EUR":
		return "€"
	case "GBP":
		return "£"
	case "HKD":
		return "HK$"
	case "JPY":
		return "¥"
	default:
		return strings.ToUpper(strings.TrimSpace(currency)) + " "
	}
}

// formatMinor formats integer minor units (cents) as exact currency text without floating-point arithmetic.
func formatMinor(amountMinor int64, currency string) string {
	neg := amountMinor < 0
	var abs uint64
	if neg {
		abs = uint64(-(amountMinor + 1)) + 1
	} else {
		abs = uint64(amountMinor)
	}
	major := abs / 100
	minor := abs % 100
	majorStr := addCommasUint64(major)
	sym := currencySymbol(currency)
	if neg {
		return fmt.Sprintf("-%s%s.%02d", sym, majorStr, minor)
	}
	return fmt.Sprintf("%s%s.%02d", sym, majorStr, minor)
}

func formatSignedMinor(amountMinor int64, currency string) string {
	if amountMinor > 0 {
		return "+" + formatMinor(amountMinor, currency)
	}
	return formatMinor(amountMinor, currency)
}

// formatCompactMinor formats axis ticks using integer minor units (e.g. ¥1.2万 or ¥3,500).
func formatCompactMinor(amountMinor int64, currency string) string {
	neg := amountMinor < 0
	var abs uint64
	if neg {
		abs = uint64(-(amountMinor + 1)) + 1
	} else {
		abs = uint64(amountMinor)
	}
	sym := currencySymbol(currency)
	prefix := sym
	if neg {
		prefix = "-" + sym
	}
	// >= 10,000.00 (1,000,000 minor) -> 万
	if abs >= 1_000_000 {
		// tenths of 万: 1 万 = 1,000,000 minor, 0.1 万 = 100,000 minor
		tenths := (abs + 50_000) / 100_000
		if tenths%10 == 0 {
			return fmt.Sprintf("%s%d万", prefix, tenths/10)
		}
		return fmt.Sprintf("%s%d.%d万", prefix, tenths/10, tenths%10)
	}
	major := (abs + 50) / 100
	return fmt.Sprintf("%s%s", prefix, addCommasUint64(major))
}

func addCommasUint64(n uint64) string {
	s := fmt.Sprintf("%d", n)
	if len(s) <= 3 {
		return s
	}
	var out strings.Builder
	rem := len(s) % 3
	if rem > 0 {
		out.WriteString(s[:rem])
		if len(s) > rem {
			out.WriteByte(',')
		}
	}
	for i := rem; i < len(s); i += 3 {
		if i > rem {
			out.WriteByte(',')
		}
		out.WriteString(s[i : i+3])
	}
	return out.String()
}

func formatPct(ratio float64) string {
	return fmt.Sprintf("%.1f%%", ratio*100)
}
