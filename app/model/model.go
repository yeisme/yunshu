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
	RouteToday         Route = "/today"
	RouteLedger        Route = "/ledger"
	RouteCategories    Route = "/categories"
	RouteGoals         Route = "/goals"
	RouteVentures      Route = "/ventures"
	RouteBalance       Route = "/balance"
	RouteShock         Route = "/shock"
	RouteSubscriptions Route = "/subs"
	RouteSettings      Route = "/settings"
)

// Routes is the same nine-entry set as web/src/App.tsx NAV. Every route is
// rendered by the shared webview.
var Routes = []Route{RouteToday, RouteLedger, RouteCategories, RouteGoals, RouteVentures, RouteBalance, RouteShock, RouteSubscriptions, RouteSettings}

func (r Route) Label() string {
	switch r {
	case RouteToday:
		return "今日"
	case RouteLedger:
		return "账本"
	case RouteCategories:
		return "分类"
	case RouteGoals:
		return "目标"
	case RouteVentures:
		return "事业"
	case RouteBalance:
		return "资产负债"
	case RouteShock:
		return "压力测试"
	case RouteSubscriptions:
		return "订阅"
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
