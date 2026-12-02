package importsvc

import (
	"math"
	"math/big"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	"golang.org/x/text/unicode/norm"
	"yunshu/internal/model"
)

// ReceiptOCRFieldConfidence reports per-field extraction confidence in [0, 1].
type ReceiptOCRFieldConfidence struct {
	TotalConfidence float64 `json:"total_confidence"`
	Currency        float64 `json:"currency"`
	MerchantName    float64 `json:"merchant_name"`
	OccurredDate    float64 `json:"occurred_date"`
}

// ReceiptOCRResult is the draft-only receipt OCR extraction result.
// Money values strictly use *int64 minor units; zero floats are used for money.
type ReceiptOCRResult struct {
	Supported       bool                       `json:"supported"`
	Engine          string                     `json:"engine"` // "apple-vision" | "unsupported"
	RawText         string                     `json:"raw_text"`
	Lines           []string                   `json:"lines"`
	AmountMinor     *int64                     `json:"amount_minor"`
	Currency        string                     `json:"currency"` // "CNY"|"USD"|"EUR"|"GBP"|"HKD"|"JPY"|""
	MerchantName    string                     `json:"merchant_name"`
	OccurredDate    string                     `json:"occurred_date"` // YYYY-MM-DD or ""
	Confidence      float64                    `json:"confidence"`
	FieldConfidence *ReceiptOCRFieldConfidence `json:"field_confidence,omitempty"`
	Warnings        []string                   `json:"warnings"`
}

var (
	ocrDateYMDRe      = regexp.MustCompile(`\b(20\d{2})[-/.](0?[1-9]|1[0-2])[-/.](0?[1-9]|[12]\d|3[01])\b`)
	ocrDateCNRe       = regexp.MustCompile(`(20\d{2})\s*年\s*(0?[1-9]|1[0-2])\s*月\s*(0?[1-9]|[12]\d|3[01])\s*日`)
	ocrDateMDYRe      = regexp.MustCompile(`\b(0?[1-9]|1[0-2])/(0?[1-9]|[12]\d|3[01])/(20\d{2})\b`)
	ocrDateTimeStrip  = regexp.MustCompile(`20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}/\d{1,2}/20\d{2}|\d{1,2}:\d{2}(?::\d{2})?`)
	ocrAmountTokenRe  = regexp.MustCompile(`(?i)(JP¥|HK\$|US\$|CNY|USD|EUR|GBP|HKD|JPY|RMB|[¥￥$€£])?\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]{1,3}))?(?:\s*(元|CNY|USD|EUR|GBP|HKD|JPY|RMB|円))?`)
	ocrPureDigitsOrID = regexp.MustCompile(`^[0-9\s\-_#*:./]+$`)
)

// ParseReceiptTextLines extracts total amount, currency, merchant name, and date from OCR lines.
// This parser is pure, deterministic, cross-platform Go with zero network calls and zero float money math.
func ParseReceiptTextLines(lines []string) ReceiptOCRResult {
	cleanLines := make([]string, 0, len(lines))
	for _, raw := range lines {
		trimmed := strings.TrimSpace(raw)
		if trimmed != "" {
			cleanLines = append(cleanLines, trimmed)
		}
	}

	res := ReceiptOCRResult{
		Supported: true,
		Engine:    "apple-vision",
		RawText:   strings.Join(cleanLines, "\n"),
		Lines:     cleanLines,
		Warnings:  []string{},
	}
	if len(cleanLines) == 0 {
		res.Warnings = append(res.Warnings, "未识别到有效文字内容")
		res.FieldConfidence = &ReceiptOCRFieldConfidence{}
		return res
	}

	normLines := make([]string, len(cleanLines))
	for idx, line := range cleanLines {
		normLines[idx] = strings.Join(strings.Fields(norm.NFKC.String(line)), " ")
	}

	docCurrency, docCurrencyConf := detectReceiptCurrency(normLines)
	occurredDate, dateConf := extractReceiptDate(normLines)
	merchantName, merchantConf := extractReceiptMerchant(cleanLines, normLines)
	amountMinor, amountCurrency, amountConf := extractReceiptTotalAmount(cleanLines, normLines, docCurrency)

	finalCurrency := amountCurrency
	currencyConf := docCurrencyConf
	if finalCurrency == "" {
		finalCurrency = docCurrency
	} else if docCurrency == "" {
		currencyConf = 0.85
	}

	res.AmountMinor = amountMinor
	res.Currency = finalCurrency
	res.MerchantName = merchantName
	res.OccurredDate = occurredDate
	res.FieldConfidence = &ReceiptOCRFieldConfidence{
		TotalConfidence: amountConf,
		Currency:        currencyConf,
		MerchantName:    merchantConf,
		OccurredDate:    dateConf,
	}

	overall := 0.0
	if amountMinor != nil {
		overall += 0.45 * amountConf
	} else {
		res.Warnings = append(res.Warnings, "未识别到明确金额，请手动核对")
	}
	if finalCurrency != "" {
		overall += 0.15 * currencyConf
	} else {
		res.Warnings = append(res.Warnings, "未识别到明确币种，请确认币种")
	}
	if merchantName != "" {
		overall += 0.20 * merchantConf
	} else {
		res.Warnings = append(res.Warnings, "未识别到商户名称，请手动核对")
	}
	if occurredDate != "" {
		overall += 0.20 * dateConf
	} else {
		res.Warnings = append(res.Warnings, "未识别到明确日期，请手动核对")
	}
	res.Confidence = math.Round(overall*100) / 100
	return res
}

func detectLineCurrency(rawLine, normLine string) (string, float64) {
	upper := strings.ToUpper(normLine)
	switch {
	case strings.Contains(upper, "JP¥") || strings.Contains(upper, "JPY") || strings.Contains(normLine, "円") || strings.Contains(normLine, "日元"):
		return "JPY", 0.95
	case strings.Contains(upper, "HK$") || strings.Contains(upper, "HKD") || strings.Contains(normLine, "港币") || strings.Contains(normLine, "港元"):
		return "HKD", 0.95
	case strings.Contains(upper, "US$") || strings.Contains(upper, "USD") || strings.Contains(normLine, "美元"):
		return "USD", 0.95
	case strings.Contains(normLine, "€") || strings.Contains(upper, "EUR") || strings.Contains(normLine, "欧元"):
		return "EUR", 0.95
	case strings.Contains(normLine, "£") || strings.Contains(upper, "GBP") || strings.Contains(normLine, "英镑"):
		return "GBP", 0.95
	case strings.Contains(upper, "CNY") || strings.Contains(upper, "RMB") || strings.Contains(normLine, "人民币"):
		return "CNY", 0.95
	case strings.Contains(rawLine, "￥") || strings.Contains(normLine, "¥"):
		return "CNY", 0.90
	case hasStandaloneDollar(normLine):
		return "USD", 0.85
	default:
		return "", 0
	}
}

func hasStandaloneDollar(line string) bool {
	for i := 0; i < len(line); i++ {
		if line[i] != '$' {
			continue
		}
		prefix := strings.ToUpper(line[:i])
		if strings.HasSuffix(prefix, "HK") || strings.HasSuffix(prefix, "CA") ||
			strings.HasSuffix(prefix, "AU") || strings.HasSuffix(prefix, "NZ") ||
			strings.HasSuffix(prefix, "NT") || strings.HasSuffix(prefix, "S") {
			continue
		}
		return true
	}
	return false
}

func hasJapaneseReceiptHint(normLines []string) bool {
	for _, line := range normLines {
		upper := strings.ToUpper(line)
		if strings.Contains(upper, "JPY") || strings.Contains(upper, "JP¥") ||
			strings.Contains(line, "円") || strings.Contains(line, "税込") ||
			strings.Contains(line, "合計") || strings.Contains(line, "お買上") {
			return true
		}
	}
	return false
}

func detectReceiptCurrency(normLines []string) (string, float64) {
	jpHint := hasJapaneseReceiptHint(normLines)
	found := map[string]float64{}
	for _, line := range normLines {
		cur, conf := detectLineCurrency(line, line)
		if cur == "" {
			continue
		}
		if cur == "CNY" && jpHint && !strings.Contains(strings.ToUpper(line), "CNY") && !strings.Contains(strings.ToUpper(line), "RMB") && !strings.Contains(line, "人民币") {
			cur = "JPY"
		}
		if conf > found[cur] {
			found[cur] = conf
		}
	}
	if len(found) == 1 {
		for cur, conf := range found {
			return cur, conf
		}
	}
	if len(found) > 1 {
		// Multiple distinct currencies across lines without total-line disambiguation.
		return "", 0
	}
	return "", 0
}

func extractReceiptDate(normLines []string) (string, float64) {
	for _, line := range normLines {
		if m := ocrDateCNRe.FindStringSubmatch(line); len(m) == 4 {
			if formatted, ok := formatValidatedDate(m[1], m[2], m[3]); ok {
				return formatted, 0.95
			}
		}
		if m := ocrDateYMDRe.FindStringSubmatch(line); len(m) == 4 {
			if formatted, ok := formatValidatedDate(m[1], m[2], m[3]); ok {
				return formatted, 0.95
			}
		}
		if m := ocrDateMDYRe.FindStringSubmatch(line); len(m) == 4 {
			if formatted, ok := formatValidatedDate(m[3], m[1], m[2]); ok {
				return formatted, 0.90
			}
		}
	}
	return "", 0
}

func formatValidatedDate(yearStr, monthStr, dayStr string) (string, bool) {
	y, err1 := strconv.Atoi(yearStr)
	m, err2 := strconv.Atoi(monthStr)
	d, err3 := strconv.Atoi(dayStr)
	if err1 != nil || err2 != nil || err3 != nil || y < 2000 || y > 2099 {
		return "", false
	}
	t := time.Date(y, time.Month(m), d, 0, 0, 0, 0, time.UTC)
	if t.Year() != y || int(t.Month()) != m || t.Day() != d {
		return "", false
	}
	return t.Format(time.DateOnly), true
}

func extractReceiptMerchant(cleanLines, normLines []string) (string, float64) {
	limit := min(len(normLines), 8)
	for idx := 0; idx < limit; idx++ {
		raw := cleanLines[idx]
		normLine := normLines[idx]
		if isBoilerplateMerchantLine(normLine) {
			continue
		}
		return raw, 0.85
	}
	return "", 0
}

func isBoilerplateMerchantLine(normLine string) bool {
	if normLine == "" || ocrPureDigitsOrID.MatchString(normLine) {
		return true
	}
	if ocrDateYMDRe.MatchString(normLine) || ocrDateCNRe.MatchString(normLine) || ocrDateMDYRe.MatchString(normLine) {
		return true
	}
	if _, _, ok := parseLineBestAmount(normLine, normLine, "", true); ok {
		// Pure amount line like "¥88.85" or "Total $12.00" is not a merchant name.
		if !containsMerchantLettersOutsideAmount(normLine) {
			return true
		}
	}

	lower := strings.ToLower(normLine)
	exactBoilerplate := []string{
		"欢迎光临", "谢谢惠顾", "欢迎再次光临", "welcome", "receipt", "tax invoice", "invoice",
		"customer copy", "merchant copy", "收银小票", "消费小票", "电子小票", "结账单", "交易凭条",
		"pos签购单", "商户存根", "顾客存根", "微信支付", "支付宝", "订单详情", "账单详情", "支付成功",
	}
	for _, bp := range exactBoilerplate {
		if lower == bp {
			return true
		}
	}

	prefixBoilerplate := []string{
		"单号", "订单号", "流水号", "交易号", "商户单号", "收银员", "机号", "桌号", "台号",
		"日期", "时间", "门店编号", "店号", "电话", "地址", "税号", "发票", "合计", "实付", "实收", "应付", "小计", "总计",
		"date:", "date ", "time:", "time ", "order", "receipt", "invoice", "tel:", "tel ", "phone", "addr", "tax",
		"total", "subtotal", "sub-total", "amount",
	}
	for _, p := range prefixBoilerplate {
		if strings.HasPrefix(lower, p) {
			return true
		}
	}

	hasWordChar := false
	for _, r := range normLine {
		if unicode.IsLetter(r) || unicode.Is(unicode.Han, r) {
			hasWordChar = true
			break
		}
	}
	return !hasWordChar
}

func containsMerchantLettersOutsideAmount(normLine string) bool {
	stripped := ocrAmountTokenRe.ReplaceAllString(normLine, " ")
	stripped = strings.TrimSpace(stripped)
	letterCount := 0
	for _, r := range stripped {
		if unicode.IsLetter(r) || unicode.Is(unicode.Han, r) {
			letterCount++
		}
	}
	return letterCount >= 3
}

type ocrTotalCandidate struct {
	valueMinor int64
	currency   string
	tier       int
	conf       float64
}

func classifyTotalLineTier(normLine string) (tier int, excluded bool) {
	lower := strings.ToLower(normLine)

	// Exclude clearly non-total summary rows first (unless it also says grand total / amount paid).
	for _, ex := range []string{
		"找零", "找赎", "找补", "优惠", "折扣", "立减", "满减", "积分", "余额", "卡内余额",
		"税额", "税费", "单号", "订单号", "流水号", "卡号", "电话",
		"change", "discount", "saved", "savings", "tendered", "cash", "points", "tax", "vat", "gst", "tip", "gratuity",
	} {
		if strings.Contains(lower, ex) {
			return 0, true
		}
	}

	// Tier 4: explicit paid / grand total keywords.
	for _, kw := range []string{
		"实付金额", "实付", "实收金额", "实收", "实际支付", "支付金额", "付款金额",
		"grand total", "amount paid", "total paid", "balance due", "amount due", "total due",
	} {
		if strings.Contains(lower, kw) {
			return 4, false
		}
	}

	// Tier 2: subtotal (must be checked BEFORE "total"!).
	for _, kw := range []string{"subtotal", "sub-total", "sub total", "小计"} {
		if strings.Contains(lower, kw) {
			return 2, false
		}
	}

	// Tier 3: total / payable keywords.
	for _, kw := range []string{
		"合计", "合計", "总计", "应付金额", "应付", "消费金额", "订单金额", "交易金额",
		"total",
	} {
		if strings.Contains(lower, kw) {
			return 3, false
		}
	}

	// Tier 2 fallback keyword.
	for _, kw := range []string{"金额", "amount"} {
		if strings.Contains(lower, kw) {
			return 2, false
		}
	}

	return 1, false
}

func extractReceiptTotalAmount(cleanLines, normLines []string, docCurrency string) (*int64, string, float64) {
	jpHint := hasJapaneseReceiptHint(normLines)
	var best *ocrTotalCandidate

	for idx, normLine := range normLines {
		tier, excluded := classifyTotalLineTier(normLine)
		if excluded {
			continue
		}
		rawLine := cleanLines[idx]
		minor, cur, ok := parseLineBestAmount(rawLine, normLine, docCurrency, jpHint)
		if !ok && tier >= 2 && idx+1 < len(normLines) {
			// Two-column Vision OCR often puts "Total" on line i and "$45.20" on line i+1.
			nextTier, nextExcluded := classifyTotalLineTier(normLines[idx+1])
			if !nextExcluded && nextTier == 1 {
				minor, cur, ok = parseLineBestAmount(cleanLines[idx+1], normLines[idx+1], docCurrency, jpHint)
			}
		}
		if !ok {
			continue
		}

		conf := 0.65
		if tier == 4 {
			conf = 0.96
		} else if tier == 3 {
			conf = 0.92
		} else if tier == 2 {
			conf = 0.80
		}

		if best == nil || tier > best.tier || (tier == best.tier && (tier >= 2 || minor > best.valueMinor)) {
			best = &ocrTotalCandidate{
				valueMinor: minor,
				currency:   cur,
				tier:       tier,
				conf:       conf,
			}
		}
	}

	if best == nil {
		return nil, "", 0
	}
	v := best.valueMinor
	return &v, best.currency, best.conf
}

func parseLineBestAmount(rawLine, normLine, docCurrency string, jpHint bool) (int64, string, bool) {
	lineCur, _ := detectLineCurrency(rawLine, normLine)
	if lineCur == "CNY" && jpHint && !strings.Contains(strings.ToUpper(normLine), "CNY") && !strings.Contains(strings.ToUpper(normLine), "RMB") && !strings.Contains(normLine, "人民币") {
		lineCur = "JPY"
	}
	effectiveCur := lineCur
	if effectiveCur == "" {
		effectiveCur = docCurrency
	}

	// Strip date/time substrings so "2026.11.28" or "14:30" is never parsed as an amount.
	sanitized := ocrDateTimeStrip.ReplaceAllString(normLine, " ")
	matches := ocrAmountTokenRe.FindAllStringSubmatchIndex(sanitized, -1)
	if len(matches) == 0 {
		return 0, "", false
	}

	var chosenMinor int64
	var chosenCur string
	chosenScore := -1

	for _, loc := range matches {
		fullStart, fullEnd := loc[0], loc[1]
		if fullStart > 0 {
			prev := sanitized[fullStart-1]
			if prev == 'x' || prev == 'X' || prev == '*' || prev == '#' || prev == '-' {
				continue
			}
		}
		if fullEnd < len(sanitized) {
			next := sanitized[fullEnd]
			if next == '%' || next == '-' {
				continue
			}
		}

		prefixTok := ""
		if loc[2] >= 0 {
			prefixTok = sanitized[loc[2]:loc[3]]
		}
		intPart := sanitized[loc[4]:loc[5]]
		fracPart := ""
		if loc[6] >= 0 {
			fracPart = sanitized[loc[6]:loc[7]]
		}
		suffixTok := ""
		if loc[8] >= 0 {
			suffixTok = sanitized[loc[8]:loc[9]]
		}

		// Ignore long numeric IDs without currency markers or decimals (e.g. phone numbers, order numbers).
		cleanDigits := strings.ReplaceAll(intPart, ",", "")
		if prefixTok == "" && suffixTok == "" && fracPart == "" && len(cleanDigits) >= 7 {
			continue
		}

		tokenCur := effectiveCur
		if tokCur, _ := detectLineCurrency(prefixTok+" "+suffixTok, prefixTok+" "+suffixTok); tokCur != "" {
			if tokCur == "CNY" && jpHint && !strings.Contains(strings.ToUpper(prefixTok+suffixTok), "CNY") && !strings.Contains(strings.ToUpper(prefixTok+suffixTok), "RMB") {
				tokCur = "JPY"
			}
			tokenCur = tokCur
		}

		numStr := intPart
		if fracPart != "" {
			numStr += "." + fracPart
		}
		minor, ok := parseDecimalToMinor(numStr, tokenCur)
		if !ok || minor <= 0 {
			continue
		}

		score := 1
		if fracPart != "" {
			score += 2
		}
		if prefixTok != "" || suffixTok != "" {
			score += 3
		}
		// Prefer rightmost match on equal score (typical receipt format: "Item x 2  ¥88.85").
		if score >= chosenScore {
			chosenScore = score
			chosenMinor = minor
			chosenCur = tokenCur
		}
	}

	if chosenScore < 0 {
		return 0, "", false
	}
	return chosenMinor, chosenCur, true
}

// parseDecimalToMinor converts a non-negative decimal string (like "88.85" or "1,234.50")
// into exact integer minor units according to the currency's ISO 4217 exponent (default 2, JPY 0).
// Never uses float64 multiplication.
func parseDecimalToMinor(raw, currency string) (int64, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0, false
	}
	exp := 2
	if currency != "" {
		if e, ok := model.CurrencyExponent(strings.ToUpper(currency)); ok {
			exp = e
		}
	}

	s = strings.ReplaceAll(s, ",", "")
	parts := strings.Split(s, ".")
	if len(parts) > 2 {
		return 0, false
	}
	intPart := parts[0]
	if intPart == "" {
		return 0, false
	}
	for _, r := range intPart {
		if r < '0' || r > '9' {
			return 0, false
		}
	}

	fracPart := ""
	if len(parts) == 2 {
		fracPart = parts[1]
		for _, r := range fracPart {
			if r < '0' || r > '9' {
				return 0, false
			}
		}
	}

	if exp == 0 {
		if strings.Trim(fracPart, "0") != "" {
			return 0, false
		}
		fracPart = ""
	} else {
		if len(fracPart) > exp {
			return 0, false
		}
		for len(fracPart) < exp {
			fracPart += "0"
		}
	}

	digits := strings.TrimLeft(intPart+fracPart, "0")
	if digits == "" {
		return 0, true
	}
	n, ok := new(big.Int).SetString(digits, 10)
	if !ok || !n.IsInt64() {
		return 0, false
	}
	return n.Int64(), true
}
