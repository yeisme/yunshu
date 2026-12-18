package synchub

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/store"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestIngressCaptureTokensSSRFAndSourceLineage(t *testing.T) {
	env := newTestLedgerAndVault(t)
	ctx := context.Background()

	archiveClient := &http.Client{
		Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: http.StatusOK,
				Body:       io.NopCloser(strings.NewReader("receipt-image-bytes")),
				Header:     make(http.Header),
			}, nil
		}),
	}
	ih := NewIngressHandler(IngressConfig{
		Store:         env.hubStore,
		Broker:        env.broker,
		Clock:         env.clock,
		Sentinel:      env.sentinel,
		AgentVaultDir: env.vaultDir,
		LedgerProvider: func(context.Context) (*app.App, *store.Store, error) {
			return env.ledgerApp, env.ledgerDB, nil
		},
		HTTPClient: archiveClient,
	})

	// 1. Issue ingress token via POST /v1/ingress/tokens with allowed_zones=["lan","loopback"].
	tokReq := httptest.NewRequest(http.MethodPost, "/v1/ingress/tokens", bytes.NewReader([]byte(`{
		"label":"Feishu Bot",
		"scopes":["capture:pending"],
		"allowed_zones":["loopback","lan"],
		"source_hint":"feishu"
	}`)))
	tokReq.Header.Set("Authorization", "Bearer "+env.ownerTok)
	tokRec := httptest.NewRecorder()
	ih.ServeHTTP(tokRec, tokReq, env.handler)
	if tokRec.Code != http.StatusCreated {
		t.Fatalf("create ingress token failed: %d %s", tokRec.Code, tokRec.Body.String())
	}
	var issued CreateIngressTokenResponse
	if err := json.Unmarshal(tokRec.Body.Bytes(), &issued); err != nil {
		t.Fatalf("decode token: %v", err)
	}
	if !strings.HasPrefix(issued.Token, AutomationTokenPrefix) {
		t.Fatalf("expected yst_ prefix, got %q", issued.Token)
	}

	// 2. Public IP denied by token's Sentinel allowed_zones -> 403 YUNSHU_NETWORK_POLICY_DENIED.
	pubReq := httptest.NewRequest(http.MethodPost, "/v1/ingress/capture", bytes.NewReader([]byte(`{
		"idempotency_key":"ing-pub-1",
		"source":"feishu",
		"text":"咖啡 25"
	}`)))
	pubReq.Header.Set("Authorization", "Bearer "+issued.Token)
	pubReq.RemoteAddr = "8.8.8.8:443"
	pubRec := httptest.NewRecorder()
	ih.ServeHTTP(pubRec, pubReq, env.handler)
	if pubRec.Code != http.StatusForbidden || !bytes.Contains(pubRec.Body.Bytes(), []byte(CodeNetworkPolicyDenied)) {
		t.Fatalf("expected 403 YUNSHU_NETWORK_POLICY_DENIED, got %d %s", pubRec.Code, pubRec.Body.String())
	}

	// 3. SSRF private evidence_url rejected with 400!
	ssrfReq := httptest.NewRequest(http.MethodPost, "/v1/ingress/capture", bytes.NewReader([]byte(`{
		"idempotency_key":"ing-ssrf-1",
		"source":"feishu",
		"amount_minor":3200,
		"evidence_url":"http://169.254.169.254/latest/meta-data",
		"evidence_mode":"archive"
	}`)))
	ssrfReq.Header.Set("Authorization", "Bearer "+issued.Token)
	ssrfReq.RemoteAddr = "127.0.0.1:50000"
	ssrfRec := httptest.NewRecorder()
	ih.ServeHTTP(ssrfRec, ssrfReq, env.handler)
	if ssrfRec.Code != http.StatusBadRequest {
		t.Fatalf("SSRF URL expected 400, got %d %s", ssrfRec.Code, ssrfRec.Body.String())
	}

	// 4. Valid capture with public evidence_url in archive mode + SSE workspace_changed!
	subCh, unsub := env.broker.Subscribe(DefaultProfileID)
	defer unsub()

	capReq := httptest.NewRequest(http.MethodPost, "/v1/ingress/capture", bytes.NewReader([]byte(`{
		"idempotency_key":"ing-ok-1",
		"source":"feishu",
		"amount_minor":4500,
		"currency":"CNY",
		"direction":"expense",
		"merchant_name":"Blue Bottle",
		"evidence_url":"https://receipts.example.com/r1.png",
		"evidence_mode":"archive"
	}`)))
	capReq.Header.Set("Authorization", "Bearer "+issued.Token)
	capReq.RemoteAddr = "192.168.1.10:50000"
	capRec := httptest.NewRecorder()
	ih.ServeHTTP(capRec, capReq, env.handler)
	if capRec.Code != http.StatusCreated {
		t.Fatalf("capture failed: %d %s", capRec.Code, capRec.Body.String())
	}
	var capResp IngressCaptureResponse
	if err := json.Unmarshal(capRec.Body.Bytes(), &capResp); err != nil {
		t.Fatalf("decode capture resp: %v", err)
	}
	if capResp.Status != "pending" || capResp.Confirmed || capResp.Source != "feishu" || !strings.HasPrefix(capResp.EvidenceRef, "evidence_archive:sha256:") {
		t.Fatalf("unexpected capture resp: %+v", capResp)
	}

	select {
	case ev := <-subCh:
		if ev.Type != EventWorkspaceChanged {
			t.Fatalf("expected EventWorkspaceChanged, got %s", ev.Type)
		}
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for EventWorkspaceChanged")
	}

	// 5. Agent key (with D scope) can write pending draft, but CANNOT set confirm=true!
	agConfirm := httptest.NewRequest(http.MethodPost, "/v1/ingress/capture", bytes.NewReader([]byte(`{
		"idempotency_key":"ing-agent-confirm",
		"source":"webhook",
		"amount_minor":1200,
		"confirm":true
	}`)))
	agConfirm.Header.Set("Authorization", "Bearer "+env.agent1Key)
	agConfirmRec := httptest.NewRecorder()
	ih.ServeHTTP(agConfirmRec, agConfirm, env.handler)
	if agConfirmRec.Code != http.StatusForbidden {
		t.Fatalf("agent confirm=true expected 403, got %d %s", agConfirmRec.Code, agConfirmRec.Body.String())
	}

	agDraft := httptest.NewRequest(http.MethodPost, "/v1/ingress/capture", bytes.NewReader([]byte(`{
		"idempotency_key":"ing-agent-draft",
		"source":"telegram",
		"text":"午饭 38"
	}`)))
	agDraft.Header.Set("Authorization", "Bearer "+env.agent1Key)
	agDraftRec := httptest.NewRecorder()
	ih.ServeHTTP(agDraftRec, agDraft, env.handler)
	if agDraftRec.Code != http.StatusCreated {
		t.Fatalf("agent draft expected 201, got %d %s", agDraftRec.Code, agDraftRec.Body.String())
	}

	// Verify entry persisted as pending.
	entry, err := env.ledgerApp.GetEntry(ctx, capResp.EntryID)
	if err != nil || entry.Status != "pending" {
		t.Fatalf("GetEntry = (%+v, %v)", entry, err)
	}
}
