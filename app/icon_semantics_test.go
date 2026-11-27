package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// TestIconSemanticVocabularyMatchesWeb ensures every non-brand semantic token
// declared in app/icon_semantics.go is also present in web/src/lib/icon-semantics.ts.
func TestIconSemanticVocabularyMatchesWeb(t *testing.T) {
	goRaw, err := os.ReadFile("icon_semantics.go")
	if err != nil {
		t.Fatal(err)
	}
	webRaw, err := os.ReadFile(filepath.Join("..", "web", "src", "lib", "icon-semantics.ts"))
	if err != nil {
		t.Fatal(err)
	}
	webSrc := string(webRaw)

	pattern := regexp.MustCompile(`"(status|cat|source|action|goal|venture|liability|log)\.([a-z0-9_]+)"`)
	matches := pattern.FindAllStringSubmatch(string(goRaw), -1)
	if len(matches) == 0 {
		t.Fatal("no icon semantic constants found in icon_semantics.go")
	}

	seen := map[string]bool{}
	for _, m := range matches {
		group := m[1]
		key := m[2]
		full := group + "." + key
		seen[full] = true
		if !strings.Contains(webSrc, key) {
			t.Errorf("native semantic %q key %q missing from web/src/lib/icon-semantics.ts", full, key)
		}
	}

	for _, required := range []string{"goal.emergency", "venture.product", "liability.mortgage", "log.chain_ok", "action.classify"} {
		if !seen[required] {
			t.Errorf("expected native icon_semantics.go to define %q", required)
		}
	}
}
