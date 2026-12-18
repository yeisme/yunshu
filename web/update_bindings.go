package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"yunshu/internal/mobilebridge"
	"yunshu/internal/obs"
	"yunshu/internal/store"
	"yunshu/internal/updater"
)

// UpdateAvailableEngine describes an available native engine / shell upgrade (full or bsdiff delta).
type UpdateAvailableEngine struct {
	Version     string `json:"version"`
	Notes       string `json:"notes,omitempty"`
	PublishedAt string `json:"published_at,omitempty"`
	Mandatory   bool   `json:"mandatory"`
	Reason      string `json:"reason,omitempty"`
}

// UpdateAvailableWeb describes an available signed Web UI OTA bundle.
type UpdateAvailableWeb struct {
	Version          string `json:"version"`
	MinEngineVersion string `json:"min_engine_version"`
	Notes            string `json:"notes,omitempty"`
	PublishedAt      string `json:"published_at,omitempty"`
	SizeBytes        int64  `json:"size_bytes"`
	Compatible       bool   `json:"compatible"`
	DecisionKind     string `json:"decision_kind"`
	DecisionReason   string `json:"decision_reason"`
}

// UpdateAvailableAndroid describes an available signed Android APK update.
type UpdateAvailableAndroid struct {
	Version     string `json:"version"`
	VersionCode int    `json:"version_code"`
	Notes       string `json:"notes,omitempty"`
	PublishedAt string `json:"published_at,omitempty"`
	SizeBytes   int64  `json:"size_bytes"`
	CertSHA256  string `json:"cert_sha256,omitempty"`
}

// UpdateStatusSnapshot summarizes the complete dual-track update state for Settings -> UpdateCenterCard.
type UpdateStatusSnapshot struct {
	EngineVersion    string                  `json:"engine_version"`
	WebVersion       string                  `json:"web_version"`
	BuiltInWebVer    string                  `json:"built_in_web_version"`
	RPCContractHash  string                  `json:"rpc_contract_hash"`
	BuildCommit      string                  `json:"build_commit"`
	BuildDate        string                  `json:"build_date,omitempty"`
	Platform         string                  `json:"platform"`
	Channel          string                  `json:"channel"`
	AutoApplyWeb     bool                    `json:"auto_apply_web"`
	MirrorURL        string                  `json:"mirror_url,omitempty"`
	HubProxyActive   bool                    `json:"hub_proxy_active"`
	ActiveSource     string                  `json:"active_source"`
	UpdaterEnabled   bool                    `json:"updater_enabled"`
	WebOTAEnabled    bool                    `json:"web_ota_enabled"`
	WebOTAActive     bool                    `json:"web_ota_active"`
	WebOTATrial      bool                    `json:"web_ota_trial"`
	ActiveBundleID   string                  `json:"active_bundle_id,omitempty"`
	QuarantinedCount int                     `json:"quarantined_count"`
	LastCheckedAt    string                  `json:"last_checked_at,omitempty"`
	LastCheckError   string                  `json:"last_check_error,omitempty"`
	Checking         bool                    `json:"checking"`
	Installing       bool                    `json:"installing"`
	AvailableEngine  *UpdateAvailableEngine  `json:"available_engine,omitempty"`
	AvailableWeb     *UpdateAvailableWeb     `json:"available_web,omitempty"`
	AvailableAndroid *UpdateAvailableAndroid `json:"available_android,omitempty"`
}

// UpdateCheckResult returns the updated status snapshot after an explicit or background check.
type UpdateCheckResult struct {
	Status       UpdateStatusSnapshot `json:"status"`
	HasUpdate    bool                 `json:"has_update"`
	Summary      string               `json:"summary"`
	CheckedAt    string               `json:"checked_at"`
	ErrorMessage string               `json:"error_message,omitempty"`
}

// UpdatePrefsRequest updates user update preferences.
type UpdatePrefsRequest struct {
	Channel      string `json:"channel"`
	AutoApplyWeb bool   `json:"auto_apply_web"`
	MirrorURL    string `json:"mirror_url"`
}

// UpdateInstallResult reports pre-update backup and installation outcome.
type UpdateInstallResult struct {
	BackupPath    string `json:"backup_path,omitempty"`
	TargetVersion string `json:"target_version"`
	Relaunching   bool   `json:"relaunching"`
	StatusMessage string `json:"status_message"`
}

// AndroidDownloadResult returns the verified local APK path and native PackageInstaller handoff status.
type AndroidDownloadResult struct {
	Version         string `json:"version"`
	APKPath         string `json:"apk_path"`
	SHA256          string `json:"sha256"`
	CertSHA256      string `json:"cert_sha256,omitempty"`
	SizeBytes       int64  `json:"size_bytes"`
	Launched        bool   `json:"launched"`
	NeedsPermission bool   `json:"needs_permission"`
	Message         string `json:"message,omitempty"`
}

// UpdatesService exposes dual-track dynamic updates (Native Engine Delta + Web UI OTA + Android APK)
// to the desktop/mobile frontend via `mygo.BindAs("Updates", ...)`.
type UpdatesService struct {
	mu               sync.Mutex
	ota              *updater.WebOTAManager
	pubKeyB64        string
	safeMode         bool
	checking         bool
	installing       bool
	lastSource       string
	hubProxyActive   bool
	pendingEngine    *mygo.Update
	availableEngine  *UpdateAvailableEngine
	pendingWeb       *updater.WebManifest
	availableWeb     *UpdateAvailableWeb
	pendingAndroid   *updater.AndroidManifest
	availableAndroid *UpdateAvailableAndroid
	bgStarted        bool

	// Overridable hooks for clean unit/integration testing without requiring a native window.
	sourceFactory func(ctx context.Context, st updater.WebOTAState) (*updater.DualUpdateSource, bool)
	setFrontendFn func(dir string)
	reloadPageFn  func()
	relaunchFn    func()
	emitEventFn   func(name string, payload any)
	backupFn      func() (string, error)
}

func resolveUpdatesRootDir(storePath string) string {
	if trimmed := strings.TrimSpace(storePath); trimmed != "" && trimmed != ":memory:" {
		return filepath.Join(filepath.Dir(trimmed), "updates", "web")
	}
	if cfg, err := os.UserConfigDir(); err == nil && cfg != "" {
		return filepath.Join(cfg, store.AppName, "updates", "web")
	}
	return filepath.Join(os.TempDir(), "yunshu-updates", "web")
}

func newUpdatesService(rootDir string, safeMode bool) *UpdatesService {
	return newUpdatesServiceWithKey(rootDir, updater.DefaultPublicKey, safeMode)
}

func newUpdatesServiceWithKey(rootDir string, pubKeyB64 string, safeMode bool) *UpdatesService {
	if strings.TrimSpace(pubKeyB64) == "" {
		pubKeyB64 = updater.DefaultPublicKey
	}
	ota, err := updater.NewWebOTAManager(
		rootDir,
		pubKeyB64,
		updater.EngineVersion,
		updater.RPCContractHash,
		updater.BuiltInWebVersion,
	)
	if err != nil {
		obs.Default().Logger("updater").Error("web_ota_init_failed", slog.String("error", err.Error()))
	}
	if ota != nil {
		ota.SetClock(realClock)
		if safeMode {
			ota.SetDisabled(true)
		}
	}
	svc := &UpdatesService{
		ota:       ota,
		pubKeyB64: pubKeyB64,
		safeMode:  safeMode,
		setFrontendFn: func(dir string) {
			mygo.SetFrontend(os.DirFS(dir))
		},
		relaunchFn: func() {
			mygo.App.Relaunch()
		},
		backupFn: func() (string, error) {
			rec, err := shared.Backup("")
			if err != nil {
				return "", err
			}
			return rec.Path, nil
		},
	}
	svc.sourceFactory = svc.defaultSourceFactory
	return svc
}

func (u *UpdatesService) attachWindowHooks(getWindow func() *mygo.Window) {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.reloadPageFn = func() {
		if win := getWindow(); win != nil && !win.IsDestroyed() {
			if page := win.Page(); page != nil {
				page.Reload()
			}
		}
	}
	u.emitEventFn = func(name string, payload any) {
		win := getWindow()
		if win == nil || win.IsDestroyed() {
			return
		}
		page := win.Page()
		if page == nil {
			return
		}
		raw, err := json.Marshal(payload)
		if err != nil {
			return
		}
		nameJSON, _ := json.Marshal(name)
		script := fmt.Sprintf("window.dispatchEvent(new CustomEvent(%s, { detail: %s }));", nameJSON, string(raw))
		_, _ = page.Eval(script)
	}
}

func (u *UpdatesService) resolveStartupFrontend() (dir string, bundleID string, ok bool) {
	if u.ota == nil || u.safeMode {
		return "", "", false
	}
	d, id, _, found := u.ota.ResolveStartupFrontend()
	return d, id, found
}

func (u *UpdatesService) defaultSourceFactory(ctx context.Context, st updater.WebOTAState) (*updater.DualUpdateSource, bool) {
	var hubURL, hubToken string
	var hubClient *http.Client
	hubActive := false
	if shared != nil {
		if hURL, hTok, hc, ok := shared.SyncUpdateProxyCredentials(ctx); ok && hURL != "" {
			hubURL = hURL
			hubToken = hTok
			hubClient = hc
			hubActive = true
		}
	}
	target := updater.DefaultPlatformTarget()
	if runtime.GOOS == "darwin" {
		// Universal macOS releases also match darwin-<arch>; prefer native arch manifest when available.
		target = runtime.GOOS + "-" + runtime.GOARCH
	}
	src := updater.NewDualUpdateSource(updater.SourceConfig{
		GitHubRepo:     updater.DefaultGitHubRepo,
		PlatformTarget: target,
		HubBaseURL:     hubURL,
		HubAuthToken:   hubToken,
		MirrorBaseURL:  st.MirrorURL,
		HTTPClient:     hubClient,
		HubTimeout:     4 * time.Second,
	})
	return src, hubActive
}

// startBackgroundChecks performs a silent update check 30s after startup and every 6 hours thereafter.
func (u *UpdatesService) startBackgroundChecks() {
	u.mu.Lock()
	if u.bgStarted {
		u.mu.Unlock()
		return
	}
	u.bgStarted = true
	u.mu.Unlock()

	go func() {
		initial := time.NewTimer(30 * time.Second)
		defer initial.Stop()
		<-initial.C
		_, _ = u.Check()

		ticker := time.NewTicker(6 * time.Hour)
		defer ticker.Stop()
		for range ticker.C {
			_, _ = u.Check()
		}
	}()
}

// Status returns the current dual-track update status, active versions, and pending updates.
func (u *UpdatesService) Status() UpdateStatusSnapshot {
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.statusLocked()
}

func (u *UpdatesService) statusLocked() UpdateStatusSnapshot {
	var st updater.WebOTAState
	webVer := updater.BuiltInWebVersion
	if u.ota != nil {
		st = u.ota.State()
		webVer = u.ota.EffectiveWebVersion()
	} else {
		st.Channel = updater.ChannelStable
		st.AutoApplyWeb = true
	}
	activeSource := u.lastSource
	if activeSource == "" {
		if u.hubProxyActive {
			activeSource = "云枢中枢加速"
		} else if st.MirrorURL != "" {
			activeSource = "自定义镜像"
		} else {
			activeSource = "GitHub Releases"
		}
	}
	snap := UpdateStatusSnapshot{
		EngineVersion:    updater.EngineVersion,
		WebVersion:       webVer,
		BuiltInWebVer:    updater.BuiltInWebVersion,
		RPCContractHash:  updater.RPCContractHash,
		BuildCommit:      updater.BuildCommit,
		BuildDate:        updater.BuildDate,
		Platform:         runtime.GOOS + "/" + runtime.GOARCH,
		Channel:          string(updater.NormalizeChannel(string(st.Channel))),
		AutoApplyWeb:     st.AutoApplyWeb,
		MirrorURL:        st.MirrorURL,
		HubProxyActive:   u.hubProxyActive,
		ActiveSource:     activeSource,
		UpdaterEnabled:   mygo.Updater.Enabled(),
		WebOTAEnabled:    !u.safeMode && updater.DisableWebOTA != "1" && u.ota != nil,
		WebOTAActive:     st.ActiveBundleID != "",
		WebOTATrial:      st.TrialBundleID != "",
		ActiveBundleID:   st.ActiveBundleID,
		QuarantinedCount: len(st.Quarantined),
		LastCheckedAt:    st.LastCheckedAt,
		LastCheckError:   st.LastCheckError,
		Checking:         u.checking,
		Installing:       u.installing,
	}
	if u.availableEngine != nil {
		cp := *u.availableEngine
		snap.AvailableEngine = &cp
	}
	if u.availableWeb != nil {
		cp := *u.availableWeb
		snap.AvailableWeb = &cp
	}
	if u.availableAndroid != nil {
		cp := *u.availableAndroid
		snap.AvailableAndroid = &cp
	}
	return snap
}

func (u *UpdatesService) emitLocked(name string, payload any) {
	fn := u.emitEventFn
	if fn == nil {
		return
	}
	go fn(name, payload)
}

// SetPreferences persists channel (stable/beta), auto-apply-web, and optional mirror URL.
func (u *UpdatesService) SetPreferences(req UpdatePrefsRequest) (UpdateStatusSnapshot, error) {
	logCall("Updates.SetPreferences")
	if u.ota == nil {
		return u.Status(), errors.New("更新管理器尚未初始化")
	}
	ch := updater.NormalizeChannel(req.Channel)
	if _, err := u.ota.SetPreferences(ch, req.AutoApplyWeb, req.MirrorURL); err != nil {
		return u.Status(), err
	}
	mygo.Updater.SetPrereleases(ch == updater.ChannelBeta)

	u.mu.Lock()
	// Clear cached availability when switching channel/mirror so next Check reflects the new source.
	u.pendingEngine = nil
	u.availableEngine = nil
	u.pendingWeb = nil
	u.availableWeb = nil
	u.pendingAndroid = nil
	u.availableAndroid = nil
	snap := u.statusLocked()
	u.emitLocked("yunshu:update-status", snap)
	u.mu.Unlock()
	return snap, nil
}

// Check checks both Track A (Native Engine via mygo.Updater / Android APK) and Track B (Web UI OTA).
func (u *UpdatesService) Check() (UpdateCheckResult, error) {
	logCall("Updates.Check")
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	u.mu.Lock()
	if u.checking {
		snap := u.statusLocked()
		u.mu.Unlock()
		return UpdateCheckResult{Status: snap, Summary: "正在检查更新…", CheckedAt: time.Now().UTC().Format(time.RFC3339)}, nil
	}
	u.checking = true
	var st updater.WebOTAState
	localWebVer := updater.BuiltInWebVersion
	if u.ota != nil {
		st = u.ota.State()
		localWebVer = u.ota.EffectiveWebVersion()
	} else {
		st.Channel = updater.ChannelStable
	}
	factory := u.sourceFactory
	u.mu.Unlock()

	defer func() {
		u.mu.Lock()
		u.checking = false
		u.mu.Unlock()
	}()

	ch := updater.NormalizeChannel(string(st.Channel))
	src, hubActive := factory(ctx, st)
	mygo.Updater.SetPrereleases(ch == updater.ChannelBeta)
	mygo.Updater.SetSource(src)

	var (
		engineUp     *mygo.Update
		availEngine  *UpdateAvailableEngine
		webMan       *updater.WebManifest
		availWeb     *UpdateAvailableWeb
		androidMan   *updater.AndroidManifest
		availAndroid *UpdateAvailableAndroid
		checkErrors  []string
	)

	// Track A (Desktop): mygo.Updater signed full/delta check
	if mygo.Updater.Enabled() && !isMobilePlatform(runtime.GOOS) {
		up, err := mygo.Updater.Check(ctx)
		if err != nil {
			checkErrors = append(checkErrors, "引擎更新检查失败："+err.Error())
		} else if up != nil {
			engineUp = up
			pubDate := ""
			if !up.Date.IsZero() {
				pubDate = up.Date.UTC().Format(time.RFC3339)
			}
			availEngine = &UpdateAvailableEngine{
				Version:     up.Version,
				Notes:       up.Notes,
				PublishedAt: pubDate,
			}
		}
	}

	// Track A (Android): signed APK manifest check
	if runtime.GOOS == "android" {
		if pub, perr := updater.ParsePublicKey(u.pubKeyB64); perr == nil {
			if am, err := src.FetchAndroidManifest(ctx, ch); err == nil && am != nil {
				if verr := am.VerifyManifestSignature(pub); verr == nil &&
					updater.CompareVersions(am.Version, updater.EngineVersion) > 0 {
					androidMan = am
					availAndroid = &UpdateAvailableAndroid{
						Version:     am.Version,
						VersionCode: am.VersionCode,
						Notes:       am.Notes,
						PublishedAt: am.PublishedAt,
						SizeBytes:   am.APK.Size,
						CertSHA256:  am.CertSHA256,
					}
				}
			}
		}
	}

	// Track B: Signed Web UI OTA manifest check + RPC Contract Compatibility Gate
	if !u.safeMode && updater.DisableWebOTA != "1" && u.ota != nil {
		wm, err := src.FetchWebManifest(ctx, ch)
		if err != nil {
			// Only surface web manifest error if engine check also failed (e.g. offline),
			// because initial releases without a separate web-manifest.json shouldn't look broken.
			if len(checkErrors) > 0 {
				checkErrors = append(checkErrors, "界面更新检查失败："+err.Error())
			}
		} else if wm != nil {
			if pub, perr := updater.ParsePublicKey(u.pubKeyB64); perr == nil {
				if verr := wm.VerifyManifestSignature(pub); verr != nil {
					checkErrors = append(checkErrors, "界面更新清单签名校验未通过，已拦截")
				} else {
					dec := updater.EvaluateWebCompatibility(
						*wm,
						updater.EngineVersion,
						updater.RPCContractHash,
						localWebVer,
						st.Quarantined,
					)
					if dec.Kind == updater.DecisionApplyWebOTA {
						webMan = wm
						availWeb = &UpdateAvailableWeb{
							Version:          wm.WebVersion,
							MinEngineVersion: wm.MinEngineVersion,
							Notes:            wm.Notes,
							PublishedAt:      wm.PublishedAt,
							SizeBytes:        wm.Bundle.Size,
							Compatible:       true,
							DecisionKind:     string(dec.Kind),
							DecisionReason:   dec.Reason,
						}
					} else if dec.Kind == updater.DecisionRequireEngineUpgrade {
						availWeb = &UpdateAvailableWeb{
							Version:          wm.WebVersion,
							MinEngineVersion: wm.MinEngineVersion,
							Notes:            wm.Notes,
							PublishedAt:      wm.PublishedAt,
							SizeBytes:        wm.Bundle.Size,
							Compatible:       false,
							DecisionKind:     string(dec.Kind),
							DecisionReason:   dec.Reason,
						}
						if availEngine != nil {
							availEngine.Mandatory = true
							availEngine.Reason = dec.Reason
						}
					}
				}
			}
		}
	}

	var combinedErr error
	if len(checkErrors) > 0 && availEngine == nil && availWeb == nil && availAndroid == nil {
		combinedErr = errors.New(strings.Join(checkErrors, "；"))
	}
	if u.ota != nil {
		u.ota.RecordCheckResult(combinedErr)
	}

	u.mu.Lock()
	u.hubProxyActive = hubActive
	u.lastSource = src.LastSourceUsed()
	u.pendingEngine = engineUp
	u.availableEngine = availEngine
	u.pendingWeb = webMan
	u.availableWeb = availWeb
	u.pendingAndroid = androidMan
	u.availableAndroid = availAndroid
	u.checking = false
	snap := u.statusLocked()
	u.emitLocked("yunshu:update-status", snap)
	u.mu.Unlock()

	hasUpdate := availEngine != nil || (availWeb != nil && availWeb.Compatible) || availAndroid != nil
	summary := "当前已是最新版本"
	switch {
	case combinedErr != nil:
		summary = "检查更新失败，请稍后重试"
	case availEngine != nil:
		summary = fmt.Sprintf("发现新版本 v%s（引擎升级）", availEngine.Version)
	case availAndroid != nil:
		summary = fmt.Sprintf("发现新版安装包 v%s", availAndroid.Version)
	case availWeb != nil && availWeb.Compatible:
		summary = fmt.Sprintf("发现界面热更新 %s（免重装生效）", availWeb.Version)
	case availWeb != nil && !availWeb.Compatible:
		summary = availWeb.DecisionReason
	}

	errMsg := ""
	if combinedErr != nil {
		errMsg = combinedErr.Error()
	}
	return UpdateCheckResult{
		Status:       snap,
		HasUpdate:    hasUpdate,
		Summary:      summary,
		CheckedAt:    time.Now().UTC().Format(time.RFC3339),
		ErrorMessage: errMsg,
	}, nil
}

// ApplyWebUpdate downloads, verifies, and hot-swaps the pending compatible Web UI OTA bundle,
// activating the 10-second boot health watchdog before reloading the WebView.
func (u *UpdatesService) ApplyWebUpdate() (UpdateStatusSnapshot, error) {
	logCall("Updates.ApplyWebUpdate")
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	u.mu.Lock()
	if u.ota == nil || u.safeMode || updater.DisableWebOTA == "1" {
		u.mu.Unlock()
		return u.Status(), updater.ErrWebOTADisabled
	}
	manifest := u.pendingWeb
	if manifest == nil {
		u.mu.Unlock()
		return u.Status(), errors.New("当前没有可应用的界面热更新，请先检查更新")
	}
	st := u.ota.State()
	factory := u.sourceFactory
	setFrontend := u.setFrontendFn
	reloadPage := u.reloadPageFn
	relaunch := u.relaunchFn
	u.installing = true
	u.mu.Unlock()

	defer func() {
		u.mu.Lock()
		u.installing = false
		u.mu.Unlock()
	}()

	src, _ := factory(ctx, st)
	bundleDir, bundleID, err := u.ota.StageAndActivate(ctx, src.Open, *manifest)
	if err != nil {
		return u.Status(), err
	}

	if setFrontend != nil {
		setFrontend(bundleDir)
	}
	// Start 10s boot watchdog: if new Web UI fails to call Updates.AckWebBoot, quarantine & relaunch to embedded UI.
	u.ota.StartBootWatchdog(bundleID, 10*time.Second, func(failedID string) {
		obs.Default().Logger("updater").Warn("web_ota_boot_watchdog_rollback", slog.String("bundle_id", failedID))
		if relaunch != nil {
			relaunch()
		}
	})

	u.mu.Lock()
	u.pendingWeb = nil
	u.availableWeb = nil
	u.installing = false
	snap := u.statusLocked()
	u.emitLocked("yunshu:update-status", snap)
	u.mu.Unlock()

	if reloadPage != nil {
		go func() {
			time.Sleep(150 * time.Millisecond)
			reloadPage()
		}()
	}
	return snap, nil
}

// AckWebBoot is invoked by the React App on mount to confirm the active Web UI booted cleanly.
func (u *UpdatesService) AckWebBoot(bundleID string) (UpdateStatusSnapshot, error) {
	if u.ota == nil {
		return u.Status(), nil
	}
	if _, err := u.ota.AckWebBoot(bundleID); err != nil {
		return u.Status(), err
	}
	return u.Status(), nil
}

// RollbackWeb clears any OTA frontend overlay and relaunches into the built-in embedded UI.
func (u *UpdatesService) RollbackWeb() (UpdateStatusSnapshot, error) {
	logCall("Updates.RollbackWeb")
	if u.ota == nil {
		return u.Status(), nil
	}
	if _, err := u.ota.RollbackToEmbedded(); err != nil {
		return u.Status(), err
	}
	u.mu.Lock()
	relaunch := u.relaunchFn
	snap := u.statusLocked()
	u.emitLocked("yunshu:update-status", snap)
	u.mu.Unlock()

	if relaunch != nil {
		go func() {
			time.Sleep(200 * time.Millisecond)
			relaunch()
		}()
	}
	return snap, nil
}

// InstallEngineUpdate executes a mandatory SQLite VACUUM INTO backup snapshot first,
// then downloads & verifies the signed native binary/delta update via mygo.Updater and relaunches.
func (u *UpdatesService) InstallEngineUpdate() (UpdateInstallResult, error) {
	logCall("Updates.InstallEngineUpdate")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()

	u.mu.Lock()
	if u.installing {
		u.mu.Unlock()
		return UpdateInstallResult{}, errors.New("更新正在进行中，请稍候")
	}
	pending := u.pendingEngine
	if pending == nil {
		u.mu.Unlock()
		return UpdateInstallResult{}, errors.New("当前没有待安装的引擎更新，请先检查更新")
	}
	backupFn := u.backupFn
	relaunch := u.relaunchFn
	u.installing = true
	u.mu.Unlock()

	defer func() {
		u.mu.Lock()
		u.installing = false
		u.mu.Unlock()
	}()

	// Mandatory pre-update SQLite backup before replacing executable / migrating schema.
	var backupPath string
	if backupFn != nil {
		u.emitProgress("backing_up", 0, 0, "正在为本地账本创建升级前安全快照…")
		p, err := backupFn()
		if err != nil {
			return UpdateInstallResult{}, fmt.Errorf("升级前自动备份失败，已中止更新：%w", err)
		}
		backupPath = p
	}

	u.emitProgress("downloading", 0, 0, fmt.Sprintf("正在下载并校验 v%s 更新包…", pending.Version))
	err := pending.Install(ctx, func(downloaded, total int64) {
		u.emitProgress("downloading", downloaded, total, fmt.Sprintf("正在下载 v%s…", pending.Version))
	})
	if err != nil {
		u.emitProgress("error", 0, 0, err.Error())
		return UpdateInstallResult{BackupPath: backupPath, TargetVersion: pending.Version}, err
	}

	u.emitProgress("relaunching", 1, 1, fmt.Sprintf("v%s 安装就绪，正在重启云枢…", pending.Version))
	if relaunch != nil {
		go func() {
			time.Sleep(350 * time.Millisecond)
			relaunch()
		}()
	}
	return UpdateInstallResult{
		BackupPath:    backupPath,
		TargetVersion: pending.Version,
		Relaunching:   true,
		StatusMessage: fmt.Sprintf("已备份至 %s，正在重启至 v%s", filepath.Base(backupPath), pending.Version),
	}, nil
}

// DownloadAndroidAPK downloads and Ed25519+SHA-256 verifies the pending Android APK into local cache
// so the Android native shell can launch PackageInstaller via FileProvider.
func (u *UpdatesService) DownloadAndroidAPK() (AndroidDownloadResult, error) {
	logCall("Updates.DownloadAndroidAPK")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()

	u.mu.Lock()
	am := u.pendingAndroid
	var st updater.WebOTAState
	if u.ota != nil {
		st = u.ota.State()
	}
	factory := u.sourceFactory
	u.mu.Unlock()

	if am == nil {
		return AndroidDownloadResult{}, errors.New("当前没有可下载的 Android 安装包更新")
	}
	pub, err := updater.ParsePublicKey(u.pubKeyB64)
	if err != nil {
		return AndroidDownloadResult{}, err
	}
	if err := am.VerifyManifestSignature(pub); err != nil {
		return AndroidDownloadResult{}, err
	}

	cacheDir, err := os.UserCacheDir()
	if err != nil || cacheDir == "" {
		cacheDir = os.TempDir()
	}
	apkDir := filepath.Join(cacheDir, "yunshu", "updates")
	if err := os.MkdirAll(apkDir, 0o755); err != nil {
		return AndroidDownloadResult{}, err
	}
	destPath := filepath.Join(apkDir, fmt.Sprintf("yunshu-%s.apk", strings.ReplaceAll(am.Version, "/", "_")))
	tmpPath := destPath + ".part"
	defer os.Remove(tmpPath)

	src, _ := factory(ctx, st)
	rc, err := src.Open(ctx, am.APK.URL)
	if err != nil {
		return AndroidDownloadResult{}, err
	}
	defer rc.Close()

	out, err := os.Create(tmpPath)
	if err != nil {
		return AndroidDownloadResult{}, err
	}
	n, gotHex, copyErr := updater.CopyAndVerify(out, rc, updater.MaxBinaryBytes, am.APK.SHA256, am.APK.Signature, pub)
	closeErr := out.Close()
	if copyErr != nil {
		return AndroidDownloadResult{}, copyErr
	}
	if closeErr != nil {
		return AndroidDownloadResult{}, closeErr
	}
	if err := os.Rename(tmpPath, destPath); err != nil {
		return AndroidDownloadResult{}, err
	}
	res := AndroidDownloadResult{
		Version:    am.Version,
		APKPath:    destPath,
		SHA256:     gotHex,
		CertSHA256: am.CertSHA256,
		SizeBytes:  n,
		Message:    fmt.Sprintf("v%s 已完成 Ed25519 与 SHA-256 校验", am.Version),
	}
	if runtime.GOOS == "android" {
		installRes, ierr := mobilebridge.New(mobilebridge.Options{}).InstallAPK(ctx, mobilebridge.InstallAPKRequest{
			APKPath:            destPath,
			ExpectedSHA256:     gotHex,
			ExpectedCertSHA256: am.CertSHA256,
		})
		if ierr != nil {
			return res, ierr
		}
		res.Launched = installRes.Launched
		res.NeedsPermission = installRes.NeedsPermission
		if installRes.Message != "" {
			res.Message = installRes.Message
		}
	}
	return res, nil
}

func (u *UpdatesService) emitProgress(stage string, downloaded, total int64, message string) {
	u.mu.Lock()
	u.emitLocked("yunshu:update-progress", map[string]any{
		"stage":      stage,
		"downloaded": downloaded,
		"total":      total,
		"message":    message,
	})
	u.mu.Unlock()
}
