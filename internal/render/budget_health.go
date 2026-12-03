package render

import (
	"context"
	"database/sql"
	"fmt"
	"math/big"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

type budgetHealthRow struct {
	categoryID     string
	name           string
	limitMinor     int64
	spentMinor     int64
	remainingMinor int64
	warnPct        int
	usageBp        int
	overall        bool
}

type budgetHealthData struct {
	rows     []budgetHealthRow
	warnings []string
}

func (d budgetHealthData) metrics() map[string]any {
	over, warning := 0, 0
	for _, r := range d.rows {
		switch {
		case r.remainingMinor < 0:
			over++
		case r.usageBp >= r.warnPct*100:
			warning++
		}
	}
	return map[string]any{"budget_count": len(d.rows), "over_budget_count": over, "warning_count": warning, "currency": "CNY"}
}

func (s *Service) buildBudgetHealth(ctx context.Context, req RenderRequest, asOf time.Time) (budgetHealthData, error) {
	var d budgetHealthData
	if s.store == nil {
		return d, fmt.Errorf("%w: budget_health requires render.WithStore", ErrInvalidRenderRequest)
	}
	from, to, _, err := periodBounds(req.Period)
	if err != nil {
		return d, err
	}
	err = s.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		var exists bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='category_budgets')`).Scan(&exists); err != nil || !exists {
			return err
		}
		// Even a disabled specific month overrides the recurring default for its scope.
		rows, err := tx.QueryContext(ctx, `
            SELECT b.scope='overall', b.category_id, COALESCE(c.name,b.category_id), b.limit_minor, b.warn_pct
            FROM category_budgets b LEFT JOIN category c ON c.category_id=b.category_id
            WHERE b.enabled=1 AND (b.month=? OR (b.month='default' AND NOT EXISTS (
                SELECT 1 FROM category_budgets m WHERE m.scope=b.scope AND m.category_id=b.category_id AND m.month=?)))
            ORDER BY b.scope DESC,b.category_id`, req.Period, req.Period)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var r budgetHealthRow
			if err := rows.Scan(&r.overall, &r.categoryID, &r.name, &r.limitMinor, &r.warnPct); err != nil {
				return err
			}
			d.rows = append(d.rows, r)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if len(d.rows) == 0 {
			return nil
		}
		var total big.Int
		byCategory := map[string]*big.Int{}
		estimates := 0
		err = app.VisitConfirmedCashflowsTx(ctx, tx, from, to, asOf, true, func(e app.ConfirmedCashflow) error {
			minor := e.AmountMinor
			if e.Direction == "refund" {
				minor = -minor
			}
			if e.Estimated {
				estimates++
			}
			signed := big.NewInt(minor)
			total.Add(&total, signed)
			if byCategory[e.CategoryID] == nil {
				byCategory[e.CategoryID] = new(big.Int)
			}
			byCategory[e.CategoryID].Add(byCategory[e.CategoryID], signed)
			return nil
		})
		if err != nil {
			return err
		}
		for i := range d.rows {
			r := &d.rows[i]
			spent := byCategory[r.categoryID]
			if r.overall {
				spent = &total
				r.name = "月度总预算"
			}
			if spent == nil {
				spent = new(big.Int)
			}
			remaining := new(big.Int).Sub(big.NewInt(r.limitMinor), spent)
			usage := new(big.Int).Mul(spent, big.NewInt(10000))
			usage.Quo(usage, big.NewInt(r.limitMinor))
			if !spent.IsInt64() || !remaining.IsInt64() || !usage.IsInt64() {
				return app.NewError(model.CodeAmountOverflow, false, "预算金额或比例超出范围")
			}
			r.spentMinor, r.remainingMinor, r.usageBp = spent.Int64(), remaining.Int64(), int(usage.Int64())
		}
		if estimates > 0 {
			d.warnings = append(d.warnings, fmt.Sprintf("%d 笔支出按默认汇率估算", estimates))
		}
		return nil
	})
	return d, err
}

func renderBudgetHealthSVG(d budgetHealthData, req RenderRequest, p Palette, asOf, scope string) ([]byte, int) {
	const pad = 40.0
	w := float64(req.Width) - 2*pad
	cardHeight := float64(60 + 64*len(d.rows))
	if len(d.rows) == 0 {
		cardHeight = 190
	}
	height := int(136 + cardHeight + 82)
	c := newSVGCanvas(req.Width, height, p)
	y := c.header("月度预算健康度", "对照本月预算与已确认净支出", req.Period, asOf)
	if len(d.rows) == 0 {
		c.emptyStateCard(pad, y, w, cardHeight, "本月尚未配置预算", "设置月度总预算或分类预算后，可在此查看已用金额与剩余额度。")
	} else {
		c.card(pad, y, w, cardHeight)
		c.text(pad+22, y+32, "预算执行情况", 16, "700", p.Ink, "start", false)
		for i, r := range d.rows {
			name := r.name
			if req.RedactSensitive && !r.overall {
				name = fmt.Sprintf("分类 #%d", i+1)
			}
			color := p.Emerald
			status := "剩余 " + formatMinor(r.remainingMinor, "CNY")
			if r.spentMinor > r.limitMinor {
				color = p.Rose
				status = "超支 " + formatMinor(-r.remainingMinor, "CNY")
			} else if r.usageBp >= r.warnPct*100 {
				color = p.Amber
				status = "接近上限 · " + status
			}
			ratio := float64(r.usageBp) / 10000
			rowY := y + 50 + float64(i)*64
			c.horizontalBarRow(pad+22, rowY, w-44, truncateRunes(name, 12), status, ratio, color)
			c.text(pad+22, rowY+52, "已用 "+formatMinor(r.spentMinor, "CNY")+" / 预算 "+formatMinor(r.limitMinor, "CNY"), 12, "500", p.Muted, "start", true)
		}
	}
	c.footer(y+cardHeight+20, scope, d.warnings)
	return c.finish(), height
}
