package nlp

import (
	"testing"
	"time"
)

func TestLocal(t *testing.T) {
	date := time.Date(2026, 12, 1, 15, 0, 0, 0, time.UTC)
	for _, c := range []struct {
		text, day, dir, cur, merchant string
		amt                           int64
		people                        int
	}{
		{"昨晚和朋友吃海底捞 AA 240 招行卡 #聚餐", "2026-11-30", "expense", "CNY", "海底捞", 24000, 2},
		{"昨天 和3个朋友吃海底捞 AA 360元 招行卡 #聚餐", "2026-11-30", "expense", "CNY", "海底捞", 36000, 4},
		{"前天 Starbucks 3人AA $36.60 #出差", "2026-11-29", "expense", "USD", "Starbucks", 3660, 3},
		{"今天发工资 18500 招行", "2026-12-01", "income", "CNY", "", 1850000, 0},
	} {
		r := ParseLocal(c.text, date, []Choice{{"acct_actual", "招商银行卡", ""}}, []Choice{{"cat_real", "餐饮", "expense"}})
		if r == nil || r.Direction != c.dir || r.BusinessDate != c.day || *r.AmountMinor != c.amt || r.Currency != c.cur {
			t.Fatalf("%s: %+v", c.text, r)
		}
		if c.merchant != "" && (r.MerchantName == nil || *r.MerchantName != c.merchant || len(r.TagNames) != 1 || r.CategoryID == nil || *r.CategoryID != "cat_real") {
			t.Fatalf("%+v", r)
		}
		if c.merchant != "Starbucks" && (r.AccountID == nil || *r.AccountID != "acct_actual") {
			t.Fatal(r)
		}
		if c.people != 0 && (r.AASplit == nil || r.AASplit.PeopleCount != c.people || r.AASplit.MyShareMinor != c.amt/int64(c.people) || r.AASplit.ReceivableMinor != c.amt-r.AASplit.MyShareMinor) {
			t.Fatal(r)
		}
	}
	for _, s := range []string{"去买菜", "前天 3人AA #123", "付 1.239 元"} {
		if r := ParseLocal(s, date, nil, nil); r != nil {
			t.Fatal(r)
		}
	}
}

func BenchmarkParseLocal(b *testing.B) {
	accounts := []Choice{{"acct_card", "招商银行卡", ""}}
	categories := []Choice{{"cat_food", "餐饮", "expense"}}
	day := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	for b.Loop() {
		ParseLocal("昨晚和朋友吃海底捞 AA 240 招行卡 #聚餐", day, accounts, categories)
	}
}
