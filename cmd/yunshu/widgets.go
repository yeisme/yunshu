package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"time"
	"yunshu/internal/cli"
	"yunshu/internal/store"
	"yunshu/internal/widgets"
)

func (r *completeRunner) cmdWidgets(ctx context.Context, args []string) int {
	if len(args) == 0 || args[0] == "help" || args[0] == "--help" {
		r.usage("widgets")
		return cli.ExitOK
	}
	switch args[0] {
	case "refresh":
		return r.widgetsRefresh(ctx, args[1:])
	case "status":
		return r.widgetsStatus(ctx, args[1:])
	default:
		return r.invalid("未知 widgets 子命令")
	}
}

func (r *completeRunner) widgetManager() (*widgets.Manager, func() error, error) {
	p, err := r.resolveDBPath()
	if err != nil {
		return nil, nil, err
	}
	st, err := store.OpenStore(p)
	if err != nil {
		return nil, nil, err
	}
	m, err := widgets.NewManager(st, widgets.ManagerOptions{Clock: r.clock, Producer: widgets.ProducerCLI})
	if err != nil {
		st.Close()
		return nil, nil, err
	}
	return m, st.Close, nil
}

func (r *completeRunner) widgetsRefresh(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("widgets refresh", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var force bool
	var timeout time.Duration
	fs.BoolVar(&force, "force", false, "force refresh")
	fs.DurationVar(&timeout, "timeout", 5*time.Second, "refresh timeout")
	if err := fs.Parse(reorderComplete(args, map[string]bool{"force": true})); err != nil {
		return r.invalid(err.Error())
	}
	if fs.NArg() > 0 {
		return r.invalid("refresh 参数无效")
	}
	if timeout <= 0 || timeout > 30*time.Second {
		return r.invalid("--timeout 必须在 1ns 到 30s 之间")
	}
	m, closeFn, err := r.widgetManager()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	c, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	out, err := m.RefreshIfChanged(c, widgets.RefreshOptions{Trigger: "manual", Force: force})
	if err != nil {
		return r.fail(err)
	}
	data := map[string]any{"path": out.Path, "changed": out.Changed, "content_rev": out.ContentRev, "generated_at": out.GeneratedAt, "privacy_masked": out.Snapshot.PrivacyMasked, "duration_ms": out.DurationMS, "trigger": "manual"}
	return r.emitOrPrint(data, "widgets.refresh", func() {
		fmt.Fprintf(r.stdout, "快照已同步 · rev %s · 生成于 %s · 遮罩 %s\n", out.ContentRev, out.GeneratedAt, map[bool]string{true: "开", false: "关"}[out.Snapshot.PrivacyMasked])
	})
}

func (r *completeRunner) widgetsStatus(ctx context.Context, args []string) int {
	fs := flag.NewFlagSet("widgets status", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var check bool
	fs.BoolVar(&check, "check", false, "check freshness")
	if err := fs.Parse(reorderComplete(args, map[string]bool{"check": true})); err != nil {
		return r.invalid(err.Error())
	}
	if fs.NArg() > 0 {
		return r.invalid("status 参数无效")
	}
	m, closeFn, err := r.widgetManager()
	if err != nil {
		return r.fail(err)
	}
	defer closeFn()
	s, err := m.Status(ctx)
	if err != nil {
		return r.fail(err)
	}
	data := map[string]any{"path": s.Path, "exists": s.Exists, "generated_at": s.GeneratedAt, "age_sec": s.AgeSec, "content_rev": s.ContentRev, "current_content_rev": s.CurrentContentRev, "in_sync": s.InSync, "privacy_masked": s.PrivacyMasked, "dirty": s.Dirty, "mode": s.Mode, "last_refresh": s.LastRefresh}
	code := r.emitOrPrint(data, "widgets.status", func() {
		fmt.Fprintf(r.stdout, "快照状态 · rev %s · 同步 %t · dirty %t\n", s.ContentRev, s.InSync, s.Dirty)
	})
	if check && !s.InSync {
		return cli.ExitRetryable
	}
	return code
}
