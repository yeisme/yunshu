package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"path/filepath"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/planning"
	"yunshu/internal/store"
)

func openV06TestServer(t *testing.T, policy Policy) (*Server, *app.App, *store.Store, string) {
	t.Helper()
	dbPath := filepath.Join(t.TempDir(), "mcp_v06.db")
	st, err := store.OpenStore(dbPath)
	if err != nil {
		t.Fatalf("OpenStore: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	clock := func() time.Time { return testFixedClock }
	a := app.New(st,
		app.WithClock(clock),
		app.WithConfig(app.Config{
			DefaultCurrency:   "CNY",
			DefaultEntrypoint: "mcp",
			DefaultActorType:  "agent",
			DefaultActorID:    policy.ActorID,
		}),
	)
	srv, err := NewServerWithOptions(a, policy, clock, ServerOptions{
		Store:  st,
		DBPath: dbPath,
	})
	if err != nil {
		t.Fatalf("NewServerWithOptions: %v", err)
	}
	return srv, a, st, dbPath
}

func makeTestPNGBase64(t *testing.T) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 4, 4))
	img.Set(1, 1, color.RGBA{R: 50, G: 100, B: 200, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(buf.Bytes())
}

func TestMCPV06All12NewToolsRoundTripAndPermissions(t *testing.T) {
	ctx := context.Background()
	policy := Policy{
		Role:          "owner",
		AllowedLevels: map[string]bool{"R": true, "D": true},
		TransportMode: "local_stdio",
		ActorID:       "v06-agent",
	}
	srv, a, st, _ := openV06TestServer(t, policy)

	// 1. Seed domain fixtures.
	expRec, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "v06-mcp-exp",
		OccurredAt:     "2026-11-10T10:00:00+08:00",
		AmountMinor:    150000,
		Currency:       "CNY",
		Direction:      "expense",
		MerchantName:   strp("差旅酒店"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{expRec.EntryID}, app.WriteRequest{
		IdempotencyKey:    "v06-mcp-exp-c",
		ExpectedRevisions: map[string]int{expRec.EntryID: expRec.Revision},
	}); err != nil {
		t.Fatal(err)
	}
	incRec, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "v06-mcp-inc",
		OccurredAt:     "2026-11-20T10:00:00+08:00",
		AmountMinor:    150000,
		Currency:       "CNY",
		Direction:      "income",
		MerchantName:   strp("报销回款"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{incRec.EntryID}, app.WriteRequest{
		IdempotencyKey:    "v06-mcp-inc-c",
		ExpectedRevisions: map[string]int{incRec.EntryID: incRec.Revision},
	}); err != nil {
		t.Fatal(err)
	}
	claimRes, err := a.CreateReimbursementClaim(ctx, app.ReimbursementClaimCreateRequest{
		IdempotencyKey: "v06-mcp-claim",
		Title:          "北京出差",
		Counterparty:   strp("云枢公司"),
		Currency:       "CNY",
	})
	if err != nil {
		t.Fatal(err)
	}
	addedRes, err := a.AddReimbursementItem(ctx, claimRes.ClaimID, app.ReimbursementItemAddRequest{
		IdempotencyKey:   "v06-mcp-claim-item",
		ExpectedRevision: claimRes.Revision,
		EntryID:          expRec.EntryID,
		ClaimedMinor:     150000,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.TransitionReimbursementClaim(ctx, claimRes.ClaimID, app.ReimbursementTransitionRequest{
		IdempotencyKey:   "v06-mcp-claim-submit",
		ExpectedRevision: addedRes.Revision,
		TargetStatus:     "submitted",
	}); err != nil {
		t.Fatal(err)
	}

	if _, err := a.RecordFXSnapshot(ctx, app.FXSnapshotWriteRequest{
		IdempotencyKey:    "v06-mcp-fx-seed",
		BaseCurrency:      "USD",
		QuoteCurrency:     "CNY",
		RateNum:           725,
		RateDen:           100,
		RateRef:           "ecb-seed",
		RateTimestamp:     "2026-11-25T09:00:00+08:00",
		StaleAfterSeconds: 86400,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.CreateAsset(ctx, app.AssetCreateRequest{
		IdempotencyKey:   "v06-mcp-ast",
		Name:             "招商银行活期",
		AssetClass:       "cash",
		Liquidity:        "liquid",
		MarketValueMinor: 800000,
		Currency:         "CNY",
		Note:             "敏感账户尾号8888",
	}); err != nil {
		t.Fatal(err)
	}
	targetAmt := int64(500000)
	prio := 1
	if _, err := a.CreateGoal(ctx, app.GoalWriteRequest{
		IdempotencyKey:    "v06-mcp-goal",
		Name:              "旅行基金",
		Currency:          "CNY",
		TargetDate:        "2027-06-01",
		FundsNeededBy:     "2027-05-01",
		TargetAmountMinor: &targetAmt,
		PriorityRank:      &prio,
		Status:            "active",
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.AttachFile(ctx, app.AttachRequest{
		EntityType:   "entry",
		EntityID:     expRec.EntryID,
		Role:         "receipt",
		Caption:      "电子发票",
		OrigFilename: "invoice.png",
		DataBase64:   makeTestPNGBase64(t),
	}); err != nil {
		t.Fatal(err)
	}
	acct, err := a.CreateAccount(ctx, app.AccountWriteRequest{
		IdempotencyKey: "v06-mcp-acct",
		Name:           "招商储蓄卡",
		AccountType:    "bank",
		Currency:       "CNY",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := st.WithTx(ctx, func(tx *sql.Tx) error {
		nowStr := testFixedClock.Format(time.RFC3339)
		aud, err := (&app.SQLAuditWriter{}).Append(ctx, tx, app.AuditRecord{
			TraceID:        "seed-abs",
			ActorID:        "owner",
			ActorType:      "user",
			Entrypoint:     "cli",
			Action:         "balance_snapshot.create",
			PermissionUsed: "C",
			ResourceRefs:   []string{"abs_v06_1"},
			IdempotencyKey: "seed-abs-1",
			AfterHash:      "sha256:seed",
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}
		if err := store.InsertBalanceSnapshotTx(ctx, tx, store.BalanceSnapshotRecord{
			SnapshotID:        "abs_v06_1",
			AccountID:         acct.AccountID,
			AsOf:              nowStr,
			AsOfEpochMS:       testFixedClock.UnixMilli(),
			BalanceMinor:      800000,
			Currency:          "CNY",
			SourceRef:         "manual:cmb",
			StaleAfterSeconds: 7 * 86400,
			AuditID:           aud.AuditID,
			CreatedAt:         nowStr,
		}); err != nil {
			return err
		}
		return store.UpsertRecurringCashflowTx(ctx, tx, store.RecurringCashflowRecord{
			RecurringID: "rcf_v06_rent",
			Kind:        "expense",
			Label:       "房租",
			AmountMinor: 300000,
			Currency:    "CNY",
			Cadence:     "monthly",
			AnchorDate:  "2026-11-28",
			Status:      "active",
			CreatedAt:   nowStr,
			UpdatedAt:   nowStr,
		})
	}); err != nil {
		t.Fatal(err)
	}

	// 2. initialize + tools/list -> R+D tools (C-level tools filtered out).
	initResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "init", "method": "initialize",
		"params": map[string]any{"protocolVersion": "2025-06-18"},
	})
	if initResp.Error != nil {
		t.Fatalf("initialize error: %+v", initResp.Error)
	}
	listResp := sendRPC(t, srv, map[string]any{"jsonrpc": "2.0", "id": "list", "method": "tools/list"})
	rawList, _ := json.Marshal(listResp.Result)
	var tlr toolsListResult
	if err := json.Unmarshal(rawList, &tlr); err != nil || len(tlr.Tools) != 53+expectedV20Count("RD") {
		t.Fatalf("tools/list under R+D policy catalog mismatch, got %d (err=%v)", len(tlr.Tools), err)
	}

	// 3. Call all 8 new R tools.
	cfResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "cf", "method": "tools/call",
		"params": map[string]any{"name": toolCashflowForecast, "arguments": map[string]any{"horizon_days": 30}},
	})
	_, cfEnv := decodeToolCallEnvelope[mcpCashflowForecastData](t, cfResp)
	if cfEnv.Data.StartingBalanceMinor == nil || *cfEnv.Data.StartingBalanceMinor != 800000 || len(cfEnv.Data.Days) != 30 {
		t.Fatalf("cashflow.forecast unexpected: %+v", cfEnv.Data)
	}
	if len(cfEnv.Data.Events) == 0 || !cfEnv.Data.Events[0].Label.Untrusted {
		t.Fatalf("cashflow event label must be marked untrusted_text: %+v", cfEnv.Data.Events)
	}

	reimbListResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "rl", "method": "tools/call",
		"params": map[string]any{"name": toolReimbursementList, "arguments": map[string]any{"status": "in_transit"}},
	})
	_, reimbListEnv := decodeToolCallEnvelope[reimbursementListData](t, reimbListResp)
	if reimbListEnv.Data.Total != 1 || !reimbListEnv.Data.Items[0].Title.Untrusted {
		t.Fatalf("reimbursement.list unexpected: %+v", reimbListEnv.Data)
	}

	fxListResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "fxl", "method": "tools/call",
		"params": map[string]any{"name": toolFXList, "arguments": map[string]any{"base_currency": "USD", "quote_currency": "CNY"}},
	})
	_, fxListEnv := decodeToolCallEnvelope[fxListData](t, fxListResp)
	if fxListEnv.Data.Total != 1 || !fxListEnv.Data.Items[0].RateRef.Untrusted {
		t.Fatalf("fx.list unexpected: %+v", fxListEnv.Data)
	}

	balResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "bal", "method": "tools/call",
		"params": map[string]any{"name": toolBalanceSnapshot, "arguments": map[string]any{}},
	})
	_, balEnv := decodeToolCallEnvelope[mcpBalanceSnapshotData](t, balResp)
	if len(balEnv.Data.Assets) != 1 || !balEnv.Data.Assets[0].Name.Untrusted || !balEnv.Data.Assets[0].NoteRedacted {
		t.Fatalf("balance.snapshot unexpected: %+v", balEnv.Data.Assets)
	}

	goalsResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "gl", "method": "tools/call",
		"params": map[string]any{"name": toolGoalsList, "arguments": map[string]any{}},
	})
	_, goalsEnv := decodeToolCallEnvelope[goalsListData](t, goalsResp)
	if goalsEnv.Data.Total != 1 || !goalsEnv.Data.Items[0].Name.Untrusted {
		t.Fatalf("goals.list unexpected: %+v", goalsEnv.Data)
	}

	shockResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "shk", "method": "tools/call",
		"params": map[string]any{"name": toolShockPreview, "arguments": map[string]any{"income_stop_months": 3, "one_off_minor": 100000}},
	})
	_, shockEnv := decodeToolCallEnvelope[planning.ShockResult](t, shockResp)
	if shockEnv.Formula != "plan-shock-v1" || shockEnv.Data.LiquidMinor != 700000 {
		t.Fatalf("shock.preview unexpected: %+v", shockEnv)
	}

	attResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "att", "method": "tools/call",
		"params": map[string]any{"name": toolAttachmentsList, "arguments": map[string]any{"entity_type": "entry", "entity_id": expRec.EntryID}},
	})
	_, attEnv := decodeToolCallEnvelope[attachmentsListData](t, attResp)
	if attEnv.Data.Total != 1 || !attEnv.Data.Items[0].Caption.Untrusted || !attEnv.Data.Items[0].OrigFilename.Untrusted {
		t.Fatalf("attachments.list unexpected: %+v", attEnv.Data)
	}

	archCandResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "ac", "method": "tools/call",
		"params": map[string]any{"name": toolArchiveCandidates, "arguments": map[string]any{}},
	})
	_, archCandEnv := decodeToolCallEnvelope[archiveCandidatesData](t, archCandResp)
	if archCandEnv.Data.ArchiveDir == "" {
		t.Fatalf("archive.candidates missing archive_dir: %+v", archCandEnv.Data)
	}

	// 4. Call all 4 new D tools (verify drafts only, no auto-confirm, idempotency).
	qcResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "qc", "method": "tools/call",
		"params": map[string]any{
			"name": toolQuickCaptureDraft,
			"arguments": map[string]any{
				"text":            "昨天 瑞幸 28.5 咖啡",
				"idempotency_key": "v06-qc-1",
			},
		},
	})
	_, qcEnv := decodeToolCallEnvelope[quickCaptureDraftData](t, qcResp)
	if qcEnv.Data.Status != "pending" || qcEnv.Data.Entry.Status != "pending" || qcEnv.Data.Entry.AmountMinor != 2850 {
		t.Fatalf("quick_capture.draft must create pending draft 2850, got %+v", qcEnv.Data)
	}
	if !qcEnv.Data.Input.Untrusted || len(qcEnv.Data.Tokens) == 0 || !qcEnv.Data.Tokens[0].Text.Untrusted {
		t.Fatalf("quick_capture input/tokens must be untrusted_text: %+v", qcEnv.Data)
	}

	// reimbursement.draft_settlement creates draft without settling claim!
	settleDraftResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "rds", "method": "tools/call",
		"params": map[string]any{
			"name": toolReimbursementDraftSettle,
			"arguments": map[string]any{
				"claim_id":        claimRes.ClaimID,
				"entry_id":        incRec.EntryID,
				"settled_minor":   150000,
				"idempotency_key": "v06-rds-1",
			},
		},
	})
	_, settleDraftEnv := decodeToolCallEnvelope[reimbursementDraftSettlementData](t, settleDraftResp)
	if settleDraftEnv.Data.Status != "pending" || settleDraftEnv.Data.ClaimBalanceMinor != 150000 || !settleDraftEnv.Data.RequiredConfirmation.Required {
		t.Fatalf("reimbursement.draft_settlement unexpected: %+v", settleDraftEnv.Data)
	}
	claimAfter, err := a.GetReimbursementClaim(ctx, claimRes.ClaimID)
	if err != nil || claimAfter.Status != "submitted" || claimAfter.SettledMinor != 0 {
		t.Fatalf("D-level draft_settlement must NOT auto-settle claim: %+v (err=%v)", claimAfter, err)
	}

	// Exceeding claim balance fails with YUNSHU_REIMBURSEMENT_EXCEEDED.
	exceedResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "rds-exceed", "method": "tools/call",
		"params": map[string]any{
			"name": toolReimbursementDraftSettle,
			"arguments": map[string]any{
				"claim_id":        claimRes.ClaimID,
				"entry_id":        incRec.EntryID,
				"settled_minor":   999999,
				"idempotency_key": "v06-rds-exceed",
			},
		},
	})
	if errEnv := decodeErrorEnvelope(t, exceedResp); errEnv.Error.Code != app.CodeReimbursementExceeded {
		t.Fatalf("expected YUNSHU_REIMBURSEMENT_EXCEEDED, got %+v", errEnv.Error)
	}

	// fx.draft_snapshot creates draft without adding confirmed fx_rate_snapshot!
	fxDraftResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "fxd", "method": "tools/call",
		"params": map[string]any{
			"name": toolFXDraftSnapshot,
			"arguments": map[string]any{
				"base_currency":       "EUR",
				"quote_currency":      "CNY",
				"rate_num":            780,
				"rate_den":            100,
				"rate_ref":            "ecb-daily",
				"rate_timestamp":      "2026-11-25T09:00:00+08:00",
				"stale_after_seconds": 86400,
				"idempotency_key":     "v06-fxd-1",
			},
		},
	})
	_, fxDraftEnv := decodeToolCallEnvelope[fxDraftSnapshotData](t, fxDraftResp)
	if fxDraftEnv.Data.Status != "pending" || !fxDraftEnv.Data.RateRef.Untrusted || fxDraftEnv.Data.RoundingMode != "half_away_from_zero" {
		t.Fatalf("fx.draft_snapshot unexpected: %+v", fxDraftEnv.Data)
	}
	eurSnaps, err := a.ListFXSnapshots(ctx, "EUR", "CNY")
	if err != nil || len(eurSnaps) != 0 {
		t.Fatalf("D-level fx.draft_snapshot must NOT confirm FX snapshot: %+v (err=%v)", eurSnaps, err)
	}

	// archive.export creates .ysarchive.zip bundle idempotently.
	archExpResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "ae", "method": "tools/call",
		"params": map[string]any{
			"name":      toolArchiveExport,
			"arguments": map[string]any{"idempotency_key": "v06-ae-1"},
		},
	})
	_, archExpEnv := decodeToolCallEnvelope[archiveExportData](t, archExpResp)
	if archExpEnv.Data.ArchiveFile == "" || archExpEnv.Data.AttachmentCount != 2 || archExpEnv.Data.Receipt.IdempotentReplay {
		t.Fatalf("archive.export unexpected: %+v", archExpEnv.Data)
	}
	archExpReplay := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "ae-replay", "method": "tools/call",
		"params": map[string]any{
			"name":      toolArchiveExport,
			"arguments": map[string]any{"idempotency_key": "v06-ae-1"},
		},
	})
	_, archExpReplayEnv := decodeToolCallEnvelope[archiveExportData](t, archExpReplay)
	if !archExpReplayEnv.Data.Receipt.IdempotentReplay || archExpReplayEnv.Data.ArchivePath != archExpEnv.Data.ArchivePath {
		t.Fatalf("archive.export replay mismatch: %+v", archExpReplayEnv.Data)
	}

	// 5. Verify R-only policy allows R tools and denies all 4 new D tools!
	rOnlySrv, _, _, _ := openV06TestServer(t, Policy{
		Role:          "agent",
		AllowedLevels: map[string]bool{"R": true},
		TransportMode: "local_stdio",
		ActorID:       "r-only-agent",
	})
	for _, rTool := range []struct {
		name string
		args map[string]any
	}{
		{toolCashflowForecast, map[string]any{}},
		{toolReimbursementList, map[string]any{}},
		{toolFXList, map[string]any{}},
		{toolBalanceSnapshot, map[string]any{}},
		{toolGoalsList, map[string]any{}},
		{toolShockPreview, map[string]any{}},
		{toolAttachmentsList, map[string]any{"entity_type": "entry", "entity_id": "led_none"}},
		{toolArchiveCandidates, map[string]any{}},
	} {
		resp := sendRPC(t, rOnlySrv, map[string]any{
			"jsonrpc": "2.0", "id": "ro-" + rTool.name, "method": "tools/call",
			"params": map[string]any{"name": rTool.name, "arguments": rTool.args},
		})
		_, env := decodeToolCallEnvelope[any](t, resp)
		if env.State == model.StateError {
			t.Fatalf("R-only policy should allow %s, got error %+v", rTool.name, env.Error)
		}
	}
	for _, dTool := range []struct {
		name string
		args map[string]any
	}{
		{toolQuickCaptureDraft, map[string]any{"text": "瑞幸 18", "idempotency_key": "d1"}},
		{toolReimbursementDraftSettle, map[string]any{"claim_id": "rc_1", "entry_id": "led_1", "settled_minor": 100, "idempotency_key": "d2"}},
		{toolFXDraftSnapshot, map[string]any{"base_currency": "USD", "quote_currency": "CNY", "rate_num": 725, "rate_den": 100, "rate_ref": "x", "rate_timestamp": "2026-11-25T09:00:00+08:00", "stale_after_seconds": 60, "idempotency_key": "d3"}},
		{toolArchiveExport, map[string]any{"idempotency_key": "d4"}},
	} {
		resp := sendRPC(t, rOnlySrv, map[string]any{
			"jsonrpc": "2.0", "id": "ro-deny-" + dTool.name, "method": "tools/call",
			"params": map[string]any{"name": dTool.name, "arguments": dTool.args},
		})
		if env := decodeErrorEnvelope(t, resp); env.Error.Code != app.CodePermissionDenied {
			t.Fatalf("R-only policy must deny %s with YUNSHU_PERMISSION_DENIED, got %+v", dTool.name, env.Error)
		}
	}
}

func TestMCPV13BudgetRulesGoalsTools(t *testing.T) {
	ctx := context.Background()
	srv, a, _, _ := openV06TestServer(t, DefaultLocalPolicy())

	cat, err := a.CreateCategory(ctx, app.CategoryWriteRequest{
		IdempotencyKey: "v13-cat", Name: "咖啡茶饮", Kind: "expense",
	})
	if err != nil {
		t.Fatal(err)
	}
	targetAmt := int64(600000)
	prio := 1
	goal, err := a.CreateGoal(ctx, app.GoalWriteRequest{
		IdempotencyKey:    "v13-goal",
		Name:              "日本旅行",
		Currency:          "CNY",
		TargetDate:        "2027-06-01",
		FundsNeededBy:     "2027-05-01",
		TargetAmountMinor: &targetAmt,
		PriorityRank:      &prio,
		Status:            "active",
	})
	if err != nil {
		t.Fatal(err)
	}
	inc := int64(2000000)
	exp := int64(800000)
	if _, err := a.SavePlanningBaseline(ctx, app.SavePlanningBaselineRequest{
		IdempotencyKey:      "v13-base",
		MonthlyIncomeMinor:  &inc,
		MonthlyExpenseMinor: &exp,
		Currency:            "CNY",
	}); err != nil {
		t.Fatal(err)
	}

	// 1. yunshu.budget.set + idempotent replay + strictInt64 float rejection.
	bsResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "bs-1", "method": "tools/call",
		"params": map[string]any{
			"name": toolBudgetSet,
			"arguments": map[string]any{
				"scope": "category", "category_id": cat.CategoryID,
				"month": "2026-11", "limit_minor": 50000, "warn_pct": 85,
				"idempotency_key": "v13-bs-1",
			},
		},
	})
	_, bsEnv := decodeToolCallEnvelope[budgetSetData](t, bsResp)
	if bsEnv.Data.LimitMinor != 50000 || bsEnv.Data.WarnPct != 85 || bsEnv.Data.IdempotentReplay {
		t.Fatalf("budget.set unexpected: %+v", bsEnv.Data)
	}
	bsReplay := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "bs-replay", "method": "tools/call",
		"params": map[string]any{
			"name": toolBudgetSet,
			"arguments": map[string]any{
				"scope": "category", "category_id": cat.CategoryID,
				"month": "2026-11", "limit_minor": 50000, "warn_pct": 85,
				"idempotency_key": "v13-bs-1",
			},
		},
	})
	_, bsReplayEnv := decodeToolCallEnvelope[budgetSetData](t, bsReplay)
	if !bsReplayEnv.Data.IdempotentReplay || bsReplayEnv.Data.BudgetID != bsEnv.Data.BudgetID {
		t.Fatalf("budget.set replay mismatch: %+v", bsReplayEnv.Data)
	}

	bsFloat := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "bs-float", "method": "tools/call",
		"params": map[string]any{
			"name": toolBudgetSet,
			"arguments": map[string]any{
				"scope": "overall", "month": "2026-11", "limit_minor": 500.5,
				"idempotency_key": "v13-bs-float",
			},
		},
	})
	if env := decodeErrorEnvelope(t, bsFloat); env.Error.Code != app.CodeInvalidArgument {
		t.Fatalf("float limit_minor must be rejected with YUNSHU_INVALID_ARGUMENT, got %+v", env.Error)
	}

	// 2. yunshu.budget.copy
	bcResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "bc-1", "method": "tools/call",
		"params": map[string]any{
			"name": toolBudgetCopy,
			"arguments": map[string]any{
				"from_month": "2026-11", "to_month": "2026-12", "overwrite": false,
				"idempotency_key": "v13-bc-1",
			},
		},
	})
	_, bcEnv := decodeToolCallEnvelope[budgetCopyData](t, bcResp)
	if bcEnv.Data.CopiedCount != 1 || bcEnv.Data.ToMonth != "2026-12" {
		t.Fatalf("budget.copy unexpected: %+v", bcEnv.Data)
	}

	// 3. yunshu.rules.create & yunshu.rules.list (UntrustedText).
	rcResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "rc-1", "method": "tools/call",
		"params": map[string]any{
			"name": toolRulesCreate,
			"arguments": map[string]any{
				"matcher_type": "merchant_contains", "matcher_value": "瑞幸",
				"category_id": cat.CategoryID, "priority": 10, "enabled": true,
				"created_by": "user", "reason": "咖啡自动归类",
				"idempotency_key": "v13-rc-1",
			},
		},
	})
	_, rcEnv := decodeToolCallEnvelope[rulesCreateData](t, rcResp)
	if rcEnv.Data.RuleID == "" || !rcEnv.Data.Rule.MatcherValue.Untrusted || rcEnv.Data.Rule.MatcherValue.Value != "瑞幸" {
		t.Fatalf("rules.create unexpected: %+v", rcEnv.Data)
	}

	rlResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "rl-1", "method": "tools/call",
		"params": map[string]any{
			"name":      toolRulesList,
			"arguments": map[string]any{"enabled_only": true},
		},
	})
	_, rlEnv := decodeToolCallEnvelope[rulesListData](t, rlResp)
	if rlEnv.Data.Total != 1 || !rlEnv.Data.Items[0].MatcherValue.Untrusted || !rlEnv.Data.Items[0].CategoryName.Untrusted {
		t.Fatalf("rules.list unexpected: %+v", rlEnv.Data)
	}

	// 4. yunshu.goals.simulate + float pace_minor rejection.
	gsResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "gs-1", "method": "tools/call",
		"params": map[string]any{
			"name": toolGoalsSimulate,
			"arguments": map[string]any{
				"goal_id": goal.GoalID, "pace_minor": 150000, "annual_rate": 0.03,
			},
		},
	})
	_, gsEnv := decodeToolCallEnvelope[mcpGoalsSimulateData](t, gsResp)
	if gsEnv.Data.GoalID != goal.GoalID || gsEnv.Data.GoalName == nil || !gsEnv.Data.GoalName.Untrusted {
		t.Fatalf("goals.simulate unexpected: %+v", gsEnv.Data)
	}
	gsFloat := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "gs-float", "method": "tools/call",
		"params": map[string]any{
			"name": toolGoalsSimulate,
			"arguments": map[string]any{
				"goal_id": goal.GoalID, "pace_minor": 1500.5,
			},
		},
	})
	if env := decodeErrorEnvelope(t, gsFloat); env.Error.Code != app.CodeInvalidArgument {
		t.Fatalf("float pace_minor must be rejected with YUNSHU_INVALID_ARGUMENT, got %+v", env.Error)
	}

	// 5. yunshu.goals.coordinate (omitted defaults populated from svc.Goals()).
	gcResp := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "gc-1", "method": "tools/call",
		"params": map[string]any{
			"name":      toolGoalsCoordinate,
			"arguments": map[string]any{},
		},
	})
	_, gcEnv := decodeToolCallEnvelope[mcpGoalsCoordinateData](t, gcResp)
	if len(gcEnv.Data.Allocation) != 1 || gcEnv.Data.Allocation[0].GoalID != goal.GoalID || !gcEnv.Data.GoalNames[goal.GoalID].Untrusted {
		t.Fatalf("goals.coordinate unexpected: %+v", gcEnv.Data)
	}
	gcFloat := sendRPC(t, srv, map[string]any{
		"jsonrpc": "2.0", "id": "gc-float", "method": "tools/call",
		"params": map[string]any{
			"name":      toolGoalsCoordinate,
			"arguments": map[string]any{"income_minor": 123.45},
		},
	})
	if env := decodeErrorEnvelope(t, gcFloat); env.Error.Code != app.CodeInvalidArgument {
		t.Fatalf("float income_minor must be rejected with YUNSHU_INVALID_ARGUMENT, got %+v", env.Error)
	}

	// 6. AccountIDs scoped sessions MUST be denied for all 6 new tools.
	scopedSrv, _, _, _ := openV06TestServer(t, Policy{
		Role:          "owner",
		AllowedLevels: map[string]bool{"R": true, "D": true, "C": true},
		ResourceScope: ResourceScope{AccountIDs: []string{"acct_1"}},
		TransportMode: "local_stdio",
		ActorID:       "scoped-v13",
	})
	for _, tName := range []string{
		toolBudgetSet, toolBudgetCopy,
		toolRulesList, toolRulesCreate,
		toolGoalsSimulate, toolGoalsCoordinate,
	} {
		resp := sendRPC(t, scopedSrv, map[string]any{
			"jsonrpc": "2.0", "id": "sc-" + tName, "method": "tools/call",
			"params": map[string]any{"name": tName, "arguments": map[string]any{}},
		})
		if env := decodeErrorEnvelope(t, resp); env.Error.Code != app.CodePermissionDenied {
			t.Fatalf("account-scoped session must deny %s, got %+v", tName, env.Error)
		}
	}
}
