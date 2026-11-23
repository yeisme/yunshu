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
	"yunshu/internal/store"
)

func main() {
	mygo.App.SetName(store.AppName)
	local, err := newLocalToday()
	if err != nil {
		log.Fatal(err)
	}
	defer local.close()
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
	traceWindow := os.Getenv("YUNSHU_NATIVE_WINDOW_LOG") == "1"
	provider := func() model.Envelope[model.TodayData] { return local.query(time.Now()) }
	shell := NewShell(provider)
	shell.traceWindow = traceWindow
	shell.ledger = local
	mygo.Bind(TodayService{Provider: provider})
	mygo.App.WhenReady(func() {
		shell.window = mygo.NewWindow(mygo.WindowOptions{
			Title: "云枢", Width: 1280, Height: 840, MinWidth: 900, MinHeight: 600, StateKey: "main", Content: ui.View(shell.view),
		})
		if traceWindow {
			shell.window.OnShow(func() {
				width, height := shell.window.Size()
				log.Printf("NATIVE_WINDOW_SHOWN id=%d title=%q size=%dx%d", shell.window.ID(), shell.window.Title(), width, height)
			})
		}
		shell.window.OnFocus(func() {
			if shell.Route().IsNative() {
				shell.refreshToday()
			}
		})
		shell.refreshToday()
		shell.host = pages.NewHost(shell.window)
		for _, route := range model.Routes {
			if !route.IsNative() {
				if err := shell.host.Ensure(route); err != nil {
					log.Printf("webview %s: %v", route, err)
				}
			}
		}
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
