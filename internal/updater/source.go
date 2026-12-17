package updater

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

// SourceConfig configures dual-route update fetching (paired yunshud proxy + GitHub Releases / custom mirror).
type SourceConfig struct {
	GitHubRepo     string
	PlatformTarget string // e.g. "darwin-universal", "darwin-arm64", "windows-amd64", "linux-amd64"
	HubBaseURL     string // paired yunshud URL (e.g. "https://yunshu.coglet.org")
	HubAuthToken   string // device bearer token; strictly scoped to HubBaseURL host only
	MirrorBaseURL  string // optional user-configured static mirror directory
	HTTPClient     *http.Client
	HubTimeout     time.Duration
}

// DualUpdateSource implements mygo.UpdateSource (Manifest + Open) and also fetches Web/CLI/Android manifests.
// When a paired yunshud hub is available, it tries the authenticated hub cache proxy first (short timeout)
// and transparently falls back to custom mirror or direct GitHub Releases.
type DualUpdateSource struct {
	cfg            SourceConfig
	mu             sync.RWMutex
	lastSourceUsed string
}

func (s *DualUpdateSource) setLastSource(label string) {
	s.mu.Lock()
	s.lastSourceUsed = label
	s.mu.Unlock()
}

// NewDualUpdateSource creates a new dual-route update source with safe defaults.
func NewDualUpdateSource(cfg SourceConfig) *DualUpdateSource {
	if strings.TrimSpace(cfg.GitHubRepo) == "" {
		cfg.GitHubRepo = DefaultGitHubRepo
	}
	if strings.TrimSpace(cfg.PlatformTarget) == "" {
		cfg.PlatformTarget = DefaultPlatformTarget()
	}
	if cfg.HTTPClient == nil {
		cfg.HTTPClient = &http.Client{Timeout: 60 * time.Second}
	}
	if cfg.HubTimeout <= 0 {
		cfg.HubTimeout = 4 * time.Second
	}
	cfg.HubBaseURL = strings.TrimRight(strings.TrimSpace(cfg.HubBaseURL), "/")
	cfg.MirrorBaseURL = strings.TrimRight(strings.TrimSpace(cfg.MirrorBaseURL), "/")
	return &DualUpdateSource{cfg: cfg}
}

// DefaultPlatformTarget returns the default desktop manifest target name.
func DefaultPlatformTarget() string {
	return runtime.GOOS + "-" + runtime.GOARCH
}

// LastSourceUsed returns a user-friendly label of which transport served the most recent check.
func (s *DualUpdateSource) LastSourceUsed() string {
	s.mu.RLock()
	used := s.lastSourceUsed
	s.mu.RUnlock()
	if used == "" {
		if s.cfg.HubBaseURL != "" {
			return "云枢中枢代理"
		}
		if s.cfg.MirrorBaseURL != "" {
			return "自定义镜像"
		}
		return "GitHub Releases"
	}
	return used
}

// Manifest implements mygo.UpdateSource for native desktop binary/delta manifests.
func (s *DualUpdateSource) Manifest(ctx context.Context, prereleases bool) (io.ReadCloser, error) {
	ch := ChannelStable
	if prereleases {
		ch = ChannelBeta
	}
	filename := "update-" + s.cfg.PlatformTarget + ".json"
	rc, err := s.fetchManifestStream(ctx, ch, filename, "v")
	if err != nil && strings.HasPrefix(s.cfg.PlatformTarget, "darwin-") && s.cfg.PlatformTarget != "darwin-universal" {
		if uniRC, uniErr := s.fetchManifestStream(ctx, ch, "update-darwin-universal.json", "v"); uniErr == nil {
			return uniRC, nil
		}
	}
	return rc, err
}

// Open implements mygo.UpdateSource for opening archive / delta / bundle asset URLs.
func (s *DualUpdateSource) Open(ctx context.Context, rawURL string) (io.ReadCloser, error) {
	// 1) If a paired yunshud hub is configured and rawURL is a GitHub release asset of this repo,
	// route through the hub's authenticated LRU cache proxy first.
	tag, file, isGHAsset := parseGitHubReleaseDownload(rawURL, s.cfg.GitHubRepo)
	if s.cfg.HubBaseURL != "" && isGHAsset {
		proxyURL := fmt.Sprintf("%s/v1/updates/asset/%s/%s", s.cfg.HubBaseURL, url.PathEscape(tag), url.PathEscape(file))
		rc, err := s.doGet(ctx, proxyURL, true, 0)
		if err == nil {
			s.setLastSource("云枢中枢加速")
			return rc, nil
		}
	}
	// 2) Optional static mirror for GitHub release assets.
	if s.cfg.MirrorBaseURL != "" && isGHAsset {
		mirrorURL := fmt.Sprintf("%s/%s/%s", s.cfg.MirrorBaseURL, url.PathEscape(tag), url.PathEscape(file))
		rc, err := s.doGet(ctx, mirrorURL, false, 0)
		if err == nil {
			s.setLastSource("自定义镜像")
			return rc, nil
		}
	}
	// 3) Fallback: direct request (never attaching hub auth token to third-party hosts).
	rc, err := s.doGet(ctx, rawURL, s.isSameHostAsHub(rawURL), 0)
	if err == nil && !s.isSameHostAsHub(rawURL) {
		s.setLastSource("GitHub 直连")
	}
	return rc, err
}

// FetchWebManifest retrieves and parses web-manifest.json for the requested channel.
func (s *DualUpdateSource) FetchWebManifest(ctx context.Context, ch Channel) (*WebManifest, error) {
	// Try dedicated web-v* release first, then fallback to latest v* unified release.
	rc, err := s.fetchManifestStream(ctx, ch, "web-manifest.json", "web-v")
	if err != nil {
		rc, err = s.fetchManifestStream(ctx, ch, "web-manifest.json", "v")
		if err != nil {
			return nil, err
		}
	}
	defer rc.Close()
	var m WebManifest
	if err := json.NewDecoder(io.LimitReader(rc, MaxManifestBytes)).Decode(&m); err != nil {
		return nil, fmt.Errorf("updater: decode web manifest: %w", err)
	}
	return &m, nil
}

// FetchCLIManifest retrieves and parses cli-manifest.json for CLI/MCP/yunshud self-updates.
func (s *DualUpdateSource) FetchCLIManifest(ctx context.Context, ch Channel) (*CLIManifest, error) {
	rc, err := s.fetchManifestStream(ctx, ch, "cli-manifest.json", "v")
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	var m CLIManifest
	if err := json.NewDecoder(io.LimitReader(rc, MaxManifestBytes)).Decode(&m); err != nil {
		return nil, fmt.Errorf("updater: decode cli manifest: %w", err)
	}
	return &m, nil
}

// FetchAndroidManifest retrieves and parses update-android.json.
func (s *DualUpdateSource) FetchAndroidManifest(ctx context.Context, ch Channel) (*AndroidManifest, error) {
	rc, err := s.fetchManifestStream(ctx, ch, "update-android.json", "v")
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	var m AndroidManifest
	if err := json.NewDecoder(io.LimitReader(rc, MaxManifestBytes)).Decode(&m); err != nil {
		return nil, fmt.Errorf("updater: decode android manifest: %w", err)
	}
	return &m, nil
}

func (s *DualUpdateSource) fetchManifestStream(ctx context.Context, ch Channel, filename string, tagPrefix string) (io.ReadCloser, error) {
	// 1) Try paired yunshud authenticated cache proxy with short timeout.
	if s.cfg.HubBaseURL != "" {
		proxyURL := fmt.Sprintf("%s/v1/updates/manifest/%s/%s?prefix=%s",
			s.cfg.HubBaseURL, url.PathEscape(string(ch)), url.PathEscape(filename), url.QueryEscape(tagPrefix))
		rc, err := s.doGet(ctx, proxyURL, true, s.cfg.HubTimeout)
		if err == nil {
			s.setLastSource("云枢中枢加速")
			return rc, nil
		}
	}

	// 2) Try custom static mirror if configured.
	if s.cfg.MirrorBaseURL != "" {
		mirrorURL := fmt.Sprintf("%s/%s/%s", s.cfg.MirrorBaseURL, ch, filename)
		rc, err := s.doGet(ctx, mirrorURL, false, 10*time.Second)
		if err == nil {
			s.setLastSource("自定义镜像")
			return rc, nil
		}
	}

	// 3) Fallback to direct GitHub Releases.
	if ch == ChannelStable && tagPrefix == "v" {
		directURL := fmt.Sprintf("https://github.com/%s/releases/latest/download/%s", s.cfg.GitHubRepo, filename)
		rc, err := s.doGet(ctx, directURL, false, 15*time.Second)
		if err == nil {
			s.setLastSource("GitHub 直连")
			return rc, nil
		}
	}

	// For beta channel or non-default tagPrefix (e.g. web-v), query GitHub Releases API to find newest matching release.
	assetURL, err := s.resolveGitHubReleaseAssetURL(ctx, ch, filename, tagPrefix)
	if err != nil {
		return nil, err
	}
	rc, err := s.doGet(ctx, assetURL, false, 15*time.Second)
	if err == nil {
		s.setLastSource("GitHub 直连")
	}
	return rc, err
}

type ghRelease struct {
	TagName    string `json:"tag_name"`
	Draft      bool   `json:"draft"`
	Prerelease bool   `json:"prerelease"`
	Assets     []struct {
		Name               string `json:"name"`
		BrowserDownloadURL string `json:"browser_download_url"`
	} `json:"assets"`
}

func (s *DualUpdateSource) resolveGitHubReleaseAssetURL(ctx context.Context, ch Channel, filename string, tagPrefix string) (string, error) {
	apiURL := fmt.Sprintf("https://api.github.com/repos/%s/releases?per_page=20", s.cfg.GitHubRepo)
	rc, err := s.doGet(ctx, apiURL, false, 12*time.Second)
	if err != nil {
		return "", err
	}
	defer rc.Close()

	var releases []ghRelease
	if err := json.NewDecoder(io.LimitReader(rc, MaxManifestBytes)).Decode(&releases); err != nil {
		return "", fmt.Errorf("updater: decode github releases: %w", err)
	}

	var bestTag, bestURL string
	for _, rel := range releases {
		if rel.Draft {
			continue
		}
		if ch == ChannelStable && rel.Prerelease {
			continue
		}
		if tagPrefix != "" && !strings.HasPrefix(rel.TagName, tagPrefix) {
			continue
		}
		var matchedURL string
		for _, a := range rel.Assets {
			if a.Name == filename {
				matchedURL = a.BrowserDownloadURL
				break
			}
		}
		if matchedURL == "" {
			continue
		}
		if bestTag == "" || CompareVersions(strings.TrimPrefix(rel.TagName, tagPrefix), strings.TrimPrefix(bestTag, tagPrefix)) > 0 {
			bestTag = rel.TagName
			bestURL = matchedURL
		}
	}
	if bestURL == "" {
		return "", fmt.Errorf("updater: no %s release asset %q matching prefix %q", ch, filename, tagPrefix)
	}
	return bestURL, nil
}

func (s *DualUpdateSource) doGet(ctx context.Context, rawURL string, attachHubAuth bool, timeout time.Duration) (io.ReadCloser, error) {
	reqCtx := ctx
	var cancel context.CancelFunc
	if timeout > 0 {
		reqCtx, cancel = context.WithTimeout(ctx, timeout)
	}
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, rawURL, nil)
	if err != nil {
		if cancel != nil {
			cancel()
		}
		return nil, err
	}
	req.Header.Set("User-Agent", "Yunshu-Updater/"+EngineVersion)
	req.Header.Set("Accept", "application/json, application/octet-stream, */*")
	// Security boundary: NEVER attach hub credentials to non-hub hosts.
	if attachHubAuth && s.cfg.HubAuthToken != "" && s.isSameHostAsHub(rawURL) {
		req.Header.Set("Authorization", "Bearer "+s.cfg.HubAuthToken)
	}

	resp, err := s.cfg.HTTPClient.Do(req)
	if err != nil {
		if cancel != nil {
			cancel()
		}
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		resp.Body.Close()
		if cancel != nil {
			cancel()
		}
		return nil, fmt.Errorf("updater: GET %s returned HTTP %d", rawURL, resp.StatusCode)
	}
	if cancel == nil {
		return resp.Body, nil
	}
	return &cancelReadCloser{ReadCloser: resp.Body, cancel: cancel}, nil
}

type cancelReadCloser struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (c *cancelReadCloser) Close() error {
	err := c.ReadCloser.Close()
	c.cancel()
	return err
}

func (s *DualUpdateSource) isSameHostAsHub(rawURL string) bool {
	if s.cfg.HubBaseURL == "" {
		return false
	}
	hubU, err1 := url.Parse(s.cfg.HubBaseURL)
	reqU, err2 := url.Parse(rawURL)
	if err1 != nil || err2 != nil {
		return false
	}
	return strings.EqualFold(hubU.Scheme, reqU.Scheme) && strings.EqualFold(hubU.Host, reqU.Host)
}

var ghDownloadRe = regexp.MustCompile(`^/([^/]+/[^/]+)/releases/download/([^/]+)/([^/]+)$`)

func parseGitHubReleaseDownload(rawURL, expectedRepo string) (tag, file string, ok bool) {
	u, err := url.Parse(rawURL)
	if err != nil || !strings.EqualFold(u.Host, "github.com") {
		return "", "", false
	}
	m := ghDownloadRe.FindStringSubmatch(u.Path)
	if len(m) != 4 || !strings.EqualFold(m[1], expectedRepo) {
		return "", "", false
	}
	return m[2], m[3], true
}
