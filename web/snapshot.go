package main

import (
	"encoding/json"
	"os"

	"yunshu/internal/planning"
)

// writeSnapshot records real responses of the bound services so the page can be previewed in a plain
// browser (bun run dev:web, screenshots) where no MyGo window injects the Go bridge. Inside the app
// every call goes to Go; the recording is only the browser fallback. Run: go run . snapshot <file>
func writeSnapshot(path string) error {
	out := map[string]any{}
	for _, key := range []string{"real", "demo"} {
		if _, err := (Workspace{}).SetDataset(key); err != nil {
			return err
		}
		today, err := (Ledger{}).Today()
		if err != nil {
			return err
		}
		entries, err := (Ledger{}).Entries("", "", "all", 60)
		if err != nil {
			return err
		}
		info, err := (Workspace{}).Info()
		if err != nil {
			return err
		}
		out[key] = map[string]any{
			"Workspace.Info": info,
			"Ledger.Today":   today,
			"Ledger.Entries": entries,
		}
	}
	_, _ = (Workspace{}).SetDataset("real")
	goals, err := Planner{}.Goals()
	if err != nil {
		return err
	}
	sheet, err := BalanceSheet{}.Snapshot()
	if err != nil {
		return err
	}
	sims := map[string]map[int64]planning.SimulateResult{}
	for _, g := range goals.Goals {
		sims[g.GoalID] = map[int64]planning.SimulateResult{}
		top := g.RequiredMonthly.PmtMinor * 2
		if top < 2*g.Pace.VMinor {
			top = 2 * g.Pace.VMinor
		}
		for pace := int64(0); pace <= top+50000; pace += 50000 {
			r, _ := Planner{}.Simulate(g.GoalID, pace, 0)
			sims[g.GoalID][pace] = r
		}
	}
	out["Planner.Goals"] = goals
	out["BalanceSheet.Snapshot"] = sheet
	out["Planner.Simulate"] = sims
	b, err := json.Marshal(out)
	if err != nil {
		return err
	}
	return os.WriteFile(path, b, 0o644)
}
