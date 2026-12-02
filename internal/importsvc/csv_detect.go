package importsvc

import (
	"bytes"
	"encoding/csv"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"

	"golang.org/x/text/unicode/norm"
)

// CSVDetectionResult describes a detected domestic or international bill/bank CSV format and cleaned payload.
type CSVDetectionResult struct {
	Template         string        `json:"template"` // wechat|alipay|cmb|icbc|ccb|boc|apple_card|wise|stripe|generic
	Label            string        `json:"label"`
	Confidence       float64       `json:"confidence"`
	HeaderRowIndex   int           `json:"header_row_index"`
	SkippedLines     int           `json:"skipped_lines"`
	SuggestedMapping ImportMapping `json:"suggested_mapping"`
	CleanedCSV       string        `json:"cleaned_csv"`
}

// ImportPairSuggestion highlights likely internal transfers or refund pairs inside a preview batch.
type ImportPairSuggestion struct {
	Kind        string `json:"kind"` // internal_transfer|refund_pair
	FirstRow    int    `json:"first_row"`
	SecondRow   int    `json:"second_row"`
	AmountMinor int64  `json:"amount_minor"`
	Merchant    string `json:"merchant"`
	Reason      string `json:"reason"`
}

func parseCSVHeaderCols(line string) []string {
	r := csv.NewReader(strings.NewReader(line))
	r.FieldsPerRecord = -1
	cols, err := r.Read()
	if err != nil {
		return nil
	}
	out := make([]string, 0, len(cols))
	for _, c := range cols {
		out = append(out, strings.TrimSpace(norm.NFKC.String(c)))
	}
	return out
}

func detectPreambleBankHint(line string) string {
	lower := strings.ToLower(norm.NFKC.String(line))
	switch {
	case strings.Contains(lower, "中国工商银行") || strings.Contains(lower, "工商银行") || strings.Contains(lower, "icbc"):
		return "icbc"
	case strings.Contains(lower, "中国建设银行") || strings.Contains(lower, "建设银行") || strings.Contains(lower, "龙卡") || strings.Contains(lower, "ccb"):
		return "ccb"
	case strings.Contains(lower, "招商银行") || strings.Contains(lower, "一卡通") || strings.Contains(lower, "cmb"):
		return "cmb"
	case strings.Contains(lower, "中国银行") || strings.Contains(lower, "长城信用卡") || containsToken(lower, "boc"):
		return "boc"
	default:
		return ""
	}
}

func containsToken(text, token string) bool {
	fields := strings.FieldsFunc(text, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9')
	})
	return slices.Contains(fields, token)
}

func hasAnyCol(cols []string, candidates ...string) bool {
	for _, c := range cols {
		for _, cand := range candidates {
			if c == cand || strings.Contains(c, cand) {
				return true
			}
		}
	}
	return false
}

func hasExactCol(cols []string, candidates ...string) bool {
	for _, c := range cols {
		if slices.Contains(candidates, c) {
			return true
		}
	}
	return false
}

func hasBankDateCol(cols []string) bool {
	return hasAnyCol(cols, "交易日期", "交易时间", "记账日期", "记账日", "交易日")
}

func hasBankAmountCol(cols []string) bool {
	for _, c := range cols {
		if strings.Contains(c, "余额") {
			continue
		}
		if strings.Contains(c, "金额") || c == "支出" || c == "收入" || strings.Contains(c, "支出") || strings.Contains(c, "收入") {
			return true
		}
	}
	return false
}

func hasBankDescCol(cols []string) bool {
	return hasAnyCol(cols, "摘要", "交易对方", "对方户名", "对方账户", "对方账号", "交易场所", "交易描述", "商户")
}

func hasExactColFold(cols []string, candidates ...string) bool {
	for _, c := range cols {
		lc := strings.ToLower(strings.TrimSpace(norm.NFKC.String(c)))
		for _, cand := range candidates {
			if lc == strings.ToLower(cand) {
				return true
			}
		}
	}
	return false
}

func hasAnyColFold(cols []string, candidates ...string) bool {
	for _, c := range cols {
		lc := strings.ToLower(strings.TrimSpace(norm.NFKC.String(c)))
		for _, cand := range candidates {
			lcand := strings.ToLower(cand)
			if lc == lcand || strings.Contains(lc, lcand) {
				return true
			}
		}
	}
	return false
}

var amountHeaderCurrencyRe = regexp.MustCompile(`(?i)\bamount\s*\(([a-z]{3})\)`)

func detectAppleCardCurrency(cols []string) string {
	for _, c := range cols {
		if m := amountHeaderCurrencyRe.FindStringSubmatch(norm.NFKC.String(c)); len(m) == 2 {
			return strings.ToUpper(m[1])
		}
	}
	return "USD"
}

func isWeChatHeader(cols []string) bool {
	if hasExactCol(cols, "交易分类", "收/付款方式", "商品说明", "交易订单号") {
		return false
	}
	return hasExactCol(cols, "交易时间") &&
		hasExactCol(cols, "交易对方") &&
		(hasExactCol(cols, "金额(元)", "支付方式") || (hasExactCol(cols, "金额") && hasExactCol(cols, "收/支") && hasExactCol(cols, "当前状态", "商品", "交易单号")))
}

func isAlipayHeader(cols []string) bool {
	return hasExactCol(cols, "交易时间") &&
		hasExactCol(cols, "交易分类") &&
		hasExactCol(cols, "交易对方") &&
		(hasExactCol(cols, "金额", "金额(元)", "收/付款方式", "商品说明", "交易订单号"))
}

func isAppleCardHeader(cols []string) bool {
	return hasExactColFold(cols, "Transaction Date") &&
		hasExactColFold(cols, "Type") &&
		(hasAnyColFold(cols, "Amount (") || hasExactColFold(cols, "Amount")) &&
		(hasExactColFold(cols, "Merchant") || hasExactColFold(cols, "Description")) &&
		(hasExactColFold(cols, "Clearing Date", "Category") || hasAnyColFold(cols, "Amount ("))
}

func isStripeHeader(cols []string) bool {
	hasID := hasExactColFold(cols, "id", "Balance Transaction ID")
	hasCreated := hasExactColFold(cols, "Created (UTC)", "Created date (UTC)", "Created")
	hasAmount := hasExactColFold(cols, "Amount", "Gross")
	hasCurrency := hasExactColFold(cols, "Currency")
	hasContext := hasExactColFold(cols, "Description", "Type", "Fee", "Net", "Customer Email")
	return hasID && hasCreated && hasAmount && hasCurrency && hasContext
}

func isWiseHeader(cols []string) bool {
	if isStripeHeader(cols) {
		return false
	}
	hasID := hasExactColFold(cols, "TransferWise ID") || (hasExactColFold(cols, "ID") && hasExactColFold(cols, "Date", "Created on", "Finished on"))
	hasAmount := hasExactColFold(cols, "Amount", "Target amount (after fees)", "Source amount (after fees)")
	hasCurrency := hasExactColFold(cols, "Currency", "Target currency", "Source currency")
	hasContext := hasExactColFold(cols, "Description", "Merchant", "Payee Name", "Payer Name", "Payment Reference", "Target name")
	return hasID && hasAmount && hasCurrency && hasContext
}

func detectWeChatMapping(cols []string) ImportMapping {
	used := map[string]bool{}
	return ImportMapping{
		Date:        pickHeaderCol(cols, used, nil, "交易时间"),
		Merchant:    pickHeaderCol(cols, used, nil, "交易对方"),
		Amount:      pickHeaderCol(cols, used, nil, "金额(元)", "金额"),
		Direction:   pickHeaderCol(cols, used, nil, "收/支"),
		Account:     pickHeaderCol(cols, used, nil, "支付方式"),
		Note:        pickHeaderCol(cols, used, nil, "商品", "备注"),
		ExternalRef: pickHeaderCol(cols, used, nil, "交易单号", "商户单号"),
	}
}

func detectAlipayMapping(cols []string) ImportMapping {
	used := map[string]bool{}
	return ImportMapping{
		Date:        pickHeaderCol(cols, used, nil, "交易时间"),
		Merchant:    pickHeaderCol(cols, used, nil, "交易对方"),
		Amount:      pickHeaderCol(cols, used, nil, "金额", "金额(元)"),
		Direction:   pickHeaderCol(cols, used, nil, "收/支"),
		Account:     pickHeaderCol(cols, used, nil, "收/付款方式"),
		Note:        pickHeaderCol(cols, used, nil, "商品说明", "备注"),
		ExternalRef: pickHeaderCol(cols, used, nil, "交易订单号", "商家订单号"),
	}
}

func detectAppleCardMapping(cols []string, hasCurrencyCol bool) ImportMapping {
	used := map[string]bool{}
	m := ImportMapping{
		Date:      pickHeaderCol(cols, used, nil, "Transaction Date"),
		Merchant:  pickHeaderCol(cols, used, nil, "Merchant", "Description"),
		Amount:    pickHeaderCol(cols, used, nil, "Amount (USD)", "Amount (", "Amount"),
		Direction: pickHeaderCol(cols, used, nil, "Type"),
	}
	if hasCurrencyCol {
		m.Currency = pickHeaderCol(cols, used, nil, "Currency")
	} else {
		m.Currency = "Currency"
	}
	m.Note = pickHeaderCol(cols, used, nil, "Description", "Category")
	return m
}

func detectWiseMapping(cols []string) ImportMapping {
	used := map[string]bool{}
	return ImportMapping{
		Date:        pickHeaderCol(cols, used, nil, "Date", "Created on", "Finished on"),
		Amount:      pickHeaderCol(cols, used, []string{"balance", "fee"}, "Amount", "Target amount (after fees)", "Source amount (after fees)"),
		Currency:    pickHeaderCol(cols, used, []string{"fee"}, "Currency", "Target currency", "Source currency"),
		Merchant:    pickHeaderCol(cols, used, []string{"card", "balance"}, "Merchant", "Payee Name", "Payer Name", "Target name", "Description"),
		Direction:   pickHeaderCol(cols, used, nil, "Direction"),
		Account:     pickHeaderCol(cols, used, []string{"balance"}, "Card Last Four Digits", "Account"),
		ExternalRef: pickHeaderCol(cols, used, nil, "TransferWise ID", "ID"),
		Note:        pickHeaderCol(cols, used, nil, "Note", "Payment Reference", "Description"),
	}
}

func detectStripeMapping(cols []string) ImportMapping {
	used := map[string]bool{}
	return ImportMapping{
		Date:        pickHeaderCol(cols, used, nil, "Created (UTC)", "Created date (UTC)", "Created"),
		Amount:      pickHeaderCol(cols, used, []string{"fee", "net", "refunded"}, "Amount", "Gross"),
		Currency:    pickHeaderCol(cols, used, nil, "Currency"),
		Merchant:    pickHeaderCol(cols, used, nil, "Description", "Customer Description", "Customer Email", "Statement Descriptor", "Type"),
		Direction:   pickHeaderCol(cols, used, nil, "Type", "Direction"),
		Status:      pickHeaderCol(cols, used, nil, "Status"),
		ExternalRef: pickHeaderCol(cols, used, nil, "Balance Transaction ID", "id"),
		Note:        pickHeaderCol(cols, used, nil, "Description", "Note"),
	}
}

func normalizeInternationalCSVRows(cleaned, template string, cols []string, mapping ImportMapping) string {
	r := csv.NewReader(strings.NewReader(cleaned))
	r.FieldsPerRecord = -1
	records, err := r.ReadAll()
	if err != nil || len(records) == 0 {
		return cleaned
	}
	headers := make([]string, len(records[0]))
	colIndex := map[string]int{}
	for idx, h := range records[0] {
		normH := strings.TrimSpace(norm.NFKC.String(h))
		headers[idx] = normH
		if _, exists := colIndex[normH]; !exists {
			colIndex[normH] = idx
		}
	}

	appendCurrency := ""
	if template == "apple_card" {
		if _, exists := colIndex["Currency"]; !exists && !hasExactColFold(cols, "Currency") {
			appendCurrency = detectAppleCardCurrency(cols)
			headers = append(headers, "Currency")
		}
	}

	var out bytes.Buffer
	w := csv.NewWriter(&out)
	_ = w.Write(headers)

	merchantIdx, hasMerchant := colIndex[mapping.Merchant]
	descIdx, hasDesc := colIndex["Description"]
	payeeIdx, hasPayee := colIndex["Payee Name"]
	typeIdx, hasType := colIndex["Type"]

	for _, row := range records[1:] {
		nonEmpty := false
		for _, cell := range row {
			if strings.TrimSpace(cell) != "" {
				nonEmpty = true
				break
			}
		}
		if !nonEmpty {
			continue
		}
		normRow := make([]string, len(records[0]))
		copy(normRow, row)
		if hasMerchant && strings.TrimSpace(normRow[merchantIdx]) == "" {
			switch {
			case template == "wise" && hasDesc && strings.TrimSpace(normRow[descIdx]) != "":
				normRow[merchantIdx] = strings.TrimSpace(normRow[descIdx])
			case template == "wise" && hasPayee && strings.TrimSpace(normRow[payeeIdx]) != "":
				normRow[merchantIdx] = strings.TrimSpace(normRow[payeeIdx])
			case template == "stripe" && hasType && strings.TrimSpace(normRow[typeIdx]) != "":
				normRow[merchantIdx] = strings.TrimSpace(normRow[typeIdx])
			}
		}
		if appendCurrency != "" {
			normRow = append(normRow, appendCurrency)
		}
		_ = w.Write(normRow)
	}
	w.Flush()
	if w.Error() != nil {
		return cleaned
	}
	return strings.TrimSuffix(out.String(), "\n")
}

// DetectCSVFormat inspects raw CSV text (with optional preamble metadata rows like WeChat/Alipay/CMB/ICBC/CCB/BOC
// as well as international templates like Apple Card, Wise, Stripe)
// and returns the detected template, suggested column mapping, and header-aligned CSV.
func DetectCSVFormat(content string) CSVDetectionResult {
	normalized := strings.ReplaceAll(strings.TrimPrefix(content, "\ufeff"), "\r\n", "\n")
	normalized = strings.ReplaceAll(normalized, "\r", "\n")
	lines := strings.Split(normalized, "\n")

	headerIdx := -1
	template := "generic"
	label := "通用 CSV 格式"
	confidence := 0.5
	mapping := ImportMapping{}
	preambleHint := ""
	var matchedCols []string

	for idx, rawLine := range lines {
		if idx > 40 {
			break
		}
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		if hint := detectPreambleBankHint(line); hint != "" && preambleHint == "" {
			preambleHint = hint
		}
		cols := parseCSVHeaderCols(line)
		if len(cols) < 3 {
			continue
		}

		switch {
		case isWeChatHeader(cols):
			headerIdx = idx
			template = "wechat"
			label = "微信支付账单"
			confidence = 0.98
			mapping = detectWeChatMapping(cols)
		case isAlipayHeader(cols):
			headerIdx = idx
			template = "alipay"
			label = "支付宝交易流水"
			confidence = 0.98
			mapping = detectAlipayMapping(cols)
		case isAppleCardHeader(cols):
			headerIdx = idx
			template = "apple_card"
			label = "Apple Card 账单 CSV"
			confidence = 0.97
			mapping = detectAppleCardMapping(cols, hasExactColFold(cols, "Currency"))
		case isStripeHeader(cols):
			headerIdx = idx
			template = "stripe"
			label = "Stripe 收支明细 CSV"
			confidence = 0.97
			mapping = detectStripeMapping(cols)
		case isWiseHeader(cols):
			headerIdx = idx
			template = "wise"
			label = "Wise 多币种账单 CSV"
			confidence = 0.97
			mapping = detectWiseMapping(cols)
		case hasBankDateCol(cols) &&
			((hasAnyCol(cols, "交易场所") && hasAnyCol(cols, "摘要") && (hasAnyCol(cols, "交易金额", "记账金额", "对方户名"))) ||
				(hasAnyCol(cols, "交易金额(收入)", "记账金额(收入)") && hasAnyCol(cols, "交易金额(支出)", "记账金额(支出)")) ||
				(hasExactCol(cols, "钞/汇") && hasExactCol(cols, "摘要") && hasAnyCol(cols, "交易场所")) ||
				(preambleHint == "icbc" && hasBankAmountCol(cols) && hasBankDescCol(cols))):
			headerIdx = idx
			template = "icbc"
			label = "中国工商银行账单"
			confidence = 0.96
			mapping = inferMappingFromHeaders(cols)
		case hasBankDateCol(cols) &&
			(hasAnyCol(cols, "交易地点/附言", "对方账号与户名") ||
				(hasExactCol(cols, "币别") && hasExactCol(cols, "钞汇") && hasBankAmountCol(cols)) ||
				(hasExactCol(cols, "记账日") && hasExactCol(cols, "交易日期") && hasExactCol(cols, "支出") && hasExactCol(cols, "收入") && hasExactCol(cols, "账户余额")) ||
				(preambleHint == "ccb" && hasBankAmountCol(cols) && hasBankDescCol(cols))):
			headerIdx = idx
			template = "ccb"
			label = "中国建设银行账单"
			confidence = 0.96
			mapping = inferMappingFromHeaders(cols)
		case hasBankDateCol(cols) &&
			(hasAnyCol(cols, "业务摘要") && (hasBankAmountCol(cols) || hasAnyCol(cols, "对方账户名称", "交易渠道/场所")) ||
				hasAnyCol(cols, "对方账户名称", "交易渠道/场所") ||
				(hasExactCol(cols, "收入金额") && hasExactCol(cols, "支出金额") && hasExactCol(cols, "余额")) ||
				(preambleHint == "boc" && hasBankAmountCol(cols) && hasBankDescCol(cols))):
			headerIdx = idx
			template = "boc"
			label = "中国银行账单"
			confidence = 0.96
			mapping = inferMappingFromHeaders(cols)
		case (hasAnyCol(cols, "交易日", "记账日", "记账日期") &&
			hasAnyCol(cols, "交易摘要", "交易描述") &&
			(hasAnyCol(cols, "交易金额", "人民币金额", "记账金额") || preambleHint == "cmb")) ||
			(preambleHint == "cmb" && hasBankDateCol(cols) && hasBankAmountCol(cols) && hasBankDescCol(cols)):
			headerIdx = idx
			template = "cmb"
			label = "招商银行账单"
			confidence = 0.95
			mapping = inferMappingFromHeaders(cols)
		}
		if headerIdx >= 0 {
			matchedCols = cols
			break
		}
	}

	if headerIdx < 0 {
		// Fall back to first non-empty line and inspect column headers generically
		for idx, rawLine := range lines {
			line := strings.TrimSpace(rawLine)
			if line == "" {
				continue
			}
			if cols := parseCSVHeaderCols(line); len(cols) >= 2 {
				headerIdx = idx
				matchedCols = cols
				mapping = inferMappingFromHeaders(cols)
			}
			break
		}
		if headerIdx < 0 {
			headerIdx = 0
		}
	}

	cleaned := strings.Join(lines[headerIdx:], "\n")
	if template == "apple_card" || template == "wise" || template == "stripe" {
		cleaned = normalizeInternationalCSVRows(cleaned, template, matchedCols, mapping)
	}
	return CSVDetectionResult{
		Template:         template,
		Label:            label,
		Confidence:       confidence,
		HeaderRowIndex:   headerIdx,
		SkippedLines:     headerIdx,
		SuggestedMapping: mapping,
		CleanedCSV:       cleaned,
	}
}

func pickHeaderCol(cols []string, used map[string]bool, exclude []string, patterns ...string) string {
	matchesExcluded := func(col string) bool {
		for _, ex := range exclude {
			if strings.Contains(col, ex) {
				return true
			}
		}
		return false
	}
	for _, pat := range patterns {
		patLower := strings.ToLower(pat)
		for _, raw := range cols {
			col := strings.TrimSpace(norm.NFKC.String(raw))
			if col == "" || used[col] || matchesExcluded(col) {
				continue
			}
			if strings.ToLower(col) == patLower {
				used[col] = true
				return col
			}
		}
		for _, raw := range cols {
			col := strings.TrimSpace(norm.NFKC.String(raw))
			if col == "" || used[col] || matchesExcluded(col) {
				continue
			}
			if strings.Contains(strings.ToLower(col), patLower) {
				used[col] = true
				return col
			}
		}
	}
	return ""
}

func inferMappingFromHeaders(cols []string) ImportMapping {
	used := make(map[string]bool, len(cols))
	var m ImportMapping
	m.Date = pickHeaderCol(cols, used, nil,
		"交易日期", "交易时间", "交易日", "记账日期", "记账日", "日期", "date", "时间",
	)
	m.Amount = pickHeaderCol(cols, used, []string{"余额", "收入"},
		"金额(元)", "人民币金额", "交易金额(支出)", "记账金额(支出)", "交易金额", "记账金额", "结算金额", "支出金额", "金额", "amount", "支出",
	)
	m.Merchant = pickHeaderCol(cols, used, []string{"卡号", "余额"},
		"交易对方", "对方账户名称", "对方账号与户名", "对方户名", "商户名称/城市", "商户名称", "商户", "merchant",
		"交易描述", "交易场所", "交易摘要", "业务摘要", "摘要", "描述", "description",
	)
	m.Direction = pickHeaderCol(cols, used, nil,
		"收/支", "借/贷", "借贷标志", "方向", "direction", "交易类型", "类型",
	)
	m.Currency = pickHeaderCol(cols, used, nil,
		"交易币种", "记账币种", "币种", "币别", "currency",
	)
	m.Account = pickHeaderCol(cols, used, []string{"余额", "对方"},
		"支付方式", "收/付款方式", "卡号末四位", "卡号后四位", "交易卡号", "账户", "卡号", "account",
	)
	m.ExternalRef = pickHeaderCol(cols, used, nil,
		"交易单号", "交易订单号", "交易流水号", "流水号", "交易参考号", "凭证号", "external_ref",
	)
	m.Status = pickHeaderCol(cols, used, nil,
		"当前状态", "交易状态", "状态", "status",
	)
	m.Note = pickHeaderCol(cols, used, nil,
		"商品说明", "商品", "交易地点/附言", "附言", "备注", "说明",
		"交易渠道/场所", "交易场所", "交易摘要", "业务摘要", "摘要", "description", "note",
	)
	return m
}

func parseDraftTime(d ImportDraft) (time.Time, bool) {
	candidates := []string{d.Entry.OccurredAt, d.Entry.BusinessDate}
	layouts := []string{time.RFC3339, "2006-01-02 15:04:05", "2006-01-02 15:04", time.DateOnly}
	for _, s := range candidates {
		trimmed := strings.TrimSpace(s)
		if trimmed == "" {
			continue
		}
		for _, layout := range layouts {
			if t, err := time.Parse(layout, trimmed); err == nil {
				return t, true
			}
		}
	}
	return time.Time{}, false
}

func draftMerchant(d ImportDraft) string {
	if d.Entry.MerchantName != nil {
		return strings.TrimSpace(*d.Entry.MerchantName)
	}
	return ""
}

func draftNote(d ImportDraft) string {
	if d.Entry.Note != nil {
		return strings.TrimSpace(*d.Entry.Note)
	}
	return ""
}

func hasTransferKeyword(s string) bool {
	lower := strings.ToLower(s)
	for _, kw := range []string{"转账", "零钱通", "余额宝", "信用卡还款", "还信用卡", "transfer", "充值", "提现"} {
		if strings.Contains(lower, kw) {
			return true
		}
	}
	return false
}

// DetectPairSuggestions scans parsed import drafts for likely internal transfer pairs
// (matching amount within 24h) or refund pairs (matching merchant & amount within 14d).
func DetectPairSuggestions(drafts []ImportDraft) []ImportPairSuggestion {
	suggestions := make([]ImportPairSuggestion, 0)
	used := make(map[int]bool)

	for i := 0; i < len(drafts); i++ {
		if used[i] {
			continue
		}
		a := drafts[i]
		if a.Entry.AmountMinor <= 0 {
			continue
		}
		ta, okA := parseDraftTime(a)
		ma := draftMerchant(a)

		for j := i + 1; j < len(drafts); j++ {
			if used[j] {
				continue
			}
			b := drafts[j]
			if b.Entry.AmountMinor != a.Entry.AmountMinor {
				continue
			}
			tb, okB := parseDraftTime(b)
			if !okA || !okB {
				continue
			}
			hours := math.Abs(tb.Sub(ta).Hours())
			mb := draftMerchant(b)

			oppositeFlow := (a.Entry.Direction == "expense" && (b.Entry.Direction == "income" || b.Entry.Direction == "refund")) ||
				((a.Entry.Direction == "income" || a.Entry.Direction == "refund") && b.Entry.Direction == "expense") ||
				(a.Entry.Direction == "transfer" || b.Entry.Direction == "transfer")

			if !oppositeFlow {
				continue
			}

			// 1. Refund pair: same non-empty merchant and one side is refund/income within 14 days
			if ma != "" && strings.EqualFold(ma, mb) && hours <= 14*24 &&
				(a.Entry.Direction == "refund" || b.Entry.Direction == "refund" || a.Entry.Direction == "income" || b.Entry.Direction == "income") &&
				!hasTransferKeyword(ma+" "+draftNote(a)+" "+draftNote(b)) {
				used[i], used[j] = true, true
				suggestions = append(suggestions, ImportPairSuggestion{
					Kind:        "refund_pair",
					FirstRow:    a.Row,
					SecondRow:   b.Row,
					AmountMinor: a.Entry.AmountMinor,
					Merchant:    ma,
					Reason:      fmt.Sprintf("同商户「%s」14 天内存在同额一出一退", ma),
				})
				break
			}

			// 2. Internal transfer: within 24h across different accounts or transfer keywords
			diffAccount := a.Entry.AccountID != "" && b.Entry.AccountID != "" && a.Entry.AccountID != b.Entry.AccountID
			if hours <= 24 && (diffAccount || hasTransferKeyword(ma+" "+mb+" "+draftNote(a)+" "+draftNote(b))) {
				used[i], used[j] = true, true
				label := ma
				if label == "" {
					label = mb
				}
				if label == "" {
					label = "账户间划转"
				}
				suggestions = append(suggestions, ImportPairSuggestion{
					Kind:        "internal_transfer",
					FirstRow:    a.Row,
					SecondRow:   b.Row,
					AmountMinor: a.Entry.AmountMinor,
					Merchant:    label,
					Reason:      "24 小时内等额资金双向流动，疑似内部转账/还款",
				})
				break
			}
		}
	}
	return suggestions
}

// DetectCSV inspects CSV content for known domestic templates (WeChat/Alipay/CMB/ICBC/CCB/BOC).
func (i *Importer) DetectCSV(content string) CSVDetectionResult {
	return DetectCSVFormat(content)
}

// SuggestPairs detects potential internal transfer and refund pairs in a preview draft list.
func (i *Importer) SuggestPairs(drafts []ImportDraft) []ImportPairSuggestion {
	return DetectPairSuggestions(drafts)
}
