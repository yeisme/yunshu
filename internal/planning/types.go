package planning

import "yunshu/internal/model"

// Planning types: goal (plan-v10 §3.1), liability (§3.4), asset extension (§3.5), screens (§8).

type ExtraCost struct {
	Label       string `json:"label"`
	AmountMinor int64  `json:"amount_minor"`
	Basis       string `json:"basis"` // estimate|quote|contract
}

type LoanPlan struct {
	Name               string  `json:"name"`
	PrincipalMinor     int64   `json:"principal_minor"`
	AnnualRate         float64 `json:"annual_rate"`
	TermMonths         int     `json:"term_months"`
	Method             string  `json:"method"` // annuity|equal_principal
	PaymentMinor       int64   `json:"payment_minor"`
	TotalInterestMinor int64   `json:"total_interest_minor"`
	RateSource         string  `json:"rate_source"`
}

type Pace struct {
	VMinor int64  `json:"v_minor"`
	Source string `json:"source"` // observed|planned
}

type GoalProgress struct {
	SavedMinor      int64   `json:"saved_minor"`
	PaidMinor       int64   `json:"paid_minor"`
	TotalMinor      int64   `json:"total_minor"`
	NeedMinor       int64   `json:"need_minor"`
	RemainMinor     int64   `json:"remain_minor"`
	Pct             float64 `json:"pct"`
	AutoInflowMinor int64   `json:"auto_inflow_minor"`
}

type RequiredMonthly struct {
	N          int   `json:"n"`
	PmtMinor   int64 `json:"pmt_minor"`
	PmtR2Minor int64 `json:"pmt_r2_minor"`
}

type Lever struct {
	Key    string `json:"key"`
	Title  string `json:"title"`
	Detail string `json:"detail"`
}

type Feasibility struct {
	Tier                   string   `json:"tier"` // easy|adjust|unreal|insufficient_data
	Label                  string   `json:"label"`
	Reasons                []string `json:"reasons"`
	Levers                 []Lever  `json:"levers"`
	CapacityDone           *string  `json:"capacity_done"`
	BuyDate                *string  `json:"buy_date"`
	AvgRatio               *float64 `json:"avg_ratio"`
	RequiredReturnCapacity *float64 `json:"required_return_capacity"`
	Bucket                 string   `json:"bucket"`
}

type Indicator struct {
	Value *float64 `json:"value"`
	Tier  string   `json:"tier"` // green|yellow|red
}

type HealthMetrics struct {
	NetWorthMinor    int64     `json:"net_worth_minor"`
	AssetsMinor      int64     `json:"assets_minor"`
	LiabilitiesMinor int64     `json:"liabilities_minor"`
	DebtServiceMinor int64     `json:"debt_service_minor"`
	IncomeMinor      int64     `json:"income_minor"`
	OutflowMinor     int64     `json:"outflow_minor"`
	LiquidMinor      int64     `json:"liquid_minor"`
	ShortTermMinor   int64     `json:"short_term_minor"`
	DebtRatio        Indicator `json:"debt_ratio"`
	Dti              Indicator `json:"dti"`
	EmergencyMonths  Indicator `json:"emergency_months"`
	LiquidityRatio   Indicator `json:"liquidity_ratio"`
	Worst            string    `json:"worst"`
}

type Goal struct {
	GoalID             string          `json:"goal_id"`
	Name               string          `json:"name"`
	ShortName          string          `json:"short_name"`
	Kind               string          `json:"kind"`     // one_time|financed|recurring
	Category           string          `json:"category"` // housing|vehicle|travel|education|other
	Currency           string          `json:"currency"`
	PriorityRank       int             `json:"priority_rank"`
	TargetDate         string          `json:"target_date"`
	FundsNeededBy      string          `json:"funds_needed_by"`
	LeadReason         string          `json:"lead_reason"`
	DateFlexibility    string          `json:"date_flexibility"` // fixed|soft|flexible
	MaxDelayMonths     int             `json:"max_delay_months"`
	TargetAmountMinor  *int64          `json:"target_amount_minor"`
	PriceMinor         *int64          `json:"price_minor"`
	DownRatio          *float64        `json:"down_ratio"`
	ExtraCosts         []ExtraCost     `json:"extra_costs"`
	LoanPlan           []LoanPlan      `json:"loan_plan"`
	Pace               Pace            `json:"pace"`
	Progress           GoalProgress    `json:"progress"`
	RequiredMonthly    RequiredMonthly `json:"required_monthly"`
	ProjectedDate      *string         `json:"projected_date"`
	LateMonths         *float64        `json:"late_months"`
	RequiredReturn     *float64        `json:"required_return"`
	Urgency            *float64        `json:"urgency"`
	Feasibility        Feasibility     `json:"feasibility"`
	PostPurchaseHealth *HealthMetrics  `json:"post_purchase_health"`
	Status             string          `json:"status,omitempty"`
	Revision           int             `json:"revision,omitempty"`
	FXMissing          bool            `json:"fx_missing,omitempty"`
}

type AchievedGoal struct {
	GoalID           string `json:"goal_id"`
	Name             string `json:"name"`
	AmountMinor      int64  `json:"amount_minor"`
	AchievedAt       string `json:"achieved_at"`
	ConvertedAssetID string `json:"converted_asset_id"`
	Note             string `json:"note"`
}

type Profile struct {
	IncomeMinor       int64  `json:"income_minor"`
	ExpenseMinor      int64  `json:"expense_minor"`
	DebtServiceMinor  int64  `json:"debt_service_minor"`
	SurplusMinor      int64  `json:"surplus_minor"`
	IncomeBasis       string `json:"income_basis"`
	ExpenseBasis      string `json:"expense_basis"`
	BaselineSource    string `json:"baseline_source,omitempty"`
	HasManualBaseline bool   `json:"has_manual_baseline,omitempty"`
	BaselineNote      string `json:"baseline_note,omitempty"`
}

type Threshold struct {
	GreenBelow *float64 `json:"green_below"`
	RedFrom    *float64 `json:"red_from"`
	GreenFrom  *float64 `json:"green_from"`
	RedBelow   *float64 `json:"red_below"`
}

type Thresholds struct {
	DebtRatio       Threshold `json:"debt_ratio"`
	Dti             Threshold `json:"dti"`
	EmergencyMonths Threshold `json:"emergency_months"`
	LiquidityRatio  Threshold `json:"liquidity_ratio"`
}

type GoalsScreen struct {
	Meta            model.Meta     `json:"meta"`
	AssumptionSetID string         `json:"assumption_set_id"`
	DataNote        string         `json:"data_note"`
	Profile         Profile        `json:"profile"`
	Goals           []Goal         `json:"goals"`
	Achieved        []AchievedGoal `json:"achieved"`
}

// SimulateResult is POST /plan/simulate (plan-v10 §8): pure, same input → same output, never persisted.
type SimulateResult struct {
	GoalID               string   `json:"goal_id"`
	PaceMinor            int64    `json:"pace_minor"`
	AnnualRate           float64  `json:"annual_rate"`
	N                    int      `json:"n"`
	RequiredMonthlyMinor int64    `json:"required_monthly_minor"`
	ProjectedDate        *string  `json:"projected_date"`
	LateMonths           *float64 `json:"late_months"`
	OnTime               bool     `json:"on_time"`
	Never                bool     `json:"never"`
	FormulaID            string   `json:"formula_id"`
}

type AssetValuation struct {
	AssetID            string  `json:"asset_id"`
	Name               string  `json:"name"`
	AssetType          string  `json:"asset_type,omitempty"`
	AccountID          string  `json:"account_id,omitempty"`
	AssetClass         string  `json:"asset_class"` // cash|fixed_income|equity|mixed|locked|self_use
	Liquidity          string  `json:"liquidity"`
	MarketValueMinor   int64   `json:"market_value_minor"`
	CostMinor          *int64  `json:"cost_minor"`
	OriginalCostMinor  *int64  `json:"original_cost_minor,omitempty"`
	ValuationSource    string  `json:"valuation_source"`
	ValuationAt        *string `json:"valuation_at"`
	StaleAfterDays     *int    `json:"stale_after_days"`
	StaleDays          *int    `json:"stale_days"`
	ValuationStatus    string  `json:"valuation_status"` // observed|stale|unavailable|pending
	GoalID             *string `json:"goal_id"`
	AutoInflowMinor    *int64  `json:"auto_inflow_minor"`
	Currency           string  `json:"currency,omitempty"`
	OriginalValueMinor *int64  `json:"original_value_minor,omitempty"`
	FXRateNum          *int64  `json:"fx_rate_num,omitempty"`
	FXRateDen          *int64  `json:"fx_rate_den,omitempty"`
	Note               string  `json:"note,omitempty"`
}

type Installment struct {
	What           string  `json:"what"`
	OriginalMinor  int64   `json:"original_minor"`
	TermMonths     int     `json:"term_months"`
	FeeRateMonthly float64 `json:"fee_rate_monthly"`
}

type Liability struct {
	LiabilityID            string       `json:"liability_id"`
	AccountID              *string      `json:"account_id,omitempty"`
	Name                   string       `json:"name"`
	Type                   string       `json:"type"`        // mortgage|auto_loan|credit_card|consumer_loan|bnpl|other
	LinkStatus             string       `json:"link_status"` // linked|manual|unlinked (unlinked balance is null, not 0)
	BalanceMinor           *int64       `json:"balance_minor"`
	BilledMinor            *int64       `json:"billed_minor"`
	UnbilledMinor          *int64       `json:"unbilled_minor"`
	UnbilledKnown          bool         `json:"unbilled_known"`
	ShortTermMinor         *int64       `json:"short_term_minor"`
	OriginalShortTermMinor *int64       `json:"original_short_term_minor,omitempty"`
	AnnualRate             *float64     `json:"annual_rate"`
	Apr                    *float64     `json:"apr"`
	Installment            *Installment `json:"installment"`
	DueOn                  *string      `json:"due_on"`
	Note                   string       `json:"note"`
	Currency               string       `json:"currency,omitempty"`
	OriginalBalanceMinor   *int64       `json:"original_balance_minor,omitempty"`
	FXRateNum              *int64       `json:"fx_rate_num,omitempty"`
	FXRateDen              *int64       `json:"fx_rate_den,omitempty"`
	FXMissing              bool         `json:"fx_missing,omitempty"`
}

type NetWorthPoint struct {
	D                string   `json:"d"`
	NwMinor          int64    `json:"nw_minor"`
	AssetsMinor      int64    `json:"assets_minor"`
	LiabilitiesMinor int64    `json:"liabilities_minor"`
	CashMinor        int64    `json:"cash_minor"`
	FixedMinor       int64    `json:"fixed_minor"`
	EquityMinor      int64    `json:"equity_minor"`
	LockedMinor      int64    `json:"locked_minor"`
	SelfUseMinor     int64    `json:"self_use_minor"`
	Flags            []string `json:"flags"`
	CheckinIDs       []string `json:"checkin_ids,omitempty"`
}

type NetWorthChange struct {
	DeltaMinor        int64 `json:"delta_minor"`
	SavingsMinor      int64 `json:"savings_minor"`
	MarketMinor       int64 `json:"market_minor"`
	DepreciationMinor int64 `json:"depreciation_minor"`
}

type HealthPoint struct {
	Key     string        `json:"key"` // now|after_car|after_house
	Label   string        `json:"label"`
	D       string        `json:"d"`
	Metrics HealthMetrics `json:"metrics"`
}

type CurrencyExposureItem struct {
	Currency            string   `json:"currency"`
	AssetCount          int      `json:"asset_count"`
	LiabilityCount      int      `json:"liability_count"`
	OriginalAssetsMinor int64    `json:"original_assets_minor"`
	OriginalLiabMinor   int64    `json:"original_liabilities_minor"`
	CnyAssetsMinor      int64    `json:"cny_assets_minor"`
	CnyLiabilitiesMinor int64    `json:"cny_liabilities_minor"`
	CnyNetMinor         int64    `json:"cny_net_minor"`
	FXRateNum           *int64   `json:"fx_rate_num,omitempty"`
	FXRateDen           *int64   `json:"fx_rate_den,omitempty"`
	FXSnapshotID        *string  `json:"fx_snapshot_id,omitempty"`
	FXStale             bool     `json:"fx_stale,omitempty"`
	FXMissing           bool     `json:"fx_missing,omitempty"`
	ShareRatio          *float64 `json:"share_ratio,omitempty"`
}

type WealthBridge struct {
	StartDate             string `json:"start_date,omitempty"`
	EndDate               string `json:"end_date,omitempty"`
	OpeningMinor          int64  `json:"opening_minor"`
	SavingsMinor          int64  `json:"savings_minor"`
	MarketDeltaMinor      int64  `json:"market_delta_minor"`
	DepreciationMinor     int64  `json:"depreciation_minor"`
	LiabilitiesDeltaMinor int64  `json:"liabilities_delta_minor"`
	ClosingMinor          int64  `json:"closing_minor"`
	DeltaMinor            int64  `json:"delta_minor"`
	BasisNote             string `json:"basis_note,omitempty"`
}

type BalanceSheetScreen struct {
	Meta             model.Meta             `json:"meta"`
	AssumptionSetID  string                 `json:"assumption_set_id"`
	DataNote         string                 `json:"data_note"`
	Thresholds       Thresholds             `json:"thresholds"`
	Assets           []AssetValuation       `json:"assets"`
	Liabilities      []Liability            `json:"liabilities"`
	NetWorthSeries   []NetWorthPoint        `json:"net_worth_series"`
	NetWorthChange   NetWorthChange         `json:"net_worth_change"`
	Health           []HealthPoint          `json:"health"`
	CurrencyExposure []CurrencyExposureItem `json:"currency_exposure,omitempty"`
	WealthBridge     *WealthBridge          `json:"wealth_bridge,omitempty"`
}

// planFixture mirrors mock/plan.json.
type planFixture struct {
	AsOf            string           `json:"as_of"`
	AssumptionSetID string           `json:"assumption_set_id"`
	DataNote        string           `json:"data_note"`
	Profile         Profile          `json:"profile"`
	Thresholds      Thresholds       `json:"thresholds"`
	Goals           []Goal           `json:"goals"`
	Achieved        []AchievedGoal   `json:"achieved"`
	Assets          []AssetValuation `json:"assets"`
	Liabilities     []Liability      `json:"liabilities"`
	NetWorthSeries  []NetWorthPoint  `json:"net_worth_series"`
	NetWorthChange  NetWorthChange   `json:"net_worth_change"`
	Health          []HealthPoint    `json:"health"`
}
