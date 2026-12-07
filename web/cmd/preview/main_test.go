package main

import (
	"bytes"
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

	srv, err := newPreviewServer(previewConfig{distDir: dist, initialDataset: desktop.DatasetDemo, seedDemo: true})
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
	if health["ok"] != true || health["isolated_db"] != true || health["dataset"] != "demo" {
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

	// 3. Workspace.Info + Ledger.SearchFast + Ledger.CalendarMonth + Categories.MonthlySummaryFast + Subscriptions.ForecastFast + Planner.Goals.
	rec, env := postRPC(t, h, "Workspace", "Info", `[]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Workspace.Info = %d %+v", rec.Code, env)
	}
	var wsInfo WorkspaceInfo
	if err := json.Unmarshal(env.Result, &wsInfo); err != nil || wsInfo.Dataset != "demo" {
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

func TestPreviewServerNegativeCasesAndDemoReadOnly(t *testing.T) {
	srv, err := newPreviewServer(previewConfig{distDir: t.TempDir(), initialDataset: desktop.DatasetDemo, seedDemo: true})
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

	// 6. Demo mode rejects write with 403 YUNSHU_PERMISSION_DENIED.
	rec, env = postRPC(t, h, "Ledger", "CreateEntry", `[{"idempotency_key":"demo-deny","amount_minor":100}]`)
	if rec.Code != http.StatusForbidden || env.Code != app.CodePermissionDenied {
		t.Fatalf("demo write = %d %+v, want 403 %s", rec.Code, env, app.CodePermissionDenied)
	}

	// 7. Invalid CalendarMonth format -> 400 YUNSHU_INVALID_ARGUMENT.
	rec, env = postRPC(t, h, "Ledger", "CalendarMonth", `["2026-13"]`)
	if rec.Code != http.StatusBadRequest || env.Code != app.CodeInvalidArgument {
		t.Fatalf("invalid month = %d %+v, want 400 %s", rec.Code, env, app.CodeInvalidArgument)
	}
}

func TestPreviewServerAllCoreServicesDispatch(t *testing.T) {
	srv, err := newPreviewServer(previewConfig{distDir: t.TempDir(), initialDataset: desktop.DatasetDemo, seedDemo: true})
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
	srv, err := newPreviewServer(previewConfig{distDir: t.TempDir(), initialDataset: desktop.DatasetDemo, seedDemo: true})
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()
	h := srv.Handler()

	// 1. Demo mode exposes the seeded temp SQLite snapshot for read-only Verify while blocking writes.
	rec, env := postRPC(t, h, "Store", "ListBackups", `[]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Store.ListBackups(demo) = %d %+v", rec.Code, env)
	}
	var backups []desktop.StoreBackupRecord
	if err := json.Unmarshal(env.Result, &backups); err != nil || len(backups) == 0 {
		t.Fatalf("expected >= 1 seeded backup in demo preview, got %+v (err=%v)", backups, err)
	}
	verifyBody, _ := json.Marshal([]string{backups[0].Path})
	rec, env = postRPC(t, h, "Store", "Verify", string(verifyBody))
	if rec.Code != http.StatusOK {
		t.Fatalf("Store.Verify(demo) = %d %+v", rec.Code, env)
	}
	var verifyRes desktop.StoreVerifyResult
	if err := json.Unmarshal(env.Result, &verifyRes); err != nil || !verifyRes.OK {
		t.Fatalf("Store.Verify decoded = %+v (err=%v)", verifyRes, err)
	}
	rec, env = postRPC(t, h, "Store", "Backup", `[""]`)
	if rec.Code != http.StatusForbidden || env.Code != app.CodePermissionDenied {
		t.Fatalf("Store.Backup(demo) = %d %+v, want 403", rec.Code, env)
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

	// 3. Switch to real isolated mode and verify Attachments.AttachRemoteURL (link mode) + AgentAuth.GetUsageStats.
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

func TestPreviewServerDemoSandboxAgentKeysAnd14DayUsageStats(t *testing.T) {
	restore := agentauth.SetKDFParamsForTest(1024, 1, 1)
	t.Cleanup(restore)

	srv, err := newPreviewServer(previewConfig{distDir: t.TempDir(), initialDataset: desktop.DatasetDemo, seedDemo: true})
	if err != nil {
		t.Fatal(err)
	}
	defer srv.Close()
	h := srv.Handler()

	// 1. AgentAuth.Status returns initialized isolated demo vault with >= 2 active realistic keys (read-only).
	rec, env := postRPC(t, h, "AgentAuth", "Status", `[]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("AgentAuth.Status(demo) = %d %+v", rec.Code, env)
	}
	var status agentauth.VaultStatus
	if err := json.Unmarshal(env.Result, &status); err != nil {
		t.Fatalf("decode AgentAuth.Status: %v", err)
	}
	if !status.VaultInitialized || !status.IndexValid || !status.ReadOnly {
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
		t.Fatalf("AgentAuth.ListKeys(demo) = %d %+v", rec.Code, env)
	}
	var listed []agentauth.AgentKeySummary
	if err := json.Unmarshal(env.Result, &listed); err != nil || len(listed) < 2 {
		t.Fatalf("AgentAuth.ListKeys = %+v (err=%v)", listed, err)
	}

	// 3. AgentAuth.GetUsageStats(14) returns vibrant 14-day series (18-26 calls), per-key stats, and audit summaries.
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
	var totalCalls14d, totalWrites14d int64
	activeDays := 0
	for _, day := range stats.DailySeries {
		totalCalls14d += day.Calls
		totalWrites14d += day.EntriesWritten
		if day.Calls > 0 {
			activeDays++
		}
	}
	if totalCalls14d < 18 || totalCalls14d > 26 {
		t.Fatalf("14d demo calls = %d, want in [18, 26]", totalCalls14d)
	}
	if totalWrites14d < 8 || activeDays < 10 {
		t.Fatalf("expected distributed 14d demo activity, got writes=%d activeDays=%d", totalWrites14d, activeDays)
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

	// 4. Tamper-evident audit chain remains valid and demo writes remain blocked with 403.
	rec, env = postRPC(t, h, "Audit", "VerifyChain", `[]`)
	if rec.Code != http.StatusOK {
		t.Fatalf("Audit.VerifyChain = %d %+v", rec.Code, env)
	}
	var chain struct {
		Valid bool `json:"valid"`
		Count int  `json:"count"`
	}
	if err := json.Unmarshal(env.Result, &chain); err != nil || !chain.Valid || chain.Count < 24 {
		t.Fatalf("Audit.VerifyChain = %+v (err=%v)", chain, err)
	}
	rec, env = postRPC(t, h, "AgentAuth", "CreateKey", `[{"passphrase":"demo-passphrase-123","name":"Blocked","channel":"mcp","scopes":["R"]}]`)
	if rec.Code != http.StatusForbidden || env.Code != app.CodePermissionDenied {
		t.Fatalf("AgentAuth.CreateKey(demo) = %d %+v, want 403 %s", rec.Code, env, app.CodePermissionDenied)
	}
}
