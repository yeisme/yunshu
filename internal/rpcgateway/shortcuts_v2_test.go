package rpcgateway

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/store"
	"yunshu/internal/synchub"
)

func TestShortcutsV2QuickCaptureStructured(t *testing.T) {
	st, err := store.OpenStore(filepath.Join(t.TempDir(), "ledger.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	clock := func() time.Time { return time.Date(2026, 12, 16, 10, 0, 0, 0, time.FixedZone("Asia/Shanghai", 8*3600)) }
	h, err := NewQuickCaptureStructuredHandler(st, clock)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	amount := int64(1234)
	base := synchub.QuickCaptureV2Request{IdempotencyKey: "v2-confirm", AmountMinor: &amount, Currency: "CNY", Direction: "expense", MerchantName: "Coffee", Confirm: true}
	got, err := h(ctx, base, synchub.CallerIdentity{Kind: "session"})
	if err != nil {
		t.Fatal(err)
	}
	if !got.Confirmed || got.Status != "confirmed" || len(got.AuditIDs) != 2 {
		t.Fatalf("confirmed response = %+v", got)
	}
	amount2 := int64(500)
	got, err = h(ctx, synchub.QuickCaptureV2Request{IdempotencyKey: "v2-pending", AmountMinor: &amount2, Currency: "CNY", Direction: "expense", Confirm: false}, synchub.CallerIdentity{Kind: "session"})
	if err != nil {
		t.Fatal(err)
	}
	if got.Confirmed || got.Status != "pending" {
		t.Fatalf("pending response = %+v", got)
	}
	bad := int64(0)
	if _, err := h(ctx, synchub.QuickCaptureV2Request{IdempotencyKey: "bad", AmountMinor: &bad, Currency: "CNY", Direction: "expense"}, synchub.CallerIdentity{}); err == nil || !errors.Is(err, synchub.ErrInvalidArgument) {
		t.Fatalf("invalid amount error = %v", err)
	}
	if _, err := h(ctx, synchub.QuickCaptureV2Request{IdempotencyKey: "bad-currency", AmountMinor: &amount, Currency: "US", Direction: "expense"}, synchub.CallerIdentity{}); err == nil {
		t.Fatal("invalid currency must fail")
	}
	a := app.New(st, app.WithClock(clock))
	events, err := a.ListAuditEvents(ctx, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(events) != 3 {
		t.Fatalf("audit events=%d, want 3", len(events))
	}
}
