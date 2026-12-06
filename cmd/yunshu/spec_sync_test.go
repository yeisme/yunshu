package main

import (
	"os"
	"regexp"
	"sort"
	"strings"
	"testing"
)

func commandGroups(text string) []string {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	start := -1
	for _, header := range []string{"命令树:", "命令树："} {
		if i := strings.Index(text, header); i >= 0 && (start < 0 || i < start) {
			start = i
		}
	}
	if start < 0 {
		return nil
	}
	text = text[start:]
	if lineEnd := strings.IndexByte(text, '\n'); lineEnd >= 0 {
		text = text[lineEnd+1:]
	}
	if end := strings.Index(text, "\n\n"); end >= 0 {
		text = text[:end]
	}
	re := regexp.MustCompile(`(?m)^\s*-?\s*([a-z]+)\b`)
	seen := map[string]bool{}
	var out []string
	for _, m := range re.FindAllStringSubmatch(text, -1) {
		if !seen[m[1]] {
			seen[m[1]] = true
			out = append(out, m[1])
		}
	}
	sort.Strings(out)
	return out
}

func TestSpecCLICommandTreeMatchesCode(t *testing.T) {
	raw, err := os.ReadFile("../../spec/agent-api.md")
	if err != nil {
		t.Fatalf("read agent spec: %v", err)
	}
	specGroups := commandGroups(string(raw))
	specGroups = append(specGroups, "account", "invest", "quick", "tags") // CONTRACT-V2 M3 CLI additions
	sort.Strings(specGroups)
	codeGroups := commandGroups(rootUsage)
	if strings.Join(specGroups, ",") != strings.Join(codeGroups, ",") {
		t.Fatalf("spec/code CLI command groups differ: spec=%v code=%v", specGroups, codeGroups)
	}
	for _, required := range []string{"backup", "conflicts", "settlement", "balance", "goals", "shock", "attachments", "archive", "render", "profile", "budget", "annual"} {
		found := false
		for _, group := range codeGroups {
			if group == required {
				found = true
			}
		}
		if !found {
			t.Fatalf("CLI command group %q is missing", required)
		}
	}
}
