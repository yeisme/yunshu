package synchub

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func v1QuickCaptureResponse() ShortcutsQuickCaptureResponse {
	return ShortcutsQuickCaptureResponse{
		EntryID:      "ent_sc_1",
		BusinessDate: "2026-12-15",
		AmountMinor:  1850,
		Currency:     "CNY",
		Direction:    "expense",
		MerchantName: "瑞幸",
		Status:       "pending",
	}
}

func TestQuickCaptureV2TextPathMatchesV1(t *testing.T) {
	hub := newTestHub(t)
	var gotText, gotKey string
	hub.handler.SetShortcutsQuickCapture(func(_ context.Context, text, idempotencyKey string) (ShortcutsQuickCaptureResponse, error) {
		gotText, gotKey = text, idempotencyKey
		return v1QuickCaptureResponse(), nil
	})

	body := []byte(`{"text":"瑞幸 18.5 咖啡","idempotency_key":"qc_01JF0X9Z4T7Q"}`)
	res := hub.do(t, http.MethodPost, "/v1/shortcuts/quick-capture", hub.accessToken, body, nil)
	if res.status != http.StatusOK {
		t.Fatalf("text capture status = %d body=%s", res.status, res.body)
	}
	if strings.Contains(string(res.body), `"confirmed"`) {
		t.Fatalf("text path leaked v2 fields: %s", res.body)
	}
	want := `{"entry_id":"ent_sc_1","business_date":"2026-12-15","amount_minor":1850,"currency":"CNY","direction":"expense","merchant_name":"瑞幸","status":"pending"}` + "\n"
	if string(res.body) != want {
		t.Fatalf("text path body changed:\n got=%q\nwant=%q", res.body, want)
	}
	if gotText != "瑞幸 18.5 咖啡" || gotKey != "qc_01JF0X9Z4T7Q" {
		t.Fatalf("hook args = %q %q", gotText, gotKey)
	}
}

func TestQuickCaptureV2StructuredConfirm(t *testing.T) {
	hub := newTestHub(t)
	var gotReq QuickCaptureV2Request
	var gotCaller CallerIdentity
	hub.handler.SetQuickCaptureStructured(func(_ context.Context, req QuickCaptureV2Request, caller CallerIdentity) (QuickCaptureV2Response, error) {
		gotReq, gotCaller = req, caller
		return QuickCaptureV2Response{
			ShortcutsQuickCaptureResponse: ShortcutsQuickCaptureResponse{
				EntryID:      "led_1",
				BusinessDate: "2026-12-15",
				AmountMinor:  *req.AmountMinor,
				Currency:     "CNY",
				Direction:    "expense",
				MerchantName: req.MerchantName,
				Status:       "confirmed",
			},
			Confirmed:   true,
			Revision:    2,
			DisplayText: "¥18.50",
			AuditIDs:    []string{"aud_1", "aud_2"},
		}, nil
	})

	body := []byte(`{"idempotency_key":"qc_01JF0X9Z4T7Q","amount_minor":1850,"currency":"CNY","direction":"expense","merchant_name":"瑞幸","confirm":true}`)
	res := hub.do(t, http.MethodPost, "/v1/shortcuts/quick-capture", hub.accessToken, body, nil)
	if res.status != http.StatusOK {
		t.Fatalf("structured status = %d body=%s", res.status, res.body)
	}
	var out QuickCaptureV2Response
	if err := json.Unmarshal(res.body, &out); err != nil {
		t.Fatalf("decode: %v (%s)", err, res.body)
	}
	if out.Status != "confirmed" || !out.Confirmed || out.Revision != 2 || out.AmountMinor != 1850 {
		t.Fatalf("response = %+v", out)
	}
	if len(out.AuditIDs) != 2 {
		t.Fatalf("v2 response fields = %+v", out)
	}
	var raw map[string]any
	if err := json.Unmarshal(res.body, &raw); err != nil {
		t.Fatalf("decode raw: %v", err)
	}
	if raw["amount_text"] != "¥18.50" {
		t.Fatalf("amount_text = %v (%s)", raw["amount_text"], res.body)
	}
	if !gotReq.Confirm || gotReq.AmountMinor == nil || *gotReq.AmountMinor != 1850 {
		t.Fatalf("hook request = %+v", gotReq)
	}
	if gotCaller.Kind != "session" || gotCaller.PrincipalKind != PrincipalDeviceSession || gotCaller.DeviceID != hub.deviceID {
		t.Fatalf("caller = %+v", gotCaller)
	}
}

func TestQuickCaptureV2StructuredScopes(t *testing.T) {
	hub := newTestHub(t)
	var confirmSeen bool
	var callerSeen CallerIdentity
	hub.handler.SetQuickCaptureStructured(func(_ context.Context, req QuickCaptureV2Request, caller CallerIdentity) (QuickCaptureV2Response, error) {
		confirmSeen = req.Confirm
		callerSeen = caller
		return QuickCaptureV2Response{
			ShortcutsQuickCaptureResponse: ShortcutsQuickCaptureResponse{EntryID: "led_1", BusinessDate: "2026-12-15", AmountMinor: *req.AmountMinor, Currency: "CNY", Direction: "expense", Status: "pending"},
		}, nil
	})

	pendingToken := hub.createToken(t, CreateAutomationTokenRequest{Label: "Capture pending", Scopes: []string{ScopeCapturePending}})
	confirmToken := hub.createToken(t, CreateAutomationTokenRequest{Label: "Capture confirm", Scopes: []string{ScopeCaptureConfirm}})
	widgetsToken := hub.createToken(t, CreateAutomationTokenRequest{Label: "Widgets only", Scopes: []string{ScopeWidgetsRead}})

	// widgets:read only cannot capture at all.
	body := []byte(`{"idempotency_key":"qc_1","amount_minor":1850,"confirm":false}`)
	res := hub.do(t, http.MethodPost, "/v1/shortcuts/quick-capture", widgetsToken.Token, body, nil)
	if res.status != http.StatusForbidden || res.errCode(t) != CodeScopeDenied {
		t.Fatalf("widgets token capture = %d %s", res.status, res.body)
	}

	// capture:pending can write pending entries...
	res = hub.do(t, http.MethodPost, "/v1/shortcuts/quick-capture", pendingToken.Token, body, nil)
	if res.status != http.StatusOK {
		t.Fatalf("capture:pending status = %d body=%s", res.status, res.body)
	}
	if callerSeen.Kind != "automation" || callerSeen.PrincipalKind != PrincipalIngressToken || callerSeen.TokenID != pendingToken.TokenID {
		t.Fatalf("automation caller = %+v", callerSeen)
	}

	// ...but cannot confirm.
	bodyConfirm := []byte(`{"idempotency_key":"qc_2","amount_minor":1850,"confirm":true}`)
	res = hub.do(t, http.MethodPost, "/v1/shortcuts/quick-capture", pendingToken.Token, bodyConfirm, nil)
	if res.status != http.StatusForbidden || res.errCode(t) != CodeScopeDenied {
		t.Fatalf("capture:pending + confirm = %d %s", res.status, res.body)
	}

	// capture:confirm implies pending and may confirm.
	res = hub.do(t, http.MethodPost, "/v1/shortcuts/quick-capture", confirmToken.Token, bodyConfirm, nil)
	if res.status != http.StatusOK {
		t.Fatalf("capture:confirm status = %d body=%s", res.status, res.body)
	}
	if !confirmSeen {
		t.Fatal("confirm flag not forwarded")
	}
}

func TestQuickCaptureV2ValidationMatrix(t *testing.T) {
	hub := newTestHub(t)
	hub.handler.SetQuickCaptureStructured(func(_ context.Context, req QuickCaptureV2Request, _ CallerIdentity) (QuickCaptureV2Response, error) {
		return QuickCaptureV2Response{ShortcutsQuickCaptureResponse: ShortcutsQuickCaptureResponse{EntryID: "led_1"}}, nil
	})
	hub.handler.SetShortcutsQuickCapture(func(context.Context, string, string) (ShortcutsQuickCaptureResponse, error) {
		return v1QuickCaptureResponse(), nil
	})

	cases := []struct {
		name string
		body string
	}{
		{"text with confirm", `{"idempotency_key":"qc_1","text":"瑞幸 18.5 咖啡","confirm":true}`},
		{"text and amount", `{"idempotency_key":"qc_1","text":"瑞幸 18.5 咖啡","amount_minor":1850}`},
		{"neither text nor amount", `{"idempotency_key":"qc_1"}`},
		{"zero amount", `{"idempotency_key":"qc_1","amount_minor":0}`},
		{"negative amount", `{"idempotency_key":"qc_1","amount_minor":-5}`},
		{"missing idempotency key", `{"amount_minor":1850}`},
		{"idempotency key with space", `{"idempotency_key":"qc 1","amount_minor":1850}`},
		{"idempotency key too long", `{"idempotency_key":"` + strings.Repeat("a", 201) + `","amount_minor":1850}`},
		{"unknown field", `{"idempotency_key":"qc_1","amount_minor":1850,"surprise":true}`},
	}
	for _, tc := range cases {
		res := hub.do(t, http.MethodPost, "/v1/shortcuts/quick-capture", hub.accessToken, []byte(tc.body), nil)
		if res.status != http.StatusBadRequest || res.errCode(t) != CodeInvalidArgument {
			t.Fatalf("%s = %d %s", tc.name, res.status, res.body)
		}
	}
}

func TestQuickCaptureV2StructuredHookMissing(t *testing.T) {
	hub := newTestHub(t)

	body := []byte(`{"idempotency_key":"qc_1","amount_minor":1850}`)
	res := hub.do(t, http.MethodPost, "/v1/shortcuts/quick-capture", hub.accessToken, body, nil)
	if res.status != http.StatusNotFound || res.errCode(t) != CodeNotFound {
		t.Fatalf("missing structured hook = %d %s", res.status, res.body)
	}
}

func TestQuickCaptureV2HealthzCapabilities(t *testing.T) {
	hub := newTestHub(t)
	health := hub.do(t, http.MethodGet, "/v1/healthz", "", nil, nil)
	if strings.Contains(string(health.body), "shortcuts.v2") {
		t.Fatalf("healthz advertises shortcuts.v2 without hook: %s", health.body)
	}
	hub.handler.SetQuickCaptureStructured(func(context.Context, QuickCaptureV2Request, CallerIdentity) (QuickCaptureV2Response, error) {
		return QuickCaptureV2Response{}, nil
	})
	health = hub.do(t, http.MethodGet, "/v1/healthz", "", nil, nil)
	if !strings.Contains(string(health.body), "shortcuts.v2") {
		t.Fatalf("healthz missing shortcuts.v2: %s", health.body)
	}
}
