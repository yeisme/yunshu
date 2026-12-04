package app

import (
	"context"
	"database/sql"
	"fmt"
	"math"
	"math/big"
	"sort"
	"strings"
	"time"

	"yunshu/internal/ledger"
	"yunshu/internal/model"
	"yunshu/internal/planning"
	"yunshu/internal/store"
)

type AnnualMonthPoint struct {
	Month         string `json:"month"`
	IncomeMinor   int64  `json:"income_minor"`
	ExpenseMinor  int64  `json:"expense_minor"`
	NetMinor      int64  `json:"net_minor"`
	SavingsRateBp int    `json:"savings_rate_bp"`
}

type AnnualCategoryRank struct {
	CategoryID   string `json:"category_id"`
	CategoryName string `json:"category_name"`
	ExpenseMinor int64  `json:"expense_minor"`
	ShareBp      int    `json:"share_bp"`
	EntryCount   int    `json:"entry_count"`
}

type AnnualMerchantRank struct {
	Merchant     string `json:"merchant"`
	ExpenseMinor int64  `json:"expense_minor"`
	EntryCount   int    `json:"entry_count"`
}

type AnnualVentureSummary struct {
	VentureCount           int    `json:"venture_count"`
	TotalRevenueMinor      int64  `json:"total_revenue_minor"`
	TotalCostMinor         int64  `json:"total_cost_minor"`
	TotalNetMinor          int64  `json:"total_net_minor"`
	TopVentureName         string `json:"top_venture_name"`
	TopVentureRevenueMinor int64  `json:"top_venture_revenue_minor"`
}

// AnnualReviewReport combines calendar-year CNY cash flows with net worth as of AsOf.
type AnnualReviewReport struct {
	Year                      int                  `json:"year"`
	AsOf                      string               `json:"as_of"`
	TotalIncomeMinor          int64                `json:"total_income_minor"`
	TotalExpenseMinor         int64                `json:"total_expense_minor"`
	ReimbursedMinor           int64                `json:"reimbursed_minor"`
	NetExpenseAfterReimbMinor int64                `json:"net_expense_after_reimb_minor"`
	SideVentureTaxRateBp      int                  `json:"side_venture_tax_rate_bp"`
	EstimatedSideTaxMinor     int64                `json:"estimated_side_tax_minor"`
	NetSavingsMinor           int64                `json:"net_savings_minor"`
	SavingsRateBp             int                  `json:"savings_rate_bp"`
	ActiveMonths              int                  `json:"active_months"`
	EstimatedFXCount          int                  `json:"estimated_fx_count"`
	NetWorthMinor             int64                `json:"net_worth_minor"`
	AchievedGoals             []string             `json:"achieved_goals"`
	MonthlySeries             []AnnualMonthPoint   `json:"monthly_series"`
	TopCategories             []AnnualCategoryRank `json:"top_categories"`
	TopMerchants              []AnnualMerchantRank `json:"top_merchants"`
	Ventures                  AnnualVentureSummary `json:"ventures"`
	Markdown                  string               `json:"markdown"`
}

type annualLedger struct {
	months     [12]bool
	categories map[string]AnnualCategoryRank
	merchants  map[string]AnnualMerchantRank
	report     AnnualReviewReport
}

func newAnnualLedger(year int) (*annualLedger, error) {
	if year < 1 || year > 9999 {
		return nil, NewError(CodeInvalidArgument, false, "年份必须在 1 至 9999 之间")
	}
	r := AnnualReviewReport{
		Year: year, MonthlySeries: make([]AnnualMonthPoint, 12),
		TopCategories: []AnnualCategoryRank{}, TopMerchants: []AnnualMerchantRank{}, AchievedGoals: []string{},
	}
	for i := range r.MonthlySeries {
		r.MonthlySeries[i].Month = fmt.Sprintf("%04d-%02d", year, i+1)
	}
	return &annualLedger{report: r, categories: make(map[string]AnnualCategoryRank), merchants: make(map[string]AnnualMerchantRank)}, nil
}

func (l *annualLedger) add(month int, direction, categoryID, categoryName, merchant string, amountMinor int64) error {
	if month < 1 || month > 12 {
		return NewError(CodeInvalidArgument, false, "流水业务日期无效")
	}
	l.months[month-1] = true
	p := &l.report.MonthlySeries[month-1]
	var err error
	if direction == "income" {
		p.IncomeMinor, err = checkedAddInt64(p.IncomeMinor, amountMinor)
		return err
	}
	if direction == "refund" {
		amountMinor = -amountMinor
	}
	p.ExpenseMinor, err = checkedAddInt64(p.ExpenseMinor, amountMinor)
	if err != nil {
		return err
	}
	cat := l.categories[categoryID]
	cat.CategoryID, cat.CategoryName = categoryID, categoryName
	cat.ExpenseMinor, err = checkedAddInt64(cat.ExpenseMinor, amountMinor)
	if err != nil {
		return err
	}
	cat.EntryCount++
	l.categories[categoryID] = cat
	if merchant = strings.TrimSpace(merchant); merchant != "" {
		rank := l.merchants[merchant]
		rank.Merchant = merchant
		rank.ExpenseMinor, err = checkedAddInt64(rank.ExpenseMinor, amountMinor)
		if err != nil {
			return err
		}
		rank.EntryCount++
		l.merchants[merchant] = rank
	}
	return nil
}

func annualBasisPoints(num, den int64) (int, error) {
	if den <= 0 {
		return 0, nil
	}
	bp := new(big.Int).Mul(big.NewInt(num), big.NewInt(10000))
	bp.Quo(bp, big.NewInt(den))
	if !bp.IsInt64() || bp.Int64() > math.MaxInt || bp.Int64() < math.MinInt {
		return 0, NewError(model.CodeAmountOverflow, false, "比率超出整数范围")
	}
	return int(bp.Int64()), nil
}

func annualSavings(incomeMinor, expenseMinor int64) (int64, int, error) {
	if expenseMinor == math.MinInt64 {
		return 0, 0, NewError(model.CodeAmountOverflow, false, "净结余超出 int64 范围")
	}
	net, err := checkedAddInt64(incomeMinor, -expenseMinor)
	if err != nil {
		return 0, 0, err
	}
	bp, err := annualBasisPoints(net, incomeMinor)
	return net, bp, err
}

func (l *annualLedger) finish() error {
	r := &l.report
	var err error
	for i := range r.MonthlySeries {
		p := &r.MonthlySeries[i]
		if l.months[i] {
			r.ActiveMonths++
		}
		p.NetMinor, p.SavingsRateBp, err = annualSavings(p.IncomeMinor, p.ExpenseMinor)
		if err != nil {
			return err
		}
		r.TotalIncomeMinor, err = checkedAddInt64(r.TotalIncomeMinor, p.IncomeMinor)
		if err != nil {
			return err
		}
		r.TotalExpenseMinor, err = checkedAddInt64(r.TotalExpenseMinor, p.ExpenseMinor)
		if err != nil {
			return err
		}
	}
	if r.TotalExpenseMinor > r.ReimbursedMinor {
		r.NetExpenseAfterReimbMinor = r.TotalExpenseMinor - r.ReimbursedMinor
	}
	r.NetSavingsMinor, r.SavingsRateBp, err = annualSavings(r.TotalIncomeMinor, r.TotalExpenseMinor)
	if err != nil {
		return err
	}
	for _, cat := range l.categories {
		if cat.ExpenseMinor > 0 {
			r.TopCategories = append(r.TopCategories, cat)
		}
	}
	sort.Slice(r.TopCategories, func(i, j int) bool {
		a, b := r.TopCategories[i], r.TopCategories[j]
		if a.ExpenseMinor != b.ExpenseMinor {
			return a.ExpenseMinor > b.ExpenseMinor
		}
		return a.CategoryID < b.CategoryID
	})
	r.TopCategories = r.TopCategories[:min(10, len(r.TopCategories))]
	for i := range r.TopCategories {
		c := &r.TopCategories[i]
		c.ShareBp, err = annualBasisPoints(c.ExpenseMinor, r.TotalExpenseMinor)
		if err != nil {
			return err
		}
	}
	for _, m := range l.merchants {
		if m.ExpenseMinor > 0 {
			r.TopMerchants = append(r.TopMerchants, m)
		}
	}
	sort.Slice(r.TopMerchants, func(i, j int) bool {
		a, b := r.TopMerchants[i], r.TopMerchants[j]
		if a.ExpenseMinor != b.ExpenseMinor {
			return a.ExpenseMinor > b.ExpenseMinor
		}
		return a.Merchant < b.Merchant
	})
	r.TopMerchants = r.TopMerchants[:min(10, len(r.TopMerchants))]
	return nil
}

// BuildAnnualReview reads confirmed cash flows using each entry's Shanghai business date.
func (a *App) BuildAnnualReview(ctx context.Context, year int) (AnnualReviewReport, error) {
	l, err := newAnnualLedger(year)
	if err != nil {
		return AnnualReviewReport{}, err
	}
	if err = a.requireStore(); err != nil {
		return AnnualReviewReport{}, err
	}
	st, ok := a.store.(*store.Store)
	if !ok {
		return AnnualReviewReport{}, NewError(CodeStorageUnavailable, true, "事业汇总需要本地 SQLite 账本")
	}
	start, end := fmt.Sprintf("%04d-01-01", year), fmt.Sprintf("%04d-12-31", year)
	asOf := a.now().In(model.Shanghai)
	err = a.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		err := VisitConfirmedCashflowsTx(ctx, tx, start, end, asOf, false, func(e ConfirmedCashflow) error {
			if e.Estimated {
				l.report.EstimatedFXCount++
			}
			return l.add(e.Month, e.Direction, e.CategoryID, e.CategoryName, e.Merchant, e.AmountMinor)
		})
		if err != nil {
			return err
		}
		l.report.ReimbursedMinor, err = annualReimbursedMinorTx(ctx, tx, start, end, asOf)
		if err != nil {
			return err
		}
		return l.loadGoals(ctx, tx, start, end)
	})
	if err != nil {
		return AnnualReviewReport{}, MapError(err)
	}
	if err = l.finish(); err != nil {
		return AnnualReviewReport{}, err
	}
	pnl, err := planning.NewVentureService(st).VenturePnLAll(start, end)
	if err != nil {
		return AnnualReviewReport{}, MapError(err)
	}
	if pnl.Currency != "CNY" {
		return AnnualReviewReport{}, NewError(CodeCurrencyMixed, false, "事业收支缺少人民币折算汇率")
	}
	r := &l.report
	r.Ventures = AnnualVentureSummary{
		VentureCount: pnl.VentureCount, TotalRevenueMinor: pnl.TotalRevenue,
		TotalCostMinor: pnl.TotalCost, TotalNetMinor: pnl.TotalNet,
	}
	if pnl.TotalNet > 0 {
		r.SideVentureTaxRateBp = 1000
		tax := new(big.Int).Mul(big.NewInt(pnl.TotalNet), big.NewInt(int64(r.SideVentureTaxRateBp)))
		r.EstimatedSideTaxMinor = tax.Quo(tax, big.NewInt(10000)).Int64()
	}
	for _, v := range pnl.Items {
		if v.RevenueMinor > r.Ventures.TopVentureRevenueMinor || (v.RevenueMinor > 0 && v.RevenueMinor == r.Ventures.TopVentureRevenueMinor && v.VentureName < r.Ventures.TopVentureName) {
			r.Ventures.TopVentureName = v.VentureName
			r.Ventures.TopVentureRevenueMinor = v.RevenueMinor
		}
	}
	sheet, err := a.BuildBalanceSheetSnapshot(ctx)
	if err != nil {
		return AnnualReviewReport{}, err
	}
	r.AsOf = sheet.Meta.AsOf
	for _, h := range sheet.Health {
		if h.Key == "now" {
			r.NetWorthMinor = h.Metrics.NetWorthMinor
			break
		}
	}
	r.Markdown = r.summaryMarkdown()
	return *r, nil
}

// ConfirmedCashflow is a ledger entry priced in CNY minor units for reporting.
// AmountMinor is nonnegative. Direction determines the refund sign.
type ConfirmedCashflow struct {
	Month        int
	Direction    string
	CategoryID   string
	CategoryName string
	Merchant     string
	AmountMinor  int64
	Estimated    bool
}

// VisitConfirmedCashflowsTx streams confirmed entries in the caller's SQLite snapshot.
// With expensesOnly, it includes expenses and refunds.
func VisitConfirmedCashflowsTx(ctx context.Context, tx *sql.Tx, start, end string, asOf time.Time, expensesOnly bool, visit func(ConfirmedCashflow) error) error {
	// The cutoff is the last millisecond of the Shanghai business day, capped at the report clock.
	rows, err := tx.QueryContext(ctx, `
        SELECT CAST(substr(e.business_date,6,2) AS INTEGER), e.direction,
               COALESCE(e.category_id,?), COALESCE(c.name,e.category_id,'未归类'), COALESCE(e.merchant_name,''),
               e.amount_minor, e.currency, s.settlement_currency, s.settlement_amount_minor,
               COALESCE(f.rate_num,d.rate_num), COALESCE(f.rate_den,d.rate_den), f.snapshot_id IS NULL
        FROM ledger_entries e`+storeActiveSettlementJoin("e.entry_id")+`
        LEFT JOIN category c ON c.category_id=e.category_id
        LEFT JOIN fx_rate_snapshot f ON f.snapshot_id=(
            SELECT x.snapshot_id FROM fx_rate_snapshot x
            WHERE x.base_currency=e.currency AND x.quote_currency='CNY' AND e.currency!='CNY'
              AND COALESCE(s.settlement_currency,'')!='CNY'
              AND x.rate_timestamp_epoch_ms <= min(?,unixepoch(e.business_date || 'T00:00:00+08:00','+1 day')*1000-1)
            ORDER BY x.rate_timestamp_epoch_ms DESC,x.rowid DESC LIMIT 1)
        LEFT JOIN fx_default_rates d ON d.base_currency=e.currency AND d.enabled=1
        WHERE e.status='confirmed' AND e.business_date BETWEEN ? AND ?
          AND (e.direction IN ('expense','refund') OR (e.direction='income' AND NOT ?))`,
		UncategorizedCategoryID, asOf.UnixMilli(), start, end, expensesOnly)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var e ConfirmedCashflow
		var currency string
		var amountMinor int64
		var settledCurrency *string
		var settledMinor, num, den *int64
		var noSnapshot bool
		if err := rows.Scan(&e.Month, &e.Direction, &e.CategoryID, &e.CategoryName, &e.Merchant, &amountMinor, &currency, &settledCurrency, &settledMinor, &num, &den, &noSnapshot); err != nil {
			return err
		}
		cnyMinor, ok := model.EffectiveMinorIn("CNY", currency, amountMinor, settledCurrency, settledMinor)
		if !ok {
			if num == nil || den == nil {
				return NewError(CodeCurrencyMixed, false, fmt.Sprintf("%s 流水缺少人民币结算金额或折算汇率", currency))
			}
			cnyMinor, err = model.ConvertMinor(amountMinor, currency, "CNY", *num, *den)
			if err != nil {
				return err
			}
			e.Estimated = noSnapshot
		}
		e.AmountMinor = cnyMinor
		if err := visit(e); err != nil {
			return err
		}
	}
	return rows.Err()
}

// Settlements may allocate only part of an income or transfer. Book the allocated
// amount (in claim currency) on settled_on once its linked entry is confirmed.
func annualReimbursedMinorTx(ctx context.Context, tx *sql.Tx, start, end string, asOf time.Time) (int64, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT r.settled_minor, c.currency, min(?,unixepoch(r.settled_on || 'T23:59:59+08:00')*1000+999),
		       s.effective_rate_num,s.effective_rate_den
		FROM reimbursement_settlement r JOIN reimbursement_claim c ON c.claim_id=r.claim_id
		JOIN ledger_entries e ON e.entry_id=r.entry_id
		LEFT JOIN entry_settlement s ON s.entry_id=e.entry_id AND s.superseded_at IS NULL
		  AND s.settlement_currency='CNY' AND c.currency=e.currency AND c.currency!='CNY'
		WHERE r.settled_on BETWEEN ? AND ? AND e.status='confirmed' AND e.direction IN ('income','transfer')`,
		asOf.UnixMilli(), start, end)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	var total int64
	for rows.Next() {
		var amountMinor, cutoffMS int64
		var currency string
		var num, den *int64
		if err := rows.Scan(&amountMinor, &currency, &cutoffMS, &num, &den); err != nil {
			return 0, err
		}
		if num != nil {
			amountMinor, err = convertReportMinor(amountMinor, currency, "CNY", *num, *den)
		} else {
			amountMinor, err = convertReportMinorAtTx(ctx, tx, amountMinor, currency, "CNY", cutoffMS)
		}
		if err != nil {
			return 0, err
		}
		total, err = checkedAddInt64(total, amountMinor)
		if err != nil {
			return 0, err
		}
	}
	return total, rows.Err()
}

func (l *annualLedger) loadGoals(ctx context.Context, tx *sql.Tx, start, end string) error {
	// Later edits do not change the achievement date. Legacy goals without a recorded
	// completion transition use their target date, as in the planning screen.
	rows, err := tx.QueryContext(ctx, `
        WITH completed AS (
            SELECT entity_id, substr(occurred_at,1,10) AS day FROM changelog
            WHERE entity_type='goal' AND json_extract(payload_json,'$.after.status') IN ('achieved','converted')
              AND COALESCE(json_extract(payload_json,'$.before.status'),'') NOT IN ('achieved','converted')
        ), dates AS (
            SELECT entity_id,day FROM completed
            UNION ALL
            SELECT goal_id,target_date FROM goals g WHERE status IN ('achieved','converted')
              AND NOT EXISTS(SELECT 1 FROM completed WHERE entity_id=g.goal_id)
        )
        SELECT g.name FROM dates d JOIN goals g ON g.goal_id=d.entity_id
        WHERE d.day BETWEEN ? AND ? GROUP BY g.goal_id ORDER BY min(d.day),g.name,g.goal_id`, start, end)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return err
		}
		l.report.AchievedGoals = append(l.report.AchievedGoals, name)
	}
	return rows.Err()
}

func (r AnnualReviewReport) summaryMarkdown() string {
	decimal := func(v int64) string { return big.NewRat(v, 100).FloatString(2) }
	var b strings.Builder
	fmt.Fprintf(&b, "# %04d 年度财务年鉴\n\n", r.Year)
	if r.ActiveMonths == 0 {
		b.WriteString("本年度暂无已确认收支记录。\n\n")
	} else {
		fmt.Fprintf(&b, "本年有 %d 个月记录了已确认收支。退款已冲抵支出。\n\n", r.ActiveMonths)
	}
	fmt.Fprintf(&b, "| 全年总收入 | 全年总支出 | 净结余 | 储蓄率 |\n| ---: | ---: | ---: | ---: |\n| ¥%s | ¥%s | ¥%s | ", decimal(r.TotalIncomeMinor), decimal(r.TotalExpenseMinor), decimal(r.NetSavingsMinor))
	if r.TotalIncomeMinor > 0 {
		fmt.Fprintf(&b, "%s%%", decimal(int64(r.SavingsRateBp)))
	} else {
		b.WriteString("无收入基数")
	}
	b.WriteString(" |\n\n")
	fmt.Fprintf(&b, "事业总收入 ¥%s，成本 ¥%s，净收益 ¥%s。\n\n当前净资产 ¥%s（截至 %s）。\n", decimal(r.Ventures.TotalRevenueMinor), decimal(r.Ventures.TotalCostMinor), decimal(r.Ventures.TotalNetMinor), decimal(r.NetWorthMinor), r.AsOf[:10])
	if len(r.AchievedGoals) > 0 {
		fmt.Fprintf(&b, "\n达成目标：%s。\n", strings.Join(r.AchievedGoals, "、"))
	}
	if r.EstimatedFXCount > 0 {
		fmt.Fprintf(&b, "\n其中 %d 笔外币流水按默认汇率估算。\n", r.EstimatedFXCount)
	}
	if r.ReimbursedMinor > 0 || r.SideVentureTaxRateBp > 0 {
		b.WriteString("\n## 报销与副业税额\n\n")
		if r.ReimbursedMinor > 0 {
			fmt.Fprintf(&b, "本年已收回报销款 ¥%s，扣除报销后支出 ¥%s。\n", decimal(r.ReimbursedMinor), decimal(r.NetExpenseAfterReimbMinor))
		}
		if r.SideVentureTaxRateBp > 0 {
			fmt.Fprintf(&b, "按副业净收益的 %s%% 估算，参考税额为 ¥%s。\n", decimal(int64(r.SideVentureTaxRateBp)), decimal(r.EstimatedSideTaxMinor))
		}
	}
	return b.String()
}

// DemoAnnualReview uses the same cash-flow aggregation on the desktop's seeded demo ledger.
func DemoAnnualReview(year int) (AnnualReviewReport, error) {
	l, err := newAnnualLedger(year)
	if err != nil {
		return AnnualReviewReport{}, err
	}
	page := ledger.Demo().Entries(fmt.Sprintf("%04d-01-01", year), fmt.Sprintf("%04d-12-31", year), "confirmed", 0)
	l.report.AsOf = page.Meta.AsOf
	for _, e := range page.Rows {
		if e.Direction != "income" && e.Direction != "expense" && e.Direction != "refund" {
			continue
		}
		day, err := time.Parse(time.DateOnly, e.BusinessDate)
		if err != nil {
			return AnnualReviewReport{}, err
		}
		id := UncategorizedCategoryID
		if e.CategoryID != nil {
			id = *e.CategoryID
		}
		merchant := ""
		if e.MerchantName != nil {
			merchant = *e.MerchantName
		}
		if err := l.add(int(day.Month()), e.Direction, id, e.CategoryName, merchant, e.AmountMinor); err != nil {
			return AnnualReviewReport{}, err
		}
	}
	if err := l.finish(); err != nil {
		return AnnualReviewReport{}, err
	}
	l.report.Markdown = l.report.summaryMarkdown() + "\n数据来源：演示账本。\n"
	return l.report, nil
}
