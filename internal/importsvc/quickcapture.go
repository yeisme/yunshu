package importsvc

import (
	"context"
	"database/sql"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	"golang.org/x/text/unicode/norm"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

const (
	ErrorAmountPrecision = "YUNSHU_AMOUNT_PRECISION"
	ErrorAmountOverflow  = "YUNSHU_AMOUNT_OVERFLOW"
)

// QuickCaptureToken is a normalized token and its rune range in Input.
type QuickCaptureToken struct {
	Kind  string `json:"kind"`
	Text  string `json:"text"`
	Start int    `json:"start"`
	End   int    `json:"end"`
}

// QuickCaptureDraft is a deterministic, date-only draft awaiting confirmation.
type QuickCaptureDraft struct {
	Input        string              `json:"input"`
	Tokens       []QuickCaptureToken `json:"tokens"`
	BusinessDate string              `json:"business_date"`
	OccurredAt   string              `json:"occurred_at"`
	AmountMinor  int64               `json:"amount_minor"`
	Currency     string              `json:"currency"`
	Direction    string              `json:"direction"`
	MerchantName *string             `json:"merchant_name"`
	CategoryID   *string             `json:"category_id"`
	RuleID       *string             `json:"rule_id"`
	Note         string              `json:"note"`
	Warnings     []string            `json:"warnings"`
}

// CategoryName is the minimal category projection needed by quick capture.
type CategoryName struct {
	CategoryID string `json:"category_id"`
	Name       string `json:"name"`
	Direction  string `json:"direction,omitempty"`
}

var (
	dateISO     = regexp.MustCompile(`^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$`)
	dateMD      = regexp.MustCompile(`^(\d{1,2})月(\d{1,2})日$`)
	dateDay     = regexp.MustCompile(`^(\d{1,2})(?:号|日)$`)
	weekday     = regexp.MustCompile(`^(周|星期|礼拜)([一二三四五六日天0-7])$`)
	amountShape = regexp.MustCompile(`^[+\-]?(?:\d+(?:\.\d*)?|\.\d+)$`)
	blockShape  = regexp.MustCompile(`^[+\-]?\d+块\d{0,2}$`)
)

var currencyUnits = map[string]int{
	"CNY": 2, "USD": 2, "EUR": 2, "HKD": 2, "GBP": 2, "SGD": 2, "AUD": 2,
	"CAD": 2, "CHF": 2, "NZD": 2, "JPY": 0, "KRW": 0, "THB": 2, "TWD": 2,
}

func quickError(code, message string) error {
	return NewServiceError(code, false, message)
}

func quickTokens(input string) ([]QuickCaptureToken, string) {
	normalized := norm.NFKC.String(input)
	runes := []rune(normalized)
	var out []QuickCaptureToken
	start := -1
	flush := func(end int) {
		if start >= 0 && start < end {
			out = append(out, QuickCaptureToken{Text: string(runes[start:end]), Start: start, End: end})
		}
		start = -1
	}
	for i, r := range runes {
		if unicode.IsSpace(r) || r == ',' || r == '，' || r == '、' {
			flush(i)
			continue
		}
		if start < 0 {
			start = i
		}
	}
	flush(len(runes))
	return out, normalized
}

func normalizedMerchant(raw string) string {
	s := strings.Join(strings.Fields(norm.NFKC.String(strings.TrimSpace(raw))), " ")
	// Keep this small alias table in sync with store.canonicalMerchant. The
	// latter is intentionally private because it is a storage normalization.
	switch strings.ToLower(s) {
	case "腾讯云", "腾讯云计算", "tencent cloud":
		return "腾讯云"
	default:
		return s
	}
}

func weekdayNumber(s string) (int, bool) {
	switch s {
	case "一", "1":
		return 1, true
	case "二", "2":
		return 2, true
	case "三", "3":
		return 3, true
	case "四", "4":
		return 4, true
	case "五", "5":
		return 5, true
	case "六", "6":
		return 6, true
	case "日", "天", "0", "7":
		return 0, true
	default:
		return 0, false
	}
}

func validDate(year int, month time.Month, day int) (time.Time, bool) {
	t := time.Date(year, month, day, 0, 0, 0, 0, model.Shanghai)
	return t, t.Year() == year && t.Month() == month && t.Day() == day
}

func parseDateToken(token string, asOf time.Time) (time.Time, bool, bool, error) {
	base := asOf.In(model.Shanghai)
	today := time.Date(base.Year(), base.Month(), base.Day(), 0, 0, 0, 0, model.Shanghai)
	switch token {
	case "今天":
		return today, true, true, nil
	case "昨天":
		return today.AddDate(0, 0, -1), true, true, nil
	case "前天":
		return today.AddDate(0, 0, -2), true, true, nil
	case "大前天":
		return today.AddDate(0, 0, -3), true, true, nil
	case "明天":
		return today.AddDate(0, 0, 1), true, true, quickError(ErrorInvalidArgument, "日期不能晚于 as_of")
	case "后天", "大后天":
		return today.AddDate(0, 0, 2), true, true, quickError(ErrorInvalidArgument, "日期不能晚于 as_of")
	}
	if m := weekday.FindStringSubmatch(token); m != nil {
		day, ok := weekdayNumber(m[2])
		if !ok {
			return time.Time{}, true, true, quickError(ErrorInvalidArgument, "星期无效")
		}
		current := int(today.Weekday())
		delta := (current - day + 7) % 7
		return today.AddDate(0, 0, -delta), true, true, nil
	}
	if strings.HasPrefix(token, "上周") || strings.HasPrefix(token, "上星期") || strings.HasPrefix(token, "上礼拜") {
		prefix := "上周"
		if strings.HasPrefix(token, "上星期") {
			prefix = "上星期"
		} else if strings.HasPrefix(token, "上礼拜") {
			prefix = "上礼拜"
		}
		day, ok := weekdayNumber(strings.TrimPrefix(token, prefix))
		if !ok {
			return time.Time{}, true, true, quickError(ErrorInvalidArgument, "星期无效")
		}
		monday := today.AddDate(0, 0, -((int(today.Weekday()) + 6) % 7))
		offset := (day + 6) % 7 // Monday=0 .. Sunday=6 within last week
		return monday.AddDate(0, 0, -7+offset), true, true, nil
	}
	if m := dateISO.FindStringSubmatch(token); m != nil {
		y, _ := strconv.Atoi(m[1])
		mo, _ := strconv.Atoi(m[2])
		d, _ := strconv.Atoi(m[3])
		t, ok := validDate(y, time.Month(mo), d)
		if !ok {
			return time.Time{}, true, true, quickError(ErrorInvalidArgument, "日期无效")
		}
		if t.After(today) {
			return time.Time{}, true, true, quickError(ErrorInvalidArgument, "日期不能晚于 as_of")
		}
		return t, true, true, nil
	}
	if m := dateMD.FindStringSubmatch(token); m != nil {
		mo, _ := strconv.Atoi(m[1])
		d, _ := strconv.Atoi(m[2])
		t, ok := validDate(today.Year(), time.Month(mo), d)
		if !ok {
			return time.Time{}, true, true, quickError(ErrorInvalidArgument, "日期无效")
		}
		if t.After(today) {
			t, ok = validDate(today.Year()-1, time.Month(mo), d)
			if !ok {
				return time.Time{}, true, true, quickError(ErrorInvalidArgument, "日期无效")
			}
		}
		return t, true, true, nil
	}
	if m := dateDay.FindStringSubmatch(token); m != nil {
		d, _ := strconv.Atoi(m[1])
		t, ok := validDate(today.Year(), today.Month(), d)
		if !ok {
			return time.Time{}, true, true, quickError(ErrorInvalidArgument, "日期无效")
		}
		if t.After(today) {
			t, ok = validDate(today.AddDate(0, -1, 0).Year(), today.AddDate(0, -1, 0).Month(), d)
			if !ok {
				return time.Time{}, true, true, quickError(ErrorInvalidArgument, "日期无效")
			}
		}
		return t, true, true, nil
	}
	return time.Time{}, false, false, nil
}

func isCurrencyToken(token string) bool { _, ok := currencyUnits[token]; return ok }

func amountCandidate(token string) bool {
	s := strings.TrimPrefix(strings.TrimPrefix(token, "¥"), "￥")
	s = strings.TrimPrefix(s, "$")
	if strings.HasSuffix(s, "元") {
		s = strings.TrimSuffix(s, "元")
	}
	if strings.HasSuffix(s, "块") {
		s = strings.TrimSuffix(s, "块")
	}
	if blockShape.MatchString(token) || amountShape.MatchString(s) {
		return true
	}
	for _, r := range s {
		if r >= '0' && r <= '9' {
			return true
		}
	}
	return false
}

func parseAmountToken(token string, currency string) (int64, error) {
	s := strings.TrimSpace(token)
	s = strings.TrimPrefix(s, "¥")
	s = strings.TrimPrefix(s, "￥")
	s = strings.TrimPrefix(s, "$")
	if strings.HasSuffix(s, "元") {
		s = strings.TrimSuffix(s, "元")
	}
	minorDigits := currencyUnits[currency]
	if strings.Contains(s, "块") {
		if !blockShape.MatchString(s) {
			return 0, quickError(ErrorInvalidArgument, "金额格式无效")
		}
		negative := strings.HasPrefix(s, "-")
		s = strings.TrimPrefix(strings.TrimPrefix(s, "+"), "-")
		parts := strings.Split(s, "块")
		cents := parts[1]
		if minorDigits == 0 && strings.Trim(cents, "0") != "" {
			return 0, quickError(ErrorAmountPrecision, "金额超过币种精度")
		}
		if minorDigits == 0 {
			cents = ""
		} else if len(cents) == 0 {
			cents = "00"
		} else if len(cents) == 1 {
			cents += "0"
		}
		if len(cents) > minorDigits {
			return 0, quickError(ErrorAmountPrecision, "金额超过两位小数")
		}
		return checkedMinor(parts[0], cents, minorDigits, negative)
	}
	negative := strings.HasPrefix(s, "-")
	if negative {
		return 0, quickError(ErrorInvalidArgument, "金额不能为负数")
	}
	s = strings.TrimPrefix(s, "+")
	if !amountShape.MatchString(s) {
		return 0, quickError(ErrorInvalidArgument, "金额格式无效")
	}
	parts := strings.Split(s, ".")
	frac := ""
	if len(parts) == 2 {
		frac = parts[1]
	}
	if len(frac) > minorDigits || (minorDigits == 2 && len(frac) > 2) {
		return 0, quickError(ErrorAmountPrecision, "金额超过两位小数")
	}
	if minorDigits == 0 && strings.Trim(frac, "0") != "" {
		return 0, quickError(ErrorAmountPrecision, "金额超过币种精度")
	}
	return checkedMinor(parts[0], frac, minorDigits, false)
}

func checkedMinor(integer, fraction string, digits int, negative bool) (int64, error) {
	integer = strings.TrimSpace(integer)
	if integer == "" {
		integer = "0"
	}
	for len(fraction) < digits {
		fraction += "0"
	}
	if digits == 0 {
		fraction = ""
	}
	all := integer + fraction
	all = strings.TrimLeft(all, "0")
	if all == "" {
		all = "0"
	}
	if len(all) > 19 || (len(all) == 19 && all > "9223372036854775807") {
		return 0, quickError(ErrorAmountOverflow, "金额超出 int64")
	}
	n, err := strconv.ParseInt(all, 10, 64)
	if err != nil {
		return 0, quickError(ErrorAmountOverflow, "金额超出 int64")
	}
	if negative {
		return 0, quickError(ErrorInvalidArgument, "金额不能为负数")
	}
	return n, nil
}

// ParseQuickCapture parses one offline natural-language ledger draft.
func ParseQuickCapture(input string, asOf time.Time, rules []store.ClassificationRuleRecord, categories []CategoryName) (QuickCaptureDraft, error) {
	if asOf.IsZero() {
		return QuickCaptureDraft{}, quickError(ErrorInvalidArgument, "as_of 不能为空")
	}
	base := asOf.In(model.Shanghai)
	tokens, normalized := quickTokens(input)
	if len(tokens) == 0 {
		return QuickCaptureDraft{}, quickError(ErrorInvalidArgument, "输入不能为空")
	}
	used := make([]bool, len(tokens))
	dateIndices := make(map[int]bool)
	date := time.Date(base.Year(), base.Month(), base.Day(), 0, 0, 0, 0, model.Shanghai)
	explicitDate := false
	for i := range tokens {
		t, found, explicit, err := parseDateToken(tokens[i].Text, asOf)
		if !found {
			continue
		}
		if err != nil {
			return QuickCaptureDraft{}, err
		}
		if explicitDate {
			return QuickCaptureDraft{}, quickError(ErrorInvalidArgument, "日期只能有一个")
		}
		date, explicitDate, used[i] = t, explicit, true
		dateIndices[i] = true
	}
	currency := "CNY"
	symbolCurrency := ""
	var explicitCurrencies []string
	for i := range tokens {
		if isCurrencyToken(tokens[i].Text) {
			explicitCurrencies = append(explicitCurrencies, tokens[i].Text)
			used[i] = true
		}
		if strings.HasPrefix(tokens[i].Text, "$") {
			symbolCurrency = "USD"
		}
	}
	for _, c := range explicitCurrencies {
		if currency != "CNY" && currency != c {
			return QuickCaptureDraft{}, quickError(ErrorInvalidArgument, "币种冲突")
		}
		currency = c
	}
	if currency == "CNY" && symbolCurrency != "" {
		currency = symbolCurrency
	}
	amounts := []int{}
	for i := range tokens {
		if used[i] {
			continue
		}
		if amountCandidate(tokens[i].Text) {
			amounts = append(amounts, i)
		}
	}
	if len(amounts) != 1 {
		return QuickCaptureDraft{}, quickError(ErrorInvalidArgument, "必须恰好有一个金额")
	}
	amountIndex := amounts[0]
	used[amountIndex] = true
	amount, err := parseAmountToken(tokens[amountIndex].Text, currency)
	if err != nil {
		return QuickCaptureDraft{}, err
	}
	direction := "expense"
	directionIndex := -1
	for i := range tokens {
		if used[i] {
			continue
		}
		d := ""
		switch tokens[i].Text {
		case "收入", "工资", "奖金":
			d = "income"
		case "退款":
			d = "refund"
		case "转账", "还信用卡", "还款":
			d = "transfer"
		}
		if d != "" {
			if directionIndex >= 0 && direction != d {
				return QuickCaptureDraft{}, quickError(ErrorInvalidArgument, "方向冲突")
			}
			direction, directionIndex, used[i] = d, i, true
		}
	}
	merchantIndex := -1
	for i := range tokens {
		if !used[i] {
			merchantIndex = i
			break
		}
	}
	var merchant *string
	if merchantIndex >= 0 {
		m := normalizedMerchant(tokens[merchantIndex].Text)
		if m != "" {
			merchant = &m
		}
		used[merchantIndex] = true
	}
	var categoryID, ruleID *string
	conflict := false
	if merchant != nil {
		match := store.MatchClassificationRule(rules, *merchant, "quick_capture")
		if match.Conflict {
			conflict = true
		}
		if match.Matched && match.Rule != nil {
			c, r := match.CategoryID, match.Rule.RuleID
			categoryID, ruleID = &c, &r
		}
	}
	categoryIndex := -1
	var categoryTokenIndices []int
	if !conflict && categoryID == nil {
		for i := range tokens {
			if used[i] {
				continue
			}
			for _, c := range categories {
				if tokens[i].Text == c.Name && (c.Direction == "" || c.Direction == direction) {
					categoryTokenIndices = append(categoryTokenIndices, i)
				}
			}
		}
		if len(categoryTokenIndices) == 1 {
			for _, c := range categories {
				if c.Name == tokens[categoryTokenIndices[0]].Text && (c.Direction == "" || c.Direction == direction) {
					id := c.CategoryID
					categoryID = &id
					categoryIndex = categoryTokenIndices[0]
					used[categoryIndex] = true
					break
				}
			}
		}
	}
	var notes []string
	for i := range tokens {
		if !used[i] {
			notes = append(notes, tokens[i].Text)
		}
	}
	warnings := []string{"time_inferred=day"}
	if conflict {
		warnings = append(warnings, "rule_conflict")
	}
	for i := range tokens {
		switch {
		case i == amountIndex:
			tokens[i].Kind = "amount"
		case i == merchantIndex:
			tokens[i].Kind = "merchant"
		case i == categoryIndex:
			tokens[i].Kind = "category"
		case used[i] && tokens[i].Kind == "":
			if dateIndices[i] {
				tokens[i].Kind = "date"
			} else if isCurrencyToken(tokens[i].Text) {
				tokens[i].Kind = "currency"
			} else {
				tokens[i].Kind = "direction"
			}
		case categoryID != nil && !used[i]:
			tokens[i].Kind = "category"
		default:
			tokens[i].Kind = "note"
		}
	}
	return QuickCaptureDraft{Input: normalized, Tokens: tokens, BusinessDate: date.Format(time.DateOnly), OccurredAt: date.Format("2006-01-02") + "T12:00:00.000+08:00", AmountMinor: amount, Currency: currency, Direction: direction, MerchantName: merchant, CategoryID: categoryID, RuleID: ruleID, Note: strings.Join(notes, " "), Warnings: warnings}, nil
}

// ParseQuickCapture parses a Chinese natural-language quick-capture string at the
// supplied RFC3339 asOf timestamp using persisted active classification rules and
// categories when bound to a real SQLite store. Zero network/LLM calls.
func (i *Importer) ParseQuickCapture(text string, asOf string) (QuickCaptureDraft, error) {
	trimmedAsOf := strings.TrimSpace(asOf)
	if trimmedAsOf == "" {
		return QuickCaptureDraft{}, quickError(ErrorInvalidArgument, "as_of 不能为空")
	}
	parsedAsOf, err := time.Parse(time.RFC3339Nano, trimmedAsOf)
	if err != nil {
		return QuickCaptureDraft{}, quickError(ErrorInvalidArgument, "as_of 必须是有效 RFC3339 时间")
	}
	var rules []store.ClassificationRuleRecord
	var categories []CategoryName
	if i != nil && i.store != nil {
		loadedRules, err := i.store.ListClassificationRules(false)
		if err != nil {
			return QuickCaptureDraft{}, ServiceErrorFor(err, ErrorImportRetryable)
		}
		rules = loadedRules
		if err := i.store.WithReadTx(context.Background(), func(tx *sql.Tx) error {
			cats, err := store.ListActiveCategoryNamesTx(context.Background(), tx)
			if err != nil {
				return err
			}
			for _, c := range cats {
				categories = append(categories, CategoryName{
					CategoryID: c.CategoryID,
					Name:       c.Name,
					Direction:  c.Kind,
				})
			}
			return nil
		}); err != nil {
			return QuickCaptureDraft{}, ServiceErrorFor(err, ErrorImportRetryable)
		}
	}
	return ParseQuickCapture(text, parsedAsOf, rules, categories)
}
