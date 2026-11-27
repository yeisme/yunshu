package importsvc

import (
	"encoding/csv"
	"fmt"
	"math"
	"strings"
	"time"
)

// CSVDetectionResult describes a detected domestic bill/bank CSV format and cleaned payload.
type CSVDetectionResult struct {
	Template         string        `json:"template"` // wechat|alipay|cmb|generic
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

// DetectCSVFormat inspects raw CSV text (with optional preamble metadata rows like WeChat/Alipay/CMB)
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

	for idx, rawLine := range lines {
		line := strings.TrimSpace(rawLine)
		if line == "" {
			continue
		}
		if strings.Contains(line, "交易时间") && strings.Contains(line, "交易对方") && (strings.Contains(line, "金额(元)") || strings.Contains(line, "支付方式")) {
			headerIdx = idx
			template = "wechat"
			label = "微信支付账单"
			confidence = 0.98
			mapping = ImportMapping{
				Date:        "交易时间",
				Merchant:    "交易对方",
				Amount:      "金额(元)",
				Direction:   "收/支",
				Account:     "支付方式",
				Note:        "商品",
				ExternalRef: "交易单号",
			}
			break
		}
		if strings.Contains(line, "交易时间") && strings.Contains(line, "交易分类") && strings.Contains(line, "交易对方") {
			headerIdx = idx
			template = "alipay"
			label = "支付宝交易流水"
			confidence = 0.98
			mapping = ImportMapping{
				Date:        "交易时间",
				Merchant:    "交易对方",
				Amount:      "金额",
				Direction:   "收/支",
				Account:     "收/付款方式",
				Note:        "商品说明",
				ExternalRef: "交易订单号",
			}
			break
		}
		if (strings.Contains(line, "交易日") || strings.Contains(line, "记账日")) &&
			(strings.Contains(line, "交易摘要") || strings.Contains(line, "交易描述")) &&
			(strings.Contains(line, "交易金额") || strings.Contains(line, "人民币金额") || strings.Contains(line, "记账金额")) {
			headerIdx = idx
			template = "cmb"
			label = "招商银行账单"
			confidence = 0.95
			r := csv.NewReader(strings.NewReader(line))
			cols, _ := r.Read()
			mapping = inferMappingFromHeaders(cols)
			break
		}
		if idx > 40 {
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
			r := csv.NewReader(strings.NewReader(line))
			if cols, err := r.Read(); err == nil && len(cols) >= 2 {
				headerIdx = idx
				mapping = inferMappingFromHeaders(cols)
			}
			break
		}
		if headerIdx < 0 {
			headerIdx = 0
		}
	}

	cleaned := strings.Join(lines[headerIdx:], "\n")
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

func inferMappingFromHeaders(cols []string) ImportMapping {
	var m ImportMapping
	for _, c := range cols {
		col := strings.TrimSpace(c)
		lower := strings.ToLower(col)
		switch {
		case m.Date == "" && (lower == "date" || strings.Contains(col, "日期") || strings.Contains(col, "交易日") || strings.Contains(col, "记账日") || strings.Contains(col, "时间")):
			m.Date = col
		case m.Amount == "" && (lower == "amount" || strings.Contains(col, "金额") || strings.Contains(col, "人民币")):
			m.Amount = col
		case m.Merchant == "" && (lower == "merchant" || strings.Contains(col, "商户") || strings.Contains(col, "交易对方") || strings.Contains(col, "交易摘要") || strings.Contains(col, "描述")):
			m.Merchant = col
		case m.Direction == "" && (lower == "direction" || strings.Contains(col, "收/支") || strings.Contains(col, "方向") || strings.Contains(col, "类型")):
			m.Direction = col
		case m.Account == "" && (lower == "account" || strings.Contains(col, "账户") || strings.Contains(col, "卡号") || strings.Contains(col, "支付方式")):
			m.Account = col
		case m.Note == "" && (lower == "note" || strings.Contains(col, "备注") || strings.Contains(col, "说明") || strings.Contains(col, "商品")):
			m.Note = col
		}
	}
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

// DetectCSV inspects CSV content for known domestic templates (WeChat/Alipay/CMB).
func (i *Importer) DetectCSV(content string) CSVDetectionResult {
	return DetectCSVFormat(content)
}

// SuggestPairs detects potential internal transfer and refund pairs in a preview draft list.
func (i *Importer) SuggestPairs(drafts []ImportDraft) []ImportPairSuggestion {
	return DetectPairSuggestions(drafts)
}
