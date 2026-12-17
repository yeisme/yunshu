package synchub

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"yunshu/internal/updater"
)

const (
	defaultUpdateCacheMaxBytes int64 = 512 << 20 // 512 MiB
	defaultManifestCacheTTL          = 5 * time.Minute
	maxUpdateAssetBytes        int64 = 256 << 20 // 256 MiB
)

var (
	updateManifestFileRe = regexp.MustCompile(`^(update-[a-z0-9-]+\.json|web-manifest\.json|cli-manifest\.json|update-android\.json)$`)
	updateTagRe          = regexp.MustCompile(`^(web-)?v[0-9A-Za-z._+-]{1,64}$`)
	updateAssetFileRe    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$`)
)

// UpdateProxyConfig configures the authenticated GitHub Releases cache proxy mounted at /v1/updates/*.
type UpdateProxyConfig struct {
	CacheDir      string
	MaxCacheBytes int64
	ManifestTTL   time.Duration
	GitHubRepo    string
	GitHubBaseURL string // default https://github.com (overridable in tests)
	GitHubAPIBase string // default https://api.github.com (overridable in tests)
	HTTPClient    *http.Client
	Clock         func() time.Time
}

type cachedManifest struct {
	body      []byte
	fetchedAt time.Time
}

// UpdateProxy caches official Yunshu GitHub Releases manifests and assets for paired devices only.
type UpdateProxy struct {
	cfg        UpdateProxyConfig
	manifestMu sync.Mutex
	manifests  map[string]cachedManifest
	diskMu     sync.Mutex
}

// NewUpdateProxy constructs an authenticated update cache proxy with strict whitelist & disk LRU cap.
func NewUpdateProxy(cfg UpdateProxyConfig) *UpdateProxy {
	if strings.TrimSpace(cfg.GitHubRepo) == "" {
		cfg.GitHubRepo = updater.DefaultGitHubRepo
	}
	if strings.TrimSpace(cfg.GitHubBaseURL) == "" {
		cfg.GitHubBaseURL = "https://github.com"
	}
	if strings.TrimSpace(cfg.GitHubAPIBase) == "" {
		cfg.GitHubAPIBase = "https://api.github.com"
	}
	cfg.GitHubBaseURL = strings.TrimRight(cfg.GitHubBaseURL, "/")
	cfg.GitHubAPIBase = strings.TrimRight(cfg.GitHubAPIBase, "/")
	if cfg.MaxCacheBytes <= 0 {
		cfg.MaxCacheBytes = defaultUpdateCacheMaxBytes
	}
	if cfg.ManifestTTL <= 0 {
		cfg.ManifestTTL = defaultManifestCacheTTL
	}
	if cfg.HTTPClient == nil {
		cfg.HTTPClient = &http.Client{Timeout: 60 * time.Second}
	}
	if cfg.Clock == nil {
		cfg.Clock = func() time.Time { return time.Time{} }
	}
	return &UpdateProxy{
		cfg:       cfg,
		manifests: map[string]cachedManifest{},
	}
}

// ServeHTTP handles GET /v1/updates/manifest/{channel}/{filename} and GET /v1/updates/asset/{tag}/{filename}.
// Callers MUST verify device authentication before delegating here.
func (p *UpdateProxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		WriteError(w, http.StatusMethodNotAllowed, CodeInvalidArgument, "method not allowed")
		return
	}
	rest := strings.TrimPrefix(r.URL.Path, "/v1/updates/")
	parts := strings.Split(rest, "/")
	if len(parts) != 3 {
		WriteError(w, http.StatusNotFound, CodeNotFound, "unknown updates route")
		return
	}
	switch parts[0] {
	case "manifest":
		p.handleManifest(w, r, parts[1], parts[2])
	case "asset":
		p.handleAsset(w, r, parts[1], parts[2])
	default:
		WriteError(w, http.StatusNotFound, CodeNotFound, "unknown updates route")
	}
}

func (p *UpdateProxy) handleManifest(w http.ResponseWriter, r *http.Request, channelRaw, filename string) {
	if channelRaw != "stable" && channelRaw != "beta" {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid update channel")
		return
	}
	if !updateManifestFileRe.MatchString(filename) {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "manifest filename not allowed")
		return
	}
	tagPrefix := strings.TrimSpace(r.URL.Query().Get("prefix"))
	if tagPrefix == "" {
		tagPrefix = "v"
	}
	if tagPrefix != "v" && tagPrefix != "web-v" {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "invalid tag prefix")
		return
	}

	cacheKey := channelRaw + ":" + tagPrefix + ":" + filename
	now := p.cfg.Clock()

	p.manifestMu.Lock()
	cached, hasCached := p.manifests[cacheKey]
	p.manifestMu.Unlock()
	if hasCached && now.Sub(cached.fetchedAt) < p.cfg.ManifestTTL {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("X-Yunshu-Cache", "HIT")
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			_, _ = w.Write(cached.body)
		}
		return
	}

	body, status, err := p.fetchManifestUpstream(r.Context(), channelRaw, filename, tagPrefix)
	if err != nil {
		// Serve stale cached manifest if upstream GitHub is temporarily unreachable.
		if hasCached {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			w.Header().Set("X-Yunshu-Cache", "STALE")
			w.WriteHeader(http.StatusOK)
			if r.Method != http.MethodHead {
				_, _ = w.Write(cached.body)
			}
			return
		}
		if status == http.StatusNotFound {
			WriteError(w, http.StatusNotFound, CodeNotFound, err.Error())
			return
		}
		WriteError(w, http.StatusBadGateway, CodeInternal, "upstream manifest fetch failed: "+err.Error())
		return
	}

	p.manifestMu.Lock()
	p.manifests[cacheKey] = cachedManifest{body: body, fetchedAt: now}
	p.manifestMu.Unlock()

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("X-Yunshu-Cache", "MISS")
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(body)
	}
}

func (p *UpdateProxy) fetchManifestUpstream(ctx context.Context, channel, filename, tagPrefix string) ([]byte, int, error) {
	if channel == "stable" && tagPrefix == "v" {
		directURL := fmt.Sprintf("%s/%s/releases/latest/download/%s", p.cfg.GitHubBaseURL, p.cfg.GitHubRepo, filename)
		body, status, err := p.httpGetBytes(ctx, directURL, updater.MaxManifestBytes)
		if err == nil {
			return body, http.StatusOK, nil
		}
		if status != http.StatusNotFound {
			return nil, status, err
		}
	}
	assetURL, err := p.resolveUpstreamReleaseAssetURL(ctx, channel, filename, tagPrefix)
	if err != nil {
		return nil, http.StatusNotFound, err
	}
	return p.httpGetBytes(ctx, assetURL, updater.MaxManifestBytes)
}

type upstreamGHRelease struct {
	TagName    string `json:"tag_name"`
	Draft      bool   `json:"draft"`
	Prerelease bool   `json:"prerelease"`
	Assets     []struct {
		Name               string `json:"name"`
		BrowserDownloadURL string `json:"browser_download_url"`
	} `json:"assets"`
}

func (p *UpdateProxy) resolveUpstreamReleaseAssetURL(ctx context.Context, channel, filename, tagPrefix string) (string, error) {
	apiURL := fmt.Sprintf("%s/repos/%s/releases?per_page=20", p.cfg.GitHubAPIBase, p.cfg.GitHubRepo)
	raw, _, err := p.httpGetBytes(ctx, apiURL, updater.MaxManifestBytes)
	if err != nil {
		return "", err
	}
	var releases []upstreamGHRelease
	if err := json.Unmarshal(raw, &releases); err != nil {
		return "", err
	}
	var bestTag, bestURL string
	for _, rel := range releases {
		if rel.Draft {
			continue
		}
		if channel == "stable" && rel.Prerelease {
			continue
		}
		if !strings.HasPrefix(rel.TagName, tagPrefix) {
			continue
		}
		for _, a := range rel.Assets {
			if a.Name == filename && a.BrowserDownloadURL != "" {
				if bestTag == "" || updater.CompareVersions(strings.TrimPrefix(rel.TagName, tagPrefix), strings.TrimPrefix(bestTag, tagPrefix)) > 0 {
					bestTag = rel.TagName
					bestURL = a.BrowserDownloadURL
				}
				break
			}
		}
	}
	if bestURL == "" {
		return "", fmt.Errorf("no %s release asset %q", channel, filename)
	}
	// SSRF guard: rewrite/verify URL stays within configured GitHubBaseURL or github.com release path.
	if !strings.HasPrefix(bestURL, p.cfg.GitHubBaseURL+"/") && !strings.HasPrefix(bestURL, "https://github.com/"+p.cfg.GitHubRepo+"/releases/download/") {
		return "", errors.New("upstream release asset URL rejected by whitelist")
	}
	return bestURL, nil
}

func (p *UpdateProxy) handleAsset(w http.ResponseWriter, r *http.Request, tag, filename string) {
	if !updateTagRe.MatchString(tag) || !updateAssetFileRe.MatchString(filename) || strings.Contains(filename, "..") {
		WriteError(w, http.StatusBadRequest, CodeInvalidArgument, "asset path not allowed")
		return
	}

	if p.cfg.CacheDir != "" {
		cachePath := filepath.Join(p.cfg.CacheDir, sanitizeCacheSegment(tag)+"__"+filename)
		if info, err := os.Stat(cachePath); err == nil && !info.IsDir() {
			now := p.cfg.Clock()
			_ = os.Chtimes(cachePath, now, now)
			w.Header().Set("X-Yunshu-Cache", "HIT")
			w.Header().Set("Content-Type", "application/octet-stream")
			http.ServeFile(w, r, cachePath)
			return
		}

		// Cache miss: fetch from whitelisted GitHub Releases URL and persist into disk LRU.
		upstreamURL := fmt.Sprintf("%s/%s/releases/download/%s/%s", p.cfg.GitHubBaseURL, p.cfg.GitHubRepo, tag, filename)
		savedPath, status, err := p.fetchAndCacheAsset(r.Context(), upstreamURL, cachePath)
		if err != nil {
			if status == http.StatusNotFound {
				WriteError(w, http.StatusNotFound, CodeNotFound, err.Error())
				return
			}
			WriteError(w, http.StatusBadGateway, CodeInternal, "upstream asset fetch failed: "+err.Error())
			return
		}
		w.Header().Set("X-Yunshu-Cache", "MISS")
		w.Header().Set("Content-Type", "application/octet-stream")
		http.ServeFile(w, r, savedPath)
		return
	}

	// No CacheDir configured -> direct stream pass-through
	upstreamURL := fmt.Sprintf("%s/%s/releases/download/%s/%s", p.cfg.GitHubBaseURL, p.cfg.GitHubRepo, tag, filename)
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, upstreamURL, nil)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, CodeInternal, err.Error())
		return
	}
	req.Header.Set("User-Agent", "Yunshu-Hub-UpdateProxy/"+ServiceVersion)
	resp, err := p.cfg.HTTPClient.Do(req)
	if err != nil {
		WriteError(w, http.StatusBadGateway, CodeInternal, err.Error())
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		WriteError(w, resp.StatusCode, CodeNotFound, fmt.Sprintf("upstream returned HTTP %d", resp.StatusCode))
		return
	}
	w.Header().Set("X-Yunshu-Cache", "BYPASS")
	w.Header().Set("Content-Type", "application/octet-stream")
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, io.LimitReader(resp.Body, maxUpdateAssetBytes))
}

func (p *UpdateProxy) fetchAndCacheAsset(ctx context.Context, upstreamURL, cachePath string) (string, int, error) {
	if err := os.MkdirAll(filepath.Dir(cachePath), 0o755); err != nil {
		return "", http.StatusInternalServerError, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, upstreamURL, nil)
	if err != nil {
		return "", http.StatusInternalServerError, err
	}
	req.Header.Set("User-Agent", "Yunshu-Hub-UpdateProxy/"+ServiceVersion)
	resp, err := p.cfg.HTTPClient.Do(req)
	if err != nil {
		return "", http.StatusBadGateway, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", resp.StatusCode, fmt.Errorf("upstream HTTP %d", resp.StatusCode)
	}

	tmp, err := os.CreateTemp(filepath.Dir(cachePath), ".asset-*.part")
	if err != nil {
		return "", http.StatusInternalServerError, err
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)

	n, copyErr := io.Copy(tmp, io.LimitReader(resp.Body, maxUpdateAssetBytes+1))
	closeErr := tmp.Close()
	if copyErr != nil {
		return "", http.StatusBadGateway, copyErr
	}
	if closeErr != nil {
		return "", http.StatusInternalServerError, closeErr
	}
	if n > maxUpdateAssetBytes {
		return "", http.StatusBadGateway, updater.ErrPayloadTooLarge
	}

	p.diskMu.Lock()
	defer p.diskMu.Unlock()
	if err := os.Rename(tmpPath, cachePath); err != nil {
		return "", http.StatusInternalServerError, err
	}
	now := p.cfg.Clock()
	_ = os.Chtimes(cachePath, now, now)
	p.evictLRULocked(cachePath)
	return cachePath, http.StatusOK, nil
}

func (p *UpdateProxy) evictLRULocked(keepPath string) {
	entries, err := os.ReadDir(p.cfg.CacheDir)
	if err != nil {
		return
	}
	type item struct {
		path    string
		size    int64
		modTime time.Time
	}
	var items []item
	var total int64
	for _, e := range entries {
		if e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		full := filepath.Join(p.cfg.CacheDir, e.Name())
		items = append(items, item{path: full, size: info.Size(), modTime: info.ModTime()})
		total += info.Size()
	}
	if total <= p.cfg.MaxCacheBytes {
		return
	}
	// Evict oldest-accessed files first until total <= MaxCacheBytes.
	sort.Slice(items, func(i, j int) bool {
		return items[i].modTime.Before(items[j].modTime)
	})
	for _, it := range items {
		if total <= p.cfg.MaxCacheBytes {
			break
		}
		if it.path == keepPath {
			continue
		}
		if os.Remove(it.path) == nil {
			total -= it.size
		}
	}
}

func (p *UpdateProxy) httpGetBytes(ctx context.Context, rawURL string, maxBytes int64) ([]byte, int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, http.StatusInternalServerError, err
	}
	req.Header.Set("User-Agent", "Yunshu-Hub-UpdateProxy/"+ServiceVersion)
	resp, err := p.cfg.HTTPClient.Do(req)
	if err != nil {
		return nil, http.StatusBadGateway, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, resp.StatusCode, fmt.Errorf("upstream HTTP %d", resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
	if err != nil {
		return nil, http.StatusBadGateway, err
	}
	if int64(len(body)) > maxBytes {
		return nil, http.StatusBadGateway, updater.ErrPayloadTooLarge
	}
	return body, http.StatusOK, nil
}

func sanitizeCacheSegment(raw string) string {
	return strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '.' || r == '-' || r == '_' || r == '+' {
			return r
		}
		return '_'
	}, raw)
}
