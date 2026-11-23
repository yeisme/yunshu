package planning

import (
	"fmt"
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

type shockBaseline struct {
	asOf                           time.Time
	liquid, outflow, income, rigid int64
	coverage                       model.Coverage
	assumptions, warnings, goals   []string
	cuts                           []Cuttable
	unavailable                    string
}

var shockDemoLedger = ledger.Demo()

func (s *Service) shockBaseline() (shockBaseline, error) {
	asOf, err := time.Parse(time.RFC3339, s.plan.AsOf)
	if err != nil {
		return shockBaseline{}, err
	}
	asOf = asOf.In(model.Shanghai)
	b := shockBaseline{asOf: asOf, coverage: model.EmptyCoverage(), assumptions: []string{}, warnings: []string{}, goals: []string{}}
	if s.shockLiveUnavailable {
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

func (b *shockBaseline) addSpending(seed model.LedgerSeed, from, end time.Time, debt int64) {
	start, last := from.Format(time.DateOnly), end.AddDate(0, 0, -1).Format(time.DateOnly)
	b.assumptions = append(b.assumptions, fmt.Sprintf("居住和可削减分类来自共享演示账本 %s 至 %s 的 6 个完整月 CNY 已确认净支出；覆盖缺口不补零。", start, last))
	b.addCoverage(seed.Sources, from, end)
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

func (b *shockBaseline) addCoverage(sources []model.Source, from, end time.Time) {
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
	if len(b.coverage.MissingRanges) != 0 {
		b.warnings = append(b.warnings, "分类月均的来源存在覆盖缺口；仅使用全来源覆盖的完整月份估算。")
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

func shockAverages(entries []model.LedgerEntry, from, through string, sources []model.Source) map[string]int64 {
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
	sums := map[string]int64{}
	for _, row := range entries {
		if row.BusinessDate < from || row.BusinessDate > through || !months[row.BusinessDate[:7]] || row.Status != "confirmed" || row.Currency != "CNY" || row.CategoryID == nil {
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
