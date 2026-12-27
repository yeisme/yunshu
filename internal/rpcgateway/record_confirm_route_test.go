package rpcgateway

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRecordConfirmRoutesAndSyncHostTokenIsolation(t *testing.T) {
	prov := newTestProvider(t)
	g, err := New(prov, GatewayOptions{RequireAuth: false})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(g)
	defer srv.Close()
	post := func(path string, body any) (*http.Response, map[string]any) {
		raw, _ := json.Marshal(body)
		res, err := http.Post(srv.URL+path, "application/json", bytes.NewReader(raw))
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var out map[string]any
		data, _ := io.ReadAll(res.Body)
		if len(data) > 0 {
			_ = json.Unmarshal(data, &out)
		}
		return res, out
	}

	req := map[string]any{"idempotency_key": "rpc-confirm-1", "actor_type": "user", "actor_id": "rpc", "entrypoint": "native", "occurred_at": "2026-12-16T10:00:00+08:00", "amount_minor": 1234, "currency": "CNY", "direction": "expense"}
	res, out := post("/api/rpc/Ledger/CreateEntryConfirmed", []any{req})
	if res.StatusCode != http.StatusOK {
		t.Fatalf("confirm status=%d body=%v", res.StatusCode, out)
	}
	result := out["result"].(map[string]any)
	if result["status"] != "confirmed" || result["record"].(map[string]any)["audit_id"] == "" || result["confirm"].(map[string]any)["audit_id"] == "" {
		t.Fatalf("confirm result=%v", result)
	}

	req["idempotency_key"] = "rpc-confirm-mcp"
	req["entrypoint"] = "mcp"
	res, out = post("/api/rpc/Ledger/CreateEntryConfirmed", []any{req})
	if res.StatusCode != http.StatusForbidden || out["code"] != "YUNSHU_PERMISSION_DENIED" {
		t.Fatalf("mcp confirm status=%d body=%v", res.StatusCode, out)
	}

	for _, method := range []string{"CreateAutomationToken", "ListAutomationTokens", "RevokeAutomationToken"} {
		if _, ok := serviceRoutes["SyncHost"][method]; ok {
			t.Fatalf("SyncHost route unexpectedly exposes %s", method)
		}
	}
	res, _ = post("/api/rpc/SyncHost/CreateAutomationToken", []any{map[string]any{"label": "nope", "scopes": []string{"widgets:read"}}})
	if res.StatusCode != http.StatusNotFound {
		t.Fatalf("unexpected SyncHost token route status=%d", res.StatusCode)
	}
}
