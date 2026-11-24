package app_test

import (
	"context"
	"errors"
	"testing"

	"yunshu/internal/app"
	"yunshu/internal/model"
)

func TestAppListEntriesAndToday(t *testing.T) {
	a, _ := openTestApp(t)
	ctx := context.Background()

	// Empty DB -> Today state=empty and ListEntries total=0.
	emptyToday := a.Today(ctx)
	if emptyToday.State != model.StateEmpty || emptyToday.AsOf == "" || emptyToday.Data == nil {
		t.Fatalf("empty Today unexpected: %+v", emptyToday)
	}
	emptyList, err := a.ListEntries(ctx, app.ListEntriesQuery{})
	if err != nil || emptyList.Total != 0 || len(emptyList.Items) != 0 {
		t.Fatalf("empty ListEntries unexpected: %+v err=%v", emptyList, err)
	}

	// Add 2 entries, confirm 1, void 1.
	r1, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "q-add-1",
		OccurredAt:     "2026-11-20",
		AmountMinor:    4250,
		MerchantName:   strp("盒马鲜生"),
	})
	if err != nil {
		t.Fatalf("record 1: %v", err)
	}
	r2, err := a.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "q-add-2",
		OccurredAt:     "2026-11-22",
		AmountMinor:    1800,
		MerchantName:   strp("便利蜂"),
	})
	if err != nil {
		t.Fatalf("record 2: %v", err)
	}
	if _, err := a.ConfirmEntries(ctx, []string{r1.EntryID}, app.WriteRequest{IdempotencyKey: "q-confirm-1"}); err != nil {
		t.Fatalf("confirm 1: %v", err)
	}
	if _, err := a.VoidEntry(ctx, r2.EntryID, app.WriteRequest{IdempotencyKey: "q-void-2", ExpectedRevision: 1, Reason: "测试作废"}); err != nil {
		t.Fatalf("void 2: %v", err)
	}

	// Filter status=voided includes voided entry + metadata.
	voided, err := a.ListEntries(ctx, app.ListEntriesQuery{Status: "voided"})
	if err != nil || voided.Total != 1 || len(voided.Items) != 1 || voided.Items[0].EntryID != r2.EntryID {
		t.Fatalf("voided filter mismatch: %+v err=%v", voided, err)
	}
	if voided.Items[0].VoidReason == nil || *voided.Items[0].VoidReason != "测试作废" {
		t.Fatalf("void_reason missing: %+v", voided.Items[0])
	}

	// Invalid date range -> CodeInvalidRange.
	if _, err := a.ListEntries(ctx, app.ListEntriesQuery{From: "2026-11-25", To: "2026-11-01"}); !errors.Is(err, app.NewError(app.CodeInvalidRange, false, "")) {
		t.Fatalf("expected CodeInvalidRange, got %v", err)
	}

	// Today summary sees confirmed entry (4250 minor).
	today := a.Today(ctx)
	if today.Data == nil || today.Data.Mtd.TotalMinor == nil || *today.Data.Mtd.TotalMinor != 4250 {
		t.Fatalf("Today MTD mismatch: %+v", today.Data)
	}
	if today.Data.ConfirmedCount != 1 {
		t.Fatalf("expected confirmed_count=1, got %d", today.Data.ConfirmedCount)
	}
}
