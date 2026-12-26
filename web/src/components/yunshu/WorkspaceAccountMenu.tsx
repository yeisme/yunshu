import { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  Cloud,
  House,
  Keyboard,
  Landmark,
  Palette,
  RefreshCw,
  Users,
  AlertTriangle,
} from "@/lib/ink-icons";
import { BriefcaseBusiness, ChevronsUpDown, CloudOff, Radio } from "lucide-react";
import { Popover } from "radix-ui";
import { Button } from "@/components/ui/button";
import { ProfileManagerDialog, profileSharingLabel, readProfiles } from "./ProfileManagerDialog";
import { formatUserError } from "./EmptyState";
import { Profiles, type HostStatus, type SyncStatus } from "@/mygo";
import { AccountSelect, useAccounts } from "@/components/yunshu/account";
import { formatSyncCompactLabel, isSyncPaired } from "@/components/yunshu/sync/SyncStatusPill";
import { mmdd, timeHM } from "@/lib/format";
import { useGo, useWorkspace } from "@/lib/go";
import { isPreview } from "@/lib/go-rpc";
import {
  EVENT_KEYMAP_MODE_CHANGED,
  KEYMAP_MODE_STORAGE_KEY,
  readKeymapMode,
  type KeymapMode,
} from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

export const DEFAULT_ACCOUNT_STORAGE_KEY = "yunshu.default_account_id";

export function readDefaultAccountId(): string {
  try {
    return localStorage.getItem(DEFAULT_ACCOUNT_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function writeDefaultAccountId(accountId: string): void {
  try {
    if (accountId) localStorage.setItem(DEFAULT_ACCOUNT_STORAGE_KEY, accountId);
    else localStorage.removeItem(DEFAULT_ACCOUNT_STORAGE_KEY);
  } catch {
    // 隐私模式静默忽略
  }
}

export function formatWorkspaceTriggerSubline({
  syncing,
  conflictsCount,
  paired,
  hosting,
  syncCompactLabel,
  hostDeviceCount,
  asOf,
}: {
  syncing: boolean;
  conflictsCount: number;
  paired: boolean;
  hosting: boolean;
  syncCompactLabel: string;
  hostDeviceCount?: number;
  asOf?: string | null;
}): string {
  if (syncing) return "同步中…";
  if (conflictsCount > 0) return `${conflictsCount} 条同步冲突`;
  if (paired) return syncCompactLabel;
  if (hosting) return `宿主机 · ${hostDeviceCount ?? 0} 台设备`;
  if (asOf) return `账本截至 ${mmdd(asOf)}`;
  return "本地档案";
}

function profileIconFor(iconKey?: string) {
  if (iconKey === "home") return House;
  if (iconKey === "briefcase") return BriefcaseBusiness;
  return BookOpen;
}

export interface WorkspaceAccountMenuProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onNavigateSettings?: (sectionId?: string) => void;
  onOpenAppearance?: () => void;
  onOpenShortcuts?: () => void;
  syncStatus?: SyncStatus | null;
  hostStatus?: HostStatus | null;
  syncing?: boolean;
  onTriggerSync?: () => void;
  collapsed?: boolean;
  compact?: boolean;
  "data-testid"?: string;
}

/**
 * 侧栏底部 & 移动端抽屉底部的工作区与账本身份卡：
 * - 自适应高度（告别固定 h-10 垂直挤压错位），与上方导航项严格左右齐平
 * - 直连 v2 零注册端到端同步状态（SyncStatus / HostStatus），一键同步或直达同步中心 / 账本与成员设置
 */
export function WorkspaceAccountMenu({
  open: controlledOpen,
  onOpenChange,
  onNavigateSettings,
  onOpenAppearance,
  onOpenShortcuts,
  syncStatus = null,
  hostStatus = null,
  syncing = false,
  onTriggerSync,
  collapsed = false,
  compact = false,
  "data-testid": testId,
}: WorkspaceAccountMenuProps) {
  const { info, version, refresh } = useWorkspace();
  const { items: accounts } = useAccounts(info?.dataset, version);

  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (next: boolean) => {
    setInternalOpen(next);
    onOpenChange?.(next);
  };

  const [defaultAccountId, setDefaultAccountId] = useState<string>(() => readDefaultAccountId());
  const [keymapMode, setKeymapMode] = useState<KeymapMode>(() => readKeymapMode());

  useEffect(() => {
    const onKeymapChanged = (e: Event) => {
      const detail = (e as CustomEvent<{ mode?: KeymapMode }>).detail;
      if (detail?.mode === "vim" || detail?.mode === "standard") {
        setKeymapMode(detail.mode);
      } else {
        setKeymapMode(readKeymapMode());
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === DEFAULT_ACCOUNT_STORAGE_KEY) {
        setDefaultAccountId(e.newValue ?? "");
      } else if (e.key === KEYMAP_MODE_STORAGE_KEY) {
        setKeymapMode(readKeymapMode());
      }
    };
    window.addEventListener(EVENT_KEYMAP_MODE_CHANGED, onKeymapChanged);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(EVENT_KEYMAP_MODE_CHANGED, onKeymapChanged);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const preview = isPreview();
  const [managing, setManaging] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [profileError, setProfileError] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const inspectingProfiles = open || managing;
  const catalogue = useGo(readProfiles, [version, inspectingProfiles]);
  const available = catalogue.data?.profiles.filter((p) => !p.archived_at) ?? [];
  const active = available.find((p) => p.profile_id === catalogue.data?.active_profile_id);
  const activeProfileName = active?.name ?? (preview ? "演示账本" : "本地账本");
  const ActiveProfileIcon = profileIconFor(active?.icon);
  const activeSharingLabel =
    active?.share_mode === "shared_owner"
      ? "共享主账本"
      : active?.share_mode === "shared_member"
        ? profileSharingLabel(active)
        : "";
  const sharingPill = activeSharingLabel ? (
    <span className="shrink-0 rounded-full border border-primary/25 bg-primary/10 px-1.5 py-0.5 text-2xs leading-none font-medium text-primary">
      {activeSharingLabel}
    </span>
  ) : null;

  const error = profileError || (catalogue.error ? formatUserError(catalogue.error, "读取档案").title : "");
  const runProfileAction = async (action: () => Promise<unknown>) => {
    if (preview || profileBusy || catalogue.loading) return false;
    setProfileBusy(true);
    setProfileError("");
    try {
      await action();
      return true;
    } catch (cause) {
      setProfileError(formatUserError(cause, "更新账本档案").inlineText);
      return false;
    } finally {
      catalogue.reload();
      setProfileBusy(false);
    }
  };
  const switchProfile = (id: string) => {
    if (preview || profileBusy || catalogue.loading) return;
    setSwitchingId(id);
    void runProfileAction(async () => {
      try {
        await Profiles.switchProfile(id);
      } finally {
        await refresh();
      }
    }).finally(() => setSwitchingId(null));
  };

  const defaultAccount = defaultAccountId
    ? accounts.find((a) => a.account_id === defaultAccountId) ?? null
    : null;

  const paired = isSyncPaired(syncStatus);
  const hosting = Boolean(hostStatus?.running);
  const conflictsCount = syncStatus?.open_conflicts_count ?? 0;
  const syncCompact = formatSyncCompactLabel(syncStatus, hostStatus, syncing);
  const hasActiveStatus = syncing || conflictsCount > 0 || paired || hosting;

  const statusDotClass =
    syncCompact.tone === "warning"
      ? "bg-warning"
      : syncCompact.tone === "positive"
        ? "bg-positive"
        : syncCompact.tone === "primary"
          ? "bg-primary"
          : "";

  const statusSubline = formatWorkspaceTriggerSubline({
    syncing,
    conflictsCount,
    paired,
    hosting,
    syncCompactLabel: syncCompact.label,
    hostDeviceCount: hostStatus?.device_count,
    asOf: info?.as_of,
  });

  const SyncIcon =
    conflictsCount > 0
      ? AlertTriangle
      : syncing
        ? RefreshCw
        : hosting && !paired
          ? Radio
          : paired
            ? Cloud
            : CloudOff;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        {collapsed ? (
          <button
            ref={triggerRef}
            type="button"
            data-testid={testId ?? "sidebar-runtime-status"}
            aria-label={`账本与同步：${activeProfileName} · ${statusSubline}`}
            title={`${activeProfileName} · ${statusSubline}`}
            className={cn(
              "ys-btn-tactile relative grid size-10 cursor-pointer place-items-center rounded-[10px] text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
              conflictsCount > 0 && "border border-warning/40 bg-warning/10 text-warning hover:bg-warning/15",
            )}
          >
            <ActiveProfileIcon className="size-[18px]" strokeWidth={1.75} aria-hidden="true" />
            {hasActiveStatus && statusDotClass && (
              <span
                aria-hidden="true"
                data-testid="workspace-status-dot"
                className={cn(
                  "absolute right-1.5 bottom-1.5 size-2 rounded-full ring-2 ring-background",
                  statusDotClass,
                )}
              />
            )}
          </button>
        ) : (
          <button
            ref={triggerRef}
            type="button"
            data-testid={testId ?? "sidebar-runtime-status"}
            aria-label={`账本与同步切换：${activeProfileName} · ${statusSubline}${activeSharingLabel ? ` · ${activeSharingLabel}` : ""}`}
            className={cn(
              "ys-btn-tactile flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
              conflictsCount > 0 && "border border-warning/40 bg-warning/10 hover:bg-warning/15",
              compact && "min-h-12 rounded-xl px-3",
            )}
          >
            <ActiveProfileIcon
              className={cn(
                "size-4 shrink-0",
                conflictsCount > 0 ? "text-warning" : "text-muted-foreground",
              )}
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-[13px] leading-tight font-medium text-foreground">
                  {activeProfileName}
                </span>
                {activeSharingLabel && (
                  <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-[11px] leading-none font-medium text-primary">
                    共享
                  </span>
                )}
              </span>
              <span
                className={cn(
                  "flex min-w-0 items-center gap-1.5 text-2xs leading-tight",
                  conflictsCount > 0 ? "font-medium text-warning" : "text-muted-foreground",
                )}
              >
                {hasActiveStatus && statusDotClass && (
                  <span
                    aria-hidden="true"
                    data-testid="workspace-status-dot"
                    className={cn("size-1.5 shrink-0 rounded-full", statusDotClass)}
                  />
                )}
                <span className="num truncate">{statusSubline}</span>
              </span>
            </span>
            <ChevronsUpDown
              className="size-3.5 shrink-0 text-muted-foreground"
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </button>
        )}
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          align="start"
          side="top"
          sideOffset={8}
          collisionPadding={12}
          data-slot="workspace-account-popover"
          data-testid="workspace-account-popover"
          onPointerDownOutside={(event) => {
            if (event.target instanceof Element && event.target.closest('[data-slot="account-select-popover"]')) {
              event.preventDefault();
            }
          }}
          onInteractOutside={(event) => {
            if (event.target instanceof Element && event.target.closest('[data-slot="account-select-popover"]')) {
              event.preventDefault();
            }
          }}
          onCloseAutoFocus={(event) => {
            if (managing) event.preventDefault();
          }}
          className="ys-spatial-sheet z-[65] max-h-[var(--radix-popover-content-available-height)] w-[224px] max-w-[calc(100vw-24px)] overflow-y-auto rounded-2xl border border-border bg-popover p-3 text-popover-foreground"
        >
          <div className="flex flex-col gap-2.5">
            {/* 1. 当前账本档案（首块顶对齐，无多余上边框） */}
            <section className="grid min-w-0 gap-2" aria-label="本地账本档案">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="shrink-0 font-medium text-muted-foreground">当前账本</span>
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-medium text-foreground">
                    {active?.name ?? (catalogue.loading ? "读取中…" : preview ? "演示账本" : "本地账本")}
                  </span>
                  {sharingPill}
                </span>
              </div>
              {info && (
                <p className="num text-2xs text-muted-foreground">
                  数据截至 {mmdd(info.as_of)} {timeHM(info.as_of)}
                  {preview ? " · 浏览器快照" : ""}
                </p>
              )}
              {available.length > 1 && (
                <div className="grid max-h-32 gap-1 overflow-y-auto">
                  {available.map((p) => {
                    const isCurrent = p === active;
                    const PIcon = profileIconFor(p.icon);
                    return (
                      <button
                        key={p.profile_id}
                        type="button"
                        disabled={preview || profileBusy || catalogue.loading || isCurrent}
                        aria-pressed={isCurrent}
                        aria-busy={switchingId === p.profile_id || undefined}
                        onClick={() => switchProfile(p.profile_id)}
                        className={cn(
                          "flex min-h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 text-left text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-default",
                          isCurrent
                            ? "bg-primary/10 font-medium text-foreground"
                            : "text-muted-foreground hover:bg-muted hover:text-foreground",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <PIcon className="size-3.5 shrink-0" aria-hidden="true" />
                          <span className="truncate">{p.name}</span>
                        </span>
                        {isCurrent && <Check className="size-3.5 shrink-0 text-primary" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              )}
              {error && (
                <p role="alert" className="text-xs text-negative">
                  {error}
                </p>
              )}
              <div className="grid grid-cols-2 gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="min-h-8 text-xs"
                  onClick={() => {
                    setManaging(true);
                    setOpen(false);
                  }}
                >
                  快速管理
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="workspace-jump-profiles"
                  className="min-h-8 text-xs"
                  onClick={() => {
                    setOpen(false);
                    onNavigateSettings?.("profiles");
                  }}
                >
                  <Users className="size-3.5" aria-hidden="true" />
                  账本与成员
                </Button>
              </div>
            </section>

            {/* 2. 多端同步状态（平涂发丝线分区，不套双层边框盒） */}
            <section className="flex flex-col gap-1.5 border-t border-border-hairline pt-2.5" aria-label="多端同步">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">多端同步</span>
                <div className="flex shrink-0 items-center gap-1">
                  {paired && onTriggerSync && (
                    <button
                      type="button"
                      disabled={syncing}
                      data-testid="workspace-sync-now"
                      onClick={() => onTriggerSync()}
                      aria-label="立即双向同步"
                      className="grid size-6 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
                    >
                      <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="workspace-sync-action"
                    onClick={() => {
                      setOpen(false);
                      onNavigateSettings?.("sync");
                    }}
                    className="h-6 shrink-0 cursor-pointer rounded-md border border-border-hairline bg-background px-2 text-2xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    {paired || hosting ? "管理" : "配置"}
                  </button>
                </div>
              </div>
              <div className="flex items-center gap-2 py-0.5">
                <SyncIcon
                  className={cn(
                    "size-4 shrink-0",
                    syncCompact.tone === "positive"
                      ? "text-positive"
                      : syncCompact.tone === "warning"
                        ? "text-warning"
                        : syncCompact.tone === "primary"
                          ? "text-primary"
                          : "text-muted-foreground",
                  )}
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-foreground">
                    {paired
                      ? syncStatus?.hub_name || "已连接同步服务"
                      : hosting
                        ? "本机宿主机运行中"
                        : "本机离线账本"}
                  </p>
                  <p className="num truncate text-2xs text-muted-foreground">
                    {conflictsCount > 0
                      ? `${conflictsCount} 条冲突待处理`
                      : paired
                        ? syncStatus?.pending_push_count
                          ? `待推送 ${syncStatus.pending_push_count} 条变更`
                          : "端到端加密已就绪"
                        : hosting
                          ? `已接入 ${hostStatus?.device_count ?? 0} 台设备`
                          : "仅保存在本机"}
                  </p>
                </div>
              </div>
            </section>

            {/* 3. 默认偏好支付账户 */}
            <div className="flex flex-col gap-1.5 border-t border-border-hairline pt-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-muted-foreground">默认支付账户</span>
                {defaultAccount && (
                  <span className="num text-2xs text-muted-foreground">{defaultAccount.currency}</span>
                )}
              </div>
              <AccountSelect
                value={defaultAccountId}
                accounts={accounts}
                noneValue=""
                noneLabel="不固定默认账户"
                placeholder="选择常用支付账户"
                size="sm"
                data-testid="workspace-default-account-select"
                aria-label="默认支付账户"
                onValueChange={(nextId) => {
                  setDefaultAccountId(nextId);
                  writeDefaultAccountId(nextId);
                }}
              />
            </div>

            {/* 4. 快捷入口 */}
            <div className="grid grid-cols-3 gap-1 border-t border-border-hairline pt-2.5">
              <button
                type="button"
                data-testid="workspace-jump-accounts"
                onClick={() => {
                  setOpen(false);
                  onNavigateSettings?.("accounts");
                }}
                className="ys-btn-tactile flex min-h-10 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg border border-border-hairline bg-background px-1 text-2xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <Landmark className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                <span>账户</span>
              </button>
              <button
                type="button"
                data-testid="workspace-jump-appearance"
                onClick={() => {
                  setOpen(false);
                  if (onOpenAppearance) onOpenAppearance();
                  else onNavigateSettings?.("appearance");
                }}
                className="ys-btn-tactile flex min-h-10 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg border border-border-hairline bg-background px-1 text-2xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <Palette className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                <span>外观</span>
              </button>
              <button
                type="button"
                data-testid="workspace-jump-shortcuts"
                onClick={() => {
                  setOpen(false);
                  onOpenShortcuts?.();
                }}
                className="ys-btn-tactile flex min-h-10 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg border border-border-hairline bg-background px-1 text-2xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <Keyboard className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                <span className="inline-flex items-center gap-0.5">
                  <span>键位</span>
                  <span
                    data-testid="workspace-keymap-mode-tag"
                    className={cn(
                      "rounded px-1 py-px text-[10px] leading-none font-medium",
                      keymapMode === "vim"
                        ? "bg-primary/12 text-primary"
                        : "bg-muted text-muted-foreground",
                    )}
                  >
                    {keymapMode === "vim" ? "Vim" : "标准"}
                  </span>
                </span>
              </button>
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
      {managing && (
        <ProfileManagerDialog
          state={catalogue.data}
          loading={catalogue.loading}
          busy={profileBusy}
          error={error}
          onClose={() => {
            setManaging(false);
            triggerRef.current?.focus();
          }}
          onRetry={() => {
            setProfileError("");
            catalogue.reload();
          }}
          onSwitch={switchProfile}
          run={runProfileAction}
        />
      )}
    </Popover.Root>
  );
}
