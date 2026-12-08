package main

import (
	"os"
	"path/filepath"
	"testing"

	"yunshu/internal/desktop"
)

func TestWorkspaceIgnoresLegacyDataset(t *testing.T) {
	s := testStore(t)
	if err := os.WriteFile(filepath.Join(filepath.Dir(s.Path()), "preferences.json"), []byte(`{"dataset":"demo"}`), 0600); err != nil {
		t.Fatal(err)
	}
	installTestStore(t, s)
	if key, err := desktop.ResolveInitialDataset("", s.Path()); key != "real" || err != nil {
		t.Fatalf("startup = %q, %v", key, err)
	}
	w := Workspace{}
	for _, key := range []string{"demo", "unknown"} {
		if _, err := w.SetDataset(key); err == nil {
			t.Fatalf("accepted %q", key)
		}
	}
	info, err := w.Info()
	if err != nil || info.Dataset != "real" || len(info.Datasets) != 1 || info.Datasets[0].Label != "本地账本" || info.Datasets[0].EntryCount != 0 {
		t.Fatalf("workspace %+v, %v", info, err)
	}
}
