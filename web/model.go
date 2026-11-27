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

// PersonalBrief is the read-only cross-domain summary used by the personal
// workspace home. Domain services remain the source of every calculated value.
type PersonalBrief struct {
	Workspace      WorkspaceInfo `json:"workspace"`
	Today          TodayScreen   `json:"today"`
	ConfirmedSpend MtdExpense    `json:"confirmed_spend"`
	PendingCount   int           `json:"pending_count"`
	TopAttention   []string      `json:"top_attention"`
	Warnings       []string      `json:"warnings"`
	Refs           []string      `json:"refs"`
	Formula        string        `json:"formula"`
	DataScope      string        `json:"data_scope"`
}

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
