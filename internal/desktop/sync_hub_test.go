package desktop

import (
	"net/http"
	"testing"
)

func TestDesktopSyncHubLifecycle(t *testing.T) {
	svc, _, _ := newTestService(t, openTestStore(t))
	t.Cleanup(func() {
		_, _ = svc.StopSyncHub()
		svc.SetSyncHubManager(nil)
	})

	st, err := svc.SyncHubStatus()
	if err != nil {
		t.Fatalf("SyncHubStatus: %v", err)
	}
	if st.Running {
		t.Fatalf("expected stopped initially")
	}

	st, err = svc.StartSyncHub("127.0.0.1:0")
	if err != nil {
		t.Fatalf("StartSyncHub: %v", err)
	}
	if !st.Running || len(st.ReachableURLs) == 0 {
		t.Fatalf("expected running hub with reachable URLs, got %+v", st)
	}

	resp, err := http.Get(st.ReachableURLs[0] + "/healthz")
	if err != nil {
		t.Fatalf("GET /healthz: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("/healthz status = %d, want 200", resp.StatusCode)
	}

	st, err = svc.SetSyncHubAutoStart(true, "127.0.0.1:0")
	if err != nil {
		t.Fatalf("SetSyncHubAutoStart: %v", err)
	}
	if !st.AutoStart {
		t.Fatalf("expected AutoStart=true")
	}

	st, err = svc.StopSyncHub()
	if err != nil {
		t.Fatalf("StopSyncHub: %v", err)
	}
	if st.Running {
		t.Fatalf("expected Running=false after StopSyncHub")
	}

	// MaybeAutoStartSyncHub should start it again since AutoStart=true
	st, err = svc.MaybeAutoStartSyncHub()
	if err != nil {
		t.Fatalf("MaybeAutoStartSyncHub: %v", err)
	}
	if !st.Running {
		t.Fatalf("expected Running=true after MaybeAutoStartSyncHub")
	}
}
