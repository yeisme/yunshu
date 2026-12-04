package desktop

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"image/png"
	"strconv"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/ledger"
	"yunshu/internal/render"
	"yunshu/internal/store"
)

func (s *Service) AnnualReview(year int) (app.AnnualReviewReport, error) {
	if s.rt.Dataset() == DatasetDemo {
		return app.DemoAnnualReview(year)
	}
	return Query(s, (*app.App).BuildAnnualReview, year)
}

// AnnualReviewPNGExport contains the encoded PNG and its pixel dimensions.
type AnnualReviewPNGExport struct {
	Year       int      `json:"year"`
	Theme      string   `json:"theme"`
	Filename   string   `json:"filename"`
	MimeType   string   `json:"mime_type"`
	Width      int      `json:"width"`
	Height     int      `json:"height"`
	ByteSize   int      `json:"byte_size"`
	DataBase64 string   `json:"data_base64"`
	Warnings   []string `json:"warnings"`
}

// ExportAnnualReviewPNG renders the selected dataset's annual review offline.
func (s *Service) ExportAnnualReviewPNG(year int, theme string) (AnnualReviewPNGExport, error) {
	theme = strings.ToLower(strings.TrimSpace(theme))
	switch theme {
	case "":
		theme = render.ThemeLight
	case render.ThemeLight, render.ThemeDark:
	default:
		return AnnualReviewPNGExport{}, app.NewError(app.CodeInvalidArgument, false, "theme 仅支持 light 或 dark")
	}
	if year == 0 {
		year = s.now().Year()
	}
	if year < 2000 || year > 2100 {
		return AnnualReviewPNGExport{}, app.NewError(app.CodeInvalidArgument, false, "年份必须在 2000 至 2100 之间")
	}

	var renderer *render.Service
	if s.rt.Dataset() == DatasetDemo {
		// The renderer reads SQLite. Give it the same ledger and as-of date as DemoAnnualReview.
		demo := ledger.Demo()
		st, err := store.OpenStore(":memory:")
		if err != nil {
			return AnnualReviewPNGExport{}, err
		}
		defer st.Close()
		if err := st.Seed(demo.SeedData()); err != nil {
			return AnnualReviewPNGExport{}, err
		}
		a := app.New(st, app.WithClock(demo.AsOf))
		renderer = render.NewService(a, render.WithClock(demo.AsOf))
	} else {
		a, err := s.ReadApp()
		if err != nil {
			return AnnualReviewPNGExport{}, err
		}
		renderer = render.NewService(a, render.WithClock(s.rt.Clock()))
	}
	result, err := renderer.Render(context.Background(), render.RenderRequest{
		View: string(render.ViewAnnualReview), Period: strconv.Itoa(year), Format: render.FormatPNG, Theme: theme,
	})
	if err != nil {
		return AnnualReviewPNGExport{}, err
	}
	size, err := png.DecodeConfig(bytes.NewReader(result.Data))
	if err != nil {
		return AnnualReviewPNGExport{}, fmt.Errorf("read annual review PNG dimensions: %w", err)
	}
	return AnnualReviewPNGExport{
		Year: year, Theme: theme, Filename: fmt.Sprintf("yunshu-annual-review-%d-%s.png", year, theme),
		MimeType: result.MimeType, Width: size.Width, Height: size.Height, ByteSize: len(result.Data),
		DataBase64: base64.StdEncoding.EncodeToString(result.Data), Warnings: result.Warnings,
	}, nil
}

// RenderChartExport contains an offline-rendered SVG or PNG financial briefing card.
type RenderChartExport struct {
	View       string   `json:"view"`
	Period     string   `json:"period"`
	Theme      string   `json:"theme"`
	Format     string   `json:"format"`
	Filename   string   `json:"filename"`
	MimeType   string   `json:"mime_type"`
	Width      int      `json:"width"`
	Height     int      `json:"height"`
	ByteSize   int      `json:"byte_size"`
	DataBase64 string   `json:"data_base64"`
	Warnings   []string `json:"warnings"`
}

// ListRenderViews returns all offline Editorial Studio financial briefing view descriptors.
func (s *Service) ListRenderViews() ([]render.ViewSpec, error) {
	return render.ListViews(), nil
}

// RenderChartAsset renders any supported Editorial Studio view as PNG or SVG offline.
func (s *Service) RenderChartAsset(view, period, theme, format string, redact bool) (RenderChartExport, error) {
	view = strings.TrimSpace(view)
	theme = strings.ToLower(strings.TrimSpace(theme))
	if theme == "" {
		theme = render.ThemeLight
	}
	format = strings.ToLower(strings.TrimSpace(format))
	if format == "" {
		format = render.FormatPNG
	}
	var renderer *render.Service
	if s.rt.Dataset() == DatasetDemo {
		demo := ledger.Demo()
		st, err := store.OpenStore(":memory:")
		if err != nil {
			return RenderChartExport{}, err
		}
		defer st.Close()
		if err := st.Seed(demo.SeedData()); err != nil {
			return RenderChartExport{}, err
		}
		a := app.New(st, app.WithClock(demo.AsOf))
		renderer = render.NewService(a, render.WithClock(demo.AsOf), render.WithStore(st))
	} else {
		a, err := s.ReadApp()
		if err != nil {
			return RenderChartExport{}, err
		}
		opts := []render.Option{render.WithClock(s.rt.Clock())}
		if st, stErr := s.rt.Store(); stErr == nil && st != nil {
			opts = append(opts, render.WithStore(st))
		}
		renderer = render.NewService(a, opts...)
	}
	result, err := renderer.Render(context.Background(), render.RenderRequest{
		View: view, Period: strings.TrimSpace(period), Format: format, Theme: theme, RedactSensitive: redact,
	})
	if err != nil {
		return RenderChartExport{}, err
	}
	w, h := result.Width, result.Height
	if format == render.FormatPNG && (w == 0 || h == 0) {
		if cfg, decErr := png.DecodeConfig(bytes.NewReader(result.Data)); decErr == nil {
			w, h = cfg.Width, cfg.Height
		}
	}
	ext := "png"
	if format == render.FormatSVG {
		ext = "svg"
	}
	return RenderChartExport{
		View: view, Period: strings.TrimSpace(period), Theme: theme, Format: format,
		Filename:   fmt.Sprintf("yunshu-%s-%s.%s", view, theme, ext),
		MimeType:   result.MimeType,
		Width:      w,
		Height:     h,
		ByteSize:   len(result.Data),
		DataBase64: base64.StdEncoding.EncodeToString(result.Data),
		Warnings:   result.Warnings,
	}, nil
}
