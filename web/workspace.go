package main

import (
	"fmt"
	"log"
	"runtime"
	"time"
)

func logCall(method string) {
	mu.RLock()
	key := current
	mu.RUnlock()
	log.Printf("bound call %s (dataset=%s)", method, key)
}

// Workspace switches between persisted real data and the isolated, generated demo.
type Workspace struct{}

func (Workspace) Info() (WorkspaceInfo, error) {
	d, err := active()
	if err != nil {
		return WorkspaceInfo{}, err
	}
	mu.RLock()
	s := appStore
	demo := datasets["demo"]
	mu.RUnlock()
	n := 0
	if s != nil {
		n, err = s.CountEntries()
		if err != nil {
			return WorkspaceInfo{}, err
		}
	}
	return WorkspaceInfo{Dataset: d.key, Datasets: []DatasetInfo{{Key: "real", Label: "真实数据", Description: "SQLite 本地账本", EntryCount: n}, {Key: "demo", Label: demo.label, Description: demo.description, EntryCount: len(demo.entries)}}, AsOf: d.asOf.Format(time.RFC3339), Timezone: "Asia/Shanghai", GoVersion: runtime.Version(), Platform: runtime.GOOS + "/" + runtime.GOARCH}, nil
}
func (w Workspace) SetDataset(key string) (WorkspaceInfo, error) {
	if key != "real" && key != "demo" {
		return WorkspaceInfo{}, fmt.Errorf("unknown dataset %q", key)
	}
	mu.RLock()
	s := appStore
	mu.RUnlock()
	if key == "real" {
		if s == nil {
			return WorkspaceInfo{}, fmt.Errorf("SQLite store is not ready")
		}
		if _, err := s.Dataset(s.now()); err != nil {
			return WorkspaceInfo{}, err
		}
	}
	mu.Lock()
	current = key
	mu.Unlock()
	return w.Info()
}
