package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"

	"yunshu/app/pages"
	"yunshu/internal/model"
	"yunshu/internal/store"
)

// TestNativeAndWebShareDatabase invokes both executables, with no access to the
// real user profile. The headless commands use the production binding methods.
func TestNativeAndWebShareDatabase(t *testing.T) {
	// This test intentionally validates the persisted SQLite/real path. The
	// production default is demo, so both subprocesses must be explicit.
	t.Setenv(datasetEnv, "real")
	root := t.TempDir()
	web, native := testBinaryPath(root, "web"), testBinaryPath(root, "native")
	buildForDataset(t, "../web", web, "real")
	buildForTest(t, ".", native)

	home := filepath.Join(root, "profile")
	config := filepath.Join(home, ".config")
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", config)
	t.Setenv("APPDATA", config)
	t.Setenv("MYGO_GENERATE", "")
	const asOf = "2026-11-21T15:00:00+08:00"
	var empty model.Envelope[model.LedgerTodayPayload]
	runJSON(t, &empty, native, "today", asOf)
	if empty.State != model.StateEmpty || empty.Data == nil || empty.Data.Mtd.TotalMinor != nil || pages.EmptyMessage(empty) != "还没有账单" {
		t.Fatalf("native empty = %+v", empty)
	}
	oldName := mygo.App.Name()
	mygo.App.SetName(store.AppName)
	t.Cleanup(func() { mygo.App.SetName(oldName) })
	path, err := store.UserDBPath()
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(path, home+string(os.PathSeparator)) {
		t.Fatalf("test DB escaped profile: %s", path)
	}
	before, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("native empty: state=%s total_minor=null message=%q db=%s", empty.State, pages.EmptyMessage(empty), path)

	csv := filepath.Join(root, "fixture.csv")
	content := "date,amount,merchant,status\n2026-11-20,88.00,共享账本验收,confirmed\n2026-11-20,99.00,待确认账单,\n2026-11-20,-2.00,退款商户,confirmed\n"
	if err := os.WriteFile(csv, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	var imported store.ImportResult
	runJSON(t, &imported, web, "import-csv", csv)
	if imported.Imported != 3 || imported.Duplicates != 0 || len(imported.EntryIDs) != 3 {
		t.Fatalf("web import = %+v", imported)
	}
	after, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if !os.SameFile(before, after) {
		t.Fatal("web replaced rather than reused native SQLite file")
	}

	var bound model.TodayScreen
	var envelope model.Envelope[model.LedgerTodayPayload]
	runJSON(t, &bound, web, "today", asOf)
	runJSON(t, &envelope, native, "today", asOf)
	if envelope.State != model.StatePartial || envelope.Data == nil || envelope.Coverage.CoveredDays != 1 || len(envelope.Coverage.MissingRanges) != 3 {
		t.Fatalf("native should show partial coverage: %+v", envelope)
	}
	if envelope.AsOf != bound.Meta.AsOf || !reflect.DeepEqual(envelope.Refs, bound.Meta.SourceRefs) {
		t.Fatalf("snapshot context mismatch: native=%+v web=%+v", envelope, bound.Meta)
	}
	// The legacy payload still carries budget, source coverage and the old
	// pending row shape; the shared financial facts must remain compatible.
	legacy := model.TodayPayloadFromLegacy(bound.Data)
	if !reflect.DeepEqual(legacy.Mtd, envelope.Data.Mtd) || legacy.Pending.Count != envelope.Data.Pending.Count ||
		!reflect.DeepEqual(legacy.Daily, envelope.Data.Daily) || !reflect.DeepEqual(legacy.RecentEntries, envelope.Data.RecentEntries) {
		t.Fatal("legacy financial facts diverged from the shared Today contract")
	}
	data := envelope.Data
	if data.Mtd.TotalMinor == nil || *data.Mtd.TotalMinor != 8600 || data.Pending.Count != 1 || len(data.RecentEntries) != 3 {
		t.Fatalf("unexpected aggregation: %+v", data)
	}
	var found bool
	for _, row := range data.RecentEntries {
		if row.EntryID == imported.EntryIDs[0] && row.MerchantName != nil && *row.MerchantName == "共享账本验收" && row.AmountMinor == 8800 {
			found = true
		}
	}
	if !found {
		t.Fatal("same imported entry not found in native today")
	}
	t.Logf("web import: imported=%d duplicates=%d first_entry_id=%s", imported.Imported, imported.Duplicates, imported.EntryIDs[0])
	t.Logf("native: state=%s total_minor=%d pending=%d covered_days=%d missing_ranges=%d merchant=%q", envelope.State, *data.Mtd.TotalMinor, data.Pending.Count, envelope.Coverage.CoveredDays, len(envelope.Coverage.MissingRanges), "共享账本验收")
	t.Log("LEGACY_SHARED_FILE_OK mtd pending_count daily recent as_of refs")

	// A corrupt DB must produce a fresh error, not the last successful result.
	if err := os.WriteFile(path, []byte("not sqlite"), 0600); err != nil {
		t.Fatal(err)
	}
	envelope = model.Envelope[model.LedgerTodayPayload]{}
	runJSON(t, &envelope, native, "today", asOf)
	if envelope.State != model.StateError || envelope.Data != nil || envelope.Error == nil || envelope.Error.Code != "YUNSHU_STORAGE_UNAVAILABLE" || envelope.Error.Retryable || pages.ModeFor(envelope) != pages.RenderError {
		t.Fatalf("native corrupt DB=%+v", envelope)
	}
	t.Logf("native error: state=%s data=null code=%s message=%q", envelope.State, envelope.Error.Code, pages.EmptyMessage(envelope))
}

func TestAppProfileStoreSwitcherSwitchesAndClosesPriorStore(t *testing.T) {
	root := t.TempDir()
	home := filepath.Join(root, "home")
	config := filepath.Join(home, ".config")
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", config)
	t.Setenv("APPDATA", config)
	t.Setenv("MYGO_GENERATE", "")

	oldName := mygo.App.Name()
	mygo.App.SetName(store.AppName)
	t.Cleanup(func() { mygo.App.SetName(oldName) })

	mu.Lock()
	oldStore := appStore
	oldLocal := nativeLocal
	oldDataset := current
	mu.Unlock()
	t.Cleanup(func() {
		shared.SetProfileStoreSwitcher(nil)
		mu.Lock()
		cur := appStore
		appStore = oldStore
		nativeLocal = oldLocal
		current = oldDataset
		mu.Unlock()
		if cur != nil && cur != oldStore {
			_ = cur.Close()
		}
	})

	defaultDBPath, err := store.UserDBPath()
	if err != nil {
		t.Fatalf("UserDBPath: %v", err)
	}
	if !strings.HasPrefix(defaultDBPath, home+string(os.PathSeparator)) {
		t.Fatalf("test DB escaped temp HOME: %s", defaultDBPath)
	}

	s1, err := OpenStore(defaultDBPath)
	if err != nil {
		t.Fatalf("OpenStore(default): %v", err)
	}
	local := &localToday{db: s1, dataset: "real", prefPath: s1.Path()}
	setNativeWorkspace(local)
	setAppStore(s1)
	installProfileStoreSwitcher()

	boundBefore, err := shellStore()
	if err != nil || boundBefore != s1 {
		t.Fatalf("shellStore before switch = %v, err=%v; want %v", boundBefore, err, s1)
	}

	p2, err := (Profiles{}).CreateProfile("家庭副账本", "")
	if err != nil {
		t.Fatalf("CreateProfile: %v", err)
	}
	if p2.DBPath == "" || p2.DBPath == s1.Path() {
		t.Fatalf("unexpected second profile DBPath: %q", p2.DBPath)
	}

	switched, err := (Profiles{}).SwitchProfile(p2.ProfileID)
	if err != nil {
		t.Fatalf("SwitchProfile: %v", err)
	}
	if switched.ProfileID != p2.ProfileID || switched.DBPath != p2.DBPath {
		t.Fatalf("SwitchProfile returned %+v, want %+v", switched, p2)
	}

	boundAfter, err := shellStore()
	if err != nil {
		t.Fatalf("shellStore after switch: %v", err)
	}
	if boundAfter == nil || boundAfter == s1 || boundAfter.Path() != p2.DBPath {
		t.Fatalf("shellStore after switch = %v (path=%q), want distinct store at %q", boundAfter, boundAfter.Path(), p2.DBPath)
	}
	local.mu.Lock()
	localDB := local.db
	local.mu.Unlock()
	if localDB != boundAfter {
		t.Fatalf("nativeLocal.db = %v, want %v", localDB, boundAfter)
	}

	// Prior store handle must have been closed cleanly.
	if _, err := s1.CountEntries(); err == nil {
		t.Fatal("expected prior store s1 to be closed after profile switch")
	}
	// New store handle must be open and usable.
	if _, err := boundAfter.CountEntries(); err != nil {
		t.Fatalf("new store CountEntries failed: %v", err)
	}

	// Switching to a missing profile fails without dropping the active store.
	if _, err := (Profiles{}).SwitchProfile("prf_nonexistent"); err == nil {
		t.Fatal("expected SwitchProfile for nonexistent profile to fail")
	}
	stillBound, err := shellStore()
	if err != nil || stillBound != boundAfter {
		t.Fatalf("failed switch altered active store: got %v (err=%v), want %v", stillBound, err, boundAfter)
	}
}

func testBinaryPath(dir, name string) string {
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	return filepath.Join(dir, name)
}

func buildForTest(t *testing.T, dir, output string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "go", "build", "-o", output, ".")
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "CGO_ENABLED=0")
	if raw, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build %s: %v\n%s", dir, err, raw)
	}
}

func runJSON(t *testing.T, dst any, binary string, args ...string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, binary, args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	raw, err := cmd.Output()
	if err != nil {
		t.Fatalf("%s %v: %v\n%s", binary, args, err, &stderr)
	}
	if err := json.Unmarshal(raw, dst); err != nil {
		t.Fatalf("decode %s %v: %v\n%s", binary, args, err, raw)
	}
}

func jsonObject(t *testing.T, v any) map[string]any {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var fields map[string]any
	if err := decoder.Decode(&fields); err != nil {
		t.Fatal(fmt.Errorf("decode payload: %w", err))
	}
	return fields
}
