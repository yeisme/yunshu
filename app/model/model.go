package model

import (
	"time"
	shared "yunshu/internal/model"
)

const (
	StateComplete = shared.StateComplete
	StateEmpty    = shared.StateEmpty
	StatePartial  = shared.StatePartial
	StateError    = shared.StateError
)

type Route string

const (
	RouteOverview    Route = "/overview"
	RouteToday       Route = RouteOverview
	RouteLedger      Route = "/ledger"
	RouteAccounts    Route = "/accounts"
	RouteInvestments Route = "/investments"
	RouteRecurring   Route = "/recurring"
	RoutePlanning    Route = "/planning"
	RouteSettings    Route = "/settings"
	// Legacy route aliases preserved for internal callers
	RouteCategories    Route = RoutePlanning
	RouteGoals         Route = RouteRecurring
	RouteVentures      Route = RoutePlanning
	RouteBalance       Route = RouteAccounts
	RouteShock         Route = RoutePlanning
	RouteSubscriptions Route = RouteRecurring
)

// Routes is the same seven-entry flagship set as web/src/App.tsx NAV. Every route is
// rendered by the shared webview.
var Routes = []Route{RouteOverview, RouteLedger, RouteAccounts, RouteInvestments, RouteRecurring, RoutePlanning, RouteSettings}

func (r Route) Label() string {
	switch r {
	case RouteOverview:
		return "总览"
	case RouteLedger:
		return "流水"
	case RouteAccounts:
		return "账户与净值"
	case RouteInvestments:
		return "投资"
	case RouteRecurring:
		return "周期与目标"
	case RoutePlanning:
		return "规划与工具"
	case RouteSettings:
		return "设置"
	default:
		return string(r)
	}
}

type Envelope[T any] = shared.Envelope[T]
type Coverage = shared.Coverage
type DateRange = shared.DateRange
type CoverageSource = shared.CoverageSource
type Error = shared.Error
type MtdExpense = shared.MtdPayload
type Comparison = shared.Comparison
type DailyPoint = shared.DailyPoint
type EntryRow = shared.EntryRow
type TodayData = shared.LedgerTodayPayload

func EmptyToday() Envelope[TodayData] {
	return Envelope[TodayData]{RequestID: shared.NewRequestID(), State: StateEmpty, Data: &TodayData{Daily: []DailyPoint{}, RecentEntries: []EntryRow{}}, AsOf: time.Now().In(shared.Shanghai).Format(time.RFC3339), Refs: []string{}, Warnings: []string{}}
}

func ErrorToday(code, message string, retryable bool) Envelope[TodayData] {
	return Envelope[TodayData]{RequestID: shared.NewRequestID(), AsOf: time.Now().In(shared.Shanghai).Format(time.RFC3339), State: StateError, Refs: []string{}, Warnings: []string{}, Error: &Error{Code: code, Message: message, Retryable: retryable}}
}
