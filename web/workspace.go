package main

import (
	"fmt"
	"log"
	"runtime"
	"sort"
	"time"
)

// logCall records every bound call the page makes, so `mygo dev` output shows the page really calls Go.
func logCall(method string) {
	mu.RLock()
	key := current
	mu.RUnlock()
	log.Printf("bound call %s (dataset=%s)", method, key)
}

// Workspace reports and switches the mock dataset the Go side serves.
type Workspace struct{}

// Info describes the current dataset and the runtime.
func (Workspace) Info() WorkspaceInfo {
	logCall("Workspace.Info")
	mu.RLock()
	key := current
	mu.RUnlock()
	d := datasets[key]
	list := []DatasetInfo{}
	for _, ds := range datasets {
		list = append(list, DatasetInfo{Key: ds.key, Label: ds.label, Description: ds.description, EntryCount: len(ds.entries)})
	}
	sort.Slice(list, func(a, b int) bool { return list[a].Key > list[b].Key })
	return WorkspaceInfo{Dataset: key, Datasets: list, AsOf: d.asOf.Format(time.RFC3339), Timezone: "Asia/Shanghai",
		GoVersion: runtime.Version(), Platform: runtime.GOOS + "/" + runtime.GOARCH}
}

// SetDataset switches between "real" and "demo".
func (w Workspace) SetDataset(key string) (WorkspaceInfo, error) {
	if _, ok := datasets[key]; !ok {
		return WorkspaceInfo{}, fmt.Errorf("unknown dataset %q", key)
	}
	mu.Lock()
	current = key
	mu.Unlock()
	logCall("Workspace.SetDataset")
	return w.Info(), nil
}
