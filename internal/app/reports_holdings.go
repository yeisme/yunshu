package app

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"

	"yunshu/internal/model"
)

func (a *App) buildSubscriptionReport(ctx context.Context, snap *ReportSnapshot) error {
	snap.Formula = "subs-v1"
	snap.DataScope = fmt.Sprintf("report=subscription; period=%s", snap.Period)

	res, err := a.QuerySubscriptions(ctx, SubscriptionQuery{PageSize: MaxPageSize})
	if err != nil {
		return err
	}
	snap.Coverage = res.Coverage
	snap.Subscriptions = res.Items
	if res.Total == 0 {
		snap.Status = model.StateEmpty
		snap.Warnings = append(snap.Warnings, "暂无订阅记录（未知 ≠ 0）")
		return nil
	}

	var activeTotal int64
	activeKnown := 0
	currency := ""
	mixedCurrency := false
	for _, sub := range res.Items {
		snap.Refs = append(snap.Refs, sub.SubscriptionID)
		if sub.LifecycleStatus == "active" || sub.LifecycleStatus == "trial" {
			if sub.PriceMinor == nil {
				snap.UnknownPriceSubCnt++
				continue
			}
			if currency == "" {
				currency = sub.Currency
			} else if currency != sub.Currency {
				mixedCurrency = true
			}
			if !mixedCurrency {
				if activeTotal, err = checkedAddInt64(activeTotal, *sub.PriceMinor); err != nil {
					return err
				}
			}
			activeKnown++
		}
	}
	if mixedCurrency {
		snap.Status = model.StatePartial
		snap.Warnings = append(snap.Warnings, "活跃订阅包含多种币种，未跨币种合计")
	} else if activeKnown > 0 {
		snap.Currency = currency
		snap.ActiveSubTotal = &activeTotal
	}
	if snap.UnknownPriceSubCnt > 0 {
		snap.Status = model.StatePartial
		snap.Warnings = append(snap.Warnings, fmt.Sprintf("有 %d 条活跃/试用订阅价格未知，未按 0 计入合计", snap.UnknownPriceSubCnt))
	}
	return nil
}

func (a *App) buildAnomalyReport(ctx context.Context, snap *ReportSnapshot) error {
	snap.Formula = "review-v1"
	snap.DataScope = fmt.Sprintf("report=anomaly; period=%s", snap.Period)

	return a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		sources, err := loadSourcesTx(ctx, tx)
		if err != nil {
			return err
		}
		snap.Coverage = computeCoverage(sources, earliestCoverageStart(sources, snap.AsOf), dayStartShanghai(snap.AsOf))

		rows, err := tx.QueryContext(ctx, `
			SELECT case_id, kind, severity, status, resource_refs, dedupe_key, detected_at, revision
			FROM event_cases
			ORDER BY detected_at DESC, case_id DESC`)
		if err != nil {
			return err
		}
		defer rows.Close()

		cases := []model.EventCase{}
		for rows.Next() {
			var c model.EventCase
			var refsRaw string
			if err := rows.Scan(&c.CaseID, &c.Kind, &c.Severity, &c.Status, &refsRaw, &c.DedupeKey, &c.DetectedAt, &c.Revision); err != nil {
				return err
			}
			if err := json.Unmarshal([]byte(refsRaw), &c.ResourceRefs); err != nil {
				return err
			}
			if c.ResourceRefs == nil {
				c.ResourceRefs = []string{}
			}
			cases = append(cases, c)
			snap.Refs = append(snap.Refs, c.CaseID)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		snap.Anomalies = cases

		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM review_queue WHERE status IN ('pending','approved')`).Scan(&snap.PendingReviewCount); err != nil {
			return err
		}
		if len(cases) == 0 && snap.PendingReviewCount == 0 {
			snap.Status = model.StateEmpty
			return nil
		}
		if len(snap.Coverage.MissingRanges) > 0 {
			snap.Status = model.StatePartial
			snap.Warnings = append(snap.Warnings, "部分来源存在覆盖缺口，异常扫描仅反映已覆盖数据")
		}
		return nil
	})
}

func (a *App) buildInvestmentReport(ctx context.Context, snap *ReportSnapshot) error {
	snap.Formula = "balance-v1"
	snap.DataScope = fmt.Sprintf("report=investment; period=%s; read_only", snap.Period)

	return a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		sources, err := loadSourcesTx(ctx, tx)
		if err != nil {
			return err
		}
		snap.Coverage = computeCoverage(sources, earliestCoverageStart(sources, snap.AsOf), dayStartShanghai(snap.AsOf))

		rows, err := tx.QueryContext(ctx, `
			SELECT asset_id, asset_type, account_id, asset_class, quantity_decimal,
			       market_value_minor, currency, valuation_status, valuation_at, valuation_source_id
			FROM assets
			WHERE asset_type = 'security'
			ORDER BY asset_id ASC`)
		if err != nil {
			return err
		}
		defer rows.Close()

		assets := []model.Asset{}
		var total int64
		observedCount := 0
		staleOrMissing := 0
		currency := ""
		mixed := false

		for rows.Next() {
			var ast model.Asset
			var cls, qty, valAt, valSrc sql.NullString
			var mv sql.NullInt64
			if err := rows.Scan(&ast.AssetID, &ast.AssetType, &ast.AccountID, &cls, &qty, &mv, &ast.Currency, &ast.ValuationStatus, &valAt, &valSrc); err != nil {
				return err
			}
			if cls.Valid {
				v := cls.String
				ast.AssetClass = &v
			}
			if qty.Valid {
				v := qty.String
				ast.QuantityDecimal = &v
			}
			if mv.Valid {
				v := mv.Int64
				ast.MarketValueMinor = &v
			}
			if valAt.Valid {
				v := valAt.String
				ast.ValuationAt = &v
			}
			if valSrc.Valid {
				v := valSrc.String
				ast.ValuationSourceID = &v
			}
			assets = append(assets, ast)
			snap.Refs = append(snap.Refs, ast.AssetID)

			if ast.ValuationStatus != "observed" || ast.MarketValueMinor == nil {
				staleOrMissing++
				continue
			}
			if currency == "" {
				currency = ast.Currency
			} else if currency != ast.Currency {
				mixed = true
			}
			if !mixed {
				if total, err = checkedAddInt64(total, *ast.MarketValueMinor); err != nil {
					return err
				}
			}
			observedCount++
		}
		if err := rows.Err(); err != nil {
			return err
		}

		snap.SecurityAssets = assets
		if len(assets) == 0 {
			snap.Status = model.StateEmpty
			snap.Warnings = append(snap.Warnings, "尚未配置证券持仓数据源，估值未知（不按 0 展示）")
			return nil
		}
		if mixed {
			snap.Status = model.StatePartial
			snap.Warnings = append(snap.Warnings, "持仓包含多种币种且无汇率快照，不跨币种合计")
		} else if observedCount > 0 {
			snap.Currency = currency
			snap.SecurityMarketTotal = &total
		}
		if staleOrMissing > 0 {
			snap.Status = model.StatePartial
			snap.Warnings = append(snap.Warnings, fmt.Sprintf("有 %d 项证券持仓估值过期或缺失，未按 0 计入", staleOrMissing))
		}
		return nil
	})
}
