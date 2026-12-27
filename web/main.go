package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"log/slog"
	"net/url"
	"os"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/egoist/mygo"
	"yunshu/internal/desktop"
	"yunshu/internal/obs"
	"yunshu/internal/store"
	"yunshu/internal/updater"
)

// 云枢 desktop app. Every exported method of the bound services below is callable from the page:
// `mygo generate` turns them into typed TypeScript functions in src/mygo.ts.
//
//	Ledger       口径服务：本月支出、同期对比、日/周/月汇总、分类构成、待确认、流水（spec/aggregation.md）
//	Planner      目标倒推：目标列表与可行性、滑块试算 Simulate（design/plan-v10-goals.md §4–§5）
//	BalanceSheet 资产负债：估值、负债、净值曲线、四个健康指标（plan-v10 §6）
//	Workspace    本地 SQLite 账本
//	Importer     CSV 预览与一次决定式提交
func hasLaunchFlag(args []string, flag string) bool {
	for _, a := range args {
		if strings.TrimSpace(a) == flag {
			return true
		}
	}
	return false
}

func main() {
	mygo.App.SetName(store.AppName)
	mygo.App.SetVersion(updater.EngineVersion)
	safeMode := hasLaunchFlag(os.Args[1:], "--safe-mode")
	var updatesRoot string
	// Binding generation must not open or mutate a user's database.
	if os.Getenv("MYGO_GENERATE") == "" {
		desktop.InitLogging()
		defer desktop.CloseLogging()
		store, err := OpenStore("")
		if err != nil {
			log.Fatal(err)
		}
		defer store.Close()
		defer shared.Close()
		setAppStore(store)
		updatesRoot = resolveUpdatesRootDir(store.Path())
		if _, err := desktop.ResolveInitialDataset(os.Getenv("YUNSHU_DATASET"), store.Path()); err != nil {
			log.Fatal(err)
		}
	}
	updatesSvc := newUpdatesService(updatesRoot, safeMode)
	if os.Getenv("MYGO_GENERATE") == "" {
		if otaDir, bundleID, ok := updatesSvc.resolveStartupFrontend(); ok {
			mygo.SetFrontend(os.DirFS(otaDir))
			obs.Default().Logger("updater").Info("web_ota_frontend_mounted", slog.String("bundle_id", bundleID))
		}
	}
	if len(os.Args) > 1 && runLedgerCommand(os.Args[1:]) {
		return
	}
	if len(os.Args) == 3 && os.Args[1] == "snapshot" {
		if err := writeSnapshot(os.Args[2]); err != nil {
			log.Fatal(err)
		}
		return
	}
	mygo.Bind(Ledger{})
	mygo.Bind(Categories{})
	mygo.Bind(Category{})
	mygo.Bind(Subscriptions{})
	mygo.Bind(Goals{})
	mygo.Bind(Accounts{})
	mygo.BindAs("Transfers", Transfers{})
	mygo.BindAs("Cashflow", Cashflow{})
	mygo.BindAs("Investments", Investments{})
	mygo.BindAs("Tags", Tags{})
	mygo.Bind(Rules{})
	mygo.Bind(FX{})
	mygo.Bind(Attachments{})
	mygo.Bind(Appearance{})
	mygo.Bind(AgentAuth{})
	mygo.Bind(AgentRuntime{})
	mygo.Bind(Profiles{})
	mygo.Bind(Budgets{})
	mygo.Bind(Tasks{})
	shared.SetProfileStoreSwitcher(func(dbPath string) (*Store, error) {
		next, err := OpenStore(dbPath)
		if err != nil {
			return nil, err
		}
		mu.RLock()
		old := appStore
		mu.RUnlock()
		setAppStore(next)
		if old != nil && old != next {
			_ = old.Close()
		}
		return next, nil
	})
	if envelopeBindingEnabled() {
		mygo.BindAs("LedgerEnvelope", envelopeLedger{})
		mygo.BindAs("PlannerEnvelope", envelopePlanner{})
		mygo.BindAs("BalanceSheetEnvelope", envelopeBalanceSheet{})
		mygo.BindAs("WorkspaceEnvelope", envelopeWorkspace{})
	}
	mygo.Bind(Planner{})
	mygo.Bind(BalanceSheet{})
	mygo.Bind(Workspace{})
	mygo.Bind(newImporter(appStore))
	mygo.Bind(AgentWriteService{})
	mygo.Bind(SyncProxy{})
	mygo.BindAs("SyncHost", SyncHost{})
	mygo.BindAs("Sync", Sync{})
	mygo.BindAs("Widgets", Widgets{})
	mygo.Bind(Audit{})
	mygo.Bind(Diagnostics{})
	mygo.BindAs("Store", StoreService{})
	mygo.BindAs("Updates", updatesSvc)
	installWebSyncHostGateway()

	isMobile := isMobilePlatform(runtime.GOOS)
	if !isMobile && os.Getenv("MYGO_GENERATE") == "" && os.Getenv("YUNSHU_ALLOW_MULTI_INSTANCE") != "1" {
		if !mygo.App.RequestSingleInstanceLock() {
			return
		}
	}

	var (
		mainWin           *mygo.Window
		pendingDeepLinkMu sync.Mutex
		pendingDeepLinks  []deepLinkAction
	)
	openWindow := func(initialRoute string) *mygo.Window {
		opts := windowOptionsForPlatform(runtime.GOOS)
		if initialRoute != "" {
			opts.URL = "/#/" + initialRoute
		}
		win := mygo.NewWindow(opts)
		if (runtime.GOOS == "windows" || runtime.GOOS == "linux") && !mygo.App.IsPackaged() {
			_ = win.SetIcon(trayIconColorPNG)
		}
		return win
	}
	ensureMainWindow := func() *mygo.Window {
		if mainWin == nil || mainWin.IsDestroyed() {
			mainWin = openWindow("")
		}
		if mainWin.IsMinimized() {
			mainWin.Restore()
		}
		mainWin.Show()
		mainWin.Focus()
		mygo.App.Focus()
		return mainWin
	}

	if runtime.GOOS == "darwin" {
		// macOS HIG: closing the last window keeps 云枢 alive in Dock & menu bar;
		// clicking the Dock icon or tray menu immediately restores or reopens it.
		mygo.App.OnWindowAllClosed(func() {})
		mygo.App.Dock.SetMenu(dockMenuForPlatform(ensureMainWindow))
	}
	mygo.App.OnActivate(func(hasVisibleWindows bool) {
		if !hasVisibleWindows || mainWin == nil || mainWin.IsDestroyed() || mainWin.IsMinimized() || !mainWin.IsVisible() {
			ensureMainWindow()
			return
		}
		mainWin.Focus()
		mygo.App.Focus()
	})
	if !isMobile {
		mygo.App.OnSecondInstance(func(args []string, _ string) {
			applyLaunchArgsToWindow(ensureMainWindow, args)
		})
	}
	mygo.App.OnOpenURL(func(rawURL string) {
		action, ok := resolveDeepLink(rawURL)
		if !ok {
			obs.Default().Logger("shell").Warn("deep_link_ignored", slog.String("url", rawURL))
			return
		}
		if mainWin == nil || mainWin.IsDestroyed() {
			pendingDeepLinkMu.Lock()
			pendingDeepLinks = append(pendingDeepLinks, action)
			pendingDeepLinkMu.Unlock()
			return
		}
		dispatchDeepLinkToWindow(ensureMainWindow, action)
	})

	mygo.App.WhenReady(func() {
		initialRoute, initialQuick := resolveLaunchRoute(os.Args[1:])
		mainWin = openWindow(initialRoute)
		updatesSvc.attachWindowHooks(func() *mygo.Window { return mainWin })
		if os.Getenv("YUNSHU_DISABLE_AUTO_UPDATE_CHECK") != "1" {
			updatesSvc.startBackgroundChecks()
		}
		if runtime.GOOS == "windows" {
			if err := mygo.App.JumpList.SetTasks(windowsJumpListTasks()); err != nil {
				obs.Default().Logger("shell").Warn("jumplist_init_failed", slog.String("error", err.Error()))
			}
		}
		mainWin.OnReadyToShow(func() {
			if initialQuick {
				openLedgerActionInWindow(ensureMainWindow, "yunshu.openCreate", "yunshu:open-quick-entry")
			}
			pendingDeepLinkMu.Lock()
			queued := pendingDeepLinks
			pendingDeepLinks = nil
			pendingDeepLinkMu.Unlock()
			for _, action := range queued {
				dispatchDeepLinkToWindow(ensureMainWindow, action)
			}
		})
		if !isMobile {
			if _, err := setupTray(ensureMainWindow); err != nil {
				obs.Default().Logger("tray").Warn("tray_init_failed", slog.String("error", err.Error()))
			}
		}
		go func() {
			_, _ = shared.WidgetsRefreshSnapshot(context.Background())
		}()
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}

func windowsJumpListTasks() []mygo.JumpListTask {
	return []mygo.JumpListTask{
		{
			Title:       "快速记账",
			Description: "打开云枢并立即记录一笔账目",
			Args:        []string{"--quick-entry"},
		},
		{
			Title:       "周期与目标",
			Description: "查看周期订阅与储蓄目标",
			Args:        []string{"--open-route=recurring"},
		},
		{
			Title:       "Agent 与连接",
			Description: "管理本地 MCP / CLI 密钥与待审队列",
			Args:        []string{"--open-route=agents"},
		},
	}
}

func allowedShellRoute(slug string) string {
	switch strings.ToLower(strings.TrimSpace(slug)) {
	case "overview", "ledger", "recurring", "planning", "accounts", "agents", "settings":
		return strings.ToLower(strings.TrimSpace(slug))
	default:
		return ""
	}
}

func isMobilePlatform(goos string) bool {
	return goos == "ios" || goos == "android"
}

type deepLinkAction struct {
	HashRoute  string
	EventName  string
	StorageKey string
	Detail     map[string]string
}

func resolveDeepLink(rawURL string) (deepLinkAction, bool) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return deepLinkAction{}, false
	}
	u, err := url.Parse(trimmed)
	if err != nil || !strings.EqualFold(u.Scheme, "yunshu") {
		return deepLinkAction{}, false
	}
	target := strings.ToLower(strings.TrimSpace(u.Host))
	subPath := strings.ToLower(strings.Trim(strings.TrimSpace(u.Path), "/"))
	if target == "" {
		parts := strings.SplitN(subPath, "/", 2)
		target = parts[0]
		if len(parts) > 1 {
			subPath = parts[1]
		} else {
			subPath = ""
		}
	}
	q := u.Query()
	switch target {
	case "quick-add":
		detail := map[string]string{}
		for _, k := range []string{"direction", "category", "account", "amount", "amount_minor", "currency", "merchant", "note", "confirm", "date"} {
			if v := strings.TrimSpace(q.Get(k)); v != "" {
				detail[k] = v
			}
		}
		// 同时写入前端 MobileQuickEntryPrefill 驼峰键名，避免原生深链与前端契约失配。
		if v := detail["category"]; v != "" {
			detail["categoryId"] = v
		}
		if v := detail["account"]; v != "" {
			detail["accountId"] = v
		}
		if v := detail["amount"]; v != "" {
			detail["amountStr"] = v
		}
		return deepLinkAction{
			HashRoute:  "#/ledger",
			EventName:  "yunshu:open-mobile-quick-entry",
			StorageKey: "yunshu.pendingMobileQuickEntry",
			Detail:     detail,
		}, true
	case "overview", "today":
		return deepLinkAction{HashRoute: "#/overview"}, true
	case "ledger":
		route := "#/ledger"
		if st := strings.TrimSpace(q.Get("status")); st != "" {
			route = "#/ledger?status=" + url.QueryEscape(st)
		}
		return deepLinkAction{HashRoute: route}, true
	case "recurring", "subscriptions":
		route := "#/recurring"
		if id := strings.TrimSpace(q.Get("id")); id != "" {
			route = "#/recurring?id=" + url.QueryEscape(id)
		}
		return deepLinkAction{HashRoute: route}, true
	case "budgets", "planning":
		return deepLinkAction{HashRoute: "#/planning"}, true
	case "sync":
		switch subPath {
		case "conflicts":
			return deepLinkAction{
				HashRoute:  "#/settings?section=sync",
				EventName:  "yunshu:open-sync-conflicts",
				StorageKey: "yunshu.openSyncConflicts",
			}, true
		case "scan":
			return deepLinkAction{
				HashRoute: "#/settings?section=sync",
				EventName: "yunshu:open-sync-scan",
			}, true
		default:
			return deepLinkAction{HashRoute: "#/settings?section=sync"}, true
		}
	case "updates":
		return deepLinkAction{HashRoute: "#/settings?section=data"}, true
	case "pair":
		pairURI := strings.TrimSpace(q.Get("uri"))
		detail := map[string]string{}
		if pairURI != "" {
			detail["uri"] = pairURI
		}
		return deepLinkAction{
			HashRoute:  "#/settings?section=sync",
			EventName:  "yunshu:open-sync-pair",
			StorageKey: "yunshu.pendingSyncPair",
			Detail:     detail,
		}, true
	default:
		return deepLinkAction{}, false
	}
}

func buildDeepLinkScript(action deepLinkAction) string {
	routeJSON, _ := json.Marshal(action.HashRoute)
	if action.EventName == "" {
		return fmt.Sprintf("window.location.hash = %s;", routeJSON)
	}
	eventJSON, _ := json.Marshal(action.EventName)
	storageJSON, _ := json.Marshal(action.StorageKey)
	detail := action.Detail
	if detail == nil {
		detail = map[string]string{}
	}
	detailJSON, _ := json.Marshal(detail)
	return fmt.Sprintf(`(function(){
		var detail = %s;
		if (%s) {
			try { sessionStorage.setItem(%s, %s === 'yunshu.openSyncConflicts' ? '1' : JSON.stringify(detail)); } catch (_) {}
		}
		window.location.hash = %s;
		window.dispatchEvent(new CustomEvent(%s, { detail: detail }));
	})();`, detailJSON, storageJSON, storageJSON, storageJSON, routeJSON, eventJSON)
}

func dispatchDeepLinkToWindow(getWindow func() *mygo.Window, action deepLinkAction) {
	dispatchScriptToWindow(getWindow, buildDeepLinkScript(action))
}

func resolveLaunchRoute(args []string) (route string, quickEntry bool) {
	for i := 0; i < len(args); i++ {
		arg := strings.TrimSpace(args[i])
		switch {
		case arg == "--quick-entry":
			return "ledger", true
		case strings.HasPrefix(arg, "--open-route="):
			if r := allowedShellRoute(strings.TrimPrefix(arg, "--open-route=")); r != "" {
				route = r
			}
		case arg == "--open-route" && i+1 < len(args):
			i++
			if r := allowedShellRoute(args[i]); r != "" {
				route = r
			}
		}
	}
	return route, false
}

func applyLaunchArgsToWindow(getWindow func() *mygo.Window, args []string) {
	route, quickEntry := resolveLaunchRoute(args)
	if quickEntry {
		openLedgerActionInWindow(getWindow, "yunshu.openCreate", "yunshu:open-quick-entry")
		return
	}
	if route != "" {
		dispatchScriptToWindow(getWindow, "window.location.hash='#/"+route+"';")
		return
	}
	bringWindowToFront(getWindow)
}

func windowOptionsForPlatform(goos string) mygo.WindowOptions {
	opts := mygo.WindowOptions{
		Title:           "云枢",
		Width:           1360,
		Height:          860,
		MinWidth:        400,
		MinHeight:       560,
		BackgroundColor: "light-dark(#f6f5f1, #0b0d11)",
		TitleBarStyle:   mygo.TitleBarDefault,
		StateKey:        "main",
		URL:             "/",
	}
	if goos == "darwin" {
		opts.TitleBarStyle = mygo.TitleBarHiddenInset
		opts.TrafficLightPosition = &mygo.Point{X: 16, Y: 16}
	}
	return opts
}

// shellStore is the desktop.Runtime store for the web shell: the SQLite handle
// main binds with setAppStore. The web shell never opens a store lazily.
func shellStore() (*Store, error) {
	mu.RLock()
	defer mu.RUnlock()
	return appStore, nil
}

// AgentWriteService is the binding boundary for C-level writes. It validates
// the one-time confirmation token and optimistic revision before a domain
// commit is allowed to run.
type AgentWriteService struct{}

type ConfirmationRequest struct {
	ConfirmationToken string             `json:"confirmation_token"`
	ExpectedRevision  int                `json:"expected_revision"`
	Ticket            ConfirmationTicket `json:"ticket"`
}

type ConfirmationReceipt struct {
	Status    string `json:"status"`
	Revision  int    `json:"revision"`
	AuditID   string `json:"audit_id"`
	ReceiptID string `json:"receipt_id"`
}

func (AgentWriteService) ValidateConfirmation(req ConfirmationRequest) (ConfirmationReceipt, error) {
	if err := ValidateConfirmationTicket(req.Ticket, req.ConfirmationToken, req.ExpectedRevision, time.Now()); err != nil {
		return ConfirmationReceipt{}, err
	}
	return ConfirmationReceipt{Status: "accepted", Revision: req.ExpectedRevision + 1, AuditID: "aud_" + randomToken(12), ReceiptID: "rcpt_" + randomToken(12)}, nil
}

func (AgentWriteService) LedgerConfirm(req ConfirmationRequest) (ConfirmationReceipt, error) {
	return AgentWriteService{}.ValidateConfirmation(req)
}

func (AgentWriteService) SubscriptionsConfirmChange(req ConfirmationRequest) (ConfirmationReceipt, error) {
	return AgentWriteService{}.ValidateConfirmation(req)
}

// The small headless commands call the exact same methods as the bindings.
func runLedgerCommand(args []string) bool {
	var result any
	switch args[0] {
	case "import-csv":
		if len(args) != 2 {
			log.Fatal("usage: import-csv <file>")
		}
		importer := newImporter(appStore)
		preview, err := importer.PreviewCSV(args[1])
		if err != nil {
			log.Fatal(err)
		}
		result, err = importer.CommitImport(preview)
		if err != nil {
			log.Fatal(err)
		}
	case "today", "today-envelope":
		if len(args) == 2 {
			asOf, err := time.Parse(time.RFC3339, args[1])
			if err != nil {
				log.Fatal(err)
			}
			realClock = func() time.Time { return asOf }
		} else if len(args) != 1 {
			log.Fatal("usage: today [RFC3339 as_of]")
		}
		if args[0] == "today-envelope" {
			result = (envelopeLedger{}).Today()
		} else {
			var err error
			result, err = (Ledger{}).Today()
			if err != nil {
				log.Fatal(err)
			}
		}
	default:
		return false
	}
	if err := json.NewEncoder(os.Stdout).Encode(result); err != nil {
		log.Fatal(err)
	}
	return true
}
