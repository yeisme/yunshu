package desktop

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// preferencesFile sits beside the SQLite store; the in-memory store has none.
const (
	preferencesFile = "preferences.json"
	memoryStorePath = ":memory:"
)

type datasetPreference struct {
	Dataset string `json:"dataset"`
}

func validDatasetKey(key string) bool { return key == DatasetReal || key == DatasetDemo }

// preferencesPath returns the preference file living next to the store, or ""
// for stores that have no on-disk home (unset path or in-memory).
func preferencesPath(storePath string) string {
	if storePath == "" || storePath == memoryStorePath {
		return ""
	}
	return filepath.Join(filepath.Dir(storePath), preferencesFile)
}

// LoadDatasetPreference returns the dataset saved beside storePath. Any
// missing, unreadable, corrupt or invalid preference reports ("", false) so
// callers fall back to the default instead of failing to start.
func LoadDatasetPreference(storePath string) (string, bool) {
	path := preferencesPath(storePath)
	if path == "" {
		return "", false
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", false
	}
	var pref datasetPreference
	if err := json.Unmarshal(raw, &pref); err != nil || !validDatasetKey(pref.Dataset) {
		return "", false
	}
	return pref.Dataset, true
}

// SaveDatasetPreference atomically records key beside storePath. It is a no-op
// for an empty or in-memory store path.
func SaveDatasetPreference(storePath string, key string) error {
	if !validDatasetKey(key) {
		return fmt.Errorf("unknown dataset %q", key)
	}
	path := preferencesPath(storePath)
	if path == "" {
		return nil
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, preferencesFile+".*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := func() { _ = os.Remove(tmpName) }
	if _, err := tmp.WriteString(`{"dataset": "` + key + "\"}\n"); err != nil {
		tmp.Close()
		cleanup()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		cleanup()
		return err
	}
	if err := tmp.Close(); err != nil {
		cleanup()
		return err
	}
	if err := replaceFile(tmpName, path); err != nil {
		cleanup()
		return err
	}
	return nil
}

// replaceFile renames src over dst. os.Rename already replaces an existing
// regular file on every supported platform (MoveFileEx with REPLACE_EXISTING
// on Windows); the Windows retry covers the rare sharing violation by removing
// the target and renaming again.
func replaceFile(src, dst string) error {
	err := os.Rename(src, dst)
	if err == nil || runtime.GOOS != "windows" {
		return err
	}
	if rmErr := os.Remove(dst); rmErr != nil && !errors.Is(rmErr, os.ErrNotExist) {
		return err
	}
	return os.Rename(src, dst)
}

// ResolveInitialDataset picks the dataset a shell opens with. A non-empty
// environment value always wins and must be "demo" or "real"; otherwise the
// saved preference beside storePath is used, and finally the demo default.
func ResolveInitialDataset(envVal, storePath string) (string, error) {
	if env := strings.TrimSpace(envVal); env != "" {
		if !validDatasetKey(env) {
			return "", fmt.Errorf("dataset must be demo or real, got %q", env)
		}
		return env, nil
	}
	if saved, ok := LoadDatasetPreference(storePath); ok {
		return saved, nil
	}
	return DatasetDemo, nil
}
