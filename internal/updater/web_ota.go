package updater

import (
	"archive/tar"
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// WebOTAState persists the active/trial/quarantined frontend bundle metadata and user preferences.
type WebOTAState struct {
	Channel             Channel   `json:"channel"`
	AutoApplyWeb        bool      `json:"auto_apply_web"`
	MirrorURL           string    `json:"mirror_url,omitempty"`
	ActiveBundleID      string    `json:"active_bundle_id,omitempty"`
	ActiveWebVersion    string    `json:"active_web_version,omitempty"`
	ActiveEngineVersion string    `json:"active_engine_version,omitempty"`
	ActiveContractHash  string    `json:"active_contract_hash,omitempty"`
	TrialBundleID       string    `json:"trial_bundle_id,omitempty"`
	TrialWebVersion     string    `json:"trial_web_version,omitempty"`
	TrialStartedAt      string    `json:"trial_started_at,omitempty"`
	Quarantined         []string  `json:"quarantined,omitempty"`
	LastCheckedAt       string    `json:"last_checked_at,omitempty"`
	LastCheckError      string    `json:"last_check_error,omitempty"`
	UpdatedAt           time.Time `json:"updated_at,omitempty"`
}

// WebOTAManager coordinates verified frontend OTA extraction, activation, boot-watchdog, and rollback.
type WebOTAManager struct {
	mu           sync.Mutex
	rootDir      string
	pubKey       ed25519.PublicKey
	engineVer    string
	contractHash string
	builtInVer   string
	disabled     bool
	now          func() time.Time
	state        WebOTAState
	watchdogStop chan struct{}
}

// SetClock injects a UTC/business clock for persisted OTA timestamps (matching repo timezone contract).
func (m *WebOTAManager) SetClock(fn func() time.Time) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.now = fn
}

func (m *WebOTAManager) nowUTC() time.Time {
	if m.now != nil {
		return m.now().UTC()
	}
	return time.Time{}
}

// NewWebOTAManager constructs a manager rooted at <dataDir>/updates/web.
func NewWebOTAManager(rootDir string, pubKeyB64 string, engineVer, contractHash, builtInWebVer string) (*WebOTAManager, error) {
	if strings.TrimSpace(pubKeyB64) == "" {
		pubKeyB64 = DefaultPublicKey
	}
	pub, err := ParsePublicKey(pubKeyB64)
	if err != nil {
		return nil, err
	}
	m := &WebOTAManager{
		rootDir:      rootDir,
		pubKey:       pub,
		engineVer:    engineVer,
		contractHash: contractHash,
		builtInVer:   builtInWebVer,
		disabled:     DisableWebOTA == "1",
		state: WebOTAState{
			Channel:      ChannelStable,
			AutoApplyWeb: true,
		},
	}
	_ = m.loadLocked()
	return m, nil
}

// SetDisabled overrides runtime web OTA eligibility (e.g. --safe-mode or iOS App Store build).
func (m *WebOTAManager) SetDisabled(disabled bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.disabled = disabled
}

// State returns a snapshot of the persisted OTA state.
func (m *WebOTAManager) State() WebOTAState {
	m.mu.Lock()
	defer m.mu.Unlock()
	cp := m.state
	cp.Quarantined = slices.Clone(m.state.Quarantined)
	return cp
}

// EffectiveWebVersion returns the active OTA web version or the built-in baseline version.
func (m *WebOTAManager) EffectiveWebVersion() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.state.TrialWebVersion != "" {
		return m.state.TrialWebVersion
	}
	if m.state.ActiveWebVersion != "" {
		return m.state.ActiveWebVersion
	}
	return m.builtInVer
}

// SetPreferences updates channel / auto-apply / mirror URL atomically.
func (m *WebOTAManager) SetPreferences(ch Channel, autoApplyWeb bool, mirrorURL string) (WebOTAState, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.state.Channel = NormalizeChannel(string(ch))
	m.state.AutoApplyWeb = autoApplyWeb
	m.state.MirrorURL = strings.TrimRight(strings.TrimSpace(mirrorURL), "/")
	if err := m.saveLocked(); err != nil {
		return m.state, err
	}
	return m.state, nil
}

// RecordCheckResult records the last check timestamp and optional error string.
func (m *WebOTAManager) RecordCheckResult(checkErr error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ts := m.nowUTC(); !ts.IsZero() {
		m.state.LastCheckedAt = ts.Format(time.RFC3339)
	}
	if checkErr != nil {
		m.state.LastCheckError = checkErr.Error()
	} else {
		m.state.LastCheckError = ""
	}
	_ = m.saveLocked()
}

// ResolveStartupFrontend checks whether a verified OTA bundle should override the embedded frontend at launch.
// If a previous trial crashed before AckWebBoot, it automatically quarantines that bundle and falls back to embedded.
// If the native engine upgraded (engine version or contract hash changed), stale OTA bundles are purged automatically.
func (m *WebOTAManager) ResolveStartupFrontend() (dir string, bundleID string, isTrial bool, ok bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.disabled {
		return "", "", false, false
	}

	// 1) Engine upgrade invalidates old web OTA bundles automatically.
	if m.state.ActiveBundleID != "" &&
		(m.state.ActiveEngineVersion != m.engineVer ||
			(m.contractHash != "" && m.contractHash != "dev" && m.state.ActiveContractHash != m.contractHash)) {
		m.clearPointersLocked()
		_ = m.saveLocked()
		m.gcBundlesLocked()
		return "", "", false, false
	}

	// 2) Unacknowledged trial from a crashed prior launch -> quarantine & revert to embedded!
	if m.state.TrialBundleID != "" {
		badVer := m.state.TrialWebVersion
		if badVer == "" {
			badVer = m.state.TrialBundleID
		}
		if !slices.Contains(m.state.Quarantined, badVer) {
			m.state.Quarantined = append(m.state.Quarantined, badVer)
		}
		m.clearPointersLocked()
		_ = m.saveLocked()
		m.gcBundlesLocked()
		return "", "", false, false
	}

	// 3) Active healthy bundle exists and has index.html?
	if m.state.ActiveBundleID == "" {
		return "", "", false, false
	}
	candidate := filepath.Join(m.rootDir, "bundles", m.state.ActiveBundleID)
	if info, err := os.Stat(filepath.Join(candidate, "index.html")); err != nil || info.IsDir() {
		m.clearPointersLocked()
		_ = m.saveLocked()
		return "", "", false, false
	}
	return candidate, m.state.ActiveBundleID, false, true
}

// StageAndActivate downloads, verifies (Ed25519 manifest + tarball SHA-256 + Ed25519 tarball sig),
// safely unpacks, and marks the bundle as trial-pending.
func (m *WebOTAManager) StageAndActivate(ctx context.Context, opener func(context.Context, string) (io.ReadCloser, error), manifest WebManifest) (string, string, error) {
	m.mu.Lock()
	if m.disabled {
		m.mu.Unlock()
		return "", "", ErrWebOTADisabled
	}
	pub := m.pubKey
	engineVer := m.engineVer
	contractHash := m.contractHash
	localWebVer := m.builtInVer
	if m.state.ActiveWebVersion != "" {
		localWebVer = m.state.ActiveWebVersion
	}
	quarantined := slices.Clone(m.state.Quarantined)
	m.mu.Unlock()

	if err := manifest.VerifyManifestSignature(pub); err != nil {
		return "", "", err
	}
	decision := EvaluateWebCompatibility(manifest, engineVer, contractHash, localWebVer, quarantined)
	switch decision.Kind {
	case DecisionQuarantined:
		return "", "", ErrQuarantinedBundle
	case DecisionRequireEngineUpgrade:
		return "", "", fmt.Errorf("%w: %s", ErrEngineUpgradeReq, decision.Reason)
	case DecisionUpToDate:
		return "", "", ErrDowngradeRejected
	}

	if err := os.MkdirAll(filepath.Join(m.rootDir, "bundles"), 0o755); err != nil {
		return "", "", err
	}

	rc, err := opener(ctx, manifest.Bundle.URL)
	if err != nil {
		return "", "", err
	}
	defer rc.Close()

	tmpFile, err := os.CreateTemp(m.rootDir, "web-bundle-*.tar.gz.part")
	if err != nil {
		return "", "", err
	}
	tmpPath := tmpFile.Name()
	defer os.Remove(tmpPath)

	_, gotHex, err := CopyAndVerify(tmpFile, rc, MaxWebBundleBytes, manifest.Bundle.SHA256, manifest.Bundle.Signature, pub)
	closeErr := tmpFile.Close()
	if err != nil {
		return "", "", err
	}
	if closeErr != nil {
		return "", "", closeErr
	}

	bundleID := sanitizeBundleID(manifest.WebVersion + "-" + gotHex[:12])
	finalDir := filepath.Join(m.rootDir, "bundles", bundleID)
	stageDir, err := os.MkdirTemp(filepath.Join(m.rootDir, "bundles"), "stage-*")
	if err != nil {
		return "", "", err
	}
	defer os.RemoveAll(stageDir)

	if err := extractTarGzSafely(tmpPath, stageDir, MaxWebExtractedBytes); err != nil {
		return "", "", err
	}
	if info, err := os.Stat(filepath.Join(stageDir, "index.html")); err != nil || info.IsDir() {
		return "", "", errors.New("updater: extracted web bundle missing index.html")
	}

	_ = os.RemoveAll(finalDir)
	if err := os.Rename(stageDir, finalDir); err != nil {
		return "", "", err
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	m.state.TrialBundleID = bundleID
	m.state.TrialWebVersion = manifest.WebVersion
	if ts := m.nowUTC(); !ts.IsZero() {
		m.state.TrialStartedAt = ts.Format(time.RFC3339)
	}
	m.state.ActiveEngineVersion = engineVer
	m.state.ActiveContractHash = contractHash
	if err := m.saveLocked(); err != nil {
		return "", "", err
	}
	m.gcBundlesLocked()
	return finalDir, bundleID, nil
}

// StartBootWatchdog monitors a trial OTA bundle; if AckWebBoot is not called before timeout,
// the bundle is quarantined and onFailure is invoked (typically triggering App.Relaunch to embedded).
func (m *WebOTAManager) StartBootWatchdog(bundleID string, timeout time.Duration, onFailure func(failedBundleID string)) {
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	m.mu.Lock()
	if m.watchdogStop != nil {
		close(m.watchdogStop)
	}
	stopCh := make(chan struct{})
	m.watchdogStop = stopCh
	m.mu.Unlock()

	go func() {
		timer := time.NewTimer(timeout)
		defer timer.Stop()
		select {
		case <-stopCh:
			return
		case <-timer.C:
			m.mu.Lock()
			stillTrial := m.state.TrialBundleID == bundleID && bundleID != ""
			if stillTrial {
				badVer := m.state.TrialWebVersion
				if badVer == "" {
					badVer = bundleID
				}
				if !slices.Contains(m.state.Quarantined, badVer) {
					m.state.Quarantined = append(m.state.Quarantined, badVer)
				}
				m.clearPointersLocked()
				_ = m.saveLocked()
				m.gcBundlesLocked()
			}
			m.mu.Unlock()
			if stillTrial && onFailure != nil {
				onFailure(bundleID)
			}
		}
	}()
}

// AckWebBoot confirms that the loaded web frontend booted cleanly and cancels the watchdog.
func (m *WebOTAManager) AckWebBoot(bundleID string) (WebOTAState, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.watchdogStop != nil {
		close(m.watchdogStop)
		m.watchdogStop = nil
	}
	if m.state.TrialBundleID != "" && (bundleID == "" || bundleID == m.state.TrialBundleID || bundleID == m.state.TrialWebVersion) {
		m.state.ActiveBundleID = m.state.TrialBundleID
		m.state.ActiveWebVersion = m.state.TrialWebVersion
		m.state.TrialBundleID = ""
		m.state.TrialWebVersion = ""
		m.state.TrialStartedAt = ""
		if err := m.saveLocked(); err != nil {
			return m.state, err
		}
		m.gcBundlesLocked()
	}
	return m.state, nil
}

// RollbackToEmbedded clears active/trial OTA pointers so the app returns to its built-in embed.FS UI.
func (m *WebOTAManager) RollbackToEmbedded() (WebOTAState, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.watchdogStop != nil {
		close(m.watchdogStop)
		m.watchdogStop = nil
	}
	m.clearPointersLocked()
	if err := m.saveLocked(); err != nil {
		return m.state, err
	}
	return m.state, nil
}

func (m *WebOTAManager) clearPointersLocked() {
	m.state.ActiveBundleID = ""
	m.state.ActiveWebVersion = ""
	m.state.TrialBundleID = ""
	m.state.TrialWebVersion = ""
	m.state.TrialStartedAt = ""
}

func (m *WebOTAManager) statePath() string {
	return filepath.Join(m.rootDir, "state.json")
}

func (m *WebOTAManager) loadLocked() error {
	raw, err := os.ReadFile(m.statePath())
	if err != nil {
		return err
	}
	var st WebOTAState
	if err := json.Unmarshal(raw, &st); err != nil {
		return err
	}
	st.Channel = NormalizeChannel(string(st.Channel))
	m.state = st
	return nil
}

func (m *WebOTAManager) saveLocked() error {
	if err := os.MkdirAll(m.rootDir, 0o755); err != nil {
		return err
	}
	if ts := m.nowUTC(); !ts.IsZero() {
		m.state.UpdatedAt = ts
	}
	raw, err := json.MarshalIndent(m.state, "", "  ")
	if err != nil {
		return err
	}
	tmp := m.statePath() + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, m.statePath())
}

func (m *WebOTAManager) gcBundlesLocked() {
	entries, err := os.ReadDir(filepath.Join(m.rootDir, "bundles"))
	if err != nil {
		return
	}
	keep := map[string]bool{}
	if m.state.ActiveBundleID != "" {
		keep[m.state.ActiveBundleID] = true
	}
	if m.state.TrialBundleID != "" {
		keep[m.state.TrialBundleID] = true
	}
	for _, entry := range entries {
		if !entry.IsDir() || keep[entry.Name()] || strings.HasPrefix(entry.Name(), "stage-") {
			continue
		}
		_ = os.RemoveAll(filepath.Join(m.rootDir, "bundles", entry.Name()))
	}
}

func sanitizeBundleID(raw string) string {
	var b strings.Builder
	for _, r := range raw {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' || r == '-' || r == '_' {
			b.WriteRune(r)
		} else {
			b.WriteByte('_')
		}
	}
	out := b.String()
	if out == "" {
		return "bundle"
	}
	return out
}

// extractTarGzSafely unpacks a tar.gz strictly inside destDir with full zip-slip, symlink, and tar-bomb protection.
func extractTarGzSafely(archivePath, destDir string, maxTotalBytes int64) error {
	f, err := os.Open(archivePath)
	if err != nil {
		return err
	}
	defer f.Close()

	gz, err := gzip.NewReader(f)
	if err != nil {
		return err
	}
	defer gz.Close()

	absDest, err := filepath.Abs(destDir)
	if err != nil {
		return err
	}
	tr := tar.NewReader(gz)
	var writtenTotal int64

	for {
		hdr, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
		clean := filepath.Clean(strings.TrimPrefix(hdr.Name, "./"))
		if clean == "." || clean == "" {
			continue
		}
		if filepath.IsAbs(clean) || clean == ".." || strings.HasPrefix(clean, ".."+string(os.PathSeparator)) {
			return fmt.Errorf("%w: %q", ErrUnsafeArchiveEntry, hdr.Name)
		}
		target := filepath.Join(absDest, clean)
		if !strings.HasPrefix(target, absDest+string(os.PathSeparator)) {
			return fmt.Errorf("%w: %q", ErrUnsafeArchiveEntry, hdr.Name)
		}

		switch hdr.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
		case tar.TypeReg, tar.TypeRegA:
			if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
				return err
			}
			remaining := maxTotalBytes - writtenTotal
			if remaining < 0 {
				return ErrPayloadTooLarge
			}
			out, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
			if err != nil {
				return err
			}
			n, copyErr := io.Copy(out, io.LimitReader(tr, remaining+1))
			closeErr := out.Close()
			if copyErr != nil {
				return copyErr
			}
			if closeErr != nil {
				return closeErr
			}
			writtenTotal += n
			if writtenTotal > maxTotalBytes {
				return ErrPayloadTooLarge
			}
		default:
			// Reject symlinks, hardlinks, FIFOs, and device nodes in static web bundles.
			return fmt.Errorf("%w: unsupported tar entry type %d for %q", ErrUnsafeArchiveEntry, hdr.Typeflag, hdr.Name)
		}
	}
	return nil
}
