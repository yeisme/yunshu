package netproxy

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

const ConfigFileName = "sync_proxy.json"

var (
	// ErrProfileNotFound indicates a requested proxy profile ID does not exist.
	ErrProfileNotFound = errors.New("proxy profile not found")
)

// Store manages atomic 0600 persistence for sync_proxy.json.
type Store struct {
	dir   string
	path  string
	clock func() time.Time
	mu    sync.Mutex
}

// NewStore creates a Store persisting sync_proxy.json inside dir.
// clock must be non-nil.
func NewStore(dir string, clock func() time.Time) *Store {
	if clock == nil {
		panic("netproxy: NewStore requires a non-nil clock")
	}
	d := strings.TrimSpace(dir)
	if d == "" {
		d = "."
	}
	return &Store{
		dir:   d,
		path:  filepath.Join(d, ConfigFileName),
		clock: clock,
	}
}

// Dir returns the directory containing sync_proxy.json.
func (s *Store) Dir() string { return s.dir }

// Path returns the full path to sync_proxy.json.
func (s *Store) Path() string { return s.path }

func (s *Store) nowRFC3339() string {
	return s.clock().UTC().Format(time.RFC3339Nano)
}

func newProfileID() (string, error) {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", fmt.Errorf("generate proxy profile id: %w", err)
	}
	return "px_" + hex.EncodeToString(b[:]), nil
}

// Load reads sync_proxy.json, returning DefaultConfig() when the file does not exist.
func (s *Store) Load() (ProxyConfig, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadLocked()
}

func (s *Store) loadLocked() (ProxyConfig, error) {
	raw, err := os.ReadFile(s.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return DefaultConfig(), nil
		}
		return ProxyConfig{}, fmt.Errorf("read %s: %w", ConfigFileName, err)
	}
	cfg := DefaultConfig()
	if len(strings.TrimSpace(string(raw))) == 0 {
		return cfg, nil
	}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return ProxyConfig{}, fmt.Errorf("parse %s: %w", ConfigFileName, err)
	}
	if cfg.BypassHosts == nil {
		cfg.BypassHosts = []string{}
	}
	if cfg.Profiles == nil {
		cfg.Profiles = []ProxyProfile{}
	}
	return cfg, nil
}

func (s *Store) saveLocked(cfg ProxyConfig) error {
	if err := os.MkdirAll(s.dir, 0o700); err != nil {
		return fmt.Errorf("create proxy config dir: %w", err)
	}
	normalized := cfg.Clone()
	payload, err := json.MarshalIndent(normalized, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal %s: %w", ConfigFileName, err)
	}
	payload = append(payload, '\n')

	tmp, err := os.CreateTemp(s.dir, ConfigFileName+".*.tmp")
	if err != nil {
		return fmt.Errorf("create temp %s: %w", ConfigFileName, err)
	}
	tmpName := tmp.Name()
	cleanup := func() { _ = os.Remove(tmpName) }

	if runtime.GOOS != "windows" {
		_ = tmp.Chmod(0o600)
	}
	if _, err := tmp.Write(payload); err != nil {
		_ = tmp.Close()
		cleanup()
		return fmt.Errorf("write temp %s: %w", ConfigFileName, err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		cleanup()
		return fmt.Errorf("sync temp %s: %w", ConfigFileName, err)
	}
	if err := tmp.Close(); err != nil {
		cleanup()
		return fmt.Errorf("close temp %s: %w", ConfigFileName, err)
	}
	if err := replaceFile(tmpName, s.path); err != nil {
		cleanup()
		return fmt.Errorf("replace %s: %w", ConfigFileName, err)
	}
	if runtime.GOOS != "windows" {
		_ = os.Chmod(s.path, 0o600)
	}
	return nil
}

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

// UpdateSettings validates and persists global proxy routing settings.
func (s *Store) UpdateSettings(req UpdateProxySettingsRequest) (ProxyConfig, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	cfg, err := s.loadLocked()
	if err != nil {
		return ProxyConfig{}, err
	}

	activeID := strings.TrimSpace(req.ActiveProfileID)
	if activeID != "" {
		found := false
		for _, p := range cfg.Profiles {
			if p.ID == activeID {
				found = true
				break
			}
		}
		if !found {
			return ProxyConfig{}, ErrProfileNotFound
		}
	}

	bypass, err := NormalizeBypassHosts(req.BypassHosts)
	if err != nil {
		return ProxyConfig{}, err
	}

	cfg.Enabled = req.Enabled
	cfg.ActiveProfileID = activeID
	cfg.BypassPrivateLAN = req.BypassPrivateLAN
	cfg.BypassHosts = bypass
	cfg.ProxyForLANHub = req.ProxyForLANHub
	cfg.UpdatedAt = s.nowRFC3339()

	if err := s.saveLocked(cfg); err != nil {
		return ProxyConfig{}, err
	}
	return cfg.Clone(), nil
}

// SaveProfile creates or updates a proxy profile and atomically persists sync_proxy.json.
func (s *Store) SaveProfile(req SaveProxyProfileRequest) (ProxyConfig, ProxyProfile, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	cfg, err := s.loadLocked()
	if err != nil {
		return ProxyConfig{}, ProxyProfile{}, err
	}

	nowStr := s.nowRFC3339()
	reqID := strings.TrimSpace(req.ID)
	existingIdx := -1
	if reqID != "" {
		for i, p := range cfg.Profiles {
			if p.ID == reqID {
				existingIdx = i
				break
			}
		}
	}

	var candidate ProxyProfile
	if existingIdx >= 0 {
		existing := cfg.Profiles[existingIdx]
		candidate = ProxyProfile{
			ID:        existing.ID,
			Name:      req.Name,
			Type:      req.Type,
			Host:      req.Host,
			Port:      req.Port,
			Username:  req.Username,
			Password:  existing.Password,
			CreatedAt: existing.CreatedAt,
			UpdatedAt: nowStr,
		}
	} else {
		id := reqID
		if id == "" {
			id, err = newProfileID()
			if err != nil {
				return ProxyConfig{}, ProxyProfile{}, err
			}
		}
		candidate = ProxyProfile{
			ID:        id,
			Name:      req.Name,
			Type:      req.Type,
			Host:      req.Host,
			Port:      req.Port,
			Username:  req.Username,
			CreatedAt: nowStr,
			UpdatedAt: nowStr,
		}
	}

	if req.ClearPassword {
		candidate.Password = ""
	} else if req.Password != "" {
		candidate.Password = req.Password
	}

	validated, err := NormalizeAndValidateProfile(candidate)
	if err != nil {
		return ProxyConfig{}, ProxyProfile{}, errors.New(SanitizeError(err, candidate))
	}

	if existingIdx >= 0 {
		cfg.Profiles[existingIdx] = validated
	} else {
		cfg.Profiles = append(cfg.Profiles, validated)
	}
	if req.SetActive || cfg.ActiveProfileID == "" {
		cfg.ActiveProfileID = validated.ID
	}
	cfg.UpdatedAt = nowStr

	if err := s.saveLocked(cfg); err != nil {
		return ProxyConfig{}, ProxyProfile{}, err
	}
	return cfg.Clone(), validated, nil
}

// DeleteProfile removes a proxy profile by ID and persists the updated configuration.
func (s *Store) DeleteProfile(profileID string) (ProxyConfig, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	targetID := strings.TrimSpace(profileID)
	if targetID == "" {
		return ProxyConfig{}, ErrProfileNotFound
	}

	cfg, err := s.loadLocked()
	if err != nil {
		return ProxyConfig{}, err
	}

	idx := -1
	for i, p := range cfg.Profiles {
		if p.ID == targetID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return ProxyConfig{}, ErrProfileNotFound
	}

	cfg.Profiles = append(cfg.Profiles[:idx], cfg.Profiles[idx+1:]...)
	if cfg.ActiveProfileID == targetID {
		cfg.ActiveProfileID = ""
		cfg.Enabled = false
	}
	cfg.UpdatedAt = s.nowRFC3339()

	if err := s.saveLocked(cfg); err != nil {
		return ProxyConfig{}, err
	}
	return cfg.Clone(), nil
}
