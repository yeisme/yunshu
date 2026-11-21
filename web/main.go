package main

import (
	"log"
	"os"

	"github.com/egoist/mygo"
)

// 云枢 desktop app. Every exported method of the bound services below is callable from the page:
// `mygo generate` turns them into typed TypeScript functions in src/mygo.ts.
//
//	Ledger       口径服务：本月支出、同期对比、日/周/月汇总、分类构成、待确认、流水（spec/aggregation.md）
//	Planner      目标倒推：目标列表与可行性、滑块试算 Simulate（design/plan-v10-goals.md §4–§5）
//	BalanceSheet 资产负债：估值、负债、净值曲线、四个健康指标（plan-v10 §6）
//	Workspace    持久化真实账本 / 演示数据
//	Importer     CSV 预览与一次决定式提交
func main() {
	mygo.App.SetName("Yunshu")
	// Binding generation must not open or mutate a user's database.
	if os.Getenv("MYGO_GENERATE") == "" {
		store, err := OpenStore("")
		if err != nil {
			log.Fatal(err)
		}
		defer store.Close()
		setAppStore(store)
		for _, arg := range os.Args[1:] {
			if arg == "--seed-demo" {
				if n, err := store.CountEntries(); err != nil {
					log.Fatal(err)
				} else if n == 0 {
					if err := store.Seed(buildReal()); err != nil {
						log.Fatal(err)
					}
				}
			}
		}
	}
	if len(os.Args) == 3 && os.Args[1] == "snapshot" {
		if err := writeSnapshot(os.Args[2]); err != nil {
			log.Fatal(err)
		}
		return
	}
	mygo.Bind(Ledger{})
	mygo.Bind(Planner{})
	mygo.Bind(BalanceSheet{})
	mygo.Bind(Workspace{})
	mygo.Bind(&Importer{store: appStore})

	mygo.App.WhenReady(func() {
		mygo.NewWindow(mygo.WindowOptions{
			Title:           "云枢",
			Width:           1280,
			Height:          840,
			MinWidth:        400,
			MinHeight:       560,
			BackgroundColor: "light-dark(#ffffff, #252525)", // --background in src/style.css
			// Opens where the user left it last time.
			StateKey: "main",
			// The frontend: devUrl during `mygo dev`, frontendDist embedded by `mygo build` otherwise.
			URL: "/",
		})
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
