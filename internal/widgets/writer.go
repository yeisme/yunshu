package widgets

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"yunshu/internal/store"
)

// WriteAtomic serializes snap to JSON and atomically publishes it at path via a
// same-directory temp file + fsync + os.Rename, leaving no stray .tmp files on error.
func WriteAtomic(path string, snap WidgetSnapshotV1) error {
	raw, err := json.MarshalIndent(snap, "", "  ")
	if err != nil {
		return fmt.Errorf("widgets: marshal snapshot: %w", err)
	}
	raw = append(raw, '\n')
	return writeBytesAtomic(path, raw)
}

func writeBytesAtomic(path string, data []byte) error {
	cleanPath := strings.TrimSpace(path)
	if cleanPath == "" {
		return errors.New("widgets: output path is required")
	}
	dir := filepath.Dir(cleanPath)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("widgets: create dir %s: %w", dir, err)
	}
	tmp, err := os.CreateTemp(dir, ".widget_snapshot-*.tmp")
	if err != nil {
		return fmt.Errorf("widgets: create temp file: %w", err)
	}
	tmpName := tmp.Name()
	success := false
	defer func() {
		if !success {
			_ = os.Remove(tmpName)
		}
	}()

	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("widgets: chmod temp file: %w", err)
	}
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("widgets: write temp file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("widgets: fsync temp file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("widgets: close temp file: %w", err)
	}
	if err := os.Rename(tmpName, cleanPath); err != nil {
		return fmt.Errorf("widgets: rename %s -> %s: %w", tmpName, cleanPath, err)
	}
	success = true
	return nil
}

// ManagerOptions configures a widget snapshot Manager.
type ManagerOptions struct {
	SnapshotPath        string
	PrefsPath           string
	ProfileID           string
	Clock               func() time.Time
	Debounce            time.Duration
	NotifyBridge        func(ctx context.Context, rawJSON []byte) error
	SyncSummaryProvider func(ctx context.Context) (*WidgetSyncSummary, error)
}

// Manager coordinates widget_prefs.json persistence, debounced snapshot refreshes,
// atomic widget_snapshot.json publishing, and native mobile bridge notification hooks.
type Manager struct {
	store        *store.Store
	snapshotPath string
	prefsPath    string
	profileID    string
	clock        func() time.Time
	debounce     time.Duration
	notifyBridge func(ctx context.Context, rawJSON []byte) error
	syncProvider func(ctx context.Context) (*WidgetSyncSummary, error)

	mu            sync.Mutex
	debounceTimer *time.Timer
	cached        *WidgetSnapshotV1
}

// NewManager creates a Manager backed by st and opts.
func NewManager(st *store.Store, opts ManagerOptions) (*Manager, error) {
	if st == nil {
		return nil, errors.New("widgets: store is required")
	}
	if opts.Clock == nil {
		return nil, errors.New("widgets: clock is required")
	}
	snapPath := strings.TrimSpace(opts.SnapshotPath)
	prefsPath := strings.TrimSpace(opts.PrefsPath)
	if snapPath == "" || prefsPath == "" {
		baseDir := ""
		if p := strings.TrimSpace(st.Path()); p != "" && p != ":memory:" {
			baseDir = filepath.Join(filepath.Dir(p), "widgets")
		} else if cfgDir, err := store.UserConfigDir(); err == nil && cfgDir != "" {
			baseDir = filepath.Join(cfgDir, store.AppName, "widgets")
		}
		if snapPath == "" && baseDir != "" {
			snapPath = filepath.Join(baseDir, "widget_snapshot.json")
		}
		if prefsPath == "" && baseDir != "" {
			prefsPath = filepath.Join(baseDir, "widget_prefs.json")
		}
	}
	if opts.Debounce <= 0 {
		opts.Debounce = 300 * time.Millisecond
	}
	profileID := strings.TrimSpace(opts.ProfileID)
	if profileID == "" {
		profileID = "default"
	}
	return &Manager{
		store:        st,
		snapshotPath: snapPath,
		prefsPath:    prefsPath,
		profileID:    profileID,
		clock:        opts.Clock,
		debounce:     opts.Debounce,
		notifyBridge: opts.NotifyBridge,
		syncProvider: opts.SyncSummaryProvider,
	}, nil
}

// SnapshotPath returns the resolved atomic widget_snapshot.json file path.
func (m *Manager) SnapshotPath() string { return m.snapshotPath }

// PrefsPath returns the resolved widget_prefs.json file path.
func (m *Manager) PrefsPath() string { return m.prefsPath }

// GetPrefs loads persisted widget_prefs.json or returns DefaultWidgetPrefs if absent.
func (m *Manager) GetPrefs() (WidgetPrefs, error) {
	if m.prefsPath == "" {
		return DefaultWidgetPrefs(), nil
	}
	raw, err := os.ReadFile(m.prefsPath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return DefaultWidgetPrefs(), nil
		}
		return WidgetPrefs{}, fmt.Errorf("widgets: read prefs: %w", err)
	}
	var prefs WidgetPrefs
	if err := json.Unmarshal(raw, &prefs); err != nil {
		return WidgetPrefs{}, fmt.Errorf("widgets: parse prefs: %w", err)
	}
	if len(prefs.QuickPresets) == 0 {
		prefs.QuickPresets = DefaultQuickPresets()
	}
	if strings.TrimSpace(prefs.Currency) == "" {
		prefs.Currency = "CNY"
	}
	return prefs, nil
}

// UpdatePrefs atomically persists prefs to widget_prefs.json and immediately refreshes
// the shared widget_snapshot.json + notifies the native bridge so privacy mask changes take effect right away.
func (m *Manager) UpdatePrefs(ctx context.Context, prefs WidgetPrefs) (WidgetPrefs, error) {
	if len(prefs.QuickPresets) == 0 {
		prefs.QuickPresets = DefaultQuickPresets()
	}
	if strings.TrimSpace(prefs.Currency) == "" {
		prefs.Currency = "CNY"
	} else {
		prefs.Currency = strings.ToUpper(strings.TrimSpace(prefs.Currency))
	}
	if m.prefsPath != "" {
		raw, err := json.MarshalIndent(prefs, "", "  ")
		if err != nil {
			return WidgetPrefs{}, err
		}
		if err := writeBytesAtomic(m.prefsPath, append(raw, '\n')); err != nil {
			return WidgetPrefs{}, err
		}
	}
	if _, err := m.Refresh(ctx); err != nil {
		return prefs, err
	}
	return prefs, nil
}

// Refresh rebuilds WidgetSnapshotV1 from live SQLite state, atomically writes widget_snapshot.json,
// and forwards the exact JSON bytes to NotifyBridge when configured.
func (m *Manager) Refresh(ctx context.Context) (WidgetSnapshotV1, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	prefs, err := m.GetPrefs()
	if err != nil {
		return WidgetSnapshotV1{}, err
	}
	var syncSummary *WidgetSyncSummary
	if m.syncProvider != nil {
		if s, serr := m.syncProvider(ctx); serr == nil && s != nil {
			syncSummary = s
		}
	}
	snap, err := BuildSnapshot(ctx, m.store, BuildOptions{
		Clock:         m.clock,
		Currency:      prefs.Currency,
		PrivacyMasked: prefs.PrivacyMasked,
		QuickPresets:  prefs.QuickPresets,
		ProfileID:     m.profileID,
		SyncSummary:   syncSummary,
	})
	if err != nil {
		return WidgetSnapshotV1{}, err
	}

	raw, err := json.MarshalIndent(snap, "", "  ")
	if err != nil {
		return WidgetSnapshotV1{}, err
	}
	raw = append(raw, '\n')

	if m.snapshotPath != "" {
		if err := writeBytesAtomic(m.snapshotPath, raw); err != nil {
			return WidgetSnapshotV1{}, err
		}
	}
	if m.notifyBridge != nil {
		if err := m.notifyBridge(ctx, raw); err != nil {
			return snap, fmt.Errorf("widgets: notify bridge: %w", err)
		}
	}

	m.mu.Lock()
	snapCopy := snap
	m.cached = &snapCopy
	m.mu.Unlock()
	return snap, nil
}

// GetSnapshot returns the cached/on-disk snapshot or refreshes if not yet materialized.
func (m *Manager) GetSnapshot(ctx context.Context) (WidgetSnapshotV1, error) {
	m.mu.Lock()
	if m.cached != nil {
		s := *m.cached
		m.mu.Unlock()
		return s, nil
	}
	m.mu.Unlock()

	if m.snapshotPath != "" {
		if raw, err := os.ReadFile(m.snapshotPath); err == nil {
			var snap WidgetSnapshotV1
			if err := json.Unmarshal(raw, &snap); err == nil && snap.SchemaVersion == SnapshotSchemaVersion {
				m.mu.Lock()
				snapCopy := snap
				m.cached = &snapCopy
				m.mu.Unlock()
				return snap, nil
			}
		}
	}
	return m.Refresh(ctx)
}

// ScheduleRefresh coalesces bursts of mutations into one debounced Refresh call.
func (m *Manager) ScheduleRefresh(ctx context.Context) {
	if ctx == nil {
		ctx = context.Background()
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.debounceTimer != nil {
		m.debounceTimer.Stop()
	}
	m.debounceTimer = time.AfterFunc(m.debounce, func() {
		_, _ = m.Refresh(ctx)
	})
}

// Stop cancels any pending debounced refresh timer.
func (m *Manager) Stop() {
	m.mu.Lock()
	if m.debounceTimer != nil {
		m.debounceTimer.Stop()
		m.debounceTimer = nil
	}
	m.mu.Unlock()
}
