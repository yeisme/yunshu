import { useEffect, useState } from "react";
import {
  ChevronsUpDown,
  Cloud,
  CloudOff,
  Database,
  FlaskConical,
  Keyboard,
  Landmark,
  LogOut,
  Palette,
  WifiOff,
} from "lucide-react";
import { Popover } from "radix-ui";
import { AccountSelect, useAccounts } from "@/components/yunshu/account";
import { useAuth } from "@/lib/auth-context";
import { mmdd, timeHM } from "@/lib/format";
import { useWorkspace } from "@/lib/go";
import { isPreview } from "@/lib/mygo-preview";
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

export interface WorkspaceAccountMenuProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onNavigateSettings?: (sectionId?: string) => void;
  onOpenAppearance?: () => void;
  onOpenShortcuts?: () => void;
  compact?: boolean;
  "data-testid"?: string;
}

/**
 * 侧栏底部工作区与身份切换器：
 * - 展示当前数据集胶囊（真实账本 / 演示沙盒）、云同步身份与数据新鲜度
 * - 支持一键切换真实/演示数据、查看/登出云同步账号、指定默认支付账户、直达账户管理/外观/快捷键
 */
export function WorkspaceAccountMenu({
  open: controlledOpen,
  onOpenChange,
  onNavigateSettings,
  onOpenAppearance,
  onOpenShortcuts,
  compact = false,
  "data-testid": testId,
}: WorkspaceAccountMenuProps) {
  const { info, version, setDataset } = useWorkspace();
  const { session: authSession, logout } = useAuth();
  const { items: accounts } = useAccounts(info?.dataset, version);

  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (next: boolean) => {
    setInternalOpen(next);
    onOpenChange?.(next);
  };

  const [switching, setSwitching] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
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

  const isDemo = info?.dataset === "demo";
  const preview = isPreview();
  const defaultAccount = defaultAccountId
    ? accounts.find((a) => a.account_id === defaultAccountId) ?? null
    : null;

  const syncLabel =
    authSession.status === "authenticated"
      ? authSession.email ?? "已登录"
      : authSession.status === "offline_degraded"
        ? "同步离线"
        : "本地模式";

  const handleSwitchDataset = async (target: "real" | "demo") => {
    if (switching || info?.dataset === target) return;
    setSwitching(true);
    try {
      await setDataset(target);
    } finally {
      setSwitching(false);
    }
  };

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logout();
    } finally {
      setLoggingOut(false);
    }
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          data-testid={testId ?? "sidebar-runtime-status"}
          aria-label={`工作区与账户切换：${isDemo ? "演示沙盒" : "真实账本"} · ${syncLabel}`}
          className={cn(
            "ys-btn-tactile flex w-full flex-col gap-1 rounded-lg border border-border bg-card px-2.5 py-2 text-left transition-colors hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring",
            compact && "min-h-12",
          )}
        >
          <div className="flex w-full items-center justify-between gap-1.5">
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px] leading-none font-medium",
                isDemo
                  ? "border-warning/35 bg-warning-bg text-warning"
                  : "border-positive/30 bg-positive-bg text-positive",
              )}
            >
              {isDemo ? (
                <FlaskConical className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <Database className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              )}
              <span>{isDemo ? "演示沙盒" : "真实账本"}</span>
            </span>
            <span className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
              {authSession.status === "authenticated" ? (
                <Cloud className="size-3 shrink-0 text-positive" strokeWidth={1.75} aria-hidden="true" />
              ) : authSession.status === "offline_degraded" ? (
                <WifiOff className="size-3 shrink-0 text-warning" strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <CloudOff className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              )}
              <span className="truncate">{syncLabel}</span>
            </span>
            <ChevronsUpDown className="size-3 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
          </div>
          <div className="flex w-full items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span className="num truncate">
              {info ? `截至 ${mmdd(info.as_of)} ${timeHM(info.as_of)}` : "工作区载入中"}
              {preview ? " · 快照" : ""}
            </span>
            {defaultAccount && (
              <span className="truncate text-foreground/80">{defaultAccount.name}</span>
            )}
          </div>
        </button>
      </Popover.Trigger>

      <Popover.Portal>
        <Popover.Content
          align="start"
          side={compact ? "top" : "right"}
          sideOffset={8}
          collisionPadding={12}
          data-slot="workspace-account-popover"
          data-testid="workspace-account-popover"
          className="z-50 w-72 rounded-xl border border-border bg-popover p-3.5 text-popover-foreground shadow-lg"
        >
          <div className="flex flex-col gap-3">
            {/* 1. 数据集一键切换 */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-muted-foreground">当前账本工作区</span>
                <kbd
                  aria-hidden="true"
                  className="num rounded border border-border bg-muted px-1 py-0.5 font-mono text-[11px] leading-none text-muted-foreground"
                >
                  ⌘⇧D
                </kbd>
              </div>
              <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="切换数据集">
                <button
                  type="button"
                  disabled={switching}
                  aria-pressed={!isDemo}
                  data-testid="workspace-switch-real"
                  onClick={() => void handleSwitchDataset("real")}
                  className={cn(
                    "ys-btn-tactile flex min-h-9 items-center justify-center gap-1.5 rounded-lg border px-2 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                    !isDemo
                      ? "border-primary/60 bg-primary/10 font-medium text-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  <Database className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span>真实账本</span>
                </button>
                <button
                  type="button"
                  disabled={switching}
                  aria-pressed={isDemo}
                  data-testid="workspace-switch-demo"
                  onClick={() => void handleSwitchDataset("demo")}
                  className={cn(
                    "ys-btn-tactile flex min-h-9 items-center justify-center gap-1.5 rounded-lg border px-2 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                    isDemo
                      ? "border-warning/50 bg-warning-bg font-medium text-foreground"
                      : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
                  )}
                >
                  <FlaskConical className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span>演示数据</span>
                </button>
              </div>
            </div>

            {/* 2. 云同步身份 */}
            <div className="flex flex-col gap-1.5 border-t border-border pt-2.5">
              <span className="text-xs font-medium text-muted-foreground">云同步身份</span>
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/25 px-2.5 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-foreground">
                    {authSession.status === "authenticated"
                      ? authSession.email ?? "已登录账号"
                      : authSession.status === "offline_degraded"
                        ? "同步离线 · 本地只读"
                        : "本机离线账本"}
                  </p>
                  <p className="truncate text-[11px] text-muted-foreground">
                    {authSession.status === "authenticated"
                      ? `${authSession.deviceName || authSession.devicePlatform || "当前设备"}${authSession.deviceCount ? ` · ${authSession.deviceCount} 台设备` : ""}`
                      : authSession.status === "offline_degraded"
                        ? "重新登录后恢复多端同步"
                        : "数据仅保存在本地 SQLite"}
                  </p>
                </div>
                {authSession.status === "authenticated" ? (
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        onNavigateSettings?.("settings-panel-general");
                      }}
                      className="rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      管理
                    </button>
                    <button
                      type="button"
                      disabled={loggingOut}
                      onClick={() => void handleLogout()}
                      aria-label="退出云同步登录"
                      className="grid size-7 place-items-center rounded-md border border-border bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <LogOut className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    data-testid="workspace-sync-action"
                    onClick={() => {
                      setOpen(false);
                      onNavigateSettings?.("settings-panel-general");
                    }}
                    className="shrink-0 rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {authSession.status === "offline_degraded" ? "重连" : "登录同步"}
                  </button>
                )}
              </div>
            </div>

            {/* 3. 默认偏好支付账户 */}
            <div className="flex flex-col gap-1.5 border-t border-border pt-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-muted-foreground">默认支付账户</span>
                {defaultAccount && (
                  <span className="num text-[11px] text-muted-foreground">{defaultAccount.currency}</span>
                )}
              </div>
              <AccountSelect
                value={defaultAccountId}
                accounts={accounts}
                noneValue=""
                noneLabel="不固定默认账户"
                placeholder="选择常用支付账户"
                size="sm"
                portal={false}
                data-testid="workspace-default-account-select"
                aria-label="默认支付账户"
                onValueChange={(nextId) => {
                  setDefaultAccountId(nextId);
                  writeDefaultAccountId(nextId);
                }}
              />
            </div>

            {/* 4. 快捷入口 */}
            <div className="grid grid-cols-3 gap-1.5 border-t border-border pt-2.5">
              <button
                type="button"
                data-testid="workspace-jump-accounts"
                onClick={() => {
                  setOpen(false);
                  onNavigateSettings?.("settings-accounts");
                }}
                className="ys-btn-tactile flex min-h-9 flex-col items-center justify-center gap-1 rounded-lg border border-border bg-background px-1.5 py-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Landmark className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                <span>账户管理</span>
              </button>
              <button
                type="button"
                data-testid="workspace-jump-appearance"
                onClick={() => {
                  setOpen(false);
                  if (onOpenAppearance) onOpenAppearance();
                  else onNavigateSettings?.("settings-panel-general");
                }}
                className="ys-btn-tactile flex min-h-9 flex-col items-center justify-center gap-1 rounded-lg border border-border bg-background px-1.5 py-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Palette className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                <span>外观设置</span>
              </button>
              <button
                type="button"
                data-testid="workspace-jump-shortcuts"
                onClick={() => {
                  setOpen(false);
                  onOpenShortcuts?.();
                }}
                className="ys-btn-tactile flex min-h-9 flex-col items-center justify-center gap-1 rounded-lg border border-border bg-background px-1.5 py-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Keyboard className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                <span className="inline-flex items-center gap-1">
                  <span>快捷键</span>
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
    </Popover.Root>
  );
}
