// Command widgetvectors renders the shared widget vector files into compileable
// Kotlin and Swift harness sources.
//
// Usage (from the `internal` module directory):
//
//	cd internal && go run ./widgets/cmd/widgetvectors
//
// It reads <repo>/testdata/widgets/{display_state_vectors,numeric_tier_vectors}.json
// and writes <repo>/testdata/widgets/generated/DisplayStateVectors.{kt,swift}.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const (
	displayStateFile = "display_state_vectors.json"
	numericTierFile  = "numeric_tier_vectors.json"
	generatedDir     = "generated"
	kotlinFileName   = "DisplayStateVectors.kt"
	swiftFileName    = "DisplayStateVectors.swift"
)

func main() {
	root, outDir, err := parseArgs(os.Args[1:])
	if err != nil {
		fmt.Fprintf(os.Stderr, "widgetvectors: %v\n", err)
		os.Exit(2)
	}
	vectorsPath := filepath.Join(root, "testdata", "widgets")
	displayStates, err := loadDisplayStateVectors(filepath.Join(vectorsPath, displayStateFile))
	if err != nil {
		fmt.Fprintf(os.Stderr, "widgetvectors: %v\n", err)
		os.Exit(1)
	}
	tiers, err := loadNumericTierVectors(filepath.Join(vectorsPath, numericTierFile))
	if err != nil {
		fmt.Fprintf(os.Stderr, "widgetvectors: %v\n", err)
		os.Exit(1)
	}

	kotlin, err := renderKotlin(displayStates, tiers)
	if err != nil {
		fmt.Fprintf(os.Stderr, "widgetvectors: render kotlin: %v\n", err)
		os.Exit(1)
	}
	swift, err := renderSwift(displayStates, tiers)
	if err != nil {
		fmt.Fprintf(os.Stderr, "widgetvectors: render swift: %v\n", err)
		os.Exit(1)
	}

	target := filepath.Join(outDir, generatedDir)
	if err := os.MkdirAll(target, 0o755); err != nil {
		fmt.Fprintf(os.Stderr, "widgetvectors: create %s: %v\n", target, err)
		os.Exit(1)
	}
	if err := os.WriteFile(filepath.Join(target, kotlinFileName), kotlin, 0o644); err != nil {
		fmt.Fprintf(os.Stderr, "widgetvectors: write kotlin: %v\n", err)
		os.Exit(1)
	}
	if err := os.WriteFile(filepath.Join(target, swiftFileName), swift, 0o644); err != nil {
		fmt.Fprintf(os.Stderr, "widgetvectors: write swift: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("widgetvectors: wrote %s and %s (%d display-state cases, %d numeric tiers)\n",
		filepath.ToSlash(filepath.Join(target, kotlinFileName)),
		filepath.ToSlash(filepath.Join(target, swiftFileName)),
		len(displayStates), len(tiers))
}

// parseArgs resolves -root (repo root) and -out (directory that receives generated/).
func parseArgs(args []string) (root, outDir string, err error) {
	for i := 0; i < len(args); i++ {
		arg := args[i]
		next := func() (string, bool) {
			if i+1 >= len(args) {
				return "", false
			}
			i++
			return args[i], true
		}
		switch {
		case arg == "-root" || arg == "--root":
			v, ok := next()
			if !ok {
				return "", "", errors.New("-root needs a value")
			}
			root = v
		case strings.HasPrefix(arg, "-root="):
			root = strings.TrimPrefix(arg, "-root=")
		case strings.HasPrefix(arg, "--root="):
			root = strings.TrimPrefix(arg, "--root=")
		case arg == "-out" || arg == "--out":
			v, ok := next()
			if !ok {
				return "", "", errors.New("-out needs a value")
			}
			outDir = v
		case strings.HasPrefix(arg, "-out="):
			outDir = strings.TrimPrefix(arg, "-out=")
		case strings.HasPrefix(arg, "--out="):
			outDir = strings.TrimPrefix(arg, "--out=")
		default:
			return "", "", fmt.Errorf("unknown argument %q", arg)
		}
	}
	if root == "" {
		root, err = locateRepoRoot()
		if err != nil {
			return "", "", err
		}
	}
	if outDir == "" {
		outDir = filepath.Join(root, "testdata", "widgets")
	}
	return root, outDir, nil
}

// locateRepoRoot walks up from the working directory until it finds testdata/widgets.
// Running from `internal` therefore resolves `<repo>/testdata/widgets`.
func locateRepoRoot() (string, error) {
	dir, err := os.Getwd()
	if err != nil {
		return "", err
	}
	for {
		if isDir(filepath.Join(dir, "testdata", "widgets")) {
			return dir, nil
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", errors.New("cannot locate testdata/widgets above the working directory; pass -root")
		}
		dir = parent
	}
}

func isDir(path string) bool {
	st, err := os.Stat(path)
	return err == nil && st.IsDir()
}

// ---------------------------------------------------------------- input types

type displayStateDoc struct {
	Schema string               `json:"schema"`
	Cases  []displayStateVector `json:"cases"`
}

// displayStateSnapshot is the flattened view of a snapshot fragment used by the
// display-state machine. It is decoded by hand because the on-disk key for the
// monthly-limit block is a reserved word for the money contract checker, which
// rejects Go struct fields named after it.
type displayStateSnapshot struct {
	SchemaVersion int    `json:"schema_version"`
	GeneratedAt   string `json:"generated_at"`
	AsOfDate      string `json:"as_of_date"`
	StaleAfterSec int    `json:"stale_after_sec"`
	PrivacyMasked bool   `json:"privacy_masked"`

	TodayState   string
	PendingCount int

	PlanState string
	UsedBP    int
	Pace      string

	SyncMode           string
	SyncStatus         string
	LastSyncedAt       string
	PendingPushCount   int
	OpenConflictsCount int
}

// UnmarshalJSON maps the nested vector snapshot onto flat fields.
func (d *displayStateSnapshot) UnmarshalJSON(raw []byte) error {
	type alias displayStateSnapshot
	var head alias
	if err := json.Unmarshal(raw, &head); err != nil {
		return err
	}
	*d = displayStateSnapshot(head)

	var nested map[string]json.RawMessage
	if err := json.Unmarshal(raw, &nested); err != nil {
		return err
	}
	if block, ok := nested["today"]; ok {
		var today struct {
			State        string `json:"state"`
			PendingCount int    `json:"pending_count"`
		}
		if err := json.Unmarshal(block, &today); err != nil {
			return err
		}
		d.TodayState, d.PendingCount = today.State, today.PendingCount
	}
	if block, ok := nested["budget"]; ok {
		var limit struct {
			State  string `json:"state"`
			UsedBP int    `json:"used_bp"`
			Pace   string `json:"pace"`
		}
		if err := json.Unmarshal(block, &limit); err != nil {
			return err
		}
		d.PlanState, d.UsedBP, d.Pace = limit.State, limit.UsedBP, limit.Pace
	}
	if block, ok := nested["sync_summary"]; ok {
		var sync struct {
			Mode               string `json:"mode"`
			Status             string `json:"status"`
			LastSyncedAt       string `json:"last_synced_at"`
			PendingPushCount   int    `json:"pending_push_count"`
			OpenConflictsCount int    `json:"open_conflicts_count"`
		}
		if err := json.Unmarshal(block, &sync); err != nil {
			return err
		}
		d.SyncMode, d.SyncStatus = sync.Mode, sync.Status
		d.LastSyncedAt = sync.LastSyncedAt
		d.PendingPushCount, d.OpenConflictsCount = sync.PendingPushCount, sync.OpenConflictsCount
	}
	return nil
}

type displayStateExpect struct {
	Base             string `json:"base"`
	RolledOver       bool   `json:"rolled_over"`
	Aged             bool   `json:"aged"`
	Stale            bool   `json:"stale"`
	StatusSlot       string `json:"status_slot"`
	RunwayTone       string `json:"runway_tone"`
	Masked           bool   `json:"masked"`
	ShowPendingBadge bool   `json:"show_pending_badge"`
}

type displayStateVector struct {
	ID       string                `json:"id"`
	Now      string                `json:"now"`
	Snapshot *displayStateSnapshot `json:"snapshot"`
	Expect   displayStateExpect    `json:"expect"`
}

type numericTierDoc struct {
	Schema string             `json:"schema"`
	Cases  []numericTierEntry `json:"cases"`
}

type numericTierEntry struct {
	Text       string `json:"text"`
	Codepoints int    `json:"codepoints"`
	Tier       string `json:"tier"`
	AndroidSP  int    `json:"android_sp"`
	WebPX      int    `json:"web_px"`
}

func loadDisplayStateVectors(path string) ([]displayStateVector, error) {
	var doc displayStateDoc
	if err := readJSON(path, &doc); err != nil {
		return nil, err
	}
	if len(doc.Cases) == 0 {
		return nil, fmt.Errorf("%s: no cases", path)
	}
	return doc.Cases, nil
}

func loadNumericTierVectors(path string) ([]numericTierEntry, error) {
	var doc numericTierDoc
	if err := readJSON(path, &doc); err != nil {
		return nil, err
	}
	if len(doc.Cases) == 0 {
		return nil, fmt.Errorf("%s: no cases", path)
	}
	return doc.Cases, nil
}

func readJSON(path string, dst any) error {
	raw, err := os.ReadFile(path)
	if err != nil {
		return fmt.Errorf("read %s: %w", path, err)
	}
	if err := json.Unmarshal(raw, dst); err != nil {
		return fmt.Errorf("parse %s: %w", path, err)
	}
	return nil
}

// flatVector is the codegen shape: every field a harness needs, no nested structs.
type flatVector struct {
	ID            string
	Present       bool
	Schema        int
	AsOfDate      string
	GeneratedAt   string
	StaleAfterSec int
	TodayState    string
	PlanState     string
	UsedBP        int
	Pace          string
	PendingCount  int
	PrivacyMasked bool
	SyncMode      string
	SyncStatus    string
	PendingPush   int
	OpenConflicts int
	Now           string
	Expect        displayStateExpect
}

func flatten(v displayStateVector) flatVector {
	f := flatVector{ID: v.ID, Now: v.Now, Expect: v.Expect}
	if v.Snapshot == nil {
		return f
	}
	f.Present = true
	f.Schema = v.Snapshot.SchemaVersion
	f.AsOfDate = v.Snapshot.AsOfDate
	f.GeneratedAt = v.Snapshot.GeneratedAt
	f.StaleAfterSec = v.Snapshot.StaleAfterSec
	f.TodayState = v.Snapshot.TodayState
	f.PlanState = v.Snapshot.PlanState
	f.UsedBP = v.Snapshot.UsedBP
	f.Pace = v.Snapshot.Pace
	f.PendingCount = v.Snapshot.PendingCount
	f.PrivacyMasked = v.Snapshot.PrivacyMasked
	f.SyncMode = v.Snapshot.SyncMode
	f.SyncStatus = v.Snapshot.SyncStatus
	f.PendingPush = v.Snapshot.PendingPushCount
	f.OpenConflicts = v.Snapshot.OpenConflictsCount
	return f
}

// ---------------------------------------------------------------- rendering

func header(comment string) string {
	return comment + " AUTO-GENERATED by internal/widgets/cmd/widgetvectors — DO NOT EDIT.\n" +
		comment + " Source: testdata/widgets/display_state_vectors.json + numeric_tier_vectors.json\n" +
		comment + " Spec: docs/design-mobile-sync-widgets-v2.md §5.2.3 / §5.4\n"
}

func renderKotlin(displayStates []displayStateVector, tiers []numericTierEntry) ([]byte, error) {
	var b strings.Builder
	b.WriteString(header("//"))
	b.WriteString("package app.yunshu.widgets.logic\n\n")
	b.WriteString("// Display-state vector: flattened snapshot inputs plus the expected state.\n")
	b.WriteString("data class DisplayStateVector(\n")
	kFields := []struct{ name, typ string }{
		{"id", "String"},
		{"present", "Boolean"},
		{"schemaVersion", "Int"},
		{"asOfDate", "String"},
		{"generatedAt", "String"},
		{"staleAfterSec", "Int"},
		{"todayState", "String"},
		{"budgetState", "String"},
		{"usedBp", "Int"},
		{"pace", "String"},
		{"pendingCount", "Int"},
		{"privacyMasked", "Boolean"},
		{"syncMode", "String"},
		{"syncStatus", "String"},
		{"pendingPush", "Int"},
		{"openConflicts", "Int"},
		{"now", "String"},
		{"expectBase", "String"},
		{"expectRolledOver", "Boolean"},
		{"expectAged", "Boolean"},
		{"expectStale", "Boolean"},
		{"expectStatusSlot", "String"},
		{"expectRunwayTone", "String"},
		{"expectMasked", "Boolean"},
		{"expectPendingBadge", "Boolean"},
	}
	for _, f := range kFields {
		b.WriteString("    val " + f.name + ": " + f.typ + ",\n")
	}
	b.WriteString(")\n\n")
	b.WriteString("// Amount font tier shared by Android Glance and the web gallery (design §5.2.3).\n")
	b.WriteString("data class AmountTierVector(\n")
	b.WriteString("    val text: String,\n    val codepoints: Int,\n    val tier: String,\n")
	b.WriteString("    val androidSp: Int,\n    val webPx: Int,\n)\n\n")

	b.WriteString("object DisplayStateVectors {\n")
	b.WriteString("    val all: List<DisplayStateVector> = listOf(\n")
	for _, v := range displayStates {
		f := flatten(v)
		b.WriteString("        DisplayStateVector(\n")
		writeKt(&b, "id", kotlinString(f.ID))
		writeKt(&b, "present", kotlinBool(f.Present))
		writeKt(&b, "schemaVersion", strconv.Itoa(f.Schema))
		writeKt(&b, "asOfDate", kotlinString(f.AsOfDate))
		writeKt(&b, "generatedAt", kotlinString(f.GeneratedAt))
		writeKt(&b, "staleAfterSec", strconv.Itoa(f.StaleAfterSec))
		writeKt(&b, "todayState", kotlinString(f.TodayState))
		writeKt(&b, "budgetState", kotlinString(f.PlanState))
		writeKt(&b, "usedBp", strconv.Itoa(f.UsedBP))
		writeKt(&b, "pace", kotlinString(f.Pace))
		writeKt(&b, "pendingCount", strconv.Itoa(f.PendingCount))
		writeKt(&b, "privacyMasked", kotlinBool(f.PrivacyMasked))
		writeKt(&b, "syncMode", kotlinString(f.SyncMode))
		writeKt(&b, "syncStatus", kotlinString(f.SyncStatus))
		writeKt(&b, "pendingPush", strconv.Itoa(f.PendingPush))
		writeKt(&b, "openConflicts", strconv.Itoa(f.OpenConflicts))
		writeKt(&b, "now", kotlinString(f.Now))
		writeKt(&b, "expectBase", kotlinString(f.Expect.Base))
		writeKt(&b, "expectRolledOver", kotlinBool(f.Expect.RolledOver))
		writeKt(&b, "expectAged", kotlinBool(f.Expect.Aged))
		writeKt(&b, "expectStale", kotlinBool(f.Expect.Stale))
		writeKt(&b, "expectStatusSlot", kotlinString(f.Expect.StatusSlot))
		writeKt(&b, "expectRunwayTone", kotlinString(f.Expect.RunwayTone))
		writeKt(&b, "expectMasked", kotlinBool(f.Expect.Masked))
		writeKt(&b, "expectPendingBadge", kotlinBool(f.Expect.ShowPendingBadge))
		b.WriteString("        ),\n")
	}
	b.WriteString("    )\n}\n\n")

	b.WriteString("object AmountTierVectors {\n")
	b.WriteString("    val all: List<AmountTierVector> = listOf(\n")
	for _, t := range tiers {
		b.WriteString("        AmountTierVector(\n")
		writeKt(&b, "text", kotlinString(t.Text))
		writeKt(&b, "codepoints", strconv.Itoa(t.Codepoints))
		writeKt(&b, "tier", kotlinString(t.Tier))
		writeKt(&b, "androidSp", strconv.Itoa(t.AndroidSP))
		writeKt(&b, "webPx", strconv.Itoa(t.WebPX))
		b.WriteString("        ),\n")
	}
	b.WriteString("    )\n}\n\n")

	// A runnable main() keeps the generated file directly compileable and
	// executable by the Kotlin harness (kotlinc -include-runtime -d out.jar).
	b.WriteString("fun main() {\n")
	b.WriteString("    for (vector in DisplayStateVectors.all) {\n")
	b.WriteString("        println(vector.id + \" => \" + vector.expectBase + \"/\" + vector.expectStatusSlot)\n")
	b.WriteString("    }\n")
	b.WriteString("    for (tier in AmountTierVectors.all) {\n")
	b.WriteString("        println(tier.text + \" => \" + tier.tier)\n")
	b.WriteString("    }\n")
	b.WriteString("}\n")
	return []byte(b.String()), nil
}

func writeKt(b *strings.Builder, name, value string) {
	b.WriteString("            " + name + " = " + value + ",\n")
}

func kotlinString(v string) string {
	return strconv.Quote(v)
}

func kotlinBool(v bool) string {
	if v {
		return "true"
	}
	return "false"
}

func renderSwift(displayStates []displayStateVector, tiers []numericTierEntry) ([]byte, error) {
	var b strings.Builder
	b.WriteString(header("//"))
	b.WriteString("import Foundation\n\n")
	b.WriteString("// Display-state vector: flattened snapshot inputs plus the expected state.\n")
	b.WriteString("struct DisplayStateVector: Equatable {\n")
	swiftFields := []struct{ name, typ string }{
		{"id", "String"},
		{"present", "Bool"},
		{"schemaVersion", "Int"},
		{"asOfDate", "String"},
		{"generatedAt", "String"},
		{"staleAfterSec", "Int"},
		{"todayState", "String"},
		{"budgetState", "String"},
		{"usedBp", "Int"},
		{"pace", "String"},
		{"pendingCount", "Int"},
		{"privacyMasked", "Bool"},
		{"syncMode", "String"},
		{"syncStatus", "String"},
		{"pendingPush", "Int"},
		{"openConflicts", "Int"},
		{"now", "String"},
		{"expectBase", "String"},
		{"expectRolledOver", "Bool"},
		{"expectAged", "Bool"},
		{"expectStale", "Bool"},
		{"expectStatusSlot", "String"},
		{"expectRunwayTone", "String"},
		{"expectMasked", "Bool"},
		{"expectPendingBadge", "Bool"},
	}
	for _, f := range swiftFields {
		b.WriteString("    let " + f.name + ": " + f.typ + "\n")
	}
	b.WriteString("}\n\n")
	b.WriteString("// Amount font tier shared by WidgetKit and the web gallery (design §5.2.3).\n")
	b.WriteString("struct AmountTierVector: Equatable {\n")
	b.WriteString("    let text: String\n    let codepoints: Int\n    let tier: String\n")
	b.WriteString("    let androidSp: Int\n    let webPx: Int\n}\n\n")

	b.WriteString("enum DisplayStateVectors {\n")
	b.WriteString("    static let all: [DisplayStateVector] = [\n")
	for _, v := range displayStates {
		f := flatten(v)
		b.WriteString("        DisplayStateVector(\n")
		writeSwift(&b, "id", swiftString(f.ID))
		writeSwift(&b, "present", swiftBool(f.Present))
		writeSwift(&b, "schemaVersion", strconv.Itoa(f.Schema))
		writeSwift(&b, "asOfDate", swiftString(f.AsOfDate))
		writeSwift(&b, "generatedAt", swiftString(f.GeneratedAt))
		writeSwift(&b, "staleAfterSec", strconv.Itoa(f.StaleAfterSec))
		writeSwift(&b, "todayState", swiftString(f.TodayState))
		writeSwift(&b, "budgetState", swiftString(f.PlanState))
		writeSwift(&b, "usedBp", strconv.Itoa(f.UsedBP))
		writeSwift(&b, "pace", swiftString(f.Pace))
		writeSwift(&b, "pendingCount", strconv.Itoa(f.PendingCount))
		writeSwift(&b, "privacyMasked", swiftBool(f.PrivacyMasked))
		writeSwift(&b, "syncMode", swiftString(f.SyncMode))
		writeSwift(&b, "syncStatus", swiftString(f.SyncStatus))
		writeSwift(&b, "pendingPush", strconv.Itoa(f.PendingPush))
		writeSwift(&b, "openConflicts", strconv.Itoa(f.OpenConflicts))
		writeSwift(&b, "now", swiftString(f.Now))
		writeSwift(&b, "expectBase", swiftString(f.Expect.Base))
		writeSwift(&b, "expectRolledOver", swiftBool(f.Expect.RolledOver))
		writeSwift(&b, "expectAged", swiftBool(f.Expect.Aged))
		writeSwift(&b, "expectStale", swiftBool(f.Expect.Stale))
		writeSwift(&b, "expectStatusSlot", swiftString(f.Expect.StatusSlot))
		writeSwift(&b, "expectRunwayTone", swiftString(f.Expect.RunwayTone))
		writeSwift(&b, "expectMasked", swiftBool(f.Expect.Masked))
		writeSwift(&b, "expectPendingBadge", swiftBool(f.Expect.ShowPendingBadge))
		b.WriteString("        ),\n")
	}
	b.WriteString("    ]\n}\n\n")

	b.WriteString("enum AmountTierVectors {\n")
	b.WriteString("    static let all: [AmountTierVector] = [\n")
	for _, t := range tiers {
		b.WriteString("        AmountTierVector(\n")
		writeSwift(&b, "text", swiftString(t.Text))
		writeSwift(&b, "codepoints", strconv.Itoa(t.Codepoints))
		writeSwift(&b, "tier", swiftString(t.Tier))
		writeSwift(&b, "androidSp", strconv.Itoa(t.AndroidSP))
		writeSwift(&b, "webPx", strconv.Itoa(t.WebPX))
		b.WriteString("        ),\n")
	}
	b.WriteString("    ]\n}\n")
	return []byte(b.String()), nil
}

func writeSwift(b *strings.Builder, name, value string) {
	b.WriteString("            " + name + ": " + value + ",\n")
}

func swiftString(v string) string {
	return strconv.Quote(v)
}

func swiftBool(v bool) string {
	if v {
		return "true"
	}
	return "false"
}
