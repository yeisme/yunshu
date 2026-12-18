package synchub

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/store"
)

func TestGuestPassScopingRedactionMaxUsesAndReadOnly(t *testing.T) {
	env := newTestLedgerAndVault(t)
	ctx := context.Background()

	// Create two accounts (acctA in scope, acctB out of scope).
	last4A := "4321"
	acctA, err := env.ledgerApp.CreateAccount(ctx, app.AccountWriteRequest{
		IdempotencyKey: "gp-acct-a",
		Name:           "CMB Card 88881234",
		AccountType:    "card",
		Currency:       "CNY",
		Last4:          &last4A,
	})
	if err != nil {
		t.Fatalf("CreateAccount A: %v", err)
	}
	acctB, err := env.ledgerApp.CreateAccount(ctx, app.AccountWriteRequest{
		IdempotencyKey: "gp-acct-b",
		Name:           "Secret Savings",
		AccountType:    "bank",
		Currency:       "CNY",
	})
	if err != nil {
		t.Fatalf("CreateAccount B: %v", err)
	}

	// Seed one confirmed entry in acctA and one in acctB.
	merchA := "Private Clinic 62221234"
	noteA := "Card 4321 secret memo"
	resA, err := env.ledgerApp.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "gp-e1",
		AccountID:      acctA.AccountID,
		OccurredAt:     env.now.Format(time.RFC3339),
		AmountMinor:    15000,
		Currency:       "CNY",
		Direction:      "expense",
		MerchantName:   &merchA,
		Note:           &noteA,
		Status:         "pending",
		PendingReason:  "missing_evidence",
	})
	if err != nil {
		t.Fatalf("RecordEntry A: %v", err)
	}
	if _, err := env.ledgerApp.ConfirmEntries(ctx, []string{resA.EntryID}, app.WriteRequest{
		IdempotencyKey:   "gp-e1-confirm",
		ExpectedRevision: resA.Revision,
	}); err != nil {
		t.Fatalf("ConfirmEntries A: %v", err)
	}
	merchB := "Hidden Income"
	resB, err := env.ledgerApp.RecordEntry(ctx, app.WriteRequest{
		IdempotencyKey: "gp-e2",
		AccountID:      acctB.AccountID,
		OccurredAt:     env.now.Format(time.RFC3339),
		AmountMinor:    999900,
		Currency:       "CNY",
		Direction:      "income",
		MerchantName:   &merchB,
		Status:         "pending",
		PendingReason:  "missing_evidence",
	})
	if err != nil {
		t.Fatalf("RecordEntry B: %v", err)
	}
	if _, err := env.ledgerApp.ConfirmEntries(ctx, []string{resB.EntryID}, app.WriteRequest{
		IdempotencyKey:   "gp-e2-confirm",
		ExpectedRevision: resB.Revision,
	}); err != nil {
		t.Fatalf("ConfirmEntries B: %v", err)
	}

	gpm := NewGuestPassManager(GuestPassConfig{
		Store:    env.hubStore,
		Broker:   env.broker,
		Clock:    env.clock,
		Sentinel: env.sentinel,
		LedgerProvider: func(context.Context) (*app.App, *store.Store, error) {
			return env.ledgerApp, env.ledgerDB, nil
		},
	})

	// Owner creates guest pass scoped strictly to acctA, max_uses=2, redact all!
	createBody, _ := json.Marshal(map[string]any{
		"label":                 "Tax CPA",
		"ttl_hours":             12,
		"max_uses":              2,
		"account_ids":           []string{acctA.AccountID},
		"redact_merchants":      true,
		"redact_notes":          true,
		"redact_account_digits": true,
	})
	cReq := httptest.NewRequest(http.MethodPost, "/v1/guest-passes", bytes.NewReader(createBody))
	cReq.Header.Set("Authorization", "Bearer "+env.ownerTok)
	cRec := httptest.NewRecorder()
	gpm.ServeOwnerHTTP(cRec, cReq, env.handler)
	if cRec.Code != http.StatusCreated {
		t.Fatalf("create guest pass failed: %d %s", cRec.Code, cRec.Body.String())
	}
	var created CreateGuestPassResponse
	if err := json.Unmarshal(cRec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode created pass: %v", err)
	}
	if !strings.HasPrefix(created.Token, GuestPassPrefix) {
		t.Fatalf("expected ysg_ token prefix, got %q", created.Token)
	}

	// GET /v1/guest-passes MUST NOT return plaintext token!
	lReq := httptest.NewRequest(http.MethodGet, "/v1/guest-passes", nil)
	lReq.Header.Set("Authorization", "Bearer "+env.ownerTok)
	lRec := httptest.NewRecorder()
	gpm.ServeOwnerHTTP(lRec, lReq, env.handler)
	if strings.Contains(lRec.Body.String(), created.Token) {
		t.Fatalf("GET /v1/guest-passes leaked plaintext guest token!")
	}

	// Non-GET write on /v1/guest/entries MUST return 405!
	postReq := httptest.NewRequest(http.MethodPost, "/v1/guest/entries", bytes.NewReader([]byte(`{}`)))
	postReq.Header.Set("Authorization", "Bearer "+created.Token)
	postRec := httptest.NewRecorder()
	gpm.ServeGuestHTTP(postRec, postReq)
	if postRec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST /v1/guest/entries expected 405, got %d", postRec.Code)
	}

	// Use 1: GET /v1/guest/summary sees ONLY acctA (15000 expense, 0 income) and redacted last4/digits!
	sumReq := httptest.NewRequest(http.MethodGet, "/v1/guest/summary", nil)
	sumReq.Header.Set("Authorization", "Bearer "+created.Token)
	sumRec := httptest.NewRecorder()
	gpm.ServeGuestHTTP(sumRec, sumReq)
	if sumRec.Code != http.StatusOK {
		t.Fatalf("GET /v1/guest/summary failed: %d %s", sumRec.Code, sumRec.Body.String())
	}
	var sumResp GuestSummaryResponse
	if err := json.Unmarshal(sumRec.Body.Bytes(), &sumResp); err != nil {
		t.Fatalf("decode summary: %v", err)
	}
	if sumResp.TotalExpenseMinor != 15000 || sumResp.TotalIncomeMinor != 0 || sumResp.EntryCount != 1 {
		t.Fatalf("summary leaked out-of-scope account: %+v", sumResp)
	}
	if len(sumResp.Accounts) != 1 || sumResp.Accounts[0].Last4 != RedactedPlaceholder || strings.Contains(sumResp.Accounts[0].Name, "88881234") {
		t.Fatalf("account card digits not redacted: %+v", sumResp.Accounts)
	}

	// Use 2: GET /v1/guest/entries sees ONLY acctA entry with merchant & note redacted!
	entReq := httptest.NewRequest(http.MethodGet, "/v1/guest/entries", nil)
	entReq.Header.Set("Authorization", "Bearer "+created.Token)
	entRec := httptest.NewRecorder()
	gpm.ServeGuestHTTP(entRec, entReq)
	if entRec.Code != http.StatusOK {
		t.Fatalf("GET /v1/guest/entries failed: %d %s", entRec.Code, entRec.Body.String())
	}
	var entResp GuestEntriesResponse
	_ = json.Unmarshal(entRec.Body.Bytes(), &entResp)
	if len(entResp.Entries) != 1 || entResp.Entries[0].MerchantName != RedactedPlaceholder || entResp.Entries[0].Note != RedactedPlaceholder {
		t.Fatalf("entries not properly redacted: %+v", entResp.Entries)
	}
	if strings.Contains(entRec.Body.String(), "Private Clinic") || strings.Contains(entRec.Body.String(), "Hidden Income") {
		t.Fatalf("redacted or out-of-scope data leaked in response: %s", entRec.Body.String())
	}

	// Use 3: Exceeded max_uses (2) -> MUST return 401 YUNSHU_GUEST_EXPIRED!
	expReq := httptest.NewRequest(http.MethodGet, "/v1/guest/summary", nil)
	expReq.Header.Set("Authorization", "Bearer "+created.Token)
	expRec := httptest.NewRecorder()
	gpm.ServeGuestHTTP(expRec, expReq)
	if expRec.Code != http.StatusUnauthorized || !bytes.Contains(expRec.Body.Bytes(), []byte(CodeGuestExpired)) {
		t.Fatalf("3rd use expected 401 YUNSHU_GUEST_EXPIRED, got %d %s", expRec.Code, expRec.Body.String())
	}

	// TTL expiry test: issue a pass with 1h TTL, advance clock 2h -> 401 YUNSHU_GUEST_EXPIRED!
	ttl1 := 1
	p2, err := gpm.CreatePass(ctx, CreateGuestPassRequest{Label: "Short", TTLHours: &ttl1, AccountIDs: []string{acctA.AccountID}}, "dev_1")
	if err != nil {
		t.Fatalf("CreatePass 2: %v", err)
	}
	// Requesting out-of-scope account_id -> 403 YUNSHU_SCOPE_DENIED!
	oosReq := httptest.NewRequest(http.MethodGet, "/v1/guest/entries?account_id="+acctB.AccountID, nil)
	oosReq.Header.Set("Authorization", "Bearer "+p2.Token)
	oosRec := httptest.NewRecorder()
	gpm.ServeGuestHTTP(oosRec, oosReq)
	if oosRec.Code != http.StatusForbidden {
		t.Fatalf("out-of-scope account_id expected 403, got %d %s", oosRec.Code, oosRec.Body.String())
	}

	*env.now = env.now.Add(2 * time.Hour)
	ttlReq := httptest.NewRequest(http.MethodGet, "/v1/guest/summary", nil)
	ttlReq.Header.Set("Authorization", "Bearer "+p2.Token)
	ttlRec := httptest.NewRecorder()
	gpm.ServeGuestHTTP(ttlRec, ttlReq)
	if ttlRec.Code != http.StatusUnauthorized || !bytes.Contains(ttlRec.Body.Bytes(), []byte(CodeGuestExpired)) {
		t.Fatalf("expired TTL expected 401 YUNSHU_GUEST_EXPIRED, got %d %s", ttlRec.Code, ttlRec.Body.String())
	}
}
