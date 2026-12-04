package render_test

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/xml"
	"errors"
	"fmt"
	"image/png"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/render"
	"yunshu/internal/store"
)

var testClock = time.Date(2026, 11, 24, 10, 30, 0, 0, model.Shanghai)

func strp(s string) *string { return &s }
func int64p(v int64) *int64 { return &v }

func openRenderTestEnv(t *testing.T) (*app.App, *render.Service) {
	t.Helper()
	a, svc, _ := openRenderStoreEnv(t)
	return a, svc
}

func openRenderStoreEnv(t *testing.T) (*app.App, *render.Service, *store.Store) {
	t.Helper()
	s, err := store.OpenStore(filepath.Join(t.TempDir(), "yunshu_render_test.db"))
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	t.Cleanup(func() {
		if err := s.Close(); err != nil {
			t.Errorf("close store: %v", err)
		}
	})
	a := app.New(
		s,
		app.WithClock(func() time.Time { return testClock }),
		app.WithConfig(app.Config{
			DefaultCurrency:   "CNY",
			DefaultEntrypoint: "webview",
			DefaultActorType:  "user",
			DefaultActorID:    "user_render_test",
		}),
	)
	svc := render.NewService(a, render.WithClock(func() time.Time { return testClock }), render.WithStore(s))
	return a, svc, s
}

type fixtureIDs struct {
	bankAcctID string
	cardAcctID string
	foodCatID  string
	rentCatID  string
}

func seedRichFixture(t *testing.T, a *app.App) fixtureIDs {
	t.Helper()
	ctx := context.Background()

	bankRes, err := a.CreateAccount(ctx, app.AccountWriteRequest{
		IdempotencyKey: "acct-bank-1",
		Name:           "招商银行工资卡",
		AccountType:    "bank",
		Institution:    strp("招商银行"),
		Currency:       "CNY",
		Last4:          strp("8899"),
	})
	if err != nil {
		t.Fatalf("CreateAccount bank: %v", err)
	}
	cardRes, err := a.CreateAccount(ctx, app.AccountWriteRequest{
		IdempotencyKey: "acct-card-1",
		Name:           "中信信用卡",
		AccountType:    "card",
		Institution:    strp("中信银行"),
		Currency:       "CNY",
		Last4:          strp("4321"),
	})
	if err != nil {
		t.Fatalf("CreateAccount card: %v", err)
	}

	foodRes, err := a.CreateCategory(ctx, app.CategoryWriteRequest{
		IdempotencyKey: "cat-food-1",
		Name:           "餐饮美食",
		Kind:           "expense",
	})
	if err != nil {
		t.Fatalf("CreateCategory food: %v", err)
	}
	rentRes, err := a.CreateCategory(ctx, app.CategoryWriteRequest{
		IdempotencyKey: "cat-rent-1",
		Name:           "居住房租",
		Kind:           "expense",
	})
	if err != nil {
		t.Fatalf("CreateCategory rent: %v", err)
	}

	recordAndConfirm := func(key, occurredAt, dir string, amt int64, acctID string, catID *string, merch string, confirm bool) string {
		w, err := a.RecordEntry(ctx, app.WriteRequest{
			IdempotencyKey: key,
			OccurredAt:     occurredAt,
			AmountMinor:    amt,
			Currency:       "CNY",
			Direction:      dir,
			AccountID:      acctID,
			CategoryID:     catID,
			MerchantName:   strp(merch),
		})
		if err != nil {
			t.Fatalf("RecordEntry %s: %v", key, err)
		}
		if confirm {
			if _, err := a.ConfirmEntries(ctx, []string{w.EntryID}, app.WriteRequest{
				IdempotencyKey: key + "-confirm",
			}); err != nil {
				t.Fatalf("ConfirmEntries %s: %v", key, err)
			}
		}
		return w.EntryID
	}

	// Current month 2026-11 entries
	recordAndConfirm("e-nov-inc", "2026-11-05T09:00:00+08:00", "income", 2500000, bankRes.AccountID, nil, "月度薪资", true)
	recordAndConfirm("e-nov-rent", "2026-11-06T10:00:00+08:00", "expense", 650000, bankRes.AccountID, &rentRes.CategoryID, "自如租房", true)
	recordAndConfirm("e-nov-food1", "2026-11-10T12:30:00+08:00", "expense", 18500, cardRes.AccountID, &foodRes.CategoryID, "星巴克咖啡", true)
	recordAndConfirm("e-nov-food2", "2026-11-12T18:45:00+08:00", "expense", 42000, cardRes.AccountID, &foodRes.CategoryID, `<script>alert("xss")</script> & 烧烤店`, true)
	recordAndConfirm("e-nov-pend", "2026-11-20T14:00:00+08:00", "expense", 12000, cardRes.AccountID, &foodRes.CategoryID, "待确认餐厅", false)

	// Earlier month 2026-07 (intentionally leaving 2026-08..2026-10 empty to test cashflow missing-month break!)
	recordAndConfirm("e-jul-inc", "2026-07-05T09:00:00+08:00", "income", 2400000, bankRes.AccountID, nil, "七月薪资", true)
	recordAndConfirm("e-jul-exp", "2026-07-15T12:00:00+08:00", "expense", 800000, bankRes.AccountID, &rentRes.CategoryID, "七月房租", true)

	// FX snapshot + Assets & Liability for balance_sheet & shock_runway
	if _, err := a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{
		IdempotencyKey:    "fx-usd-cny-1",
		BaseCurrency:      "USD",
		QuoteCurrency:     "CNY",
		RateNum:           725,
		RateDen:           100,
		RateRef:           "manual:usd_cny",
		RateTimestamp:     "2026-11-01T09:00:00+08:00",
		StaleAfterSeconds: 60 * 86400,
	}); err != nil {
		t.Fatalf("RecordFXSnapshot: %v", err)
	}
	if _, err := a.CreateAsset(ctx, app.AssetCreateRequest{
		IdempotencyKey:   "ast-cash-1",
		Name:             "招行活期备用金",
		AccountID:        bankRes.AccountID,
		AssetClass:       "cash",
		Liquidity:        "liquid",
		MarketValueMinor: 8000000, // ¥80,000
		Currency:         "CNY",
		ValuationAt:      "2026-11-20",
		ValuationSource:  "statement",
	}); err != nil {
		t.Fatalf("CreateAsset cash: %v", err)
	}
	if _, err := a.CreateAsset(ctx, app.AssetCreateRequest{
		IdempotencyKey:   "ast-eq-1",
		Name:             "标普500 ETF",
		AccountID:        bankRes.AccountID,
		AssetClass:       "equity",
		MarketValueMinor: 1000000, // $10,000
		Currency:         "USD",
		ValuationAt:      "2026-11-20",
		ValuationSource:  "market",
	}); err != nil {
		t.Fatalf("CreateAsset equity: %v", err)
	}
	if _, err := a.CreateLiability(ctx, app.LiabilityCreateRequest{
		IdempotencyKey: "liab-cc-1",
		Name:           "中信信用卡账单",
		AccountID:      &cardRes.AccountID,
		Type:           "credit_card",
		BalanceMinor:   int64p(320000),
		Currency:       "CNY",
	}); err != nil {
		t.Fatalf("CreateLiability: %v", err)
	}

	// Planning baseline for shock & goals
	if _, err := a.SavePlanningBaseline(ctx, app.SavePlanningBaselineRequest{
		IdempotencyKey:      "baseline-1",
		MonthlyIncomeMinor:  int64p(2500000),
		MonthlyExpenseMinor: int64p(1100000),
		Currency:            "CNY",
	}); err != nil {
		t.Fatalf("SavePlanningBaseline: %v", err)
	}

	// Goal
	if _, err := a.CreateGoal(ctx, app.GoalWriteRequest{
		IdempotencyKey:    "goal-1",
		Name:              "应急安全垫目标",
		Currency:          "CNY",
		TargetDate:        "2027-12-31",
		TargetAmountMinor: int64p(15000000),
		Status:            "active",
	}); err != nil {
		t.Fatalf("CreateGoal: %v", err)
	}

	// Subscriptions
	if _, err := a.CreateSubscription(ctx, app.SubscriptionWriteRequest{
		IdempotencyKey:  "sub-1",
		AccountID:       &cardRes.AccountID,
		MerchantName:    "iCloud+ 存储服务",
		PlanName:        strp("2TB 家庭方案"),
		PriceMinor:      int64p(6800),
		Currency:        "CNY",
		BillingPeriod:   "monthly",
		NextRenewalAt:   strp("2026-12-01T00:00:00+08:00"),
		LifecycleStatus: "active",
	}); err != nil {
		t.Fatalf("CreateSubscription 1: %v", err)
	}
	if _, err := a.CreateSubscription(ctx, app.SubscriptionWriteRequest{
		IdempotencyKey:  "sub-2",
		AccountID:       &cardRes.AccountID,
		MerchantName:    "JetBrains 全家桶",
		PlanName:        strp("个人年付"),
		PriceMinor:      int64p(149000),
		Currency:        "CNY",
		BillingPeriod:   "yearly",
		NextRenewalAt:   strp("2027-03-15T00:00:00+08:00"),
		LifecycleStatus: "active",
	}); err != nil {
		t.Fatalf("CreateSubscription 2: %v", err)
	}
	if _, err := a.CreateSubscription(ctx, app.SubscriptionWriteRequest{
		IdempotencyKey:  "sub-3",
		AccountID:       &cardRes.AccountID,
		MerchantName:    "未知价格测试订阅",
		Currency:        "CNY",
		BillingPeriod:   "monthly",
		LifecycleStatus: "active",
	}); err != nil {
		t.Fatalf("CreateSubscription 3: %v", err)
	}

	// Ventures + linked revenue/cost entries for ventures_overview
	vn1, err := a.CreateVenture(ctx, app.VentureWriteRequest{
		IdempotencyKey:     "vn-seed-1",
		Name:               "独立播客与专栏",
		Kind:               "content",
		StartedOn:          "2026-07-01",
		Status:             "active",
		RevenueTargetMinor: int64p(5000000),
		Notes:              strp("核心副业收入渠道"),
	})
	if err != nil {
		t.Fatalf("CreateVenture 1: %v", err)
	}
	vn2, err := a.CreateVenture(ctx, app.VentureWriteRequest{
		IdempotencyKey: "vn-seed-2",
		Name:           "AI 工具独立开发",
		Kind:           "product",
		StartedOn:      "2026-07-01",
		Status:         "active",
		Notes:          strp("早期研发投入期"),
	})
	if err != nil {
		t.Fatalf("CreateVenture 2: %v", err)
	}
	fullBp := 10000
	vn1RevNov := recordAndConfirm("e-vn1-rev-nov", "2026-11-18T10:00:00+08:00", "income", 920000, bankRes.AccountID, nil, "专栏订阅分成", true)
	vn1RevJul := recordAndConfirm("e-vn1-rev-jul", "2026-07-18T10:00:00+08:00", "income", 680000, bankRes.AccountID, nil, "播客广告赞助", true)
	vn1CostNov := recordAndConfirm("e-vn1-cost-nov", "2026-11-19T10:00:00+08:00", "expense", 150000, bankRes.AccountID, &foodRes.CategoryID, "音频剪辑外包", true)
	vn2RevNov := recordAndConfirm("e-vn2-rev-nov", "2026-11-21T10:00:00+08:00", "income", 240000, bankRes.AccountID, nil, "SaaS 会员收款", true)
	vn2CostJul := recordAndConfirm("e-vn2-cost-jul", "2026-07-22T10:00:00+08:00", "expense", 360000, bankRes.AccountID, &foodRes.CategoryID, "云服务器与 API", true)

	linkEntry := func(vID string, rev *int, key, entryID, role string) {
		res, err := a.LinkVentureSubject(ctx, vID, app.VentureLinkRequest{
			IdempotencyKey:   key,
			ExpectedRevision: *rev,
			SubjectKind:      "entry",
			SubjectID:        entryID,
			Role:             role,
			ShareBp:          &fullBp,
		})
		if err != nil {
			t.Fatalf("LinkVentureSubject %s: %v", key, err)
		}
		*rev = res.Revision
	}
	vn1Rev := vn1.Revision
	linkEntry(vn1.VentureID, &vn1Rev, "vl-1", vn1RevNov, "revenue")
	linkEntry(vn1.VentureID, &vn1Rev, "vl-2", vn1RevJul, "revenue")
	linkEntry(vn1.VentureID, &vn1Rev, "vl-3", vn1CostNov, "cost")

	vn2Rev := vn2.Revision
	linkEntry(vn2.VentureID, &vn2Rev, "vl-4", vn2RevNov, "revenue")
	linkEntry(vn2.VentureID, &vn2Rev, "vl-5", vn2CostJul, "cost")

	return fixtureIDs{
		bankAcctID: bankRes.AccountID,
		cardAcctID: cardRes.AccountID,
		foodCatID:  foodRes.CategoryID,
		rentCatID:  rentRes.CategoryID,
	}
}

func assertValidSVG(t *testing.T, svg []byte) {
	t.Helper()
	if !bytes.Contains(svg, []byte("<svg")) {
		t.Fatalf("expected <svg root element, got %q", string(svg[:min(len(svg), 200)]))
	}
	var root struct {
		XMLName xml.Name
	}
	if err := xml.Unmarshal(svg, &root); err != nil {
		t.Fatalf("xml.Unmarshal failed: %v\nsvg snippet: %s", err, string(svg[:min(len(svg), 400)]))
	}
	if root.XMLName.Local != "svg" {
		t.Fatalf("expected root element 'svg', got %q", root.XMLName.Local)
	}
}

func TestListViewsMetadata(t *testing.T) {
	views := render.ListViews()
	if len(views) != 10 {
		t.Fatalf("expected 10 views, got %d", len(views))
	}
	if views[8].View != render.ViewBudgetHealth || views[9].View != render.ViewAnnualReview {
		t.Fatalf("unexpected view order: %+v", views[8:])
	}
	seen := map[render.RenderView]bool{}
	for _, v := range views {
		if v.View == "" || v.Title == "" || v.Description == "" {
			t.Fatalf("incomplete view spec: %+v", v)
		}
		if seen[v.View] {
			t.Fatalf("duplicate view spec: %s", v.View)
		}
		seen[v.View] = true
		if v.View == render.ViewVenturesOverview && v.Title != "事业收入与经营总览" {
			t.Fatalf("unexpected ventures_overview title: %q", v.Title)
		}
	}
	if !seen[render.ViewVenturesOverview] {
		t.Fatalf("expected %s in ListViews()", render.ViewVenturesOverview)
	}
}

func TestAllViewsSVGPopulatedAndEmptyBothThemes(t *testing.T) {
	ctx := context.Background()
	aPop, svcPop, st := openRenderStoreEnv(t)
	ids := seedRichFixture(t, aPop)
	seedBudgetFixture(t, st, ids.foodCatID)

	_, svcEmpty := openRenderTestEnv(t)

	themes := []string{render.ThemeLight, render.ThemeDark}
	for _, spec := range render.ListViews() {
		for _, theme := range themes {
			t.Run("populated/"+string(spec.View)+"/"+theme, func(t *testing.T) {
				res, err := svcPop.Render(ctx, render.RenderRequest{
					View:   string(spec.View),
					Period: "2026-11",
					Months: 6,
					Format: render.FormatSVG,
					Theme:  theme,
					Width:  1080,
				})
				if err != nil {
					t.Fatalf("Render(%s, %s): %v", spec.View, theme, err)
				}
				assertValidSVG(t, res.Data)
				if res.MimeType != "image/svg+xml" || res.Format != render.FormatSVG {
					t.Fatalf("unexpected mime/format: %s / %s", res.MimeType, res.Format)
				}
				if res.Bytes != int64(len(res.Data)) || len(res.SHA256) != 64 {
					t.Fatalf("unexpected bytes/sha256: %d / %q", res.Bytes, res.SHA256)
				}
				if !strings.Contains(string(res.Data), res.Title) {
					t.Fatalf("expected SVG to contain title %q", res.Title)
				}
				if len(res.SummaryMetrics) == 0 {
					t.Fatalf("expected non-empty summary_metrics for %s", spec.View)
				}
			})

			t.Run("empty/"+string(spec.View)+"/"+theme, func(t *testing.T) {
				res, err := svcEmpty.Render(ctx, render.RenderRequest{
					View:   string(spec.View),
					Period: "2026-11",
					Months: 6,
					Format: render.FormatSVG,
					Theme:  theme,
					Width:  1080,
				})
				if err != nil {
					t.Fatalf("Render empty(%s, %s): %v", spec.View, theme, err)
				}
				assertValidSVG(t, res.Data)
				if !strings.Contains(string(res.Data), res.Title) {
					t.Fatalf("expected empty SVG to contain title %q", res.Title)
				}
			})
		}
	}
}

func TestXMLInjectionSafetyAndRedaction(t *testing.T) {
	ctx := context.Background()
	a, svc := openRenderTestEnv(t)
	seedRichFixture(t, a)

	// 1. Unredacted category_breakdown must escape <script> safely
	res, err := svc.Render(ctx, render.RenderRequest{
		View:   string(render.ViewCategoryBreakdown),
		Period: "2026-11",
		Format: render.FormatSVG,
	})
	if err != nil {
		t.Fatalf("Render category_breakdown: %v", err)
	}
	assertValidSVG(t, res.Data)
	svgStr := string(res.Data)
	if strings.Contains(svgStr, "<script>") {
		t.Fatalf("raw <script> tag leaked into SVG!")
	}
	if !strings.Contains(svgStr, "&lt;script&gt;") {
		t.Fatalf("expected escaped merchant name &lt;script&gt; in unredacted SVG")
	}

	// 2. Redacted category_breakdown must hide merchant names
	redactedCat, err := svc.Render(ctx, render.RenderRequest{
		View:            string(render.ViewCategoryBreakdown),
		Period:          "2026-11",
		Format:          render.FormatSVG,
		RedactSensitive: true,
	})
	if err != nil {
		t.Fatalf("Render redacted category_breakdown: %v", err)
	}
	assertValidSVG(t, redactedCat.Data)
	redStr := string(redactedCat.Data)
	if strings.Contains(redStr, "星巴克") || strings.Contains(redStr, "烧烤店") {
		t.Fatalf("sensitive merchant name leaked under RedactSensitive=true")
	}
	if !strings.Contains(redStr, "已脱敏") {
		t.Fatalf("expected 已脱敏 marker in redacted category_breakdown")
	}

	// 3. Redacted subscriptions_calendar hides merchant & plan names
	redactedSub, err := svc.Render(ctx, render.RenderRequest{
		View:            string(render.ViewSubscriptionsCalendar),
		Format:          render.FormatSVG,
		RedactSensitive: true,
	})
	if err != nil {
		t.Fatalf("Render redacted subscriptions_calendar: %v", err)
	}
	assertValidSVG(t, redactedSub.Data)
	if strings.Contains(string(redactedSub.Data), "iCloud+") || strings.Contains(string(redactedSub.Data), "JetBrains") {
		t.Fatalf("sensitive subscription merchant leaked under RedactSensitive=true")
	}

	// 4. Redacted balance_sheet masks account last4 with ••••
	redactedBS, err := svc.Render(ctx, render.RenderRequest{
		View:            string(render.ViewBalanceSheet),
		Format:          render.FormatSVG,
		RedactSensitive: true,
	})
	if err != nil {
		t.Fatalf("Render redacted balance_sheet: %v", err)
	}
	assertValidSVG(t, redactedBS.Data)
	if strings.Contains(string(redactedBS.Data), "8899") || strings.Contains(string(redactedBS.Data), "4321") {
		t.Fatalf("account last4 leaked under RedactSensitive=true")
	}
	if !strings.Contains(string(redactedBS.Data), "••••") {
		t.Fatalf("expected •••• last4 mask in redacted balance_sheet")
	}

	// 5. Redacted ventures_overview masks venture names to 事业 #1, 事业 #2
	redactedVn, err := svc.Render(ctx, render.RenderRequest{
		View:            string(render.ViewVenturesOverview),
		Period:          "2026-11",
		Months:          6,
		Format:          render.FormatSVG,
		RedactSensitive: true,
	})
	if err != nil {
		t.Fatalf("Render redacted ventures_overview: %v", err)
	}
	assertValidSVG(t, redactedVn.Data)
	vnStr := string(redactedVn.Data)
	if strings.Contains(vnStr, "独立播客与专栏") || strings.Contains(vnStr, "AI 工具独立开发") {
		t.Fatalf("sensitive venture name leaked under RedactSensitive=true")
	}
	if !strings.Contains(vnStr, "事业 #1") || !strings.Contains(vnStr, "事业 #2") {
		t.Fatalf("expected 事业 #1 and 事业 #2 masks in redacted ventures_overview")
	}
}

func TestCashflowMissingMonthsBreakAndAccountFilter(t *testing.T) {
	ctx := context.Background()
	a, svc := openRenderTestEnv(t)
	ids := seedRichFixture(t, a)

	cf, err := svc.Render(ctx, render.RenderRequest{
		View:   string(render.ViewCashflowTrend),
		Period: "2026-11",
		Months: 6,
		Format: render.FormatSVG,
	})
	if err != nil {
		t.Fatalf("Render cashflow_trend: %v", err)
	}
	assertValidSVG(t, cf.Data)
	if got := cf.SummaryMetrics["missing_months"]; got != 4 {
		t.Fatalf("expected 4 missing months (Jun, Aug, Sep, Oct), got %v", got)
	}
	if !strings.Contains(string(cf.Data), "无数据") {
		t.Fatalf("expected 无数据 marker for missing months in cashflow_trend")
	}

	// Account filter on monthly_overview: only cardAcctID (has 18500 + 42000 = 60500 confirmed expense, 0 income)
	filtered, err := svc.Render(ctx, render.RenderRequest{
		View:       string(render.ViewMonthlyOverview),
		Period:     "2026-11",
		Format:     render.FormatSVG,
		AccountIDs: []string{ids.cardAcctID},
	})
	if err != nil {
		t.Fatalf("Render filtered monthly_overview: %v", err)
	}
	assertValidSVG(t, filtered.Data)
	if got := filtered.SummaryMetrics["income_minor"]; got != int64(0) {
		t.Fatalf("expected 0 income on card account, got %v", got)
	}
	if got := filtered.SummaryMetrics["expense_minor"]; got != int64(60500) {
		t.Fatalf("expected 60500 expense on card account, got %v", got)
	}
}

func TestRenderValidationErrors(t *testing.T) {
	ctx := context.Background()
	_, svc := openRenderTestEnv(t)

	badReqs := []render.RenderRequest{
		{View: "unknown_view", Format: render.FormatSVG},
		{View: string(render.ViewMonthlyOverview), Format: "jpg"},
		{View: string(render.ViewMonthlyOverview), Format: render.FormatSVG, Theme: "sepia"},
		{View: string(render.ViewMonthlyOverview), Format: render.FormatSVG, Width: 200},
		{View: string(render.ViewMonthlyOverview), Format: render.FormatSVG, Width: 4000},
		{View: string(render.ViewCashflowTrend), Format: render.FormatSVG, Months: 2},
		{View: string(render.ViewCashflowTrend), Format: render.FormatSVG, Months: 24},
		{View: string(render.ViewMonthlyOverview), Format: render.FormatSVG, Period: "2026/11"},
		{View: "annual_review", Format: "svg", Period: "2026-13"},
		{View: "annual_review", Format: "svg", Period: "0000"},
		{View: "budget_health", Format: "svg", Period: "2026"},
	}
	for _, req := range badReqs {
		if _, err := svc.Render(ctx, req); !errors.Is(err, render.ErrInvalidRenderRequest) {
			t.Fatalf("expected ErrInvalidRenderRequest for %+v, got %v", req, err)
		}
	}
}

func TestDarwinSVGRasterToPNG(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("darwin-only WKWebView PNG rasterization test")
	}
	ctx := context.Background()
	a, svc, st := openRenderStoreEnv(t)
	ids := seedRichFixture(t, a)
	seedBudgetFixture(t, st, ids.foodCatID)

	pngMagic := []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}
	for _, view := range []render.RenderView{render.ViewMonthlyOverview, render.ViewCategoryBreakdown, render.ViewVenturesOverview, render.ViewBudgetHealth, render.ViewAnnualReview} {
		res, err := svc.Render(ctx, render.RenderRequest{
			View:   string(view),
			Period: "2026-11",
			Format: render.FormatPNG,
			Theme:  render.ThemeLight,
			Width:  1080,
		})
		if err != nil {
			t.Fatalf("Render PNG(%s): %v", view, err)
		}
		if res.MimeType != "image/png" || res.Format != render.FormatPNG {
			t.Fatalf("unexpected mime/format: %s / %s", res.MimeType, res.Format)
		}
		if len(res.Data) <= 5000 {
			t.Fatalf("expected PNG > 5000 bytes for %s, got %d", view, len(res.Data))
		}
		cfg, err := png.DecodeConfig(bytes.NewReader(res.Data))
		if err != nil || cfg.Width != 2*res.Width || cfg.Height != 2*res.Height {
			t.Fatalf("PNG %s got %dx%d, want %dx%d: %v", view, cfg.Width, cfg.Height, 2*res.Width, 2*res.Height, err)
		}
		if !bytes.HasPrefix(res.Data, pngMagic) {
			t.Fatalf("invalid PNG magic header for %s", view)
		}
	}
}

func TestVenturesOverviewMetricsAndEmptyState(t *testing.T) {
	ctx := context.Background()
	a, svc := openRenderTestEnv(t)
	seedRichFixture(t, a)

	res, err := svc.Render(ctx, render.RenderRequest{
		View:   string(render.ViewVenturesOverview),
		Period: "2026-11",
		Months: 6,
		Format: render.FormatSVG,
		Theme:  render.ThemeLight,
		Width:  1080,
	})
	if err != nil {
		t.Fatalf("Render ventures_overview: %v", err)
	}
	assertValidSVG(t, res.Data)
	svgStr := string(res.Data)
	for _, want := range []string{"事业收入与经营总览", "全部事业总收入", "本月事业收入", "累计净收益", "独立播客与专栏", "AI 工具独立开发", "目标 32%", "支出 ¥1,500 · 净收益 +¥14,500.00"} {
		if !strings.Contains(svgStr, want) {
			t.Fatalf("expected SVG to contain %q", want)
		}
	}
	if got := res.SummaryMetrics["venture_count"]; got != 2 {
		t.Fatalf("expected venture_count=2, got %v", got)
	}
	if got := res.SummaryMetrics["paid_back_count"]; got != 1 {
		t.Fatalf("expected paid_back_count=1, got %v", got)
	}
	if got := res.SummaryMetrics["lifetime_revenue_minor"]; got != int64(1840000) {
		t.Fatalf("expected lifetime_revenue_minor=1840000, got %v", got)
	}
	if got := res.SummaryMetrics["month_revenue_minor"]; got != int64(1160000) {
		t.Fatalf("expected month_revenue_minor=1160000, got %v", got)
	}
	if got := res.SummaryMetrics["lifetime_cost_minor"]; got != int64(510000) {
		t.Fatalf("expected lifetime_cost_minor=510000, got %v", got)
	}
	if got := res.SummaryMetrics["lifetime_net_minor"]; got != int64(1330000) {
		t.Fatalf("expected lifetime_net_minor=1330000, got %v", got)
	}

	// Empty state when 0 ventures exist
	_, svcEmpty := openRenderTestEnv(t)
	emptyRes, err := svcEmpty.Render(ctx, render.RenderRequest{
		View:   string(render.ViewVenturesOverview),
		Period: "2026-11",
		Months: 6,
		Format: render.FormatSVG,
		Theme:  render.ThemeDark,
		Width:  1080,
	})
	if err != nil {
		t.Fatalf("Render empty ventures_overview: %v", err)
	}
	assertValidSVG(t, emptyRes.Data)
	if !strings.Contains(string(emptyRes.Data), "暂无事业记录") {
		t.Fatalf("expected honest empty state 暂无事业记录 in empty ventures_overview SVG")
	}
	if got := emptyRes.SummaryMetrics["venture_count"]; got != 0 {
		t.Fatalf("expected venture_count=0 on empty store, got %v", got)
	}
}

func seedBudgetFixture(t *testing.T, st *store.Store, categoryID string) {
	t.Helper()
	err := st.WithTx(context.Background(), func(tx *sql.Tx) error {
		// Use the v18 DDL while this branch can still open a pre-v18 store.
		if _, err := tx.Exec(`CREATE TABLE IF NOT EXISTS category_budgets (
    budget_id   TEXT PRIMARY KEY NOT NULL CHECK (budget_id GLOB 'bdg_?*'),
    scope       TEXT NOT NULL CHECK (scope IN ('overall', 'category')),
    category_id TEXT NOT NULL DEFAULT '',
    month       TEXT NOT NULL DEFAULT 'default',
    limit_minor INTEGER NOT NULL CHECK (typeof(limit_minor) = 'integer' AND limit_minor > 0),
    warn_pct    INTEGER NOT NULL DEFAULT 80 CHECK (warn_pct >= 1 AND warn_pct <= 100),
    enabled     INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    updated_at  TEXT NOT NULL,
    UNIQUE(scope, category_id, month)
);`); err != nil {
			return err
		}
		_, err := tx.Exec(`INSERT INTO category_budgets(budget_id,scope,category_id,month,limit_minor,warn_pct,enabled,updated_at) VALUES
          ('bdg_overall','overall','','default',1000000,80,1,?1),
          ('bdg_food','category',?2,'default',400000,80,1,?1),
          ('bdg_food_nov','category',?2,'2026-11',200000,80,1,?1),
          ('bdg_food_oct','category',?2,'2026-10',300000,80,0,?1)`, testClock.Format(time.RFC3339), categoryID)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestBudgetHealthPeriodAndSpending(t *testing.T) {
	ctx := context.Background()
	a, svc, st := openRenderStoreEnv(t)
	ids := seedRichFixture(t, a)
	req := render.RenderRequest{View: "budget_health", Period: "2026-11", Format: "svg"}
	res, err := svc.Render(ctx, req)
	if err != nil || res.SummaryMetrics["budget_count"] != 0 || !strings.Contains(string(res.Data), "尚未配置预算") {
		t.Fatalf("unconfigured budget: %v, %v", res.SummaryMetrics, err)
	}
	seedBudgetFixture(t, st, ids.foodCatID)
	for _, theme := range []string{"light", "dark"} {
		req.Theme = theme
		res, err = svc.Render(ctx, req)
		if err != nil {
			t.Fatal(err)
		}
		if res.SummaryMetrics["over_budget_count"] != 1 || res.SummaryMetrics["budget_count"] != 2 || res.SummaryMetrics["warning_count"] != 1 {
			t.Fatalf("budget metrics: %v", res.SummaryMetrics)
		}
		for _, want := range []string{"月度总预算", "接近上限", "已用 ¥8,605.00 / 预算 ¥10,000.00", "餐饮美食", "超支 ¥105.00", "已用 ¥2,105.00 / 预算 ¥2,000.00"} {
			if !strings.Contains(string(res.Data), want) {
				t.Errorf("budget missing %q", want)
			}
		}
	}
	req.RedactSensitive = true
	res, err = svc.Render(ctx, req)
	if err != nil || strings.Contains(string(res.Data), "餐饮美食") {
		t.Fatalf("budget redaction failed, err=%v", err)
	}
	req.Period = "2026-10"
	res, err = svc.Render(ctx, req)
	if err != nil || res.SummaryMetrics["budget_count"] != 1 {
		t.Fatalf("disabled month must shadow recurring category: %v, %v", res.SummaryMetrics, err)
	}
	req.Period = "2026-09"
	res, err = svc.Render(ctx, req)
	if err != nil || res.SummaryMetrics["budget_count"] != 2 || !strings.Contains(string(res.Data), "预算 ¥4,000.00") {
		t.Fatalf("recurring budgets: %v, %v", res.SummaryMetrics, err)
	}
}

func TestAnnualReviewPeriodsAndRedaction(t *testing.T) {
	a, svc := openRenderTestEnv(t)
	seedRichFixture(t, a)
	req := render.RenderRequest{View: "annual_review", Format: "svg", Width: 600}
	ctx := context.Background()
	var first []byte
	for _, period := range []string{"2026", "2026-02", ""} {
		req.Period = period
		res, err := svc.Render(ctx, req)
		if err != nil {
			t.Fatal(err)
		}
		if first == nil {
			first = res.Data
		} else if !bytes.Equal(res.Data, first) {
			t.Fatal("year, month, and default produced different annual cards")
		}
		if res.SummaryMetrics["year"] != 2026 || res.SummaryMetrics["total_income_minor"] != int64(6740000) || res.SummaryMetrics["venture_revenue_minor"] != int64(1840000) {
			t.Fatalf("annual metrics: %v", res.SummaryMetrics)
		}
		for _, want := range []string{"全年总收入", "全年总支出", "净结余", "储蓄率", "1月", "12月", "Top 5 支出分类占比", "事业总收入", "独立播客与专栏"} {
			if !strings.Contains(string(res.Data), want) {
				t.Errorf("annual card missing %q", want)
			}
		}
	}
	req.RedactSensitive = true
	res, err := svc.Render(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{"独立播客与专栏", "居住房租", "星巴克", "8899"} {
		if strings.Contains(string(res.Data), secret) {
			t.Errorf("redacted annual card disclosed %q", secret)
		}
	}
	for _, view := range []string{"annual_review", "budget_health"} {
		req.View = view
		req.AccountIDs = []string{"acct_test"}
		if _, err := svc.Render(ctx, req); !errors.Is(err, render.ErrInvalidRenderRequest) {
			t.Fatalf("account-scoped %s: %v", view, err)
		}
	}
}

func TestNarrowWidthTruncationAndVentureTargetProgress(t *testing.T) {
	ctx := context.Background()
	a, svc := openRenderTestEnv(t)
	ids := seedRichFixture(t, a)

	longCatName := "超级无敌非常非常长的餐饮美食分类名称测试溢出保护"
	longCat, err := a.CreateCategory(ctx, app.CategoryWriteRequest{
		IdempotencyKey: "cat-long-narrow",
		Name:           longCatName,
		Kind:           "expense",
	})
	if err != nil {
		t.Fatalf("CreateCategory long: %v", err)
	}
	w, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "e-long-cat-narrow",
		OccurredAt:     "2026-11-15T12:00:00+08:00",
		AmountMinor:    98000,
		Currency:       "CNY",
		Direction:      "expense",
		AccountID:      ids.bankAcctID,
		CategoryID:     &longCat.CategoryID,
		MerchantName:   strp("超长商户名称测试防碰撞餐饮股份有限公司旗舰店"),
	})
	if err != nil {
		t.Fatalf("RecordEntry long cat: %v", err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{w.EntryID}, app.WriteRequest{IdempotencyKey: "e-long-cat-narrow-c"}); err != nil {
		t.Fatalf("ConfirmEntries: %v", err)
	}

	longSubMerchant := "Adobe Creative Cloud 全套创意软件个人旗舰订阅"
	longSubPlan := "年度自动续费家庭共享高级企业版方案"
	if _, err := a.CreateSubscription(ctx, app.SubscriptionWriteRequest{
		IdempotencyKey:  "sub-long-narrow",
		AccountID:       &ids.cardAcctID,
		MerchantName:    longSubMerchant,
		PlanName:        &longSubPlan,
		PriceMinor:      int64p(58800),
		Currency:        "CNY",
		BillingPeriod:   "yearly",
		NextRenewalAt:   strp("2026-12-10T00:00:00+08:00"),
		LifecycleStatus: "active",
	}); err != nil {
		t.Fatalf("CreateSubscription long: %v", err)
	}

	longVentureName := "独立开发者的全栈内容创作与产品出海变现长期事业线"
	if _, err := a.CreateVenture(ctx, app.VentureWriteRequest{
		IdempotencyKey:     "vn-long-narrow",
		Name:               longVentureName,
		Kind:               "product",
		StartedOn:          "2026-07-01",
		Status:             "active",
		RevenueTargetMinor: int64p(1000000),
	}); err != nil {
		t.Fatalf("CreateVenture long: %v", err)
	}

	for _, view := range []render.RenderView{
		render.ViewMonthlyOverview,
		render.ViewCategoryBreakdown,
		render.ViewSubscriptionsCalendar,
		render.ViewVenturesOverview,
	} {
		res, err := svc.Render(ctx, render.RenderRequest{
			View:   string(view),
			Period: "2026-11",
			Months: 6,
			Format: render.FormatSVG,
			Width:  render.MinWidth,
		})
		if err != nil {
			t.Fatalf("Render narrow %s: %v", view, err)
		}
		assertValidSVG(t, res.Data)
		svgStr := string(res.Data)
		if !strings.Contains(svgStr, "…") {
			t.Fatalf("expected narrow width %d %s SVG to truncate long labels with ellipsis", render.MinWidth, view)
		}
		switch view {
		case render.ViewMonthlyOverview, render.ViewCategoryBreakdown:
			if strings.Contains(svgStr, longCatName) {
				t.Fatalf("%s at width %d should truncate long category name %q", view, render.MinWidth, longCatName)
			}
		case render.ViewSubscriptionsCalendar:
			if strings.Contains(svgStr, longSubMerchant+" · "+longSubPlan) {
				t.Fatalf("%s at width %d should truncate long subscription title", view, render.MinWidth)
			}
		case render.ViewVenturesOverview:
			if strings.Contains(svgStr, longVentureName) {
				t.Fatalf("%s at width %d should truncate long venture name", view, render.MinWidth)
			}
			for _, want := range []string{"目标 32%", "支出 ¥1,500 · 净收益 +¥14,500.00"} {
				if !strings.Contains(svgStr, want) {
					t.Fatalf("narrow ventures_overview missing %q", want)
				}
			}
		}
	}
}

// Count business queries independently of the SQLite version probe.
type countedChartStore struct {
	*store.Store
	reads atomic.Int64
}

func (s *countedChartStore) WithReadTx(ctx context.Context, fn func(*sql.Tx) error) error {
	s.reads.Add(1)
	return s.Store.WithReadTx(ctx, fn)
}

func TestRenderCacheHitAndSQLiteInvalidation(t *testing.T) {
	for _, format := range []string{render.FormatSVG, render.FormatPNG} {
		t.Run(format, func(t *testing.T) {
			if format == render.FormatPNG && runtime.GOOS != "darwin" {
				t.Skip("PNG rasterizer requires Darwin")
			}
			a, _, st := openRenderStoreEnv(t)
			ext, err := store.OpenStore(st.Path())
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				if err := ext.Close(); err != nil {
					t.Error(err)
				}
			})
			ctx := context.Background()
			clock := func() time.Time { return testClock }
			externalApp := app.New(ext, app.WithClock(clock))
			counted := &countedChartStore{Store: st}
			svc := render.NewService(app.New(counted, app.WithClock(clock)), render.WithClock(clock), render.WithStore(st))
			req := render.RenderRequest{View: "monthly_overview", Format: format, Width: render.MinWidth, AccountIDs: []string{"acct_manual_cny", "acct_other"}}
			draw := func() render.RenderResult {
				t.Helper()
				result, err := svc.Render(ctx, req)
				if err != nil {
					t.Fatal(err)
				}
				return result
			}
			empty := draw()
			if empty.SummaryMetrics["pending_count"] != 0 {
				t.Fatal("expected an empty starting ledger")
			}
			previous := empty.SHA256
			for i, writer := range []*app.App{a, externalApp} {
				if _, err := writer.RecordEntry(ctx, app.WriteRequest{IdempotencyKey: fmt.Sprintf("cache-%d", i), AmountMinor: int64(1000 + i), MerchantName: strp(fmt.Sprintf("merchant-%d", i))}); err != nil {
					t.Fatal(err)
				}
				before := counted.reads.Load()
				cold := draw()
				after := counted.reads.Load()
				if after <= before || cold.SummaryMetrics["pending_count"] != i+1 || cold.SHA256 == previous || len(cold.Warnings) == 0 {
					t.Fatalf("stale render after write %d: metrics=%v reads=%d/%d", i, cold.SummaryMetrics, before, after)
				}
				original := bytes.Clone(cold.Data)
				warn := cold.Warnings[0]
				previous = cold.SHA256
				cold.Data[0] ^= 255
				cold.Warnings[0] = "changed"
				cold.SummaryMetrics["pending_count"] = -1
				req.AccountIDs = []string{"acct_other", "acct_manual_cny"}
				for range 2 {
					hit := draw()
					if counted.reads.Load() != after || !bytes.Equal(original, hit.Data) || hit.SHA256 != previous || hit.Warnings[0] != warn || hit.SummaryMetrics["pending_count"] != i+1 {
						t.Fatal("cache miss or caller mutated cached result")
					}
					hit.Data[0] ^= 255
					hit.Warnings[0] = "changed"
					delete(hit.SummaryMetrics, "pending_count")
				}
			}
		})
	}
}

func TestRenderCacheConcurrentAndBounded(t *testing.T) {
	_, _, st := openRenderStoreEnv(t)
	counted := &countedChartStore{Store: st}
	clock := func() time.Time { return testClock }
	svc := render.NewService(app.New(counted, app.WithClock(clock)), render.WithClock(clock), render.WithStore(st))
	req := render.RenderRequest{View: "monthly_overview", Format: "svg", Width: render.MinWidth}
	ctx := context.Background()
	var wg sync.WaitGroup
	for range 12 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range 3 {
				r, err := svc.Render(ctx, req)
				if err != nil {
					t.Error(err)
					return
				}
				if len(r.Data) == 0 || r.Data[0] == 0 || r.SummaryMetrics["pending_count"] != 0 {
					t.Error("aliased render result")
					return
				}
				r.Data[0] = 0
				r.SummaryMetrics["pending_count"] = -1
			}
		}()
	}
	wg.Wait()
	for i := 1; i <= 16; i++ {
		next := req
		next.Width += i
		if _, err := svc.Render(ctx, next); err != nil {
			t.Fatal(err)
		}
	}
	before := counted.reads.Load()
	if _, err := svc.Render(ctx, req); err != nil {
		t.Fatal(err)
	}
	if counted.reads.Load() == before {
		t.Fatal("17th distinct request did not evict first render")
	}
}

func BenchmarkRenderCacheHit(b *testing.B) {
	for _, format := range []string{render.FormatSVG, render.FormatPNG} {
		b.Run(format, func(b *testing.B) {
			if format == render.FormatPNG && runtime.GOOS != "darwin" {
				b.Skip("PNG rasterizer requires Darwin")
			}
			st, err := store.OpenStore(":memory:")
			if err != nil {
				b.Fatal(err)
			}
			b.Cleanup(func() {
				if err := st.Close(); err != nil {
					b.Error(err)
				}
			})
			clock := func() time.Time { return testClock }
			svc := render.NewService(app.New(st, app.WithClock(clock)), render.WithStore(st), render.WithClock(clock))
			req := render.RenderRequest{View: "monthly_overview", Format: format}
			ctx := context.Background()
			if _, err := svc.Render(ctx, req); err != nil {
				b.Fatal(err)
			}
			for b.Loop() {
				if _, err := svc.Render(ctx, req); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}

func TestRenderCacheFallback(t *testing.T) {
	_, _, st := openRenderStoreEnv(t)
	for _, inspect := range []*store.Store{nil, {}} {
		counted := &countedChartStore{Store: st}
		clock := func() time.Time { return testClock }
		svc := render.NewService(app.New(counted, app.WithClock(clock)), render.WithClock(clock), render.WithStore(inspect))
		req := render.RenderRequest{View: "monthly_overview", Format: "svg"}
		for range 2 {
			before := counted.reads.Load()
			if _, err := svc.Render(context.Background(), req); err != nil {
				t.Fatal(err)
			}
			if counted.reads.Load() == before {
				t.Fatal("uninspectable store was cached")
			}
		}
	}
}
