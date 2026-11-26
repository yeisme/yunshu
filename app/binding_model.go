package main

import "yunshu/internal/model"

type MtdExpense = model.MtdExpense
type Comparison = model.Comparison
type DailyPoint = model.DailyPoint
type WeekPoint = model.WeekPoint
type MonthPoint = model.MonthPoint
type CategoryShare = model.CategoryShare
type PendingQueue = model.PendingQueue
type TodayScreen = model.TodayScreen
type EntriesPage = model.EntriesPage

// WorkspaceInfo describes the selected dataset and the available choices.
type WorkspaceInfo struct {
	Dataset   string        `json:"dataset"`
	Datasets  []DatasetInfo `json:"datasets"`
	AsOf      string        `json:"as_of"`
	Timezone  string        `json:"timezone"`
	GoVersion string        `json:"go_version"`
	Platform  string        `json:"platform"`
}

type DatasetInfo = model.DatasetInfo
