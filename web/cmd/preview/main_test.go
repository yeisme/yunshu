package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/desktop"
	"yunshu/internal/model"
	"yunshu/internal/planning"
	"yunshu/internal/profiles"
	"yunshu/internal/store"
)

type rpcEnvelope struct {
	Result json.RawMessage `json:"result"`
	Error  string          `json:"error"`
	Code   string          `json:"code"`
}

func postRPC(t *testing.T, h http.Handler, service, method string, body string) (*httptest.ResponseRecorder, rpcEnvelope) {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/rpc/"+service+"/"+method, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var env rpcEnvelope
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatalf("decode RPC response (%d %s): %v", rec.Code, rec.Body.String(), err)
	}
	return rec, env
}

func TestPreviewServerPositiveRPCAndStaticServing(t *testing.T) {
	dist := t.TempDir()
	if err := os.WriteFile(filepath.Join(dist, "index.html"), []byte("<!doctype html><html><body>yunshu-spa</body></html>"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dist, "hello.txt"), []byte("asset-ok"), 0o644); err != nil {
		t.Fatal(err)
	}

	srv, err := newPreviewServer(previewConfig{distDir: dist, initialDataset: desktop.DatasetReal, seedLedger: true})
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()
	h := srv.Handler()

	// 1. Health check reports isolated_db=true and core services.
	healthRec := httptest.NewRecorder()
	h.ServeHTTP(healthRec, httptest.NewRequest(http.MethodGet, "/api/health", nil))
	if healthRec.Code != http.StatusOK {
		t.Fatalf("GET /api/health = %d %s", healthRec.Code, healthRec.Body.String())
	}
	var health map[string]any
	if err := json.Unmarshal(healthRec.Body.Bytes(), &health); err != nil {
		t.Fatal(err)
	}
	if health["ok"] != true || health["isolated_db"] != true || health["dataset"] != "real" {
		t.Fatalf("unexpected health payload: %+v", health)
	}

	// 2. Static file + SPA fallback serving.
	assetRec := httptest.NewRecorder()
	h.ServeHTTP(assetRec, httptest.NewRequest(http.MethodGet, "/hello.txt", nil))
	if assetRec.Code != http.StatusOK || strings.TrimSpace(assetRec.Body.String()) != "asset-ok" {
		t.Fatalf("GET /hello.txt = %d %q", assetRec.Code, assetRec.Body.String())
	}
	spaRec := httptest.NewRecorder()
	h.ServeHTTP(spaRec, httptest.NewRequest(http.MethodGet, "/ledger/2026-11", nil))
	if spaRec.Code != http.StatusOK || !strings.Contains(spaRec.Body.String(), "yunshu-spa") {
		t.Fatalf("SPA fallback = %d %q", spaRec.Code, spaRec.Body.String())
	}

	// 3. Workspace.Info + Ledger.SearchFast + Ledger.CalendarMonth + Ledger.MonthReview + Categories.MonthlySummaryFast + Subscriptions.ForecastFast + Planner.Goals.
	rec, env := postRPC(t, h, "Workspace", "Info", `[]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Workspace.Info = %d %+v", rec.Code, env)
	}
	var wsInfo WorkspaceInfo
	if err := json.Unmarshal(env.Result, &wsInfo); err != nil || wsInfo.Dataset != "real" {
		t.Fatalf("Workspace.Info decoded = %+v, err=%v", wsInfo, err)
	}

	rec, env = postRPC(t, h, "Ledger", "SearchFast", `[{"query":"星巴克","limit":10}]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Ledger.SearchFast = %d %+v", rec.Code, env)
	}
	var searchRes app.FastSearchResult
	if err := json.Unmarshal(env.Result, &searchRes); err != nil || searchRes.TotalCount == 0 || len(searchRes.Rows) == 0 {
		t.Fatalf("Ledger.SearchFast(星巴克) = %+v, err=%v", searchRes, err)
	}

	rec, env = postRPC(t, h, "Ledger", "CalendarMonth", `["2026-11"]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Ledger.CalendarMonth = %d %+v", rec.Code, env)
	}
	var cal app.CalendarMonthSummary
	if err := json.Unmarshal(env.Result, &cal); err != nil || cal.Month != "2026-11" || cal.TotalExpenseMinor <= 0 {
		t.Fatalf("Ledger.CalendarMonth = %+v, err=%v", cal, err)
	}

	rec, env = postRPC(t, h, "Ledger", "MonthReview", `["2026-11"]`)
	var statement model.MonthReview
	if err := json.Unmarshal(env.Result, &statement); err != nil || rec.Code != http.StatusOK ||
		statement.Month != "2026-11" || len(statement.Days) != 30 || statement.Totals.EntryCount != 41 ||
		statement.Totals.PendingCount != 0 || statement.Totals.NetExpenseMinor != 772871 {
		t.Fatalf("Ledger.MonthReview = %d %+v, err=%v", rec.Code, statement.Totals, err)
	}

	rec, env = postRPC(t, h, "Categories", "MonthlySummaryFast", `["2026-11"]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Categories.MonthlySummaryFast = %d %+v", rec.Code, env)
	}
	var catSum app.CategoryMonthlyFastSummary
	if err := json.Unmarshal(env.Result, &catSum); err != nil || len(catSum.Items) == 0 {
		t.Fatalf("Categories.MonthlySummaryFast = %+v, err=%v", catSum, err)
	}

	rec, env = postRPC(t, h, "Subscriptions", "ForecastFast", `["2026-11-30"]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Subscriptions.ForecastFast = %d %+v", rec.Code, env)
	}

	rec, env = postRPC(t, h, "Planner", "Goals", `{"args":[]}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Planner.Goals = %d %+v", rec.Code, env)
	}
	var goals planning.GoalsScreen
	if err := json.Unmarshal(env.Result, &goals); err != nil || len(goals.Goals) == 0 {
		t.Fatalf("Planner.Goals = %+v, err=%v", goals, err)
	}

	// 4. Switch to isolated real mode, create a real entry via Ledger.CreateEntry, and find it via FTS5 SearchFast.
	rec, env = postRPC(t, h, "Workspace", "SetDataset", `["real"]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Workspace.SetDataset(real) = %d %+v", rec.Code, env)
	}
	rec, env = postRPC(t, h, "Ledger", "CreateEntry", `[{"idempotency_key":"prev-test-1","amount_minor":8888,"merchant_name":"预览实测烘焙坊","direction":"expense","occurred_at":"2026-11-28T10:30:00+08:00"}]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Ledger.CreateEntry(real) = %d %+v", rec.Code, env)
	}
	rec, env = postRPC(t, h, "Ledger", "SearchFast", `[{"query":"预览实测烘焙坊","limit":5}]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Ledger.SearchFast(created) = %d %+v", rec.Code, env)
	}
	var createdSearch app.FastSearchResult
	if err := json.Unmarshal(env.Result, &createdSearch); err != nil || createdSearch.TotalCount != 1 {
		t.Fatalf("expected 1 created entry via FTS5, got %+v (err=%v)", createdSearch, err)
	}

	// 5. POST /api/reset cleanly resets the isolated DB and clears the test entry.
	resetReq := httptest.NewRequest(http.MethodPost, "/api/reset", bytes.NewBufferString(`{"dataset":"real","seed":true}`))
	resetRec := httptest.NewRecorder()
	h.ServeHTTP(resetRec, resetReq)
	if resetRec.Code != http.StatusOK {
		t.Fatalf("POST /api/reset = %d %s", resetRec.Code, resetRec.Body.String())
	}
	rec, env = postRPC(t, h, "Ledger", "SearchFast", `[{"query":"预览实测烘焙坊","limit":5}]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Ledger.SearchFast after reset = %d %+v", rec.Code, env)
	}
	var afterReset app.FastSearchResult
	if err := json.Unmarshal(env.Result, &afterReset); err != nil || afterReset.TotalCount != 0 {
		t.Fatalf("expected 0 entries after reset, got %+v", afterReset)
	}
}

func TestPreviewServerNegativeCasesAndInvalidDataset(t *testing.T) {
	srv, err := newPreviewServer(previewConfig{distDir: t.TempDir(), initialDataset: desktop.DatasetReal, seedLedger: true})
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()
	h := srv.Handler()

	// 1. Unknown service -> 404.
	rec, env := postRPC(t, h, "NoSuchService", "Foo", `[]`)
	if rec.Code != http.StatusNotFound || env.Code != app.CodeNotFound {
		t.Fatalf("unknown service = %d %+v, want 404 %s", rec.Code, env, app.CodeNotFound)
	}

	// 2. Unknown method on real service -> 404.
	rec, env = postRPC(t, h, "Ledger", "NoSuchMethod", `[]`)
	if rec.Code != http.StatusNotFound || env.Code != app.CodeNotFound {
		t.Fatalf("unknown method = %d %+v, want 404 %s", rec.Code, env, app.CodeNotFound)
	}

	// 3. GET on RPC endpoint -> 405.
	getRec := httptest.NewRecorder()
	h.ServeHTTP(getRec, httptest.NewRequest(http.MethodGet, "/api/rpc/Workspace/Info", nil))
	if getRec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET /api/rpc/... = %d, want 405", getRec.Code)
	}

	// 4. Invalid JSON body -> 400.
	rec, env = postRPC(t, h, "Workspace", "Info", `{bad json`)
	if rec.Code != http.StatusBadRequest || env.Code != app.CodeInvalidArgument {
		t.Fatalf("invalid json = %d %+v, want 400 %s", rec.Code, env, app.CodeInvalidArgument)
	}

	// 5. Wrong argument count -> 400.
	rec, env = postRPC(t, h, "Ledger", "CalendarMonth", `[]`)
	if rec.Code != http.StatusBadRequest || env.Code != app.CodeInvalidArgument {
		t.Fatalf("wrong arg count = %d %+v, want 400 %s", rec.Code, env, app.CodeInvalidArgument)
	}

	rec, env = postRPC(t, h, "Workspace", "SetDataset", `["demo"]`)
	if rec.Code != http.StatusBadRequest || env.Code != app.CodeInvalidArgument {
		t.Fatalf("retired dataset accepted: %d %+v", rec.Code, env)
	}
	// 7. Invalid CalendarMonth format -> 400 YUNSHU_INVALID_ARGUMENT.
	rec, env = postRPC(t, h, "Ledger", "CalendarMonth", `["2026-13"]`)
	if rec.Code != http.StatusBadRequest || env.Code != app.CodeInvalidArgument {
		t.Fatalf("invalid month = %d %+v, want 400 %s", rec.Code, env, app.CodeInvalidArgument)
	}
}

func TestPreviewServerAllCoreServicesDispatch(t *testing.T) {
	srv, err := newPreviewServer(previewConfig{distDir: t.TempDir(), initialDataset: desktop.DatasetReal, seedLedger: true})
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()
	h := srv.Handler()

	cases := []struct {
		service, method, body string
	}{
		{"Workspace", "PersonalBrief", `[]`},
		{"WorkspaceEnvelope", "Info", `[]`},
		{"Ledger", "Today", `[]`},
		{"Ledger", "MonthSpend", `[]`},
		{"Ledger", "Entries", `["2026-11-01","2026-11-30","confirmed",5]`},
		{"LedgerEnvelope", "Today", `[]`},
		{"LedgerEnvelope", "CategoryBreakdown", `[]`},
		{"Categories", "ListCategories", `[{}]`},
		{"Subscriptions", "ListSubscriptions", `[{}]`},
		{"Goals", "ListGoals", `[{}]`},
		{"Accounts", "ListAccounts", `[{}]`},
		{"Accounts", "ListAccountBalances", `["2026-11-30"]`},
		{"Transfers", "ListTransfers", `[{}]`},
		{"Cashflow", "MonthlyCenter", `["2026-11"]`},
		{"Investments", "Portfolio", `["2026-11-30"]`},
		{"Tags", "ListTags", `[false]`},
		{"Rules", "ListRules", `[{}]`},
		{"FX", "ListDefaultRates", `[]`},
		{"Attachments", "ListEntitySummaries", `["entry"]`},
		{"Appearance", "List", `[""]`},
		{"AgentAuth", "Status", `[]`},
		{"AgentAuth", "GetUsageStats", `[14]`},
		{"Profiles", "ListProfiles", `[]`},
		{"Budgets", "ListBudgets", `[]`},
		{"Tasks", "ListTasks", `[{}]`},
		{"Planner", "Simulate", `["goal_trip",200000,0]`},
		{"PlannerEnvelope", "Goals", `[]`},
		{"BalanceSheet", "Snapshot", `[]`},
		{"BalanceSheetEnvelope", "Snapshot", `[]`},
		{"Importer", "DetectCSV", `["date,amount,merchant\n2026-11-01,10.00,星巴克\n"]`},
		{"SyncProxy", "Config", `[]`},
		{"Audit", "VerifyChain", `[]`},
		{"Diagnostics", "GetStatus", `[]`},
		{"Store", "ListBackups", `[]`},
	}
	for _, tc := range cases {
		rec, env := postRPC(t, h, tc.service, tc.method, tc.body)
		if rec.Code != http.StatusOK {
			t.Errorf("%s.%s failed: status=%d code=%s err=%s", tc.service, tc.method, rec.Code, env.Code, env.Error)
		}
	}
}

func TestValidateIsolatedDBPathRefusesUserDBAndStaticFlagAlias(t *testing.T) {
	userPath, err := store.UserDBPath()
	if err != nil {
		t.Skipf("store.UserDBPath unavailable: %v", err)
	}
	if err := validateIsolatedDBPath(userPath); err == nil {
		t.Fatalf("expected validateIsolatedDBPath(%q) to refuse live user database", userPath)
	}
	tempPath := filepath.Join(t.TempDir(), "yunshu.db")
	if err := validateIsolatedDBPath(tempPath); err != nil {
		t.Fatalf("expected temp DB path to be accepted, got %v", err)
	}
	if got := resolveStaticDir("./web/dist", "./dist"); got != "./web/dist" {
		t.Fatalf("resolveStaticDir(--static, --dist) = %q, want ./web/dist", got)
	}
	if got := resolveStaticDir("", "./dist"); got != "./dist" {
		t.Fatalf("resolveStaticDir('', --dist) = %q, want ./dist", got)
	}
}

func TestPreviewServerIsolatedProfilesBackupVerifyAndRemoteAttachment(t *testing.T) {
	srv, err := newPreviewServer(previewConfig{distDir: t.TempDir(), initialDataset: desktop.DatasetReal, seedLedger: true})
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()
	h := srv.Handler()

	// Verify the seeded snapshot, then create a backup in the isolated store.
	rec, env := postRPC(t, h, "Store", "ListBackups", `[]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Store.ListBackups = %d %+v", rec.Code, env)
	}
	var backups []desktop.StoreBackupRecord
	if err := json.Unmarshal(env.Result, &backups); err != nil || len(backups) == 0 {
		t.Fatalf("expected >= 1 seeded backup in demo preview, got %+v (err=%v)", backups, err)
	}
	verifyBody, _ := json.Marshal([]string{backups[0].Path})
	rec, env = postRPC(t, h, "Store", "Verify", string(verifyBody))
	if rec.Code != http.StatusOK {
		t.Fatalf("Store.Verify = %d %+v", rec.Code, env)
	}
	var verifyRes desktop.StoreVerifyResult
	if err := json.Unmarshal(env.Result, &verifyRes); err != nil || !verifyRes.OK {
		t.Fatalf("Store.Verify decoded = %+v (err=%v)", verifyRes, err)
	}
	rec, env = postRPC(t, h, "Store", "Backup", `[""]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Store.Backup = %d %+v, want 200", rec.Code, env)
	}

	// 2. Profiles stay strictly isolated inside preview tmpDir (never live UserDBPath).
	rec, env = postRPC(t, h, "Profiles", "ListProfiles", `[]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Profiles.ListProfiles = %d %+v", rec.Code, env)
	}
	var profState profiles.ProfilesState
	if err := json.Unmarshal(env.Result, &profState); err != nil || len(profState.Profiles) == 0 {
		t.Fatalf("Profiles.ListProfiles decoded = %+v (err=%v)", profState, err)
	}
	if userPath, err := store.UserDBPath(); err == nil {
		for _, p := range profState.Profiles {
			if filepath.Clean(p.DBPath) == filepath.Clean(userPath) {
				t.Fatalf("preview profile leaked live UserDBPath %q", p.DBPath)
			}
		}
	}

	// 3. Verify the real workspace binding, then exercise Attachments.AttachRemoteURL (link mode) + AgentAuth.GetUsageStats.
	rec, env = postRPC(t, h, "Workspace", "SetDataset", `["real"]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Workspace.SetDataset(real) = %d %+v", rec.Code, env)
	}
	rec, env = postRPC(t, h, "Attachments", "AttachRemoteURL", `[{"entity_type":"entry","entity_id":"ent_demo_remote_1","role":"receipt","url":"https://open.feishu.cn/drive/file/demo-receipt.png","mode":"link"}]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Attachments.AttachRemoteURL = %d %+v", rec.Code, env)
	}
	rec, env = postRPC(t, h, "AgentAuth", "GetUsageStats", `[14]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("AgentAuth.GetUsageStats = %d %+v", rec.Code, env)
	}
}

func TestPreviewServerFixtureAgentKeysAnd14DayUsageStats(t *testing.T) {
	restore := agentauth.SetKDFParamsForTest(1024, 1, 1)
	t.Cleanup(restore)

	srv, err := newPreviewServer(previewConfig{distDir: t.TempDir(), initialDataset: desktop.DatasetReal, seedLedger: true})
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()
	h := srv.Handler()

	// 1. AgentAuth.Status returns initialized isolated demo vault with >= 2 active keys.
	rec, env := postRPC(t, h, "AgentAuth", "Status", `[]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("AgentAuth.Status = %d %+v", rec.Code, env)
	}
	var status agentauth.VaultStatus
	if err := json.Unmarshal(env.Result, &status); err != nil {
		t.Fatalf("decode AgentAuth.Status: %v", err)
	}
	if !status.VaultInitialized || !status.IndexValid || status.ReadOnly {
		t.Fatalf("unexpected demo vault posture: %+v", status)
	}
	if status.ActiveKeyCount < 2 || len(status.Keys) < 2 {
		t.Fatalf("expected >= 2 active demo keys, got active=%d len=%d", status.ActiveKeyCount, len(status.Keys))
	}
	names := map[string]agentauth.AgentKeySummary{}
	for _, k := range status.Keys {
		names[k.Name] = k
		if k.Status != agentauth.KeyStatusActive {
			t.Fatalf("expected active demo key %q, got status=%q", k.Name, k.Status)
		}
		if k.UseCount <= 0 || k.LastUsedAt == "" {
			t.Fatalf("expected demo key %q to include usage counts & last_used_at, got %+v", k.Name, k)
		}
	}
	if _, ok := names["飞书 · DeepSeek 记账助手 (dsh)"]; !ok {
		t.Fatalf("missing Feishu DeepSeek demo key in %+v", status.Keys)
	}
	if _, ok := names["Claude Desktop · 财务分析 MCP"]; !ok {
		t.Fatalf("missing Claude Desktop MCP demo key in %+v", status.Keys)
	}

	// 2. AgentAuth.ListKeys also returns >= 2 active keys.
	rec, env = postRPC(t, h, "AgentAuth", "ListKeys", `[]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("AgentAuth.ListKeys = %d %+v", rec.Code, env)
	}
	var listed []agentauth.AgentKeySummary
	if err := json.Unmarshal(env.Result, &listed); err != nil || len(listed) < 2 {
		t.Fatalf("AgentAuth.ListKeys = %+v (err=%v)", listed, err)
	}

	// 3. AgentAuth.GetUsageStats(14) returns an organic varied 14-day series, per-key stats, and audit summaries.
	rec, env = postRPC(t, h, "AgentAuth", "GetUsageStats", `[14]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("AgentAuth.GetUsageStats(14) = %d %+v", rec.Code, env)
	}
	var stats desktop.AgentUsageStats
	if err := json.Unmarshal(env.Result, &stats); err != nil {
		t.Fatalf("decode AgentAuth.GetUsageStats: %v", err)
	}
	if stats.ActiveKeys < 2 || len(stats.ByKey) < 2 {
		t.Fatalf("expected >= 2 active keys in stats, got active=%d by_key=%d", stats.ActiveKeys, len(stats.ByKey))
	}
	if len(stats.DailySeries) != 14 {
		t.Fatalf("DailySeries len = %d, want 14", len(stats.DailySeries))
	}
	var totalCalls14d, totalWrites14d, peakDailyWrites int64
	activeDays := 0
	distinctWriteLevels := map[int64]struct{}{}
	for _, day := range stats.DailySeries {
		totalCalls14d += day.Calls
		totalWrites14d += day.EntriesWritten
		distinctWriteLevels[day.EntriesWritten] = struct{}{}
		if day.EntriesWritten > peakDailyWrites {
			peakDailyWrites = day.EntriesWritten
		}
		if day.Calls > 0 {
			activeDays++
		}
	}
	if peakDailyWrites < 4 {
		t.Fatalf("14d peak daily writes = %d, want >= 4", peakDailyWrites)
	}
	if len(distinctWriteLevels) < 4 {
		t.Fatalf("expected varied 14d write cadence (>= 4 distinct daily counts), got %d levels (%+v)", len(distinctWriteLevels), stats.DailySeries)
	}
	if totalWrites14d < 35 || totalCalls14d < 45 || activeDays < 12 {
		t.Fatalf("expected vibrant 14d demo activity, got calls=%d writes=%d activeDays=%d", totalCalls14d, totalWrites14d, activeDays)
	}
	if stats.TotalCalls7d <= 0 || stats.EntriesWritten7d <= 0 {
		t.Fatalf("expected positive 7d totals, got calls=%d writes=%d", stats.TotalCalls7d, stats.EntriesWritten7d)
	}
	if len(stats.RecentActivity) < 18 {
		t.Fatalf("expected >= 18 recent audit activity rows, got %d", len(stats.RecentActivity))
	}
	if !strings.Contains(stats.RecentActivity[0].Summary, "·") {
		t.Fatalf("expected descriptive summary in recent activity, got %+v", stats.RecentActivity[0])
	}

	// 4. Tamper-evident audit chain remains valid and issuing a key requires the correct vault passphrase.
	rec, env = postRPC(t, h, "Audit", "VerifyChain", `[]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Audit.VerifyChain = %d %+v", rec.Code, env)
	}
	var chain struct {
		Valid bool `json:"valid"`
		Count int  `json:"count"`
	}
	if err := json.Unmarshal(env.Result, &chain); err != nil || !chain.Valid || chain.Count < 45 {
		t.Fatalf("Audit.VerifyChain = %+v (err=%v)", chain, err)
	}
	rec, env = postRPC(t, h, "AgentAuth", "CreateKey", `[{"passphrase":"wrong","name":"Invalid","channel":"mcp","scopes":["R"]}]`)
	if rec.Code == http.StatusOK {
		t.Fatal("accepted invalid vault passphrase")
	}

}

func TestPreviewServerV221P0FixesAndStoredReceipt(t *testing.T) {
	restore := agentauth.SetKDFParamsForTest(1024, 1, 1)
	t.Cleanup(restore)

	srv, err := newPreviewServer(previewConfig{distDir: t.TempDir(), initialDataset: desktop.DatasetReal, seedLedger: true})
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()
	h := srv.Handler()

	// 1. BalanceSheet.PreviewLoanSchedule with prepayment_minor: 0 + prepayment_mode: "shorten_term" succeeds with 360 periods.
	rec, env := postRPC(t, h, "BalanceSheet", "PreviewLoanSchedule", `[{
		"method":"equal_installment",
		"principal_minor":100000000,
		"annual_rate_bps":345,
		"total_months":360,
		"start_date":"2026-11-30",
		"prepayment_minor":0,
		"prepayment_mode":"shorten_term"
	}]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("BalanceSheet.PreviewLoanSchedule(prepayment_minor=0, shorten_term) = %d %+v", rec.Code, env)
	}
	var loanRes app.LoanScheduleResult
	if err := json.Unmarshal(env.Result, &loanRes); err != nil {
		t.Fatalf("decode LoanScheduleResult: %v", err)
	}
	if len(loanRes.Schedule) != 360 || loanRes.OriginalMonths != 360 || loanRes.ActualMonths != 360 || loanRes.TotalInterestMinor <= 0 {
		t.Fatalf("unexpected 360-period schedule: len=%d orig=%d actual=%d interest=%d",
			len(loanRes.Schedule), loanRes.OriginalMonths, loanRes.ActualMonths, loanRes.TotalInterestMinor)
	}

	// Negative prepayment_minor still fails with 400 YUNSHU_INVALID_ARGUMENT.
	rec, env = postRPC(t, h, "BalanceSheet", "PreviewLoanSchedule", `[{
		"method":"equal_installment","principal_minor":100000000,"annual_rate_bps":345,
		"total_months":360,"start_date":"2026-11-30","prepayment_minor":-1,"prepayment_mode":"shorten_term"
	}]`)
	if rec.Code != http.StatusBadRequest || env.Code != app.CodeInvalidArgument {
		t.Fatalf("negative prepayment_minor = %d %+v, want 400 %s", rec.Code, env, app.CodeInvalidArgument)
	}

	// 2. Cashflow.MonthlyCenter("2026-11") returns non-zero income, spend, savings_rate, and 4-bucket waterfall.
	rec, env = postRPC(t, h, "Cashflow", "MonthlyCenter", `["2026-11"]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Cashflow.MonthlyCenter(2026-11) = %d %+v", rec.Code, env)
	}
	var center app.CashflowMonthlyCenter
	if err := json.Unmarshal(env.Result, &center); err != nil {
		t.Fatalf("decode CashflowMonthlyCenter: %v", err)
	}
	if center.TotalIncomeMinor == nil || *center.TotalIncomeMinor <= 0 {
		t.Fatalf("expected non-zero TotalIncomeMinor, got %+v", center)
	}
	if center.FixedExpenseMinor == nil || *center.FixedExpenseMinor <= 0 || center.DiscretionaryExpenseMinor == nil || *center.DiscretionaryExpenseMinor <= 0 {
		t.Fatalf("expected non-zero fixed & discretionary spend, got fixed=%v disc=%v", center.FixedExpenseMinor, center.DiscretionaryExpenseMinor)
	}
	if center.NetSavingsMinor == nil || center.SavingsRate == nil || len(center.Waterfall) != 4 {
		t.Fatalf("expected populated net savings, savings rate & 4-bucket waterfall, got %+v", center)
	}

	// 3. PlannerEnvelope.Coordinate returns non-empty state ("complete") with multi-goal plan for explicit inputs and returns empty without inputs.
	for _, tc := range []struct {
		name string
		body string
	}{
		{"empty_input", `[{}]`},
		{"explicit_demo_goals", `[{"goals":[
			{"goal_id":"goal_trip","enabled":true,"priority":1,"target_date":"2027-01-15","pace_minor":0},
			{"goal_id":"goal_house","enabled":true,"priority":2,"target_date":"2029-10-31","pace_minor":0},
			{"goal_id":"goal_car","enabled":true,"priority":3,"target_date":"2027-11-23","pace_minor":0}
		],"loan_overrides":[],"investment":{"allocation_ratio":1,"annual_rate":0},"income_minor":2400000,"outflow_minor":960000,"debt_service_minor":131079,"emergency_fund_minor":0}]`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rec, env := postRPC(t, h, "PlannerEnvelope", "Coordinate", tc.body)
			if rec.Code != http.StatusOK {
				t.Fatalf("PlannerEnvelope.Coordinate(%s) = %d %+v", tc.name, rec.Code, env)
			}
			var coordEnv model.Envelope[planning.CoordinateResult]
			if err := json.Unmarshal(env.Result, &coordEnv); err != nil {
				t.Fatalf("decode CoordinateEnvelope: %v", err)
			}
			if tc.name == "empty_input" {
				if coordEnv.State != model.StateEmpty {
					t.Fatalf("empty input = %+v", coordEnv)
				}
				return
			}
			if coordEnv.State == model.StateEmpty || coordEnv.Data == nil || coordEnv.Data.State == model.StateEmpty {
				t.Fatalf("expected non-empty coordinate state for %s, got %+v", tc.name, coordEnv)
			}
			if len(coordEnv.Data.Allocation) < 3 {
				t.Fatalf("expected rich multi-goal allocation & loan impact for %s, got %+v", tc.name, coordEnv.Data)
			}
		})
	}

	// 4. Demo receipt attachment ("双十一订单截图") is seeded in the isolated vault and readable via Attachments.List & ReadDataURL.
	rec, env = postRPC(t, h, "Attachments", "List", `["entry","led_demo_0460"]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Attachments.List = %d %+v", rec.Code, env)
	}
	var attItems []app.AttachmentItem
	if err := json.Unmarshal(env.Result, &attItems); err != nil || len(attItems) < 2 {
		t.Fatalf("expected >= 2 seeded attachments on led_demo_0460, got %+v (err=%v)", attItems, err)
	}
	var receiptItem *app.AttachmentItem
	for i := range attItems {
		if attItems[i].Caption == "双十一订单截图" {
			receiptItem = &attItems[i]
			break
		}
	}
	if receiptItem == nil || !receiptItem.HasThumb || receiptItem.ByteSize < 1000 {
		t.Fatalf("expected crisp seeded 双十一订单截图 PNG attachment, got %+v", attItems)
	}

	for _, args := range []string{
		`["` + receiptItem.LinkID + `",true]`,
		`["` + receiptItem.LinkID + `",false]`,
	} {
		rec, env = postRPC(t, h, "Attachments", "ReadDataURL", args)
		if rec.Code != http.StatusOK {
			t.Fatalf("Attachments.ReadDataURL(%s) = %d %+v", args, rec.Code, env)
		}
		var payload app.AttachmentDataURL
		if err := json.Unmarshal(env.Result, &payload); err != nil {
			t.Fatalf("decode AttachmentDataURL(%s): %v", args, err)
		}
		if !strings.HasPrefix(payload.DataURL, "data:image/") || !strings.Contains(payload.DataURL, ";base64,") {
			t.Fatalf("expected image data URL for %s, got %q", args, payload.DataURL)
		}
		idx := strings.Index(payload.DataURL, ",")
		rawBytes, err := base64.StdEncoding.DecodeString(payload.DataURL[idx+1:])
		if err != nil || len(rawBytes) < 500 {
			t.Fatalf("expected non-empty decoded receipt image bytes (>= 500B) for %s, got len=%d err=%v", args, len(rawBytes), err)
		}
	}

	// A real write removes the linked receipt from the temporary store.
	rec, env = postRPC(t, h, "Attachments", "Remove", `["`+receiptItem.LinkID+`"]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Attachments.Remove = %d %+v, want 200", rec.Code, env)
	}

	// 5. AgentAuth.GetUsageStats(14) peak daily writes >= 4.
	rec, env = postRPC(t, h, "AgentAuth", "GetUsageStats", `[14]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("AgentAuth.GetUsageStats(14) = %d %+v", rec.Code, env)
	}
	var usage desktop.AgentUsageStats
	if err := json.Unmarshal(env.Result, &usage); err != nil {
		t.Fatalf("decode AgentUsageStats: %v", err)
	}
	var peak int64
	for _, day := range usage.DailySeries {
		if day.EntriesWritten > peak {
			peak = day.EntriesWritten
		}
	}
	if peak < 4 {
		t.Fatalf("AgentAuth.GetUsageStats(14) peak daily writes = %d, want >= 4", peak)
	}
}
