import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  Copy,
  Download,
  RefreshCw,
  Search,
  Terminal,
} from "lucide-react";
import { Diagnostics, type DiagnosticsStatus, type LogEntry } from "@/mygo";
import { useClientLogs } from "@/lib/logger";
import { timeHM } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

const LEVEL_BADGE: Record<string, string> = {
  DEBUG: "border-border bg-muted/50 text-muted-foreground",
  INFO: "border-info/35 bg-info-bg text-info-text",
  WARN: "border-warning/40 bg-[var(--state-warning-bg)] text-warning",
  ERROR: "border-negative/40 bg-negative-bg text-negative",
};

interface MergedLogItem {
  key: string;
  ts: string;
  level: string;
  component: string;
  event: string;
  msg: string;
  duration_ms?: number;
  error_code?: string;
  attrs?: Record<string, unknown>;
  origin: "backend" | "ui";
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * 运行日志与脱敏诊断面板（Settings -> 高级）：
 * 默认收起为单行摘要；展开后可查看脱敏后的 Go/前端结构化日志、切换级别并导出诊断包。
 */
export function DiagnosticsSection({ onAnnounce }: { onAnnounce?: (msg: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [status, setStatus] = useState<DiagnosticsStatus | null>(null);
  const [backendLogs, setBackendLogs] = useState<LogEntry[]>([]);
  const [levelFilter, setLevelFilter] = useState<"ALL" | "INFO" | "WARN" | "ERROR" | "DEBUG">("ALL");
  const [componentFilter, setComponentFilter] = useState("all");
  const [keyword, setKeyword] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [exportedFeedback, setExportedFeedback] = useState("");
  const [copiedPath, setCopiedPath] = useState(false);

  const clientLogs = useClientLogs();

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [st, logsRes] = await Promise.all([
        Diagnostics.getStatus(),
        Diagnostics.listLogs({ limit: 200 }),
      ]);
      setStatus(st);
      setBackendLogs(logsRes.items ?? []);
    } catch {
      // Non-blocking in degraded environments.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const mergedLogs = useMemo<MergedLogItem[]>(() => {
    const backend: MergedLogItem[] = backendLogs.map((l, idx) => ({
      key: `go:${l.ts}:${idx}`,
      ts: l.ts,
      level: l.level.toUpperCase(),
      component: l.component || "core",
      event: l.event || "",
      msg: l.msg || "",
      duration_ms: l.duration_ms,
      error_code: l.error_code,
      attrs: l.attrs,
      origin: "backend",
    }));
    const ui: MergedLogItem[] = clientLogs.map((l) => ({
      key: `ui:${l.id}`,
      ts: l.ts,
      level: l.level,
      component: l.component,
      event: l.event,
      msg: l.msg,
      duration_ms: l.duration_ms,
      error_code: l.error_code,
      attrs: l.attrs,
      origin: "ui",
    }));
    return [...ui, ...backend].sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
  }, [backendLogs, clientLogs]);

  const components = useMemo(() => {
    const set = new Set<string>();
    for (const it of mergedLogs) set.add(it.component);
    return ["all", ...Array.from(set).sort()];
  }, [mergedLogs]);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return mergedLogs.filter((it) => {
      if (levelFilter !== "ALL" && it.level !== levelFilter) return false;
      if (componentFilter !== "all" && it.component !== componentFilter) return false;
      if (kw) {
        const hay = `${it.msg} ${it.event} ${it.component} ${it.error_code ?? ""}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  }, [mergedLogs, levelFilter, componentFilter, keyword]);

  const errorWarnCount = useMemo(
    () => mergedLogs.filter((it) => it.level === "ERROR" || it.level === "WARN").length,
    [mergedLogs],
  );

  const handleToggleDebug = async (nextLevel: "INFO" | "DEBUG") => {
    try {
      const next = await Diagnostics.setLogLevel(nextLevel);
      setStatus(next);
      onAnnounce?.(`运行日志级别已切换为 ${next.level}`);
      await refresh();
    } catch {
      // ignore
    }
  };

  const handleExportBundle = async () => {
    try {
      const bundle = await Diagnostics.exportBundle();
      const payload = {
        ...bundle,
        client_logs: clientLogs.slice(0, 100),
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `yunshu-diagnostics-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setExportedFeedback("已导出脱敏诊断包（不含账目金额、商户名与密钥）");
      onAnnounce?.("已导出脱敏诊断包");
      window.setTimeout(() => setExportedFeedback(""), 4000);
    } catch {
      setExportedFeedback("导出失败，请稍后重试");
    }
  };

  const handleCopyPath = async () => {
    if (!status?.log_file_path) return;
    try {
      await navigator.clipboard.writeText(status.log_file_path);
      setCopiedPath(true);
      window.setTimeout(() => setCopiedPath(false), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <section id="settings-diagnostics" className="py-2" data-testid="advanced-diagnostics-section">
      <h2 className="m-0">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls="settings-diagnostics-panel"
          data-testid="toggle-diagnostics-section"
          onClick={() => {
            const next = !expanded;
            setExpanded(next);
            if (next) void refresh();
            onAnnounce?.(next ? "已展开运行日志与诊断工具" : "运行日志与诊断已收起");
          }}
          className="-mx-2 flex min-h-12 w-[calc(100%+1rem)] items-center justify-between gap-4 rounded-md px-2 py-2.5 text-left transition-colors hover:bg-muted/50"
        >
          <span className="flex min-w-0 flex-1 items-start gap-2.5">
            <Terminal className="mt-0.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm font-semibold text-foreground">
                {expanded ? "运行日志与诊断导出" : "运行日志与诊断 · 点此展开"}
              </span>
              <span className="num truncate text-xs font-normal text-muted-foreground">
                级别 {status?.level ?? "INFO"} · 缓冲 {mergedLogs.length} 条
                {errorWarnCount > 0 ? ` · ${errorWarnCount} 条告警/错误` : " · 暂无异常"}
              </span>
            </span>
          </span>
          <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground">
            {expanded ? "收起" : "展开"}
            <ChevronDown
              className={cn("size-4 transition-transform duration-150", expanded && "rotate-180")}
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </span>
        </button>
      </h2>

      {expanded && (
        <div
          id="settings-diagnostics-panel"
          data-testid="diagnostics-expanded-panel"
          className="mt-2 flex flex-col gap-3 border-t border-border pt-4"
        >
          {/* 顶部工具与级别控制 */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="num">
                日志路径：<span className="font-mono text-foreground">{status?.log_file_path || "内存模式"}</span>
              </span>
              {status && status.log_file_size > 0 && (
                <span className="num">({formatBytes(status.log_file_size)})</span>
              )}
              {status?.log_file_path && (
                <button
                  type="button"
                  onClick={() => void handleCopyPath()}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  {copiedPath ? <Check className="size-3 text-positive" aria-hidden="true" /> : <Copy className="size-3" aria-hidden="true" />}
                  {copiedPath ? "已复制" : "复制路径"}
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-0.5 rounded-md bg-muted p-0.5" role="group" aria-label="日志级别切换">
                {(["INFO", "DEBUG"] as const).map((lvl) => {
                  const active = (status?.level ?? "INFO") === lvl;
                  return (
                    <button
                      key={lvl}
                      type="button"
                      aria-pressed={active}
                      onClick={() => void handleToggleDebug(lvl)}
                      className={cn(
                        "rounded-sm px-2 py-0.5 font-mono text-[11px] font-medium transition-colors",
                        active ? "bg-background text-foreground shadow-sm dark:bg-foreground/15" : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {lvl}
                    </button>
                  );
                })}
              </div>
              <Button type="button" size="xs" variant="outline" onClick={() => void refresh()} disabled={loading}>
                <RefreshCw className="size-3" aria-hidden="true" />
                {loading ? "刷新中…" : "刷新"}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => void handleExportBundle()}
                data-testid="diagnostics-export-btn"
              >
                <Download className="size-3" aria-hidden="true" />
                导出脱敏诊断包
              </Button>
            </div>
          </div>

          {exportedFeedback && (
            <p role="status" aria-live="polite" className="text-xs font-medium text-positive">
              {exportedFeedback}
            </p>
          )}

          {/* 过滤器 */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-0.5 rounded-md bg-muted p-0.5" role="group" aria-label="按级别筛选日志">
              {(["ALL", "INFO", "WARN", "ERROR", "DEBUG"] as const).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  aria-pressed={levelFilter === lvl}
                  onClick={() => setLevelFilter(lvl)}
                  className={cn(
                    "rounded-sm px-2 py-0.5 text-[11px] font-medium transition-colors",
                    levelFilter === lvl ? "bg-background text-foreground shadow-sm dark:bg-foreground/15" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {lvl === "ALL" ? "全部" : lvl}
                </button>
              ))}
            </div>
            <select
              aria-label="按模块筛选日志"
              value={componentFilter}
              onChange={(e) => setComponentFilter(e.target.value)}
              className="h-8 rounded-md border border-border bg-background px-2 text-xs text-foreground"
            >
              {components.map((c) => (
                <option key={c} value={c}>
                  {c === "all" ? "全部模块" : c}
                </option>
              ))}
            </select>
            <div className="relative min-w-40 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="搜索事件、错误码或消息…"
                aria-label="搜索运行日志"
                className="h-8 pl-8 text-xs"
              />
            </div>
          </div>

          {/* 日志列表 */}
          {filtered.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
              当前筛选条件下暂无日志记录；敏感凭据与明文金额已自动脱敏。
            </p>
          ) : (
            <ul className="max-h-72 divide-y divide-border/80 overflow-y-auto rounded-lg border border-border font-mono text-xs" data-testid="diagnostics-log-list">
              {filtered.slice(0, 80).map((item) => {
                const open = selectedKey === item.key;
                const badgeCls = LEVEL_BADGE[item.level] ?? LEVEL_BADGE.INFO;
                return (
                  <li key={item.key} className="flex flex-col">
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => setSelectedKey(open ? null : item.key)}
                      className="flex min-h-9 w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-muted/40"
                    >
                      <span className="num shrink-0 text-[11px] text-muted-foreground">{timeHM(item.ts)}</span>
                      <span className={cn("shrink-0 rounded border px-1.5 py-0 text-[10px] font-medium", badgeCls)}>
                        {item.level}
                      </span>
                      <span className="shrink-0 rounded bg-muted px-1.5 py-0 text-[10px] text-muted-foreground">
                        {item.component}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-sans text-xs text-foreground">{item.msg}</span>
                      {item.duration_ms != null && (
                        <span className="num shrink-0 text-[11px] text-muted-foreground">{item.duration_ms}ms</span>
                      )}
                    </button>
                    {open && (
                      <pre className="overflow-x-auto border-t border-border/60 bg-muted/20 p-2.5 text-[11px] leading-relaxed text-muted-foreground">
                        {JSON.stringify(
                          {
                            ts: item.ts,
                            origin: item.origin,
                            event: item.event,
                            error_code: item.error_code,
                            attrs: item.attrs,
                          },
                          null,
                          2,
                        )}
                      </pre>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
