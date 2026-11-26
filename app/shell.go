package main

import (
	"errors"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"yunshu/app/model"
	"yunshu/app/pages"
)

type TodayProvider func() model.Envelope[model.TodayData]

// TodayService remains available for headless parity checks and compatibility
// callers. The visible desktop page is provided by the webview's Ledger
// binding, which is the same route the React app uses in production.
type TodayService struct {
	Provider TodayProvider
}

func (s TodayService) Today() model.Envelope[model.TodayData] {
	if s.Provider != nil {
		return s.Provider()
	}
	return model.ErrorToday("YUNSHU_TODAY_PROVIDER_UNCONFIGURED", "今日数据源尚未接入", false)
}

// Shell is only the native window host. The webview owns navigation, sidebars,
// titles, dataset controls and page rendering.
type Shell struct {
	host   *pages.Host
	window *mygo.Window
}

func NewShell() *Shell { return &Shell{} }

func (s *Shell) Navigate(route model.Route) error {
	if s.host == nil {
		return errors.New("webview host is not ready")
	}
	return s.host.Switch(route)
}

func (s *Shell) NavigateIndex(index int) error {
	if index < 0 || index >= len(model.Routes) {
		return nil
	}
	return s.Navigate(model.Routes[index])
}

func (s *Shell) view(c *ui.Context) {
	for i, key := range []ui.Key{ui.Key1, ui.Key2, ui.Key3, ui.Key4, ui.Key5, ui.Key6, ui.Key7, ui.Key8, ui.Key9} {
		if c.Shortcut(ui.Cmd, key) {
			_ = s.NavigateIndex(i)
		}
	}
	if s.host != nil {
		s.host.View(c)
		return
	}
	ui.Column(c).Fill().Center().Children(func() {
		ui.Text(c, "页面宿主尚未准备好").FontSize(16)
	})
}
