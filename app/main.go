package main

import (
	"encoding/json"
	"log"
	"os"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"yunshu/app/model"
	"yunshu/app/pages"
	"yunshu/internal/desktop"
	"yunshu/internal/store"
)

func main() {
	mygo.App.SetName(store.AppName)
	desktop.InitLogging()
	defer desktop.CloseLogging()
	local, err := newLocalToday()
	if err != nil {
		log.Fatal(err)
	}
	defer local.close()
	setNativeWorkspace(local)
	if len(os.Args) > 1 && os.Args[1] == "today" {
		asOf := time.Now()
		if len(os.Args) == 3 {
			var err error
			asOf, err = time.Parse(time.RFC3339, os.Args[2])
			if err != nil {
				log.Fatal(err)
			}
		} else if len(os.Args) != 2 {
			log.Fatal("usage: today [RFC3339 as_of]")
		}
		result := (TodayService{Provider: func() model.Envelope[model.TodayData] { return local.query(asOf) }}).Today()
		if err := json.NewEncoder(os.Stdout).Encode(result); err != nil {
			log.Fatal(err)
		}
		return
	}
	sharedStore, err := ensureNativeStore()
	if err != nil {
		log.Fatal(err)
	}
	traceWindow := os.Getenv("YUNSHU_NATIVE_WINDOW_LOG") == "1"
	provider := func() model.Envelope[model.TodayData] { return local.query(time.Now()) }
	shell := NewShell()
	mygo.BindAs("TodayService", TodayService{Provider: provider})
	mygo.BindAs("Ledger", Ledger{})
	mygo.BindAs("Subscriptions", Subscriptions{})
	mygo.BindAs("Goals", Goals{})
	mygo.BindAs("Accounts", Accounts{})
	mygo.BindAs("Transfers", Transfers{})
	mygo.BindAs("Cashflow", Cashflow{})
	mygo.BindAs("Investments", Investments{})
	mygo.BindAs("QuickEntry", QuickEntry{})
	mygo.BindAs("Tags", Tags{})
	mygo.BindAs("Rules", Rules{})
	mygo.BindAs("Reimbursements", Reimbursements{})
	mygo.BindAs("FX", FX{})
	mygo.BindAs("Attachments", Attachments{})
	mygo.BindAs("Appearance", Appearance{})
	mygo.BindAs("AgentAuth", AgentAuth{})
	mygo.BindAs("Profiles", Profiles{})
	installProfileStoreSwitcher()
	mygo.BindAs("Budgets", Budgets{})
	mygo.BindAs("AnnualReview", AnnualReview{})
	mygo.BindAs("Ventures", Ventures{})
	mygo.BindAs("Tasks", Tasks{})
	mygo.BindAs("LedgerEnvelope", envelopeLedger{})
	mygo.BindAs("PlannerEnvelope", envelopePlanner{})
	mygo.BindAs("BalanceSheetEnvelope", envelopeBalanceSheet{})
	mygo.BindAs("WorkspaceEnvelope", envelopeWorkspace{})
	mygo.BindAs("Planner", Planner{})
	mygo.BindAs("BalanceSheet", BalanceSheet{})
	mygo.BindAs("Workspace", Workspace{})
	mygo.BindAs("Importer", newImporter(sharedStore))
	mygo.BindAs("AgentWriteService", AgentWriteService{})
	mygo.BindAs("Sync", Sync{})
	mygo.BindAs("SyncHub", SyncHub{})
	mygo.BindAs("SyncProxy", SyncProxy{})
	shared.MaybeAutoStartSyncHub()
	mygo.BindAs("Audit", Audit{})
	mygo.BindAs("Diagnostics", Diagnostics{})
	mygo.BindAs("Store", StoreService{})
	mygo.App.WhenReady(func() {
		shell.window = mygo.NewWindow(mygo.WindowOptions{
			Title:                "云枢",
			Width:                1280,
			Height:               840,
			MinWidth:             900,
			MinHeight:            600,
			TitleBarStyle:        mygo.TitleBarHiddenInset,
			TrafficLightPosition: &mygo.Point{X: 16, Y: 16},
			BackgroundColor:      "light-dark(#fcfbfa, #17171a)",
			StateKey:             "main",
			Content:              ui.View(shell.view),
		})
		shell.host = pages.NewHost(shell.window)
		if err := shell.host.Ensure(model.RouteToday); err != nil {
			log.Printf("webview %s: %v", model.RouteToday, err)
		}
		// NewWebView is attached after the first native frame can be built.
		// Invalidate so the shared webview is placed even when real-store setup
		// makes the first frame win the race.
		shell.window.Invalidate()
		if traceWindow {
			shell.window.OnShow(func() {
				width, height := shell.window.Size()
				log.Printf("NATIVE_WINDOW_SHOWN id=%d title=%q size=%dx%d", shell.window.ID(), shell.window.Title(), width, height)
			})
		}
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}

// shellStore is the desktop.Runtime store for the native shell: the SQLite
// handle shared with the native workspace, opened on first use.
func shellStore() (*Store, error) { return ensureNativeStore() }
