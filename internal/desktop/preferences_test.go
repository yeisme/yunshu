package desktop

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func storeIn(t *testing.T) string { t.Helper(); return filepath.Join(t.TempDir(), "yunshu.db") }

func prefFile(storePath string) string {
	return filepath.Join(filepath.Dir(storePath), "preferences.json")
}

func TestDatasetPreferenceRoundTrip(t *testing.T) {
	for _, key := range []string{"real", "demo"} {
		path := storeIn(t)
		if err := SaveDatasetPreference(path, key); err != nil {
			t.Fatalf("save %s: %v", key, err)
		}
		got, ok := LoadDatasetPreference(path)
		if !ok || got != key {
			t.Fatalf("load = %q,%v want %q,true", got, ok, key)
		}
		raw, err := os.ReadFile(prefFile(path))
		if err != nil || string(raw) != `{"dataset": "`+key+"\"}\n" {
			t.Fatalf("file = %q, %v", raw, err)
		}
	}
}

func TestSaveDatasetPreferenceOverwritesAndLeavesNoTemp(t *testing.T) {
	path := storeIn(t)
	for _, key := range []string{"real", "demo", "real"} {
		if err := SaveDatasetPreference(path, key); err != nil {
			t.Fatal(err)
		}
		if got, ok := LoadDatasetPreference(path); !ok || got != key {
			t.Fatalf("after save %s: %q,%v", key, got, ok)
		}
	}
	entries, err := os.ReadDir(filepath.Dir(path))
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Name() != "preferences.json" {
		t.Fatalf("unexpected leftovers: %v", entries)
	}
}

func TestSaveDatasetPreferenceCreatesParentDir(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nested", "deeper", "yunshu.db")
	if err := SaveDatasetPreference(path, "real"); err != nil {
		t.Fatal(err)
	}
	if got, ok := LoadDatasetPreference(path); !ok || got != "real" {
		t.Fatalf("load = %q,%v", got, ok)
	}
}

func TestSaveDatasetPreferenceRejectsInvalidKey(t *testing.T) {
	path := storeIn(t)
	for _, key := range []string{"", "Real", "DEMO", "bogus", " real"} {
		if err := SaveDatasetPreference(path, key); err == nil {
			t.Fatalf("key %q must be rejected", key)
		}
	}
	if _, err := os.Stat(prefFile(path)); !os.IsNotExist(err) {
		t.Fatalf("invalid key wrote a file: %v", err)
	}
	// Validation precedes the no-op path rule.
	if err := SaveDatasetPreference("", "bogus"); err == nil {
		t.Fatal("invalid key must be rejected even for an empty path")
	}
}

func TestLoadDatasetPreferenceFallbacks(t *testing.T) {
	missing := storeIn(t)
	if got, ok := LoadDatasetPreference(missing); ok || got != "" {
		t.Fatalf("missing file = %q,%v", got, ok)
	}
	cases := map[string]string{
		"corrupt json":  `{"dataset": "real"`,
		"empty file":    ``,
		"invalid value": `{"dataset": "bogus"}`,
		"wrong case":    `{"dataset": "Real"}`,
		"empty value":   `{"dataset": ""}`,
		"missing key":   `{}`,
		"wrong type":    `{"dataset": 7}`,
		"not an object": `"real"`,
	}
	for name, body := range cases {
		path := storeIn(t)
		if err := os.WriteFile(prefFile(path), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		if got, ok := LoadDatasetPreference(path); ok || got != "" {
			t.Fatalf("%s: got %q,%v", name, got, ok)
		}
	}
}

func TestLoadDatasetPreferenceIgnoresUnknownFields(t *testing.T) {
	path := storeIn(t)
	if err := os.WriteFile(prefFile(path), []byte(`{"dataset":"demo","future":1}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if got, ok := LoadDatasetPreference(path); !ok || got != "demo" {
		t.Fatalf("got %q,%v", got, ok)
	}
}

func TestDatasetPreferenceMemoryAndEmptyPathAreNoOps(t *testing.T) {
	cwd := t.TempDir()
	old, _ := os.Getwd()
	if err := os.Chdir(cwd); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chdir(old) })
	for _, path := range []string{"", ":memory:"} {
		if err := SaveDatasetPreference(path, "real"); err != nil {
			t.Fatalf("save(%q) = %v", path, err)
		}
		if got, ok := LoadDatasetPreference(path); ok || got != "" {
			t.Fatalf("load(%q) = %q,%v", path, got, ok)
		}
	}
	entries, _ := os.ReadDir(cwd)
	if len(entries) != 0 {
		t.Fatalf("no-op paths wrote files into the working directory: %v", entries)
	}
}

func TestResolveInitialDatasetPrecedence(t *testing.T) {
	path := storeIn(t)
	if got, err := ResolveInitialDataset("", path); err != nil || got != "demo" {
		t.Fatalf("no env, no saved = %q,%v", got, err)
	}
	if err := SaveDatasetPreference(path, "real"); err != nil {
		t.Fatal(err)
	}
	if got, err := ResolveInitialDataset("", path); err != nil || got != "real" {
		t.Fatalf("saved real = %q,%v", got, err)
	}
	if got, err := ResolveInitialDataset("  \t", path); err != nil || got != "real" {
		t.Fatalf("blank env must fall through to saved = %q,%v", got, err)
	}
	if got, err := ResolveInitialDataset("demo", path); err != nil || got != "demo" {
		t.Fatalf("env demo must beat saved real = %q,%v", got, err)
	}
	if err := SaveDatasetPreference(path, "demo"); err != nil {
		t.Fatal(err)
	}
	if got, err := ResolveInitialDataset(" real ", path); err != nil || got != "real" {
		t.Fatalf("env real must beat saved demo = %q,%v", got, err)
	}
	for _, p := range []string{"", ":memory:"} {
		if got, err := ResolveInitialDataset("", p); err != nil || got != "demo" {
			t.Fatalf("path %q = %q,%v", p, got, err)
		}
	}
}

func TestResolveInitialDatasetInvalidEnvErrors(t *testing.T) {
	path := storeIn(t)
	if err := SaveDatasetPreference(path, "real"); err != nil {
		t.Fatal(err)
	}
	for _, env := range []string{"bogus", "Real", "DEMO", "real,demo"} {
		got, err := ResolveInitialDataset(env, path)
		if err == nil || got != "" {
			t.Fatalf("env %q = %q,%v want error", env, got, err)
		}
		if !strings.Contains(err.Error(), env) {
			t.Fatalf("error should name the bad value: %v", err)
		}
	}
}

func TestResolveInitialDatasetCorruptSavedFallsBackToDemo(t *testing.T) {
	path := storeIn(t)
	if err := os.WriteFile(prefFile(path), []byte("not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got, err := ResolveInitialDataset("", path); err != nil || got != "demo" {
		t.Fatalf("got %q,%v", got, err)
	}
}
