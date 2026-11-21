package main

import (
	"log"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"yunshu/app/model"
	"yunshu/app/pages"
)

func main() {
	shell := NewShell(nil)
	mygo.Bind(TodayService{})
	mygo.App.WhenReady(func() {
		shell.window = mygo.NewWindow(mygo.WindowOptions{
			Title: "云枢", Width: 1280, Height: 840, MinWidth: 900, MinHeight: 600, StateKey: "main", Content: ui.View(shell.view),
		})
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
