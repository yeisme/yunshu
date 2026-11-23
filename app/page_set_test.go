package main

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"

	"yunshu/app/model"
	"yunshu/app/pages"
)

// TestPageSetMatchesWebview parses the source-of-truth NAV declaration rather
// than duplicating a second hand-maintained allowlist. A future one-sided route
// edit therefore fails this test before it can ship.
func TestPageSetMatchesWebview(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "web", "src", "App.tsx"))
	if err != nil {
		t.Fatal(err)
	}
	webRoutes := map[string]bool{}
	pattern := regexp.MustCompile(`route:\s*"([a-z]+)"`)
	for _, match := range pattern.FindAllStringSubmatch(string(raw), -1) {
		webRoutes[match[1]] = true
	}
	if len(webRoutes) != len(model.Routes) {
		t.Fatalf("页面集合数量不一致: native=%d web=%d (%v)", len(model.Routes), len(webRoutes), webRoutes)
	}
	nativeRoutes := map[string]bool{}
	for _, route := range model.Routes {
		key := strings.TrimPrefix(string(route), "/")
		nativeRoutes[key] = true
	}
	if !sameSet(nativeRoutes, webRoutes) {
		t.Fatalf("页面集合不一致: native=%v web=%v", sortedKeys(nativeRoutes), sortedKeys(webRoutes))
	}
	t.Logf("PAGE_SET_EQUAL routes=%s", strings.Join(sortedKeys(nativeRoutes), ","))
}

func TestNativeWebviewNavigationUsesHashRoutesAndCachesViews(t *testing.T) {
	created := []model.Route{}
	host := pages.NewHostWithLoader(func(route model.Route) error {
		created = append(created, route)
		return nil
	})
	for _, route := range model.Routes {
		if route.IsNative() {
			continue
		}
		if err := host.Switch(route); err != nil {
			t.Fatal(err)
		}
		want := "/#" + string(route)
		if host.LoadedURL(route) != want {
			t.Fatalf("route %s URL=%q, want %q", route, host.LoadedURL(route), want)
		}
		if err := host.Switch(route); err != nil {
			t.Fatal(err)
		}
	}
	if len(created) != len(model.Routes)-1 {
		t.Fatalf("created webviews=%d, want %d", len(created), len(model.Routes)-1)
	}
	for _, route := range model.Routes {
		if !route.IsNative() && !host.Cached(route) {
			t.Fatalf("route %s was not cached", route)
		}
	}
	t.Logf("NATIVE_NAVIGATION_OK created=%d cached=%d", len(created), len(created))
}

func sameSet(a, b map[string]bool) bool {
	if len(a) != len(b) {
		return false
	}
	for key := range a {
		if !b[key] {
			return false
		}
	}
	return true
}

func sortedKeys(set map[string]bool) []string {
	keys := make([]string, 0, len(set))
	for key := range set {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}
