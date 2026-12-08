// Package testfixture provides deterministic inputs for tests and the isolated preview server.
package testfixture

import (
	"fmt"
	"time"
	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

type ledgerBuilder struct {
	model.LedgerSeed
	key string
}

func (d *ledgerBuilder) finish() *ledger.Dataset {
	result, err := ledger.NewSnapshotFromSeed(d.LedgerSeed)
	if err != nil {
		panic(err)
	}
	return result
}

func strp(v string) *string { return &v }

type entrySpec struct {
	at          string // local time "2006-01-02 15:04"
	amountMinor int64
	merchant    string
	category    string // "" = uncategorized
	account     string
	source      string
	status      string
	reason      string
}

func (d *ledgerBuilder) add(i int, s entrySpec) {
	t, err := time.ParseInLocation("2006-01-02 15:04", s.at, model.Shanghai)
	if err != nil {
		panic(err)
	}
	e := model.LedgerEntry{
		EntryID: fmt.Sprintf("led_%s_%04d", d.key, i), OccurredAt: t.Format(time.RFC3339), BusinessDate: t.Format("2006-01-02"),
		AmountMinor: s.amountMinor, Currency: "CNY", Direction: "expense", AccountID: s.account, MerchantName: strp(s.merchant),
		Status: s.status, DedupeKey: fmt.Sprintf("%s|%d|%s|%s", s.source, s.amountMinor, t.Format("2006-01-02"), s.merchant),
		ImportBatchID: strp("imp_" + s.source + "_01"), LineageID: fmt.Sprintf("lin_%s_%04d", d.key, i), Revision: 1,
		SourceRefs: []string{s.source},
	}
	if s.category != "" {
		e.CategoryID = strp(s.category)
	}
	switch s.status {
	case "confirmed":
		e.ConfirmedAt = strp(t.Add(26 * time.Hour).Format(time.RFC3339))
	case "pending":
		e.PendingReason = strp(s.reason)
	case "excluded":
		e.ExcludedReason = strp(s.reason)
	}
	d.Entries = append(d.Entries, e)

}

// addIncome shares the deterministic timestamp/id path with expenses while
// preserving income rows for the ledger and budget narrative.
func (d *ledgerBuilder) addIncome(i int, s entrySpec) {
	d.add(i, s)
	d.Entries[len(d.Entries)-1].Direction = "income"
}

func HistoricalSample() *ledger.Dataset {
	d := &ledgerBuilder{key: "real", LedgerSeed: model.LedgerSeed{At: time.Date(2026, 11, 21, 15, 0, 0, 0, model.Shanghai)}}
	d.Accounts = map[string]model.Account{"acct_cloud": {AccountID: "acct_cloud", Name: "腾讯云账户", AccountType: "service", Institution: strp("腾讯云"), Currency: "CNY", Status: "active", SourceID: strp("src_csv_import")}}
	d.Sources = []model.Source{{SourceID: "src_csv_import", Name: "CSV 导入", SourceType: "csv", LastSuccessAt: strp("2026-11-20T15:00:00+08:00"), CoverageStart: strp("2026-11-01"), CoverageEnd: strp("2026-11-21"), Status: "active"}}
	for i, s := range []entrySpec{
		{"2026-11-01 10:12", 108800, "腾讯云", "", "acct_cloud", "src_csv_import", "confirmed", ""},
		{"2026-11-03 09:30", 8800, "腾讯云", "", "acct_cloud", "src_csv_import", "confirmed", ""},
		{"2026-11-05 14:05", 2150, "腾讯云", "", "acct_cloud", "src_csv_import", "confirmed", ""},
		{"2026-11-05 14:06", 2150, "腾讯云", "", "acct_cloud", "src_csv_import_conflict", "pending", "source_conflict"},
	} {
		d.add(i+1, s)
	}
	return d.finish()
}

// rng is a tiny deterministic generator so the demo ledger is identical on every run.
type rng struct{ s uint64 }

func (r *rng) next() uint64 { r.s = r.s*6364136223846793005 + 1442695040888963407; return r.s >> 33 }
func (r *rng) f() float64   { return float64(r.next()%1_000_000) / 1_000_000 }
func (r *rng) between(lo, hi int64) int64 {
	if hi <= lo {
		return lo
	}
	return lo + int64(r.next()%uint64(hi-lo+1))
}

type recurring struct {
	merchant, category, account string
	day                         int
	lo, hi                      int64 // minor units
}

type frequent struct {
	merchant, category, account string
	perWeek                     float64
	lo, hi                      int64
}

func LedgerAsOf() time.Time { return time.Date(2026, 11, 30, 23, 59, 0, 0, model.Shanghai) }

func Ledger() *ledger.Dataset {
	d := &ledgerBuilder{key: "demo", LedgerSeed: model.LedgerSeed{At: LedgerAsOf()}}
	d.Accounts = map[string]model.Account{
		"acct_cmb_debit": {AccountID: "acct_cmb_debit", Name: "招商银行储蓄卡", AccountType: "bank", Institution: strp("招商银行"), Currency: "CNY", Status: "active", SourceID: strp("src_cmb")},
		"acct_cmb_card":  {AccountID: "acct_cmb_card", Name: "招商银行信用卡", AccountType: "card", Institution: strp("招商银行"), Currency: "CNY", Status: "active", SourceID: strp("src_cmb")},
		"acct_alipay":    {AccountID: "acct_alipay", Name: "支付宝", AccountType: "wallet", Institution: strp("支付宝"), Currency: "CNY", Status: "active", SourceID: strp("src_alipay")},
		"acct_wechat":    {AccountID: "acct_wechat", Name: "微信支付", AccountType: "wallet", Institution: strp("微信"), Currency: "CNY", Status: "active", SourceID: strp("src_wechat")},
	}
	d.Sources = []model.Source{
		{SourceID: "src_cmb", Name: "招商银行账单", SourceType: "csv", LastSuccessAt: strp("2026-11-30T08:00:00+08:00"), CoverageStart: strp("2025-12-01"), CoverageEnd: strp("2026-11-30"), Status: "active"},
		{SourceID: "src_alipay", Name: "支付宝账单", SourceType: "csv", LastSuccessAt: strp("2026-11-30T08:00:00+08:00"), CoverageStart: strp("2025-12-01"), CoverageEnd: strp("2026-11-30"), Status: "active"},
		{SourceID: "src_wechat", Name: "微信账单（最近同步不完整）", SourceType: "csv", LastSuccessAt: strp("2026-11-25T22:10:00+08:00"), CoverageStart: strp("2025-12-01"), CoverageEnd: strp("2026-11-25"), Status: "stale"},
	}
	srcOf := map[string]string{"acct_cmb_debit": "src_cmb", "acct_cmb_card": "src_cmb", "acct_alipay": "src_alipay", "acct_wechat": "src_wechat"}
	// 25 stable monthly merchants cover housing, all ten subscription/cloud/software
	// examples, family and recurring household bills.
	monthly := []recurring{
		{"自如", "cat_housing", "acct_cmb_debit", 5, 380000, 380000}, {"国家电网", "cat_housing", "acct_alipay", 15, 12000, 26000},
		{"Netflix", "cat_subscription", "acct_cmb_card", 12, 6800, 6800}, {"Spotify", "cat_subscription", "acct_cmb_card", 18, 2200, 2200}, {"Adobe", "cat_software", "acct_cmb_card", 26, 8800, 8800}, {"iCloud", "cat_subscription", "acct_cmb_card", 20, 2100, 2100}, {"爱奇艺", "cat_subscription", "acct_alipay", 8, 3000, 3000}, {"B站大会员", "cat_subscription", "acct_alipay", 22, 2500, 2500}, {"网易云音乐", "cat_subscription", "acct_alipay", 3, 1500, 1500}, {"百度网盘", "cat_subscription", "acct_alipay", 11, 2500, 2500}, {"WPS", "cat_subscription", "acct_alipay", 14, 3000, 3000}, {"Notion", "cat_subscription", "acct_cmb_card", 25, 3200, 3200},
		{"阿里云", "cat_cloud", "acct_alipay", 2, 9900, 9900}, {"腾讯云", "cat_cloud", "acct_cmb_card", 6, 8800, 11800}, {"Cloudflare", "cat_cloud", "acct_cmb_card", 10, 2000, 2000}, {"Vercel", "cat_cloud", "acct_cmb_card", 16, 2000, 2000},
		{"JetBrains", "cat_software", "acct_cmb_card", 19, 8900, 8900}, {"Setapp", "cat_software", "acct_cmb_card", 27, 9900, 9900}, {"中石化加油", "cat_transport", "acct_cmb_card", 24, 32000, 48000}, {"Keep会员", "cat_health", "acct_wechat", 9, 2500, 2500}, {"健身房月卡", "cat_health", "acct_cmb_debit", 7, 29900, 29900}, {"父母红包", "cat_family", "acct_cmb_debit", 8, 50000, 50000}, {"水费", "cat_family", "acct_alipay", 13, 4200, 6800}, {"燃气费", "cat_family", "acct_alipay", 17, 3500, 7200}, {"中国移动", "cat_other", "acct_alipay", 1, 8800, 8800},
	}
	frequent := []frequent{
		{"楼下面馆", "cat_food", "acct_alipay", 0.32, 1800, 3200}, {"盒马鲜生", "cat_food", "acct_alipay", 0.28, 6000, 18000}, {"麦当劳", "cat_food", "acct_wechat", 0.18, 3200, 6200}, {"星巴克", "cat_food", "acct_wechat", 0.24, 3000, 4500}, {"美团外卖", "cat_food", "acct_wechat", 0.32, 2800, 5500}, {"公司食堂", "cat_food", "acct_cmb_debit", 0.5, 1800, 3200},
		{"滴滴", "cat_transport", "acct_wechat", 0.28, 1600, 4800}, {"地铁", "cat_transport", "acct_wechat", 0.32, 450, 900}, {"ETC", "cat_transport", "acct_cmb_card", 0.08, 1800, 5500},
		{"京东", "cat_shopping", "acct_cmb_card", 0.18, 8000, 90000}, {"淘宝", "cat_shopping", "acct_alipay", 0.18, 4000, 40000}, {"山姆会员店", "cat_shopping", "acct_cmb_card", 0.08, 30000, 60000}, {"优衣库", "cat_shopping", "acct_cmb_card", 0.14, 9000, 45000},
		{"快递", "cat_other", "acct_alipay", 0.12, 800, 2500}, {"停车", "cat_other", "acct_wechat", 0.12, 500, 3000},
	}
	r := &rng{s: 20261123} // fixed seed: screenshots and tests are byte-stable
	specs := []entrySpec{}
	start := time.Date(2025, 12, 1, 0, 0, 0, 0, model.Shanghai)
	for day := start; !day.After(d.At); day = day.AddDate(0, 0, 1) {
		monthIndex := (day.Year()-2025)*12 + int(day.Month()) - 12
		for _, m := range monthly {
			if day.Day() == m.day && !(m.merchant == "国家电网" && monthIndex%3 == 2) { // utility is quarterly
				specs = append(specs, entrySpec{day.Format("2006-01-02") + " 09:00", r.between(m.lo, m.hi), m.merchant, m.category, m.account, srcOf[m.account], "confirmed", ""})
			}
		}
		for _, f := range frequent {
			// A deliberately missing WeChat week makes the partial dataset useful
			// for demonstrating coverage gaps without inventing zeroes.
			wechatGap := f.account == "acct_wechat" && !day.Before(time.Date(2026, 3, 9, 0, 0, 0, 0, model.Shanghai)) && day.Before(time.Date(2026, 3, 16, 0, 0, 0, 0, model.Shanghai))
			wechatLag := f.account == "acct_wechat" && day.After(time.Date(2026, 11, 25, 23, 59, 0, 0, model.Shanghai))
			if !wechatGap && !wechatLag && r.f() < f.perWeek/7 {
				hh, mm := 8+r.between(0, 13), r.between(0, 59)
				specs = append(specs, entrySpec{fmt.Sprintf("%s %02d:%02d", day.Format("2006-01-02"), hh, mm), r.between(f.lo, f.hi) / 10 * 10, f.merchant, f.category, f.account, srcOf[f.account], "confirmed", ""})
			}
		}
	}
	// Salary is income, not expense, and remains visible in the full ledger.
	for month := start; !month.After(d.At); month = month.AddDate(0, 1, 0) {
		specs = append(specs, entrySpec{month.Format("2006-01-02") + " 08:45", 2400000, "工资入账", "", "acct_cmb_debit", "src_cmb", "confirmed", ""})
		if month.Month() == time.April || month.Month() == time.October {
			specs = append(specs, entrySpec{month.Format("2006-01-20") + " 15:30", 680000, "季度奖金", "", "acct_cmb_debit", "src_cmb", "confirmed", ""})
		}
	}
	// Yearly health check, quarterly property fee and a few realistic one-offs.
	specs = append(specs,
		entrySpec{"2026-09-21 10:00", 68000, "体检", "cat_health", "acct_cmb_debit", "src_cmb", "confirmed", ""},
		entrySpec{"2025-12-15 09:00", 86000, "物业费", "cat_housing", "acct_cmb_debit", "src_cmb", "confirmed", ""}, entrySpec{"2026-03-15 09:00", 86000, "物业费", "cat_housing", "acct_cmb_debit", "src_cmb", "confirmed", ""}, entrySpec{"2026-06-15 09:00", 86000, "物业费", "cat_housing", "acct_cmb_debit", "src_cmb", "confirmed", ""}, entrySpec{"2026-09-15 09:00", 86000, "物业费", "cat_housing", "acct_cmb_debit", "src_cmb", "confirmed", ""},
		entrySpec{"2026-02-14 19:40", 45900, "京东", "cat_shopping", "acct_cmb_card", "src_cmb", "confirmed", ""}, entrySpec{"2026-08-18 20:15", 199900, "优衣库", "cat_shopping", "acct_cmb_card", "src_cmb", "confirmed", ""},
	)
	// Keep the demo dense but readable: every month has at most 40 rows,
	// while salary/bonus rows are retained when the cap trims a frequent expense.
	kept := make([]entrySpec, 0, len(specs))
	monthCount := map[string]int{}
	for _, s := range specs {
		month := s.at[:7]
		incomeRow := s.merchant == "工资入账" || s.merchant == "季度奖金"
		if monthCount[month] >= 40 && !incomeRow {
			continue
		}
		if monthCount[month] >= 40 && incomeRow {
			for i := len(kept) - 1; i >= 0; i-- {
				if kept[i].at[:7] == month && kept[i].merchant != "工资入账" && kept[i].merchant != "季度奖金" {
					kept = append(kept[:i], kept[i+1:]...)
					monthCount[month]--
					break
				}
			}
		}
		kept = append(kept, s)
		monthCount[month]++
	}
	specs = kept
	for i := range specs { // deterministic 92/5/3 status distribution on expense rows
		if specs[i].merchant == "工资入账" || specs[i].merchant == "季度奖金" {
			continue
		}
		switch i % 100 {
		case 0, 1, 2, 3, 4:
			specs[i].status, specs[i].reason = "pending", []string{"missing_evidence", "amount_inferred", "source_conflict"}[i%3]
		case 5, 6, 7:
			specs[i].status, specs[i].reason = "excluded", []string{"duplicate", "not_personal", "user_excluded"}[i%3]
		}
	}
	// Multi-cadence & same-day multi-subscription clusters (appended after cap/perturbation
	// so existing entry IDs, RNG draws and cadence derivations remain byte-stable):
	//   - 12-01 cluster (3 items): 中国移动 ¥88/月 + 中国联通 ¥59/月 + RackNerd VPS（洛杉矶） ¥138/年
	//   - 12-02 cluster (3 items): Apple Music ¥11/月 + 阿里云 ¥99/月 + 搬瓦工 VPS（CN2 GIA） ¥348/季
	//   - 12-08 cluster (2 items): 个人域名 ¥79/年 + Cloudflare Pro ¥145/月
	for month := start; !month.After(d.At); month = month.AddDate(0, 1, 0) {
		ym := month.Format("2006-01")
		specs = append(specs,
			entrySpec{ym + "-01 09:05", 5900, "中国联通", "cat_subscription", "acct_alipay", "src_alipay", "confirmed", ""},
			entrySpec{ym + "-08 09:20", 14500, "Cloudflare Pro", "cat_cloud", "acct_cmb_card", "src_cmb", "confirmed", ""},
		)
	}
	specs = append(specs,
		entrySpec{"2024-12-01 09:10", 13800, "RackNerd VPS（洛杉矶）", "cat_cloud", "acct_cmb_card", "src_cmb", "confirmed", ""},
		entrySpec{"2025-12-01 09:10", 13800, "RackNerd VPS（洛杉矶）", "cat_cloud", "acct_cmb_card", "src_cmb", "confirmed", ""},
		entrySpec{"2025-12-02 09:15", 34800, "搬瓦工 VPS（CN2 GIA）", "cat_cloud", "acct_cmb_card", "src_cmb", "confirmed", ""},
		entrySpec{"2026-03-02 09:15", 34800, "搬瓦工 VPS（CN2 GIA）", "cat_cloud", "acct_cmb_card", "src_cmb", "confirmed", ""},
		entrySpec{"2026-06-02 09:15", 34800, "搬瓦工 VPS（CN2 GIA）", "cat_cloud", "acct_cmb_card", "src_cmb", "confirmed", ""},
		entrySpec{"2026-09-02 09:15", 34800, "搬瓦工 VPS（CN2 GIA）", "cat_cloud", "acct_cmb_card", "src_cmb", "confirmed", ""},
	)
	for i, s := range specs {
		if s.merchant == "工资入账" || s.merchant == "季度奖金" {
			d.addIncome(i+1, s)
		} else {
			d.add(i+1, s)
		}
	}
	return d.finish()
}
