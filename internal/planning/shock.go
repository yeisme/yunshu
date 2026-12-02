package planning

import (
	"errors"
	"fmt"
	"math"
	"slices"
	"sort"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

const shockFormula = "plan-shock-v1"

// ShockInput is a read-only what-if. CutCategories are optional, independent
// switches; the service recomputes the scenario rather than adding deltas.
type ShockInput struct {
	IncomeStopMonths int      `json:"income_stop_months"` // 0..12
	OneOffMinor      int64    `json:"one_off_minor"`      // >= 0
	FixedCostPct     int      `json:"fixed_cost_pct"`     // 0..50
	CutCategories    []string `json:"cut_categories,omitempty"`
}

type Cuttable struct {
	Category              string   `json:"category"`
	Label                 string   `json:"label"`
	MonthlyMinor          int64    `json:"monthly_minor"`
	RunwayExtensionMonths *float64 `json:"runway_extension_months"`
	PreventsDepletion     bool     `json:"prevents_depletion"`
	Selected              bool     `json:"selected"`
}

type ShockResult struct {
	State             string         `json:"state"`
	RunwayMonths      float64        `json:"-"` // numeric Go result; use RunwayMonthsJSON to test availability
	RunwayMonthsJSON  *float64       `json:"runway_months"`
	DepletionDate     *string        `json:"depletion_date"`
	DepletionNote     string         `json:"depletion_note,omitempty"`
	MonthlyGapMinor   int64          `json:"monthly_gap_minor"`
	LiquidMinor       int64          `json:"liquid_minor"`
	RigidMonthlyMinor int64          `json:"rigid_monthly_minor"`
	CuttableList      []Cuttable     `json:"cuttable_list"`
	DeferrableGoals   []string       `json:"deferrable_goals"`
	Coverage          model.Coverage `json:"coverage"`
	Assumptions       []string       `json:"assumptions"`
	Warnings          []string       `json:"warnings"`
	UnavailableCause  string         `json:"unavailable_cause,omitempty"`
}

func validateShockInput(in ShockInput) error {
	switch {
	case in.IncomeStopMonths < 0 || in.IncomeStopMonths > 12:
		return fmt.Errorf("%w: income_stop_months must be within [0, 12]", ledger.ErrInvalidArgument)
	case in.OneOffMinor < 0:
		return fmt.Errorf("%w: one_off_minor must be >= 0", ledger.ErrInvalidArgument)
	case in.FixedCostPct < 0 || in.FixedCostPct > 50:
		return fmt.Errorf("%w: fixed_cost_pct must be within [0, 50]", ledger.ErrInvalidArgument)
	case len(in.CutCategories) > len(cutLabels):
		return fmt.Errorf("%w: too many cut_categories", ledger.ErrInvalidArgument)
	}
	for i, category := range in.CutCategories {
		if _, ok := cutLabels[category]; !ok || slices.Contains(in.CutCategories[:i], category) {
			return fmt.Errorf("%w: unknown or duplicate cut category %q", ledger.ErrInvalidArgument, category)
		}
	}
	return nil
}

// ShockRunway previews one scenario from the same planning snapshot as
// Snapshot. It never modifies the ledger, subscription state, or goals.
func (s *Service) ShockRunway(in ShockInput) (ShockResult, error) {
	if err := validateShockInput(in); err != nil {
		return ShockResult{}, err
	}
	if s.err != nil {
		return ShockResult{}, s.err
	}
	baseline, err := s.shockBaseline()
	if err != nil {
		return ShockResult{}, err
	}
	return calculateShock(in, baseline)
}

func (s *Service) ShockRunwayEnvelope(in ShockInput) model.Envelope[ShockResult] {
	at, err := time.Parse(time.RFC3339, s.plan.AsOf)
	if err != nil {
		at = time.Now()
	}
	scope := "plan; dataset=demo; currency=CNY"
	if s.live || s.shockLiveUnavailable {
		scope = "plan; dataset=real; currency=CNY"
	}
	result, err := s.ShockRunway(in)
	if err != nil {
		env := ledger.ReadError[ShockResult](at, scope, shockFormula, err)
		if errors.Is(err, ledger.ErrInvalidArgument) {
			env.Error.Message = err.Error()
		}
		return env
	}
	refs := make([]string, 0, len(result.Coverage.Sources))
	for _, source := range result.Coverage.Sources {
		refs = append(refs, source.SourceID)
	}
	return model.Envelope[ShockResult]{RequestID: model.NewRequestID(), State: result.State, Data: &result,
		AsOf: at.In(model.Shanghai).Format(time.RFC3339), Timezone: model.Shanghai.String(), DataScope: scope,
		Coverage: result.Coverage, Formula: shockFormula, Refs: refs, Warnings: result.Warnings}
}

// ForLiveShock returns an empty real-data projection until a trusted planning
// snapshot is available. Never mix a user's real dataset with demo assets.
func ForLiveShock(asOf time.Time) *Service {
	return &Service{plan: planFixture{AsOf: asOf.In(model.Shanghai).Format(time.RFC3339)}, shockLiveUnavailable: true}
}

// NewLiveShock constructs a live planning Service for real-dataset ShockRunway
// evaluation from persisted SQLite facts.
func NewLiveShock(asOf time.Time, data LiveShockInput) *Service {
	copied := data
	copied.Entries = append([]model.LedgerEntry{}, data.Entries...)
	copied.Sources = append([]model.Source{}, data.Sources...)
	copied.DeferrableGoals = append([]string{}, data.DeferrableGoals...)
	copied.Warnings = append([]string{}, data.Warnings...)
	return &Service{
		live:                 true,
		plan:                 planFixture{AsOf: asOf.In(model.Shanghai).Format(time.RFC3339)},
		shockLive:            &copied,
		shockLiveUnavailable: false,
	}
}

func calculateShock(in ShockInput, b shockBaseline) (ShockResult, error) {
	out := ShockResult{State: model.StateComplete, LiquidMinor: b.liquid, Coverage: b.coverage,
		Assumptions: b.assumptions, Warnings: b.warnings, CuttableList: []Cuttable{}, DeferrableGoals: []string{}}
	if len(out.Warnings) > 0 || len(out.Coverage.MissingRanges) > 0 {
		out.State = model.StatePartial
	}
	if b.unavailable != "" {
		return emptyShock(out, b.unavailable), nil
	}
	if !b.live {
		if b.liquid <= 0 {
			return emptyShock(out, "没有可用的流动资产数据，无法计算 runway"), nil
		}
		if b.rigid <= 0 {
			return emptyShock(out, "没有可用的刚性月支出数据，无法计算 runway"), nil
		}
	}
	// Whole minor units, rounded to nearest cent; split before multiplying.
	pct := int64(in.FixedCostPct)
	delta := b.rigid/100*pct + (b.rigid%100*pct+50)/100
	if b.outflow < b.rigid || delta > math.MaxInt64-b.outflow || b.income < 0 {
		return ShockResult{}, fmt.Errorf("inconsistent shock baseline amounts")
	}
	out.RigidMonthlyMinor = b.rigid + delta
	out.LiquidMinor = max(0, b.liquid-in.OneOffMinor)
	normalNet := b.outflow + delta - b.income
	for _, cut := range b.cuts {
		if slices.Contains(in.CutCategories, cut.Category) {
			normalNet -= cut.MonthlyMinor
		}
	}
	out.MonthlyGapMinor = max(0, normalNet)
	if in.IncomeStopMonths > 0 {
		out.MonthlyGapMinor = out.RigidMonthlyMinor
	}
	runway := shockMonths(out.LiquidMinor, normalNet, out.RigidMonthlyMinor, in.IncomeStopMonths)
	setShockDepletion(&out, b.asOf, runway)
	out.CuttableList = shockCuts(b.cuts, in, out, normalNet, runway)
	if b.goals != nil {
		out.DeferrableGoals = b.goals
	}
	return out, nil
}

func emptyShock(out ShockResult, cause string) ShockResult {
	out.State, out.UnavailableCause = model.StateEmpty, cause
	out.Warnings = append(out.Warnings, cause)
	return out
}

// shockMonths returns +Inf only internally for a solvent, non-burning plan.
// First spend rigid costs for N months, then restore income and normal costs.
func shockMonths(liquid, normalNet, rigid int64, months int) float64 {
	if liquid == 0 {
		return 0
	}
	n := int64(months)
	if n > 0 && rigid > 0 && liquid/rigid < n {
		return float64(liquid) / float64(rigid)
	}
	remaining := liquid - n*rigid // product is bounded by liquid above
	if remaining == 0 {
		return float64(n)
	}
	if normalNet <= 0 {
		return math.Inf(1)
	}
	return float64(n) + float64(remaining)/float64(normalNet)
}

func setShockDepletion(out *ShockResult, asOf time.Time, rawMonths float64) {
	if !math.IsInf(rawMonths, 1) {
		out.RunwayMonths = roundShock(rawMonths)
		out.RunwayMonthsJSON = &out.RunwayMonths
	}
	if rawMonths > 24 {
		out.DepletionNote = "24 个月内不会见底"
		return
	}
	date := shockDate(asOf, rawMonths)
	out.DepletionDate = &date
}

func roundShock(x float64) float64 { return math.Round(x*10) / 10 }

// Anchor whole calendar months to the Shanghai as-of day (clamp at month end),
// then floor the remaining fraction into days in the next anchored interval.
func shockDate(asOf time.Time, months float64) string {
	at := asOf.In(model.Shanghai)
	month := func(n int) time.Time {
		first := time.Date(at.Year(), at.Month()+time.Month(n), 1, 0, 0, 0, 0, model.Shanghai)
		last := first.AddDate(0, 1, -1).Day()
		return first.AddDate(0, 0, min(at.Day(), last)-1)
	}
	n := int(months)
	start, end := month(n), month(n+1)
	days := int((months - float64(n)) * end.Sub(start).Hours() / 24)
	return start.AddDate(0, 0, days).Format(time.DateOnly)
}

func shockCuts(cuts []Cuttable, in ShockInput, out ShockResult, normalNet int64, runway float64) []Cuttable {
	list := make([]Cuttable, len(cuts))
	copy(list, cuts)
	for i := range list {
		cut := &list[i]
		cut.Selected = slices.Contains(in.CutCategories, cut.Category)
		uncutNet := normalNet
		if cut.Selected {
			uncutNet += cut.MonthlyMinor
		}
		uncut := shockMonths(out.LiquidMinor, uncutNet, out.RigidMonthlyMinor, in.IncomeStopMonths)
		cur := runway
		if !cut.Selected {
			cur = shockMonths(out.LiquidMinor, uncutNet-cut.MonthlyMinor, out.RigidMonthlyMinor, in.IncomeStopMonths)
		}
		switch {
		case math.IsInf(uncut, 1):
			// Both cases are solvent, so there is no finite duration to extend.
		case math.IsInf(cur, 1):
			cut.PreventsDepletion = true
		default:
			delta := roundShock(max(0, cur-uncut))
			cut.RunwayExtensionMonths = &delta
		}
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].MonthlyMinor == list[j].MonthlyMinor {
			return list[i].Category < list[j].Category
		}
		return list[i].MonthlyMinor > list[j].MonthlyMinor
	})
	return list
}
