package main

import (
	"fmt"
	"log"
	"sync"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
	"yunshu/app/model"
	"yunshu/app/pages"
)

type TodayProvider func() model.Envelope[model.TodayData]

type TodayService struct {
	Provider TodayProvider
}

func (s TodayService) Today() model.Envelope[model.TodayData] {
	if s.Provider != nil {
		return s.Provider()
	}
	return model.ErrorToday("YUNSHU_TODAY_PROVIDER_UNCONFIGURED", "今日数据源尚未接入", false)
}

type Shell struct {
	mu            sync.RWMutex
	route         model.Route
	selected      int
	today         model.Envelope[model.TodayData]
	provider      TodayProvider
	uiServices    ui.Services
	refreshing    bool
	refreshAgain  bool
	traceWindow   bool
	tracedRequest string
	ledger        *localToday
	importing     bool
	importSummary string
	host          *pages.Host
	hostErr       error
	window        *mygo.Window
}

func NewShell(today TodayProvider) *Shell {
	return &Shell{route: model.RouteToday, provider: today}
}

// refreshToday coalesces requests and keeps SQLite waits off the frame thread.
func (s *Shell) refreshToday() {
	s.mu.Lock()
	if s.refreshing {
		s.refreshAgain = true
		s.mu.Unlock()
		return
	}
	s.refreshing = true
	s.mu.Unlock()
	go func() {
		for {
			next := (TodayService{Provider: s.provider}).Today()
			s.mu.Lock()
			again := s.refreshAgain
			s.today, s.refreshing, s.refreshAgain = next, again, false
			services := s.uiServices
			s.mu.Unlock()
			services.Invalidate()
			if !again {
				return
			}
		}
	}()
}

func (s *Shell) todaySnapshot() model.Envelope[model.TodayData] {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.today
}

func (s *Shell) Route() model.Route { s.mu.RLock(); defer s.mu.RUnlock(); return s.route }

func (s *Shell) Navigate(route model.Route) {
	for i, candidate := range model.Routes {
		if candidate == route {
			s.mu.Lock()
			s.route, s.selected = route, i
			s.hostErr = nil
			s.mu.Unlock()
			if route.IsNative() {
				s.refreshToday()
			}
			if s.host != nil && !route.IsNative() {
				err := s.host.Switch(route)
				s.mu.Lock()
				// A slow WebView creation must not overwrite the error for a
				// newer route selected while it was in flight.
				if s.route == route {
					s.hostErr = err
				}
				s.mu.Unlock()
			}
			return
		}
	}
}

func (s *Shell) NavigateIndex(index int) {
	if index >= 0 && index < len(model.Routes) {
		s.Navigate(model.Routes[index])
	}
}

func (s *Shell) Selected() int { s.mu.RLock(); defer s.mu.RUnlock(); return s.selected }

func (s *Shell) NavigationError() error { s.mu.RLock(); defer s.mu.RUnlock(); return s.hostErr }

func (s *Shell) view(c *ui.Context) {
	s.mu.Lock()
	s.uiServices = c.Services()
	s.mu.Unlock()
	if c.Shortcut(0, ui.KeyDown) {
		s.moveSelection(1)
	}
	if c.Shortcut(0, ui.KeyUp) {
		s.moveSelection(-1)
	}
	if c.Shortcut(0, ui.KeyEnter) {
		s.NavigateIndex(s.Selected())
	}
	for i, key := range []ui.Key{ui.Key1, ui.Key2, ui.Key3, ui.Key4, ui.Key5, ui.Key6, ui.Key7} {
		if c.Shortcut(ui.Cmd, key) {
			s.NavigateIndex(i)
		}
	}

	current := s.Route()
	ui.Row(c).Fill().Children(func() {
		s.sidebar(c)
		ui.Column(c).Grow(1).FillHeight().MinWidth(0).Children(func() {
			ui.Row(c).AlignItems(ui.Center).Gap(10).Padding(18, 24, 10, 24).Children(func() {
				ui.Text(c, fmt.Sprintf("云枢  ·  %s", current.Label())).FontSize(17).Bold()
				if s.ledger != nil {
					label := s.ledger.DatasetLabel()
					text := ui.Text(c, label).FontSize(12)
					if s.ledger.IsDemo() {
						text.TextColor(c.Theme().Warning)
					} else {
						text.TextColor(c.Theme().TextMuted)
					}
				}
			})
			if current.IsNative() {
				s.importControls(c)
				today := s.todaySnapshot()
				ui.Scroll(c).Grow(1).FillWidth().Children(func() {
					pages.View(c, today)
				})
				s.traceTodayView(today)
			} else if err := s.NavigationError(); err != nil {
				ui.Column(c).Fill().Center().Gap(8).Children(func() {
					ui.Text(c, "页面宿主不可用").FontSize(16).Bold()
					ui.Text(c, err.Error()).FontSize(12).TextColor(c.Theme().TextMuted)
				})
			} else if s.host != nil {
				s.host.View(c, current)
			}
		})
	})
}

// traceTodayView records structure after the native layout has consumed the
// envelope. It is opt-in and never logs merchant names or individual entries.
func (s *Shell) traceTodayView(today model.Envelope[model.TodayData]) {
	if !s.traceWindow || today.RequestID == "" || today.RequestID == s.tracedRequest {
		return
	}
	s.tracedRequest = today.RequestID // only read/written by the frame callback
	if (today.State != model.StateComplete && today.State != model.StatePartial) || today.Data == nil {
		log.Printf("NATIVE_TODAY_VIEW state=%s message=%q", today.State, pages.EmptyMessage(today))
		return
	}
	d := today.Data
	log.Printf("NATIVE_TODAY_VIEW state=%s as_of=%s kpi=%q mtd_count=%d comparison=%q daily_points=%d coverage_days=%d missing_ranges=%d pending=%d recent_rendered=%d import_button=CSV",
		today.State, today.AsOf, pages.FormatMinor(d.Mtd.TotalMinor, d.Mtd.Currency), d.Mtd.EntryCount,
		pages.ComparisonLabel(d.Comparison), len(d.Daily), today.Coverage.CoveredDays,
		len(today.Coverage.MissingRanges), d.Pending.Count, min(len(d.RecentEntries), 3))
}

func (s *Shell) sidebar(c *ui.Context) {
	theme := c.Theme()
	ui.Column(c).Width(220).Shrink(0).FillHeight().Padding(16).Gap(4).Background(theme.Background).Children(func() {
		ui.Text(c, "云枢").FontSize(21).Bold().Margin(0, 0, 0, 18)
		for i, route := range model.Routes {
			route, i := route, i
			button := ui.Button(c, fmt.Sprintf("%d  %s", i+1, route.Label())).Label(fmt.Sprintf("⌘%d  %s", i+1, route.Label())).OnClick(func() { s.Navigate(route) })
			if s.Selected() == i {
				button.Background(theme.Border).Bold()
			}
			button.Height(38).PaddingX(12).AlignSelf(ui.Stretch)
		}
	})
}

func (s *Shell) moveSelection(delta int) {
	s.mu.Lock()
	s.selected = (s.selected + delta + len(model.Routes)) % len(model.Routes)
	s.mu.Unlock()
}
