package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/model"
	"yunshu/internal/store"
	"yunshu/internal/syncclient"
	"yunshu/internal/synchub"
)

type cliSyncEnv struct {
	hubURL   string
	pairURI  string
	password string
	pwFile   string
	clock    func() time.Time
}

func setupCLISyncEnv(t *testing.T) *cliSyncEnv {
	t.Helper()
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, model.Shanghai)
	clock := func() time.Time { return now }

	hubDir := t.TempDir()
	kdfParams := synchub.KDFParams{MemoryKiB: 64, Iterations: 1, Parallelism: 1, KeyLen: 32}
	hubStore, err := synchub.OpenHubStore(hubDir, clock, synchub.WithKDFParams(kdfParams))
	if err != nil {
		t.Fatalf("OpenHubStore: %v", err)
	}
	t.Cleanup(func() { _ = hubStore.Close() })

	password := "cli-e2e-vault-password-2026"
	meta, err := hubStore.InitVault(context.Background(), "CLI Test Hub", password, false, false, false)
	if err != nil {
		t.Fatalf("InitVault: %v", err)
	}
	broker := synchub.NewEventBroker()
	t.Cleanup(broker.Close)

	handler, err := synchub.NewHandler(hubStore, broker, clock, synchub.HandlerOptions{})
	if err != nil {
		t.Fatalf("NewHandler: %v", err)
	}
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)

	pairURI, err := synchub.EncodePairingURI(synchub.PairingPayload{
		V:        2,
		HubID:    meta.HubID,
		HubName:  meta.HubName,
		URLs:     []string{srv.URL},
		IssuedAt: now.Format(time.RFC3339),
	})
	if err != nil {
		t.Fatalf("EncodePairingURI: %v", err)
	}

	pwFile := filepath.Join(t.TempDir(), "vault.pass")
	if err := os.WriteFile(pwFile, []byte(password+"\n"), 0o600); err != nil {
		t.Fatalf("write pwFile: %v", err)
	}

	prevFactory := syncCustodyFactory
	t.Cleanup(func() { syncCustodyFactory = prevFactory })

	return &cliSyncEnv{
		hubURL:   srv.URL,
		pairURI:  pairURI,
		password: password,
		pwFile:   pwFile,
		clock:    clock,
	}
}

func runSyncCLIWithCustody(t *testing.T, custody syncclient.TokenCustody, clock func() time.Time, args ...string) (int, string, string) {
	t.Helper()
	syncCustodyFactory = func() syncclient.TokenCustody { return custody }
	var stdout, stderr bytes.Buffer
	code := runYunshu(context.Background(), args, cli.Options{
		Stdout: &stdout,
		Stderr: &stderr,
		Clock:  clock,
	})
	return code, stdout.String(), stderr.String()
}

func decodeCLIEnvelope[T any](t *testing.T, raw string) model.Envelope[T] {
	t.Helper()
	var env model.Envelope[T]
	if err := json.Unmarshal([]byte(raw), &env); err != nil {
		t.Fatalf("decode CLI envelope %q: %v", raw, err)
	}
	return env
}

func TestCLISyncFullWorkflow(t *testing.T) {
	env := setupCLISyncEnv(t)
	dbA := filepath.Join(t.TempDir(), "cli_a.db")
	dbB := filepath.Join(t.TempDir(), "cli_b.db")
	custodyA := syncclient.NewMemoryCustody()
	custodyB := syncclient.NewMemoryCustody()

	// Pre-create both SQLite databases so they start clean.
	for _, p := range []string{dbA, dbB} {
		st, err := store.OpenStore(p)
		if err != nil {
			t.Fatalf("OpenStore(%s): %v", p, err)
		}
		_ = st.Close()
	}

	// 1. `yunshu sync status --json` before pairing -> mode=local_only.
	code, out, errOut := runSyncCLIWithCustody(t, custodyA, env.clock, "sync", "status", "--db", dbA, "--json")
	if code != cli.ExitOK {
		t.Fatalf("sync status failed: code=%d out=%s err=%s", code, out, errOut)
	}
	stEnv := decodeCLIEnvelope[syncclient.SyncStatus](t, out)
	if stEnv.Data == nil || stEnv.Data.Mode != "local_only" {
		t.Fatalf("expected local_only status, got %+v", stEnv)
	}

	// 2. Pair DB A using --url + --password-file.
	code, out, errOut = runSyncCLIWithCustody(t, custodyA, env.clock, "sync", "pair",
		"--db", dbA,
		"--url", env.hubURL,
		"--password-file", env.pwFile,
		"--device-name", "CLI-Device-A",
		"--json",
	)
	if code != cli.ExitOK {
		t.Fatalf("sync pair A failed: code=%d out=%s err=%s", code, out, errOut)
	}
	pairA := decodeCLIEnvelope[syncclient.SyncStatus](t, out)
	if pairA.Data == nil || pairA.Data.Mode != "paired" || pairA.Data.DeviceID == "" {
		t.Fatalf("unexpected pairA result: %+v", pairA)
	}

	// 3. Pair DB B using --uri + --password-env.
	t.Setenv("YUNSHU_CLI_TEST_PW", env.password)
	code, out, errOut = runSyncCLIWithCustody(t, custodyB, env.clock, "sync", "pair",
		"--db", dbB,
		"--uri", env.pairURI,
		"--password-env", "YUNSHU_CLI_TEST_PW",
		"--device-name", "CLI-Device-B",
		"--json",
	)
	if code != cli.ExitOK {
		t.Fatalf("sync pair B failed: code=%d out=%s err=%s", code, out, errOut)
	}
	pairB := decodeCLIEnvelope[syncclient.SyncStatus](t, out)
	if pairB.Data == nil || pairB.Data.Mode != "paired" || pairB.Data.DeviceID == "" || pairB.Data.DeviceID == pairA.Data.DeviceID {
		t.Fatalf("unexpected pairB result: %+v", pairB)
	}

	// 4. Write a ledger entry directly in DB A -> push-pull A -> push-pull B -> verify synced in DB B.
	stA, err := store.OpenStore(dbA)
	if err != nil {
		t.Fatal(err)
	}
	appA := app.New(stA, app.WithClock(env.clock))
	merchant := "CLI同步测试咖啡"
	rec, err := appA.RecordEntry(context.Background(), app.WriteRequest{
		IdempotencyKey: "cli-sync-entry-1",
		OccurredAt:     "2026-12-10T09:45:00+08:00",
		AmountMinor:    2900,
		Currency:       "CNY",
		Direction:      "expense",
		MerchantName:   &merchant,
		Status:         "pending",
	})
	if err != nil {
		_ = stA.Close()
		t.Fatalf("RecordEntry on dbA: %v", err)
	}
	_ = stA.Close()

	code, out, errOut = runSyncCLIWithCustody(t, custodyA, env.clock, "sync", "push-pull", "--db", dbA, "--json")
	if code != cli.ExitOK {
		t.Fatalf("sync push-pull A failed: code=%d out=%s err=%s", code, out, errOut)
	}
	resA := decodeCLIEnvelope[syncclient.SyncResult](t, out)
	if resA.Data == nil || resA.Data.PushedCount == 0 {
		t.Fatalf("expected DB A push-pull to push entry, got %+v", resA)
	}

	code, out, errOut = runSyncCLIWithCustody(t, custodyB, env.clock, "sync", "push-pull", "--db", dbB, "--json")
	if code != cli.ExitOK {
		t.Fatalf("sync push-pull B failed: code=%d out=%s err=%s", code, out, errOut)
	}
	resB := decodeCLIEnvelope[syncclient.SyncResult](t, out)
	if resB.Data == nil || resB.Data.PulledCount == 0 || resB.Data.AppliedCount == 0 {
		t.Fatalf("expected DB B push-pull to pull and apply entry, got %+v", resB)
	}

	stB, err := store.OpenStore(dbB)
	if err != nil {
		t.Fatal(err)
	}
	entriesB, err := app.New(stB, app.WithClock(env.clock)).QueryEntries(context.Background(), app.EntryQuery{PageSize: 20})
	_ = stB.Close()
	if err != nil || entriesB.Total != 1 || entriesB.Items[0].EntryID != rec.EntryID || entriesB.Items[0].AmountMinor != 2900 {
		t.Fatalf("DB B did not receive synced entry: %+v err=%v", entriesB, err)
	}

	// 5. `yunshu sync devices --json` lists both paired devices.
	code, out, errOut = runSyncCLIWithCustody(t, custodyA, env.clock, "sync", "devices", "--db", dbA, "--json")
	if code != cli.ExitOK {
		t.Fatalf("sync devices failed: code=%d out=%s err=%s", code, out, errOut)
	}
	var devPayload struct {
		Devices []syncclient.RemoteDevice `json:"devices"`
		Total   int                       `json:"total"`
	}
	devEnv := decodeCLIEnvelope[json.RawMessage](t, out)
	if err := json.Unmarshal(*devEnv.Data, &devPayload); err != nil {
		t.Fatalf("unmarshal devices data: %v", err)
	}
	if devPayload.Total != 2 || len(devPayload.Devices) != 2 {
		t.Fatalf("expected 2 devices, got %+v", devPayload)
	}

	// 6. `yunshu sync conflicts --json` returns empty list cleanly.
	code, out, errOut = runSyncCLIWithCustody(t, custodyA, env.clock, "sync", "conflicts", "--db", dbA, "--json")
	if code != cli.ExitOK {
		t.Fatalf("sync conflicts failed: code=%d out=%s err=%s", code, out, errOut)
	}
	if !strings.Contains(out, `"total":0`) {
		t.Fatalf("expected 0 conflicts in %s", out)
	}

	// 7. Revoke Device B from CLI A -> Device B next push-pull fails with YUNSHU_DEVICE_REVOKED.
	code, out, errOut = runSyncCLIWithCustody(t, custodyA, env.clock, "sync", "devices", "--db", dbA, "--revoke", pairB.Data.DeviceID, "--json")
	if code != cli.ExitOK {
		t.Fatalf("sync devices --revoke failed: code=%d out=%s err=%s", code, out, errOut)
	}

	code, out, _ = runSyncCLIWithCustody(t, custodyB, env.clock, "sync", "push-pull", "--db", dbB, "--json")
	if code == cli.ExitOK {
		t.Fatalf("expected revoked DB B push-pull to fail, got code=0 out=%s", out)
	}
	if !strings.Contains(out, "YUNSHU_DEVICE_REVOKED") {
		t.Fatalf("expected YUNSHU_DEVICE_REVOKED in output, got: %s", out)
	}
}

func TestCLISyncValidationErrors(t *testing.T) {
	env := setupCLISyncEnv(t)
	db := filepath.Join(t.TempDir(), "neg.db")
	custody := syncclient.NewMemoryCustody()
	st, err := store.OpenStore(db)
	if err != nil {
		t.Fatal(err)
	}
	_ = st.Close()

	// Missing --url and --uri
	code, out, _ := runSyncCLIWithCustody(t, custody, env.clock, "sync", "pair", "--db", db, "--password-file", env.pwFile, "--json")
	if code != cli.ExitInvalidInput || !strings.Contains(out, app.CodeInvalidArgument) {
		t.Fatalf("expected invalid input for missing url/uri, got code=%d out=%s", code, out)
	}

	// Missing password
	code, out, _ = runSyncCLIWithCustody(t, custody, env.clock, "sync", "pair", "--db", db, "--url", env.hubURL, "--json")
	if code != cli.ExitInvalidInput || !strings.Contains(out, app.CodeInvalidArgument) {
		t.Fatalf("expected invalid input for missing password, got code=%d out=%s", code, out)
	}

	// Both --password-file and --password-env rejected
	t.Setenv("YUNSHU_CLI_BOTH_PW", env.password)
	code, out, _ = runSyncCLIWithCustody(t, custody, env.clock, "sync", "pair", "--db", db, "--url", env.hubURL, "--password-file", env.pwFile, "--password-env", "YUNSHU_CLI_BOTH_PW", "--json")
	if code != cli.ExitInvalidInput || !strings.Contains(out, app.CodeInvalidArgument) {
		t.Fatalf("expected invalid input when both password sources provided, got code=%d out=%s", code, out)
	}

	// Push-pull while unpaired fails cleanly
	code, out, _ = runSyncCLIWithCustody(t, custody, env.clock, "sync", "push-pull", "--db", db, "--json")
	if code == cli.ExitOK || !strings.Contains(out, app.CodeInvalidArgument) {
		t.Fatalf("expected unpaired push-pull error, got code=%d out=%s", code, out)
	}
}
