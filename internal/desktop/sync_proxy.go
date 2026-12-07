package desktop

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"yunshu/internal/app"
	"yunshu/internal/netproxy"
)

type proxyStoreEntry struct {
	dir   string
	store *netproxy.Store
}

var (
	syncProxyRegistryMu sync.Mutex
	syncProxyRegistry   = map[*Service]proxyStoreEntry{}
)

func (s *Service) resolveSyncHubDir() string {
	if envDir := strings.TrimSpace(os.Getenv("YUNSHU_SYNC_HUB_DIR")); envDir != "" {
		return envDir
	}
	if st, err := s.rt.Store(); err == nil && st != nil {
		p := strings.TrimSpace(st.Path())
		if p != "" && p != memoryStorePath {
			return filepath.Dir(p)
		}
	}
	if cfgDir, err := os.UserConfigDir(); err == nil && strings.TrimSpace(cfgDir) != "" {
		return filepath.Join(cfgDir, "Yunshu")
	}
	return "."
}

func (s *Service) proxyStore() *netproxy.Store {
	dir := s.resolveSyncHubDir()
	syncProxyRegistryMu.Lock()
	defer syncProxyRegistryMu.Unlock()
	if entry, ok := syncProxyRegistry[s]; ok && entry.store != nil && entry.dir == dir {
		return entry.store
	}
	st := netproxy.NewStore(dir, s.rt.Clock())
	syncProxyRegistry[s] = proxyStoreEntry{dir: dir, store: st}
	return st
}

func (s *Service) loadSyncProxyConfig() (netproxy.ProxyConfig, error) {
	return s.proxyStore().Load()
}

// GetSyncProxyConfig returns the sanitized native proxy configuration (without plaintext passwords).
func (s *Service) GetSyncProxyConfig() (netproxy.ProxyConfigView, error) {
	cfg, err := s.proxyStore().Load()
	if err != nil {
		return netproxy.ProxyConfigView{}, app.WrapError(app.CodeStorageUnavailable, true, err.Error(), err)
	}
	return cfg.View(), nil
}

// UpdateSyncProxySettings validates and persists global proxy routing settings and hot-updates
// any cached sync client transport in-place.
func (s *Service) UpdateSyncProxySettings(req netproxy.UpdateProxySettingsRequest) (netproxy.ProxyConfigView, error) {
	cfg, err := s.proxyStore().UpdateSettings(req)
	if err != nil {
		code := app.CodeInvalidArgument
		if errors.Is(err, netproxy.ErrProfileNotFound) {
			code = app.CodeNotFound
		}
		return netproxy.ProxyConfigView{}, app.NewError(code, false, err.Error())
	}
	s.logs().Logger("sync").Info("sync_proxy_settings_updated",
		slog.String("event", "sync_proxy_settings_updated"),
		slog.Bool("enabled", cfg.Enabled),
		slog.String("active_profile_id", cfg.ActiveProfileID),
		slog.Bool("bypass_private_lan", cfg.BypassPrivateLAN),
		slog.Bool("proxy_for_lan_hub", cfg.ProxyForLANHub),
		slog.Int("bypass_hosts_count", len(cfg.BypassHosts)),
	)
	return cfg.View(), nil
}

// SaveSyncProxyProfile creates or updates a proxy profile, persisting it atomically (0600)
// and hot-updating any cached sync client transport in-place.
func (s *Service) SaveSyncProxyProfile(req netproxy.SaveProxyProfileRequest) (netproxy.ProxyConfigView, error) {
	cfg, saved, err := s.proxyStore().SaveProfile(req)
	if err != nil {
		return netproxy.ProxyConfigView{}, app.NewError(app.CodeInvalidArgument, false, netproxy.SanitizeError(err))
	}
	s.logs().Logger("sync").Info("sync_proxy_profile_saved",
		slog.String("event", "sync_proxy_profile_saved"),
		slog.String("profile_id", saved.ID),
		slog.String("proxy_type", string(saved.Type)),
		slog.String("proxy_summary", saved.Summary()),
	)
	return cfg.View(), nil
}

// DeleteSyncProxyProfile removes a saved proxy profile by ID and updates any cached sync client.
func (s *Service) DeleteSyncProxyProfile(profileID string) (netproxy.ProxyConfigView, error) {
	cfg, err := s.proxyStore().DeleteProfile(profileID)
	if err != nil {
		code := app.CodeInvalidArgument
		if errors.Is(err, netproxy.ErrProfileNotFound) {
			code = app.CodeNotFound
		}
		return netproxy.ProxyConfigView{}, app.NewError(code, false, err.Error())
	}
	s.logs().Logger("sync").Info("sync_proxy_profile_deleted",
		slog.String("event", "sync_proxy_profile_deleted"),
		slog.String("profile_id", strings.TrimSpace(profileID)),
	)
	return cfg.View(), nil
}

// effectiveHTTPClient builds an *http.Client honoring the saved proxy configuration and forLANHub rule.
func (s *Service) effectiveHTTPClient(timeout time.Duration, forLANHub bool) (*http.Client, netproxy.ProxyConfig, string, error) {
	cfg, err := s.proxyStore().Load()
	if err != nil {
		return nil, netproxy.ProxyConfig{}, "", err
	}
	return buildEffectiveHTTPClient(cfg, timeout, forLANHub)
}

func buildEffectiveHTTPClient(cfg netproxy.ProxyConfig, timeout time.Duration, forLANHub bool) (*http.Client, netproxy.ProxyConfig, string, error) {
	if timeout <= 0 {
		timeout = 15 * time.Second
	}
	tr, err := netproxy.NewHTTPTransport(cfg, netproxy.TransportOptions{IsLANHub: forLANHub})
	if err != nil {
		return nil, cfg, "", err
	}
	summary := ""
	if cfg.Enabled && !(forLANHub && !cfg.ProxyForLANHub) {
		if prof, ok := cfg.ActiveProfile(); ok && prof.Type != netproxy.ProxyTypeDirect {
			summary = prof.Summary()
		}
	}
	return &http.Client{
		Timeout:   timeout,
		Transport: tr,
	}, cfg, summary, nil
}

func (s *Service) configuredSyncServerHealthURL() string {
	st, err := s.rt.Store()
	if err != nil || st == nil {
		return ""
	}
	var raw string
	_ = st.WithReadTx(context.Background(), func(tx *sql.Tx) error {
		return tx.QueryRow(`SELECT server_url FROM sync_state WHERE profile_id = 'default'`).Scan(&raw)
	})
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" {
		return ""
	}
	return u.JoinPath("healthz").String()
}

// TestSyncProxy probes target reachability (or proxy endpoint reachability when no target URL
// is configured) and reports route classification ("direct_bypass" | "proxy" | "direct") and latency.
func (s *Service) TestSyncProxy(ctx context.Context, req netproxy.TestProxyRequest) (netproxy.ProxyTestResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	cfg, err := s.proxyStore().Load()
	if err != nil {
		return netproxy.ProxyTestResult{}, app.WrapError(app.CodeStorageUnavailable, true, err.Error(), err)
	}

	if strings.TrimSpace(req.TargetURL) == "" {
		if targetURL := s.configuredSyncServerHealthURL(); targetURL != "" {
			req.TargetURL = targetURL
		}
	}

	res, err := netproxy.ProbeProxy(ctx, cfg, req, s.rt.Clock())
	if err != nil {
		code := app.CodeInvalidArgument
		if errors.Is(err, netproxy.ErrProfileNotFound) {
			code = app.CodeNotFound
		}
		return netproxy.ProxyTestResult{}, app.NewError(code, false, netproxy.SanitizeError(err, cfg.Profiles...))
	}
	return res, nil
}

// PingAllProxyProfiles checks saved profiles against the supplied target or the
// configured sync server. With neither, proxy profiles get a TCP endpoint probe.
func (s *Service) PingAllProxyProfiles(targetURL string) ([]netproxy.ProxyProfileProbeResult, error) {
	cfg, err := s.loadSyncProxyConfig()
	if err != nil {
		return nil, app.WrapError(app.CodeStorageUnavailable, true, "读取代理配置失败", err)
	}
	if len(cfg.Profiles) > 0 && strings.TrimSpace(targetURL) == "" {
		targetURL = s.configuredSyncServerHealthURL()
	}
	return netproxy.ProbeAllProfiles(context.Background(), cfg, targetURL, s.now), nil
}

// RelayAuthRequest executes an allowlisted GET/POST auth or sync-state HTTP request
// through the active native proxy / LAN bypass transport.
func (s *Service) RelayAuthRequest(req netproxy.RelayRequest) (netproxy.RelayResponse, error) {
	method, parsedURL, err := netproxy.ValidateRelayRequest(req)
	if err != nil {
		return netproxy.RelayResponse{}, app.NewError(app.CodeInvalidArgument, false, err.Error())
	}

	client, cfg, _, err := s.effectiveHTTPClient(netproxy.DefaultRelayTimeout, false)
	if err != nil {
		return netproxy.RelayResponse{}, app.WrapError(app.CodeStorageUnavailable, true, netproxy.SanitizeError(err, cfg.Profiles...), err)
	}
	defer client.CloseIdleConnections()
	client.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}

	ctx, cancel := context.WithTimeout(context.Background(), netproxy.DefaultRelayTimeout)
	defer cancel()

	var bodyReader io.Reader
	if req.Body != "" {
		bodyReader = strings.NewReader(req.Body)
	}

	httpReq, err := http.NewRequestWithContext(ctx, method, parsedURL.String(), bodyReader)
	if err != nil {
		return netproxy.RelayResponse{}, app.NewError(app.CodeInvalidArgument, false, netproxy.SanitizeError(err, cfg.Profiles...))
	}
	httpReq.Header.Set("Accept", "application/json")
	if method == http.MethodPost || req.Body != "" {
		httpReq.Header.Set("Content-Type", "application/json")
	}
	if tok := strings.TrimSpace(req.BearerToken); tok != "" {
		httpReq.Header.Set("Authorization", "Bearer "+tok)
	}

	resp, err := client.Do(httpReq)
	if err != nil {
		safeMsg := netproxy.SanitizeError(err, cfg.Profiles...)
		return netproxy.RelayResponse{}, app.WrapError(app.CodeStorageUnavailable, true, safeMsg, errors.New(safeMsg))
	}
	defer resp.Body.Close()

	limited := http.MaxBytesReader(nil, resp.Body, netproxy.MaxRelayResponseBodyBytes)
	respBytes, err := io.ReadAll(limited)
	if err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return netproxy.RelayResponse{}, app.NewError(app.CodeInvalidRange, false, "relay response exceeds 512 KiB limit")
		}
		return netproxy.RelayResponse{}, app.WrapError(app.CodeStorageUnavailable, true, "failed to read relay response", err)
	}

	return netproxy.RelayResponse{
		StatusCode:  resp.StatusCode,
		ContentType: resp.Header.Get("Content-Type"),
		RetryAfter:  resp.Header.Get("Retry-After"),
		Body:        string(respBytes),
	}, nil
}
