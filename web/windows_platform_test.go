package main

import (
	"math"
	"testing"

	"github.com/egoist/mygo"
)

func TestWindowOptionsForPlatform(t *testing.T) {
	for _, goos := range []string{"darwin", "windows", "linux", ""} {
		t.Run(goos, func(t *testing.T) {
			opts := windowOptionsForPlatform(goos)
			if opts.Width != 1360 || opts.Height != 860 || opts.MinWidth != 400 || opts.MinHeight != 560 {
				t.Errorf("size = %dx%d, minimum = %dx%d", opts.Width, opts.Height, opts.MinWidth, opts.MinHeight)
			}
			if opts.BackgroundColor != "light-dark(#f6f5f1, #0b0d11)" || opts.StateKey != "main" || opts.URL != "/" {
				t.Errorf("background = %q, state key = %q, URL = %q", opts.BackgroundColor, opts.StateKey, opts.URL)
			}
			if goos == "darwin" {
				point := opts.TrafficLightPosition
				if opts.TitleBarStyle != mygo.TitleBarHiddenInset || point == nil || *point != (mygo.Point{X: 16, Y: 16}) {
					t.Errorf("macOS title bar = %q, traffic lights = %v", opts.TitleBarStyle, point)
				}
			} else if opts.TitleBarStyle != mygo.TitleBarDefault || opts.Frameless || opts.TrafficLightPosition != nil {
				t.Errorf("native title bar = %q, frameless = %t, traffic lights = %v", opts.TitleBarStyle, opts.Frameless, opts.TrafficLightPosition)
			}
		})
	}
}

func TestTrayOptionsForPlatform(t *testing.T) {
	for _, tc := range []struct {
		goos       string
		template   bool
		quickEntry string
		importCSV  string
	}{
		{"darwin", true, "CmdOrCtrl+N", "CmdOrCtrl+I"},
		{"windows", false, "Alt+N", "Alt+I"},
		{"linux", false, "CmdOrCtrl+N", "CmdOrCtrl+I"},
	} {
		t.Run(tc.goos, func(t *testing.T) {
			opts := trayOptionsForPlatform(tc.goos, nil)
			if opts.IconIsTemplate != tc.template || len(opts.Icon) == 0 {
				t.Errorf("icon template = %t, icon bytes = %d", opts.IconIsTemplate, len(opts.Icon))
			}
			if opts.Menu == nil {
				t.Fatal("missing tray menu")
			}
			for id, accelerator := range map[string]string{
				"tray.quick_entry": tc.quickEntry,
				"tray.import_csv":  tc.importCSV,
				"tray.today":       "",
			} {
				item := opts.Menu.ItemByID(id)
				if item == nil || item.Click == nil || item.Disabled {
					t.Fatalf("missing or inactive menu action %q", id)
				}
				if item.Accelerator != accelerator {
					t.Errorf("%s accelerator = %q, want %q", id, item.Accelerator, accelerator)
				}
				item.Click(item, nil)
			}
		})
	}
}

func TestFormatTrayMinorYuan(t *testing.T) {
	for _, tc := range []struct {
		minor int64
		want  string
	}{
		{0, "¥0.00"}, {1, "¥0.01"}, {-1, "-¥0.01"},
		{12345, "¥123.45"}, {-12345, "-¥123.45"},
		{math.MaxInt64, "¥92233720368547758.07"},
		{math.MinInt64, "-¥92233720368547758.08"},
	} {
		if got := formatTrayMinorYuan(tc.minor); got != tc.want {
			t.Errorf("formatTrayMinorYuan(%d) = %q, want %q", tc.minor, got, tc.want)
		}
	}
}
