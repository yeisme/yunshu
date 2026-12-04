package app_test

import (
	"context"
	"database/sql"
	"encoding/json"
	"testing"
	"time"

	"yunshu/internal/app"
)

func TestMCPWorkflowConfirmationAndAmortizationAppLayer(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()

	// 1. Draft entry -> confirm with single-use token -> reverse -> verify audit chain.
	rec, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "app-wf-1",
		OccurredAt:     "2026-11-25T09:00:00+08:00",
		AmountMinor:    10000,
		Currency:       "CNY",
		Direction:      "expense",
		MerchantName:   strp("云厂商"),
	})
	if err != nil {
		t.Fatalf("RecordEntry: %v", err)
	}

	// Missing token -> YUNSHU_CONFIRMATION_REQUIRED with confirm_ui_uri detail.
	_, err = a.ConfirmLedgerDraft(ctx, app.ConfirmLedgerDraftRequest{
		DraftID:          rec.EntryID,
		ExpectedRevision: 1,
	})
	if app.ErrorCode(err) != app.CodeConfirmationRequired {
		t.Fatalf("expected YUNSHU_CONFIRMATION_REQUIRED, got %v", err)
	}

	tok, err := a.IssueConfirmationToken(ctx, app.ConfirmationTokenRequest{
		Action:           app.ActionConfirmLedger,
		TargetID:         rec.EntryID,
		ExpectedRevision: 1,
		ActorType:        "user",
		ActorID:          "owner",
		Entrypoint:       "cli",
	})
	if err != nil {
		t.Fatalf("IssueConfirmationToken: %v", err)
	}
	conf, err := a.ConfirmLedgerDraft(ctx, app.ConfirmLedgerDraftRequest{
		DraftID:           rec.EntryID,
		ConfirmationToken: tok.Token,
		ExpectedRevision:  1,
		Reason:            "确认入账",
	})
	if err != nil || conf.Status != "confirmed" || conf.Revision != 2 {
		t.Fatalf("ConfirmLedgerDraft: conf=%+v err=%v", conf, err)
	}

	// Token reuse -> YUNSHU_AUTH_INVALID_TOKEN.
	if _, err := a.ConfirmLedgerDraft(ctx, app.ConfirmLedgerDraftRequest{
		DraftID:           rec.EntryID,
		ConfirmationToken: tok.Token,
		ExpectedRevision:  1,
	}); app.ErrorCode(err) != app.CodeAuthInvalidToken {
		t.Fatalf("token reuse must return YUNSHU_AUTH_INVALID_TOKEN, got %v", err)
	}

	// 2. Amortization preview & draft_apply conservation.
	prev, err := a.PreviewAmortization(ctx, app.AmortizationPreviewRequest{
		SourceEntryID: rec.EntryID,
		Method:        "straight_line",
		StartDate:     "2026-01-01",
		EndDate:       "2026-03-31",
		Currency:      "CNY",
	})
	if err != nil || prev.RoundingRemainder != 1 || len(prev.Schedule) != 3 {
		t.Fatalf("PreviewAmortization: prev=%+v err=%v", prev, err)
	}
	amDraft, err := a.DraftApplyAmortization(ctx, app.AmortizationDraftApplyRequest{
		PreviewHash:    prev.PreviewHash,
		SourceEntryID:  rec.EntryID,
		Schedule:       prev.Schedule,
		IdempotencyKey: "app-am-1",
	})
	if err != nil || len(amDraft.CreatedSlices) != 3 || amDraft.CreatedSlices[0].Status != "preview" {
		t.Fatalf("DraftApplyAmortization: res=%+v err=%v", amDraft, err)
	}

	// 3. Reverse confirmed entry preserves original and creates reversal.
	revTok, err := a.IssueConfirmationToken(ctx, app.ConfirmationTokenRequest{
		Action:           app.ActionReverseLedger,
		TargetID:         rec.EntryID,
		ExpectedRevision: conf.Revision,
		ActorType:        "user",
		ActorID:          "owner",
		Entrypoint:       "ui",
	})
	if err != nil {
		t.Fatalf("IssueConfirmationToken(reverse): %v", err)
	}
	rev, err := a.ReverseLedgerEntry(ctx, app.ReverseLedgerEntryRequest{
		EntryID:           rec.EntryID,
		IdempotencyKey:    "app-rev-1",
		Reason:            "冲销测试",
		ExpectedRevision:  conf.Revision,
		ConfirmationToken: revTok.Token,
	})
	if err != nil || rev.OriginalEntry.Status != "confirmed" || rev.ReversalEntry.Direction != "refund" || rev.ReversalEntry.AmountMinor != 10000 {
		t.Fatalf("ReverseLedgerEntry: rev=%+v err=%v", rev, err)
	}

	// 4. Full audit chain verification.
	if rep, err := a.VerifyAuditChain(ctx); err != nil || !rep.Valid {
		t.Fatalf("VerifyAuditChain failed: rep=%+v err=%v", rep, err)
	}
}

func TestMCPV13NewCLevelWorkflowsAndConflicts(t *testing.T) {
	a, st := openTestApp(t)
	ctx := context.Background()
	nowStr := fixedClock.Format(time.RFC3339Nano)

	// Seed confirmed expense & income entries, claim, and investment assets.
	expRec, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "v13-app-exp",
		OccurredAt:     "2026-11-10T09:00:00+08:00",
		AmountMinor:    12000,
		Currency:       "CNY",
		Direction:      "expense",
		MerchantName:   strp("差旅"),
	})
	if err != nil {
		t.Fatal(err)
	}
	expConf, err := a.ConfirmEntries(ctx, []string{expRec.EntryID}, app.WriteRequest{
		IdempotencyKey:    "v13-app-exp-c",
		ExpectedRevisions: map[string]int{expRec.EntryID: expRec.Revision},
	})
	if err != nil {
		t.Fatal(err)
	}
	incRec, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "v13-app-inc",
		OccurredAt:     "2026-11-20T09:00:00+08:00",
		AmountMinor:    12000,
		Currency:       "CNY",
		Direction:      "income",
		MerchantName:   strp("回款"),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{incRec.EntryID}, app.WriteRequest{
		IdempotencyKey:    "v13-app-inc-c",
		ExpectedRevisions: map[string]int{incRec.EntryID: incRec.Revision},
	}); err != nil {
		t.Fatal(err)
	}

	claim, err := a.CreateReimbursementClaim(ctx, app.ReimbursementClaimCreateRequest{
		IdempotencyKey: "v13-app-claim",
		Title:          "报销单",
		Currency:       "CNY",
	})
	if err != nil {
		t.Fatal(err)
	}
	claimAdd, err := a.AddReimbursementItem(ctx, claim.ClaimID, app.ReimbursementItemAddRequest{
		IdempotencyKey:   "v13-app-claim-add",
		ExpectedRevision: claim.Revision,
		EntryID:          expRec.EntryID,
		ClaimedMinor:     12000,
	})
	if err != nil {
		t.Fatal(err)
	}
	claimSub, err := a.TransitionReimbursementClaim(ctx, claim.ClaimID, app.ReimbursementTransitionRequest{
		IdempotencyKey:   "v13-app-claim-sub",
		ExpectedRevision: claimAdd.Revision,
		TargetStatus:     "submitted",
	})
	if err != nil {
		t.Fatal(err)
	}

	// Stage v06 drafts (reimbursement_settlement + fx_snapshot).
	sdID := "sd_v13_app_1"
	fxdID := "fxd_v13_app_1"
	if err := st.WithTx(ctx, func(tx *sql.Tx) error {
		if err := app.EnsureV06WorkflowDraftsTx(ctx, tx); err != nil {
			return err
		}
		aud, err := (&app.SQLAuditWriter{}).Append(ctx, tx, app.AuditRecord{
			TraceID:        sdID,
			ActorID:        "mcp-agent",
			ActorType:      "agent",
			Entrypoint:     "mcp",
			Action:         "reimbursement.draft_settlement",
			PermissionUsed: "D",
			ResourceRefs:   []string{sdID, claim.ClaimID},
			IdempotencyKey: "v13-sd-audit",
			AfterHash:      "sha256:sd",
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}
		sdPayload, _ := json.Marshal(map[string]any{
			"claim_id":          claim.ClaimID,
			"entry_id":          incRec.EntryID,
			"settled_minor":     12000,
			"settled_on":        "2026-11-24",
			"expected_revision": claimSub.Revision,
			"reason":            "报销回款",
		})
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO v06_workflow_drafts(draft_id, kind, target_id, base_revision, state, idempotency_key, input_hash, payload_json, result_json, audit_id, created_at, updated_at)
			VALUES (?, 'reimbursement_settlement', ?, ?, 'pending', 'v13-sd-1', 'h1', ?, '{}', ?, ?, ?)`,
			sdID, claim.ClaimID, claimSub.Revision, string(sdPayload), aud.AuditID, nowStr, nowStr,
		); err != nil {
			return err
		}

		audFX, err := (&app.SQLAuditWriter{}).Append(ctx, tx, app.AuditRecord{
			TraceID:        fxdID,
			ActorID:        "mcp-agent",
			ActorType:      "agent",
			Entrypoint:     "mcp",
			Action:         "fx.draft_snapshot",
			PermissionUsed: "D",
			ResourceRefs:   []string{fxdID, "EUR/CNY"},
			IdempotencyKey: "v13-fxd-audit",
			AfterHash:      "sha256:fxd",
			OccurredAt:     nowStr,
		})
		if err != nil {
			return err
		}
		fxPayload, _ := json.Marshal(map[string]any{
			"base_currency":       "EUR",
			"quote_currency":      "CNY",
			"rate_num":            785,
			"rate_den":            100,
			"rate_ref":            "ecb-2026-11-24",
			"rate_timestamp":      "2026-11-24T09:00:00+08:00",
			"stale_after_seconds": 86400,
			"reason":              "欧元汇率",
		})
		_, err = tx.ExecContext(ctx, `
			INSERT INTO v06_workflow_drafts(draft_id, kind, target_id, base_revision, state, idempotency_key, input_hash, payload_json, result_json, audit_id, created_at, updated_at)
			VALUES (?, 'fx_snapshot', 'EUR/CNY', 1, 'pending', 'v13-fxd-1', 'h2', ?, '{}', ?, ?, ?)`,
			fxdID, string(fxPayload), audFX.AuditID, nowStr, nowStr,
		)
		return err
	}); err != nil {
		t.Fatal(err)
	}

	// 1. ConfirmReimbursementSettlement: missing token, wrong action, revision conflict, happy path, replay rejection.
	if _, err := a.ConfirmReimbursementSettlement(ctx, app.ConfirmReimbursementSettlementRequest{
		SettlementDraftID: sdID, ExpectedRevision: claimSub.Revision,
	}); app.ErrorCode(err) != app.CodeConfirmationRequired {
		t.Fatalf("expected CodeConfirmationRequired, got %v", err)
	}
	fxTok, err := a.IssueConfirmationToken(ctx, app.ConfirmationTokenRequest{
		Action: app.ActionConfirmFXSnapshot, TargetID: fxdID, ExpectedRevision: 1,
		ActorType: "user", ActorID: "owner", Entrypoint: "cli",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ConfirmReimbursementSettlement(ctx, app.ConfirmReimbursementSettlementRequest{
		SettlementDraftID: sdID, ConfirmationToken: fxTok.Token, ExpectedRevision: claimSub.Revision,
	}); app.ErrorCode(err) != app.CodeAuthInvalidToken {
		t.Fatalf("wrong action token must return CodeAuthInvalidToken, got %v", err)
	}
	sdTok, err := a.IssueConfirmationToken(ctx, app.ConfirmationTokenRequest{
		Action: app.ActionConfirmReimbursementSettlement, TargetID: sdID, ExpectedRevision: claimSub.Revision,
		ActorType: "user", ActorID: "owner", Entrypoint: "cli",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.ConfirmReimbursementSettlement(ctx, app.ConfirmReimbursementSettlementRequest{
		SettlementDraftID: sdID, ConfirmationToken: sdTok.Token, ExpectedRevision: claimSub.Revision + 1,
	}); app.ErrorCode(err) != app.CodeRevisionConflict {
		t.Fatalf("revision mismatch must return CodeRevisionConflict, got %v", err)
	}
	sdRes, err := a.ConfirmReimbursementSettlement(ctx, app.ConfirmReimbursementSettlementRequest{
		SettlementDraftID: sdID, ConfirmationToken: sdTok.Token, ExpectedRevision: claimSub.Revision,
	})
	if err != nil || sdRes.Status != "settled" || sdRes.Revision != claimSub.Revision+1 {
		t.Fatalf("ConfirmReimbursementSettlement failed: res=%+v err=%v", sdRes, err)
	}
	if _, err := a.ConfirmReimbursementSettlement(ctx, app.ConfirmReimbursementSettlementRequest{
		SettlementDraftID: sdID, ConfirmationToken: sdTok.Token, ExpectedRevision: claimSub.Revision,
	}); app.ErrorCode(err) != app.CodeAuthInvalidToken {
		t.Fatalf("reused token must fail with CodeAuthInvalidToken, got %v", err)
	}

	// 2. ConfirmFXSnapshot: happy path + replay rejection.
	fxRes, err := a.ConfirmFXSnapshot(ctx, app.ConfirmFXSnapshotRequest{
		FXDraftID: fxdID, ConfirmationToken: fxTok.Token, ExpectedRevision: 1,
	})
	if err != nil || fxRes.SnapshotID == "" || fxRes.Snapshot.RateNum != 785 {
		t.Fatalf("ConfirmFXSnapshot failed: res=%+v err=%v", fxRes, err)
	}
	if _, err := a.ConfirmFXSnapshot(ctx, app.ConfirmFXSnapshotRequest{
		FXDraftID: fxdID, ConfirmationToken: fxTok.Token, ExpectedRevision: 1,
	}); app.ErrorCode(err) != app.CodeAuthInvalidToken {
		t.Fatalf("reused fx token must fail with CodeAuthInvalidToken, got %v", err)
	}

	// 3. ConfirmAmortizationApply: happy path + replay rejection + ledger entry untouched.
	prev, err := a.PreviewAmortization(ctx, app.AmortizationPreviewRequest{
		SourceEntryID: expRec.EntryID, Method: "straight_line", StartDate: "2026-01-01", EndDate: "2026-03-31", Currency: "CNY",
	})
	if err != nil {
		t.Fatal(err)
	}
	amDraft, err := a.DraftApplyAmortization(ctx, app.AmortizationDraftApplyRequest{
		PreviewHash: prev.PreviewHash, SourceEntryID: expRec.EntryID, Schedule: prev.Schedule, IdempotencyKey: "v13-am-draft",
	})
	if err != nil {
		t.Fatal(err)
	}
	amTok, err := a.IssueConfirmationToken(ctx, app.ConfirmationTokenRequest{
		Action: app.ActionConfirmAmortizationApply, TargetID: amDraft.DraftID, ExpectedRevision: expConf[0].Revision,
		ActorType: "user", ActorID: "owner", Entrypoint: "ui",
	})
	if err != nil {
		t.Fatal(err)
	}
	amRes, err := a.ConfirmAmortizationApply(ctx, app.ConfirmAmortizationApplyRequest{
		DraftID: amDraft.DraftID, ConfirmationToken: amTok.Token, ExpectedRevision: expConf[0].Revision,
	})
	if err != nil || len(amRes.AppliedSlices) != 3 || amRes.AppliedSlices[0].Status != "applied" {
		t.Fatalf("ConfirmAmortizationApply failed: res=%+v err=%v", amRes, err)
	}
	if _, err := a.ConfirmAmortizationApply(ctx, app.ConfirmAmortizationApplyRequest{
		DraftID: amDraft.DraftID, ConfirmationToken: amTok.Token, ExpectedRevision: expConf[0].Revision,
	}); app.ErrorCode(err) != app.CodeAuthInvalidToken {
		t.Fatalf("reused am token must fail with CodeAuthInvalidToken, got %v", err)
	}
	srcAfter, err := a.GetEntry(ctx, expRec.EntryID)
	if err != nil || srcAfter.AmountMinor != 12000 || srcAfter.Status != "confirmed" {
		t.Fatalf("source ledger entry must remain untouched: %+v err=%v", srcAfter, err)
	}

	// 4. ConfirmInvestmentReconcile: happy path + asset_valuation_history + holdings drift detection.
	if err := st.WithTx(ctx, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `INSERT INTO ledger_sources VALUES('src_brk','券商','manual',?,?,?,'active')`, nowStr, "2026-11-01", "2026-11-24"); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO ledger_accounts(account_id,name,account_type,institution,currency,status,source_id) VALUES('acct_sec_1','证券','investment','华泰','CNY','active','src_brk')`); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `INSERT INTO assets(asset_id,asset_type,account_id,asset_class,quantity_decimal,market_value_minor,currency,valuation_status,valuation_at,valuation_source_id) VALUES
			('ast_510300','security','acct_sec_1','equity','100',40000,'CNY','observed',?,'src_brk')`, nowStr)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	mvNew := int64(45000)
	invDraft1, err := a.DraftInvestmentReconcile(ctx, app.InvestmentReconcileDraftRequest{
		AccountID: "acct_sec_1", StatementRef: "stmt-1.pdf", IdempotencyKey: "v13-inv-1",
		ObservedPositions: []app.ObservedPosition{{Symbol: "510300", QuantityDecimal: "120", MarketValueMinor: &mvNew, Currency: "CNY"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	// Draft a second reconcile BEFORE confirming first, to verify drift check when first confirms and updates assets.
	mvOther := int64(46000)
	invDraft2, err := a.DraftInvestmentReconcile(ctx, app.InvestmentReconcileDraftRequest{
		AccountID: "acct_sec_1", StatementRef: "stmt-2.pdf", IdempotencyKey: "v13-inv-2",
		ObservedPositions: []app.ObservedPosition{{Symbol: "510300", QuantityDecimal: "130", MarketValueMinor: &mvOther, Currency: "CNY"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	invTok1, err := a.IssueConfirmationToken(ctx, app.ConfirmationTokenRequest{
		Action: app.ActionConfirmInvestmentReconcile, TargetID: invDraft1.DraftID, ExpectedRevision: 1,
		ActorType: "user", ActorID: "owner", Entrypoint: "cli",
	})
	if err != nil {
		t.Fatal(err)
	}
	invRes1, err := a.ConfirmInvestmentReconcile(ctx, app.ConfirmInvestmentReconcileRequest{
		DraftID: invDraft1.DraftID, ConfirmationToken: invTok1.Token, ExpectedRevision: 1,
	})
	if err != nil || invRes1.TradeExecutionAllowed || len(invRes1.ValuationIDs) != 1 || len(invRes1.UpdatedAssetIDs) != 1 {
		t.Fatalf("ConfirmInvestmentReconcile failed: res=%+v err=%v", invRes1, err)
	}
	if _, err := a.ConfirmInvestmentReconcile(ctx, app.ConfirmInvestmentReconcileRequest{
		DraftID: invDraft1.DraftID, ConfirmationToken: invTok1.Token, ExpectedRevision: 1,
	}); app.ErrorCode(err) != app.CodeAuthInvalidToken {
		t.Fatalf("reused inv token must fail with CodeAuthInvalidToken, got %v", err)
	}

	// Holdings drifted after invRes1 -> issuing or confirming invDraft2 MUST fail with CodeRevisionConflict!
	if _, err := a.IssueConfirmationToken(ctx, app.ConfirmationTokenRequest{
		Action: app.ActionConfirmInvestmentReconcile, TargetID: invDraft2.DraftID, ExpectedRevision: 1,
		ActorType: "user", ActorID: "owner", Entrypoint: "cli",
	}); app.ErrorCode(err) != app.CodeRevisionConflict {
		t.Fatalf("drifted holdings must fail IssueConfirmationToken with CodeRevisionConflict, got %v", err)
	}

	// Verify valuation history appended & audit chain valid.
	var valCount int
	if err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM asset_valuation_history WHERE asset_id = 'ast_510300'`).Scan(&valCount)
	}); err != nil || valCount != 1 {
		t.Fatalf("expected 1 valuation history row, got %d err=%v", valCount, err)
	}
	if rep, err := a.VerifyAuditChain(ctx); err != nil || !rep.Valid {
		t.Fatalf("VerifyAuditChain failed: rep=%+v err=%v", rep, err)
	}
}
