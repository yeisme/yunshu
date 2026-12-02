package planning

import (
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

const shockLookback = 6

// No existing subscription-level necessity flag. Only an explicit necessary
// category may enter the rigid bucket. Generic subscription/cloud charges
// are candidates, not proven necessary. Never classify by merchant name.
const neededSubscriptionCategory = "cat_subscription_essential"

var cutLabels = map[string]string{
	"cat_subscription": "非刚性订阅",
	"cat_cloud":        "云服务订阅",
	"cat_software":     "软件",
	"cat_shopping":     "购物",
}

// LiveShockInput supplies persisted SQLite planning facts for real-dataset
// ShockRunway calculations without mixing demo data.
type LiveShockInput struct {
	LiquidMinor       int64
	OutflowMinor      int64
	IncomeMinor       int64
	DebtServiceMinor  int64
	IncomeSource      string
	ExpenseSource     string
	HasManualBaseline bool
	Entries           []model.LedgerEntry
	Sources           []model.Source
	DeferrableGoals   []string
	Warnings          []string
}

type shockBaseline struct {
	asOf                           time.Time
	liquid, outflow, income, rigid int64
	coverage                       model.Coverage
	assumptions, warnings, goals   []string
	cuts                           []Cuttable
	unavailable                    string
	live                           bool
}

var shockDemoLedger = ledger.Demo()

func (s *Service) shockBaseline() (shockBaseline, error) {
	asOf, err := time.Parse(time.RFC3339, s.plan.AsOf)
	if err != nil {
		return shockBaseline{}, err
	}
	asOf = asOf.In(model.Shanghai)
	b := shockBaseline{asOf: asOf, coverage: model.EmptyCoverage(), assumptions: []string{}, warnings: []string{}, goals: []string{}}
	if s.shockLive != nil {
		b.populateLiveBaseline(*s.shockLive)
		return b, nil
	}
	if s.shockLiveUnavailable || s.live {
		b.unavailable = "真实账本尚未接入可动用资产、月供和必要订阅的规划快照；不会用演示数据代替"
		b.assumptions = append(b.assumptions, "无可用的真实规划快照或覆盖日期")
		return b, nil
	}
	var health *HealthMetrics
	for i := range s.plan.Health {
		if s.plan.Health[i].Key == "now" {
			health = &s.plan.Health[i].Metrics
			break
		}
	}
	b.coverage.Sources = append(b.coverage.Sources, model.CoverageSource{
		SourceID: "planning-demo", Name: "规划演示快照", Status: "active", LastSuccessAt: &s.plan.AsOf,
	})
	b.assumptions = append(b.assumptions,
		fmt.Sprintf("规划演示快照截至 %s：采用 HealthMetrics.now 的可动用流动资产、月供、收入与总月流出。", asOf.Format(time.DateOnly)),
		"收入为演示画像推断，非实际工资单；未假设投资收益、税费、续借、赔付或变现折价。",
		"收入中断时按刚性支出模式生活，只考虑居住、负债月供、必要订阅；其它生活开支不在中断期模型内。",
		"削减候选按分类月均估算，不保证每笔可以停掉；中断期已停止非刚性支出，额外削减只影响恢复后。",
	)
	b.warnings = append(b.warnings, "规划资产和收入来自演示估算，不是你的真实账户或工资单")
	if health == nil {
		b.unavailable = "规划快照缺少当前 HealthMetrics，无法计算 runway"
		return b, nil
	}
	b.liquid, b.outflow, b.income = health.LiquidMinor, health.OutflowMinor, health.IncomeMinor
	if health.DebtServiceMinor < 0 || b.outflow < health.DebtServiceMinor {
		return shockBaseline{}, fmt.Errorf("invalid monthly debt service in planning snapshot")
	}
	end := time.Date(asOf.Year(), asOf.Month(), 1, 0, 0, 0, 0, model.Shanghai)
	start := end.AddDate(0, -shockLookback, 0)
	b.addSpending(shockDemoLedger.SeedData(), start, end, health.DebtServiceMinor)
	for _, goal := range s.plan.Goals {
		if goal.DateFlexibility != "fixed" && goal.MaxDelayMonths > 0 {
			b.goals = append(b.goals, goal.Name)
		}
	}
	return b, nil
}

func (b *shockBaseline) populateLiveBaseline(data LiveShockInput) {
	b.live = true
	for _, w := range data.Warnings {
		b.warnings = appendUniqueWarning(b.warnings, w)
	}
	if data.LiquidMinor <= 0 && data.IncomeMinor == 0 && data.OutflowMinor == 0 && data.DebtServiceMinor == 0 {
		b.unavailable = "当前真实账本暂无可动用流动资产或收支基线，无法计算压力测试 Runway；请先录入现金/活期账户或在「目标」设置手动月收支基线。"
		b.assumptions = append(b.assumptions, "当前真实账本未发现可用的流动资产、月供或收支记录。")
		return
	}
	if data.LiquidMinor <= 0 && data.OutflowMinor == 0 && data.DebtServiceMinor == 0 {
		b.unavailable = "当前真实账本暂无可动用流动资产与月支出基线，无法计算压力测试 Runway；请先录入现金/活期账户或支出记录。"
		b.assumptions = append(b.assumptions, "当前真实账本未发现可用的流动资产或月支出基线。")
		return
	}

	b.liquid = max(int64(0), data.LiquidMinor)
	b.outflow = max(int64(0), data.OutflowMinor)
	b.income = max(int64(0), data.IncomeMinor)
	debt := max(int64(0), data.DebtServiceMinor)

	incomeBasis := strings.TrimSpace(data.IncomeSource)
	if incomeBasis == "" {
		incomeBasis = "真实账本月收入基线"
	}
	expenseBasis := strings.TrimSpace(data.ExpenseSource)
	if expenseBasis == "" {
		expenseBasis = "真实账本月支出基线"
	}
	b.assumptions = append(b.assumptions,
		fmt.Sprintf("真实账本快照截至 %s：可动用流动资产来自资产负债表；月收入采用「%s」，月支出采用「%s」。", b.asOf.Format(time.DateOnly), incomeBasis, expenseBasis),
		"未假设投资收益、税费、续借、赔付或变现折价；仅以当前流动资产与月收支结构试算。",
		"收入中断时按刚性支出模式生活，只考虑居住、负债月供、必要订阅；其它生活开支不在中断期模型内。",
		"削减候选按分类月均估算，不保证每笔可以停掉；中断期已停止非刚性支出，额外削减只影响恢复后。",
	)

	end := time.Date(b.asOf.Year(), b.asOf.Month(), 1, 0, 0, 0, 0, model.Shanghai)
	start := end.AddDate(0, -shockLookback, 0)
	b.addLiveSpending(data, start, end, debt)
	if len(data.DeferrableGoals) > 0 {
		b.goals = append(b.goals, data.DeferrableGoals...)
	}

	if b.liquid == 0 {
		b.warnings = appendUniqueWarning(b.warnings, "当前可动用流动资产为 ¥0，请确认是否已在「资产负债」录入现金或银行活期账户。")
	} else if b.outflow == 0 && b.rigid == 0 {
		b.warnings = appendUniqueWarning(b.warnings, "当前未识别到月支出或月供基线，仅展示可动用流动资产；建议录入支出流水或在「目标」设置手动基线。")
	} else if b.rigid == 0 {
		b.warnings = appendUniqueWarning(b.warnings, "当前未识别到居住、月供或必要订阅等刚性月支出，收入中断期将按 ¥0 刚性支出测算。")
	}
}

func (b *shockBaseline) addLiveSpending(data LiveShockInput, from, end time.Time, debt int64) {
	start, last := from.Format(time.DateOnly), end.AddDate(0, 0, -1).Format(time.DateOnly)
	eligible := shockEligibleMonths(start, last, data.Sources)
	b.addCoverage(data.Sources, from, end, len(eligible) > 0)

	var avg map[string]int64
	if len(eligible) > 0 {
		avg = shockAveragesForMonths(data.Entries, start, last, eligible)
		b.assumptions = append(b.assumptions, fmt.Sprintf("居住和可削减分类来自真实账本 %s 至 %s 的 %d 个完整覆盖月 CNY 已确认净支出。", start, last, len(eligible)))
	} else {
		var recordedMonths int
		avg, recordedMonths = shockFallbackAverages(data.Entries, start, last)
		if recordedMonths > 0 {
			b.warnings = appendUniqueWarning(b.warnings, "部分真实数据源未声明完整起止覆盖日期，已按有记录月份估算分类月均支出")
			b.assumptions = append(b.assumptions, fmt.Sprintf("居住和可削减分类来自真实账本 %s 至 %s 内 %d 个有记录月份的 CNY 已确认净支出。", start, last, recordedMonths))
		} else if len(b.coverage.MissingRanges) > 0 {
			if data.HasManualBaseline {
				b.warnings = appendUniqueWarning(b.warnings, "当前未发现近 6 个月完整覆盖的分类流水，已基于手动月收支基线测算。")
			} else {
				b.warnings = appendUniqueWarning(b.warnings, "分类月均的来源存在覆盖缺口；仅使用全来源覆盖的完整月份估算。")
			}
		}
	}

	b.assumptions = append(b.assumptions, "必要订阅只认明确的必要分类；未标记必要分类的通用订阅暂作可削减候选。")
	b.rigid = debt + avg["cat_housing"] + avg[neededSubscriptionCategory]
	if b.outflow < b.rigid {
		b.outflow = b.rigid
		b.warnings = appendUniqueWarning(b.warnings, "实际刚性支出（居住/月供/必要订阅）高于当前月支出基线，已将总月流出下限对齐至刚性月支出。")
	}

	var cuts []Cuttable
	for category, label := range cutLabels {
		if avg[category] > 0 {
			cuts = append(cuts, Cuttable{Category: category, Label: label, MonthlyMinor: avg[category]})
		}
	}
	sort.Slice(cuts, func(i, j int) bool {
		if cuts[i].MonthlyMinor == cuts[j].MonthlyMinor {
			return cuts[i].Category < cuts[j].Category
		}
		return cuts[i].MonthlyMinor > cuts[j].MonthlyMinor
	})

	remainingRoom := b.outflow - b.rigid
	capped := false
	for _, cut := range cuts {
		if remainingRoom <= 0 {
			capped = true
			break
		}
		if cut.MonthlyMinor > remainingRoom {
			cut.MonthlyMinor = remainingRoom
			capped = true
		}
		remainingRoom -= cut.MonthlyMinor
		b.cuts = append(b.cuts, cut)
	}
	if capped {
		b.warnings = appendUniqueWarning(b.warnings, "部分可削减分类月均支出之和高于非刚性月支出余量，已按月流出上限收窄可削减额度。")
	}
}

func (b *shockBaseline) addSpending(seed model.LedgerSeed, from, end time.Time, debt int64) {
	start, last := from.Format(time.DateOnly), end.AddDate(0, 0, -1).Format(time.DateOnly)
	b.assumptions = append(b.assumptions, fmt.Sprintf("居住和可削减分类来自共享演示账本 %s 至 %s 的 6 个完整月 CNY 已确认净支出；覆盖缺口不补零。", start, last))
	b.addCoverage(seed.Sources, from, end, true)
	avg := shockAverages(seed.Entries, start, last, seed.Sources)
	// In the current catalogue, no generic subscription is proven essential.
	b.assumptions = append(b.assumptions, "必要订阅只认明确的必要分类；演示账本无该分类，未将任何通用订阅计作必要。")
	b.rigid = debt + avg["cat_housing"] + avg[neededSubscriptionCategory]
	for category, label := range cutLabels {
		if avg[category] > 0 {
			b.cuts = append(b.cuts, Cuttable{Category: category, Label: label, MonthlyMinor: avg[category]})
		}
	}
	// The planning profile and ledger demos are separate fixture sources.
	// Never offer to cut more than the room between profile outflow and rigid costs.
	room := b.outflow - b.rigid
	for _, cut := range b.cuts {
		room -= cut.MonthlyMinor
	}
	if room < 0 {
		b.unavailable = "分类月均支出与规划月流出不一致，无法可靠计算 runway"
	}
}

func (b *shockBaseline) addCoverage(sources []model.Source, from, end time.Time, emitGapWarning bool) {
	for _, s := range sources {
		b.coverage.Sources = append(b.coverage.Sources, model.CoverageSource{SourceID: s.SourceID, Name: s.Name,
			Status: s.Status, CoverageStart: s.CoverageStart, CoverageEnd: s.CoverageEnd, LastSuccessAt: s.LastSuccessAt})
		if s.CoverageEnd != nil {
			b.assumptions = append(b.assumptions, fmt.Sprintf("%s（%s）来源声明覆盖至 %s。", s.Name, s.SourceID, *s.CoverageEnd))
		} else {
			b.assumptions = append(b.assumptions, fmt.Sprintf("%s（%s）没有可用的来源覆盖日期。", s.Name, s.SourceID))
		}
	}
	missing := false
	for day := from; day.Before(end); day = day.AddDate(0, 0, 1) {
		label := day.Format(time.DateOnly)
		if shockCovered(sources, label) {
			b.coverage.CoveredDays++
			missing = false
			continue
		}
		ranges := b.coverage.MissingRanges
		if missing {
			ranges[len(ranges)-1].To = label
		} else {
			b.coverage.MissingRanges = append(ranges, model.DateRange{From: label, To: label, Reason: "source_lag"})
		}
		missing = true
	}
	if emitGapWarning && len(b.coverage.MissingRanges) != 0 {
		b.warnings = appendUniqueWarning(b.warnings, "分类月均的来源存在覆盖缺口；仅使用全来源覆盖的完整月份估算。")
	}
}

func shockCovered(sources []model.Source, day string) bool {
	if len(sources) == 0 {
		return false
	}
	for _, source := range sources {
		if source.CoverageStart == nil || source.CoverageEnd == nil || day < *source.CoverageStart || day > *source.CoverageEnd {
			return false
		}
	}
	return true
}

func shockEligibleMonths(from, through string, sources []model.Source) map[string]bool {
	months := map[string]bool{}
	start, _ := time.Parse(time.DateOnly, from)
	for month := start; month.Format(time.DateOnly) <= through; month = month.AddDate(0, 1, 0) {
		// Each source declares a continuous inclusive interval. A calendar
		// month is eligible only if every source covers both boundary days.
		last := month.AddDate(0, 1, -1).Format(time.DateOnly)
		if shockCovered(sources, month.Format(time.DateOnly)) && shockCovered(sources, last) {
			months[month.Format("2006-01")] = true
		}
	}
	return months
}

func shockAverages(entries []model.LedgerEntry, from, through string, sources []model.Source) map[string]int64 {
	return shockAveragesForMonths(entries, from, through, shockEligibleMonths(from, through, sources))
}

func shockAveragesForMonths(entries []model.LedgerEntry, from, through string, months map[string]bool) map[string]int64 {
	if len(months) == 0 {
		return map[string]int64{}
	}
	sums := map[string]int64{}
	for _, row := range entries {
		if row.BusinessDate < from || row.BusinessDate > through || len(row.BusinessDate) < 7 || !months[row.BusinessDate[:7]] || row.Status != "confirmed" || row.Currency != "CNY" || row.CategoryID == nil {
			continue
		}
		switch row.Direction {
		case "expense":
			sums[*row.CategoryID] += row.AmountMinor
		case "refund":
			sums[*row.CategoryID] -= row.AmountMinor
		}
	}
	for id, sum := range sums {
		sums[id] = max(0, sum/int64(len(months)))
	}
	return sums
}

func shockFallbackAverages(entries []model.LedgerEntry, from, through string) (map[string]int64, int) {
	months := map[string]bool{}
	for _, row := range entries {
		if row.BusinessDate < from || row.BusinessDate > through || len(row.BusinessDate) < 7 || row.Status != "confirmed" || row.Currency != "CNY" {
			continue
		}
		if row.Direction == "expense" || row.Direction == "refund" {
			months[row.BusinessDate[:7]] = true
		}
	}
	if len(months) == 0 {
		return map[string]int64{}, 0
	}
	return shockAveragesForMonths(entries, from, through, months), len(months)
}

func appendUniqueWarning(list []string, item string) []string {
	item = strings.TrimSpace(item)
	if item == "" || slices.Contains(list, item) {
		return list
	}
	return append(list, item)
}
