package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"yunshu/internal/model"
)

func (a *App) loadEntriesWindowTx(ctx context.Context, tx *sql.Tx, fromDate, toDate string) ([]EntrySnapshot, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT e.entry_id, e.occurred_at, e.business_date, e.amount_minor, e.currency, e.direction,
		       e.account_id, e.category_id, e.merchant_name, e.note, e.status,
		       e.pending_reason, e.confirmed_at, e.excluded_reason,
		       e.dedupe_key, e.import_batch_id, e.lineage_id, e.external_ref, e.source_id,
		       m.revision, m.source_refs, m.voided_at, m.void_reason, m.updated_at,
		       s.settlement_currency, s.settlement_amount_minor, s.settlement_mode, s.settlement_date,
		       s.effective_rate_num, s.effective_rate_den, s.fx_snapshot_id, s.rate_ref
		FROM ledger_entries e
		JOIN ledger_entry_metadata m USING(entry_id)
		LEFT JOIN entry_settlement s ON s.settlement_id = (
			SELECT x.settlement_id FROM entry_settlement x
			WHERE x.entry_id = e.entry_id AND x.superseded_at IS NULL
			ORDER BY x.created_at DESC, x.rowid DESC LIMIT 1)
		WHERE e.business_date >= ? AND e.business_date <= ?
		ORDER BY e.occurred_at_epoch_ms DESC, e.entry_id DESC`, fromDate, toDate)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []EntrySnapshot{}
	for rows.Next() {
		var s EntrySnapshot
		var cat, merchant, note, pendingReason, confirmedAt, excludedReason, importBatch, externalRef sql.NullString
		var voidedAt, voidReason, updatedAt sql.NullString
		var sCur, sMode, sDate, sSnap, sRef sql.NullString
		var sAmount, sNum, sDen sql.NullInt64
		var refsRaw string
		if err := rows.Scan(
			&s.EntryID, &s.OccurredAt, &s.BusinessDate, &s.AmountMinor, &s.Currency, &s.Direction,
			&s.AccountID, &cat, &merchant, &note, &s.Status,
			&pendingReason, &confirmedAt, &excludedReason,
			&s.DedupeKey, &importBatch, &s.LineageID, &externalRef, &s.SourceID,
			&s.Revision, &refsRaw, &voidedAt, &voidReason, &updatedAt,
			&sCur, &sAmount, &sMode, &sDate, &sNum, &sDen, &sSnap, &sRef,
		); err != nil {
			return nil, err
		}
		assignNullStr(&s.SettlementCurrency, sCur)
		assignNullStr(&s.SettlementMode, sMode)
		assignNullStr(&s.SettlementDate, sDate)
		assignNullStr(&s.FXSnapshotID, sSnap)
		assignNullStr(&s.SettlementRateRef, sRef)
		assignNullInt(&s.SettlementAmountMinor, sAmount)
		assignNullInt(&s.EffectiveRateNum, sNum)
		assignNullInt(&s.EffectiveRateDen, sDen)
		assignNull := func(dst **string, ns sql.NullString) {
			if ns.Valid {
				v := ns.String
				*dst = &v
			}
		}
		assignNull(&s.CategoryID, cat)
		assignNull(&s.MerchantName, merchant)
		assignNull(&s.Note, note)
		assignNull(&s.PendingReason, pendingReason)
		assignNull(&s.ConfirmedAt, confirmedAt)
		assignNull(&s.ExcludedReason, excludedReason)
		assignNull(&s.ImportBatchID, importBatch)
		assignNull(&s.ExternalRef, externalRef)
		assignNull(&s.VoidedAt, voidedAt)
		assignNull(&s.VoidReason, voidReason)
		assignNull(&s.UpdatedAt, updatedAt)
		if err := json.Unmarshal([]byte(refsRaw), &s.SourceRefs); err != nil {
			return nil, err
		}
		if s.SourceRefs == nil {
			s.SourceRefs = []string{}
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

func assignNullStr(dst **string, ns sql.NullString) {
	if ns.Valid {
		v := ns.String
		*dst = &v
	}
}

func assignNullInt(dst **int64, ni sql.NullInt64) {
	if ni.Valid {
		v := ni.Int64
		*dst = &v
	}
}

func occurredAfterAsOf(occurredAt string, asOf time.Time) bool {
	t, err := time.Parse(time.RFC3339Nano, occurredAt)
	if err != nil {
		return false
	}
	return t.After(asOf)
}

func (a *App) buildDailyCheckReport(ctx context.Context, snap *ReportSnapshot, includeSensitive bool, reportingCurrency string) error {
	if reportingCurrency != "" {
		return a.buildDailyCheckReportWithCurrency(ctx, snap, includeSensitive, reportingCurrency)
	}
	return a.buildDailyCheckReportLegacy(ctx, snap, includeSensitive)
}

func (a *App) buildDailyCheckReportLegacy(ctx context.Context, snap *ReportSnapshot, includeSensitive bool) error {
	day, err := time.ParseInLocation(time.DateOnly, snap.Period, model.Shanghai)
	if err != nil {
		return err
	}
	monthStart := time.Date(day.Year(), day.Month(), 1, 0, 0, 0, 0, model.Shanghai)
	monthStartStr := monthStart.Format(time.DateOnly)
	snap.DataScope = fmt.Sprintf("report=daily_check; period=%s; mtd=%s..%s; confirmed_only; currency=CNY", snap.Period, monthStartStr, snap.Period)
	snap.Currency = "CNY"

	return a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		sources, err := loadSourcesTx(ctx, tx)
		if err != nil {
			return err
		}
		if len(sources) == 0 {
			snap.Status = model.StateEmpty
			snap.Entries = []EntrySnapshot{}
			snap.Warnings = append(snap.Warnings, "尚未接入任何账单来源，无法确认当日支出（未知 ≠ 0）")
			return nil
		}

		snap.Coverage = computeCoverage(sources, monthStart, day)
		if day.After(dayStartShanghai(snap.AsOf)) {
			snap.Status = model.StatePartial
			snap.Entries = []EntrySnapshot{}
			snap.Warnings = append(snap.Warnings, fmt.Sprintf("查询日期 %s 晚于当前时刻，不纳入已发生统计", snap.Period))
			return nil
		}

		entries, err := a.loadEntriesWindowTx(ctx, tx, monthStartStr, snap.Period)
		if err != nil {
			return err
		}

		var dayExp, dayInc, mtdExp, pendAmt int64
		pendCurrency := ""
		pendMixed := false
		dayEntries := []EntrySnapshot{}

		for _, e := range entries {
			if occurredAfterAsOf(e.OccurredAt, snap.AsOf) {
				continue
			}
			if e.Status == "confirmed" && (e.Direction == "expense" || e.Direction == "refund") {
				effMinor, ok := e.EffectiveMinorIn("CNY")
				if !ok {
					return NewError(CodeCurrencyMixed, false, fmt.Sprintf("账期包含非 CNY 币种 %s，禁止隐式混币种合计", e.Currency))
				}
				delta := effMinor
				if e.Direction == "refund" {
					delta = -delta
				}
				if mtdExp, err = checkedAddInt64(mtdExp, delta); err != nil {
					return err
				}
				snap.MtdConfirmedCount++
				if e.BusinessDate == snap.Period {
					if dayExp, err = checkedAddInt64(dayExp, delta); err != nil {
						return err
					}
					snap.ConfirmedCount++
					snap.Refs = append(snap.Refs, e.EntryID)
				}
			} else if e.Status == "confirmed" && e.Direction == "income" && e.BusinessDate == snap.Period {
				effMinor, ok := e.EffectiveMinorIn("CNY")
				if !ok {
					return NewError(CodeCurrencyMixed, false, fmt.Sprintf("账期包含非 CNY 币种 %s，禁止隐式混币种合计", e.Currency))
				}
				if dayInc, err = checkedAddInt64(dayInc, effMinor); err != nil {
					return err
				}
				snap.Refs = append(snap.Refs, e.EntryID)
			}

			if e.BusinessDate == snap.Period {
				if e.Status == "pending" {
					snap.PendingCount++
					if pendCurrency == "" {
						pendCurrency = e.Currency
					} else if pendCurrency != e.Currency {
						pendMixed = true
					}
					if !pendMixed {
						if pendAmt, err = checkedAddInt64(pendAmt, e.AmountMinor); err != nil {
							return err
						}
					}
				}
				rowCopy := e
				if !includeSensitive {
					rowCopy.Note = nil
				}
				dayEntries = append(dayEntries, rowCopy)
			}
		}

		snap.Entries = dayEntries
		if len(snap.Coverage.MissingRanges) > 0 {
			snap.Status = model.StatePartial
			first := snap.Coverage.MissingRanges[0]
			snap.Warnings = append(snap.Warnings, fmt.Sprintf("来源覆盖有缺口：%s 至 %s，统计仅包含已覆盖部分", first.From, first.To))
		}
		if snap.Coverage.CoveredDays > 0 || snap.ConfirmedCount > 0 || snap.MtdConfirmedCount > 0 {
			snap.ConfirmedExpense = &dayExp
			snap.ConfirmedIncome = &dayInc
			snap.MtdExpense = &mtdExp
		}
		if !pendMixed {
			snap.PendingAmount = &pendAmt
		} else {
			snap.Warnings = append(snap.Warnings, "当日待确认账目包含多种币种，不合计待确认金额")
		}

		var openReview int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM review_queue WHERE status IN ('pending','approved')`).Scan(&openReview); err == nil {
			snap.PendingReviewCount = openReview
		}
		return nil
	})
}

func (a *App) buildMonthlyReviewReport(ctx context.Context, snap *ReportSnapshot, includeSensitive bool, reportingCurrency string) error {
	if reportingCurrency != "" {
		return a.buildMonthlyReviewReportWithCurrency(ctx, snap, includeSensitive, reportingCurrency)
	}
	return a.buildMonthlyReviewReportLegacy(ctx, snap, includeSensitive)
}

func (a *App) buildMonthlyReviewReportLegacy(ctx context.Context, snap *ReportSnapshot, includeSensitive bool) error {
	monthStart, err := time.ParseInLocation("2006-01", snap.Period, model.Shanghai)
	if err != nil {
		return err
	}
	monthEnd := monthStart.AddDate(0, 1, -1)
	asOfDay := dayStartShanghai(snap.AsOf)
	effectiveEnd := monthEnd
	if asOfDay.Before(effectiveEnd) {
		effectiveEnd = asOfDay
	}

	snap.Currency = "CNY"
	snap.DataScope = fmt.Sprintf("report=monthly_review; period=%s; window=%s..%s; confirmed_only; currency=CNY", snap.Period, monthStart.Format(time.DateOnly), monthEnd.Format(time.DateOnly))

	return a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		sources, err := loadSourcesTx(ctx, tx)
		if err != nil {
			return err
		}
		if len(sources) == 0 {
			snap.Status = model.StateEmpty
			snap.Categories = []ReportCategoryTotal{}
			snap.TopMerchants = []ReportMerchantTotal{}
			snap.Warnings = append(snap.Warnings, "尚未接入任何账单来源，无法生成月度复盘（未知 ≠ 0）")
			return nil
		}

		if monthStart.After(asOfDay) {
			snap.Status = model.StatePartial
			snap.Categories = []ReportCategoryTotal{}
			snap.TopMerchants = []ReportMerchantTotal{}
			snap.Coverage = computeCoverage(sources, monthStart, monthEnd)
			snap.Warnings = append(snap.Warnings, fmt.Sprintf("账期 %s 尚未开始，暂无已发生数据", snap.Period))
			return nil
		}

		snap.Coverage = computeCoverage(sources, monthStart, effectiveEnd)
		entries, err := a.loadEntriesWindowTx(ctx, tx, monthStart.Format(time.DateOnly), effectiveEnd.Format(time.DateOnly))
		if err != nil {
			return err
		}

		var expNet, incTotal, pendAmt int64
		pendCurrency := ""
		pendMixed := false
		catMap := map[string]*ReportCategoryTotal{}
		merchMap := map[string]*ReportMerchantTotal{}

		for _, e := range entries {
			if occurredAfterAsOf(e.OccurredAt, snap.AsOf) {
				continue
			}
			switch e.Status {
			case "confirmed":
				effMinor, effOK := e.EffectiveMinorIn("CNY")
				if !effOK && (e.Direction == "expense" || e.Direction == "refund" || e.Direction == "income") {
					return NewError(CodeCurrencyMixed, false, fmt.Sprintf("月度账期 %s 包含非 CNY 币种 %s，禁止隐式混币种合计", snap.Period, e.Currency))
				}
				if e.Direction == "expense" || e.Direction == "refund" {
					delta := effMinor
					if e.Direction == "refund" {
						delta = -delta
					}
					if expNet, err = checkedAddInt64(expNet, delta); err != nil {
						return err
					}
					snap.ConfirmedCount++
					snap.Refs = append(snap.Refs, e.EntryID)

					catKey := "uncategorized"
					if e.CategoryID != nil && *e.CategoryID != "" {
						catKey = *e.CategoryID
					}
					ct := catMap[catKey]
					if ct == nil {
						ct = &ReportCategoryTotal{CategoryID: catKey, Currency: "CNY"}
						catMap[catKey] = ct
					}
					if ct.AmountMinor, err = checkedAddInt64(ct.AmountMinor, delta); err != nil {
						return err
					}
					ct.EntryCount++

					mKey := "未知商户"
					if e.MerchantName != nil && strings.TrimSpace(*e.MerchantName) != "" {
						mKey = strings.TrimSpace(*e.MerchantName)
					}
					mt := merchMap[mKey]
					if mt == nil {
						mt = &ReportMerchantTotal{MerchantName: mKey, Currency: "CNY"}
						merchMap[mKey] = mt
					}
					if mt.AmountMinor, err = checkedAddInt64(mt.AmountMinor, delta); err != nil {
						return err
					}
					mt.EntryCount++
				} else if e.Direction == "income" {
					if incTotal, err = checkedAddInt64(incTotal, effMinor); err != nil {
						return err
					}
					snap.Refs = append(snap.Refs, e.EntryID)
				}
			case "pending":
				snap.PendingCount++
				if pendCurrency == "" {
					pendCurrency = e.Currency
				} else if pendCurrency != e.Currency {
					pendMixed = true
				}
				if !pendMixed {
					if pendAmt, err = checkedAddInt64(pendAmt, e.AmountMinor); err != nil {
						return err
					}
				}
			}
		}

		cats := make([]ReportCategoryTotal, 0, len(catMap))
		for _, v := range catMap {
			cats = append(cats, *v)
		}
		sort.Slice(cats, func(i, j int) bool {
			if cats[i].AmountMinor != cats[j].AmountMinor {
				return cats[i].AmountMinor > cats[j].AmountMinor
			}
			return cats[i].CategoryID < cats[j].CategoryID
		})
		snap.Categories = cats

		merchs := make([]ReportMerchantTotal, 0, len(merchMap))
		for _, v := range merchMap {
			merchs = append(merchs, *v)
		}
		sort.Slice(merchs, func(i, j int) bool {
			if merchs[i].AmountMinor != merchs[j].AmountMinor {
				return merchs[i].AmountMinor > merchs[j].AmountMinor
			}
			return merchs[i].MerchantName < merchs[j].MerchantName
		})
		if len(merchs) > 10 {
			merchs = merchs[:10]
		}
		snap.TopMerchants = merchs

		if len(snap.Coverage.MissingRanges) > 0 {
			snap.Status = model.StatePartial
			first := snap.Coverage.MissingRanges[0]
			snap.Warnings = append(snap.Warnings, fmt.Sprintf("来源覆盖有缺口：%s 至 %s，未覆盖日未补 0", first.From, first.To))
		}
		if effectiveEnd.Before(monthEnd) {
			snap.Warnings = append(snap.Warnings, fmt.Sprintf("本月尚未结束，统计截至 %s", effectiveEnd.Format(time.DateOnly)))
		}
		if snap.Coverage.CoveredDays > 0 || snap.ConfirmedCount > 0 {
			snap.ConfirmedExpense = &expNet
			snap.ConfirmedIncome = &incTotal
		}
		if !pendMixed {
			snap.PendingAmount = &pendAmt
		} else {
			snap.Warnings = append(snap.Warnings, "待确认账目包含多种币种，不合计待确认金额")
		}
		if !includeSensitive {
			snap.Entries = nil
		}
		return nil
	})
}

type reportConversionItem struct {
	entry       EntrySnapshot
	amountMinor int64
	kind        string
	mtd         bool
	day         bool
}

func (a *App) convertReportItems(ctx context.Context, snap *ReportSnapshot, items []reportConversionItem, reportingCurrency string) (map[string]int64, bool, error) {
	inputs := make([]model.FXConversionInput, 0, len(items))
	for _, item := range items {
		in := model.FXConversionInput{Ref: item.entry.EntryID, AmountMinor: item.amountMinor, Currency: item.entry.Currency, BusinessDate: item.entry.BusinessDate}
		// An active settlement in the reporting currency is authoritative (no re-conversion).
		if eff, ok := item.entry.EffectiveMinorIn(reportingCurrency); ok && item.entry.Currency != reportingCurrency {
			sign := int64(1)
			if item.amountMinor < 0 {
				sign = -1
			}
			in.AmountMinor, in.Currency, in.BusinessDate = sign*eff, reportingCurrency, ""
		}
		inputs = append(inputs, in)
	}
	conversion, err := a.ConvertAmounts(ctx, FXConvertRequest{
		AsOf:              snap.AsOf.Format(time.RFC3339Nano),
		ConversionAsOf:    snap.AsOf.Format(time.RFC3339Nano),
		ReportingCurrency: reportingCurrency,
		Items:             inputs,
	})
	if err != nil {
		return nil, false, err
	}
	for _, ref := range conversion.Refs {
		if !containsString(snap.Refs, ref) {
			snap.Refs = append(snap.Refs, ref)
		}
	}
	snap.Warnings = appendUniqueStrings(snap.Warnings, conversion.Warnings...)
	if conversion.UnconvertedCount > 0 {
		snap.Status = model.StatePartial
	}
	values := make(map[string]int64, conversion.ConvertedCount)
	for _, item := range conversion.Items {
		if item.TargetMinor != nil {
			values[item.Ref] = *item.TargetMinor
		}
	}
	return values, conversion.UnconvertedCount > 0, nil
}

func appendUniqueStrings(dst []string, values ...string) []string {
	for _, value := range values {
		if !containsString(dst, value) {
			dst = append(dst, value)
		}
	}
	return dst
}

func containsString(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func (a *App) buildDailyCheckReportWithCurrency(ctx context.Context, snap *ReportSnapshot, includeSensitive bool, reportingCurrency string) error {
	day, err := time.ParseInLocation(time.DateOnly, snap.Period, model.Shanghai)
	if err != nil {
		return err
	}
	monthStart := time.Date(day.Year(), day.Month(), 1, 0, 0, 0, 0, model.Shanghai)
	monthStartStr := monthStart.Format(time.DateOnly)
	snap.Currency = reportingCurrency
	snap.DataScope = fmt.Sprintf("report=daily_check; period=%s; mtd=%s..%s; confirmed_only; currency=%s", snap.Period, monthStartStr, snap.Period, reportingCurrency)

	var entries []EntrySnapshot
	var sources []model.Source
	var pendAmt int64
	var pendCurrency string
	var pendMixed bool
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		sources, err = loadSourcesTx(ctx, tx)
		if err != nil {
			return err
		}
		if len(sources) == 0 {
			snap.Status = model.StateEmpty
			snap.Entries = []EntrySnapshot{}
			snap.Warnings = append(snap.Warnings, "尚未接入任何账单来源，无法确认当日支出（未知 ≠ 0）")
			return nil
		}
		snap.Coverage = computeCoverage(sources, monthStart, day)
		if day.After(dayStartShanghai(snap.AsOf)) {
			snap.Status = model.StatePartial
			snap.Entries = []EntrySnapshot{}
			snap.Warnings = append(snap.Warnings, fmt.Sprintf("查询日期 %s 晚于当前时刻，不纳入已发生统计", snap.Period))
			return nil
		}
		entries, err = a.loadEntriesWindowTx(ctx, tx, monthStartStr, snap.Period)
		if err != nil {
			return err
		}
		for _, entry := range entries {
			if occurredAfterAsOf(entry.OccurredAt, snap.AsOf) {
				continue
			}
			if entry.BusinessDate == snap.Period && entry.Status == "pending" {
				snap.PendingCount++
				if pendCurrency == "" {
					pendCurrency = entry.Currency
				} else if pendCurrency != entry.Currency {
					pendMixed = true
				}
				if !pendMixed {
					pendAmt, err = checkedAddInt64(pendAmt, entry.AmountMinor)
					if err != nil {
						return err
					}
				}
			}
			if entry.BusinessDate == snap.Period {
				rowCopy := entry
				if !includeSensitive {
					rowCopy.Note = nil
				}
				if snap.Entries == nil {
					snap.Entries = []EntrySnapshot{}
				}
				snap.Entries = append(snap.Entries, rowCopy)
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	if snap.Status == model.StateEmpty || len(sources) == 0 || day.After(dayStartShanghai(snap.AsOf)) {
		return nil
	}

	items := make([]reportConversionItem, 0)
	for _, entry := range entries {
		if entry.Status != "confirmed" || occurredAfterAsOf(entry.OccurredAt, snap.AsOf) {
			continue
		}
		switch entry.Direction {
		case "expense", "refund":
			delta := entry.AmountMinor
			if entry.Direction == "refund" {
				delta = -delta
			}
			items = append(items, reportConversionItem{entry: entry, amountMinor: delta, kind: "expense", mtd: true, day: entry.BusinessDate == snap.Period})
		case "income":
			if entry.BusinessDate == snap.Period {
				items = append(items, reportConversionItem{entry: entry, amountMinor: entry.AmountMinor, kind: "income", day: true})
			}
		}
	}
	values, conversionPartial, err := a.convertReportItems(ctx, snap, items, reportingCurrency)
	if err != nil {
		return err
	}
	var dayExp, dayInc, mtdExp int64
	convertedAny := false
	for _, item := range items {
		value, ok := values[item.entry.EntryID]
		if ok {
			convertedAny = true
			if item.mtd {
				mtdExp, err = checkedAddInt64(mtdExp, value)
				if err != nil {
					return err
				}
				snap.MtdConfirmedCount++
			}
			if item.kind == "expense" && item.day {
				dayExp, err = checkedAddInt64(dayExp, value)
				if err != nil {
					return err
				}
				snap.ConfirmedCount++
			}
			if item.kind == "income" && item.day {
				dayInc, err = checkedAddInt64(dayInc, value)
				if err != nil {
					return err
				}
				snap.ConfirmedCount++
			}
		}
		if item.day {
			snap.Refs = appendUniqueStrings(snap.Refs, item.entry.EntryID)
		}
	}
	if len(snap.Coverage.MissingRanges) > 0 {
		first := snap.Coverage.MissingRanges[0]
		snap.Warnings = append(snap.Warnings, fmt.Sprintf("来源覆盖有缺口：%s 至 %s，统计仅包含已覆盖部分", first.From, first.To))
	}
	if convertedAny || snap.Coverage.CoveredDays > 0 {
		snap.ConfirmedExpense = &dayExp
		snap.ConfirmedIncome = &dayInc
		snap.MtdExpense = &mtdExp
	}
	if !pendMixed && (pendCurrency == "" || pendCurrency == reportingCurrency) {
		snap.PendingAmount = &pendAmt
	} else if pendMixed {
		snap.Warnings = append(snap.Warnings, "当日待确认账目包含多种币种，不合计待确认金额")
	} else {
		snap.Warnings = append(snap.Warnings, fmt.Sprintf("当日待确认账目币种为 %s，未折算到 %s", pendCurrency, reportingCurrency))
	}
	if !conversionPartial {
		snap.Status = model.StateComplete
	}
	return nil
}

func (a *App) buildMonthlyReviewReportWithCurrency(ctx context.Context, snap *ReportSnapshot, includeSensitive bool, reportingCurrency string) error {
	monthStart, err := time.ParseInLocation("2006-01", snap.Period, model.Shanghai)
	if err != nil {
		return err
	}
	monthEnd := monthStart.AddDate(0, 1, -1)
	asOfDay := dayStartShanghai(snap.AsOf)
	effectiveEnd := monthEnd
	if asOfDay.Before(effectiveEnd) {
		effectiveEnd = asOfDay
	}
	snap.Currency = reportingCurrency
	snap.DataScope = fmt.Sprintf("report=monthly_review; period=%s; window=%s..%s; confirmed_only; currency=%s", snap.Period, monthStart.Format(time.DateOnly), monthEnd.Format(time.DateOnly), reportingCurrency)

	var entries []EntrySnapshot
	var sources []model.Source
	var pendAmt int64
	var pendCurrency string
	var pendMixed bool
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var err error
		sources, err = loadSourcesTx(ctx, tx)
		if err != nil {
			return err
		}
		if len(sources) == 0 {
			snap.Status = model.StateEmpty
			snap.Categories = []ReportCategoryTotal{}
			snap.TopMerchants = []ReportMerchantTotal{}
			snap.Warnings = append(snap.Warnings, "尚未接入任何账单来源，无法生成月度复盘（未知 ≠ 0）")
			return nil
		}
		if monthStart.After(asOfDay) {
			snap.Status = model.StatePartial
			snap.Categories = []ReportCategoryTotal{}
			snap.TopMerchants = []ReportMerchantTotal{}
			snap.Coverage = computeCoverage(sources, monthStart, monthEnd)
			snap.Warnings = append(snap.Warnings, fmt.Sprintf("账期 %s 尚未开始，暂无已发生数据", snap.Period))
			return nil
		}
		snap.Coverage = computeCoverage(sources, monthStart, effectiveEnd)
		entries, err = a.loadEntriesWindowTx(ctx, tx, monthStart.Format(time.DateOnly), effectiveEnd.Format(time.DateOnly))
		if err != nil {
			return err
		}
		for _, entry := range entries {
			if occurredAfterAsOf(entry.OccurredAt, snap.AsOf) {
				continue
			}
			if entry.Status == "pending" {
				snap.PendingCount++
				if pendCurrency == "" {
					pendCurrency = entry.Currency
				} else if pendCurrency != entry.Currency {
					pendMixed = true
				}
				if !pendMixed {
					pendAmt, err = checkedAddInt64(pendAmt, entry.AmountMinor)
					if err != nil {
						return err
					}
				}
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	if snap.Status == model.StateEmpty || len(sources) == 0 || monthStart.After(asOfDay) {
		return nil
	}

	items := make([]reportConversionItem, 0)
	for _, entry := range entries {
		if entry.Status != "confirmed" || occurredAfterAsOf(entry.OccurredAt, snap.AsOf) {
			continue
		}
		switch entry.Direction {
		case "expense", "refund":
			delta := entry.AmountMinor
			if entry.Direction == "refund" {
				delta = -delta
			}
			items = append(items, reportConversionItem{entry: entry, amountMinor: delta, kind: "expense"})
		case "income":
			items = append(items, reportConversionItem{entry: entry, amountMinor: entry.AmountMinor, kind: "income"})
		}
	}
	values, conversionPartial, err := a.convertReportItems(ctx, snap, items, reportingCurrency)
	if err != nil {
		return err
	}
	var expNet, incTotal int64
	catMap := map[string]*ReportCategoryTotal{}
	merchMap := map[string]*ReportMerchantTotal{}
	convertedAny := false
	for _, item := range items {
		snap.Refs = appendUniqueStrings(snap.Refs, item.entry.EntryID)
		value, ok := values[item.entry.EntryID]
		if !ok {
			continue
		}
		convertedAny = true
		if item.kind == "expense" {
			expNet, err = checkedAddInt64(expNet, value)
			if err != nil {
				return err
			}
			snap.ConfirmedCount++
			catKey := "uncategorized"
			if item.entry.CategoryID != nil && *item.entry.CategoryID != "" {
				catKey = *item.entry.CategoryID
			}
			ct := catMap[catKey]
			if ct == nil {
				ct = &ReportCategoryTotal{CategoryID: catKey, Currency: reportingCurrency}
				catMap[catKey] = ct
			}
			ct.AmountMinor, err = checkedAddInt64(ct.AmountMinor, value)
			if err != nil {
				return err
			}
			ct.EntryCount++
			merchantKey := "未知商户"
			if item.entry.MerchantName != nil && strings.TrimSpace(*item.entry.MerchantName) != "" {
				merchantKey = strings.TrimSpace(*item.entry.MerchantName)
			}
			mt := merchMap[merchantKey]
			if mt == nil {
				mt = &ReportMerchantTotal{MerchantName: merchantKey, Currency: reportingCurrency}
				merchMap[merchantKey] = mt
			}
			mt.AmountMinor, err = checkedAddInt64(mt.AmountMinor, value)
			if err != nil {
				return err
			}
			mt.EntryCount++
		} else if item.kind == "income" {
			incTotal, err = checkedAddInt64(incTotal, value)
			if err != nil {
				return err
			}
			snap.ConfirmedCount++
		}
	}
	cats := make([]ReportCategoryTotal, 0, len(catMap))
	for _, value := range catMap {
		cats = append(cats, *value)
	}
	sort.Slice(cats, func(i, j int) bool {
		if cats[i].AmountMinor != cats[j].AmountMinor {
			return cats[i].AmountMinor > cats[j].AmountMinor
		}
		return cats[i].CategoryID < cats[j].CategoryID
	})
	snap.Categories = cats
	merchants := make([]ReportMerchantTotal, 0, len(merchMap))
	for _, value := range merchMap {
		merchants = append(merchants, *value)
	}
	sort.Slice(merchants, func(i, j int) bool {
		if merchants[i].AmountMinor != merchants[j].AmountMinor {
			return merchants[i].AmountMinor > merchants[j].AmountMinor
		}
		return merchants[i].MerchantName < merchants[j].MerchantName
	})
	if len(merchants) > 10 {
		merchants = merchants[:10]
	}
	snap.TopMerchants = merchants
	if len(snap.Coverage.MissingRanges) > 0 {
		first := snap.Coverage.MissingRanges[0]
		snap.Warnings = append(snap.Warnings, fmt.Sprintf("来源覆盖有缺口：%s 至 %s，未覆盖日未补 0", first.From, first.To))
	}
	if effectiveEnd.Before(monthEnd) {
		snap.Warnings = append(snap.Warnings, fmt.Sprintf("本月尚未结束，统计截至 %s", effectiveEnd.Format(time.DateOnly)))
	}
	if convertedAny {
		snap.ConfirmedExpense = &expNet
		snap.ConfirmedIncome = &incTotal
	}
	if !pendMixed && (pendCurrency == "" || pendCurrency == reportingCurrency) {
		snap.PendingAmount = &pendAmt
	} else if pendMixed {
		snap.Warnings = append(snap.Warnings, "待确认账目包含多种币种，不合计待确认金额")
	} else {
		snap.Warnings = append(snap.Warnings, fmt.Sprintf("待确认账目币种为 %s，未折算到 %s", pendCurrency, reportingCurrency))
	}
	if includeSensitive {
		snap.Entries = entries
	}
	if !conversionPartial {
		snap.Status = model.StateComplete
	}
	return nil
}
