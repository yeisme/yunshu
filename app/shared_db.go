package main

import "errors"

// switchProfileStore opens dbPath, updates the shared native SQLite handle (and
// nativeLocal when active), and closes the previous store if distinct. On open
// failure, the existing store remains bound and open.
func switchProfileStore(dbPath string) (*Store, error) {
	next, err := OpenStore(dbPath)
	if err != nil {
		return nil, err
	}

	mu.RLock()
	local := nativeLocal
	mu.RUnlock()

	if local != nil {
		local.mu.Lock()
		if local.done {
			local.mu.Unlock()
			_ = next.Close()
			return nil, errors.New("local ledger is closed")
		}
		oldLocalDB := local.db
		local.db = next

		mu.Lock()
		oldAppStore := appStore
		appStore = next
		mu.Unlock()

		local.mu.Unlock()

		if oldAppStore != nil && oldAppStore != next {
			_ = oldAppStore.Close()
		}
		if oldLocalDB != nil && oldLocalDB != oldAppStore && oldLocalDB != next {
			_ = oldLocalDB.Close()
		}
		return next, nil
	}

	mu.Lock()
	old := appStore
	appStore = next
	mu.Unlock()

	if old != nil && old != next {
		_ = old.Close()
	}
	return next, nil
}

func installProfileStoreSwitcher() {
	shared.SetProfileStoreSwitcher(switchProfileStore)
}
