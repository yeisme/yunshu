package pages

import (
	"fmt"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"yunshu/app/model"
)

// Host owns one cached WebView per non-native route. Hiding a route removes
// it from the native layout but does not destroy its DOM or browser state.
type Host struct {
	window *mygo.Window
	views  map[model.Route]*mygo.WebView
	active model.Route
}

func NewHost(window *mygo.Window) *Host {
	return &Host{window: window, views: make(map[model.Route]*mygo.WebView)}
}

func (h *Host) Ensure(route model.Route) error {
	if route.IsNative() {
		return nil
	}
	if _, ok := h.views[route]; ok {
		return nil
	}
	view, err := h.window.NewWebView(mygo.WebViewOptions{BackgroundColor: "light-dark(#ffffff, #252525)"})
	if err != nil {
		return err
	}
	// The production URL is replaced by the existing web/ frontend when the
	// packaged app serves it. LoadHTML keeps this shell independently runnable.
	view.Page().LoadHTML(hostHTML(route), routeURL(route))
	h.views[route] = view
	return nil
}

func (h *Host) Switch(route model.Route) error {
	if err := h.Ensure(route); err != nil {
		return err
	}
	h.active = route
	return nil
}

func (h *Host) Active() model.Route { return h.active }

func (h *Host) Cached(route model.Route) bool { _, ok := h.views[route]; return ok }

func (h *Host) View(c *ui.Context, route model.Route) {
	if view := h.views[route]; view != nil && !view.IsDestroyed() {
		ui.WebView(c, view).Grow(1)
		return
	}
	ui.Column(c).Fill().Center().Children(func() {
		ui.Text(c, "页面宿主尚未准备好").FontSize(16)
	})
}

func routeURL(route model.Route) string { return "yunshu://webview" + string(route) }

func hostHTML(route model.Route) string {
	return fmt.Sprintf(`<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;margin:32px;color:#202124;background:#fff}small{color:#70757a}</style></head><body><h1>%s</h1><p>webview 宿主占位页</p><small>route=%s · web/ frontend will be loaded here</small></body></html>`, route.Label(), route)
}
