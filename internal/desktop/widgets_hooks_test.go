package desktop

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/synchub"
)

func TestWidgetsHooksCommandInvalidatesAndMasks(t *testing.T) {
	st := openTestStore(t)
	svc, _, _ := newTestService(t, st)
	ctx := context.Background()
	before, err := svc.WidgetsRefreshSnapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Command(svc, (*app.App).RecordEntry, app.WriteRequest{IdempotencyKey: "widget-hook", AmountMinor: 1234, Currency: "CNY"}); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		snap, e := svc.WidgetsGetSnapshot(ctx)
		if e == nil && snap.ContentRev != before.ContentRev {
			goto changed
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatal("debounced widget snapshot content_rev did not change")
changed:
	if _, err := Command(svc, (*app.App).RecordEntry, app.WriteRequest{IdempotencyKey: "widget-error", AmountMinor: -1, Currency: "CNY"}); err == nil {
		t.Fatal("expected invalid command")
	}
	cur, err := svc.WidgetsGetSnapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(100 * time.Millisecond)
	cur2, err := svc.WidgetsGetSnapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if cur2.ContentRev != cur.ContentRev {
		t.Fatalf("failed command invalidated snapshot: %q -> %q", cur.ContentRev, cur2.ContentRev)
	}
	out, err := svc.WidgetsHTTPSnapshot(ctx, synchub.WidgetSnapshotRequest{Caller: synchub.CallerIdentity{ForceMasked: true}})
	if err != nil {
		t.Fatal(err)
	}
	if !out.PrivacyMasked || !strings.Contains(string(out.Body), `"privacy_masked":true`) {
		t.Fatalf("masked snapshot missing privacy flag: %s", out.Body)
	}
	var raw any
	if err := json.Unmarshal(out.Body, &raw); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(out.Body), "_minor") {
		t.Fatalf("masked snapshot contains minor key: %s", out.Body)
	}
}
