package widgets

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"yunshu/internal/model"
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
	// Producer is written into snapshot.producer: desktop | yunshud | cli | mobile.
	Producer string
}

// RefreshOptions configures RefreshIfChanged.
type RefreshOptions struct {
	Trigger  string
	Force    bool
	LockWait time.Duration // 0 -> DefaultLockWait (2s)
}

// RefreshOutcome is the result of one RefreshIfChanged call.
type RefreshOutcome struct {
	Changed     bool
	ContentRev  string
	Path        string
	GeneratedAt string
	DurationMS  int64
	Snapshot    WidgetSnapshotV1
}

// HTTPSnapshot is the compact JSON served by GET /v1/widgets/snapshot.
type HTTPSnapshot struct {
	Body          []byte
	ContentRev    string
	PrivacyMasked bool
	GeneratedAt   string
}

// LastRefreshStatus is the sidecar's last refresh summary.
type LastRefreshStatus struct {
	At         string `json:"at"`
	Trigger    string `json:"trigger"`
	DurationMS int64  `json:"duration_ms"`
	ErrorCode  string `json:"error_code"`
}

// RefreshStatus is the machine-readable form of `yunshu widgets status`.
type RefreshStatus struct {
	Path              string
	Exists            bool
	GeneratedAt       string
	AgeSec            int64
	ContentRev        string
	CurrentContentRev string
	InSync            bool
	PrivacyMasked     bool
	Dirty             bool
	Mode              string
	LastRefresh       LastRefreshStatus
}

// refreshSidecar is widget_refresh_state.json (design §3.3.5).
type refreshSidecar struct {
	V             int    `json:"v"`
	ContentRev    string `json:"content_rev"`
	Fingerprint   string `json:"fingerprint"`
	GeneratedAt   string `json:"generated_at"`
	Producer      string `json:"producer"`
	Trigger       string `json:"trigger"`
	DurationMS    int64  `json:"duration_ms"`
	LastErrorCode string `json:"last_error_code"`
	LastErrorAt   string `json:"last_error_at"`
	Dirty         bool   `json:"dirty"`
}

// Manager coordinates widget_prefs.json persistence, fingerprint-validated snapshot
// builds, cross-process locking, atomic publishing and native bridge notification.
type Manager struct {
	store        *store.Store
	snapshotPath string
	prefsPath    string
	lockPath     string
	sidecarPath  string
	dirtyPath    string
	profileID    string
	producer     string
	clock        func() time.Time
	debounce     time.Duration
	notifyBridge func(ctx context.Context, rawJSON []byte) error
	syncProvider func(ctx context.Context) (*WidgetSyncSummary, error)

	mu            sync.Mutex
	stopped       bool
	inflightWg    sync.WaitGroup
	debounceTimer *time.Timer
	debounceStart time.Time
	cached        *WidgetSnapshotV1
	cachedRev     string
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
	producer := strings.TrimSpace(opts.Producer)
	switch producer {
	case ProducerDesktop, ProducerYunshud, ProducerCLI, ProducerMobile:
	default:
		producer = ProducerDesktop
	}
	dir := filepath.Dir(snapPath)
	return &Manager{
		store:        st,
		snapshotPath: snapPath,
		prefsPath:    prefsPath,
		lockPath:     filepath.Join(dir, LockFileName),
		sidecarPath:  filepath.Join(dir, SidecarFileName),
		dirtyPath:    filepath.Join(dir, DirtyFileName),
		profileID:    profileIDOr(opts.ProfileID),
		producer:     producer,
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

// SidecarPath returns the resolved widget_refresh_state.json path.
func (m *Manager) SidecarPath() string { return m.sidecarPath }

// LockPath returns the resolved cross-process lock path.
func (m *Manager) LockPath() string { return m.lockPath }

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
	return normalizePrefs(prefs), nil
}

// UpdatePrefs atomically persists prefs and refreshes the snapshot so privacy mask
// and preset changes take effect on OS widgets right away.
func (m *Manager) UpdatePrefs(ctx context.Context, prefs WidgetPrefs) (WidgetPrefs, error) {
	normalized := normalizePrefs(prefs)
	if m.prefsPath != "" {
		raw, err := json.MarshalIndent(normalized, "", "  ")
		if err != nil {
			return WidgetPrefs{}, err
		}
		if err := writeBytesAtomic(m.prefsPath, append(raw, '\n')); err != nil {
			return WidgetPrefs{}, err
		}
	}
	if _, err := m.Refresh(ctx); err != nil {
		return normalized, err
	}
	return normalized, nil
}

// Fingerprint computes the persisted cross-process snapshot fingerprint.
func (m *Manager) Fingerprint(ctx context.Context) (Fingerprint, error) {
	prefs, err := m.GetPrefs()
	if err != nil {
		return Fingerprint{}, err
	}
	return ComputeFingerprint(ctx, m.store, FingerprintOptions{
		Clock:         m.clock,
		Currency:      prefs.Currency,
		PrivacyMasked: prefs.PrivacyMasked,
		ProfileID:     m.profileID,
		Prefs:         prefs,
		Sync:          m.syncSummary(ctx),
		HorizonDays:   prefs.UpcomingHorizonDays,
	})
}

func (m *Manager) syncSummary(ctx context.Context) *WidgetSyncSummary {
	if m.syncProvider == nil {
		return nil
	}
	s, err := m.syncProvider(ctx)
	if err != nil || s == nil {
		return nil
	}
	return s
}

// build produces a snapshot for the given prefs and content rev (no file writes).
func (m *Manager) build(ctx context.Context, prefs WidgetPrefs, contentRev string) (WidgetSnapshotV1, error) {
	return BuildSnapshot(ctx, m.store, BuildOptions{
		Clock:         m.clock,
		Currency:      prefs.Currency,
		PrivacyMasked: prefs.PrivacyMasked,
		QuickPresets:  prefs.QuickPresets,
		ProfileID:     m.profileID,
		SyncSummary:   m.syncSummary(ctx),
		ContentRev:    contentRev,
		Producer:      m.producer,
		HorizonDays:   prefs.UpcomingHorizonDays,
	})
}

// GetSnapshot returns a snapshot whose content_rev matches the CURRENT fingerprint.
// A stale on-disk file (F4) or a stale in-memory cache is never returned as-is.
func (m *Manager) GetSnapshot(ctx context.Context) (WidgetSnapshotV1, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	m.mu.Lock()
	defer m.mu.Unlock()

	fp, err := m.Fingerprint(ctx)
	if err != nil {
		return WidgetSnapshotV1{}, err
	}
	if m.cached != nil && m.cachedRev == fp.ContentRev {
		return *m.cached, nil
	}
	prefs, err := m.GetPrefs()
	if err != nil {
		return WidgetSnapshotV1{}, err
	}
	snap, err := m.build(ctx, prefs, fp.ContentRev)
	if err != nil {
		return WidgetSnapshotV1{}, err
	}
	snapCopy := snap
	m.cached = &snapCopy
	m.cachedRev = fp.ContentRev
	return snap, nil
}

// Refresh rebuilds and publishes the snapshot. Unchanged content is not rewritten.
func (m *Manager) Refresh(ctx context.Context) (WidgetSnapshotV1, error) {
	out, err := m.RefreshIfChanged(ctx, RefreshOptions{Trigger: "manual"})
	if err != nil {
		return WidgetSnapshotV1{}, err
	}
	return out.Snapshot, nil
}

// RefreshIfChanged is the fingerprint-validated, cross-process-locked refresh
// (design §3.3.2 / §3.3.4). It never prints and never changes a caller's exit code.
func (m *Manager) RefreshIfChanged(ctx context.Context, o RefreshOptions) (RefreshOutcome, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	started := m.clock()
	trigger := strings.TrimSpace(o.Trigger)
	if trigger == "" {
		trigger = "manual"
	}
	wait := o.LockWait
	if wait <= 0 {
		wait = DefaultLockWait
	}

	lock, err := AcquireLock(ctx, m.lockPath, wait, m.clock)
	if err != nil {
		if errors.Is(err, ErrLockBusy) {
			m.markDirty("busy")
		}
		return RefreshOutcome{}, err
	}
	defer func() { _ = lock.Release() }()

	rounds := 0
	for {
		prefs, perr := m.GetPrefs()
		if perr != nil {
			m.recordFailure(started, "prefs_unreadable", trigger)
			return RefreshOutcome{}, perr
		}
		fp, ferr := m.Fingerprint(ctx)
		if ferr != nil {
			m.recordFailure(started, "fingerprint_failed", trigger)
			return RefreshOutcome{}, ferr
		}
		sidecar := m.readSidecar()
		fileExists := m.snapshotExists()

		if !o.Force && sidecar.ContentRev == fp.ContentRev && fileExists {
			snap, lerr := m.loadDiskSnapshot()
			if lerr == nil {
				m.mu.Lock()
				snapCopy := snap
				m.cached = &snapCopy
				m.cachedRev = fp.ContentRev
				m.mu.Unlock()
				return RefreshOutcome{
					Changed:     false,
					ContentRev:  fp.ContentRev,
					Path:        m.snapshotPath,
					GeneratedAt: snap.GeneratedAt,
					DurationMS:  m.clock().Sub(started).Milliseconds(),
					Snapshot:    snap,
				}, nil
			}
			// Unparseable published file: fall through and rebuild.
		}

		snap, berr := m.build(ctx, prefs, fp.ContentRev)
		if berr != nil {
			m.recordFailure(started, "build_failed", trigger)
			return RefreshOutcome{}, berr
		}
		raw, merr := json.MarshalIndent(snap, "", "  ")
		if merr != nil {
			m.recordFailure(started, "marshal_failed", trigger)
			return RefreshOutcome{}, merr
		}
		raw = append(raw, '\n')
		if err := writeBytesAtomic(m.snapshotPath, raw); err != nil {
			m.recordFailure(started, "write_failed", trigger)
			return RefreshOutcome{}, err
		}
		duration := m.clock().Sub(started).Milliseconds()
		m.writeSidecar(refreshSidecar{
			V:           1,
			ContentRev:  fp.ContentRev,
			Fingerprint: fp.Digest(),
			GeneratedAt: snap.GeneratedAt,
			Producer:    m.producer,
			Trigger:     trigger,
			DurationMS:  duration,
		})
		m.clearDirty()
		m.mu.Lock()
		snapCopy := snap
		m.cached = &snapCopy
		m.cachedRev = fp.ContentRev
		m.mu.Unlock()

		if m.notifyBridge != nil {
			if err := m.notifyBridge(ctx, raw); err != nil {
				m.recordFailure(started, "bridge_notify_failed", trigger)
				return RefreshOutcome{
					Changed: true, ContentRev: fp.ContentRev, Path: m.snapshotPath,
					GeneratedAt: snap.GeneratedAt, DurationMS: duration, Snapshot: snap,
				}, fmt.Errorf("widgets: notify bridge: %w", err)
			}
		}

		// Writes that landed while we held the lock invalidate this content rev:
		// re-check the fingerprint and retry (at most 2 extra rounds).
		again, aerr := m.Fingerprint(ctx)
		if aerr == nil && again.ContentRev != fp.ContentRev && rounds < 2 {
			rounds++
			continue
		}
		return RefreshOutcome{
			Changed:     true,
			ContentRev:  fp.ContentRev,
			Path:        m.snapshotPath,
			GeneratedAt: snap.GeneratedAt,
			DurationMS:  duration,
			Snapshot:    snap,
		}, nil
	}
}

// SnapshotForHTTP returns compact JSON for GET /v1/widgets/snapshot.
// forceMasked applies the privacy mask on top of an unmasked snapshot and derives a
// distinct content rev ("...|m1") so caches never alias masked and unmasked bodies.
func (m *Manager) SnapshotForHTTP(ctx context.Context, forceMasked bool) (HTTPSnapshot, error) {
	snap, err := m.GetSnapshot(ctx)
	if err != nil {
		return HTTPSnapshot{}, err
	}
	rev := snap.ContentRev
	if forceMasked && !snap.PrivacyMasked {
		snap = ApplyPrivacyMask(snap)
		sum := sha256.Sum256([]byte(rev + "|m1"))
		rev = hex.EncodeToString(sum[:])[:16]
		snap.ContentRev = rev
	}
	body, err := json.Marshal(snap)
	if err != nil {
		return HTTPSnapshot{}, fmt.Errorf("widgets: marshal http snapshot: %w", err)
	}
	return HTTPSnapshot{
		Body:          body,
		ContentRev:    rev,
		PrivacyMasked: snap.PrivacyMasked,
		GeneratedAt:   snap.GeneratedAt,
	}, nil
}

// Status reports the published snapshot's freshness against the current fingerprint.
func (m *Manager) Status(ctx context.Context) (RefreshStatus, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	sidecar := m.readSidecar()
	status := RefreshStatus{
		Path:       m.snapshotPath,
		Dirty:      sidecar.Dirty || m.dirtyExists(),
		Mode:       "auto",
		ContentRev: sidecar.ContentRev,
		LastRefresh: LastRefreshStatus{
			At:         sidecar.GeneratedAt,
			Trigger:    sidecar.Trigger,
			DurationMS: sidecar.DurationMS,
			ErrorCode:  sidecar.LastErrorCode,
		},
	}
	snap, err := m.loadDiskSnapshot()
	if err == nil {
		status.Exists = true
		status.GeneratedAt = snap.GeneratedAt
		status.PrivacyMasked = snap.PrivacyMasked
		if snap.ContentRev != "" {
			status.ContentRev = snap.ContentRev
		}
		if generated, perr := time.Parse(time.RFC3339, snap.GeneratedAt); perr == nil {
			status.AgeSec = int64(m.clock().In(model.Shanghai).Sub(generated.In(model.Shanghai)).Seconds())
			if status.AgeSec < 0 {
				status.AgeSec = 0
			}
		}
	}
	fp, ferr := m.Fingerprint(ctx)
	if ferr != nil {
		return status, ferr
	}
	status.CurrentContentRev = fp.ContentRev
	status.InSync = status.Exists && sidecar.ContentRev == fp.ContentRev
	return status, nil
}

// Invalidate schedules a debounced refresh: trailing edge 300ms, at most 2s of
// coalescing so a burst of writes still publishes promptly.
func (m *Manager) Invalidate(reason string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.stopped {
		return
	}
	now := m.clock()
	if m.debounceStart.IsZero() {
		m.debounceStart = now
	}
	if m.debounceTimer != nil {
		m.debounceTimer.Stop()
	}
	delay := m.debounce
	if elapsed := now.Sub(m.debounceStart); elapsed >= 2*time.Second {
		delay = 0
	}
	trigger := reason
	if trigger == "" {
		trigger = "invalidate"
	}
	m.debounceTimer = time.AfterFunc(delay, func() {
		m.mu.Lock()
		if m.stopped {
			m.mu.Unlock()
			return
		}
		m.debounceStart = time.Time{}
		m.debounceTimer = nil
		m.inflightWg.Add(1)
		m.mu.Unlock()
		defer m.inflightWg.Done()
		_, _ = m.RefreshIfChanged(context.Background(), RefreshOptions{Trigger: trigger})
	})
}

// ScheduleRefresh is the v1 name for Invalidate.
func (m *Manager) ScheduleRefresh(ctx context.Context) {
	m.Invalidate("schedule")
}

// Stop cancels any pending debounced refresh timer and waits for in-flight refreshes.
func (m *Manager) Stop() {
	m.mu.Lock()
	m.stopped = true
	if m.debounceTimer != nil {
		m.debounceTimer.Stop()
		m.debounceTimer = nil
	}
	m.debounceStart = time.Time{}
	m.mu.Unlock()
	m.inflightWg.Wait()
}

func (m *Manager) snapshotExists() bool {
	if m.snapshotPath == "" {
		return false
	}
	_, err := os.Stat(m.snapshotPath)
	return err == nil
}

func (m *Manager) loadDiskSnapshot() (WidgetSnapshotV1, error) {
	if m.snapshotPath == "" {
		return WidgetSnapshotV1{}, errors.New("widgets: no snapshot path")
	}
	raw, err := os.ReadFile(m.snapshotPath)
	if err != nil {
		return WidgetSnapshotV1{}, err
	}
	var snap WidgetSnapshotV1
	if err := json.Unmarshal(raw, &snap); err != nil {
		return WidgetSnapshotV1{}, err
	}
	return snap, nil
}

func (m *Manager) readSidecar() refreshSidecar {
	if m.sidecarPath == "" {
		return refreshSidecar{V: 1}
	}
	raw, err := os.ReadFile(m.sidecarPath)
	if err != nil {
		return refreshSidecar{V: 1, Dirty: m.dirtyExists()}
	}
	var sc refreshSidecar
	if err := json.Unmarshal(raw, &sc); err != nil {
		return refreshSidecar{V: 1, Dirty: m.dirtyExists()}
	}
	sc.Dirty = sc.Dirty || m.dirtyExists()
	return sc
}

func (m *Manager) writeSidecar(sc refreshSidecar) {
	if m.sidecarPath == "" {
		return
	}
	raw, err := json.Marshal(sc)
	if err != nil {
		return
	}
	_ = writeBytesAtomic(m.sidecarPath, append(raw, '\n'))
}

func (m *Manager) markDirty(reason string) {
	if m.dirtyPath == "" {
		return
	}
	sc := m.readSidecar()
	sc.V = 1
	sc.Dirty = true
	if reason != "" {
		sc.LastErrorCode = reason
		sc.LastErrorAt = m.clock().In(model.Shanghai).Format(time.RFC3339)
	}
	m.writeSidecar(sc)
	_ = writeBytesAtomic(m.dirtyPath, []byte(reason+"\n"))
}

func (m *Manager) clearDirty() {
	if m.dirtyPath == "" {
		return
	}
	_ = os.Remove(m.dirtyPath)
}

func (m *Manager) dirtyExists() bool {
	if m.dirtyPath == "" {
		return false
	}
	_, err := os.Stat(m.dirtyPath)
	return err == nil
}

func (m *Manager) recordFailure(started time.Time, code, trigger string) {
	sc := m.readSidecar()
	sc.V = 1
	sc.Dirty = true
	sc.Trigger = trigger
	sc.DurationMS = m.clock().Sub(started).Milliseconds()
	sc.LastErrorCode = code
	sc.LastErrorAt = m.clock().In(model.Shanghai).Format(time.RFC3339)
	m.writeSidecar(sc)
	_ = writeBytesAtomic(m.dirtyPath, []byte(code+"\n"))
}
