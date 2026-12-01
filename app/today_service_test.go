package main

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"yunshu/internal/desktop"
	"yunshu/internal/store"
)

// TestMain keeps every test away from the user's real application directory:
// newLocalToday must never read ~/Library/Application Support/Yunshu/preferences.json.
func TestMain(m *testing.M) {
	userStorePath = func() (string, error) { return "", nil }
	os.Exit(m.Run())
}

func isolatePrefGlobals(t *testing.T) {
	t.Helper()
	mu.Lock()
	oldKey := current
	mu.Unlock()
	t.Cleanup(func() { mu.Lock(); current = oldKey; mu.Unlock() })
}

func TestNewLocalTodayDatasetPrecedence(t *testing.T) {
	path := filepath.Join(t.TempDir(), "yunshu.db")
	userStorePath = func() (string, error) { return path, nil }
	t.Cleanup(func() { userStorePath = func() (string, error) { return "", nil } })

	t.Setenv(datasetEnv, "")
	if l, err := newLocalToday(); err != nil || l.Dataset() != "demo" {
		t.Fatalf("no env/no saved = %v, %v", l, err)
	}
	if err := desktop.SaveDatasetPreference(path, "real"); err != nil {
		t.Fatal(err)
	}
	if l, err := newLocalToday(); err != nil || l.Dataset() != "real" {
		t.Fatalf("saved real = %v, %v", l, err)
	}
	t.Setenv(datasetEnv, " DEMO ")
	if l, err := newLocalToday(); err != nil || l.Dataset() != "demo" {
		t.Fatalf("env demo must beat saved real = %v, %v", l, err)
	}
	if err := desktop.SaveDatasetPreference(path, "demo"); err != nil {
		t.Fatal(err)
	}
	t.Setenv(datasetEnv, "real")
	if l, err := newLocalToday(); err != nil || l.Dataset() != "real" {
		t.Fatalf("env real must beat saved demo = %v, %v", l, err)
	}
	t.Setenv(datasetEnv, "bogus")
	if _, err := newLocalToday(); err == nil {
		t.Fatal("invalid env must be rejected even when a preference is saved")
	}
}

func TestNewLocalTodayIgnoresUnlocatablePath(t *testing.T) {
	userStorePath = func() (string, error) { return "", errors.New("no user dir") }
	t.Cleanup(func() { userStorePath = func() (string, error) { return "", nil } })
	t.Setenv(datasetEnv, "")
	l, err := newLocalToday()
	if err != nil || l.Dataset() != "demo" {
		t.Fatalf("got %v, %v", l, err)
	}
}

func TestNewLocalTodayWithStorePath(t *testing.T) {
	t.Setenv(datasetEnv, "")
	if l, err := newLocalTodayWithStorePath(""); err != nil || l.Dataset() != "demo" {
		t.Fatalf("empty path = %v, %v", l, err)
	}
	path := filepath.Join(t.TempDir(), "yunshu.db")
	if err := desktop.SaveDatasetPreference(path, "real"); err != nil {
		t.Fatal(err)
	}
	l, err := newLocalTodayWithStorePath(path)
	if err != nil || l.Dataset() != "real" || l.prefPath != path {
		t.Fatalf("got %+v, %v", l, err)
	}
}

func TestSwitchDatasetPersistsPreference(t *testing.T) {
	isolatePrefGlobals(t)
	path := filepath.Join(t.TempDir(), "yunshu.db")
	db, err := store.OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	local := &localToday{db: db, dataset: "demo"}
	defer local.close()
	storePath := db.Path()

	if err := local.switchDataset("real"); err != nil {
		t.Fatal(err)
	}
	if got, ok := desktop.LoadDatasetPreference(storePath); !ok || got != "real" {
		t.Fatalf("after real = %q,%v", got, ok)
	}
	t.Setenv(datasetEnv, "")
	if got, err := desktop.ResolveInitialDataset("", storePath); err != nil || got != "real" {
		t.Fatalf("restart resolves %q,%v", got, err)
	}
	if got, err := desktop.ResolveInitialDataset("demo", storePath); err != nil || got != "demo" {
		t.Fatalf("env override = %q,%v", got, err)
	}
	if err := local.switchDataset("demo"); err != nil {
		t.Fatal(err)
	}
	if got, ok := desktop.LoadDatasetPreference(storePath); !ok || got != "demo" {
		t.Fatalf("after demo = %q,%v", got, ok)
	}
	if err := local.switchDataset("bogus"); err == nil {
		t.Fatal("unknown dataset must be rejected")
	}
	if got, _ := desktop.LoadDatasetPreference(storePath); got != "demo" {
		t.Fatalf("rejected switch changed the preference to %q", got)
	}
}

func TestSwitchDatasetUsesConstructorPrefPathWithoutOpeningStore(t *testing.T) {
	isolatePrefGlobals(t)
	path := filepath.Join(t.TempDir(), "yunshu.db")
	local := &localToday{dataset: "real", prefPath: path}
	defer local.close()
	if err := local.switchDataset("demo"); err != nil {
		t.Fatal(err)
	}
	if local.db != nil {
		t.Fatal("switching to demo must not open the store")
	}
	if got, ok := desktop.LoadDatasetPreference(path); !ok || got != "demo" {
		t.Fatalf("got %q,%v", got, ok)
	}
}

func TestSwitchDatasetWithoutAnyPathDoesNotPersist(t *testing.T) {
	isolatePrefGlobals(t)
	cwd := t.TempDir()
	old, _ := os.Getwd()
	if err := os.Chdir(cwd); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(old) })
	local := &localToday{dataset: "real"}
	defer local.close()
	if err := local.switchDataset("demo"); err != nil {
		t.Fatal(err)
	}
	if entries, _ := os.ReadDir(cwd); len(entries) != 0 {
		t.Fatalf("unexpected files: %v", entries)
	}
}

func TestSwitchDatasetSurvivesUnwritablePreference(t *testing.T) {
	isolatePrefGlobals(t)
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "preferences.json", "keep"), 0o700); err != nil {
		t.Fatal(err)
	}
	local := &localToday{dataset: "real", prefPath: filepath.Join(dir, "yunshu.db")}
	defer local.close()
	if err := local.switchDataset("demo"); err != nil || local.Dataset() != "demo" {
		t.Fatalf("switch must survive persistence failure: %v, dataset=%s", err, local.Dataset())
	}
}
