package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"yunshu/internal/agentauth"
	"yunshu/internal/app"
	"yunshu/internal/cli"
	"yunshu/internal/render"
)

type cliRenderOutput struct {
	Path           string         `json:"path"`
	View           string         `json:"view"`
	Title          string         `json:"title"`
	Format         string         `json:"format"`
	MimeType       string         `json:"mime_type"`
	Theme          string         `json:"theme"`
	Width          int            `json:"width"`
	Height         int            `json:"height"`
	Bytes          int64          `json:"bytes"`
	SHA256         string         `json:"sha256"`
	DataScope      string         `json:"data_scope"`
	AsOf           string         `json:"as_of"`
	SummaryMetrics map[string]any `json:"summary_metrics"`
	Warnings       []string       `json:"warnings"`
}

func (r *completeRunner) cmdRender(ctx context.Context, args []string, authRes *agentauth.AuthenticateResult) int {
	if len(args) == 0 || hasCompleteHelp(args) || args[0] == "help" {
		r.usage("render")
		return cli.ExitOK
	}
	if args[0] == "list" {
		return r.renderList(args[1:])
	}
	return r.renderView(ctx, args[0], args[1:], authRes)
}

func (r *completeRunner) renderList(args []string) int {
	fs := flag.NewFlagSet("render list", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	if handled, code := r.parseCompleteFlags(fs, args, nil, func() { r.usage("render") }); handled {
		return code
	}
	views := render.ListViews()
	if r.json {
		return r.emit(map[string]any{
			"views": views,
			"total": len(views),
		}, "render.list")
	}
	for _, v := range views {
		fmt.Fprintf(r.stdout, "%s\t%s\t%s\n", v.View, v.Title, v.Description)
	}
	fmt.Fprintf(r.stdout, "共 %d 个视图\n", len(views))
	return cli.ExitOK
}

func (r *completeRunner) renderView(ctx context.Context, view string, args []string, authRes *agentauth.AuthenticateResult) int {
	fs := flag.NewFlagSet("render "+view, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var period, format, theme, outPath, accounts string
	var months, width int
	var redact bool
	fs.StringVar(&period, "period", "", "YYYY-MM")
	fs.IntVar(&months, "months", render.DefaultMonths, "months (3..12)")
	fs.StringVar(&format, "format", render.FormatPNG, "png|svg")
	fs.StringVar(&theme, "theme", render.ThemeLight, "light|dark")
	fs.IntVar(&width, "width", render.DefaultWidth, "width (600..2400)")
	fs.StringVar(&outPath, "out", "", "output file path")
	fs.StringVar(&accounts, "accounts", "", "optional comma-separated account IDs")
	fs.BoolVar(&redact, "redact", false, "redact sensitive merchant/note/account fields")
	if handled, code := r.parseCompleteFlags(fs, args, map[string]bool{"redact": true}, func() { r.usage("render") }); handled {
		return code
	}

	reqAccounts := splitCSVFlags(accounts)
	if authRes != nil && authRes.Authenticated {
		if !authRes.AllowSensitive {
			redact = true
		}
		if len(authRes.AccountIDs) > 0 {
			if len(reqAccounts) == 0 {
				reqAccounts = authRes.AccountIDs
			} else {
				allowed := map[string]bool{}
				for _, id := range authRes.AccountIDs {
					allowed[id] = true
				}
				var intersected []string
				for _, id := range reqAccounts {
					if !allowed[id] {
						return r.fail(app.NewError(app.CodePermissionDenied, false, fmt.Sprintf("agent key does not permit account %q", id)))
					}
					intersected = append(intersected, id)
				}
				reqAccounts = intersected
			}
		}
	}

	a, st, closeFn, err := r.openWithStore()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()

	svc := render.NewService(a, render.WithClock(r.clock), render.WithStore(st))
	res, err := svc.Render(ctx, render.RenderRequest{
		View:            view,
		Period:          period,
		Months:          months,
		Format:          format,
		Theme:           theme,
		Width:           width,
		RedactSensitive: redact,
		AccountIDs:      reqAccounts,
	})
	if err != nil {
		if errors.Is(err, render.ErrInvalidRenderRequest) {
			return r.fail(app.NewError(app.CodeInvalidArgument, false, err.Error()))
		}
		return r.fail(err)
	}

	targetPath := strings.TrimSpace(outPath)
	if targetPath == "" {
		ts := r.now().Format("20060102-150405")
		targetPath = filepath.Join(os.TempDir(), fmt.Sprintf("yunshu-render-%s-%s.%s", res.View, ts, res.Format))
	}
	if err := os.MkdirAll(filepath.Dir(targetPath), 0o755); err != nil {
		return r.fail(err)
	}
	if err := os.WriteFile(targetPath, res.Data, 0o600); err != nil {
		return r.fail(err)
	}

	out := cliRenderOutput{
		Path:           targetPath,
		View:           res.View,
		Title:          res.Title,
		Format:         res.Format,
		MimeType:       res.MimeType,
		Theme:          res.Theme,
		Width:          res.Width,
		Height:         res.Height,
		Bytes:          res.Bytes,
		SHA256:         res.SHA256,
		DataScope:      res.DataScope,
		AsOf:           res.AsOf,
		SummaryMetrics: res.SummaryMetrics,
		Warnings:       res.Warnings,
	}
	if r.json {
		return r.emit(out, res.DataScope)
	}
	fmt.Fprintf(r.stdout, "%s\t%s\t%dx%d\t%d bytes\t%s\n", out.Path, out.Format, out.Width, out.Height, out.Bytes, out.SHA256[:12])
	for _, w := range out.Warnings {
		fmt.Fprintf(r.stdout, "warning: %s\n", w)
	}
	return cli.ExitOK
}
