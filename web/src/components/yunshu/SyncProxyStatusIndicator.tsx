import { useEffect, useState } from "react";
import { Shield } from "lucide-react";
import {
  SyncProxy,
  type ProxyConfigView,
  type ProxyProfileView,
  type ProxyTestResult,
  type TestProxyRequest,
} from "@/mygo";
import { EVENT_OPEN_SYNC_PROXY } from "@/components/yunshu/FloatingQuickDock";
import { cn } from "@/lib/utils";

export const EVENT_SYNC_PROXY_CHANGED = "yunshu:sync-proxy-changed";

export interface SyncProxyChangedDetail {
  config: ProxyConfigView;
  lastProbeOk?: boolean | null;
  lastLatencyMs?: number | null;
}

export type ProxyIndicatorDotState = "idle" | "bypass" | "ok" | "warn" | "error";

export interface ProxyIndicatorView {
  dotState: ProxyIndicatorDotState;
  label: string;
  ariaLabel: string;
}

function formatHostPort(profile: Pick<ProxyProfileView, "host" | "port" | "type">): string {
  if (profile.type === "direct") return "直连";
  if (!profile.host || profile.port <= 0) return profile.type.toUpperCase();
  const host = profile.host.includes(":") ? `[${profile.host}]` : profile.host;
  return `${host}:${profile.port}`;
}

export function dispatchSyncProxyChanged(detail: SyncProxyChangedDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent<SyncProxyChangedDetail>(EVENT_SYNC_PROXY_CHANGED, { detail }));
}

export function resolveProxyIndicatorState(
  config: ProxyConfigView | null,
  lastProbeOk: boolean | null,
  lastLatencyMs: number | null,
): ProxyIndicatorView {
  if (!config || !config.enabled) {
    return {
      dotState: "idle",
      label: "代理关闭",
      ariaLabel: "网络代理状态：代理关闭，点击前往代理设置",
    };
  }

  const activeProfile =
    config.profiles.find((p) => p.id === config.active_profile_id) ?? null;

  if (!activeProfile && config.active_profile_id !== "") {
    return {
      dotState: "warn",
      label: "代理未匹配",
      ariaLabel: "网络代理状态：代理未匹配，点击前往代理设置",
    };
  }

  if (!activeProfile || activeProfile.type === "direct") {
    if (lastProbeOk === false) {
      return {
        dotState: "error",
        label: "代理异常",
        ariaLabel: "网络代理状态：代理异常，点击前往代理设置",
      };
    }
    return {
      dotState: "bypass",
      label: "直连",
      ariaLabel: "网络代理状态：直连，点击前往代理设置",
    };
  }

  if (lastProbeOk === false) {
    return {
      dotState: "error",
      label: "代理异常",
      ariaLabel: "网络代理状态：代理异常，点击前往代理设置",
    };
  }

  const displayName = activeProfile.name.trim() || formatHostPort(activeProfile);
  const latencySuffix =
    typeof lastLatencyMs === "number" && Number.isFinite(lastLatencyMs) && lastLatencyMs >= 0
      ? ` · ${Math.round(lastLatencyMs)}ms`
      : "";
  const label = `${displayName}${latencySuffix}`;

  return {
    dotState: "ok",
    label,
    ariaLabel: `网络代理状态：${label}，点击前往代理设置`,
  };
}

export interface SyncProxyStatusIndicatorProps {
  variant?: "topbar" | "menu";
  onOpenSettings?: () => void;
  testId?: string;
  className?: string;
  fetchConfig?: () => Promise<ProxyConfigView>;
  probeConnection?: (req: TestProxyRequest) => Promise<ProxyTestResult>;
}

const defaultFetchConfig = () => SyncProxy.config();
const defaultProbeConnection = (req: TestProxyRequest) => SyncProxy.testConnection(req);

export interface ProxyIndicatorStateSnapshot {
  config: ProxyConfigView | null;
  lastProbeOk: boolean | null;
  lastLatencyMs: number | null;
}

export function createProxyIndicatorController(opts: {
  fetchConfig: () => Promise<ProxyConfigView>;
  probeConnection: (req: TestProxyRequest) => Promise<ProxyTestResult>;
  onState: (next: ProxyIndicatorStateSnapshot) => void;
}) {
  let disposed = false;
  let refreshEpoch = 0;
  let probeEpoch = 0;
  let state: ProxyIndicatorStateSnapshot = {
    config: null,
    lastProbeOk: null,
    lastLatencyMs: null,
  };

  const emit = (patch: Partial<ProxyIndicatorStateSnapshot>) => {
    if (disposed) return;
    state = { ...state, ...patch };
    opts.onState(state);
  };

  const probeActiveIfNeeded = async (cfg: ProxyConfigView, expectedProbeEpoch: number) => {
    if (!cfg.enabled || !cfg.active_profile_id) {
      if (!disposed && probeEpoch === expectedProbeEpoch) {
        emit({ lastProbeOk: null, lastLatencyMs: null });
      }
      return;
    }
    const active = cfg.profiles.find((p) => p.id === cfg.active_profile_id);
    if (!active || active.type === "direct") {
      if (!disposed && probeEpoch === expectedProbeEpoch) {
        emit({ lastProbeOk: null, lastLatencyMs: null });
      }
      return;
    }
    try {
      const res = await opts.probeConnection({ profile_id: cfg.active_profile_id });
      if (disposed || probeEpoch !== expectedProbeEpoch) return;
      emit({
        lastProbeOk: res.ok,
        lastLatencyMs: res.ok ? res.latency_ms : null,
      });
    } catch {
      if (disposed || probeEpoch !== expectedProbeEpoch) return;
      emit({ lastProbeOk: false, lastLatencyMs: null });
    }
  };

  const refresh = async () => {
    const currentRefreshEpoch = ++refreshEpoch;
    try {
      const cfg = await opts.fetchConfig();
      if (disposed || refreshEpoch !== currentRefreshEpoch) return;
      const currentProbeEpoch = ++probeEpoch;
      emit({ config: cfg });
      await probeActiveIfNeeded(cfg, currentProbeEpoch);
    } catch {
      // Ignore transient config load failures in shell chrome
    }
  };

  const handleChanged = (detail?: SyncProxyChangedDetail) => {
    if (disposed) return;
    if (!detail?.config) {
      void refresh();
      return;
    }
    refreshEpoch += 1;
    const currentProbeEpoch = ++probeEpoch;
    if (detail.lastProbeOk !== undefined) {
      emit({
        config: detail.config,
        lastProbeOk: detail.lastProbeOk,
        lastLatencyMs: detail.lastLatencyMs ?? null,
      });
    } else {
      emit({
        config: detail.config,
        lastProbeOk: null,
        lastLatencyMs: null,
      });
      void probeActiveIfNeeded(detail.config, currentProbeEpoch);
    }
  };

  const dispose = () => {
    disposed = true;
    refreshEpoch += 1;
    probeEpoch += 1;
  };

  return {
    refresh,
    handleChanged,
    dispose,
    getState: () => state,
  };
}

export function SyncProxyStatusIndicator({
  variant = "topbar",
  onOpenSettings,
  testId,
  className,
  fetchConfig = defaultFetchConfig,
  probeConnection = defaultProbeConnection,
}: SyncProxyStatusIndicatorProps) {
  const [snapshot, setSnapshot] = useState<ProxyIndicatorStateSnapshot>({
    config: null,
    lastProbeOk: null,
    lastLatencyMs: null,
  });

  useEffect(() => {
    const controller = createProxyIndicatorController({
      fetchConfig,
      probeConnection,
      onState: setSnapshot,
    });

    void controller.refresh();

    const onChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<SyncProxyChangedDetail> | undefined)?.detail;
      controller.handleChanged(detail);
    };

    const onFocus = () => {
      void controller.refresh();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void controller.refresh();
      }
    };

    window.addEventListener(EVENT_SYNC_PROXY_CHANGED, onChanged);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      controller.dispose();
      window.removeEventListener(EVENT_SYNC_PROXY_CHANGED, onChanged);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [fetchConfig, probeConnection]);

  const handleClick = () => {
    if (onOpenSettings) {
      onOpenSettings();
      return;
    }
    window.dispatchEvent(new CustomEvent(EVENT_OPEN_SYNC_PROXY, { detail: { focus: "sync" } }));
  };

  const view = resolveProxyIndicatorState(
    snapshot.config,
    snapshot.lastProbeOk,
    snapshot.lastLatencyMs,
  );

  if (variant === "menu") {
    return (
      <button
        type="button"
        data-testid={testId ?? "menu-proxy-indicator"}
        aria-label={view.ariaLabel}
        onClick={handleClick}
        className={cn(
          "flex min-h-9 w-full items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          className,
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <Shield className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
          <span className="ys-proxy-dot shrink-0" data-state={view.dotState} aria-hidden="true" />
          <span className="truncate">网络代理</span>
        </span>
        <span className="num max-w-36 shrink-0 truncate text-muted-foreground">{view.label}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      data-testid={testId ?? "topbar-proxy-indicator"}
      aria-label={view.ariaLabel}
      title={view.label}
      onClick={handleClick}
      className={cn(
        "hidden h-8 min-w-8 items-center gap-1.5 rounded-full border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:inline-flex",
        className,
      )}
    >
      <Shield className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
      <span className="ys-proxy-dot shrink-0" data-state={view.dotState} aria-hidden="true" />
      <span className="num max-w-36 truncate">{view.label}</span>
    </button>
  );
}
