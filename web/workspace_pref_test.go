package main

import (
	"os"
	"path/filepath"
	"testing"

	"yunshu/internal/desktop"
)

// useIsolatedPrefStore binds a file-backed store in t.TempDir() so preferences
// land in the temp dir, never in the user's real application directory.
func useIsolatedPrefStore(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "yunshu.db")
	s, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	mu.Lock()
	oldStore, oldKey := appStore, current
	appStore, current = s, "demo"
	mu.Unlock()
	t.Cleanup(func() { mu.Lock(); appStore, current = oldStore, oldKey; mu.Unlock() })
	return s.Path()
}

func TestSetDatasetPersistsPreference(t *testing.T) {
	path := useIsolatedPrefStore(t)
	prefs := filepath.Join(filepath.Dir(path), "preferences.json")
	if _, err := os.Stat(prefs); !os.IsNotExist(err) {
		t.Fatalf("preferences.json must not exist before a switch: %v", err)
	}
	if got, err := desktop.ResolveInitialDataset("", path); err != nil || got != "demo" {
		t.Fatalf("initial = %q,%v", got, err)
	}
	info, err := (Workspace{}).SetDataset("real")
	if err != nil || info.Dataset != "real" {
		t.Fatalf("SetDataset(real) = %+v, %v", info, err)
	}
	raw, err := os.ReadFile(prefs)
	if err != nil || string(raw) != "{\"dataset\": \"real\"}\n" {
		t.Fatalf("preferences.json = %q, %v", raw, err)
	}
	if got, err := desktop.ResolveInitialDataset("", path); err != nil || got != "real" {
		t.Fatalf("re-resolved = %q,%v want real", got, err)
	}
	// YUNSHU_DATASET=demo overrides the saved real preference.
	if got, err := desktop.ResolveInitialDataset("demo", path); err != nil || got != "demo" {
		t.Fatalf("env override = %q,%v want demo", got, err)
	}
	if _, err := (Workspace{}).SetDataset("demo"); err != nil {
		t.Fatal(err)
	}
	if got, ok := desktop.LoadDatasetPreference(path); !ok || got != "demo" {
		t.Fatalf("after demo switch = %q,%v", got, ok)
	}
}

func TestSetDatasetInvalidKeyDoesNotPersist(t *testing.T) {
	path := useIsolatedPrefStore(t)
	if _, err := (Workspace{}).SetDataset("bogus"); err == nil {
		t.Fatal("unknown dataset must be rejected")
	}
	if _, ok := desktop.LoadDatasetPreference(path); ok {
		t.Fatal("rejected switch persisted a preference")
	}
}

func TestSetDatasetSurvivesUnwritablePreference(t *testing.T) {
	path := useIsolatedPrefStore(t)
	// A non-empty directory squats on preferences.json so the atomic rename
	// cannot succeed; the in-memory switch must still go through.
	blocker := filepath.Join(filepath.Dir(path), "preferences.json")
	if err := os.MkdirAll(filepath.Join(blocker, "keep"), 0o700); err != nil {
		t.Fatal(err)
	}
	info, err := (Workspace{}).SetDataset("real")
	if err != nil || info.Dataset != "real" {
		t.Fatalf("SetDataset must succeed despite persistence failure: %+v, %v", info, err)
	}
	mu.RLock()
	key := current
	mu.RUnlock()
	if key != "real" {
		t.Fatalf("current = %q", key)
	}
}
