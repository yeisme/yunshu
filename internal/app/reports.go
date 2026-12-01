package app

import (
	"context"
	"fmt"
	"strings"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
)

// GenerateReport produces an honest, coverage-aware report reusing SQLite read
// snapshots and Yunshu's cash-basis confirmed-only integer money semantics.
func (a *App) GenerateReport(ctx context.Context, q ReportQuery) (ReportSnapshot, error) {
	if err := a.requireStore(); err != nil {
		return ReportSnapshot{}, err
	}
	asOf := a.now().In(model.Shanghai)

	reportType := strings.ToLower(strings.TrimSpace(q.Report))
	switch reportType {
	case "daily_check", "monthly_review", "subscription", "anomaly", "investment":
	default:
		return ReportSnapshot{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的报告类型: %q（可选 daily_check|monthly_review|subscription|anomaly|investment）", q.Report)).WithDetail("field", "report")
	}

	format := strings.ToLower(strings.TrimSpace(q.Format))
	if format == "" {
		format = "json"
	}
	switch format {
	case "json", "markdown", "csv":
	default:
		return ReportSnapshot{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("不支持的输出格式: %q（可选 json|markdown|csv）", q.Format)).WithDetail("field", "format")
	}

	period := strings.TrimSpace(q.Period)
	switch reportType {
	case "daily_check":
		if period == "" {
			period = asOf.Format(time.DateOnly)
		}
		if _, err := time.ParseInLocation(time.DateOnly, period, model.Shanghai); err != nil {
			return ReportSnapshot{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("daily_check 的 period 需为 YYYY-MM-DD: %q", q.Period)).WithDetail("field", "period")
		}
	default:
		if period == "" {
			period = asOf.Format("2006-01")
		}
		if _, err := time.ParseInLocation("2006-01", period, model.Shanghai); err != nil {
			return ReportSnapshot{}, NewError(CodeInvalidArgument, false, fmt.Sprintf("%s 的 period 需为 YYYY-MM: %q", reportType, q.Period)).WithDetail("field", "period")
		}
	}

	reportingCurrency := strings.TrimSpace(q.ReportingCurrency)
	if reportingCurrency != "" {
		var err error
		reportingCurrency, err = validateSupportedCurrency("reporting_currency", reportingCurrency)
		if err != nil {
			return ReportSnapshot{}, err
		}
	}

	// Keep the report kind and period in the opaque id so a later CLI process can
	// rehydrate an export request without persisting sensitive report contents.
	snap := ReportSnapshot{
		ReportID: "rpt_" + reportType + "_" + strings.ReplaceAll(period, "-", "") + "_" + model.NewRequestID(),
		Report:   reportType,
		Period:   period,
		Format:   format,
		Status:   model.StateComplete,
		Formula:  ledger.Formula,
		Coverage: model.EmptyCoverage(),
		Refs:     []string{},
		Warnings: []string{},
		AsOf:     asOf,
	}

	switch reportType {
	case "daily_check":
		if err := a.buildDailyCheckReport(ctx, &snap, q.IncludeSensitive, reportingCurrency); err != nil {
			return ReportSnapshot{}, MapError(err)
		}
	case "monthly_review":
		if err := a.buildMonthlyReviewReport(ctx, &snap, q.IncludeSensitive, reportingCurrency); err != nil {
			return ReportSnapshot{}, MapError(err)
		}
	case "subscription":
		if err := a.buildSubscriptionReport(ctx, &snap); err != nil {
			return ReportSnapshot{}, MapError(err)
		}
	case "anomaly":
		if err := a.buildAnomalyReport(ctx, &snap); err != nil {
			return ReportSnapshot{}, MapError(err)
		}
	case "investment":
		if err := a.buildInvestmentReport(ctx, &snap); err != nil {
			return ReportSnapshot{}, MapError(err)
		}
	}

	return snap, nil
}

func checkedAddInt64(a, b int64) (int64, error) {
	if (b > 0 && a > (1<<63-1)-b) || (b < 0 && a < (-1<<63)-b) {
		return 0, NewError("YUNSHU_AMOUNT_OVERFLOW", false, "金额合计超出 int64 范围")
	}
	return a + b, nil
}
