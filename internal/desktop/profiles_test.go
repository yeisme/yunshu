package desktop

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo"
	"yunshu/internal/app"
	"yunshu/internal/profiles"
	"yunshu/internal/store"
)

func profileTestService(t *testing.T) (*Service, *fakeRuntime, *store.Store) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, "config"))
	t.Setenv("AppData", filepath.Join(home, "config"))
	// Production normally keeps these paths together. A legacy location
	// override must not redirect the catalogue or the additional ledgers.
	mygo.App.SetPath(mygo.PathUserData, filepath.Join(home, "legacy"))
	t.Cleanup(func() { mygo.App.SetPath(mygo.PathUserData, "") })
	old, err := store.OpenStore("")
	if err != nil {
		t.Fatal(err)
	}
	svc, rt, _ := newTestService(t, old)
	t.Cleanup(func() {
		svc.SetProfileStoreSwitcher(nil)
		if st, _ := rt.Store(); st != nil {
			if err := st.Close(); err != nil {
				t.Error(err)
			}
		}
		if err := old.Close(); err != nil {
			t.Error(err)
		}
	})
	return svc, rt, old
}

func TestProfileSwitchUsesShellStore(t *testing.T) {
	svc, rt, old := profileTestService(t)
	state, err := svc.ListProfiles()
	if err != nil || len(state.Profiles) != 1 || state.ActiveProfileID != profiles.DefaultID || state.Profiles[0].DBPath != old.Path() {
		t.Fatalf("list: %+v, %v", state, err)
	}
	recordEntry(t, svc, "default-only", 100)
	p, err := svc.CreateProfile("Home", "🌱")
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := os.UserConfigDir()
	if err != nil {
		t.Fatal(err)
	}
	if p.DBPath != filepath.Join(cfg, store.AppName, "profiles", p.ProfileID, "yunshu.db") || p.CreatedAt != "2026-11-21T15:00:00+08:00" {
		t.Fatalf("profile path or clock: %+v", p)
	}
	calls := 0
	svc.SetProfileStoreSwitcher(func(path string) (*store.Store, error) {
		calls++
		next, err := store.OpenStore(path)
		if err == nil {
			rt.setStore(next, nil)
		}
		return next, err
	})
	if got, err := svc.SwitchProfile(p.ProfileID); err != nil || got != p || calls != 1 {
		t.Fatalf("switch: %+v, calls %d, %v", got, calls, err)
	}
	if _, err := old.CountEntries(); err == nil {
		t.Fatal("old handle still open")
	}
	if info, err := os.Stat(old.Path() + "-wal"); !os.IsNotExist(err) && (err != nil || info.Size() != 0) {
		t.Fatalf("uncheckpointed WAL: %v, %v", info, err)
	}
	current, err := rt.Store()
	if err != nil || current.Path() != p.DBPath {
		t.Fatalf("runtime path: %v, %v", current, err)
	}
	if n, err := current.CountEntries(); err != nil || n != 0 {
		t.Fatalf("fresh ledger count: %d, %v", n, err)
	}
	recordEntry(t, svc, "home-one", 200)
	recordEntry(t, svc, "home-two", 300)
	if _, err := svc.SwitchProfile(p.ProfileID); err != nil || calls != 1 {
		t.Fatalf("repeat switch: calls %d, %v", calls, err)
	}
	if _, err := svc.ArchiveProfile(p.ProfileID); err == nil {
		t.Fatal("archived live ledger")
	}
	// A new Service (as at restart) resolves the same catalogue and legacy path
	// even when its runtime is already bound to an additional ledger.
	fresh, err := New(rt).ListProfiles()
	if err != nil || fresh.ActiveProfileID != p.ProfileID || len(fresh.Profiles) != 2 || fresh.Profiles[0].DBPath != old.Path() {
		t.Fatalf("restart: %+v, %v", fresh, err)
	}
	if _, err := svc.SwitchProfile(profiles.DefaultID); err != nil || calls != 2 {
		t.Fatalf("switch back: calls %d, %v", calls, err)
	}
	if _, err := current.CountEntries(); err == nil {
		t.Fatal("secondary store still open")
	}
	back, err := rt.Store()
	if err != nil {
		t.Fatal(err)
	}
	if n, err := back.CountEntries(); err != nil || n != 1 {
		t.Fatalf("default ledger count: %d, %v", n, err)
	}
	if got, err := svc.RenameProfile(p.ProfileID, "Family", "🌳"); err != nil || got.Name != "Family" {
		t.Fatalf("rename: %+v, %v", got, err)
	}
	if got, err := svc.ArchiveProfile(p.ProfileID); err != nil || got.ArchivedAt == "" {
		t.Fatalf("archive: %+v, %v", got, err)
	}
	if _, err := svc.SwitchProfile(p.ProfileID); err == nil || calls != 2 {
		t.Fatalf("archived switch: calls %d, %v", calls, err)
	}
}

func TestProfileSwitchFailureKeepsOldStore(t *testing.T) {
	svc, _, old := profileTestService(t)
	p, err := svc.CreateProfile("Travel", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.SwitchProfile(p.ProfileID); err == nil {
		t.Fatal("switch succeeded without shell hook")
	}
	want := errors.New("cannot open target")
	calls := 0
	svc.SetProfileStoreSwitcher(func(string) (*store.Store, error) { calls++; return nil, want })
	if _, err := svc.SwitchProfile(p.ProfileID); !errors.Is(err, want) || calls != 1 {
		t.Fatalf("switch: calls %d, %v", calls, err)
	}
	if _, err := svc.SwitchProfile("missing"); err == nil || calls != 1 {
		t.Fatalf("missing profile: calls %d, %v", calls, err)
	}
	svc.SetProfileStoreSwitcher(store.OpenStore) // opens a handle but never publishes it
	if _, err := svc.SwitchProfile(p.ProfileID); err == nil {
		t.Fatal("switch succeeded without rebinding runtime")
	}
	// Missing files must not be recreated by the shell's OpenStore callback.
	if err := os.Rename(p.DBPath, p.DBPath+".saved"); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.SwitchProfile(p.ProfileID); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("missing DB: %v", err)
	}
	state, err := svc.ListProfiles()
	if err != nil || state.ActiveProfileID != profiles.DefaultID {
		t.Fatalf("persisted failed selection: %+v, %v", state, err)
	}
	if _, err := old.CountEntries(); err != nil {
		t.Fatalf("failed switch closed old store: %v", err)
	}
}

func TestUpdateProfileSharing(t *testing.T) {
	svc, rt, _ := profileTestService(t)
	p, err := svc.CreateProfile("Family", "")
	if err != nil || p.ShareMode != "private" || p.ShareRole != "owner" {
		t.Fatalf("create: %+v, %v", p, err)
	}
	shared, err := svc.UpdateProfileSharing(p.ProfileID, "shared_member", "viewer")
	if err != nil || shared.ShareRole != "viewer" || shared.ShareMode != "shared_member" {
		t.Fatalf("share: %+v, %v", shared, err)
	}
	if _, err := svc.UpdateProfileSharing(profiles.DefaultID, "shared_member", "viewer"); app.ErrorCode(err) != app.CodeInvalidArgument {
		t.Fatalf("demote default: %v", err)
	}
	state, err := New(rt).ListProfiles()
	if err != nil || len(state.Profiles) != 2 || state.Profiles[1] != shared || state.ActiveProfileID != profiles.DefaultID {
		t.Fatalf("restart: %+v, %v", state, err)
	}
}
