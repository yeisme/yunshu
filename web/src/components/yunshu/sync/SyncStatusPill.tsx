import { useCallback, useEffect, useState } from "react";
import { Cloud, RefreshCw, AlertTriangle } from "@/lib/ink-icons";
import { CloudOff, Radio } from "lucide-react";
import { Sync, SyncHost, type HostStatus, type SyncStatus } from "@/mygo";
import { useWorkspace } from "@/lib/go";
import { EVENT_MOBILE_PULL_REFRESH } from "@/components/yunshu/mobile/MobilePullToRefresh";
import { MorphingStatusDot, type StatusDotState } from "@/components/yunshu/motion/FeedbackMotion";
import { cn } from "@/lib/utils";

export const EVENT_SYNC_STATE_CHANGED = "yunshu:sync-state-changed";

export function isSyncPaired(syncStatus: SyncStatus | null): boolean {
  if (!syncStatus) return false;
  return (
    syncStatus.mode === "paired" &&
    Boolean(syncStatus.hub_url?.trim()) &&
    syncStatus.status !== "disconnected"
  );
}

export function dispatchSyncStateChanged(): void {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(EVENT_SYNC_STATE_CHANGED));
  }
}

export interface SyncOverviewSnapshot {
  syncStatus: SyncStatus | null;
  hostStatus: HostStatus | null;
  openConflictsCount: number;
  syncing: boolean;
  refreshSyncState: () => Promise<void>;
  triggerPushPull: () => Promise<void>;
}

/**
 * 全局同步状态订阅：
 * - 静默读取本机 Sync.status() 与 SyncHost.status()，异常时不阻塞 UI 或抛出控制台错误；
 * - 监听移动端下拉刷新事件 `yunshu:mobile-pull-refresh`，在已配对状态下顺带触发增量 E2EE 双向同步。
 */
export function useSyncOverview(): SyncOverviewSnapshot {
  const { version, refresh } = useWorkspace();
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [hostStatus, setHostStatus] = useState<HostStatus | null>(null);
  const [syncing, setSyncing] = useState(false);

  const refreshSyncState = useCallback(async () => {
    try {
      const [s, h] = await Promise.all([
        Sync.status().catch(() => null),
        SyncHost.status().catch(() => null),
      ]);
      setSyncStatus(s);
      setHostStatus(h);
    } catch {
      // keep silent in preview/offline environments
    }
  }, []);

  useEffect(() => {
    void refreshSyncState();
  }, [refreshSyncState, version]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onChanged = () => {
      void refreshSyncState();
    };
    window.addEventListener(EVENT_SYNC_STATE_CHANGED, onChanged);
    return () => window.removeEventListener(EVENT_SYNC_STATE_CHANGED, onChanged);
  }, [refreshSyncState]);

  const triggerPushPull = useCallback(async () => {
    if (!isSyncPaired(syncStatus) || syncing) return;
    setSyncing(true);
    try {
      await Sync.pushPull();
      await refresh();
      await refreshSyncState();
      dispatchSyncStateChanged();
    } catch {
      await refreshSyncState();
    } finally {
      setSyncing(false);
    }
  }, [syncStatus, syncing, refresh, refreshSyncState]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPullRefresh = () => {
      if (isSyncPaired(syncStatus)) {
        void triggerPushPull();
      }
    };
    window.addEventListener(EVENT_MOBILE_PULL_REFRESH, onPullRefresh);
    return () => window.removeEventListener(EVENT_MOBILE_PULL_REFRESH, onPullRefresh);
  }, [syncStatus, triggerPushPull]);

  return {
    syncStatus,
    hostStatus,
    openConflictsCount: syncStatus?.open_conflicts_count ?? 0,
    syncing,
    refreshSyncState,
    triggerPushPull,
  };
}

export function formatSyncCompactLabel(
  syncStatus: SyncStatus | null,
  hostStatus: HostStatus | null,
  syncing: boolean,
): { label: string; tone: "positive" | "warning" | "muted" | "primary" } {
  if (syncing) return { label: "同步中…", tone: "primary" };
  const conflicts = syncStatus?.open_conflicts_count ?? 0;
  if (conflicts > 0) return { label: `${conflicts} 条同步冲突`, tone: "warning" };
  if (isSyncPaired(syncStatus) && syncStatus) {
    if (syncStatus.last_error) return { label: "同步待重试", tone: "warning" };
    if (syncStatus.pending_push_count > 0) {
      return { label: `待同步 ${syncStatus.pending_push_count}`, tone: "primary" };
    }
    return { label: syncStatus.hub_name ? `已连 ${syncStatus.hub_name}` : "多端已同步", tone: "positive" };
  }
  if (hostStatus?.running) {
    return { label: `宿主机运行中 (${hostStatus.device_count})`, tone: "positive" };
  }
  return { label: "多端同步", tone: "muted" };
}

/**
 * 紧凑同步状态胶囊：用于桌面顶栏右侧与移动端「更多」抽屉内一键直达同步中心。
 */
export function SyncStatusPill({
  syncStatus,
  hostStatus,
  syncing,
  variant = "topbar",
  onOpenSyncSettings,
}: {
  syncStatus: SyncStatus | null;
  hostStatus: HostStatus | null;
  syncing: boolean;
  variant?: "topbar" | "drawer";
  onOpenSyncSettings: () => void;
}) {
  const { label, tone } = formatSyncCompactLabel(syncStatus, hostStatus, syncing);
  const conflicts = syncStatus?.open_conflicts_count ?? 0;
  const isPaired = isSyncPaired(syncStatus);
  const isHosting = Boolean(hostStatus?.running);

  const Icon =
    conflicts > 0
      ? AlertTriangle
      : syncing
        ? RefreshCw
        : isHosting && !isPaired
          ? Radio
          : isPaired
            ? Cloud
            : CloudOff;

  const toneIconClass =
    tone === "positive"
      ? "text-positive"
      : tone === "warning"
        ? "text-warning"
        : tone === "primary"
          ? "text-primary"
          : "text-muted-foreground";

  if (variant === "drawer") {
    const drawerRightLabel =
      !isPaired && !isHosting && !syncing && conflicts === 0 ? "未开启" : label;
    return (
      <button
        type="button"
        data-testid="mobile-more-sync-status"
        onClick={onOpenSyncSettings}
        className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-border-hairline bg-card px-3 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <span className="flex min-w-0 items-center gap-2">
          <Icon className={cn("size-4 shrink-0", toneIconClass)} strokeWidth={1.75} aria-hidden="true" />
          <span className="truncate">多端同步</span>
        </span>
        <span
          className={cn(
            "num shrink-0 text-2xs",
            tone === "warning" ? "font-semibold text-warning" : tone === "positive" ? "text-positive" : "text-muted-foreground",
          )}
        >
          {drawerRightLabel}
        </span>
      </button>
    );
  }

  const dotState: StatusDotState =
    conflicts > 0
      ? "warn"
      : syncing
        ? "syncing"
        : isPaired || isHosting
          ? "ok"
          : "idle";

  return (
    <button
      type="button"
      data-testid="topbar-sync-pill"
      onClick={onOpenSyncSettings}
      aria-label={`多端同步状态：${label}，点击打开同步中心`}
      title={`多端同步：${label}`}
      className={cn(
        "hidden h-8 cursor-pointer items-center gap-1.5 rounded-md border bg-background px-2.5 text-xs transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none lg:inline-flex",
        tone === "warning" ? "border-warning/40 text-warning" : "border-border text-foreground",
      )}
    >
      <MorphingStatusDot status={dotState} size={6} />
      <Icon className={cn("size-3.5 shrink-0", toneIconClass)} strokeWidth={1.75} aria-hidden="true" />
      <span className="num max-w-[9rem] truncate">{label}</span>
    </button>
  );
}
