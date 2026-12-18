package nlp

import (
	"golang.org/x/text/unicode/norm"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
	"yunshu/internal/importsvc"
)

type Choice struct{ ID, Name, Kind string }
type AASplit struct {
	PeopleCount     int   `json:"people_count"`
	MyShareMinor    int64 `json:"my_share_minor"`
	ReceivableMinor int64 `json:"receivable_minor"`
}
type Result struct {
	Direction     string   `json:"direction"`
	AmountMinor   *int64   `json:"amount_minor"`
	Currency      string   `json:"currency"`
	BusinessDate  string   `json:"business_date"`
	MerchantName  *string  `json:"merchant_name"`
	AccountID     *string  `json:"account_id"`
	CategoryID    *string  `json:"category_id"`
	TagNames      []string `json:"tag_names"`
	AASplit       *AASplit `json:"aa_split,omitempty"`
	Confidence    float64  `json:"confidence"`
	TokensMatched []string `json:"tokens_matched"`
	Engine        string   `json:"engine"`
}

var tag = regexp.MustCompile(`#([\pL\pN_-]+)`)
var companions = regexp.MustCompile(`(?:和|跟|与|同)\s*([0-9]+)\s*(?:个|位|名)?\s*(?:朋友|同事|同学|伙伴|家人|人)(?:一起)?(?:吃|喝)?`)
var people = regexp.MustCompile(`(?i)(?:([0-9]+)\s*人\s*AA|AA\s*([0-9]+)\s*人|AA)`)
var amount = regexp.MustCompile(`(?:\$|¥)?[0-9]+(?:\.[0-9]+)?(?:元|块[0-9]{0,2})?`)
var phrases = strings.NewReplacer("大前天", " 大前天 ", "昨晚上", " 昨天 ", "昨晚", " 昨天 ", "昨日", " 昨天 ", "昨天", " 昨天 ", "今天", " 今天 ", "前天", " 前天 ", "和朋友吃", " ", "一起吃", " ", "发工资", " 工资 ", "收到工资", " 工资 ", "发奖金", " 奖金 ", "收入", " 收入 ", "退款", " 退款 ", "美元", " USD ", "港币", " HKD ", "人民币", " CNY ", "¥", " ")

func matchChoice(text string, choices []Choice, kind string) (*string, string) {
	best, word, id := 0, "", ""
	for _, c := range choices {
		if kind != "" && c.Kind != "" && c.Kind != kind {
			continue
		}
		names := []string{c.Name}
		if strings.Contains(c.Name, "招商") {
			names = append(names, "招行卡", "招行")
		}
		for _, suffix := range []string{"银行卡", "信用卡", "银行", "卡"} {
			if n := strings.TrimSuffix(c.Name, suffix); n != c.Name && utf8.RuneCountInString(n) >= 2 {
				names = append(names, n)
			}
		}
		for _, n := range names {
			size := utf8.RuneCountInString(n)
			if size < best || size == 0 || !strings.Contains(strings.ToLower(text), strings.ToLower(n)) {
				continue
			}
			if size == best && c.ID != id {
				id = ""
				continue
			}
			id, word, best = c.ID, n, size
		}
	}
	if id == "" {
		return nil, ""
	}
	return &id, word
}
func split(amount int64, count int) *AASplit {
	mine := amount / int64(count)
	if amount%int64(count) != 0 {
		mine++
	}
	return &AASplit{count, mine, amount - mine}
}
func ParseLocal(text string, today time.Time, accounts, categories []Choice) *Result {
	if len(text) > 8192 {
		return nil
	}
	text = norm.NFKC.String(text)
	r := Result{Engine: "local", Confidence: 0.8, TagNames: []string{}, TokensMatched: []string{}}
	text = tag.ReplaceAllStringFunc(text, func(s string) string {
		name := s[1:]
		if !slices.Contains(r.TagNames, name) {
			r.TagNames = append(r.TagNames, name)
		}
		return " "
	})
	var account string
	r.AccountID, account = matchChoice(text, accounts, "")
	if account != "" {
		text = strings.ReplaceAll(text, account, " ")
		r.TokensMatched = append(r.TokensMatched, account)
	}
	count := 0
	companionCount := 0
	if cm := companions.FindStringSubmatch(text); cm != nil {
		if n, err := strconv.Atoi(cm[1]); err == nil && n >= 1 && n < 10000 {
			companionCount = n + 1
		}
		text = strings.Replace(text, cm[0], " ", 1)
		r.TokensMatched = append(r.TokensMatched, cm[0])
	}
	if m := people.FindStringSubmatch(text); m != nil {
		count = 2
		if companionCount >= 2 {
			count = companionCount
		}
		if raw := m[1] + m[2]; raw != "" {
			n, err := strconv.Atoi(raw)
			if err != nil || n < 2 || n > 10000 {
				return nil
			}
			count = n
		}
		text = strings.Replace(text, m[0], " ", 1)
		r.TokensMatched = append(r.TokensMatched, m[0])
	}
	source := text
	text = phrases.Replace(text)
	text = amount.ReplaceAllString(text, " $0 ")
	d, err := importsvc.ParseQuickCapture(text, today, nil, nil)
	if err != nil || d.AmountMinor <= 0 {
		return nil
	}
	r.Direction, r.Currency, r.BusinessDate, r.AmountMinor, r.MerchantName = d.Direction, d.Currency, d.BusinessDate, &d.AmountMinor, d.MerchantName
	for _, tok := range d.Tokens {
		if tok.Kind != "note" {
			r.TokensMatched = append(r.TokensMatched, tok.Text)
		}
	}
	r.CategoryID, _ = matchChoice(source, categories, r.Direction)
	if r.CategoryID == nil && r.Direction == "expense" {
		for _, kw := range []string{"吃", "餐", "咖啡", "Starbucks", "海底捞"} {
			if strings.Contains(strings.ToLower(source), strings.ToLower(kw)) {
				r.CategoryID, _ = matchChoice("餐饮美食", categories, "expense")
				break
			}
		}
	}
	if count > 0 {
		r.AASplit = split(d.AmountMinor, count)
	}
	return &r
}
