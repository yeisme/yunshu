package main

import "yunshu/internal/model"

type Meta = model.Meta
type LedgerEntry = model.LedgerEntry
type Account = model.Account
type Category = model.Category
type Source = model.Source
type MtdExpense = model.MtdExpense
type Comparison = model.Comparison
type DailyPoint = model.DailyPoint
type WeekPoint = model.WeekPoint
type MonthPoint = model.MonthPoint
type CategoryShare = model.CategoryShare
type PendingItem = model.PendingItem
type PendingQueue = model.PendingQueue
type EntryRow = model.EntryRow
type SourceCoverage = model.SourceCoverage
type Budget = model.Budget
type TodayData = model.TodayData
type TodayScreen = model.TodayScreen
type EntriesPage = model.EntriesPage

// WorkspaceInfo describes which mock dataset the Go side is serving.
type WorkspaceInfo struct {
	Dataset   string        `json:"dataset"`
	Datasets  []DatasetInfo `json:"datasets"`
	AsOf      string        `json:"as_of"`
	Timezone  string        `json:"timezone"`
	GoVersion string        `json:"go_version"`
	Platform  string        `json:"platform"`
}

type DatasetInfo = model.DatasetInfo
