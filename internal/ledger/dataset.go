package ledger

import (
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
	categoryNames           map[string]string
	categories              []model.Category
	sources                 []model.Source
	incomeMinor             *int64 // monthly take-home income basis for the budget gauge; nil = unknown
	debtServiceMinor        int64
	incomeBasis             string
	fxFallback              map[string]model.FXRateRational // optional base_currency -> CNY fallback rates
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

func (d *Dataset) finish() *Dataset {
	d.categoryNames = make(map[string]string, len(d.categories))
	for _, category := range d.categories {
		d.categoryNames[category.CategoryID] = category.Name
	}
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

// NewSnapshot builds a sorted in-memory query snapshot; it performs no SQL.
func NewSnapshot(asOf time.Time, es []model.LedgerEntry, ss []model.Source, as map[string]model.Account) (*Dataset, error) {
	return NewSnapshotFromSeed(model.LedgerSeed{At: asOf, Entries: es, Sources: ss, Accounts: as})
}

// NewSnapshotFromSeed uses the persisted category catalog, including archived
// names referenced by historical entries. Older stores only have system names.
func NewSnapshotFromSeed(seed model.LedgerSeed) (*Dataset, error) {
	cats := seed.Categories
	if cats == nil {
		cats = systemCategories
	}
	d := &Dataset{key: "real", label: "本地账本", description: "SQLite 本地账本", asOf: seed.At.In(model.Shanghai), entries: seed.Entries, times: make([]time.Time, len(seed.Entries)), sources: seed.Sources, accounts: seed.Accounts, categories: cats, incomeBasis: "没有工资类入账记录"}
	for i, e := range seed.Entries {
		at, err := time.Parse(time.RFC3339, e.OccurredAt)
		if err != nil {
			return nil, err
		}
		d.times[i] = at
	}
	return d.finish(), nil
}

// WithAsOf returns a read-only view over the same rows. The caller must
// validate the FX cutoff and database generation before reusing stored rows.
func (d Dataset) WithAsOf(at time.Time) *Dataset {
	d.asOf = at.In(model.Shanghai)
	return &d
}

func (d *Dataset) Key() string     { return d.key }
func (d *Dataset) AsOf() time.Time { return d.asOf }

// SetFXFallbackRates configures optional base_currency -> CNY fallback rates
// (confirmed FX snapshots or enabled default fixed rates) used only for
// foreign entries without an active CNY settlement.
func (d *Dataset) SetFXFallbackRates(rates map[string]model.FXRateRational) {
	if len(rates) == 0 {
		d.fxFallback = nil
		return
	}
	cp := make(map[string]model.FXRateRational, len(rates))
	for k, v := range rates {
		cp[k] = v
	}
	d.fxFallback = cp
}
func (d *Dataset) Info() model.DatasetInfo {
	return model.DatasetInfo{Key: d.key, Label: d.label, Description: d.description, EntryCount: len(d.entries)}
}
func (d *Dataset) SeedData() model.LedgerSeed {
	return model.LedgerSeed{At: d.asOf, Entries: d.entries, Accounts: d.accounts, Categories: d.categories, Sources: d.sources}
}
