package main

import (
	"os"
	"regexp"
	"sort"
	"strings"
	"testing"
)

func specToolCatalog(t *testing.T) map[string]string {
	t.Helper()
	raw, err := os.ReadFile("../../spec/agent-api.md")
	if err != nil {
		t.Fatalf("read agent spec: %v", err)
	}
	normalized := strings.ReplaceAll(string(raw), "\r\n", "\n")
	section := strings.SplitN(normalized, "## 4. CLI", 2)[0]
	re := regexp.MustCompile(`(?m)^\| (yunshu\.[a-z0-9_.]+) \|.*\| ([RDC])(?:，.*)? \|$`)
	out := map[string]string{}
	for _, m := range re.FindAllStringSubmatch(section, -1) {
		out[m[1]] = m[2]
	}
	return out
}

func TestSpecToolCatalogMatchesCode(t *testing.T) {
	want := specToolCatalog(t)
	got := map[string]string{}
	for _, tool := range allRegisteredTools() {
		got[tool.def.Name] = tool.def.Annotations.PermissionLevel
	}
	if len(want) != len(got) {
		t.Fatalf("spec/code tool count differs: spec=%d code=%d spec=%v code=%v", len(want), len(got), want, got)
	}
	for name, level := range want {
		if got[name] != level {
			t.Fatalf("tool %s spec permission=%q code permission=%q", name, level, got[name])
		}
	}
	for name := range got {
		if _, ok := want[name]; !ok {
			t.Fatalf("tool %s is registered but missing from spec", name)
		}
	}
	if _, ok := got["yunshu.backup.restore"]; ok {
		t.Fatal("backup.restore must remain CLI-only")
	}
	if _, ok := got["yunshu.archive.restore"]; ok {
		t.Fatal("archive.restore must remain CLI-only")
	}

	var names []string
	for name := range got {
		names = append(names, name)
	}
	sort.Strings(names)
	if len(names) != 33 {
		t.Fatalf("expected 33 MCP tools after v0.6 parity extension, got %d (%v)", len(names), names)
	}
}
