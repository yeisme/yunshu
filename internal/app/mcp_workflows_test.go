package app_test

import (
	"context"
	"testing"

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
