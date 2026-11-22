package ledger

import (
	"fmt"
	"sort"
	"time"
	"yunshu/internal/model"
)

type Dataset struct {
	key, label, description string
	asOf                    time.Time
	entries                 []model.LedgerEntry
	times                   []time.Time // parsed occurred_at, parallel to entries
	accounts                map[string]model.Account
	categories              []model.Category
	sources                 []model.Source
	incomeMinor             *int64 // monthly take-home income basis for the budget gauge; nil = unknown
	debtServiceMinor        int64
	incomeBasis             string
}

func strp(s string) *string { return &s }
func i64p(v int64) *int64   { return &v }

// The ten system categories (docs/03, domain-model §4).
var systemCategories = []model.Category{
	systemCategory("cat_housing", "居住", 1),
	systemCategory("cat_food", "餐饮", 2),
	systemCategory("cat_transport", "交通", 3),
	systemCategory("cat_subscription", "订阅", 4),
	systemCategory("cat_cloud", "云服务", 5),
	systemCategory("cat_software", "软件", 6),
	systemCategory("cat_shopping", "购物", 7),
	systemCategory("cat_health", "健康", 8),
	systemCategory("cat_family", "家庭", 9),
	systemCategory("cat_other", "其他", 10),
}

func systemCategory(id, name string, order int) model.Category {
	return model.Category{CategoryID: id, Name: name, Kind: "expense", IsSystem: true, SortOrder: order, Status: "active"}
}

type entrySpec struct {
	at       string // local time "2006-01-02 15:04"
	minor    int64
	merchant string
	category string // "" = uncategorized
	account  string
	source   string
	status   string
	reason   string
}

func (d *Dataset) add(i int, s entrySpec) {
	t, err := time.ParseInLocation("2006-01-02 15:04", s.at, model.Shanghai)
	if err != nil {
		panic(err)
	}
	e := model.LedgerEntry{
		EntryID: fmt.Sprintf("led_%s_%04d", d.key, i), OccurredAt: t.Format(time.RFC3339), BusinessDate: t.Format("2006-01-02"),
		AmountMinor: s.minor, Currency: "CNY", Direction: "expense", AccountID: s.account, MerchantName: strp(s.merchant),
		Status: s.status, DedupeKey: fmt.Sprintf("%s|%d|%s|%s", s.source, s.minor, t.Format("2006-01-02"), s.merchant),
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
	d.entries = append(d.entries, e)
	d.times = append(d.times, t)
}

func (d *Dataset) finish() *Dataset {
	// The original offset is retained in OccurredAt. Canonical query fields
	// are derived from its instant, including for non-SQL fixtures.
	for i, at := range d.times {
		d.entries[i].BusinessDate = at.In(model.Shanghai).Format(time.DateOnly)
		d.entries[i].OccurredAtEpochMS = at.UnixMilli()
	}
	idx := make([]int, len(d.entries))
	for i := range idx {
		idx[i] = i
	}
	sort.SliceStable(idx, func(a, b int) bool { return d.times[idx[a]].Before(d.times[idx[b]]) })
	es, ts := make([]model.LedgerEntry, len(idx)), make([]time.Time, len(idx))
	for k, i := range idx {
		es[k], ts[k] = d.entries[i], d.times[i]
	}
	d.entries, d.times = es, ts
	return d
}

func HistoricalSample() *Dataset {
	d := &Dataset{key: "real", label: "真实快照", description: "2026-11-20 导入的 4 条腾讯云账单；上月没有任何已确认记录",
		asOf: time.Date(2026, 11, 21, 15, 0, 0, 0, model.Shanghai), categories: systemCategories, incomeBasis: "没有工资类入账记录"}
	d.accounts = map[string]model.Account{"acct_cloud": {AccountID: "acct_cloud", Name: "腾讯云账户", AccountType: "service", Institution: strp("腾讯云"), Currency: "CNY", Status: "active", SourceID: strp("src_csv_import")}}
	d.sources = []model.Source{{SourceID: "src_csv_import", Name: "CSV 导入", SourceType: "csv", LastSuccessAt: strp("2026-11-20T15:00:00+08:00"), CoverageStart: strp("2026-11-01"), CoverageEnd: strp("2026-11-21"), Status: "active"}}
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

func Demo() *Dataset {
	income, debt := int64(2400000), int64(131079)
	d := &Dataset{key: "demo", label: "演示数据", description: "按 v10 演示画像生成的半年账本：月均支出约 ¥9,600（含房租），用来演示可比月份与完整图表",
		asOf: time.Date(2026, 11, 21, 15, 0, 0, 0, model.Shanghai), categories: systemCategories,
		incomeMinor: &income, debtServiceMinor: debt, incomeBasis: "演示画像：近 6 个完整月工资入账均值 ¥24,000，减月供 ¥1,310.79"}
	d.accounts = map[string]model.Account{
		"acct_cmb_debit": {AccountID: "acct_cmb_debit", Name: "招商银行储蓄卡", AccountType: "bank", Institution: strp("招商银行"), Currency: "CNY", Status: "active", SourceID: strp("src_cmb")},
		"acct_cmb_card":  {AccountID: "acct_cmb_card", Name: "招商银行信用卡", AccountType: "card", Institution: strp("招商银行"), Currency: "CNY", Status: "active", SourceID: strp("src_cmb")},
		"acct_alipay":    {AccountID: "acct_alipay", Name: "支付宝", AccountType: "wallet", Institution: strp("支付宝"), Currency: "CNY", Status: "active", SourceID: strp("src_alipay")},
		"acct_wechat":    {AccountID: "acct_wechat", Name: "微信支付", AccountType: "wallet", Institution: strp("微信"), Currency: "CNY", Status: "active", SourceID: strp("src_wechat")},
	}
	d.sources = []model.Source{
		{SourceID: "src_cmb", Name: "招商银行账单", SourceType: "csv", LastSuccessAt: strp("2026-11-21T08:00:00+08:00"), CoverageStart: strp("2026-05-01"), CoverageEnd: strp("2026-11-21"), Status: "active"},
		{SourceID: "src_alipay", Name: "支付宝账单", SourceType: "csv", LastSuccessAt: strp("2026-11-21T08:00:00+08:00"), CoverageStart: strp("2026-05-01"), CoverageEnd: strp("2026-11-21"), Status: "active"},
		{SourceID: "src_wechat", Name: "微信账单", SourceType: "csv", LastSuccessAt: strp("2026-11-18T22:10:00+08:00"), CoverageStart: strp("2026-05-01"), CoverageEnd: strp("2026-11-18"), Status: "stale"},
	}
	srcOf := map[string]string{"acct_cmb_debit": "src_cmb", "acct_cmb_card": "src_cmb", "acct_alipay": "src_alipay", "acct_wechat": "src_wechat"}
	monthly := []recurring{
		{"自如", "cat_housing", "acct_cmb_debit", 5, 380000, 380000},
		{"国家电网", "cat_housing", "acct_alipay", 15, 12000, 26000},
		{"中国移动", "cat_subscription", "acct_alipay", 1, 8800, 8800},
		{"Netflix", "cat_subscription", "acct_cmb_card", 12, 6800, 6800},
		{"Spotify", "cat_subscription", "acct_cmb_card", 18, 2200, 2200},
		{"iCloud", "cat_subscription", "acct_cmb_card", 20, 2100, 2100},
		{"爱奇艺", "cat_subscription", "acct_alipay", 8, 3000, 3000},
		{"哔哩哔哩", "cat_subscription", "acct_alipay", 22, 2500, 2500},
		{"网易云音乐", "cat_subscription", "acct_alipay", 3, 1500, 1500},
		{"百度网盘", "cat_subscription", "acct_alipay", 11, 2500, 2500},
		{"Keep", "cat_health", "acct_wechat", 9, 2500, 2500},
		{"Adobe", "cat_software", "acct_cmb_card", 26, 8800, 8800},
		{"阿里云", "cat_cloud", "acct_alipay", 2, 9900, 9900},
	}
	often := []frequent{
		{"盒马", "cat_food", "acct_alipay", 2.4, 6000, 18000},
		{"美团外卖", "cat_food", "acct_wechat", 3.0, 2800, 5500},
		{"星巴克", "cat_food", "acct_wechat", 1.6, 3000, 4500},
		{"麦当劳", "cat_food", "acct_wechat", 0.5, 3200, 6200},
		{"滴滴出行", "cat_transport", "acct_wechat", 2.6, 1600, 4800},
		{"京东", "cat_shopping", "acct_cmb_card", 0.5, 8000, 90000},
		{"淘宝", "cat_shopping", "acct_alipay", 0.5, 4000, 40000},
		{"拼多多", "cat_shopping", "acct_wechat", 0.3, 2000, 15000},
		{"抖音商城", "cat_shopping", "acct_wechat", 0.2, 3000, 20000},
		{"山姆会员商店", "cat_food", "acct_cmb_card", 0.45, 30000, 60000},
		{"Apple", "cat_software", "acct_cmb_card", 0.3, 600, 3000},
		{"美团", "cat_food", "acct_wechat", 0.3, 5000, 15000},
	}
	r := &rng{s: 20261121}
	specs := []entrySpec{}
	start := time.Date(2026, 5, 1, 0, 0, 0, 0, model.Shanghai)
	for day := start; day.Before(d.asOf); day = day.AddDate(0, 0, 1) {
		for _, m := range monthly {
			if day.Day() == m.day {
				specs = append(specs, entrySpec{day.Format("2006-01-02") + " 09:00", r.between(m.lo, m.hi), m.merchant, m.category, m.account, srcOf[m.account], "confirmed", ""})
			}
		}
		for _, f := range often {
			// The WeChat export stops at its coverage end (2026-11-18): nothing after it was imported.
			if r.f() < f.perWeek/7 && !(f.account == "acct_wechat" && day.After(time.Date(2026, 11, 18, 23, 59, 0, 0, model.Shanghai))) {
				hh := 8 + r.between(0, 13)
				mm := r.between(0, 59)
				specs = append(specs, entrySpec{fmt.Sprintf("%s %02d:%02d", day.Format("2006-01-02"), hh, mm), r.between(f.lo, f.hi) / 10 * 10, f.merchant, f.category, f.account, srcOf[f.account], "confirmed", ""})
			}
		}
	}
	specs = append(specs,
		entrySpec{"2026-06-18 20:15", 199900, "小米", "cat_shopping", "acct_cmb_card", "src_cmb", "confirmed", ""},
		entrySpec{"2026-07-12 10:00", 8900, "WPS", "cat_software", "acct_alipay", "src_alipay", "confirmed", ""},
		entrySpec{"2026-11-01 10:12", 108800, "腾讯云", "cat_cloud", "acct_cmb_card", "src_cmb", "confirmed", ""},
		entrySpec{"2026-11-03 09:30", 8800, "腾讯云", "cat_cloud", "acct_cmb_card", "src_cmb", "confirmed", ""},
		entrySpec{"2026-11-05 14:05", 2150, "腾讯云", "cat_cloud", "acct_cmb_card", "src_cmb", "confirmed", ""},
		entrySpec{"2026-11-05 14:06", 2150, "腾讯云", "", "acct_alipay", "src_alipay", "pending", "duplicate_candidate"},
		entrySpec{"2026-11-16 19:40", 45900, "京东", "cat_shopping", "acct_cmb_card", "src_cmb", "pending", "missing_evidence"},
		entrySpec{"2026-11-19 23:05", 3640, "滴滴出行", "", "acct_wechat", "src_wechat", "pending", "amount_inferred"},
		entrySpec{"2026-11-10 12:31", 4200, "美团外卖", "cat_food", "acct_wechat", "src_wechat", "excluded", "duplicate"},
		entrySpec{"2026-11-14 16:20", 12800, "未知商户 POS 6021", "", "acct_cmb_card", "src_cmb", "confirmed", ""},
	)
	for i, s := range specs {
		d.add(i+1, s)
	}
	return d.finish()
}

// NewSnapshot builds a sorted in-memory query snapshot; it performs no SQL.
func NewSnapshot(asOf time.Time, es []model.LedgerEntry, ss []model.Source, as map[string]model.Account) (*Dataset, error) {
	var err error
	d := &Dataset{key: "real", label: "真实数据", description: "SQLite 本地账本", asOf: asOf.In(model.Shanghai), entries: es, times: make([]time.Time, len(es)), sources: ss, accounts: as, categories: systemCategories, incomeBasis: "没有工资类入账记录"}
	for i, e := range es {
		d.times[i], err = time.Parse(time.RFC3339, e.OccurredAt)
		if err != nil {
			return nil, err
		}
	}
	return d.finish(), nil
}

func (d *Dataset) Key() string     { return d.key }
func (d *Dataset) AsOf() time.Time { return d.asOf }
func (d *Dataset) Info() model.DatasetInfo {
	return model.DatasetInfo{Key: d.key, Label: d.label, Description: d.description, EntryCount: len(d.entries)}
}
func (d *Dataset) SeedData() model.LedgerSeed {
	return model.LedgerSeed{At: d.asOf, Entries: d.entries, Accounts: d.accounts, Categories: d.categories, Sources: d.sources}
}
