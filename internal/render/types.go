package render

import "errors"

// RenderView identifies a built-in Editorial Studio financial chart view.
type RenderView string

const (
	ViewMonthlyOverview       RenderView = "monthly_overview"
	ViewCategoryBreakdown     RenderView = "category_breakdown"
	ViewCashflowTrend         RenderView = "cashflow_trend"
	ViewBalanceSheet          RenderView = "balance_sheet"
	ViewShockRunway           RenderView = "shock_runway"
	ViewGoalsProgress         RenderView = "goals_progress"
	ViewSubscriptionsCalendar RenderView = "subscriptions_calendar"
	ViewVenturesOverview      RenderView = "ventures_overview"
	ViewBudgetHealth          RenderView = "budget_health"
	ViewAnnualReview          RenderView = "annual_review"
)

const (
	FormatPNG = "png"
	FormatSVG = "svg"

	ThemeLight = "light"
	ThemeDark  = "dark"

	DefaultWidth  = 1080
	MinWidth      = 600
	MaxWidth      = 2400
	DefaultMonths = 6
	MinMonths     = 3
	MaxMonths     = 12
)

var (
	// ErrPNGRasterUnavailable is returned on platforms where local PNG rasterization is not available.
	ErrPNGRasterUnavailable = errors.New("png rasterization is unavailable on this platform")
	// ErrInvalidRenderRequest indicates malformed or out-of-range render parameters.
	ErrInvalidRenderRequest = errors.New("invalid render request")
)

// ViewSpec describes metadata for a supported RenderView.
type ViewSpec struct {
	View                  RenderView `json:"view"`
	Title                 string     `json:"title"`
	Subtitle              string     `json:"subtitle"`
	Description           string     `json:"description"`
	SupportsPeriod        bool       `json:"supports_period"`
	SupportsMonths        bool       `json:"supports_months"`
	SupportsAccountFilter bool       `json:"supports_account_filter"`
}

// ListViews returns the built-in financial views in canonical order.
func ListViews() []ViewSpec {
	return []ViewSpec{
		{
			View:                  ViewMonthlyOverview,
			Title:                 "月度收支总览",
			Subtitle:              "Monthly Income, Expense & Net Balance",
			Description:           "总收入、总支出、净结余 KPI 卡 + Top 5 分类占比条 + 数据口径与未确认笔数提醒",
			SupportsPeriod:        true,
			SupportsMonths:        false,
			SupportsAccountFilter: true,
		},
		{
			View:                  ViewCategoryBreakdown,
			Title:                 "分类构成分析",
			Subtitle:              "Category Allocation & Top Merchants",
			Description:           "SVG 环形图 Donut + 图例占比排行 + Top 3 商户",
			SupportsPeriod:        true,
			SupportsMonths:        false,
			SupportsAccountFilter: true,
		},
		{
			View:                  ViewCashflowTrend,
			Title:                 "近 N 月现金流趋势",
			Subtitle:              "Multi-Month Cashflow & Net Trend",
			Description:           "月度收入/支出双柱 + 结余折线（缺失月份严格断线不补零）",
			SupportsPeriod:        true,
			SupportsMonths:        true,
			SupportsAccountFilter: true,
		},
		{
			View:                  ViewBalanceSheet,
			Title:                 "资产负债全景",
			Subtitle:              "Net Worth, Asset Mix & Currency Exposure",
			Description:           "净值/总资产/总负债 KPI + 资产分类堆叠条 + 币种敞口 + 账户摘要",
			SupportsPeriod:        false,
			SupportsMonths:        false,
			SupportsAccountFilter: true,
		},
		{
			View:                  ViewShockRunway,
			Title:                 "现金流压力测试",
			Subtitle:              "Liquidity Runway & Stress Scenario",
			Description:           "Runway 月数大字 KPI + 资金耗尽曲线 + 可削减分类与顺延目标",
			SupportsPeriod:        false,
			SupportsMonths:        false,
			SupportsAccountFilter: false,
		},
		{
			View:                  ViewGoalsProgress,
			Title:                 "人生目标进度板",
			Subtitle:              "Life Goals Progress & Projected Dates",
			Description:           "各目标名称、进度条、已存与目标金额及预计达成日",
			SupportsPeriod:        false,
			SupportsMonths:        false,
			SupportsAccountFilter: false,
		},
		{
			View:                  ViewSubscriptionsCalendar,
			Title:                 "订阅续费概览",
			Subtitle:              "Recurring Fixed Costs & Upcoming Renewals",
			Description:           "月均/年化固定成本 KPI + 近期续费列表与周期徽章",
			SupportsPeriod:        false,
			SupportsMonths:        false,
			SupportsAccountFilter: true,
		},
		{
			View:                  ViewVenturesOverview,
			Title:                 "事业收入与经营总览",
			Subtitle:              "Ventures Revenue, Monthly Trend & Net Ranking",
			Description:           "全部事业总收入/本月事业收入/累计净收益 KPI + 近 N 月事业收入柱状图 + 各事业累计收入与净收益排行",
			SupportsPeriod:        true,
			SupportsMonths:        true,
			SupportsAccountFilter: false,
		},
		{View: ViewBudgetHealth, Title: "月度预算健康度", Subtitle: "Monthly Category Budgets", Description: "月度总预算与分类预算的已用金额、剩余额度和预警", SupportsPeriod: true},
		{View: ViewAnnualReview, Title: "年度财务年鉴", Subtitle: "Annual Financial Review", Description: "全年收支、月度趋势、支出分类与事业收入", SupportsPeriod: true},
	}
}

// RenderRequest configures a single read-only chart render call.
type RenderRequest struct {
	View            string   `json:"view"`
	Period          string   `json:"period,omitempty"`           // YYYY-MM (annual_review also accepts YYYY), defaults to current period
	Months          int      `json:"months,omitempty"`           // 3..12, default 6
	Format          string   `json:"format,omitempty"`           // "png" | "svg", default "png"
	Theme           string   `json:"theme,omitempty"`            // "light" | "dark", default "light"
	Width           int      `json:"width,omitempty"`            // 600..2400, default 1080
	RedactSensitive bool     `json:"redact_sensitive,omitempty"` // masks merchant names/notes/account last4
	AccountIDs      []string `json:"account_ids,omitempty"`      // optional resource scope filter
}

// RenderResult is the rendered image or SVG artifact alongside machine-readable metadata.
type RenderResult struct {
	View           string         `json:"view"`
	Title          string         `json:"title"`
	Format         string         `json:"format"`
	MimeType       string         `json:"mime_type"`
	Theme          string         `json:"theme"`
	Width          int            `json:"width"`
	Height         int            `json:"height"`
	Bytes          int64          `json:"bytes"`
	SHA256         string         `json:"sha256"`
	Data           []byte         `json:"-"`
	SummaryMetrics map[string]any `json:"summary_metrics"`
	DataScope      string         `json:"data_scope"`
	AsOf           string         `json:"as_of"`
	Warnings       []string       `json:"warnings"`
}
