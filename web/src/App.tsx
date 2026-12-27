import { navigateSettingsSection } from "@/lib/settings-navigation";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import {
  KeyRound,
  CalendarClock,
  Check,
  ChevronDown,
  Compass,
  Eye,
  EyeOff,
  Journal,
  Monitor,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  ReceiptText,
  RotateCcw,
  Search,
  Settings2,
  Sun,
  TrendingUp,
  WalletCards,
} from "@/lib/ink-icons";
import type { LucideIcon } from "lucide-react";
import { Popover } from "radix-ui";
import { Button } from "@/components/ui/button";
import { PageSkeleton } from "@/components/yunshu/kit/PageSkeleton";
import { PageTransitionStage, resolveRouteDirection, type RouteDirection } from "@/components/yunshu/motion/NavigationMotion";
import { installDeskLight } from "@/lib/motion/desk-light";
import { Switch } from "@/components/ui/switch";
import { AppErrorBoundary } from "@/components/yunshu/AppErrorBoundary";
import { DesktopScrollTopButton } from "@/components/yunshu/DesktopScrollTopButton";
import { GlobalDropImportOverlay } from "@/components/yunshu/GlobalDropImportOverlay";
import { WorkspaceAccountMenu } from "@/components/yunshu/WorkspaceAccountMenu";
import { YunshuMark } from "@/components/yunshu/YunshuMark";
import { TopbarSubnavProvider, TopbarSubnavSlot } from "@/lib/topbar-slot";
import { readMotionMode } from "@/lib/motion/use-motion";
import {
  ACCENT_PRESETS,
  DEFAULT_CUSTOM_ACCENT_HEX,
  DENSITY_OPTIONS,
  MOTION_OPTIONS,
  THEME_OPTIONS,
  normalizeHexColor,
  useTheme,
  type ThemeChoice,
} from "@/lib/theme";
import { PrivacyProvider, usePrivacy } from "@/lib/privacy";
import {
  useDockedInspectorReservePx,
  useWideViewport,
  useWorkspaceLayoutPrefs,
} from "@/lib/workspace-layout";
import {
  EVENT_KEYMAP_MODE_CHANGED,
  EVENT_OPEN_ACCOUNT_SWITCHER,
  EVENT_OPEN_APPEARANCE,
  EVENT_OPEN_CREATE_ASSET,
  EVENT_OPEN_CREATE_GOAL,
  EVENT_OPEN_CREATE_SUB,
  EVENT_OPEN_IMPORT,
  EVENT_OPEN_QUICK_ENTRY,
  EVENT_OPEN_SHORTCUTS,
  GO_TO_CHORD_TIMEOUT_MS,
  isEditableTarget,
  KEYMAP_MODE_STORAGE_KEY,
  readClipboardImageFile,
  readKeymapMode,
  resolveGoToChordRoute,
  triggerPasteQuickEntry,
  type KeymapMode,
} from "@/lib/shortcuts";
import { getLogicalShortcutKey } from "@/lib/ime";
import {
  detectKeymapPlatform,
  formatKeyBinding,
  formatKeyTokens,
  matchesKeyBinding,
  resolveEffectiveBindings,
  useKeymapConfig,
  type KeyBinding,
  type KeymapActionId,
  type KeymapPlatform,
} from "@/lib/keymap";
import { invalidateQueryCache, useWorkspace } from "@/lib/go";
import {
  EVENT_APPROVAL_UPDATED,
  EVENT_DEVICE_LOGIN_REQUESTED,
  getRpcAccessToken,
  getRpcBaseUrl,
  isNativeMyGo,
  subscribeWorkspaceEvents,
  type ApprovalUpdatedEventPayload,
  type DeviceLoginRequestedEventPayload,
} from "@/lib/go-rpc";
import {
  ackWebBootSafely,
  EVENT_UPDATE_STATUS,
  FALLBACK_BROWSER_UPDATE_STATUS,
  hasActionableUpdate,
} from "@/lib/updates";
import { Updates, type UpdateStatusSnapshot } from "@/mygo";
import { Notice } from "@/components/yunshu/kit";
import {
  beginPasskeyStepUp,
  decideDeviceLogin,
  getPasskeyAssertion,
  listApprovals,
  type PasskeyAssertionPayload,
} from "@/lib/remote-auth";
import type {
  DeviceLoginApprovePayload,
  DeviceLoginNetworkZone,
  DeviceLoginRequestItem,
} from "@/components/yunshu/sync/TrustedDeviceApproveSheet";
import { cn } from "@/lib/utils";
import { MobileMoreDrawer, MobileTabBar } from "@/components/yunshu/mobile/MobileNav";
import { MobileInstallPromptCard } from "@/components/yunshu/mobile/InstallGuideSheet";
import { MobilePullToRefresh } from "@/components/yunshu/mobile/MobilePullToRefresh";
import type { MobileQuickEntryPrefill } from "@/components/yunshu/mobile/MobileQuickEntrySheet";
import { OfflineQueueBar } from "@/components/yunshu/mobile/OfflineQueueBar";
import { parseQuickAddLink } from "@/lib/quick-add-link";
import { SyncStatusPill, useSyncOverview } from "@/components/yunshu/sync/SyncStatusPill";

const GlobalSearchPalette = lazy(() => import("@/components/yunshu/search/GlobalSearchPalette").then(m => ({ default: m.GlobalSearchPalette })));
const ShortcutHelpDialog = lazy(() => import("@/components/yunshu/ShortcutHelpDialog").then(m => ({ default: m.ShortcutHelpDialog })));
const MobileQuickEntrySheet = lazy(() => import("@/components/yunshu/mobile/MobileQuickEntrySheet").then(m => ({ default: m.MobileQuickEntrySheet })));
const PwaAuthGate = lazy(() => import("@/components/yunshu/sync/PwaAuthGate").then(m => ({ default: m.PwaAuthGate })));
const TrustedDeviceApproveSheet = lazy(() =>
  import("@/components/yunshu/sync/TrustedDeviceApproveSheet").then(m => ({ default: m.TrustedDeviceApproveSheet })),
);

const TodayPage = lazy(() => import("@/pages/Today"));
const AssetsPage = lazy(() => import("@/pages/AssetsLiabilities"));
const LedgerPage = lazy(() => import("@/pages/Ledger"));
const InvestmentsPage = lazy(() => import("@/pages/Investments"));
const RecurringHubPage = lazy(() => import("@/pages/RecurringHub"));
const PlanningHubPage = lazy(() => import("@/pages/PlanningHub"));
const AgentsHubPage = lazy(() => import("@/pages/AgentsHub"));
const SettingsPage = lazy(() => import("@/pages/Settings"));

type Route = "overview" | "ledger" | "accounts" | "investments" | "recurring" | "planning" | "agents" | "settings";

const NAV: { route: Route; label: string; shortLabel: string; icon: LucideIcon; group: string }[] = [
  { route: "overview", label: "总览", shortLabel: "总览", icon: Journal, group: "主视图" },
  { route: "ledger", label: "流水", shortLabel: "流水", icon: ReceiptText, group: "主视图" },
  { route: "accounts", label: "账户与净值", shortLabel: "账户", icon: WalletCards, group: "主视图" },
  { route: "investments", label: "投资", shortLabel: "投资", icon: TrendingUp, group: "主视图" },
  { route: "recurring", label: "周期与目标", shortLabel: "周期", icon: CalendarClock, group: "主视图" },
  { route: "planning", label: "规划与工具", shortLabel: "规划", icon: Compass, group: "主视图" },
  { route: "agents", label: "Agent 与连接", shortLabel: "Agent", icon: KeyRound, group: "连接" },
  { route: "settings", label: "设置", shortLabel: "设置", icon: Settings2, group: "系统" },
];
const NAV_ORDER = NAV.map(({ route }) => route);

const TITLE: Record<Route, string> = {
  overview: "总览",
  ledger: "流水",
  accounts: "账户与净值",
  investments: "投资",
  recurring: "周期与目标",
  planning: "规划与工具",
  agents: "Agent 与连接",
  settings: "设置",
};

const ROUTE_ALIASES: Record<string, Route> = {
  overview: "overview",
  today: "overview",
  "quick-add": "overview",
  ledger: "ledger",
  accounts: "accounts",
  balance: "accounts",
  investments: "investments",
  recurring: "recurring",
  subs: "recurring",
  subscriptions: "recurring",
  goals: "recurring",
  planning: "planning",
  budgets: "planning",
  categories: "planning",
  agents: "agents",
  agent: "agents",
  settings: "settings",
};

/** 窄屏底部标签栏常驻的 4 个旗舰入口；其余收进「更多」抽屉 */
const MOBILE_PRIMARY: readonly Route[] = ["overview", "ledger", "accounts", "recurring"];

function useRoute() {
  const read = (): Route => {
    const raw = (location.hash.replace(/^#\/?/, "").split("?")[0] ?? "").replace(/\/+$/, "");
    return ROUTE_ALIASES[raw] ?? "overview";
  };
  const [page, setPage] = useState<{ route: Route; routeDirection: RouteDirection }>(() => ({
    route: read(),
    routeDirection: "fade",
  }));
  useEffect(() => {
    const on = () => {
      const route = read();
      // 方向与路由一起提交，避免加载分包、滚动或更新顶栏时改写正在播放的方向。
      setPage((prev) => prev.route === route ? prev : {
        route,
        routeDirection: resolveRouteDirection(prev.route, route, NAV_ORDER),
      });
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const navigate = useCallback((r: Route) => {
    location.hash = `/${r}`;
  }, []);
  return { ...page, go: navigate };
}

/** 顶栏通过事件打开页内弹窗，没有对应的 DialogTrigger。仅在焦点确实进入
 * 弹窗且退场卸载后无人接管时回到原按钮，切页和连续打开下一个弹窗都不抢焦点。 */
function restoreTopbarFocus(event: FocusEvent<HTMLButtonElement>) {
  const trigger = event.currentTarget;
  const dialog = event.relatedTarget instanceof Element
    ? event.relatedTarget.closest('[data-slot="dialog-content"]')
    : null;
  if (!dialog?.parentElement) return;
  const route = location.hash;
  const observer = new MutationObserver(() => {
    if (dialog.isConnected) return;
    observer.disconnect();
    if (trigger.isConnected && location.hash === route && document.activeElement === document.body &&
        !document.querySelector('[role="dialog"][data-state="open"]')) {
      trigger.focus({ preventScroll: true });
    }
  });
  observer.observe(dialog.parentElement, { childList: true });
}

function themeIconFor(choice: ThemeChoice): LucideIcon {
  if (choice === "light") return Sun;
  if (choice === "dark") return Moon;
  return Monitor;
}

function handleRadioGroupKeyDown<T extends string>(
  e: KeyboardEvent<HTMLElement>,
  values: readonly T[],
  current: T,
  onSelect: (v: T) => void,
) {
  let nextIdx: number | null = null;
  const idx = values.indexOf(current);
  if (e.key === "ArrowRight" || e.key === "ArrowDown") {
    nextIdx = (idx + 1) % values.length;
  } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
    nextIdx = (idx - 1 + values.length) % values.length;
  } else if (e.key === "Home") {
    nextIdx = 0;
  } else if (e.key === "End") {
    nextIdx = values.length - 1;
  }
  if (nextIdx == null) return;
  e.preventDefault();
  const nextVal = values[nextIdx]!;
  onSelect(nextVal);
  const group = e.currentTarget.closest('[role="radiogroup"]');
  const radios = group?.querySelectorAll<HTMLElement>('[role="radio"]');
  radios?.[nextIdx]?.focus();
}

export type DeviceShellPlatform = KeymapPlatform | "ios" | "android";

/**
 * 解析完整设备平台（区分 macos / windows / linux / ios / android），用于原生壳安全区与移动适配。
 */
export function detectDeviceShellPlatform(
  infoPlatform?: string | null,
  navPlatform?: string,
  navUserAgent?: string,
): DeviceShellPlatform {
  const raw = (infoPlatform ?? "").trim().toLowerCase();
  if (raw) {
    if (raw.includes("ios") || raw.includes("iphone") || raw.includes("ipad")) return "ios";
    if (raw.includes("android")) return "android";
    if (raw.includes("mac") || raw.includes("darwin")) return "macos";
    if (raw.includes("win")) return "windows";
    return "linux";
  }
  const ua = (navUserAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "")).toLowerCase();
  if (/iphone|ipad|ipod/.test(ua)) return "ios";
  if (/android/.test(ua)) return "android";
  return detectKeymapPlatform(navUserAgent, navPlatform);
}

/**
 * 解析当前桌面壳层平台：优先采用 Go 后端 `Workspace.Info().platform`（darwin / windows / linux），
 * 未就绪时回退至浏览器 `navigator.platform` / `navigator.userAgent`。
 */
export function detectShellPlatform(
  infoPlatform?: string | null,
  navPlatform?: string,
  navUserAgent?: string,
): KeymapPlatform {
  const device = detectDeviceShellPlatform(infoPlatform, navPlatform, navUserAgent);
  if (device === "ios" || device === "android") return "linux";
  return device;
}

/** 顶栏全局搜索键帽文案：macOS 为 `⌘K`，Windows / Linux 为 `Ctrl K` */
export function formatSearchShortcutPill(
  binding: KeyBinding,
  platform: KeymapPlatform,
): string {
  const tokens = formatKeyTokens(binding, platform);
  return platform === "macos" ? tokens.join("") : tokens.join(" ");
}

/** 顶栏外观控制中心，与设置页共用外观偏好。 */
function AppearanceMenu({
  open: controlledOpen,
  onOpenChange,
  themeShortcutLabel = "⌘⇧L",
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  themeShortcutLabel?: string;
}) {
  const {
    choice,
    resolved,
    setChoice,
    accent,
    setAccent,
    customAccentHex,
    setCustomAccentHex,
    density,
    setDensity,
    motion,
    setMotion,
    paper,
    setPaper,
    resetAppearance,
  } = useTheme();
  const [internalOpen, setInternalOpen] = useState(false);
  const [hexDraft, setHexDraft] = useState(customAccentHex);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (next: boolean) => {
    setInternalOpen(next);
    onOpenChange?.(next);
  };

  useEffect(() => {
    setHexDraft(customAccentHex);
  }, [customAccentHex]);

  const ModeIcon = themeIconFor(choice);
  const choiceLabel = THEME_OPTIONS.find((o) => o.value === choice)?.label ?? "跟随系统";
  const accentLabel =
    accent === "custom"
      ? `自定义 ${customAccentHex}`
      : (ACCENT_PRESETS.find((p) => p.id === accent)?.label ?? "系统蓝");
  const densityLabel = DENSITY_OPTIONS.find((d) => d.value === density)?.label ?? "舒适";
  const isCustomized = choice !== "system" || accent !== "blue" || density !== "comfortable" || motion !== "expressive" || paper !== "on";

  const themeValues = THEME_OPTIONS.map((o) => o.value);
  const accentValues = ACCENT_PRESETS.map((p) => p.id);
  const densityValues = DENSITY_OPTIONS.map((d) => d.value);
  const motionValues = MOTION_OPTIONS.map((o) => o.value);
  const validDraftHex = normalizeHexColor(hexDraft);
  const previewHex = validDraftHex ?? customAccentHex;

  const applyCustomHex = () => {
    if (!validDraftHex) return;
    setCustomAccentHex(validDraftHex);
    setHexDraft(validDraftHex);
  };

  const resetCustomHex = () => {
    setHexDraft(DEFAULT_CUSTOM_ACCENT_HEX);
    setAccent("blue");
  };

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          data-testid="appearance-trigger"
          aria-label={`外观设置：${choiceLabel} · ${accentLabel} · ${densityLabel}（快捷键 ${themeShortcutLabel} 切换深浅色）`}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-xs text-foreground transition-colors hover:bg-muted max-md:h-9"
        >
          <ModeIcon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
          <span
            className="size-2 shrink-0 rounded-full"
            style={{ backgroundColor: "var(--accent-user)" }}
            aria-hidden="true"
          />
          <ChevronDown
            className={cn("size-3 shrink-0 text-muted-foreground transition-transform duration-150", open && "rotate-180")}
            strokeWidth={1.75}
            aria-hidden="true"
          />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          collisionPadding={12}
          data-slot="appearance-popover"
          data-testid="appearance-popover"
          className="z-50 max-h-[var(--radix-popover-content-available-height)] w-72 overflow-y-auto rounded-xl border border-border bg-popover/95 p-3.5 text-popover-foreground shadow-lg backdrop-blur-md"
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-baseline gap-2">
              <span className="text-sm font-semibold">外观</span>
              <span className="text-xs text-muted-foreground">
                当前{resolved === "dark" ? "深色" : "浅色"}
              </span>
            </div>
            <kbd
              aria-hidden="true"
              className="num rounded border border-border/80 bg-muted px-1.5 py-0.5 font-mono text-2xs leading-none text-muted-foreground"
            >
              {themeShortcutLabel}
            </kbd>
          </div>

          <div className="flex flex-col gap-3.5">
            {/* 1. 主题模式 */}
            <div className="flex flex-col gap-1.5">
              <span id="appearance-theme-label" className="text-xs font-medium text-muted-foreground">
                主题模式
              </span>
              <div
                role="radiogroup"
                aria-labelledby="appearance-theme-label"
                className="grid grid-cols-3 gap-1.5"
              >
                {THEME_OPTIONS.map((opt) => {
                  const Icon = themeIconFor(opt.value);
                  const active = choice === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-testid={`appearance-theme-${opt.value}`}
                      onClick={() => setChoice(opt.value)}
                      onKeyDown={(e) => handleRadioGroupKeyDown(e, themeValues, choice, (v) => setChoice(v))}
                      className={cn(
                        "flex min-h-9 flex-col items-center justify-center gap-1 rounded-lg border px-2 py-1.5 text-xs transition-colors",
                        active
                          ? "border-primary/60 bg-primary/10 font-medium text-foreground"
                          : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
                      )}
                    >
                      <Icon className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 2. 强调色 */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs">
                <span id="appearance-accent-label" className="font-medium text-muted-foreground">
                  强调色
                </span>
                <span className="text-foreground">{accentLabel}</span>
              </div>
              <div
                role="radiogroup"
                aria-labelledby="appearance-accent-label"
                className="grid grid-cols-4 gap-1"
              >
                {ACCENT_PRESETS.map((preset) => {
                  const active = accent === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      aria-label={`强调色：${preset.label}`}
                      data-testid={`appearance-accent-${preset.id}`}
                      onClick={() => setAccent(preset.id)}
                      onKeyDown={(e) =>
                        handleRadioGroupKeyDown(e, accentValues, accent === "custom" ? "blue" : accent, setAccent)
                      }
                      className="grid size-9 place-items-center rounded-lg transition-colors hover:bg-muted"
                    >
                      <span
                        className={cn(
                          "grid size-6 place-items-center rounded-full border border-border/40",
                          active && "ring-2 ring-ring ring-offset-2 ring-offset-popover",
                        )}
                        style={{ backgroundColor: preset.token }}
                        aria-hidden="true"
                      >
                        {active && (
                          <Check className="size-3.5 text-primary-foreground" strokeWidth={2.5} aria-hidden="true" />
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
              {/* 自定义颜色行：原生取色器 + HEX 输入 + 应用/重置 */}
              <div
                className="mt-1 flex flex-col gap-1.5 rounded-lg border border-border/80 bg-muted/30 p-2"
                data-testid="appearance-custom-accent-row"
              >
                <div className="flex items-center justify-between text-2xs text-muted-foreground">
                  <label htmlFor="appearance-custom-hex" className="font-medium text-foreground">
                    自定义颜色
                  </label>
                  <span>{accent === "custom" ? "已启用" : "自动适配深浅色"}</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <label
                    className={cn(
                      "relative grid size-8 shrink-0 cursor-pointer place-items-center rounded-md border border-border bg-background transition-colors hover:bg-muted",
                      accent === "custom" && "ring-2 ring-ring ring-offset-1 ring-offset-popover",
                    )}
                    title="打开系统取色器"
                  >
                    <span
                      data-brand-registered="true"
                      className="size-5 rounded-full border border-border/60"
                      style={{ backgroundColor: previewHex }}
                      aria-hidden="true"
                    />
                    <input
                      type="color"
                      aria-label="选择自定义强调色"
                      data-testid="appearance-custom-color-picker"
                      value={previewHex}
                      onChange={(e) => {
                        const next = normalizeHexColor(e.target.value);
                        if (next) {
                          setHexDraft(next);
                          setCustomAccentHex(next);
                        }
                      }}
                      className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                    />
                  </label>
                  <input
                    id="appearance-custom-hex"
                    type="text"
                    inputMode="text"
                    spellCheck={false}
                    maxLength={7}
                    value={hexDraft}
                    onChange={(e) => setHexDraft(e.target.value.toUpperCase())}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        applyCustomHex();
                      }
                    }}
                    placeholder="#RRGGBB"
                    aria-label="自定义强调色 HEX 色值"
                    data-testid="appearance-custom-hex-input"
                    className="num h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  <button
                    type="button"
                    disabled={!validDraftHex}
                    onClick={applyCustomHex}
                    data-testid="appearance-custom-apply"
                    className="inline-flex h-8 shrink-0 items-center justify-center rounded-md border border-border bg-background px-2 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    应用
                  </button>
                  {accent === "custom" && (
                    <button
                      type="button"
                      onClick={resetCustomHex}
                      aria-label="重置自定义强调色为系统蓝"
                      data-testid="appearance-custom-reset"
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <RotateCcw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* 3. 界面密度 */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-xs">
                <span id="appearance-density-label" className="font-medium text-muted-foreground">
                  界面密度
                </span>
                <span className="text-foreground">{densityLabel}</span>
              </div>
              <div
                role="radiogroup"
                aria-labelledby="appearance-density-label"
                className="grid grid-cols-2 gap-1.5"
              >
                {DENSITY_OPTIONS.map((opt) => {
                  const active = density === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-testid={`appearance-density-${opt.value}`}
                      onClick={() => setDensity(opt.value)}
                      onKeyDown={(e) => handleRadioGroupKeyDown(e, densityValues, density, setDensity)}
                      className={cn(
                        "flex min-h-11 flex-col items-start justify-center rounded-lg border px-2.5 py-1.5 text-left transition-colors",
                        active
                          ? "border-primary/60 bg-primary/10 text-foreground"
                          : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
                      )}
                    >
                      <span className="text-xs font-medium text-foreground">{opt.label}</span>
                      <span className="num text-2xs text-muted-foreground">{opt.hint}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <span id="appearance-motion-label" className="text-xs font-medium text-muted-foreground">动效</span>
              <div role="radiogroup" aria-labelledby="appearance-motion-label" className="grid grid-cols-3 gap-1.5">
                {MOTION_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={motion === opt.value}
                    tabIndex={motion === opt.value ? 0 : -1}
                    data-testid={`appearance-motion-${opt.value}`}
                    onClick={() => setMotion(opt.value)}
                    onKeyDown={(e) => handleRadioGroupKeyDown(e, motionValues, opt.value, setMotion)}
                    className={cn(
                      "min-h-9 rounded-lg border px-1 text-xs transition-colors",
                      motion === opt.value
                        ? "border-primary/60 bg-primary/10 font-medium text-foreground"
                        : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <p className="hidden text-xs text-muted-foreground motion-reduce:block">
                系统已开启减弱动态，当前按「无动效」运行
              </p>
            </div>
            <div className="flex min-h-9 items-center justify-between gap-2">
              <label htmlFor="appearance-paper" className="text-xs font-medium">票根纸感</label>
              <Switch
                id="appearance-paper"
                data-testid="appearance-paper-switch"
                checked={paper === "on"}
                onCheckedChange={(enabled) => setPaper(enabled ? "on" : "off")}
              />
            </div>
          </div>

          <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-2.5 text-2xs text-muted-foreground">
            <span>{themeShortcutLabel} 切换浅 / 深 / 系统</span>
            {isCustomized && (
              <button
                type="button"
                onClick={resetAppearance}
                data-testid="appearance-reset"
                className="inline-flex min-h-7 items-center gap-1 rounded px-1.5 text-2xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <RotateCcw className="size-3" strokeWidth={1.75} aria-hidden="true" />
                恢复默认
              </button>
            )}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** 主题切换快捷键轻量顶部提示 + 读屏 aria-live="polite" 状态播报区 */
function ThemeStatusLive({ themeShortcutLabel = "⌘⇧L" }: { themeShortcutLabel?: string }) {
  const { toast, announcement } = useTheme();
  const Icon = toast ? themeIconFor(toast.choice) : null;
  return (
    <>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="pointer-events-none fixed top-16 left-1/2 z-50 -translate-x-1/2"
      >
        {toast && Icon && (
          <div
            data-slot="theme-toast"
            data-testid="theme-toast"
            className={cn(
              "inline-flex items-center gap-2 rounded-full border border-border bg-popover/95 px-3.5 py-1.5 text-xs font-medium whitespace-nowrap text-popover-foreground shadow-md backdrop-blur-md transition-opacity duration-150",
              toast.visible ? "opacity-100" : "opacity-0",
            )}
          >
            <Icon className="size-3.5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
            <span>{toast.message}</span>
            <kbd
              aria-hidden="true"
              className="num rounded border border-border/80 bg-muted px-1 py-0.5 font-mono text-2xs leading-none text-muted-foreground"
            >
              {themeShortcutLabel}
            </kbd>
          </div>
        )}
      </div>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
    </>
  );
}

function focusMain() {
  const main = document.getElementById("main");
  if (!main) return;
  main.focus();
  main.scrollIntoView({ block: "start" });
}

function PrivacyToggleButton({ shortcutLabel = "⌘⇧P" }: { shortcutLabel?: string }) {
  const { masked, toggle } = usePrivacy();
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={masked}
      aria-label={masked ? `关闭隐私遮罩 (${shortcutLabel})` : `开启隐私遮罩 (${shortcutLabel})`}
      title={masked ? `关闭隐私遮罩 (${shortcutLabel})` : `开启隐私遮罩 (${shortcutLabel})`}
      data-testid="privacy-toggle-btn"
      className="hidden h-8 w-8 items-center justify-center rounded-md border border-border bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:inline-flex"
    >
      {masked ? (
        <EyeOff className="size-4 text-primary" strokeWidth={1.75} aria-hidden="true" />
      ) : (
        <Eye className="size-4" strokeWidth={1.75} aria-hidden="true" />
      )}
    </button>
  );
}

function MobilePrivacyDrawerButton() {
  const { masked, toggle } = usePrivacy();
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={masked}
      data-testid="mobile-privacy-toggle-btn"
      className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-border-hairline bg-card px-3 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <span className="flex items-center gap-2">
        {masked ? (
          <EyeOff className="size-4 text-primary" strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <Eye className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
        )}
        <span>隐私遮罩</span>
      </span>
      <span className="text-2xs text-muted-foreground">{masked ? "已开启" : "已关闭"}</span>
    </button>
  );
}

export default function App() {
  const { route, routeDirection, go } = useRoute();
  const sidebarIndicator = useRef<HTMLSpanElement>(null);

  const { info, scopeKey } = useWorkspace();
  const { syncStatus, hostStatus, openConflictsCount, syncing, triggerPushPull } = useSyncOverview();
  const { resolved: resolvedTheme } = useTheme();
  const [layoutPrefs, updateLayoutPrefs] = useWorkspaceLayoutPrefs();
  const { platform: keymapPlatform, config: keymapConfig, bindings: keyBindings } = useKeymapConfig();
  const devicePlatform = detectDeviceShellPlatform(info?.platform);
  const shellPlatform = detectShellPlatform(info?.platform);
  const isMac = devicePlatform === "macos";
  const runtimeKind = isNativeMyGo() ? "native" : "web";
  const effectiveBindings =
    shellPlatform === keymapPlatform
      ? keyBindings
      : resolveEffectiveBindings(keymapConfig, shellPlatform);
  const searchShortcutLabel = formatSearchShortcutPill(effectiveBindings["open-search"], shellPlatform);
  const themeShortcutLabel = formatKeyBinding(effectiveBindings["cycle-theme"], shellPlatform);
  const privacyShortcutLabel = formatKeyBinding(effectiveBindings["toggle-privacy"], shellPlatform);
  const isWideViewport = useWideViewport();
  const dockedReservePx = useDockedInspectorReservePx();
  const sidebarCollapsed = layoutPrefs.sidebarCollapsed;
  const activeDockReserve = isWideViewport ? dockedReservePx : 0;

  useLayoutEffect(() => {
    const indicator = sidebarIndicator.current;
    const capsule = indicator?.parentElement;
    if (!indicator || !capsule) return;
    const active = capsule.querySelector<HTMLElement>('.ys-nav-pill[aria-current="page"]');
    if (!active) {
      indicator.hidden = true;
      return;
    }
    // 主导航和底部设置共用胶囊坐标。ResizeObserver 在布局完成后、绘制前给出首帧。
    const measure = () => {
      const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = active;
      if (!offsetHeight) {
        indicator.hidden = true;
        return;
      }
      indicator.style.left = `${offsetLeft}px`;
      indicator.style.setProperty("--nav-w", `${offsetWidth}px`);
      indicator.style.setProperty("--nav-h", `${offsetHeight}px`);
      indicator.style.setProperty("--nav-y", `${offsetTop}px`);
      indicator.hidden = false;
    };
    if (typeof ResizeObserver === "undefined") return measure();
    const observer = new ResizeObserver(measure);
    observer.observe(capsule);
    for (const child of capsule.children) {
      if (child !== indicator) observer.observe(child);
    }
    return () => observer.disconnect();
  }, [route, sidebarCollapsed]);

  // 指光与按压涟漪（styles/shell.css）：整个应用只挂一次。
  useEffect(() => installDeskLight(), []);

  const [updateStatus, setUpdateStatus] = useState<UpdateStatusSnapshot>(FALLBACK_BROWSER_UPDATE_STATUS);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);
  const [pwaUpdateWorker, setPwaUpdateWorker] = useState<ServiceWorker | null>(null);

  // Confirm clean frontend boot for Web UI OTA watchdog and subscribe to background update alerts.
  useEffect(() => {
    void ackWebBootSafely();
    if (isNativeMyGo()) {
      void Updates.status()
        .then((snap) => setUpdateStatus(snap))
        .catch(() => {});
    }
    const onUpdateStatus = (ev: Event) => {
      const detail = (ev as CustomEvent<UpdateStatusSnapshot> | undefined)?.detail;
      if (detail && typeof detail.engine_version === "string") {
        setUpdateStatus(detail);
        setUpdateBannerDismissed(false);
      }
    };
    const onPwaUpdateReady = (ev: Event) => {
      const worker = (ev as CustomEvent<{ worker?: ServiceWorker }> | undefined)?.detail?.worker ?? null;
      setPwaUpdateWorker(worker);
    };
    window.addEventListener(EVENT_UPDATE_STATUS, onUpdateStatus);
    window.addEventListener("yunshu:pwa-update-ready", onPwaUpdateReady);
    return () => {
      window.removeEventListener(EVENT_UPDATE_STATUS, onUpdateStatus);
      window.removeEventListener("yunshu:pwa-update-ready", onPwaUpdateReady);
    };
  }, []);
  const updateAvailable = hasActionableUpdate(updateStatus);

  useEffect(() => {
    document.documentElement.dataset.platform = devicePlatform;
    document.documentElement.dataset.runtime = runtimeKind;
  }, [devicePlatform, runtimeKind]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const meta = document.querySelector?.('meta[name="theme-color"]');
    if (!meta) return;
    const bg = getComputedStyle(document.documentElement).getPropertyValue("--background").trim();
    if (bg) meta.setAttribute("content", bg);
  }, [resolvedTheme]);

  // null keeps the chunk lazy, false lets the drawer finish its exit before unmounting.
  const [mobileQuickEntryOpen, setMobileQuickEntryOpen] = useState<boolean | null>(null);
  const [quickEntryVersion, setQuickEntryVersion] = useState(0);
  const [mobileQuickPrefill, setMobileQuickPrefill] = useState<MobileQuickEntryPrefill | null>(null);
  const [deviceLoginRequest, setDeviceLoginRequest] = useState<DeviceLoginRequestItem | null>(null);
  const [deviceApproveOpen, setDeviceApproveOpen] = useState(false);
  const [pendingApprovalsCount, setPendingApprovalsCount] = useState(0);

  const resolveActiveHubBaseUrl = useCallback(() => {
    return getRpcBaseUrl() || hostStatus?.urls?.[0] || syncStatus?.hub_url || "";
  }, [hostStatus?.urls, syncStatus?.hub_url]);

  useEffect(() => {
    const toZone = (raw?: string): DeviceLoginNetworkZone => {
      const z = (raw ?? "").trim().toLowerCase();
      if (z === "loopback" || z === "lan" || z === "tailscale" || z === "public") return z;
      return "public";
    };
    const onDeviceLoginRequested = (ev: Event) => {
      const detail = (ev as CustomEvent<DeviceLoginRequestedEventPayload | undefined>).detail;
      if (!detail || !detail.request_id) return;
      setDeviceLoginRequest({
        requestId: detail.request_id,
        deviceName: detail.device_name || "未命名设备",
        platform: detail.platform || "web",
        networkZone: toZone(detail.network_zone),
        requestedScope: detail.requested_scope || "标准账本会话",
        userCode: detail.user_code || "",
        clientIp: detail.client_ip || "未知",
        userAgent: detail.user_agent || "未知",
        createdAt: detail.created_at,
        expiresAt: detail.expires_at,
        requirePasskey: detail.require_passkey,
      });
      setDeviceApproveOpen(true);
    };
    const onApprovalUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<ApprovalUpdatedEventPayload | undefined>).detail;
      if (typeof detail?.pending_count === "number" && Number.isFinite(detail.pending_count)) {
        setPendingApprovalsCount(Math.max(0, Math.round(detail.pending_count)));
        return;
      }
      const baseUrl = resolveActiveHubBaseUrl();
      void listApprovals(
        { baseUrl, accessToken: getRpcAccessToken() },
        { state: "pending", limit: 50 },
      )
        .then((res) => {
          setPendingApprovalsCount(res.approvals?.length ?? 0);
        })
        .catch(() => {
          if (detail?.kind === "requested") {
            setPendingApprovalsCount((prev) => prev + 1);
          } else if (detail?.kind === "decided") {
            setPendingApprovalsCount((prev) => Math.max(0, prev - 1));
          }
        });
    };
    window.addEventListener(EVENT_DEVICE_LOGIN_REQUESTED, onDeviceLoginRequested);
    window.addEventListener(EVENT_APPROVAL_UPDATED, onApprovalUpdated);
    return () => {
      window.removeEventListener(EVENT_DEVICE_LOGIN_REQUESTED, onDeviceLoginRequested);
      window.removeEventListener(EVENT_APPROVAL_UPDATED, onApprovalUpdated);
    };
  }, [resolveActiveHubBaseUrl]);

  // 桌面原生模式启用宿主机或已配对中枢时，订阅 SSE 实时接收设备授权与异步审批通知。
  useEffect(() => {
    if (!isNativeMyGo()) return;
    const hubOrigin = hostStatus?.running ? hostStatus.urls?.[0] : syncStatus?.hub_url;
    if (!hubOrigin) return;
    return subscribeWorkspaceEvents(() => {}, { baseUrl: hubOrigin });
  }, [hostStatus?.running, hostStatus?.urls, syncStatus?.hub_url]);

  const handleDeviceLoginDecide = useCallback(
    async (payload: DeviceLoginApprovePayload) => {
      await decideDeviceLogin(
        { baseUrl: resolveActiveHubBaseUrl(), accessToken: getRpcAccessToken() },
        {
          request_id: payload.requestId,
          decision: payload.decision,
          user_code: payload.confirmedCode,
          passkey_assertion: payload.passkeyAssertion as PasskeyAssertionPayload | undefined,
        },
      );
    },
    [resolveActiveHubBaseUrl],
  );

  const handleDeviceLoginPasskeyStepUp = useCallback(async () => {
    const begin = await beginPasskeyStepUp({
      baseUrl: resolveActiveHubBaseUrl(),
      accessToken: getRpcAccessToken(),
    });
    return getPasskeyAssertion(begin.publicKey);
  }, [resolveActiveHubBaseUrl]);

  useEffect(() => {
    const parseQuickHash = () => {
      const hashPath = location.hash.split("?")[0] ?? "";
      const params = new URLSearchParams(
        location.hash.includes("?") ? location.hash.slice(location.hash.indexOf("?") + 1) : "",
      );
      if (
        location.href.startsWith("yunshu://sync/conflicts") ||
        hashPath === "#/sync/conflicts" ||
        (location.hash.startsWith("#/settings") && params.get("section") === "sync" && params.get("conflicts") === "1")
      ) {
        setMobileQuickEntryOpen(false);
        try {
          sessionStorage.setItem("yunshu.settingsScrollTarget", "sync");
          sessionStorage.setItem("yunshu.openSyncConflicts", "1");
        } catch {
          // ignore storage errors
        }
        window.dispatchEvent(new CustomEvent("yunshu:select-settings-category", { detail: { category: "sync" } }));
        window.dispatchEvent(new CustomEvent("yunshu:open-sync-conflicts"));
        if (!location.hash.startsWith("#/settings")) {
          location.hash = "#/settings?section=sync";
        }
        return;
      }
      if (location.href.startsWith("yunshu://sync/scan") || hashPath === "#/sync/scan") {
        setMobileQuickEntryOpen(false);
        try {
          sessionStorage.setItem("yunshu.settingsScrollTarget", "sync");
          sessionStorage.setItem("yunshu.syncTab", "client");
        } catch {
          // ignore storage errors
        }
        window.dispatchEvent(new CustomEvent("yunshu:select-settings-category", { detail: { category: "sync" } }));
        window.dispatchEvent(new CustomEvent("yunshu:open-sync-scan"));
        if (!location.hash.startsWith("#/settings")) {
          location.hash = "#/settings?section=sync";
        }
        return;
      }
      const parsed = parseQuickAddLink(location.href);
      if (parsed) {
        setMobileQuickPrefill({
          direction: parsed.direction,
          categoryId: parsed.categoryId,
          accountId: parsed.accountId,
          amountMinor: parsed.amountMinor,
          currency: parsed.currency,
          merchant: parsed.merchant,
          note: parsed.note,
          confirmOnSave: parsed.confirmOnSave,
          date: parsed.date,
        });
        setMobileQuickEntryOpen(true);
        const qIdx = location.hash.indexOf("?");
        const base = qIdx >= 0 ? location.hash.slice(0, qIdx) : location.hash;
        history.replaceState(null, "", base === "#/quick-add" ? "#/overview" : base || "#/overview");
      }
    };
    const onOpenMobileQuick = (ev: Event) => {
      const detail = (ev as CustomEvent<MobileQuickEntryPrefill | undefined>).detail;
      setMobileQuickPrefill(detail ?? null);
      setMobileQuickEntryOpen(true);
    };
    const onOpenSyncPair = (ev: Event) => {
      const detail = (ev as CustomEvent<{ uri?: string } | undefined>).detail;
      if (detail?.uri) {
        try {
          sessionStorage.setItem("yunshu.pendingSyncPair", JSON.stringify(detail));
        } catch {
          // ignore storage errors
        }
      }
      navigateSettingsSection("sync");
    };
    parseQuickHash();
    window.addEventListener("hashchange", parseQuickHash);
    window.addEventListener("yunshu:open-mobile-quick-entry", onOpenMobileQuick);
    window.addEventListener("yunshu:open-sync-pair", onOpenSyncPair);
    return () => {
      window.removeEventListener("hashchange", parseQuickHash);
      window.removeEventListener("yunshu:open-mobile-quick-entry", onOpenMobileQuick);
      window.removeEventListener("yunshu:open-sync-pair", onOpenSyncPair);
    };
  }, []);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchMounted, setSearchMounted] = useState(false);
  if (searchOpen && !searchMounted) setSearchMounted(true);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [keymapMode, setKeymapMode] = useState<KeymapMode>(() => readKeymapMode());
  const [pendingChord, setPendingChord] = useState<string | null>(null);
  const pendingChordRef = useRef<string | null>(null);
  const chordTimerRef = useRef<number | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [hubSubtabs, setHubSubtabs] = useState<Record<string, string>>({});
  const [pendingLedgerAccountId, setPendingLedgerAccountId] = useState<string | undefined>(undefined);
  const [scrollState, setScrollState] = useState({ scrollY: 0, scrollProgress: 0 });

  useEffect(() => {
    const onHubSubtab = (ev: Event) => {
      const detail = (ev as CustomEvent<{ route?: string; tab?: string }> | undefined)?.detail;
      if (detail?.route && detail?.tab) {
        setHubSubtabs((prev) =>
          prev[detail.route!] === detail.tab ? prev : { ...prev, [detail.route!]: detail.tab! },
        );
      }
    };
    window.addEventListener("yunshu:hub-subtab", onHubSubtab);
    return () => window.removeEventListener("yunshu:hub-subtab", onHubSubtab);
  }, []);

  const scrollToPageTop = useCallback(() => {
    const reduced =
      readMotionMode() === "reduced" ||
      (typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
  }, []);

  const onSidebarNavClick = useCallback(
    (target: Route) => {
      if (target === route) {
        scrollToPageTop();
        return;
      }
      go(target);
    },
    [route, go, scrollToPageTop],
  );

  useEffect(() => {
    let rafId = 0;
    const measure = () => {
      rafId = 0;
      const doc = document.documentElement;
      const y = window.scrollY;
      const maxScroll = Math.max(0, doc.scrollHeight - window.innerHeight);
      const progress = maxScroll > 0 ? Math.max(0, Math.min(1, y / maxScroll)) : 0;
      setScrollState((prev) =>
        prev.scrollY === y && Math.abs(prev.scrollProgress - progress) < 0.002
          ? prev
          : { scrollY: y, scrollProgress: progress },
      );
    };
    const onScroll = () => {
      if (!rafId) rafId = window.requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [route]);
  const scrolled = scrollState.scrollY > 48;

  const openLedgerForAccount = useCallback(
    (accountId: string, _accountName?: string) => {
      if (!accountId) return;
      setPendingLedgerAccountId(accountId);
      window.scrollTo({ top: 0, behavior: "auto" });
      go("ledger");
    },
    [go],
  );

  const consumePendingLedgerAccount = useCallback(() => {
    setPendingLedgerAccountId(undefined);
  }, []);

  // 窄屏导航：换页回到页顶；再点当前页也回到页顶（iOS 标签栏惯例）。桌面侧栏同页再点平滑回顶。
  const goMobile = (r: Route) => {
    setMoreOpen(false);
    window.scrollTo({ top: 0, behavior: "auto" });
    if (r !== route) go(r);
  };

  // 视口从窄屏拉宽到桌面（旋转平板 / 拖窗口）时收起「更多」抽屉，避免残留遮罩
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 768px)");
    const onChange = () => {
      if (mq.matches) setMoreOpen(false);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // 同步 Vim / 标准键位模式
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
      if (e.key === KEYMAP_MODE_STORAGE_KEY) {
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

  // 全局快捷键：⌘1–9、g + 键 Go-To 和弦、⌘⇧D 切数据集、⌘⇧A 账户切换器、⌘⇧V 粘贴截图快记、⌘N 记一笔、⌘I 导入 CSV、? 快捷键指南、Vim `/` 开搜索
  useEffect(() => {
    const clearChord = () => {
      if (chordTimerRef.current != null) {
        window.clearTimeout(chordTimerRef.current);
        chordTimerRef.current = null;
      }
      pendingChordRef.current = null;
      setPendingChord(null);
    };

    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      const editable = isEditableTarget(e.target);

      // 1. 输入焦点内仍允许的全局命令（⌘K / Ctrl K 搜索、⌘\ / Ctrl+\ 折叠左侧胶囊）
      if (matchesKeyBinding(e, effectiveBindings["open-search"], shellPlatform)) {
        e.preventDefault();
        clearChord();
        setSearchOpen((open) => !open);
        return;
      }
      if (matchesKeyBinding(e, effectiveBindings["toggle-sidebar"], shellPlatform)) {
        e.preventDefault();
        clearChord();
        updateLayoutPrefs({ sidebarCollapsed: !layoutPrefs.sidebarCollapsed });
        return;
      }

      if (editable) return;

      // 2. 非输入焦点：工作区与快记快捷键（跨平台 + 支持自定义录制与中文 IME 物理键兜底）
      if (matchesKeyBinding(e, effectiveBindings["open-account-switcher"], shellPlatform)) {
        e.preventDefault();
        clearChord();
        setAccountMenuOpen((v) => !v);
        return;
      }
      if (matchesKeyBinding(e, effectiveBindings["paste-quick-entry"], shellPlatform)) {
        e.preventDefault();
        clearChord();
        void readClipboardImageFile().then((pastedFile) => {
          triggerPasteQuickEntry(pastedFile, route === "ledger", () => go("ledger"));
        });
        return;
      }
      if (matchesKeyBinding(e, effectiveBindings["quick-entry"], shellPlatform)) {
        e.preventDefault();
        clearChord();
        sessionStorage.setItem("yunshu.openCreate", "1");
        window.dispatchEvent(new CustomEvent(EVENT_OPEN_QUICK_ENTRY));
        if (route !== "overview" && route !== "ledger") {
          go("ledger");
        }
        return;
      }
      if (matchesKeyBinding(e, effectiveBindings["import-csv"], shellPlatform)) {
        e.preventDefault();
        clearChord();
        sessionStorage.setItem("yunshu.openImport", "1");
        window.dispatchEvent(new CustomEvent(EVENT_OPEN_IMPORT));
        if (route !== "ledger") {
          go("ledger");
        }
        return;
      }

      // 3. 1–7 主视图直达（macOS ⌘1..7 / Windows Alt+1..7 / 支持自定义覆盖）
      for (let i = 0; i < NAV.length && i < 7; i++) {
        const navActionId = `nav-${i + 1}` as KeymapActionId;
        if (matchesKeyBinding(e, effectiveBindings[navActionId], shellPlatform)) {
          const item = NAV[i];
          if (item) {
            e.preventDefault();
            clearChord();
            go(item.route);
          }
          return;
        }
      }

      // 4. 快捷键帮助（? 或中文全角 ？）
      if (matchesKeyBinding(e, effectiveBindings["open-shortcuts"], shellPlatform)) {
        e.preventDefault();
        clearChord();
        setShortcutHelpOpen((v) => !v);
        return;
      }

      // 5. 两键 Go-To 和弦与 Vim `/`（支持中文输入法按「、」和物理键位兜底；精简模式关闭单键和弦）
      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        const hasOpenDialog = Boolean(document.querySelector('[role="dialog"][data-state="open"]'));
        if (hasOpenDialog) {
          if (pendingChordRef.current) clearChord();
          return;
        }
        const logicalKey = getLogicalShortcutKey(e);
        if ((keymapConfig.preset === "vim" || keymapMode === "vim") && logicalKey === "/") {
          e.preventDefault();
          clearChord();
          setSearchOpen(true);
          return;
        }
        if (keymapConfig.preset === "compact") return;
        if (pendingChordRef.current === "g") {
          const nextRoute = resolveGoToChordRoute(logicalKey);
          if (nextRoute) {
            e.preventDefault();
            clearChord();
            go(nextRoute);
            return;
          }
          if (!["Shift", "Control", "Meta", "Alt"].includes(e.key)) {
            clearChord();
          }
          return;
        }
        if (logicalKey === "g" && !e.shiftKey) {
          pendingChordRef.current = "g";
          setPendingChord("g");
          chordTimerRef.current = window.setTimeout(() => {
            clearChord();
          }, GO_TO_CHORD_TIMEOUT_MS);
        }
      }
    };
    const onOpenHelp = () => setShortcutHelpOpen(true);
    const onOpenAccountSwitcher = () => setAccountMenuOpen(true);
    const onOpenAppearance = () => setAppearanceOpen(true);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(EVENT_OPEN_SHORTCUTS, onOpenHelp);
    window.addEventListener(EVENT_OPEN_ACCOUNT_SWITCHER, onOpenAccountSwitcher);
    window.addEventListener(EVENT_OPEN_APPEARANCE, onOpenAppearance);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(EVENT_OPEN_SHORTCUTS, onOpenHelp);
      window.removeEventListener(EVENT_OPEN_ACCOUNT_SWITCHER, onOpenAccountSwitcher);
      window.removeEventListener(EVENT_OPEN_APPEARANCE, onOpenAppearance);
    };
  }, [go, route, info?.dataset, keymapMode, keymapConfig.preset, effectiveBindings, shellPlatform, layoutPrefs.sidebarCollapsed, updateLayoutPrefs]);

  useEffect(() => {
    return () => {
      if (chordTimerRef.current != null) {
        window.clearTimeout(chordTimerRef.current);
      }
    };
  }, []);

  const recurringSubtab = hubSubtabs.recurring ?? "subs";
  const topbarCta: { label: string; onClick: () => void } | null =
    route === "settings" || (route === "recurring" && recurringSubtab === "loans")
      ? null
      : route === "accounts"
        ? {
            label: "添加账户",
            onClick: () => window.dispatchEvent(new CustomEvent(EVENT_OPEN_CREATE_ASSET)),
          }
        : route === "investments"
          ? {
              label: "添加持仓",
              onClick: () => window.dispatchEvent(new CustomEvent("yunshu:open-create-investment")),
            }
          : route === "recurring" && recurringSubtab === "goals"
            ? {
                label: "新建目标",
                onClick: () => window.dispatchEvent(new CustomEvent(EVENT_OPEN_CREATE_GOAL)),
              }
            : route === "recurring"
              ? {
                  label: "新建订阅",
                  onClick: () => window.dispatchEvent(new CustomEvent(EVENT_OPEN_CREATE_SUB)),
                }
              : route === "agents"
                ? {
                    label: "签发密钥",
                    onClick: () => window.dispatchEvent(new CustomEvent("yunshu:open-create-agent-key")),
                  }
                : {
                    label: "记一笔",
                    onClick: () => {
                      sessionStorage.setItem("yunshu.openCreate", "1");
                      window.dispatchEvent(new CustomEvent(EVENT_OPEN_QUICK_ENTRY));
                      if (route !== "overview" && route !== "ledger") {
                        go("ledger");
                      }
                    },
                  };

  return (
    <PrivacyProvider>
    <TopbarSubnavProvider>
    <div className="yunshu-shell flex min-h-svh bg-background" data-route={route} data-platform={devicePlatform} data-runtime={runtimeKind}>
      <ThemeStatusLive themeShortcutLabel={themeShortcutLabel} />
      <MobilePullToRefresh />
      {/* 只在键盘聚焦时显示的「跳到正文」链接：阻止默认 hash 跳转以免覆盖路由，直接将焦点移至 #main */}
      <a
        href="#main"
        className="skip-link"
        onClick={(e) => {
          e.preventDefault();
          focusMain();
        }}
      >
        跳到正文
      </a>
      <aside
        data-platform={shellPlatform}
        data-collapsed={sidebarCollapsed ? "true" : undefined}
        style={!isMac ? { paddingTop: "max(1rem, env(safe-area-inset-top))" } : undefined}
        className={cn(
          "yunshu-sidebar sticky top-0 hidden h-svh shrink-0 flex-col p-3 pt-[max(0.75rem,env(safe-area-inset-top))] pr-0 pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))] transition-[width] duration-200 md:flex",
          sidebarCollapsed
            ? "w-[calc(4.75rem+env(safe-area-inset-left))]"
            : "w-[calc(14.75rem+env(safe-area-inset-left))]",
        )}
      >
        <div
          data-testid="sidebar-floating-capsule"
          className={cn(
            "ys-sidebar-capsule flex h-full w-full flex-col py-3.5 [@media(max-height:640px)]:overflow-y-auto [@media(max-height:640px)]:overscroll-contain",
            sidebarCollapsed ? "items-center px-2" : "px-3",
          )}
        >
          <div
            className={cn(
              "mb-4 flex items-center gap-2",
              isMac && "app-titlebar-drag",
              sidebarCollapsed ? "flex-col justify-center gap-2" : "justify-between px-1.5",
            )}
          >
            <div className="flex items-center gap-2.5">
              <YunshuMark size="sm" />
              {!sidebarCollapsed && (
                <span className="text-[15px] font-semibold tracking-tight text-foreground">云枢</span>
              )}
            </div>
            <div className="app-titlebar-no-drag flex items-center gap-1">
              {!sidebarCollapsed && (
                <button
                  type="button"
                  data-testid="sidebar-version-badge"
                  onClick={() => navigateSettingsSection("settings-updates")}
                  title="查看版本与应用更新"
                  className="num cursor-pointer rounded-md bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-2xs font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.1] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  {updateStatus.engine_version || "1.1.0"}
                </button>
              )}
              <button
                type="button"
                data-testid="sidebar-collapse-toggle"
                onClick={() => updateLayoutPrefs({ sidebarCollapsed: !sidebarCollapsed })}
                aria-label={sidebarCollapsed ? "展开左侧导航胶囊" : "折叠为图标导航胶囊"}
                title={
                  sidebarCollapsed
                    ? `展开导航栏 (${formatKeyBinding(effectiveBindings["toggle-sidebar"], shellPlatform)})`
                    : `折叠为紧凑胶囊 (${formatKeyBinding(effectiveBindings["toggle-sidebar"], shellPlatform)})`
                }
                className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                {sidebarCollapsed ? (
                  <PanelLeftOpen className="size-3.5" aria-hidden="true" />
                ) : (
                  <PanelLeftClose className="size-3.5" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          <span
            ref={sidebarIndicator}
            hidden
            className="ys-nav-indicator"
            data-testid="sidebar-nav-indicator"
            aria-hidden="true"
          />
          <nav
            className={cn("flex flex-col gap-1", sidebarCollapsed && "w-full items-center")}
            aria-label="主导航"
          >
            {NAV.filter((n) => n.route !== "settings").map((n) => {
              const Icon = n.icon;
              const active = route === n.route;
              return (
                <button
                  key={n.route}
                  type="button"
                  onClick={() => onSidebarNavClick(n.route)}
                  aria-current={active ? "page" : undefined}
                  aria-label={sidebarCollapsed ? n.label : undefined}
                  title={sidebarCollapsed ? n.label : active ? `${n.label}（点击回到顶部）` : undefined}
                  data-testid={`nav-${n.route}`}
                  className={cn(
                    "ys-nav-pill group/nav relative flex h-10 cursor-pointer items-center rounded-[12px] border border-transparent text-sm transition-colors",
                    sidebarCollapsed ? "size-10 justify-center px-0" : "gap-2.5 px-2.5",
                    active
                      ? "font-medium text-foreground"
                      : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                  )}
                >
                  <Icon
                    className={cn(
                      "size-[18px] shrink-0 transition-colors",
                      active ? "text-primary" : "text-muted-foreground group-hover/nav:text-foreground",
                    )}
                    strokeWidth={active ? 2 : 1.7}
                    aria-hidden="true"
                  />
                  {!sidebarCollapsed && <span className="truncate">{n.label}</span>}
                  {n.route === "agents" && pendingApprovalsCount > 0 && (
                    <span
                      data-testid="nav-agents-approval-badge"
                      className={cn(
                        "num rounded-full bg-warning-bg px-1.5 py-0.5 text-2xs leading-none font-semibold text-warning",
                        sidebarCollapsed ? "absolute top-1 right-1" : "ml-auto shrink-0",
                      )}
                    >
                      {pendingApprovalsCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div
            className={cn(
              "mt-auto flex flex-col gap-1.5 border-t border-border-hairline pt-3",
              sidebarCollapsed && "w-full items-center",
            )}
          >
            <button
              type="button"
              onClick={() => onSidebarNavClick("settings")}
              aria-current={route === "settings" ? "page" : undefined}
              aria-label={sidebarCollapsed ? "设置" : undefined}
              title={sidebarCollapsed ? "设置" : route === "settings" ? "设置（点击回到顶部）" : undefined}
              data-testid="nav-settings"
              className={cn(
                "ys-nav-pill group/nav relative flex h-10 cursor-pointer items-center rounded-[12px] border border-transparent text-sm transition-colors",
                sidebarCollapsed ? "size-10 justify-center px-0" : "gap-2.5 px-2.5",
                route === "settings"
                  ? "font-medium text-foreground"
                  : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
              )}
            >
              <Settings2
                className={cn(
                  "size-[18px] shrink-0 transition-colors",
                  route === "settings" ? "text-primary" : "text-muted-foreground group-hover/nav:text-foreground",
                )}
                strokeWidth={route === "settings" ? 2 : 1.7}
                aria-hidden="true"
              />
              {!sidebarCollapsed && <span className="truncate">设置</span>}
              {updateAvailable && (
                <span
                  data-testid="settings-update-dot"
                  aria-label="有可用更新"
                  className={cn(
                    "size-2 shrink-0 rounded-full bg-primary",
                    sidebarCollapsed ? "absolute top-2 right-2" : "ml-auto",
                  )}
                />
              )}
            </button>
            <WorkspaceAccountMenu
              collapsed={sidebarCollapsed}
              open={accountMenuOpen}
              onOpenChange={setAccountMenuOpen}
              onNavigateSettings={navigateSettingsSection}
              onOpenAppearance={() => setAppearanceOpen(true)}
              onOpenShortcuts={() => setShortcutHelpOpen(true)}
              syncStatus={syncStatus}
              hostStatus={hostStatus}
              syncing={syncing}
              onTriggerSync={() => void triggerPushPull()}
              data-testid="sidebar-runtime-status"
            />
          </div>
        </div>
      </aside>
      <div
        data-inspector-docked={activeDockReserve > 0 ? "true" : undefined}
        className="ys-main-dock-aware flex min-w-0 flex-1 flex-col"
        style={activeDockReserve > 0 ? { paddingRight: `${activeDockReserve}px` } : undefined}
      >
        {/* UI-SPATIAL-V2 单层 56px 磨砂空间顶栏：macOS 启用 frameless 拖拽，Windows/Linux 原生标题栏零冗余留白 */}
        <header
          data-platform={shellPlatform}
          className={cn(
            "yunshu-topbar ys-glass-topbar sticky top-0 z-30 flex h-[calc(3.5rem+env(safe-area-inset-top))] items-center gap-3 px-4 pt-[env(safe-area-inset-top)] pr-[max(1rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))] md:z-20 md:px-6 md:pr-[max(1.5rem,env(safe-area-inset-right))] md:pl-6",
            isMac && "app-titlebar-drag",
            scrolled && "ys-topbar-scrolled",
          )}
        >
          <div
            aria-hidden="true"
            className="ys-scroll-progress"
            style={{
              transform: `scaleX(${scrollState.scrollProgress})`,
              opacity: scrollState.scrollProgress > 0.005 ? 1 : 0,
            }}
          />
          <div className="flex min-w-0 items-center gap-2.5">
            {route === "overview" && (
              <span className="flex shrink-0 items-center gap-2 text-xl font-semibold md:hidden">
                <YunshuMark />云枢
              </span>
            )}
            <h1 key={route} className="ys-title-swap truncate text-base leading-tight font-semibold tracking-tight md:text-xl">
              {TITLE[route]}
            </h1>
            <div className="app-titlebar-no-drag hidden min-w-0 lg:flex">
              <TopbarSubnavSlot />
            </div>
          </div>

          {/* 居中全局命令与搜索触发器（右侧并排检视打开时自动收窄为图标触发，防止挤压顶部二级页签） */}
          <div
            className={cn(
              "app-titlebar-no-drag hidden min-w-0 justify-center md:flex",
              dockedReservePx > 0 ? "shrink-0" : "flex-1",
            )}
          >
            <button
              type="button"
              data-testid="global-search-trigger"
              aria-label="全局搜索"
              aria-haspopup="dialog"
              title={`全局搜索 (${searchShortcutLabel})`}
              onClick={() => setSearchOpen(true)}
              className={cn(
                "ys-spatial-command-pill flex h-9 cursor-pointer items-center rounded-full text-xs text-muted-foreground",
                dockedReservePx > 0
                  ? "w-9 justify-center px-0"
                  : "w-full min-w-0 max-w-sm justify-between gap-2 px-3.5",
              )}
            >
              <span className="flex min-w-0 items-center gap-2 truncate">
                <Search className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden="true" />
                {dockedReservePx <= 0 && (
                  <span className="truncate">搜索账目、账户、Agent 或命令…</span>
                )}
              </span>
              {dockedReservePx <= 0 && (
                <kbd
                  data-testid="topbar-search-kbd"
                  className="ys-kbd hidden shrink-0 rounded px-1.5 py-0.5 font-mono text-2xs lg:inline-flex"
                >
                  {searchShortcutLabel}
                </kbd>
              )}
            </button>
          </div>

          <div className="app-titlebar-no-drag ml-auto flex shrink-0 items-center gap-1.5 md:ml-0 md:gap-2">
            <button
              type="button"
              data-testid="mobile-search-orb"
              aria-label="全局搜索"
              aria-haspopup="dialog"
              title={`全局搜索 (${searchShortcutLabel})`}
              className="grid size-11 shrink-0 place-items-center rounded-full bg-muted md:hidden"
              onClick={() => setSearchOpen(true)}
            >
              <Search className="size-5" strokeWidth={1.75} aria-hidden="true" />
            </button>
            {topbarCta ? (
              <Button
                type="button"
                size="sm"
                data-testid="topbar-primary-cta"
                className={route === "overview" ? "max-md:hidden" : undefined}
                aria-label={topbarCta.label}
                onClick={topbarCta.onClick}
                onBlur={restoreTopbarFocus}
              >
                <Plus className="size-3.5" strokeWidth={2} aria-hidden="true" />
                <span className="max-sm:hidden">{topbarCta.label}</span>
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                data-testid="mobile-topbar-quick-capture"
                aria-label="记一笔"
                onClick={() => {
                  setMobileQuickPrefill(null);
                  setMobileQuickEntryOpen(true);
                }}
                className="md:hidden"
              >
                <Plus className="size-3.5" strokeWidth={2} aria-hidden="true" />
              </Button>
            )}
            <span className="hidden xl:inline-flex">
              <SyncStatusPill
                syncStatus={syncStatus}
                hostStatus={hostStatus}
                syncing={syncing}
                variant="topbar"
                onOpenSyncSettings={() => navigateSettingsSection("sync")}
              />
            </span>
            <PrivacyToggleButton shortcutLabel={privacyShortcutLabel} />
            <AppearanceMenu
              open={appearanceOpen}
              onOpenChange={setAppearanceOpen}
              themeShortcutLabel={themeShortcutLabel}
            />
          </div>
        </header>
        <main
          id="main"
          tabIndex={-1}
          data-canvas-mode={layoutPrefs.wideCanvasMode}
          className={cn(
            "mx-auto w-full flex-1 rounded-sm p-4 pr-[max(1rem,env(safe-area-inset-right))] pb-[calc(var(--mobile-tabbar-h)+1.75rem)] pl-[max(1rem,env(safe-area-inset-left))] md:p-[var(--density-main-pad)] md:pr-[max(var(--density-main-pad),env(safe-area-inset-right))] md:pb-[max(var(--density-main-pad),env(safe-area-inset-bottom))]",
            layoutPrefs.wideCanvasMode === "full" ? "max-w-none" : "max-w-[1880px]",
          )}
        >
          <OfflineQueueBar />
          {pwaUpdateWorker && (
            <div className="mb-4" data-testid="pwa-update-banner">
              <Notice
                tone="info"
                title="发现新版网页界面，刷新后立即生效"
                action={
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      pwaUpdateWorker.postMessage({ type: "SKIP_WAITING" });
                      window.location.reload();
                    }}
                  >
                    刷新生效
                  </Button>
                }
              />
            </div>
          )}
          {updateAvailable && !updateBannerDismissed && route !== "settings" && (
            <div className="mb-4" data-testid="app-update-banner">
              <Notice
                tone="info"
                title={
                  updateStatus.available_engine
                    ? `云枢 v${updateStatus.available_engine.version} 已发布，升级前自动备份本地账本`
                    : updateStatus.available_android
                      ? `发现新版 Android 安装包 v${updateStatus.available_android.version}`
                      : `发现兼容的界面热更新 ${updateStatus.available_web?.version ?? ""}，免重装即可生效`
                }
                action={
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => navigateSettingsSection("settings-updates")}
                    >
                      查看更新
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setUpdateBannerDismissed(true)}
                    >
                      稍后
                    </Button>
                  </div>
                }
              />
            </div>
          )}
          {/* 先确认数据集，切换后丢弃旧页面的结果、筛选和抽屉。设置页单独保留分区。 */}
          {!info && route !== "settings" ? <PageSkeleton label="正在打开账本" /> : (
            <AppErrorBoundary
              key={route === "settings" ? "eb:settings" : `eb:${scopeKey}:${route}`}
              scope={TITLE[route]}
              onNavigateHome={() => go("overview")}
            >
              <Suspense fallback={<PageSkeleton />}>
                <PageTransitionStage routeKey={route} direction={routeDirection}>
                  {route === "overview" && <TodayPage quickEntryVersion={quickEntryVersion} />}
                  {route === "ledger" && (
                    <LedgerPage
                      initialAccountId={pendingLedgerAccountId}
                      onConsumeInitialAccount={consumePendingLedgerAccount}
                    />
                  )}
                  {route === "accounts" && <AssetsPage />}
                  {route === "investments" && <InvestmentsPage />}
                  {route === "recurring" && <RecurringHubPage />}
                  {route === "planning" && <PlanningHubPage />}
                  {route === "agents" && <AgentsHubPage />}
                  {route === "settings" && <SettingsPage onOpenLedgerForAccount={openLedgerForAccount} />}
                </PageTransitionStage>
              </Suspense>
            </AppErrorBoundary>
          )}
        </main>
      </div>
      <MobileTabBar
        items={NAV}
        primary={MOBILE_PRIMARY}
        route={route}
        moreOpen={moreOpen}
        moreBadge={openConflictsCount + pendingApprovalsCount}
        onNavigate={goMobile}
        onOpenMore={() => setMoreOpen(true)}
        onQuickEntry={() => {
          setMobileQuickPrefill(null);
          setMobileQuickEntryOpen(true);
        }}
      />
      <MobileMoreDrawer
        open={moreOpen}
        onOpenChange={setMoreOpen}
        items={NAV}
        route={route}
        badges={
          openConflictsCount > 0 || pendingApprovalsCount > 0
            ? {
                ...(openConflictsCount > 0 ? { settings: openConflictsCount } : {}),
                ...(pendingApprovalsCount > 0 ? { agents: pendingApprovalsCount } : {}),
              }
            : undefined
        }
        onNavigate={goMobile}
      >
        <div className="mt-4 flex flex-col gap-2">
          <SyncStatusPill
            syncStatus={syncStatus}
            hostStatus={hostStatus}
            syncing={syncing}
            variant="drawer"
            onOpenSyncSettings={() => {
              setMoreOpen(false);
              navigateSettingsSection("sync");
            }}
          />
          <MobilePrivacyDrawerButton />
          <MobileInstallPromptCard />
        </div>
        <div className="mt-4 border-t border-border-hairline pt-3">
          <WorkspaceAccountMenu
            compact
            syncStatus={syncStatus}
            hostStatus={hostStatus}
            syncing={syncing}
            onTriggerSync={() => void triggerPushPull()}
            onNavigateSettings={(sectionId) => {
              setMoreOpen(false);
              navigateSettingsSection(sectionId);
            }}
            onOpenAppearance={() => {
              setMoreOpen(false);
              setAppearanceOpen(true);
            }}
            onOpenShortcuts={() => {
              setMoreOpen(false);
              setShortcutHelpOpen(true);
            }}
            data-testid="mobile-runtime-status"
          />
        </div>
      </MobileMoreDrawer>
      <Suspense fallback={null}>
        {runtimeKind === "web" && <PwaAuthGate />}
        {deviceLoginRequest && (
          <TrustedDeviceApproveSheet
            open={deviceApproveOpen}
            onOpenChange={(next) => {
              setDeviceApproveOpen(next);
              if (!next) setDeviceLoginRequest(null);
            }}
            request={deviceLoginRequest}
            onDecide={handleDeviceLoginDecide}
            onRequestPasskeyStepUp={handleDeviceLoginPasskeyStepUp}
          />
        )}
        {searchMounted && scopeKey && <GlobalSearchPalette key={scopeKey} open={searchOpen}
          onOpenChange={setSearchOpen} onNavigate={path => { location.hash = path; }} />}
        {shortcutHelpOpen && <ShortcutHelpDialog open onOpenChange={setShortcutHelpOpen}
          currentRoute={route} pendingChord={pendingChord} />}
        {mobileQuickEntryOpen !== null && (
          <MobileQuickEntrySheet
            open={mobileQuickEntryOpen}
            onOpenChange={setMobileQuickEntryOpen}
            onClosed={() => setMobileQuickEntryOpen(current => current === false ? null : current)}
            onCreated={route === "overview" ? () => {
              invalidateQueryCache();
              setQuickEntryVersion(v => v + 1);
            } : undefined}
            prefill={mobileQuickPrefill}
          />
        )}
      </Suspense>
      {pendingChord && (
        <div
          role="status"
          aria-live="polite"
          data-testid="chord-indicator"
          className="pointer-events-none fixed right-4 bottom-4 z-50 inline-flex items-center gap-1.5 rounded-lg border border-border bg-popover px-3 py-1.5 text-xs font-medium text-popover-foreground shadow-md max-md:bottom-[calc(var(--mobile-tabbar-h)+0.75rem)]"
        >
          <kbd className="ys-kbd num inline-flex h-5 min-w-5 items-center justify-center rounded px-1 font-mono text-2xs">
            {pendingChord}
          </kbd>
          <span className="text-muted-foreground">→ 等待目标键 (o/l/a/i/s/p/k/,)</span>
        </div>
      )}
      <DesktopScrollTopButton />
      <GlobalDropImportOverlay />
    </div>
    </TopbarSubnavProvider>
    </PrivacyProvider>
  );
}
