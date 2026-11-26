package pages

import (
	"fmt"
	"log"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"yunshu/app/model"
)

// Host owns the single WebView that renders the complete React application.
// Navigation stays in the page's hash router, so web clicks and native
// shortcuts share one source of truth and never create a second sidebar.
type Host struct {
	window     *mygo.Window
	view       *mygo.WebView
	active     model.Route
	loadedURL  string
	testLoader func(model.Route) error
}

func NewHost(window *mygo.Window) *Host { return &Host{window: window} }

// NewHostWithLoader is used by route-level tests without a native window.
func NewHostWithLoader(loader func(model.Route) error) *Host {
	return &Host{testLoader: loader}
}

func (h *Host) Ensure(route model.Route) error {
	if h.view != nil || h.testLoader != nil && h.loadedURL != "" {
		return nil
	}
	url := RouteURL(route)
	if h.testLoader != nil {
		if err := h.testLoader(route); err != nil {
			return err
		}
		h.loadedURL = url
		h.active = route
		return nil
	}
	if h.window == nil {
		return fmt.Errorf("webview host window is not ready")
	}
	view, err := h.window.NewWebView(mygo.WebViewOptions{URL: url, BackgroundColor: "light-dark(#ffffff, #252525)"})
	if err != nil {
		return err
	}
	h.view = view
	h.loadedURL = url
	h.active = route
	log.Printf("NATIVE_WEBVIEW_READY route=%s url=%s", route, url)
	return nil
}

func (h *Host) Switch(route model.Route) error {
	if err := h.Ensure(route); err != nil {
		return err
	}
	if h.active == route {
		return nil
	}
	if h.view != nil {
		if _, err := h.view.Page().Eval(fmt.Sprintf("location.hash = %q", string(route))); err != nil {
			return err
		}
	}
	h.active = route
	h.loadedURL = RouteURL(route)
	log.Printf("NATIVE_WEBVIEW_ROUTE route=%s url=%s", route, h.loadedURL)
	return nil
}

func (h *Host) Active() model.Route { return h.active }

// Cached reports whether the one shared WebView exists. It is kept for the
// route contract tests, where every route must resolve through the same host.
func (h *Host) Cached(route model.Route) bool { return h.view != nil || h.loadedURL != "" }

func (h *Host) LoadedURL(route model.Route) string {
	if h.active != route {
		return ""
	}
	return h.loadedURL
}

func (h *Host) View(c *ui.Context) {
	if h.view == nil || h.view.IsDestroyed() {
		ui.Column(c).Fill().Center().Children(func() {
			ui.Text(c, "页面宿主尚未准备好").FontSize(16)
		})
		return
	}
	ui.WebView(c, h.view).Grow(1)
}

// RouteURL is the native-to-webview contract. App.tsx reads the route from
// location.hash, so every page uses /#/route.
func RouteURL(route model.Route) string { return "/#" + string(route) }
