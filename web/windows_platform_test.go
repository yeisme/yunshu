package main

import (
	"bytes"
	"errors"
	"image/png"
	"math"
	"os"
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
		wantIcon   []byte
		quickEntry string
		importCSV  string
	}{
		{"darwin", true, trayIconPNG, "CmdOrCtrl+N", "CmdOrCtrl+I"},
		{"windows", false, trayIconColorPNG, "Alt+N", "Alt+I"},
		{"linux", false, trayIconColorPNG, "CmdOrCtrl+N", "CmdOrCtrl+I"},
	} {
		t.Run(tc.goos, func(t *testing.T) {
			opts := trayOptionsForPlatform(tc.goos, nil)
			if opts.IconIsTemplate != tc.template || !bytes.Equal(opts.Icon, tc.wantIcon) {
				t.Errorf("icon template = %t, icon bytes = %d (want template=%t, bytes=%d)", opts.IconIsTemplate, len(opts.Icon), tc.template, len(tc.wantIcon))
			}
			if opts.Menu == nil {
				t.Fatal("missing tray menu")
			}
			if status := opts.Menu.ItemByID("tray.status"); status == nil || !status.Disabled {
				t.Fatalf("tray.status should exist and be disabled, got %+v", status)
			}
			for id, want := range map[string]struct {
				label       string
				accelerator string
			}{
				"tray.show":        {"显示主窗口", ""},
				"tray.quick_entry": {"快速记账", tc.quickEntry},
				"tray.import_csv":  {"导入 CSV", tc.importCSV},
				"tray.today":       {"查看今日概览", ""},
				"tray.recurring":   {"周期与目标", ""},
				"tray.agents":      {"Agent 与连接", ""},
				"tray.privacy":     {"切换隐私遮罩", "CmdOrCtrl+Shift+P"},
			} {
				item := opts.Menu.ItemByID(id)
				if item == nil || item.Click == nil || item.Disabled {
					t.Fatalf("missing or inactive menu action %q", id)
				}
				if item.Label != want.label {
					t.Errorf("%s label = %q, want %q", id, item.Label, want.label)
				}
				if item.Accelerator != want.accelerator {
					t.Errorf("%s accelerator = %q, want %q", id, item.Accelerator, want.accelerator)
				}
				item.Click(item, nil)
			}
			if quit := opts.Menu.ItemByID("tray.quit"); quit == nil || quit.Click == nil || quit.Role != mygo.RoleQuit {
				t.Fatalf("tray.quit misconfigured: %+v", quit)
			}
		})
	}
}

func TestWindowsTrayColorFallback(t *testing.T) {
	customIcon := []byte("custom-exe-icon")

	t.Run("unpackaged dev always uses embedded color icon C", func(t *testing.T) {
		called := false
		got := resolveWindowsTrayIcon(false, func() ([]byte, error) {
			called = true
			return customIcon, nil
		})
		if called {
			t.Error("expected unpackaged dev mode not to load generic exe icon")
		}
		if !bytes.Equal(got, trayIconColorPNG) {
			t.Errorf("got %d bytes, want embedded trayIconColorPNG (%d bytes)", len(got), len(trayIconColorPNG))
		}
	})

	t.Run("packaged fallback when Shell.FileIcon fails", func(t *testing.T) {
		got := resolveWindowsTrayIcon(true, func() ([]byte, error) {
			return nil, errors.New("shell icon unavailable")
		})
		if !bytes.Equal(got, trayIconColorPNG) {
			t.Errorf("expected fallback to trayIconColorPNG on error")
		}
	})

	t.Run("packaged fallback when Shell.FileIcon returns empty", func(t *testing.T) {
		got := resolveWindowsTrayIcon(true, func() ([]byte, error) {
			return nil, nil
		})
		if !bytes.Equal(got, trayIconColorPNG) {
			t.Errorf("expected fallback to trayIconColorPNG on empty result")
		}
	})

	t.Run("packaged uses valid Shell.FileIcon bytes", func(t *testing.T) {
		got := resolveWindowsTrayIcon(true, func() ([]byte, error) {
			return customIcon, nil
		})
		if !bytes.Equal(got, customIcon) {
			t.Errorf("expected custom exe icon when packaged and available")
		}
	})
}

func TestEmbeddedTrayIconsDecodedAndTransparent(t *testing.T) {
	tplImg, err := png.Decode(bytes.NewReader(trayIconPNG))
	if err != nil {
		t.Fatalf("decode trayIconPNG: %v", err)
	}
	if b := tplImg.Bounds(); b.Dx() != 36 || b.Dy() != 36 {
		t.Errorf("trayIconPNG size = %dx%d, want 36x36", b.Dx(), b.Dy())
	}
	for _, pt := range [][2]int{{0, 0}, {35, 0}, {0, 35}, {35, 35}} {
		if _, _, _, a := tplImg.At(pt[0], pt[1]).RGBA(); a != 0 {
			t.Errorf("trayIconPNG corner (%d,%d) alpha = %d, want 0", pt[0], pt[1], a)
		}
	}

	colImg, err := png.Decode(bytes.NewReader(trayIconColorPNG))
	if err != nil {
		t.Fatalf("decode trayIconColorPNG: %v", err)
	}
	if b := colImg.Bounds(); b.Dx() != 32 || b.Dy() != 32 {
		t.Errorf("trayIconColorPNG size = %dx%d, want 32x32", b.Dx(), b.Dy())
	}
	for _, pt := range [][2]int{{0, 0}, {31, 0}, {0, 31}, {31, 31}} {
		if _, _, _, a := colImg.At(pt[0], pt[1]).RGBA(); a != 0 {
			t.Errorf("trayIconColorPNG corner (%d,%d) alpha = %d, want 0", pt[0], pt[1], a)
		}
	}
	hasChroma := false
	for y := 0; y < 32; y++ {
		for x := 0; x < 32; x++ {
			r, g, b, a := colImg.At(x, y).RGBA()
			if a > 0 && (r != b || g != b) {
				hasChroma = true
				break
			}
		}
	}
	if !hasChroma {
		t.Error("trayIconColorPNG should be a color Icon C PNG, got grayscale")
	}

	// Keep embedded slices byte-identical to resources/tray/*.png when running inside web/.
	if diskTpl, err := os.ReadFile("resources/tray/trayTemplate@2x.png"); err == nil && !bytes.Equal(diskTpl, trayIconPNG) {
		t.Error("trayIconPNG is out of sync with resources/tray/trayTemplate@2x.png")
	}
	if diskCol, err := os.ReadFile("resources/tray/trayColor.png"); err == nil && !bytes.Equal(diskCol, trayIconColorPNG) {
		t.Error("trayIconColorPNG is out of sync with resources/tray/trayColor.png")
	}
}

func TestDockMenuForPlatform(t *testing.T) {
	menu := dockMenuForPlatform(nil)
	if menu == nil {
		t.Fatal("missing dock menu")
	}
	for _, id := range []string{"dock.show", "dock.quick_entry", "dock.today", "dock.recurring", "dock.agents"} {
		item := menu.ItemByID(id)
		if item == nil || item.Click == nil || item.Disabled {
			t.Fatalf("missing or inactive dock menu item %q", id)
		}
		item.Click(item, nil)
	}
}

func TestWindowsJumpListAndLaunchRoute(t *testing.T) {
	tasks := windowsJumpListTasks()
	if len(tasks) != 3 {
		t.Fatalf("windowsJumpListTasks len = %d, want 3", len(tasks))
	}
	for _, task := range tasks {
		if task.Title == "" || len(task.Args) == 0 {
			t.Errorf("invalid jump list task: %+v", task)
		}
		route, quick := resolveLaunchRoute(task.Args)
		if route == "" && !quick {
			t.Errorf("jump list task %q args %v did not resolve a route", task.Title, task.Args)
		}
	}

	for _, tc := range []struct {
		name      string
		args      []string
		wantRoute string
		wantQuick bool
	}{
		{"empty", nil, "", false},
		{"quick entry", []string{"--quick-entry"}, "ledger", true},
		{"inline equals", []string{"--open-route=agents"}, "agents", false},
		{"separate arg", []string{"--open-route", "RECURRING"}, "recurring", false},
		{"reject injection", []string{"--open-route=agents';alert(1)//"}, "", false},
		{"reject traversal", []string{"--open-route=../settings"}, "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			route, quick := resolveLaunchRoute(tc.args)
			if route != tc.wantRoute || quick != tc.wantQuick {
				t.Errorf("resolveLaunchRoute(%v) = (%q, %t), want (%q, %t)", tc.args, route, quick, tc.wantRoute, tc.wantQuick)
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
