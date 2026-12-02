package app

import (
	"context"
	"database/sql"
	"testing"
)

func strPtr(s string) *string { return &s }

func TestAccountCardNetworkLifecycleAndAudit(t *testing.T) {
	ctx := context.Background()
	a, st := openAuditTestApp(t)

	// Invalid card_network rejected on create.
	if _, err := a.CreateAccount(ctx, AccountWriteRequest{
		IdempotencyKey: "acct-card-net-bad",
		Name:           "坏卡组织",
		AccountType:    "card",
		Currency:       "CNY",
		CardNetwork:    strPtr("bitcoin_card"),
	}); err == nil {
		t.Fatal("expected invalid card_network error on create")
	}

	// Create with valid card_network (case-insensitive normalized to lowercase).
	created, err := a.CreateAccount(ctx, AccountWriteRequest{
		IdempotencyKey: "acct-card-net-1",
		Name:           "招行全币种",
		AccountType:    "card",
		Currency:       "CNY",
		Last4:          strPtr("8888"),
		CardNetwork:    strPtr("UnionPay_Visa"),
	})
	if err != nil {
		t.Fatalf("CreateAccount: %v", err)
	}
	if created.Account.CardNetwork == nil || *created.Account.CardNetwork != "unionpay_visa" {
		t.Fatalf("created card_network = %v, want unionpay_visa", created.Account.CardNetwork)
	}

	// Verify GetAccount and ListAccounts return card_network, and ledger_accounts mirror synced.
	got, err := a.GetAccount(ctx, created.AccountID)
	if err != nil {
		t.Fatalf("GetAccount: %v", err)
	}
	if got.CardNetwork == nil || *got.CardNetwork != "unionpay_visa" {
		t.Fatalf("GetAccount card_network = %v, want unionpay_visa", got.CardNetwork)
	}
	listed, err := a.ListAccounts(ctx, ListAccountsQuery{})
	if err != nil || len(listed.Items) != 1 || listed.Items[0].CardNetwork == nil || *listed.Items[0].CardNetwork != "unionpay_visa" {
		t.Fatalf("ListAccounts = (%+v, %v)", listed, err)
	}
	var legacyNet string
	if err := st.WithReadTx(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT card_network FROM ledger_accounts WHERE account_id = ?`, created.AccountID).Scan(&legacyNet)
	}); err != nil || legacyNet != "unionpay_visa" {
		t.Fatalf("ledger_accounts card_network = (%q, %v), want unionpay_visa", legacyNet, err)
	}

	// Edit card_network to mastercard.
	edited, err := a.EditAccount(ctx, created.AccountID, AccountWriteRequest{
		IdempotencyKey:   "acct-card-net-edit-1",
		ExpectedRevision: created.Revision,
		CardNetwork:      strPtr("mastercard"),
	})
	if err != nil {
		t.Fatalf("EditAccount: %v", err)
	}
	if edited.Account.CardNetwork == nil || *edited.Account.CardNetwork != "mastercard" {
		t.Fatalf("edited card_network = %v, want mastercard", edited.Account.CardNetwork)
	}

	// Clear card_network.
	cleared, err := a.EditAccount(ctx, created.AccountID, AccountWriteRequest{
		IdempotencyKey:   "acct-card-net-clear-1",
		ExpectedRevision: edited.Revision,
		ClearCardNetwork: true,
	})
	if err != nil {
		t.Fatalf("EditAccount clear: %v", err)
	}
	if cleared.Account.CardNetwork != nil {
		t.Fatalf("cleared card_network = %v, want nil", cleared.Account.CardNetwork)
	}

	// Audit chain remains valid.
	rep, err := a.VerifyAuditChain(ctx)
	if err != nil || !rep.Valid {
		t.Fatalf("VerifyAuditChain = (%+v, %v)", rep, err)
	}
}

func TestAppAppearanceAndAuditPrefixes(t *testing.T) {
	ctx := context.Background()
	a, st := openAuditTestApp(t)

	// Upsert appearance via App layer.
	saved, err := a.UpsertEntityAppearance(ctx, EntityAppearanceUpsertRequest{
		EntityType: "account",
		EntityID:   "acct_app_1",
		IconMode:   "preset",
		IconValue:  "bank:cmb",
		CardStyle:  "platinum",
		Entrypoint: "webview",
	})
	if err != nil {
		t.Fatalf("UpsertEntityAppearance: %v", err)
	}
	if saved.IconValue != "bank:cmb" || saved.AuditID == "" {
		t.Fatalf("unexpected saved appearance: %+v", saved)
	}

	got, err := a.GetEntityAppearance(ctx, "account", "acct_app_1")
	if err != nil || got == nil || got.AppearanceID != saved.AppearanceID {
		t.Fatalf("GetEntityAppearance = (%+v, %v)", got, err)
	}
	list, err := a.ListEntityAppearances(ctx, "account")
	if err != nil || len(list) != 1 {
		t.Fatalf("ListEntityAppearances = (%+v, %v)", list, err)
	}

	// Reject javascript: and SSRF URLs via App layer.
	if _, err := a.UpsertEntityAppearance(ctx, EntityAppearanceUpsertRequest{
		EntityType: "account",
		EntityID:   "acct_app_1",
		IconMode:   "url",
		IconValue:  "javascript:alert(1)",
	}); err == nil {
		t.Fatal("expected error for javascript: icon url")
	}
	if _, err := a.CacheIconURLToVault(ctx, CacheIconURLRequest{
		URL: "https://127.0.0.1/icon.png",
	}); err == nil {
		t.Fatal("expected SSRF error for loopback icon url")
	}

	// Seed an agent_auth.* event and verify both appearance. and agent_auth. prefixes participate in VerifyAuditChain.
	seedAudit(t, st, []AuditRecord{{
		ActorID:        "local-user",
		ActorType:      "user",
		Entrypoint:     "webview",
		Action:         "agent_auth.grant",
		PermissionUsed: "C",
		ResourceRefs:   []string{"agt_1"},
		EvidenceRefs:   []string{"agt_1"},
		AfterHash:      "sha256:1234",
	}})

	if !isAppAuditAction("appearance.upsert") || !isAppAuditAction("agent_auth.grant") {
		t.Fatal("expected appearance. and agent_auth. in isAppAuditAction")
	}
	rep, err := a.VerifyAuditChain(ctx)
	if err != nil || !rep.Valid || rep.Count < 2 {
		t.Fatalf("VerifyAuditChain = (%+v, %v)", rep, err)
	}
}
