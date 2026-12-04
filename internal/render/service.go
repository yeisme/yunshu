package render

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"fmt"
	"maps"
	"math"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/planning"
	"yunshu/internal/store"
)

// Option configures a render Service.
type Option func(*Service)

// WithClock overrides the clock used for default Period and AsOf formatting.
func WithClock(clock func() time.Time) Option {
	return func(s *Service) {
		if clock != nil {
			s.clock = clock
		}
	}
}

// WithStore provides the underlying SQLite store for direct read-only planning queries (e.g. ventures_overview).
func WithStore(st *store.Store) Option {
	return func(s *Service) {
		if st != nil {
			s.store = st
		}
	}
}

// Service renders read-only Editorial Studio financial charts directly from *app.App.
type Service struct {
	app     *app.App
	store   *store.Store
	clock   func() time.Time
	cacheMu sync.Mutex
	cache   []cachedRender // oldest first, at most 16
}

type sqliteVersion struct{ data, changes, schema, fxCutoff int64 }

type renderKey struct {
	view, period, theme, format, accounts string
	months, width                         int
	redact                                bool
	minute                                int64 // the chart footer includes local time to the minute
	version                               sqliteVersion
}

type cachedRender struct {
	key    renderKey
	result RenderResult
}

// The store uses one physical connection. data_version detects external commits,
// total_changes detects local DML, and schema_version covers local DDL.
func (s *Service) dataVersion(ctx context.Context, view string, asOf time.Time) (sqliteVersion, bool) {
	var v sqliteVersion
	if s.store == nil || s.store.Path() == "" {
		return v, false
	}
	err := s.store.WithReadTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `SELECT data_version, total_changes(), schema_version FROM pragma_data_version, pragma_schema_version`).Scan(&v.data, &v.changes, &v.schema); err != nil {
			return err
		}
		// A previously recorded FX rate can become effective within the footer minute.
		if RenderView(view) == ViewAnnualReview || RenderView(view) == ViewBudgetHealth {
			return tx.QueryRowContext(ctx, `SELECT coalesce(max(rate_timestamp_epoch_ms), -1) FROM fx_rate_snapshot
				WHERE rate_timestamp_epoch_ms BETWEEN ? AND ?`, asOf.Truncate(time.Minute).UnixMilli(), asOf.UnixMilli()).Scan(&v.fxCutoff)
		}
		return nil
	})
	return v, err == nil
}

func cloneRender(r RenderResult) RenderResult {
	r.Data = slices.Clone(r.Data)
	r.Warnings = slices.Clone(r.Warnings)
	r.SummaryMetrics = maps.Clone(r.SummaryMetrics)
	// All other summary metrics are scalar values.
	if months, ok := r.SummaryMetrics["runway_months"].(*float64); ok && months != nil {
		value := *months
		r.SummaryMetrics["runway_months"] = &value
	}
	return r
}

func (s *Service) lookup(key renderKey) (RenderResult, bool) {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	for _, e := range s.cache {
		if e.key == key {
			return e.result, true
		}
	}
	return RenderResult{}, false
}

func (s *Service) remember(key renderKey, result RenderResult) {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	for _, e := range s.cache {
		if e.key == key {
			return
		}
	}
	if len(s.cache) == 16 {
		s.cache = slices.Delete(s.cache, 0, 1)
	}
	s.cache = append(s.cache, cachedRender{key, result})
}

// NewService constructs a read-only chart rendering Service backed by *app.App.
func NewService(a *app.App, opts ...Option) *Service {
	s := &Service{
		app: a,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	return s
}

func (s *Service) now(ctx context.Context) (time.Time, error) {
	if s != nil && s.clock != nil {
		return s.clock().In(model.Shanghai), nil
	}
	if s != nil && s.app != nil {
		res, err := s.app.QueryEntries(ctx, app.EntryQuery{PageSize: 1})
		if err != nil {
			return time.Time{}, err
		}
		if !res.AsOf.IsZero() {
			return res.AsOf.In(model.Shanghai), nil
		}
	}
	return time.Time{}, fmt.Errorf("%w: clock is required (pass render.WithClock or configure app clock)", ErrInvalidRenderRequest)
}

// Render builds the requested financial view as SVG or @2x PNG.
func (s *Service) Render(ctx context.Context, req RenderRequest) (RenderResult, error) {
	if s == nil || s.app == nil {
		return RenderResult{}, fmt.Errorf("%w: app service is nil", ErrInvalidRenderRequest)
	}
	asOf, err := s.now(ctx)
	if err != nil {
		return RenderResult{}, err
	}
	norm, err := normalizeRequest(req, asOf)
	if err != nil {
		return RenderResult{}, err
	}
	version, ok := s.dataVersion(ctx, norm.View, asOf)
	if !ok {
		return s.render(ctx, norm, asOf)
	}
	key := renderKey{view: norm.View, period: norm.Period, theme: norm.Theme, format: norm.Format,
		months: norm.Months, width: norm.Width, redact: norm.RedactSensitive, accounts: fmt.Sprintf("%q", norm.AccountIDs),
		minute: asOf.Truncate(time.Minute).Unix(), version: version}
	if hit, ok := s.lookup(key); ok {
		return cloneRender(hit), nil
	}
	result, err := s.render(ctx, norm, asOf)
	if err != nil {
		return RenderResult{}, err
	}
	// Rendering can span several read transactions or an external PNG process.
	if after, ok := s.dataVersion(ctx, norm.View, asOf); ok && after == version {
		s.remember(key, cloneRender(result))
	}
	return result, nil
}

func (s *Service) render(ctx context.Context, norm RenderRequest, asOf time.Time) (RenderResult, error) {
	palette := ThemePalette(norm.Theme)
	asOfStr := asOf.Format("2006-01-02 15:04")

	var (
		title     string
		svgBytes  []byte
		height    int
		metrics   map[string]any
		dataScope string
		warnings  []string
	)

	switch RenderView(norm.View) {
	case ViewMonthlyOverview:
		title = "月度收支总览"
		data, sum, err := s.buildMonthlyOverview(ctx, norm, asOfStr)
		if err != nil {
			return RenderResult{}, err
		}
		svgBytes, height = renderMonthlyOverviewSVG(data, norm.Width, palette)
		metrics, dataScope, warnings = sum, data.DataScope, data.Warnings

	case ViewCategoryBreakdown:
		title = "分类构成分析"
		data, sum, err := s.buildCategoryBreakdown(ctx, norm, asOfStr)
		if err != nil {
			return RenderResult{}, err
		}
		svgBytes, height = renderCategoryBreakdownSVG(data, norm.Width, palette)
		metrics, dataScope, warnings = sum, data.DataScope, data.Warnings

	case ViewCashflowTrend:
		title = fmt.Sprintf("近 %d 月现金流趋势", norm.Months)
		data, sum, err := s.buildCashflowTrend(ctx, norm, asOfStr)
		if err != nil {
			return RenderResult{}, err
		}
		svgBytes, height = renderCashflowTrendSVG(data, norm.Width, palette)
		metrics, dataScope, warnings = sum, data.DataScope, data.Warnings

	case ViewBalanceSheet:
		title = "资产负债全景"
		data, sum, err := s.buildBalanceSheet(ctx, norm, asOfStr)
		if err != nil {
			return RenderResult{}, err
		}
		svgBytes, height = renderBalanceSheetSVG(data, norm.Width, palette)
		metrics, dataScope, warnings = sum, data.DataScope, data.Warnings

	case ViewShockRunway:
		title = "现金流压力测试"
		data, sum, err := s.buildShockRunway(ctx, norm, asOfStr)
		if err != nil {
			return RenderResult{}, err
		}
		svgBytes, height = renderShockRunwaySVG(data, norm.Width, palette)
		metrics, dataScope, warnings = sum, data.DataScope, data.Warnings

	case ViewGoalsProgress:
		title = "人生目标进度板"
		data, sum, err := s.buildGoalsProgress(ctx, norm, asOfStr)
		if err != nil {
			return RenderResult{}, err
		}
		svgBytes, height = renderGoalsProgressSVG(data, norm.Width, palette)
		metrics, dataScope, warnings = sum, data.DataScope, data.Warnings

	case ViewSubscriptionsCalendar:
		title = "订阅续费概览"
		data, sum, err := s.buildSubscriptionsCalendar(ctx, norm, asOfStr)
		if err != nil {
			return RenderResult{}, err
		}
		svgBytes, height = renderSubscriptionsCalendarSVG(data, norm.Width, palette)
		metrics, dataScope, warnings = sum, data.DataScope, data.Warnings

	case ViewVenturesOverview:
		title = "事业收入与经营总览"
		data, sum, err := s.buildVenturesOverview(ctx, norm, asOfStr)
		if err != nil {
			return RenderResult{}, err
		}
		svgBytes, height = renderVenturesOverviewSVG(data, norm.Width, palette)
		metrics, dataScope, warnings = sum, data.DataScope, data.Warnings
	case ViewBudgetHealth:
		title = "月度预算健康度"
		data, err := s.buildBudgetHealth(ctx, norm, asOf)
		if err != nil {
			return RenderResult{}, err
		}
		dataScope = "view=budget_health; period=" + norm.Period + scopeSuffix(nil, norm.RedactSensitive)
		metrics, warnings = data.metrics(), data.warnings
		svgBytes, height = renderBudgetHealthSVG(data, norm, palette, asOfStr, dataScope)
	case ViewAnnualReview:
		title = "年度财务年鉴"
		year, err := time.Parse("2006", norm.Period)
		if err != nil {
			return RenderResult{}, err
		}
		report, err := s.app.BuildAnnualReview(ctx, year.Year())
		if err != nil {
			return RenderResult{}, err
		}
		dataScope = "view=annual_review; year=" + norm.Period + "; currency=CNY" + scopeSuffix(nil, norm.RedactSensitive)
		if report.EstimatedFXCount > 0 {
			warnings = append(warnings, fmt.Sprintf("%d 笔流水使用默认汇率估算", report.EstimatedFXCount))
		}
		svgBytes, height = renderAnnualReviewSVG(report, norm, palette, asOfStr, dataScope, warnings)
		metrics = map[string]any{
			"year": report.Year, "currency": "CNY", "active_months": report.ActiveMonths,
			"total_income_minor": report.TotalIncomeMinor, "total_expense_minor": report.TotalExpenseMinor,
			"net_savings_minor": report.NetSavingsMinor, "savings_rate_bp": report.SavingsRateBp,
			"venture_revenue_minor": report.Ventures.TotalRevenueMinor, "estimated_fx_count": report.EstimatedFXCount,
		}

	default:
		return RenderResult{}, fmt.Errorf("%w: unsupported view %q", ErrInvalidRenderRequest, norm.View)
	}

	if warnings == nil {
		warnings = []string{}
	}
	if metrics == nil {
		metrics = map[string]any{}
	}

	outData := svgBytes
	mimeType := "image/svg+xml"
	outFormat := FormatSVG

	if norm.Format == FormatPNG {
		pngBytes, err := rasterizeSVGToPNG(ctx, svgBytes, norm.Width, height)
		if err != nil {
			return RenderResult{}, err
		}
		outData = pngBytes
		mimeType = "image/png"
		outFormat = FormatPNG
	}

	sumHash := sha256.Sum256(outData)
	return RenderResult{
		View:           norm.View,
		Title:          title,
		Format:         outFormat,
		MimeType:       mimeType,
		Theme:          norm.Theme,
		Width:          norm.Width,
		Height:         height,
		Bytes:          int64(len(outData)),
		SHA256:         hex.EncodeToString(sumHash[:]),
		Data:           outData,
		SummaryMetrics: metrics,
		DataScope:      dataScope,
		AsOf:           asOf.Format(time.RFC3339),
		Warnings:       warnings,
	}, nil
}

func normalizeRequest(req RenderRequest, asOf time.Time) (RenderRequest, error) {
	out := req
	out.View = strings.ToLower(strings.TrimSpace(req.View))
	validView := false
	for _, spec := range ListViews() {
		if string(spec.View) == out.View {
			validView = true
			break
		}
	}
	if !validView {
		return RenderRequest{}, fmt.Errorf("%w: unsupported view %q", ErrInvalidRenderRequest, req.View)
	}

	out.Format = strings.ToLower(strings.TrimSpace(req.Format))
	if out.Format == "" {
		out.Format = FormatPNG
	}
	if out.Format != FormatPNG && out.Format != FormatSVG {
		return RenderRequest{}, fmt.Errorf("%w: format must be png or svg, got %q", ErrInvalidRenderRequest, req.Format)
	}

	out.Theme = strings.ToLower(strings.TrimSpace(req.Theme))
	if out.Theme == "" {
		out.Theme = ThemeLight
	}
	if out.Theme != ThemeLight && out.Theme != ThemeDark {
		return RenderRequest{}, fmt.Errorf("%w: theme must be light or dark, got %q", ErrInvalidRenderRequest, req.Theme)
	}

	if out.Width == 0 {
		out.Width = DefaultWidth
	}
	if out.Width < MinWidth || out.Width > MaxWidth {
		return RenderRequest{}, fmt.Errorf("%w: width must be within [%d, %d], got %d", ErrInvalidRenderRequest, MinWidth, MaxWidth, out.Width)
	}

	if out.Months == 0 {
		out.Months = DefaultMonths
	}
	if out.Months < MinMonths || out.Months > MaxMonths {
		return RenderRequest{}, fmt.Errorf("%w: months must be within [%d, %d], got %d", ErrInvalidRenderRequest, MinMonths, MaxMonths, out.Months)
	}

	out.Period = strings.TrimSpace(req.Period)
	if out.Period == "" {
		out.Period = asOf.Format("2006-01")
	}
	layout := "2006-01"
	annual := RenderView(out.View) == ViewAnnualReview
	if annual && len(out.Period) == 4 {
		layout = "2006"
	}
	period, err := time.ParseInLocation(layout, out.Period, model.Shanghai)
	if err != nil || (annual && period.Year() == 0) {
		return RenderRequest{}, fmt.Errorf("%w: invalid period %q for %s", ErrInvalidRenderRequest, out.Period, out.View)
	}
	if annual {
		out.Period = period.Format("2006")
	}
	if len(req.AccountIDs) > 0 && (annual || RenderView(out.View) == ViewBudgetHealth) {
		return RenderRequest{}, fmt.Errorf("%w: %s requires the whole ledger", ErrInvalidRenderRequest, out.View)
	}

	if len(req.AccountIDs) > 0 {
		cleaned := make([]string, 0, len(req.AccountIDs))
		for _, id := range req.AccountIDs {
			trimmed := strings.TrimSpace(id)
			if trimmed != "" && !slices.Contains(cleaned, trimmed) {
				cleaned = append(cleaned, trimmed)
			}
		}
		slices.Sort(cleaned)
		out.AccountIDs = cleaned
	}

	return out, nil
}

func periodBounds(period string) (string, string, time.Time, error) {
	start, err := time.ParseInLocation("2006-01", period, model.Shanghai)
	if err != nil {
		return "", "", time.Time{}, err
	}
	end := start.AddDate(0, 1, -1)
	return start.Format(time.DateOnly), end.Format(time.DateOnly), start, nil
}

func (s *Service) queryAllEntries(ctx context.Context, from, to, status string, accountIDs []string) ([]app.EntryQueryItem, error) {
	var all []app.EntryQueryItem
	cursor := ""
	for {
		res, err := s.app.QueryEntries(ctx, app.EntryQuery{
			From:       from,
			To:         to,
			Status:     status,
			AccountIDs: accountIDs,
			PageSize:   app.MaxPageSize,
			Cursor:     cursor,
		})
		if err != nil {
			return nil, err
		}
		all = append(all, res.Items...)
		if res.NextCursor == nil || *res.NextCursor == "" {
			break
		}
		cursor = *res.NextCursor
	}
	return all, nil
}

func (s *Service) categoryNameMap(ctx context.Context) map[string]string {
	names := map[string]string{
		app.UncategorizedCategoryID: "未归类",
	}
	res, err := s.app.ListCategories(ctx, app.ListCategoriesQuery{
		Kind:            "all",
		IncludeArchived: true,
	})
	if err != nil {
		return names
	}
	for _, cat := range res.Items {
		names[cat.CategoryID] = cat.Name
	}
	return names
}

func scopeSuffix(accountIDs []string, redacted bool) string {
	var parts []string
	if len(accountIDs) > 0 {
		parts = append(parts, fmt.Sprintf("accounts=%d", len(accountIDs)))
	}
	if redacted {
		parts = append(parts, "redacted=true")
	}
	if len(parts) == 0 {
		return ""
	}
	return "; " + strings.Join(parts, "; ")
}

func entryAmountCNY(e app.EntrySnapshot) (int64, bool) {
	return e.EffectiveMinorIn("CNY")
}

func (s *Service) buildMonthlyOverview(ctx context.Context, req RenderRequest, asOfStr string) (monthlyOverviewData, map[string]any, error) {
	from, to, _, err := periodBounds(req.Period)
	if err != nil {
		return monthlyOverviewData{}, nil, err
	}
	entries, err := s.queryAllEntries(ctx, from, to, "all", req.AccountIDs)
	if err != nil {
		return monthlyOverviewData{}, nil, err
	}
	catNames := s.categoryNameMap(ctx)

	type catAgg struct {
		amountMinor int64
		count       int
	}
	byCat := map[string]*catAgg{}

	var incomeMinor, expenseMinor, pendingMinor int64
	var confirmedCount, pendingCount, skippedFX int

	for _, item := range entries {
		e := item.EntrySnapshot
		if e.Status == "pending" {
			pendingCount++
			if amt, ok := entryAmountCNY(e); ok {
				pendingMinor += amt
			}
			continue
		}
		if e.Status != "confirmed" {
			continue
		}
		if e.Direction != "income" && e.Direction != "expense" && e.Direction != "refund" {
			continue
		}
		amt, ok := entryAmountCNY(e)
		if !ok {
			skippedFX++
			continue
		}
		confirmedCount++
		switch e.Direction {
		case "income":
			incomeMinor += amt
		case "expense":
			expenseMinor += amt
			cid := app.UncategorizedCategoryID
			if e.CategoryID != nil && strings.TrimSpace(*e.CategoryID) != "" {
				cid = strings.TrimSpace(*e.CategoryID)
			}
			agg := byCat[cid]
			if agg == nil {
				agg = &catAgg{}
				byCat[cid] = agg
			}
			agg.amountMinor += amt
			agg.count++
		case "refund":
			expenseMinor -= amt
			cid := app.UncategorizedCategoryID
			if e.CategoryID != nil && strings.TrimSpace(*e.CategoryID) != "" {
				cid = strings.TrimSpace(*e.CategoryID)
			}
			agg := byCat[cid]
			if agg == nil {
				agg = &catAgg{}
				byCat[cid] = agg
			}
			agg.amountMinor -= amt
		}
	}

	netMinor := incomeMinor - expenseMinor
	var topCats []categoryBarItem
	for cid, agg := range byCat {
		if agg.amountMinor <= 0 {
			continue
		}
		name := catNames[cid]
		if name == "" {
			name = cid
		}
		var share float64
		if expenseMinor > 0 {
			share = float64(agg.amountMinor) / float64(expenseMinor)
		}
		topCats = append(topCats, categoryBarItem{
			Name:        name,
			AmountMinor: agg.amountMinor,
			EntryCount:  agg.count,
			Share:       share,
		})
	}
	sort.Slice(topCats, func(i, j int) bool {
		if topCats[i].AmountMinor != topCats[j].AmountMinor {
			return topCats[i].AmountMinor > topCats[j].AmountMinor
		}
		return topCats[i].Name < topCats[j].Name
	})
	if len(topCats) > 5 {
		topCats = topCats[:5]
	}

	var warnings []string
	if skippedFX > 0 {
		warnings = append(warnings, fmt.Sprintf("有 %d 笔外币记录缺少人民币结算金额，未计入汇总", skippedFX))
	}
	if pendingCount > 0 {
		warnings = append(warnings, fmt.Sprintf("本期有 %d 笔待确认记录未纳入统计", pendingCount))
	}

	dataScope := fmt.Sprintf("view=monthly_overview; period=%s; confirmed_only; currency=CNY%s", req.Period, scopeSuffix(req.AccountIDs, req.RedactSensitive))
	data := monthlyOverviewData{
		Period:         req.Period,
		Currency:       "CNY",
		AsOf:           asOfStr,
		DataScope:      dataScope,
		Warnings:       warnings,
		HasData:        confirmedCount > 0,
		IncomeMinor:    incomeMinor,
		ExpenseMinor:   expenseMinor,
		NetMinor:       netMinor,
		ConfirmedCount: confirmedCount,
		PendingCount:   pendingCount,
		PendingMinor:   pendingMinor,
		TopCategories:  topCats,
	}
	metrics := map[string]any{
		"period":          req.Period,
		"currency":        "CNY",
		"income_minor":    incomeMinor,
		"expense_minor":   expenseMinor,
		"net_minor":       netMinor,
		"confirmed_count": confirmedCount,
		"pending_count":   pendingCount,
		"pending_minor":   pendingMinor,
	}
	return data, metrics, nil
}

func (s *Service) buildCategoryBreakdown(ctx context.Context, req RenderRequest, asOfStr string) (categoryBreakdownData, map[string]any, error) {
	from, to, _, err := periodBounds(req.Period)
	if err != nil {
		return categoryBreakdownData{}, nil, err
	}
	entries, err := s.queryAllEntries(ctx, from, to, "all", req.AccountIDs)
	if err != nil {
		return categoryBreakdownData{}, nil, err
	}
	catNames := s.categoryNameMap(ctx)

	type agg struct {
		amountMinor int64
		count       int
	}
	byCat := map[string]*agg{}
	byMerch := map[string]*agg{}

	var totalExpenseMinor int64
	var confirmedCount, pendingCount, skippedFX int

	for _, item := range entries {
		e := item.EntrySnapshot
		if e.Status == "pending" {
			pendingCount++
			continue
		}
		if e.Status != "confirmed" {
			continue
		}
		if e.Direction != "expense" && e.Direction != "refund" {
			continue
		}
		amt, ok := entryAmountCNY(e)
		if !ok {
			skippedFX++
			continue
		}
		signed := amt
		if e.Direction == "refund" {
			signed = -amt
		} else {
			confirmedCount++
		}
		totalExpenseMinor += signed

		cid := app.UncategorizedCategoryID
		if e.CategoryID != nil && strings.TrimSpace(*e.CategoryID) != "" {
			cid = strings.TrimSpace(*e.CategoryID)
		}
		ca := byCat[cid]
		if ca == nil {
			ca = &agg{}
			byCat[cid] = ca
		}
		ca.amountMinor += signed
		if e.Direction == "expense" {
			ca.count++
		}

		merch := "未知商户"
		if e.MerchantName != nil && strings.TrimSpace(*e.MerchantName) != "" {
			merch = strings.TrimSpace(*e.MerchantName)
		}
		if req.RedactSensitive {
			merch = "已脱敏"
		}
		ma := byMerch[merch]
		if ma == nil {
			ma = &agg{}
			byMerch[merch] = ma
		}
		ma.amountMinor += signed
		if e.Direction == "expense" {
			ma.count++
		}
	}

	var cats []categoryBarItem
	for cid, ca := range byCat {
		if ca.amountMinor <= 0 {
			continue
		}
		name := catNames[cid]
		if name == "" {
			name = cid
		}
		var share float64
		if totalExpenseMinor > 0 {
			share = float64(ca.amountMinor) / float64(totalExpenseMinor)
		}
		cats = append(cats, categoryBarItem{
			Name:        name,
			AmountMinor: ca.amountMinor,
			EntryCount:  ca.count,
			Share:       share,
		})
	}
	sort.Slice(cats, func(i, j int) bool {
		if cats[i].AmountMinor != cats[j].AmountMinor {
			return cats[i].AmountMinor > cats[j].AmountMinor
		}
		return cats[i].Name < cats[j].Name
	})
	if len(cats) > 7 {
		// Group remaining into "其他"
		var otherMinor int64
		var otherCount int
		for _, c := range cats[6:] {
			otherMinor += c.AmountMinor
			otherCount += c.EntryCount
		}
		var otherShare float64
		if totalExpenseMinor > 0 {
			otherShare = float64(otherMinor) / float64(totalExpenseMinor)
		}
		cats = append(cats[:6], categoryBarItem{
			Name:        "其他分类",
			AmountMinor: otherMinor,
			EntryCount:  otherCount,
			Share:       otherShare,
		})
	}

	var merchants []merchantRankItem
	for name, ma := range byMerch {
		if ma.amountMinor <= 0 {
			continue
		}
		var share float64
		if totalExpenseMinor > 0 {
			share = float64(ma.amountMinor) / float64(totalExpenseMinor)
		}
		merchants = append(merchants, merchantRankItem{
			Name:        name,
			AmountMinor: ma.amountMinor,
			EntryCount:  ma.count,
			Share:       share,
		})
	}
	sort.Slice(merchants, func(i, j int) bool {
		if merchants[i].AmountMinor != merchants[j].AmountMinor {
			return merchants[i].AmountMinor > merchants[j].AmountMinor
		}
		return merchants[i].Name < merchants[j].Name
	})
	if len(merchants) > 3 {
		merchants = merchants[:3]
	}

	var warnings []string
	if skippedFX > 0 {
		warnings = append(warnings, fmt.Sprintf("有 %d 笔外币支出缺少人民币结算金额，未纳入分类统计", skippedFX))
	}
	if pendingCount > 0 {
		warnings = append(warnings, fmt.Sprintf("另有 %d 笔待确认支出未纳入统计", pendingCount))
	}

	dataScope := fmt.Sprintf("view=category_breakdown; period=%s; confirmed_expense_net; currency=CNY%s", req.Period, scopeSuffix(req.AccountIDs, req.RedactSensitive))
	data := categoryBreakdownData{
		Period:            req.Period,
		Currency:          "CNY",
		AsOf:              asOfStr,
		DataScope:         dataScope,
		Warnings:          warnings,
		HasData:           totalExpenseMinor > 0 && len(cats) > 0,
		TotalExpenseMinor: totalExpenseMinor,
		ConfirmedCount:    confirmedCount,
		PendingCount:      pendingCount,
		Categories:        cats,
		TopMerchants:      merchants,
	}
	metrics := map[string]any{
		"period":              req.Period,
		"currency":            "CNY",
		"total_expense_minor": totalExpenseMinor,
		"confirmed_count":     confirmedCount,
		"category_count":      len(cats),
		"top_merchant_count":  len(merchants),
	}
	return data, metrics, nil
}

func (s *Service) buildCashflowTrend(ctx context.Context, req RenderRequest, asOfStr string) (cashflowTrendData, map[string]any, error) {
	_, endStr, endMonthStart, err := periodBounds(req.Period)
	if err != nil {
		return cashflowTrendData{}, nil, err
	}
	firstMonthStart := endMonthStart.AddDate(0, -(req.Months - 1), 0)
	startStr := firstMonthStart.Format(time.DateOnly)

	entries, err := s.queryAllEntries(ctx, startStr, endStr, "confirmed", req.AccountIDs)
	if err != nil {
		return cashflowTrendData{}, nil, err
	}

	type monthAgg struct {
		incomeMinor  int64
		expenseMinor int64
		count        int
	}
	byMonth := map[string]*monthAgg{}
	var skippedFX int
	for _, item := range entries {
		e := item.EntrySnapshot
		if e.Direction != "income" && e.Direction != "expense" && e.Direction != "refund" {
			continue
		}
		if len(e.BusinessDate) < 7 {
			continue
		}
		amt, ok := entryAmountCNY(e)
		if !ok {
			skippedFX++
			continue
		}
		mk := e.BusinessDate[:7]
		ma := byMonth[mk]
		if ma == nil {
			ma = &monthAgg{}
			byMonth[mk] = ma
		}
		ma.count++
		switch e.Direction {
		case "income":
			ma.incomeMinor += amt
		case "expense":
			ma.expenseMinor += amt
		case "refund":
			ma.expenseMinor -= amt
		}
	}

	series := make([]cashflowMonthPoint, 0, req.Months)
	var totalIncome, totalExpense int64
	var activeMonths, missingMonths int
	for i := 0; i < req.Months; i++ {
		mk := firstMonthStart.AddDate(0, i, 0).Format("2006-01")
		ma := byMonth[mk]
		if ma == nil || ma.count == 0 {
			missingMonths++
			series = append(series, cashflowMonthPoint{
				Month:   mk,
				HasData: false,
			})
			continue
		}
		activeMonths++
		inc := ma.incomeMinor
		exp := ma.expenseMinor
		net := inc - exp
		totalIncome += inc
		totalExpense += exp
		series = append(series, cashflowMonthPoint{
			Month:        mk,
			HasData:      true,
			IncomeMinor:  &inc,
			ExpenseMinor: &exp,
			NetMinor:     &net,
		})
	}

	var warnings []string
	if missingMonths > 0 && activeMonths > 0 {
		warnings = append(warnings, fmt.Sprintf("区间内有 %d 个月无已确认记录，折线图已严格断线处理（不补零）", missingMonths))
	}
	if skippedFX > 0 {
		warnings = append(warnings, fmt.Sprintf("有 %d 笔外币记录缺少人民币结算金额，未纳入趋势统计", skippedFX))
	}

	periodRange := fmt.Sprintf("%s..%s", firstMonthStart.Format("2006-01"), req.Period)
	dataScope := fmt.Sprintf("view=cashflow_trend; range=%s; months=%d; confirmed_only; currency=CNY%s", periodRange, req.Months, scopeSuffix(req.AccountIDs, req.RedactSensitive))
	data := cashflowTrendData{
		Period:            periodRange,
		Currency:          "CNY",
		AsOf:              asOfStr,
		DataScope:         dataScope,
		Warnings:          warnings,
		Months:            req.Months,
		HasData:           activeMonths > 0,
		TotalIncomeMinor:  totalIncome,
		TotalExpenseMinor: totalExpense,
		TotalNetMinor:     totalIncome - totalExpense,
		Series:            series,
	}
	metrics := map[string]any{
		"range":               periodRange,
		"months":              req.Months,
		"active_months":       activeMonths,
		"missing_months":      missingMonths,
		"total_income_minor":  totalIncome,
		"total_expense_minor": totalExpense,
		"total_net_minor":     totalIncome - totalExpense,
	}
	return data, metrics, nil
}

func (s *Service) buildBalanceSheet(ctx context.Context, req RenderRequest, asOfStr string) (balanceSheetData, map[string]any, error) {
	snap, err := s.app.BuildBalanceSheetSnapshot(ctx)
	if err != nil {
		return balanceSheetData{}, nil, err
	}
	acctsPayload, err := s.app.ListAccounts(ctx, app.ListAccountsQuery{Status: "active", Limit: 200})
	if err != nil {
		return balanceSheetData{}, nil, err
	}

	acctFilter := map[string]bool{}
	for _, id := range req.AccountIDs {
		acctFilter[id] = true
	}

	assets := make([]planning.AssetValuation, 0, len(snap.Assets))
	for _, a := range snap.Assets {
		if len(acctFilter) > 0 && !acctFilter[a.AccountID] {
			continue
		}
		assets = append(assets, a)
	}
	liabs := make([]planning.Liability, 0, len(snap.Liabilities))
	for _, l := range snap.Liabilities {
		if len(acctFilter) > 0 {
			if l.AccountID == nil || !acctFilter[*l.AccountID] {
				continue
			}
		}
		liabs = append(liabs, l)
	}

	var assetsMinor, liabsMinor, liquidMinor int64
	classTotals := map[string]int64{}
	acctTotals := map[string]int64{}
	acctAssetCounts := map[string]int{}

	for _, a := range assets {
		assetsMinor += a.MarketValueMinor
		classTotals[a.AssetClass] += a.MarketValueMinor
		if a.Liquidity == "liquid" || a.AssetClass == "cash" {
			liquidMinor += a.MarketValueMinor
		}
		if a.AccountID != "" {
			acctTotals[a.AccountID] += a.MarketValueMinor
			acctAssetCounts[a.AccountID]++
		}
	}
	for _, l := range liabs {
		if l.BalanceMinor != nil {
			liabsMinor += *l.BalanceMinor
		}
	}
	netWorthMinor := assetsMinor - liabsMinor

	if len(acctFilter) == 0 && len(snap.Health) > 0 {
		h := snap.Health[0].Metrics
		assetsMinor = h.AssetsMinor
		liabsMinor = h.LiabilitiesMinor
		netWorthMinor = h.NetWorthMinor
		liquidMinor = h.LiquidMinor
	}

	var classes []assetClassItem
	for cls, amt := range classTotals {
		if amt <= 0 {
			continue
		}
		var share float64
		if assetsMinor > 0 {
			share = float64(amt) / float64(assetsMinor)
		}
		classes = append(classes, assetClassItem{
			Class:       cls,
			Label:       assetClassLabel(cls),
			AmountMinor: amt,
			Share:       share,
		})
	}
	sort.Slice(classes, func(i, j int) bool {
		if classes[i].AmountMinor != classes[j].AmountMinor {
			return classes[i].AmountMinor > classes[j].AmountMinor
		}
		return classes[i].Class < classes[j].Class
	})

	var exposures []currencyExposureRow
	if len(acctFilter) == 0 && len(snap.CurrencyExposure) > 0 {
		for _, ex := range snap.CurrencyExposure {
			var share float64
			if ex.ShareRatio != nil {
				share = *ex.ShareRatio
			} else if assetsMinor > 0 {
				share = float64(ex.CnyAssetsMinor) / float64(assetsMinor)
			}
			exposures = append(exposures, currencyExposureRow{
				Currency:            ex.Currency,
				CnyAssetsMinor:      ex.CnyAssetsMinor,
				CnyLiabilitiesMinor: ex.CnyLiabilitiesMinor,
				CnyNetMinor:         ex.CnyNetMinor,
				AssetCount:          ex.AssetCount,
				LiabilityCount:      ex.LiabilityCount,
				Share:               share,
				FXMissing:           ex.FXMissing,
			})
		}
	} else {
		expMap := map[string]*currencyExposureRow{}
		for _, a := range assets {
			cur := a.Currency
			if cur == "" {
				cur = "CNY"
			}
			row := expMap[cur]
			if row == nil {
				row = &currencyExposureRow{Currency: cur}
				expMap[cur] = row
			}
			row.CnyAssetsMinor += a.MarketValueMinor
			row.CnyNetMinor += a.MarketValueMinor
			row.AssetCount++
		}
		for _, l := range liabs {
			cur := l.Currency
			if cur == "" {
				cur = "CNY"
			}
			row := expMap[cur]
			if row == nil {
				row = &currencyExposureRow{Currency: cur}
				expMap[cur] = row
			}
			if l.BalanceMinor != nil {
				row.CnyLiabilitiesMinor += *l.BalanceMinor
				row.CnyNetMinor -= *l.BalanceMinor
			}
			row.LiabilityCount++
		}
		for _, row := range expMap {
			if assetsMinor > 0 {
				row.Share = float64(row.CnyAssetsMinor) / float64(assetsMinor)
			}
			exposures = append(exposures, *row)
		}
	}
	sort.Slice(exposures, func(i, j int) bool {
		if exposures[i].CnyNetMinor != exposures[j].CnyNetMinor {
			return exposures[i].CnyNetMinor > exposures[j].CnyNetMinor
		}
		return exposures[i].Currency < exposures[j].Currency
	})

	var accounts []accountSummaryRow
	for _, a := range acctsPayload.Items {
		if len(acctFilter) > 0 && !acctFilter[a.AccountID] {
			continue
		}
		last4 := ""
		if a.Last4 != nil && *a.Last4 != "" {
			if req.RedactSensitive {
				last4 = "••••"
			} else {
				last4 = "尾号" + *a.Last4
			}
		}
		name := a.Name
		if req.RedactSensitive && a.Institution != nil && *a.Institution != "" {
			name = accountTypeLabel(a.AccountType)
		}
		accounts = append(accounts, accountSummaryRow{
			Name:        name,
			AccountType: a.AccountType,
			Currency:    a.Currency,
			Last4:       last4,
			AssetCount:  acctAssetCounts[a.AccountID],
			TotalMinor:  acctTotals[a.AccountID],
		})
	}
	sort.Slice(accounts, func(i, j int) bool {
		if accounts[i].TotalMinor != accounts[j].TotalMinor {
			return accounts[i].TotalMinor > accounts[j].TotalMinor
		}
		return accounts[i].Name < accounts[j].Name
	})

	warnings := append([]string{}, snap.Meta.Warnings...)
	dataScope := fmt.Sprintf("view=balance_sheet; currency=CNY; assets=%d; liabilities=%d%s", len(assets), len(liabs), scopeSuffix(req.AccountIDs, req.RedactSensitive))
	hasData := len(assets) > 0 || len(liabs) > 0
	data := balanceSheetData{
		Currency:         "CNY",
		AsOf:             asOfStr,
		DataScope:        dataScope,
		Warnings:         warnings,
		HasData:          hasData,
		NetWorthMinor:    netWorthMinor,
		AssetsMinor:      assetsMinor,
		LiabilitiesMinor: liabsMinor,
		LiquidMinor:      liquidMinor,
		AssetClasses:     classes,
		Exposures:        exposures,
		Accounts:         accounts,
	}
	metrics := map[string]any{
		"currency":          "CNY",
		"net_worth_minor":   netWorthMinor,
		"assets_minor":      assetsMinor,
		"liabilities_minor": liabsMinor,
		"liquid_minor":      liquidMinor,
		"asset_count":       len(assets),
		"liability_count":   len(liabs),
	}
	return data, metrics, nil
}

func (s *Service) buildShockRunway(ctx context.Context, req RenderRequest, asOfStr string) (shockRunwayData, map[string]any, error) {
	shockSvc, err := s.app.BuildLiveShockService(ctx)
	if err != nil {
		return shockRunwayData{}, nil, err
	}
	stopMonths := 3
	res, err := shockSvc.ShockRunway(planning.ShockInput{
		IncomeStopMonths: stopMonths,
	})
	if err != nil {
		return shockRunwayData{}, nil, err
	}

	hasData := res.State != model.StateEmpty && (res.LiquidMinor > 0 || res.RigidMonthlyMinor > 0)
	var curve []shockCurvePoint
	if hasData {
		horizon := 12
		if res.RunwayMonthsJSON != nil {
			h := int(math.Ceil(*res.RunwayMonthsJSON)) + 1
			if h > horizon {
				horizon = h
			}
			if horizon > 24 {
				horizon = 24
			}
			if horizon < 6 {
				horizon = 6
			}
		}
		bal := res.LiquidMinor
		curve = append(curve, shockCurvePoint{Month: 0, BalanceMinor: bal})
		for m := 1; m <= horizon; m++ {
			burn := res.MonthlyGapMinor
			if m <= stopMonths {
				burn = res.RigidMonthlyMinor
			}
			bal -= burn
			if bal < 0 {
				bal = 0
			}
			curve = append(curve, shockCurvePoint{Month: m, BalanceMinor: bal})
		}
	}

	cuttables := make([]shockCuttableRow, 0, len(res.CuttableList))
	for _, c := range res.CuttableList {
		cuttables = append(cuttables, shockCuttableRow{
			Label:             c.Label,
			MonthlyMinor:      c.MonthlyMinor,
			ExtensionMonths:   c.RunwayExtensionMonths,
			PreventsDepletion: c.PreventsDepletion,
		})
	}

	depletionDate := ""
	if res.DepletionDate != nil {
		depletionDate = *res.DepletionDate
	}

	dataScope := fmt.Sprintf("view=shock_runway; income_stop_months=%d; currency=CNY%s", stopMonths, scopeSuffix(nil, req.RedactSensitive))
	data := shockRunwayData{
		Currency:          "CNY",
		AsOf:              asOfStr,
		DataScope:         dataScope,
		Warnings:          append([]string{}, res.Warnings...),
		HasData:           hasData,
		UnavailableCause:  res.UnavailableCause,
		IncomeStopMonths:  stopMonths,
		RunwayMonths:      res.RunwayMonthsJSON,
		DepletionDate:     depletionDate,
		DepletionNote:     res.DepletionNote,
		LiquidMinor:       res.LiquidMinor,
		RigidMonthlyMinor: res.RigidMonthlyMinor,
		MonthlyGapMinor:   res.MonthlyGapMinor,
		Curve:             curve,
		Cuttables:         cuttables,
		DeferrableGoals:   append([]string{}, res.DeferrableGoals...),
	}
	metrics := map[string]any{
		"state":               res.State,
		"income_stop_months":  stopMonths,
		"runway_months":       res.RunwayMonthsJSON,
		"liquid_minor":        res.LiquidMinor,
		"rigid_monthly_minor": res.RigidMonthlyMinor,
		"monthly_gap_minor":   res.MonthlyGapMinor,
		"cuttable_count":      len(cuttables),
		"deferrable_goals":    len(res.DeferrableGoals),
	}
	return data, metrics, nil
}

func (s *Service) buildGoalsProgress(ctx context.Context, req RenderRequest, asOfStr string) (goalsProgressData, map[string]any, error) {
	screen, err := s.app.BuildGoalsScreen(ctx)
	if err != nil {
		return goalsProgressData{}, nil, err
	}

	var totalSaved, totalTarget int64
	rows := make([]goalProgressRow, 0, len(screen.Goals))
	for _, g := range screen.Goals {
		target := g.Progress.NeedMinor
		if target <= 0 {
			target = g.Progress.TotalMinor
		}
		if target <= 0 && g.TargetAmountMinor != nil {
			target = *g.TargetAmountMinor
		}
		totalSaved += g.Progress.SavedMinor
		totalTarget += target

		proj := ""
		if g.ProjectedDate != nil {
			proj = *g.ProjectedDate
		}
		rows = append(rows, goalProgressRow{
			Name:                 g.Name,
			Category:             g.Category,
			SavedMinor:           g.Progress.SavedMinor,
			TargetMinor:          target,
			RemainMinor:          g.Progress.RemainMinor,
			RequiredMonthlyMinor: g.RequiredMonthly.PmtMinor,
			Pct:                  g.Progress.Pct,
			TargetDate:           g.TargetDate,
			ProjectedDate:        proj,
			FeasibilityTier:      g.Feasibility.Tier,
			FeasibilityLabel:     g.Feasibility.Label,
		})
	}

	dataScope := fmt.Sprintf("view=goals_progress; active_goals=%d; achieved=%d; currency=CNY%s", len(rows), len(screen.Achieved), scopeSuffix(nil, req.RedactSensitive))
	data := goalsProgressData{
		Currency:            "CNY",
		AsOf:                asOfStr,
		DataScope:           dataScope,
		Warnings:            append([]string{}, screen.Meta.Warnings...),
		HasData:             len(rows) > 0,
		TotalSavedMinor:     totalSaved,
		TotalTargetMinor:    totalTarget,
		MonthlySurplusMinor: screen.Profile.SurplusMinor,
		Goals:               rows,
		AchievedCount:       len(screen.Achieved),
	}
	metrics := map[string]any{
		"active_goals":          len(rows),
		"achieved_goals":        len(screen.Achieved),
		"total_saved_minor":     totalSaved,
		"total_target_minor":    totalTarget,
		"monthly_surplus_minor": screen.Profile.SurplusMinor,
	}
	return data, metrics, nil
}

func (s *Service) buildSubscriptionsCalendar(ctx context.Context, req RenderRequest, asOfStr string) (subscriptionsCalendarData, map[string]any, error) {
	payload, err := s.app.ListSubscriptions(ctx, app.ListSubscriptionsQuery{
		LifecycleStatus: "all",
		Limit:           200,
	})
	if err != nil {
		return subscriptionsCalendarData{}, nil, err
	}

	acctFilter := map[string]bool{}
	for _, id := range req.AccountIDs {
		acctFilter[id] = true
	}

	var rows []subscriptionRow
	var activeCount, unknownPriceCount, nonCNYCount int
	var monthlyFixedMinor, annualFixedMinor int64

	for _, sub := range payload.Items {
		if len(acctFilter) > 0 {
			if sub.AccountID == nil || !acctFilter[*sub.AccountID] {
				continue
			}
		}
		isActive := sub.LifecycleStatus == "active" || sub.LifecycleStatus == "trial" || sub.LifecycleStatus == "cancelled_pending_end"
		if isActive {
			activeCount++
			if sub.PriceMinor == nil {
				unknownPriceCount++
			} else if sub.Currency == "" || strings.EqualFold(sub.Currency, "CNY") {
				m, a := normalizeSubscriptionCostMinor(*sub.PriceMinor, sub.BillingPeriod)
				monthlyFixedMinor += m
				annualFixedMinor += a
			} else {
				nonCNYCount++
			}
		}

		merchant := sub.MerchantName
		plan := ""
		if sub.PlanName != nil {
			plan = *sub.PlanName
		}
		if req.RedactSensitive {
			merchant = "已脱敏"
			if plan != "" {
				plan = "已脱敏"
			}
		}
		renewDate := ""
		if sub.NextRenewalAt != nil {
			raw := strings.TrimSpace(*sub.NextRenewalAt)
			if len(raw) >= 10 {
				renewDate = raw[:10]
			} else {
				renewDate = raw
			}
		}
		rows = append(rows, subscriptionRow{
			MerchantName:    merchant,
			PlanName:        plan,
			PriceMinor:      sub.PriceMinor,
			Currency:        sub.Currency,
			BillingPeriod:   sub.BillingPeriod,
			PeriodLabel:     billingPeriodLabel(sub.BillingPeriod),
			NextRenewalDate: renewDate,
			Status:          sub.LifecycleStatus,
			StatusLabel:     subscriptionStatusLabel(sub.LifecycleStatus),
		})
	}

	// Sort active first, then by NextRenewalDate ascending (unknown last)
	sort.Slice(rows, func(i, j int) bool {
		ai := rows[i].Status == "active" || rows[i].Status == "trial" || rows[i].Status == "cancelled_pending_end"
		aj := rows[j].Status == "active" || rows[j].Status == "trial" || rows[j].Status == "cancelled_pending_end"
		if ai != aj {
			return ai
		}
		di := rows[i].NextRenewalDate
		dj := rows[j].NextRenewalDate
		if di == "" {
			di = "9999-99-99"
		}
		if dj == "" {
			dj = "9999-99-99"
		}
		if di != dj {
			return di < dj
		}
		return rows[i].MerchantName < rows[j].MerchantName
	})

	var warnings []string
	if unknownPriceCount > 0 {
		warnings = append(warnings, fmt.Sprintf("有 %d 项活跃订阅价格未知，未按 ¥0 计入固定成本", unknownPriceCount))
	}
	if nonCNYCount > 0 {
		warnings = append(warnings, fmt.Sprintf("有 %d 项外币订阅暂未折算计入人民币月均成本", nonCNYCount))
	}

	dataScope := fmt.Sprintf("view=subscriptions_calendar; total=%d; active=%d; currency=CNY%s", len(rows), activeCount, scopeSuffix(req.AccountIDs, req.RedactSensitive))
	data := subscriptionsCalendarData{
		Currency:          "CNY",
		AsOf:              asOfStr,
		DataScope:         dataScope,
		Warnings:          warnings,
		HasData:           len(rows) > 0,
		ActiveCount:       activeCount,
		UnknownPriceCount: unknownPriceCount,
		MonthlyFixedMinor: monthlyFixedMinor,
		AnnualFixedMinor:  annualFixedMinor,
		Items:             rows,
	}
	metrics := map[string]any{
		"total_count":         len(rows),
		"active_count":        activeCount,
		"unknown_price_count": unknownPriceCount,
		"monthly_fixed_minor": monthlyFixedMinor,
		"annual_fixed_minor":  annualFixedMinor,
	}
	return data, metrics, nil
}

// normalizeSubscriptionCostMinor returns (monthlyMinor, annualMinor) in pure int64 minor units.
func normalizeSubscriptionCostMinor(priceMinor int64, period string) (int64, int64) {
	switch period {
	case "weekly":
		annual := priceMinor * 52
		return (annual + 6) / 12, annual
	case "monthly":
		return priceMinor, priceMinor * 12
	case "quarterly":
		return (priceMinor + 1) / 3, priceMinor * 4
	case "half_yearly":
		return (priceMinor + 3) / 6, priceMinor * 2
	case "yearly":
		return (priceMinor + 6) / 12, priceMinor
	default:
		return 0, 0
	}
}

func billingPeriodLabel(period string) string {
	switch period {
	case "weekly":
		return "每周"
	case "monthly":
		return "按月"
	case "quarterly":
		return "按季"
	case "half_yearly":
		return "半年"
	case "yearly":
		return "按年"
	case "irregular":
		return "不定期"
	default:
		return "未知周期"
	}
}

func subscriptionStatusLabel(status string) string {
	switch status {
	case "active":
		return "活跃中"
	case "trial":
		return "试用期"
	case "cancelled_pending_end":
		return "待到期取消"
	case "suspected_stopped":
		return "疑似停扣"
	case "ended":
		return "已结束"
	default:
		return status
	}
}

func assetClassLabel(cls string) string {
	switch cls {
	case "cash":
		return "现金活期"
	case "fixed_income":
		return "固收理财"
	case "equity":
		return "权益投资"
	case "mixed":
		return "混合配置"
	case "locked":
		return "锁定资产"
	case "self_use":
		return "自用资产"
	default:
		return cls
	}
}

func (s *Service) buildVenturesOverview(ctx context.Context, req RenderRequest, asOfStr string) (venturesOverviewData, map[string]any, error) {
	monthFrom, monthTo, endMonthStart, err := periodBounds(req.Period)
	if err != nil {
		return venturesOverviewData{}, nil, err
	}

	currency := "CNY"
	emptyResult := func(warnings []string) (venturesOverviewData, map[string]any) {
		dataScope := fmt.Sprintf("view=ventures_overview; period=%s; months=%d; ventures=0; currency=%s%s", req.Period, req.Months, currency, scopeSuffix(nil, req.RedactSensitive))
		data := venturesOverviewData{
			Period:    req.Period,
			Currency:  currency,
			AsOf:      asOfStr,
			DataScope: dataScope,
			Warnings:  warnings,
			Months:    req.Months,
			HasData:   false,
		}
		metrics := map[string]any{
			"period":                 req.Period,
			"months":                 req.Months,
			"currency":               currency,
			"venture_count":          0,
			"active_count":           0,
			"paid_back_count":        0,
			"lifetime_revenue_minor": int64(0),
			"lifetime_cost_minor":    int64(0),
			"lifetime_net_minor":     int64(0),
			"month_revenue_minor":    int64(0),
			"month_cost_minor":       int64(0),
			"month_net_minor":        int64(0),
		}
		return data, metrics
	}

	if s.store == nil {
		listed, err := s.app.ListVentures(ctx, app.ListVenturesQuery{Status: "all", Limit: 200})
		if err != nil {
			return venturesOverviewData{}, nil, err
		}
		if len(listed.Items) == 0 {
			data, metrics := emptyResult(nil)
			return data, metrics, nil
		}
		return venturesOverviewData{}, nil, fmt.Errorf("%w: store is required for ventures_overview (pass render.WithStore)", ErrInvalidRenderRequest)
	}

	vs := planning.NewVentureService(s.store)
	ventures, err := vs.ListVentures()
	if err != nil {
		return venturesOverviewData{}, nil, err
	}
	if len(ventures) == 0 {
		data, metrics := emptyResult(nil)
		return data, metrics, nil
	}

	lifetimeFrom := monthFrom
	activeCount := 0
	for _, v := range ventures {
		if v.StartedOn != "" && v.StartedOn < lifetimeFrom {
			lifetimeFrom = v.StartedOn
		}
		if v.Status == "active" {
			activeCount++
		}
	}
	if lifetimeFrom > monthTo {
		lifetimeFrom = monthTo
	}

	lifetimeSummary, err := vs.VenturePnLAll(lifetimeFrom, monthTo)
	if err != nil {
		return venturesOverviewData{}, nil, err
	}
	monthSummary, err := vs.VenturePnLAll(monthFrom, monthTo)
	if err != nil {
		return venturesOverviewData{}, nil, err
	}
	if lifetimeSummary.Currency != "" {
		currency = lifetimeSummary.Currency
	}

	firstMonthStart := endMonthStart.AddDate(0, -(req.Months - 1), 0)
	monthlySeries := make([]ventureMonthBar, req.Months)
	monthIndex := make(map[string]int, req.Months)
	for i := 0; i < req.Months; i++ {
		mk := firstMonthStart.AddDate(0, i, 0).Format("2006-01")
		monthlySeries[i] = ventureMonthBar{Month: mk}
		monthIndex[mk] = i
	}

	for _, v := range ventures {
		pts, err := vs.VentureMonthlyPnL(v.VentureID, req.Months, req.Period)
		if err != nil {
			return venturesOverviewData{}, nil, err
		}
		for _, pt := range pts {
			if idx, ok := monthIndex[pt.Month]; ok {
				monthlySeries[idx].RevenueMinor += pt.RevenueMinor
				monthlySeries[idx].CostMinor += pt.CostMinor
				monthlySeries[idx].NetMinor += pt.NetMinor
			}
		}
	}

	// Sort ventures by lifetime RevenueMinor desc, NetMinor desc, Name asc.
	sortedItems := append([]planning.VenturePnL(nil), lifetimeSummary.Items...)
	sort.Slice(sortedItems, func(i, j int) bool {
		if sortedItems[i].RevenueMinor != sortedItems[j].RevenueMinor {
			return sortedItems[i].RevenueMinor > sortedItems[j].RevenueMinor
		}
		if sortedItems[i].NetMinor != sortedItems[j].NetMinor {
			return sortedItems[i].NetMinor > sortedItems[j].NetMinor
		}
		return sortedItems[i].VentureName < sortedItems[j].VentureName
	})

	var maxRevMinor int64
	for _, item := range sortedItems {
		if item.RevenueMinor > maxRevMinor {
			maxRevMinor = item.RevenueMinor
		}
	}

	rows := make([]ventureRankRow, 0, len(sortedItems))
	for idx, item := range sortedItems {
		name := item.VentureName
		if req.RedactSensitive {
			name = fmt.Sprintf("事业 #%d", idx+1)
		}
		var barRatio float64
		if maxRevMinor > 0 && item.RevenueMinor > 0 {
			barRatio = float64(item.RevenueMinor) / float64(maxRevMinor)
		}
		rows = append(rows, ventureRankRow{
			Name:               name,
			Kind:               item.Kind,
			KindLabel:          ventureKindLabel(item.Kind),
			Status:             item.Status,
			StatusLabel:        ventureStatusLabel(item.Status),
			RevenueMinor:       item.RevenueMinor,
			CostMinor:          item.CostMinor,
			NetMinor:           item.NetMinor,
			PaybackBp:          item.PaybackBp,
			RevenueTargetMinor: item.RevenueTargetMinor,
			TargetProgressBp:   item.TargetProgressBp,
			BarRatio:           barRatio,
		})
	}

	var warnings []string
	if len(rows) > 8 {
		warnings = append(warnings, fmt.Sprintf("共 %d 项事业，排行仅展示前 8 项", len(rows)))
	}

	dataScope := fmt.Sprintf("view=ventures_overview; period=%s; months=%d; ventures=%d; currency=%s%s",
		req.Period, req.Months, len(ventures), currency, scopeSuffix(nil, req.RedactSensitive))
	data := venturesOverviewData{
		Period:               req.Period,
		Currency:             currency,
		AsOf:                 asOfStr,
		DataScope:            dataScope,
		Warnings:             warnings,
		Months:               req.Months,
		HasData:              true,
		VentureCount:         len(ventures),
		ActiveCount:          activeCount,
		PaidBackCount:        lifetimeSummary.PaidBackCount,
		LifetimeRevenueMinor: lifetimeSummary.TotalRevenue,
		LifetimeCostMinor:    lifetimeSummary.TotalCost,
		LifetimeNetMinor:     lifetimeSummary.TotalNet,
		MonthRevenueMinor:    monthSummary.TotalRevenue,
		MonthCostMinor:       monthSummary.TotalCost,
		MonthNetMinor:        monthSummary.TotalNet,
		MonthlySeries:        monthlySeries,
		Ventures:             rows,
	}
	metrics := map[string]any{
		"period":                 req.Period,
		"months":                 req.Months,
		"currency":               currency,
		"venture_count":          len(ventures),
		"active_count":           activeCount,
		"paid_back_count":        lifetimeSummary.PaidBackCount,
		"lifetime_revenue_minor": lifetimeSummary.TotalRevenue,
		"lifetime_cost_minor":    lifetimeSummary.TotalCost,
		"lifetime_net_minor":     lifetimeSummary.TotalNet,
		"month_revenue_minor":    monthSummary.TotalRevenue,
		"month_cost_minor":       monthSummary.TotalCost,
		"month_net_minor":        monthSummary.TotalNet,
	}
	return data, metrics, nil
}

func ventureKindLabel(kind string) string {
	switch kind {
	case "content":
		return "内容创作"
	case "service":
		return "专业服务"
	case "product":
		return "独立产品"
	default:
		return "其他事业"
	}
}

func ventureStatusLabel(status string) string {
	switch status {
	case "active":
		return "进行中"
	case "paused":
		return "已暂停"
	case "ended":
		return "已结束"
	default:
		return status
	}
}
