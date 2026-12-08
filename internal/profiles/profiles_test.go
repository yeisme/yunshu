package profiles

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"
	"time"

	"yunshu/internal/model"
	"yunshu/internal/store"
)

func testManager(t *testing.T) *Manager {
	t.Helper()
	root := t.TempDir()
	return NewManager(filepath.Join(root, "config", "Yunshu"), filepath.Join(root, "legacy", "yunshu.db"), func() time.Time {
		return time.Date(2026, 12, 3, 2, 30, 0, 0, time.UTC)
	})
}

func checkMode(t *testing.T, path string, want os.FileMode) {
	t.Helper()
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.IsDir() != want.IsDir() || (runtime.GOOS != "windows" && info.Mode().Perm() != want.Perm()) {
		t.Fatalf("%s: mode %v, want %v", path, info.Mode(), want)
	}
}

func TestProfileLifecycle(t *testing.T) {
	m := testManager(t)
	legacy, err := store.OpenStore(m.defaultDBPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := legacy.Close(); err != nil {
		t.Fatal(err)
	}
	before, err := os.Stat(m.defaultDBPath)
	if err != nil {
		t.Fatal(err)
	}
	state, err := m.List()
	if err != nil {
		t.Fatal(err)
	}
	if state.ActiveProfileID != DefaultID || len(state.Profiles) != 1 {
		t.Fatalf("first list: %+v", state)
	}
	def := state.Profiles[0]
	const stamp = "2026-12-03T10:30:00+08:00"
	if !def.IsDefault || def.ProfileID != DefaultID || def.DBPath != legacy.Path() || def.CreatedAt != stamp {
		t.Fatalf("default: %+v", def)
	}
	checkMode(t, filepath.Join(m.cfgDir, catalogue), 0600)

	name := strings.Repeat("家", 60)
	p, err := m.Create("  "+name+"  ", "🌱")
	if err != nil {
		t.Fatal(err)
	}
	if p.Name != name || p.Icon != "🌱" || p.IsDefault || p.ArchivedAt != "" || p.CreatedAt != stamp || !regexp.MustCompile("^prf_[0-9a-f]+$").MatchString(p.ProfileID) {
		t.Fatalf("created: %+v", p)
	}
	dir := filepath.Join(m.cfgDir, "profiles", p.ProfileID)
	if p.DBPath != filepath.Join(dir, "yunshu.db") {
		t.Fatalf("new DB path: %s", p.DBPath)
	}
	checkMode(t, dir, os.ModeDir|0700)
	checkMode(t, filepath.Join(dir, "attachments"), os.ModeDir|0700)
	marker := filepath.Join(dir, "attachments", "receipt.txt")
	if err := os.WriteFile(marker, []byte("receipt"), 0600); err != nil {
		t.Fatal(err)
	}
	// Maintenance only opens existing files and cannot initialize a missing schema.
	db, err := store.OpenMaintenance(p.DBPath)
	if err != nil {
		t.Fatal(err)
	}
	if count, err := db.CountEntries(); err != nil || count != 0 {
		t.Fatalf("new ledger: count %d, err %v", count, err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	p, err = m.Rename(p.ProfileID, "Travel", "🧳")
	if err != nil || p.Name != "Travel" || p.Icon != "🧳" {
		t.Fatalf("rename: %+v, %v", p, err)
	}
	if _, err := m.SetActive(p.ProfileID); err != nil {
		t.Fatal(err)
	}
	fresh := NewManager(m.cfgDir, m.defaultDBPath, m.clock)
	state, err = fresh.List()
	if err != nil || state.ActiveProfileID != p.ProfileID || len(state.Profiles) != 2 || state.Profiles[1] != p {
		t.Fatalf("reopen: %+v, %v", state, err)
	}
	for _, id := range []string{DefaultID, p.ProfileID} {
		if _, err := m.Archive(id); err == nil {
			t.Fatalf("archived %q", id)
		}
	}
	if _, err := m.SetActive(DefaultID); err != nil {
		t.Fatal(err)
	}
	archived, err := m.Archive(p.ProfileID)
	if err != nil || archived.ArchivedAt != stamp {
		t.Fatalf("archive: %+v, %v", archived, err)
	}
	if _, err := m.SetActive(p.ProfileID); err == nil {
		t.Fatal("selected archived ledger")
	}
	if _, err := m.Rename(p.ProfileID, "Archived", ""); err == nil {
		t.Fatal("renamed archived ledger")
	}
	state, err = fresh.List()
	if err != nil || state.ActiveProfileID != DefaultID || len(state.Profiles) != 2 || state.Profiles[1] != archived {
		t.Fatalf("archived list: %+v, %v", state, err)
	}
	if _, err := os.Stat(p.DBPath); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(marker); err != nil || string(data) != "receipt" {
		t.Fatalf("archived attachment: %q, %v", data, err)
	}
	if next, err := m.Create(p.Name, ""); err != nil || next.DBPath == p.DBPath {
		t.Fatalf("reuse archived name: %+v, %v", next, err)
	}
	after, err := os.Stat(m.defaultDBPath)
	if err != nil || !os.SameFile(before, after) {
		t.Fatalf("legacy file replaced or moved: %v", err)
	}
}

func TestInvalidProfileEdits(t *testing.T) {
	m := testManager(t)
	p, err := m.Create("Travel", "")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"", "  ", " travel ", strings.Repeat("家", 61)} {
		if _, err := m.Create(name, ""); err == nil {
			t.Errorf("created invalid name %q", name)
		}
		if _, err := m.Rename(DefaultID, name, ""); err == nil {
			t.Errorf("renamed to invalid name %q", name)
		}
	}
	if _, err := m.Rename(p.ProfileID, "Travel", "new icon"); err != nil {
		t.Fatal(err)
	}
	if _, err := m.SetActive("missing"); err == nil {
		t.Error("selected missing profile")
	}
	if _, err := m.Archive("missing"); err == nil {
		t.Error("archived missing profile")
	}
	if _, err := m.Rename("missing", "Name", ""); err == nil {
		t.Error("renamed missing profile")
	}
	state, err := m.List()
	if err != nil || len(state.Profiles) != 2 || state.ActiveProfileID != DefaultID {
		t.Fatalf("failed edits changed catalogue: %+v, %v", state, err)
	}
	if _, err := os.Stat(m.defaultDBPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("bootstrapping touched default DB: %v", err)
	}
}

func TestProfileCatalogueRecovery(t *testing.T) {
	m := testManager(t)
	if _, err := m.List(); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(m.cfgDir, catalogue)
	for _, doc := range []string{
		`{}`,
		`{"profiles":[{"profile_id":"default","name":"Mine","db_path":"wrong","archived_at":"yesterday"}]}`,
	} {
		if err := os.WriteFile(path, []byte(doc), 0600); err != nil {
			t.Fatal(err)
		}
		s, err := m.List()
		if err != nil || s.ActiveProfileID != DefaultID || len(s.Profiles) != 1 {
			t.Fatalf("repair: %+v, %v", s, err)
		}
		p := s.Profiles[0]
		if p.DBPath != m.defaultDBPath || !p.IsDefault || p.ArchivedAt != "" {
			t.Fatalf("repaired default: %+v", p)
		}
	}
	for _, doc := range []string{
		"{",
		`{"profiles":[{"profile_id":"prf_../escape","db_path":"outside"}]}`,
		`{"active_profile_id":"missing"}`,
	} {
		if err := os.WriteFile(path, []byte(doc), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := m.List(); err == nil {
			t.Fatalf("accepted bad catalogue: %s", doc)
		}
		raw, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(raw, []byte(doc)) {
			t.Fatalf("overwrote bad catalogue: %q, %v", raw, err)
		}
	}
}

func TestConcurrentManagersReserveNameOnce(t *testing.T) {
	m := testManager(t)
	const workers = 8
	start := make(chan struct{})
	errs := make(chan error, workers)
	for range workers {
		go func() {
			other := NewManager(m.cfgDir, m.defaultDBPath, m.clock)
			<-start
			_, err := other.Create("One", "")
			errs <- err
		}()
	}
	close(start)
	created := 0
	for range workers {
		if <-errs == nil {
			created++
		}
	}
	if created != 1 {
		t.Fatalf("created %d ledgers for the same name", created)
	}
	dirs, err := os.ReadDir(filepath.Join(m.cfgDir, "profiles"))
	if err != nil || len(dirs) != 1 {
		t.Fatalf("profile directories: %v, %v", dirs, err)
	}
}

func TestProfileIDForDBPath(t *testing.T) {
	m := testManager(t)
	if id, err := m.ProfileIDForDBPath(m.defaultDBPath); err != nil || id != DefaultID {
		t.Fatalf("default path = (%q, %v), want %q", id, err, DefaultID)
	}
	if id, err := m.ProfileIDForDBPath(":memory:"); err != nil || id != DefaultID {
		t.Fatalf(":memory: path = (%q, %v), want %q", id, err, DefaultID)
	}
	p, err := m.Create("Work", "💼")
	if err != nil {
		t.Fatal(err)
	}
	if id, err := m.ProfileIDForDBPath(p.DBPath); err != nil || id != p.ProfileID {
		t.Fatalf("created profile path = (%q, %v), want %q", id, err, p.ProfileID)
	}
	if _, err := os.Stat(m.defaultDBPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("ProfileIDForDBPath touched default DB: %v", err)
	}
}

func TestLegacyProfileSharingAndTransitions(t *testing.T) {
	m := testManager(t)
	if err := os.MkdirAll(m.cfgDir, 0700); err != nil {
		t.Fatal(err)
	}
	legacy := fmt.Sprintf(`{"active_profile_id":"prf_ab","profiles":[{"profile_id":"default","is_default":true,"name":"Main","db_path":%q},{"profile_id":"prf_ab","name":"Other","db_path":%q}]}`, m.defaultDBPath, m.dbPath("prf_ab"))
	if err := os.WriteFile(filepath.Join(m.cfgDir, catalogue), []byte(legacy), 0600); err != nil {
		t.Fatal(err)
	}
	state, err := m.List()
	if err != nil || len(state.Profiles) != 2 || state.ActiveProfileID != "prf_ab" {
		t.Fatalf("legacy state: %+v, %v", state, err)
	}
	for _, p := range state.Profiles {
		if p.ShareMode != "private" || p.ShareRole != "owner" || p.ShareGroupID != "" {
			t.Fatalf("legacy profile: %+v", p)
		}
	}
	owner, err := m.UpdateProfileSharing("prf_ab", "shared_owner", "owner")
	if err != nil || !regexp.MustCompile("^grp_[0-9a-f]{32}$").MatchString(owner.ShareGroupID) {
		t.Fatalf("shared owner: %+v, %v", owner, err)
	}
	member, err := m.UpdateProfileSharing("prf_ab", "shared_member", "editor")
	if err != nil || member.ShareGroupID != owner.ShareGroupID || member.ShareRole != "editor" || member.ShareMode != "shared_member" {
		t.Fatalf("shared member: %+v, %v", member, err)
	}
	for _, tc := range [][3]string{{DefaultID, "shared_member", "viewer"}, {"prf_ab", "public", "owner"}, {"prf_ab", "private", "admin"}} {
		if _, err := m.UpdateProfileSharing(tc[0], tc[1], tc[2]); err == nil || !strings.Contains(err.Error(), model.CodeInvalidArgument) {
			t.Fatalf("invalid sharing %v: %v", tc, err)
		}
	}
	fresh := NewManager(m.cfgDir, m.defaultDBPath, m.clock)
	state, err = fresh.List()
	if err != nil || state.Profiles[1] != member || state.Profiles[0].ShareRole != "owner" {
		t.Fatalf("restart: %+v, %v", state, err)
	}
	private, err := fresh.UpdateProfileSharing("prf_ab", "private", "viewer")
	if err != nil || private.ShareMode != "private" || private.ShareRole != "owner" || private.ShareGroupID != "" {
		t.Fatalf("private: %+v, %v", private, err)
	}
	again, err := fresh.UpdateProfileSharing("prf_ab", "shared_owner", "owner")
	if err != nil || again.ShareGroupID == owner.ShareGroupID || again.ShareGroupID == "" {
		t.Fatalf("new group: %+v, %v", again, err)
	}
}
