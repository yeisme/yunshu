package desktop_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/desktop"
	"yunshu/internal/importsvc"
	"yunshu/internal/model"
	"yunshu/internal/rpcgateway"
	"yunshu/internal/store"
	"yunshu/internal/syncclient"
	"yunshu/internal/synchub"
	"yunshu/internal/widgets"
)

type e2eNodeRuntime struct {
	st      *store.Store
	svc     *desktop.Service
	clock   func() time.Time
	dir     string
	dbPath  string
	hubDir  string
	custody *syncclient.MemoryCustody
}

func (n *e2eNodeRuntime) Clock() func() time.Time       { return n.clock }
func (n *e2eNodeRuntime) Store() (*store.Store, error)  { return n.st, nil }
func (n *e2eNodeRuntime) Importer() *importsvc.Importer { return importsvc.NewImporter(n.st) }
func (n *e2eNodeRuntime) Desktop() *desktop.Service     { return n.svc }
func (n *e2eNodeRuntime) Dataset() string               { return desktop.DatasetReal }
func (n *e2eNodeRuntime) ProfilesDir() string           { return filepath.Join(n.dir, "profiles") }
func (n *e2eNodeRuntime) DefaultDBPath() string         { return n.dbPath }
func (n *e2eNodeRuntime) AgentVaultDir() string         { return filepath.Join(n.dir, "vault") }
func (n *e2eNodeRuntime) WorkspaceDescription() string  { return "e2e-ledger" }
func (n *e2eNodeRuntime) IsolatedDB() bool              { return false }
func (n *e2eNodeRuntime) ValidateDBPath(string) error   { return nil }
func (n *e2eNodeRuntime) SwitchStore(string) error      { return nil }
func (n *e2eNodeRuntime) Workspace() (desktop.WorkspaceStatus, error) {
	count, _ := n.st.CountEntries()
	return desktop.WorkspaceStatus{
		Dataset: desktop.DatasetReal,
		AsOf:    n.clock().In(model.Shanghai).Format(time.RFC3339),
		Datasets: []model.DatasetInfo{{
			Key:        desktop.DatasetReal,
			Label:      "本地账本",
			EntryCount: count,
		}},
	}, nil
}

func newE2ENode(t *testing.T, clock func() time.Time, withGateway bool) *e2eNodeRuntime {
	t.Helper()
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "yunshu.db")
	st, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatalf("OpenStore(%s): %v", dbPath, err)
	}
	t.Cleanup(func() { _ = st.Close() })

	node := &e2eNodeRuntime{
		st:      st,
		clock:   clock,
		dir:     dir,
		dbPath:  dbPath,
		hubDir:  filepath.Join(dir, "synchub"),
		custody: syncclient.NewMemoryCustody(),
	}

	opts := []desktop.Option{
		desktop.WithAgentVaultDir(func() (string, error) { return filepath.Join(dir, "vault"), nil }),
		desktop.WithSyncHostDataDir(func() (string, error) { return node.hubDir, nil }),
		desktop.WithSyncHostManagerOptions(
			synchub.WithManagerStoreOptions(synchub.WithKDFParams(synchub.KDFParams{
				MemoryKiB:   64,
				Iterations:  1,
				Parallelism: 1,
				KeyLen:      32,
			})),
		),
		desktop.WithSyncClientCustody(node.custody),
	}
	if withGateway {
		opts = append(opts, desktop.WithSyncHostGatewayFactory(func(mgr *synchub.Manager) (http.Handler, error) {
			return rpcgateway.New(node, rpcgateway.GatewayOptions{
				RequireAuth: true,
				AuthFunc:    mgr.HubHandler().AuthenticateRequest,
				AllowReset:  false,
				Events:      mgr.Broker(),
			})
		}))
	}

	node.svc = desktop.New(node, opts...)
	t.Cleanup(func() { _ = node.svc.Close() })
	return node
}

func TestSyncHostClientWidgetsAndPWARPCEndToEnd(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 10, 9, 30, 0, 0, model.Shanghai)
	clock := func() time.Time { return now }

	nodeA := newE2ENode(t, clock, true)
	nodeB := newE2ENode(t, clock, false)

	const password = "vault-e2e-master-password-2026!"

	// 1. Start real synchub.Manager on Desktop Store A with web_enabled=true.
	hostStatus, err := nodeA.svc.SyncHostStart(ctx, desktop.SyncHostStartRequest{
		ListenAddr: "127.0.0.1:0",
		HubName:    "MacBook Pro · 云枢",
		Password:   password,
		WebEnabled: true,
	})
	if err != nil {
		t.Fatalf("SyncHostStart: %v", err)
	}
	if !hostStatus.Running || !hostStatus.Initialized || !hostStatus.WebEnabled || hostStatus.BoundAddr == "" {
		t.Fatalf("unexpected host status: %+v", hostStatus)
	}

	// 2. Verify SyncHostPairingInfo produces valid yunshu-sync://v2 URI + SVG QR + zero secrets.
	pairInfo, err := nodeA.svc.SyncHostPairingInfo(ctx)
	if err != nil {
		t.Fatalf("SyncHostPairingInfo: %v", err)
	}
	if !strings.HasPrefix(pairInfo.URI, "yunshu-sync://v2?data=") {
		t.Fatalf("unexpected pairing URI: %s", pairInfo.URI)
	}
	if !strings.HasPrefix(pairInfo.QRSVG, "<svg ") || !strings.HasSuffix(pairInfo.QRSVG, "</svg>") {
		t.Fatalf("expected valid SVG QR, got prefix %q", pairInfo.QRSVG[:min(40, len(pairInfo.QRSVG))])
	}
	payloadJSON, _ := json.Marshal(pairInfo.Payload)
	lowerPayload := strings.ToLower(string(payloadJSON))
	for _, forbidden := range []string{password, "token", "secret", "data_key", "kek", "auth_proof"} {
		if strings.Contains(lowerPayload, strings.ToLower(forbidden)) {
			t.Fatalf("pairing payload leaked sensitive substring %q: %s", forbidden, payloadJSON)
		}
	}

	parsedURI, err := nodeB.svc.SyncParsePairingURI(pairInfo.URI)
	if err != nil {
		t.Fatalf("SyncParsePairingURI: %v", err)
	}
	if parsedURI.V != 2 || parsedURI.HubID != hostStatus.HubID || len(parsedURI.URLs) == 0 {
		t.Fatalf("unexpected parsed pairing payload: %+v", parsedURI)
	}
	hubURL := parsedURI.URLs[0]

	health, err := nodeB.svc.SyncProbeHub(ctx, hubURL, parsedURI.CertFP)
	if err != nil {
		t.Fatalf("SyncProbeHub(%s): %v", hubURL, err)
	}
	if !health.OK || !health.Initialized || !health.WebEnabled || health.HubID != hostStatus.HubID {
		t.Fatalf("unexpected hub health: %+v", health)
	}

	// 3. Pair Desktop Store A and Mobile Store B.
	statusA, err := nodeA.svc.SyncPair(ctx, syncclient.PairConfig{
		HubURL:     hubURL,
		CertFP:     parsedURI.CertFP,
		Password:   password,
		DeviceName: "MacBook Pro · 桌面端",
		Platform:   "darwin",
	})
	if err != nil {
		t.Fatalf("Store A SyncPair: %v", err)
	}
	if statusA.Mode != "paired" || statusA.DeviceID == "" || statusA.HubID != hostStatus.HubID {
		t.Fatalf("unexpected Store A sync status: %+v", statusA)
	}

	statusB, err := nodeB.svc.SyncPair(ctx, syncclient.PairConfig{
		CandidateURLs: parsedURI.URLs,
		CertFP:        parsedURI.CertFP,
		Password:      password,
		DeviceName:    "iPhone 16 Pro · 移动端",
		Platform:      "ios",
	})
	if err != nil {
		t.Fatalf("Store B SyncPair: %v", err)
	}
	if statusB.Mode != "paired" || statusB.DeviceID == "" || statusB.DeviceID == statusA.DeviceID {
		t.Fatalf("unexpected Store B sync status: %+v", statusB)
	}

	hostDevices, err := nodeA.svc.SyncHostListDevices(ctx)
	if err != nil || len(hostDevices) != 2 {
		t.Fatalf("SyncHostListDevices: len=%d err=%v", len(hostDevices), err)
	}

	// 4. Create ledger entries + budget + goal + subscription on Store A.
	appA, err := nodeA.svc.WriteApp()
	if err != nil {
		t.Fatalf("nodeA.WriteApp: %v", err)
	}
	strPtr := func(v string) *string { return &v }
	int64Ptr := func(v int64) *int64 { return &v }

	entryA1, err := appA.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "e2e-entry-a1",
		OccurredAt:     "2026-12-10T08:30:00+08:00",
		AmountMinor:    18500,
		Currency:       "CNY",
		Direction:      "expense",
		CategoryID:     strPtr("cat_food"),
		MerchantName:   strPtr("瑞幸咖啡"),
		Status:         "pending",
	})
	if err != nil {
		t.Fatalf("RecordEntry A1: %v", err)
	}
	if _, err := appA.ConfirmEntries(ctx, []string{entryA1.EntryID}, app.WriteRequest{
		IdempotencyKey: "e2e-confirm-a1",
	}); err != nil {
		t.Fatalf("ConfirmEntries A1: %v", err)
	}

	entryA2, err := appA.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "e2e-entry-a2",
		OccurredAt:     "2026-12-10T09:00:00+08:00",
		AmountMinor:    3500,
		Currency:       "CNY",
		Direction:      "expense",
		CategoryID:     strPtr("cat_food"),
		MerchantName:   strPtr("便利蜂"),
		Status:         "pending",
	})
	if err != nil {
		t.Fatalf("RecordEntry A2: %v", err)
	}

	if _, err := appA.UpsertBudget(ctx, app.BudgetUpsertRequest{
		Scope:      "overall",
		Month:      "2026-12",
		Currency:   "CNY",
		LimitMinor: 800000,
		WarnPct:    80,
	}); err != nil {
		t.Fatalf("UpsertBudget A: %v", err)
	}

	goalA, err := appA.CreateGoal(ctx, app.GoalWriteRequest{
		IdempotencyKey:    "e2e-goal-a",
		Name:              "东京旅行",
		TargetDate:        "2027-06-01",
		TargetAmountMinor: int64Ptr(1500000),
	})
	if err != nil {
		t.Fatalf("CreateGoal A: %v", err)
	}

	subA, err := appA.CreateSubscription(ctx, app.SubscriptionWriteRequest{
		IdempotencyKey: "e2e-sub-a",
		MerchantName:   "iCloud+",
		PriceMinor:     int64Ptr(2100),
		BillingPeriod:  "monthly",
		NextRenewalAt:  strPtr("2026-12-13"),
	})
	if err != nil {
		t.Fatalf("CreateSubscription A: %v", err)
	}

	// Push from A -> Pull on B.
	pushA, err := nodeA.svc.SyncPushPull(ctx)
	if err != nil {
		t.Fatalf("Store A SyncPushPull: %v", err)
	}
	if pushA.PushedCount < 5 || pushA.HeadSeq == 0 {
		t.Fatalf("expected Store A to push all changes, got %+v", pushA)
	}

	pullB, err := nodeB.svc.SyncPushPull(ctx)
	if err != nil {
		t.Fatalf("Store B SyncPushPull: %v", err)
	}
	if pullB.PulledCount < 5 || pullB.AppliedCount < 5 {
		t.Fatalf("expected Store B to pull and apply all entities, got %+v", pullB)
	}

	// Verify Store B hydrated all entities + valid audit chain.
	appB, err := nodeB.svc.ReadApp()
	if err != nil {
		t.Fatalf("nodeB.ReadApp: %v", err)
	}
	entriesB, err := appB.QueryEntries(ctx, app.EntryQuery{PageSize: 50})
	if err != nil {
		t.Fatalf("QueryEntries B: %v", err)
	}
	foundA1, foundA2 := false, false
	for _, it := range entriesB.Items {
		if it.EntryID == entryA1.EntryID && it.AmountMinor == 18500 && it.Status == "confirmed" {
			foundA1 = true
		}
		if it.EntryID == entryA2.EntryID && it.AmountMinor == 3500 && it.Status == "pending" {
			foundA2 = true
		}
	}
	if !foundA1 || !foundA2 {
		t.Fatalf("Store B missing synced entries: foundA1=%v foundA2=%v items=%+v", foundA1, foundA2, entriesB.Items)
	}

	budgetsB, err := appB.BudgetStatus(ctx, "2026-12")
	if err != nil || budgetsB.Overall == nil || budgetsB.Overall.LimitMinor != 800000 {
		t.Fatalf("Store B missing synced budget: %+v err=%v", budgetsB, err)
	}

	goalsB, err := appB.ListGoals(ctx, app.ListGoalsQuery{})
	if err != nil || goalsB.Total != 1 || goalsB.Items[0].GoalID != goalA.GoalID || goalsB.Items[0].TargetAmountMinor == nil || *goalsB.Items[0].TargetAmountMinor != 1500000 {
		t.Fatalf("Store B missing synced goal: %+v err=%v", goalsB, err)
	}

	subsB, err := appB.ListSubscriptions(ctx, app.ListSubscriptionsQuery{LifecycleStatus: "all"})
	if err != nil || subsB.Total != 1 || subsB.Items[0].SubscriptionID != subA.SubscriptionID || subsB.Items[0].PriceMinor == nil || *subsB.Items[0].PriceMinor != 2100 {
		t.Fatalf("Store B missing synced subscription: %+v err=%v", subsB, err)
	}

	auditB, err := nodeB.svc.VerifyAuditChain()
	if err != nil || !auditB.Valid {
		t.Fatalf("Store B audit chain invalid: %+v err=%v", auditB, err)
	}

	// 5. Record entry on Mobile Store B -> PushPull B -> PushPull A -> verify A receives it.
	writeAppB, err := nodeB.svc.WriteApp()
	if err != nil {
		t.Fatalf("nodeB.WriteApp: %v", err)
	}
	entryB1, err := writeAppB.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "e2e-entry-b1",
		OccurredAt:     "2026-12-10T09:15:00+08:00",
		AmountMinor:    4200,
		Currency:       "CNY",
		Direction:      "expense",
		CategoryID:     strPtr("cat_transport"),
		MerchantName:   strPtr("地铁通勤"),
		Status:         "pending",
	})
	if err != nil {
		t.Fatalf("RecordEntry B1: %v", err)
	}
	if _, err := writeAppB.ConfirmEntries(ctx, []string{entryB1.EntryID}, app.WriteRequest{
		IdempotencyKey: "e2e-confirm-b1",
	}); err != nil {
		t.Fatalf("ConfirmEntries B1: %v", err)
	}

	pushB, err := nodeB.svc.SyncPushPull(ctx)
	if err != nil || pushB.PushedCount == 0 {
		t.Fatalf("Store B push failed: %+v err=%v", pushB, err)
	}
	pullA, err := nodeA.svc.SyncPushPull(ctx)
	if err != nil || pullA.PulledCount == 0 || pullA.AppliedCount == 0 {
		t.Fatalf("Store A pull failed: %+v err=%v", pullA, err)
	}

	readAppA, _ := nodeA.svc.ReadApp()
	entriesA, err := readAppA.QueryEntries(ctx, app.EntryQuery{PageSize: 50})
	if err != nil {
		t.Fatalf("QueryEntries A: %v", err)
	}
	foundB1 := false
	for _, it := range entriesA.Items {
		if it.EntryID == entryB1.EntryID && it.AmountMinor == 4200 && it.Status == "confirmed" {
			foundB1 = true
		}
	}
	if !foundB1 {
		t.Fatalf("Store A did not receive mobile entry %s", entryB1.EntryID)
	}
	if auditA, err := nodeA.svc.VerifyAuditChain(); err != nil || !auditA.Valid {
		t.Fatalf("Store A audit chain invalid: %+v err=%v", auditA, err)
	}

	// 6. Widgets snapshot on Store B: verify exact minor amounts, then enable privacy_masked=true -> zero plaintext amounts in JSON.
	snapUnmasked, err := nodeB.svc.WidgetsGetSnapshot(ctx)
	if err != nil {
		t.Fatalf("WidgetsGetSnapshot unmasked: %v", err)
	}
	if snapUnmasked.PrivacyMasked {
		t.Fatalf("expected privacy_masked=false initially")
	}
	if snapUnmasked.Today.MonthExpenseMinor == nil || *snapUnmasked.Today.MonthExpenseMinor != 22700 {
		t.Fatalf("expected month_expense_minor=22700 (18500+4200), got %v", snapUnmasked.Today.MonthExpenseMinor)
	}
	if snapUnmasked.Today.PendingCount != 1 {
		t.Fatalf("expected pending_count=1, got %d", snapUnmasked.Today.PendingCount)
	}
	if snapUnmasked.Plan.LimitMinor == nil || *snapUnmasked.Plan.LimitMinor != 800000 {
		t.Fatalf("expected budget limit_minor=800000, got %v", snapUnmasked.Plan.LimitMinor)
	}
	if snapUnmasked.SyncSummary.Mode != "paired" {
		t.Fatalf("expected widget sync_summary.mode=paired, got %+v", snapUnmasked.SyncSummary)
	}

	if _, err := nodeB.svc.WidgetsUpdatePrefs(ctx, widgets.WidgetPrefs{
		PrivacyMasked: true,
		Currency:      "CNY",
	}); err != nil {
		t.Fatalf("WidgetsUpdatePrefs privacy_masked=true: %v", err)
	}
	snapMasked, err := nodeB.svc.WidgetsGetSnapshot(ctx)
	if err != nil {
		t.Fatalf("WidgetsGetSnapshot masked: %v", err)
	}
	maskedJSON, err := json.Marshal(snapMasked)
	if err != nil {
		t.Fatalf("marshal masked snapshot: %v", err)
	}
	if !snapMasked.PrivacyMasked || !strings.Contains(string(maskedJSON), "••••") {
		t.Fatalf("expected privacy masked snapshot, got %s", maskedJSON)
	}
	// Strip random hex identifiers before scanning for leaked numeric amounts so random IDs cannot collide.
	scrubbed := string(maskedJSON)
	for _, b := range snapMasked.UpcomingBills {
		scrubbed = strings.ReplaceAll(scrubbed, b.ID, "<id>")
	}
	for _, e := range snapMasked.RecentEntries {
		scrubbed = strings.ReplaceAll(scrubbed, e.EntryID, "<id>")
	}
	scrubbed = strings.ReplaceAll(scrubbed, snapMasked.ContentRev, "<rev>")
	for _, leak := range []string{"22700", "227.00", "18500", "185.00", "800000", "8,000.00", "4200", "42.00", "3500", "2100", "_minor"} {
		if strings.Contains(scrubbed, leak) {
			t.Fatalf("privacy-masked widget snapshot leaked plaintext amount %q: %s", leak, maskedJSON)
		}
	}

	// Desktop WidgetsScanQRCode returns structured YUNSHU_UNSUPPORTED error.
	if _, err := nodeB.svc.WidgetsScanQRCode(ctx); err == nil || app.ErrorCode(err) != "YUNSHU_UNSUPPORTED" {
		t.Fatalf("expected YUNSHU_UNSUPPORTED on desktop ScanQRCode, got err=%v code=%q", err, app.ErrorCode(err))
	}

	// 7. Authenticated PWA RPC Gateway + Shortcuts Quick Capture.
	httpClient := &http.Client{Timeout: 5 * time.Second}

	// Unauthenticated POST /api/rpc/Ledger/Today must return 401.
	unauthResp, err := httpClient.Post(hubURL+"/api/rpc/Ledger/Today", "application/json", strings.NewReader("[]"))
	if err != nil {
		t.Fatalf("unauthenticated RPC POST: %v", err)
	}
	unauthResp.Body.Close()
	if unauthResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated RPC, got %d", unauthResp.StatusCode)
	}

	// Negative: legacy plaintext password pairing is rejected by default in Remote Login v3 (403 YUNSHU_WEB_DISABLED).
	legacyBody, _ := json.Marshal(synchub.PairRequest{
		Password:   password,
		DeviceName: "Legacy Safari PWA",
		Platform:   "web",
	})
	legacyResp, err := httpClient.Post(hubURL+"/v1/vault/pair", "application/json", bytes.NewReader(legacyBody))
	if err != nil {
		t.Fatalf("legacy plaintext /v1/vault/pair: %v", err)
	}
	legacyResp.Body.Close()
	if legacyResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for default-deny legacy plaintext pair, got %d", legacyResp.StatusCode)
	}

	// Pair a PWA session via zero-plaintext challenge-response (POST /v1/auth/challenge -> /v1/vault/pair).
	chgResp, err := httpClient.Post(hubURL+"/v1/auth/challenge", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatalf("PWA /v1/auth/challenge: %v", err)
	}
	var chg synchub.AuthChallengeResponse
	if err := json.NewDecoder(chgResp.Body).Decode(&chg); err != nil {
		chgResp.Body.Close()
		t.Fatalf("decode challenge response: %v", err)
	}
	chgResp.Body.Close()
	if chgResp.StatusCode != http.StatusOK || chg.ChallengeID == "" || chg.Nonce == "" {
		t.Fatalf("challenge failed: status=%d resp=%+v", chgResp.StatusCode, chg)
	}
	saltBytes, err := base64.RawURLEncoding.DecodeString(chg.KDFSalt)
	if err != nil {
		t.Fatalf("decode kdf_salt: %v", err)
	}
	authKey, _, err := synchub.DeriveFromPassword(password, saltBytes, chg.KDFParams)
	if err != nil {
		t.Fatalf("DeriveFromPassword: %v", err)
	}
	proofHMAC, err := synchub.ComputePairV3HMAC(authKey, chg.HubID, chg.Nonce)
	if err != nil {
		t.Fatalf("ComputePairV3HMAC: %v", err)
	}
	pairBody, _ := json.Marshal(synchub.PairRequestV3{
		AuthProof:     base64.RawURLEncoding.EncodeToString(authKey),
		AuthProofHMAC: base64.RawURLEncoding.EncodeToString(proofHMAC),
		ChallengeID:   chg.ChallengeID,
		Nonce:         chg.Nonce,
		DeviceName:    "Safari PWA",
		Platform:      "web",
	})
	pwaPairResp, err := httpClient.Post(hubURL+"/v1/vault/pair", "application/json", bytes.NewReader(pairBody))
	if err != nil {
		t.Fatalf("PWA /v1/vault/pair: %v", err)
	}
	var pwaSession synchub.PairResponse
	if err := json.NewDecoder(pwaPairResp.Body).Decode(&pwaSession); err != nil {
		pwaPairResp.Body.Close()
		t.Fatalf("decode PWA pair response: %v", err)
	}
	pwaPairResp.Body.Close()
	if pwaPairResp.StatusCode != http.StatusOK || pwaSession.AccessToken == "" {
		t.Fatalf("PWA pair failed: status=%d resp=%+v", pwaPairResp.StatusCode, pwaSession)
	}

	// Authenticated POST /api/rpc/Ledger/Today -> 200 OK.
	callAuthRPC := func(path string, payload string) *http.Response {
		t.Helper()
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, hubURL+path, strings.NewReader(payload))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+pwaSession.AccessToken)
		resp, err := httpClient.Do(req)
		if err != nil {
			t.Fatalf("POST %s: %v", path, err)
		}
		return resp
	}

	for _, rpcPath := range []string{
		"/api/rpc/Ledger/Today",
		"/api/rpc/SyncHost/Status",
		"/api/rpc/Sync/Status",
		"/api/rpc/Widgets/GetSnapshot",
	} {
		resp := callAuthRPC(rpcPath, "[]")
		if resp.StatusCode != http.StatusOK {
			resp.Body.Close()
			t.Fatalf("expected 200 for authenticated %s, got %d", rpcPath, resp.StatusCode)
		}
		resp.Body.Close()
	}

	// Authenticated Shortcuts Quick Capture -> 200 OK + pending entry.
	scResp := callAuthRPC("/v1/shortcuts/quick-capture", `{"text":"星巴克 36 咖啡","idempotency_key":"sc_e2e_1"}`)
	var scOut synchub.ShortcutsQuickCaptureResponse
	if err := json.NewDecoder(scResp.Body).Decode(&scOut); err != nil {
		scResp.Body.Close()
		t.Fatalf("decode shortcuts response: %v", err)
	}
	scResp.Body.Close()
	if scResp.StatusCode != http.StatusOK || scOut.AmountMinor != 3600 || scOut.Status != "pending" {
		t.Fatalf("unexpected shortcuts response: status=%d out=%+v", scResp.StatusCode, scOut)
	}

	// Toggling WebEnabled=false immediately blocks PWA RPC with 403 YUNSHU_WEB_DISABLED.
	if stOff, err := nodeA.svc.SyncHostSetWebEnabled(ctx, false); err != nil || stOff.WebEnabled {
		t.Fatalf("SyncHostSetWebEnabled(false): %+v err=%v", stOff, err)
	}
	blockedResp := callAuthRPC("/api/rpc/Ledger/Today", "[]")
	blockedResp.Body.Close()
	if blockedResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 when web_enabled=false, got %d", blockedResp.StatusCode)
	}

	// 8. Verify refresh token wire compatibility by forcing a fresh client instance on Store B (cold access token).
	nodeB2 := newE2ENode(t, clock, false)
	// Reuse Store B's DB and custody (simulating app restart with refresh token only).
	_ = nodeB2.st.Close()
	nodeB2.st = nodeB.st
	_ = nodeB2.svc.Close()
	nodeB2.svc = desktop.New(nodeB2, desktop.WithSyncClientCustody(nodeB.custody))
	t.Cleanup(func() { _ = nodeB2.svc.Close() })
	if _, err := nodeB2.svc.SyncPushPull(ctx); err != nil {
		t.Fatalf("Store B PushPull after cold restart (token refresh): %v", err)
	}

	// 9. Revoke Mobile Store B device from Store A -> Store B next PushPull fails with device revoked!
	if err := nodeA.svc.SyncRevokeDevice(ctx, statusB.DeviceID); err != nil {
		t.Fatalf("SyncRevokeDevice(%s): %v", statusB.DeviceID, err)
	}
	if _, err := nodeB.svc.SyncPushPull(ctx); err == nil {
		t.Fatalf("expected Store B SyncPushPull to fail after revocation")
	} else if !errors.Is(err, syncclient.ErrDeviceRevoked) || app.ErrorCode(err) != "YUNSHU_DEVICE_REVOKED" {
		t.Fatalf("expected ErrDeviceRevoked/YUNSHU_DEVICE_REVOKED, got err=%v code=%q", err, app.ErrorCode(err))
	}
	revokedStatus, err := nodeB.svc.SyncStatus(ctx)
	if err != nil || revokedStatus.Status != "revoked" {
		t.Fatalf("expected Store B status=revoked, got %+v err=%v", revokedStatus, err)
	}

	// 10. Stop host cleanly.
	stopped, err := nodeA.svc.SyncHostStop(ctx)
	if err != nil {
		t.Fatalf("SyncHostStop: %v", err)
	}
	if stopped.Running || !stopped.Initialized {
		t.Fatalf("expected stopped host with initialized=true, got %+v", stopped)
	}
}

func TestSyncHostAndClientNegativeEdges(t *testing.T) {
	ctx := context.Background()
	now := time.Date(2026, 12, 10, 9, 30, 0, 0, model.Shanghai)
	node := newE2ENode(t, func() time.Time { return now }, false)

	// Uninitialized host status should report running=false, initialized=false without error.
	st, err := node.svc.SyncHostStatus(ctx)
	if err != nil || st.Running || st.Initialized {
		t.Fatalf("unexpected initial SyncHostStatus: %+v err=%v", st, err)
	}

	// PairingInfo before vault initialization fails with YUNSHU_NOT_FOUND.
	if _, err := node.svc.SyncHostPairingInfo(ctx); err == nil || app.ErrorCode(err) != app.CodeNotFound {
		t.Fatalf("expected YUNSHU_NOT_FOUND before password init, got err=%v code=%q", err, app.ErrorCode(err))
	}

	// Empty password rejected.
	if _, err := node.svc.SyncHostSetPassword(ctx, desktop.SyncHostSetPasswordRequest{Password: "   "}); err == nil || app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("expected invalid argument for empty password, got err=%v code=%q", err, app.ErrorCode(err))
	}

	// Unpaired SyncPushPull fails with ErrNotPaired.
	if _, err := node.svc.SyncPushPull(ctx); !errors.Is(err, syncclient.ErrNotPaired) {
		t.Fatalf("expected ErrNotPaired, got %v", err)
	}

	// Malformed pairing URI rejected.
	if _, err := node.svc.SyncParsePairingURI("yunshu-sync://v1?data=abc"); !errors.Is(err, syncclient.ErrInvalidPairingURI) {
		t.Fatalf("expected ErrInvalidPairingURI, got %v", err)
	}
}
