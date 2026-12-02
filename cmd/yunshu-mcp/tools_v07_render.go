package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"yunshu/internal/app"
	"yunshu/internal/model"
	"yunshu/internal/render"
)

const (
	toolRenderViews = "yunshu.render.views"
	toolRenderChart = "yunshu.render.chart"

	maxInlineImageBytes = 2 << 20 // 2 MiB inline MCP image cap
)

func v07RenderTools() []registeredTool {
	return []registeredTool{
		{
			def: ToolDefinition{
				Name:        toolRenderViews,
				Description: "List all 8 built-in read-only Editorial Studio financial chart views supported by yunshu.render.chart. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{}),
				Annotations: ToolAnnotations{
					Title:             "List Financial Chart Views (Read-Only)",
					ReadOnlyHint:      true,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "R",
					HumanConfirmation: false,
				},
			},
			handler: handleRenderViews,
		},
		{
			def: ToolDefinition{
				Name:        toolRenderChart,
				Description: "Render a read-only Editorial Studio financial chart (SVG or @2x PNG) from live ledger/planning data. Automatically redacts sensitive fields when allow_sensitive=false, enforces account resource scope and allow_render policy, and attaches a native MCP image content block for PNG renders. [permission_level=R; human_confirmation=false]",
				InputSchema: objectSchema(map[string]any{
					"view": map[string]any{
						"type": "string",
						"enum": []string{
							string(render.ViewMonthlyOverview),
							string(render.ViewCategoryBreakdown),
							string(render.ViewCashflowTrend),
							string(render.ViewBalanceSheet),
							string(render.ViewShockRunway),
							string(render.ViewGoalsProgress),
							string(render.ViewSubscriptionsCalendar),
							string(render.ViewVenturesOverview),
						},
					},
					"period":        map[string]any{"type": "string", "description": "Optional YYYY-MM target period (defaults to current month)"},
					"months":        map[string]any{"type": "integer", "minimum": render.MinMonths, "maximum": render.MaxMonths},
					"format":        map[string]any{"type": "string", "enum": []string{render.FormatPNG, render.FormatSVG}},
					"theme":         map[string]any{"type": "string", "enum": []string{render.ThemeLight, render.ThemeDark}},
					"width":         map[string]any{"type": "integer", "minimum": render.MinWidth, "maximum": render.MaxWidth},
					"out_path":      map[string]any{"type": "string", "description": "Optional safe output file path (.png or .svg)"},
					"include_image": map[string]any{"type": "boolean", "description": "Attach native MCP image content block for PNG outputs (default true)"},
					"account_ids":   map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
				}, "view"),
				Annotations: ToolAnnotations{
					Title:             "Render Financial Chart (Read-Only)",
					ReadOnlyHint:      true,
					DestructiveHint:   false,
					IdempotentHint:    true,
					OpenWorldHint:     false,
					PermissionLevel:   "R",
					HumanConfirmation: false,
				},
			},
			handler: handleRenderChart,
		},
	}
}

type renderViewsData struct {
	Views []render.ViewSpec `json:"views"`
	Total int               `json:"total"`
}

func handleRenderViews(_ context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	var args struct{}
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, "render.views", "render-v1", err)
	}
	views := render.ListViews()
	data := renderViewsData{
		Views: views,
		Total: len(views),
	}
	env := makeSuccessEnvelope(asOf, model.StateComplete, "render.views", "render-v1", model.EmptyCoverage(), &data, nil, nil)
	return s.packEnvelopeResult(env, false)
}

type renderChartArgs struct {
	View         string   `json:"view"`
	Period       string   `json:"period,omitempty"`
	Months       int      `json:"months,omitempty"`
	Format       string   `json:"format,omitempty"`
	Theme        string   `json:"theme,omitempty"`
	Width        int      `json:"width,omitempty"`
	OutPath      string   `json:"out_path,omitempty"`
	IncludeImage *bool    `json:"include_image,omitempty"`
	AccountIDs   []string `json:"account_ids,omitempty"`
}

type renderChartData struct {
	View           string         `json:"view"`
	Title          string         `json:"title"`
	Format         string         `json:"format"`
	MimeType       string         `json:"mime_type"`
	Theme          string         `json:"theme"`
	Width          int            `json:"width"`
	Height         int            `json:"height"`
	Bytes          int64          `json:"bytes"`
	SHA256         string         `json:"sha256"`
	OutPath        string         `json:"out_path,omitempty"`
	ImageIncluded  bool           `json:"image_included"`
	SVG            string         `json:"svg,omitempty"`
	SummaryMetrics map[string]any `json:"summary_metrics"`
}

func validateSafeRenderOutPath(rawPath, expectedFormat string) (string, error) {
	trimmed := strings.TrimSpace(rawPath)
	if trimmed == "" {
		return "", nil
	}
	if strings.ContainsRune(trimmed, '\x00') {
		return "", app.NewError(app.CodeInvalidArgument, false, "out_path 包含非法空字符")
	}
	for _, seg := range strings.Split(filepath.ToSlash(trimmed), "/") {
		if seg == ".." {
			return "", app.NewError(app.CodeInvalidArgument, false, "out_path 禁止包含路径穿越段 '..'")
		}
	}
	clean := filepath.Clean(trimmed)
	ext := strings.ToLower(filepath.Ext(clean))
	wantExt := "." + expectedFormat
	if ext != wantExt {
		return "", app.NewError(app.CodeInvalidArgument, false, fmt.Sprintf("out_path 扩展名必须为 %s，收到 %q", wantExt, ext))
	}
	return clean, nil
}

func handleRenderChart(ctx context.Context, s *Server, rawArgs json.RawMessage) callToolResult {
	asOf := s.now()
	const scopePrefix = "render.chart"
	const formula = "render-v1"

	if !s.policy.RenderAllowed() {
		return s.errorToolResult(asOf, scopePrefix, formula,
			app.NewError(app.CodePermissionDenied, false, "当前会话未授权图表渲染工具 yunshu.render.chart (allow_render=false)"))
	}

	var args renderChartArgs
	if err := decodeStrictArgs(rawArgs, &args); err != nil {
		return s.errorToolResult(asOf, scopePrefix, formula, err)
	}

	effectiveAccounts, err := s.intersectAccountScope(args.AccountIDs)
	if err != nil {
		return s.errorToolResult(asOf, scopePrefix, formula, err)
	}

	reqFormat := strings.ToLower(strings.TrimSpace(args.Format))
	if reqFormat == "" {
		reqFormat = render.FormatPNG
	}
	cleanOutPath, err := validateSafeRenderOutPath(args.OutPath, reqFormat)
	if err != nil {
		return s.errorToolResult(asOf, scopePrefix, formula, err)
	}

	svc := render.NewService(s.app, render.WithClock(s.clock), render.WithStore(s.store))
	res, err := svc.Render(ctx, render.RenderRequest{
		View:            args.View,
		Period:          args.Period,
		Months:          args.Months,
		Format:          reqFormat,
		Theme:           args.Theme,
		Width:           args.Width,
		RedactSensitive: !s.policy.AllowSensitive,
		AccountIDs:      effectiveAccounts,
	})
	if err != nil {
		if errors.Is(err, render.ErrInvalidRenderRequest) {
			return s.errorToolResult(asOf, scopePrefix, formula, app.NewError(app.CodeInvalidArgument, false, err.Error()))
		}
		return s.errorToolResult(asOf, scopePrefix, formula, err)
	}

	if cleanOutPath != "" {
		if mkErr := os.MkdirAll(filepath.Dir(cleanOutPath), 0o755); mkErr != nil {
			return s.errorToolResult(asOf, res.DataScope, formula, mkErr)
		}
		if wErr := os.WriteFile(cleanOutPath, res.Data, 0o600); wErr != nil {
			return s.errorToolResult(asOf, res.DataScope, formula, wErr)
		}
	}

	includeImage := true
	if args.IncludeImage != nil {
		includeImage = *args.IncludeImage
	}

	var extraBlocks []contentBlock
	imageIncluded := false
	if res.Format == render.FormatPNG && includeImage && len(res.Data) <= maxInlineImageBytes {
		extraBlocks = append(extraBlocks, contentBlock{
			Type:     "image",
			Data:     base64.StdEncoding.EncodeToString(res.Data),
			MimeType: "image/png",
		})
		imageIncluded = true
	}

	svgText := ""
	if res.Format == render.FormatSVG && len(res.Data) <= maxInlineImageBytes {
		svgText = string(res.Data)
	}

	data := renderChartData{
		View:           res.View,
		Title:          res.Title,
		Format:         res.Format,
		MimeType:       res.MimeType,
		Theme:          res.Theme,
		Width:          res.Width,
		Height:         res.Height,
		Bytes:          res.Bytes,
		SHA256:         res.SHA256,
		OutPath:        cleanOutPath,
		ImageIncluded:  imageIncluded,
		SVG:            svgText,
		SummaryMetrics: res.SummaryMetrics,
	}
	env := makeSuccessEnvelope(asOf, model.StateComplete, res.DataScope, formula, model.EmptyCoverage(), &data, nil, res.Warnings)
	return s.packEnvelopeWithBlocks(env, false, extraBlocks...)
}
