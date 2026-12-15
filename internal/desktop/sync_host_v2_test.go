package desktop

import (
	"context"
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
	status, err := svc.SyncHostStart(ctx, SyncHostStartRequest{ListenAddr: "127.0.0.1:0", Password: "lane10-password"})
	if err != nil {
		t.Fatal(err)
	}
	if !status.Running || status.BoundAddr == "" {
		t.Fatalf("status=%+v", status)
	}
	defer svc.SyncHostStop(ctx)
	tok, err := svc.SyncHostCreateAutomationToken(ctx, synchub.CreateAutomationTokenRequest{Label: "lane10"})
	if err != nil {
		t.Fatal(err)
	}
	if tok.Token == "" || len(tok.Scopes) != 1 || tok.Scopes[0] != synchub.ScopeWidgetsRead {
		t.Fatalf("token=%+v", tok)
	}
	list, err := svc.SyncHostListAutomationTokens(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || list[0].TokenID != tok.TokenID {
		t.Fatalf("list=%+v", list)
	}
	if err := svc.SyncHostRevokeAutomationToken(ctx, tok.TokenID); err != nil {
		t.Fatal(err)
	}
	list, err = svc.SyncHostListAutomationTokens(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if list[0].Status != "revoked" {
		t.Fatalf("revoked token=%+v", list[0])
	}
	select {
	case <-time.After(20 * time.Millisecond):
	}
}
