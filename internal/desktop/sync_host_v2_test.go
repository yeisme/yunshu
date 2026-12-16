package desktop

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"testing"
	"time"

	"yunshu/internal/synchub"
)

func TestSyncHostV2LifecycleAndAutomationTokens(t *testing.T) {
	st := openTestStore(t)
	svc, _, _ := newTestService(t, st)
	dataDir := t.TempDir()
	svc.SetSyncHostDataDir(func() (string, error) { return dataDir, nil })
	ctx := context.Background()
	status, err := svc.SyncHostStart(ctx, SyncHostStartRequest{ListenAddr: "127.0.0.1:0", Password: "lane10-password", WebEnabled: true})
	if err != nil {
		t.Fatal(err)
	}
	if !status.Running || status.BoundAddr == "" {
		t.Fatalf("status=%+v", status)
	}
	t.Cleanup(func() { _ = svc.Close() })
	tok, err := svc.SyncHostCreateAutomationToken(ctx, synchub.CreateAutomationTokenRequest{Label: "lane10"})
	if err != nil {
		t.Fatal(err)
	}
	if tok.Token == "" || len(tok.Scopes) != 1 || tok.Scopes[0] != synchub.ScopeWidgetsRead {
		t.Fatalf("token=%+v", tok)
	}
	list, err := svc.SyncHostListAutomationTokens(ctx)
	if err != nil || len(list) != 1 || list[0].TokenID != tok.TokenID {
		t.Fatalf("list=%+v err=%v", list, err)
	}
	baseURL := "http://" + status.BoundAddr
	get := func(token string, etag string) *http.Response {
		req, _ := http.NewRequest(http.MethodGet, baseURL+"/v1/widgets/snapshot", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		if etag != "" {
			req.Header.Set("If-None-Match", etag)
		}
		res, e := http.DefaultClient.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		return res
	}
	res := get(tok.Token, "")
	if res.StatusCode != http.StatusOK {
		t.Fatalf("snapshot status=%d", res.StatusCode)
	}
	etag := res.Header.Get("ETag")
	if len(etag) < 4 || etag[:2] != "W/" {
		t.Fatalf("etag=%q", etag)
	}
	_ = res.Body.Close()
	res = get(tok.Token, etag)
	body, _ := io.ReadAll(res.Body)
	_ = res.Body.Close()
	if res.StatusCode != http.StatusNotModified || len(body) != 0 {
		t.Fatalf("304 status=%d body=%q", res.StatusCode, body)
	}
	qc, err := svc.SyncHostCreateAutomationToken(ctx, synchub.CreateAutomationTokenRequest{Label: "capture", Scopes: []string{synchub.ScopeCaptureConfirm}})
	if err != nil {
		t.Fatal(err)
	}
	post := func(v any) (int, map[string]any) {
		b, _ := json.Marshal(v)
		req, _ := http.NewRequest(http.MethodPost, baseURL+"/v1/shortcuts/quick-capture", bytes.NewReader(b))
		req.Header.Set("Authorization", "Bearer "+qc.Token)
		req.Header.Set("Content-Type", "application/json")
		rr, e := http.DefaultClient.Do(req)
		if e != nil {
			t.Fatal(e)
		}
		defer rr.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(rr.Body).Decode(&out)
		return rr.StatusCode, out
	}
	amt := int64(321)
	code, out := post(map[string]any{"idempotency_key": "host-confirm", "amount_minor": amt, "currency": "CNY", "direction": "expense", "confirm": true})
	if code != http.StatusOK || out["status"] != "confirmed" || len(out["audit_ids"].([]any)) != 2 {
		t.Fatalf("confirm code=%d out=%v", code, out)
	}
	code, out = post(map[string]any{"idempotency_key": "host-pending-v2", "amount_minor": amt, "currency": "CNY", "direction": "expense", "confirm": false})
	if code != http.StatusOK || out["status"] != "pending" || out["revision"] == nil || len(out["audit_ids"].([]any)) != 1 {
		t.Fatalf("pending v2 code=%d out=%v", code, out)
	}
	code, out = post(map[string]any{"idempotency_key": "host-text", "text": "午餐 12 CNY"})
	if code != http.StatusOK || out["status"] != "pending" {
		t.Fatalf("text code=%d out=%v", code, out)
	}
	// Starting/reconfiguring with WebEnabled=false must actually turn off web_enabled.
	stOff, err := svc.SyncHostStart(ctx, SyncHostStartRequest{ListenAddr: status.BoundAddr, WebEnabled: false})
	if err != nil {
		t.Fatalf("SyncHostStart(WebEnabled=false): %v", err)
	}
	if stOff.WebEnabled {
		t.Fatalf("expected WebEnabled=false after restart, got %+v", stOff)
	}
	if err := svc.SyncHostRevokeAutomationToken(ctx, tok.TokenID); err != nil {
		t.Fatal(err)
	}
	res = get(tok.Token, "")
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("revoked status=%d", res.StatusCode)
	}
	_ = res.Body.Close()
	list, err = svc.SyncHostListAutomationTokens(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var revoked synchub.AutomationToken
	for _, item := range list {
		if item.TokenID == tok.TokenID {
			revoked = item
		}
	}
	if revoked.Status != "revoked" {
		t.Fatalf("revoked token=%+v", revoked)
	}
	select {
	case <-time.After(20 * time.Millisecond):
	}
}
