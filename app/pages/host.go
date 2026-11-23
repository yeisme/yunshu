package pages

import (
	"log"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"yunshu/app/model"
)

// Host owns one cached WebView per non-native route. Hiding a route removes
// it from the native layout but does not destroy its DOM or browser state.
type Host struct {
	window     *mygo.Window
	views      map[model.Route]*mygo.WebView
	urls       map[model.Route]string
	active     model.Route
	testLoader func(model.Route) error
}

func NewHost(window *mygo.Window) *Host {
	return &Host{window: window, views: make(map[model.Route]*mygo.WebView), urls: make(map[model.Route]string)}
}

// NewHostWithLoader is used by route-level tests to exercise caching and
// switching without requiring a native window or a display server.
func NewHostWithLoader(loader func(model.Route) error) *Host {
	return &Host{testLoader: loader, views: make(map[model.Route]*mygo.WebView), urls: make(map[model.Route]string)}
}

func (h *Host) Ensure(route model.Route) error {
	if route.IsNative() {
		return nil
	}
	if _, ok := h.views[route]; ok {
		return nil
	}
	if _, ok := h.urls[route]; ok {
		return nil
	}
	url := RouteURL(route)
	if h.testLoader != nil {
		if err := h.testLoader(route); err != nil {
			return err
		}
		h.urls[route] = url
		return nil
	}
	view, err := h.window.NewWebView(mygo.WebViewOptions{URL: url, BackgroundColor: "light-dark(#ffffff, #252525)"})
	if err != nil {
		return err
	}
	// The WebView loads the same hash route as web/src/App.tsx. MyGo resolves
	// the relative URL against the packaged web frontend (or its dev server).
	log.Printf("NATIVE_WEBVIEW_ROUTE route=%s url=%s", route, url)
	h.views[route], h.urls[route] = view, url
	return nil
}

func (h *Host) Switch(route model.Route) error {
	if err := h.Ensure(route); err != nil {
		return err
	}
	h.active = route
	log.Printf("NATIVE_WEBVIEW_SWITCH route=%s url=%s cached=%t", route, h.LoadedURL(route), h.Cached(route))
	return nil
}

func (h *Host) Active() model.Route { return h.active }

func (h *Host) Cached(route model.Route) bool {
	if _, ok := h.urls[route]; ok {
		return true
	}
	_, ok := h.views[route]
	return ok
}

func (h *Host) LoadedURL(route model.Route) string { return h.urls[route] }

func (h *Host) View(c *ui.Context, route model.Route) {
	if view := h.views[route]; view != nil && !view.IsDestroyed() {
		ui.WebView(c, view).Grow(1)
		return
	}
	ui.Column(c).Fill().Center().Children(func() {
		ui.Text(c, "页面宿主尚未准备好").FontSize(16)
	})
}

// RouteURL is the native-to-webview contract: App.tsx reads the route from
// location.hash, so every non-native page must be loaded as /#/route.
func RouteURL(route model.Route) string { return "/#" + string(route) }
