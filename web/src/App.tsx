import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  CalendarClock,
  Check,
  ChevronDown,
  Compass,
  Eye,
  EyeOff,
  GitMerge,
  LayoutGrid,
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
  WifiOff,
  type LucideIcon,
} from "lucide-react";
import { Popover } from "radix-ui";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { AppErrorBoundary } from "@/components/yunshu/AppErrorBoundary";
import { DemoDataBanner } from "@/components/yunshu/DemoDataBanner";
import {
  EVENT_OPEN_CREATE_ASSET,
  EVENT_OPEN_CREATE_SUB,
  EVENT_OPEN_SYNC_PROXY,
} from "@/components/yunshu/FloatingQuickDock";
import { GlobalDropImportOverlay } from "@/components/yunshu/GlobalDropImportOverlay";
import { SyncProxyStatusIndicator } from "@/components/yunshu/SyncProxyStatusIndicator";
import { WorkspaceAccountMenu } from "@/components/yunshu/WorkspaceAccountMenu";
import { YunshuMark } from "@/components/yunshu/YunshuMark";
import { PageAnchorProvider } from "@/lib/page-anchors";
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
  formatKeyBinding,
  matchesKeyBinding,
  useKeymapConfig,
  type KeymapActionId,
} from "@/lib/keymap";
import { useWorkspace } from "@/lib/go";
import { useAuth } from "@/lib/auth-context";
import { cn } from "@/lib/utils";
import { MobileMoreDrawer, MobileTabBar } from "@/components/yunshu/mobile/MobileNav";
import { useSyncConflicts } from "@/components/yunshu/sync/conflict-context";

// 审阅抽屉按需加载：首次打开才拉这块（字段标签表、三方对比视图），常驻主包的只有未读计数
const GlobalSearchPalette = lazy(() => import("@/components/yunshu/search/GlobalSearchPalette").then(m => ({ default: m.GlobalSearchPalette })));
const ShortcutHelpDialog = lazy(() => import("@/components/yunshu/ShortcutHelpDialog").then(m => ({ default: m.ShortcutHelpDialog })));
const ConflictReviewSheet = lazy(() => import("@/components/yunshu/sync/ConflictReviewSheet"));

const TodayPage = lazy(() => import("@/pages/Today"));
const AssetsPage = lazy(() => import("@/pages/AssetsLiabilities"));
const LedgerPage = lazy(() => import("@/pages/Ledger"));
const InvestmentsPage = lazy(() => import("@/pages/Investments"));
const RecurringHubPage = lazy(() => import("@/pages/RecurringHub"));
const PlanningHubPage = lazy(() => import("@/pages/PlanningHub"));
const SettingsPage = lazy(() => import("@/pages/Settings"));

type Route = "overview" | "ledger" | "accounts" | "investments" | "recurring" | "planning" | "settings";

const NAV: { route: Route; label: string; icon: LucideIcon; group: string }[] = [
  { route: "overview", label: "总览", icon: LayoutGrid, group: "主视图" },
  { route: "ledger", label: "流水", icon: ReceiptText, group: "主视图" },
  { route: "accounts", label: "账户与净值", icon: WalletCards, group: "主视图" },
  { route: "investments", label: "投资", icon: TrendingUp, group: "主视图" },
  { route: "recurring", label: "周期与目标", icon: CalendarClock, group: "主视图" },
  { route: "planning", label: "规划与工具", icon: Compass, group: "主视图" },
  { route: "settings", label: "设置", icon: Settings2, group: "系统" },
];

const TITLE: Record<Route, string> = {
  overview: "总览",
  ledger: "流水",
  accounts: "账户与净值",
  investments: "投资",
  recurring: "周期与目标",
  planning: "规划与工具",
  settings: "设置",
};

const ROUTE_ALIASES: Record<string, Route> = {
  overview: "overview",
  today: "overview",
  ledger: "ledger",
  accounts: "accounts",
  balance: "accounts",
  investments: "investments",
  recurring: "recurring",
  subs: "recurring",
  goals: "recurring",
  planning: "planning",
  categories: "planning",
  ventures: "planning",
  shock: "planning",
  settings: "settings",
};

/** 窄屏底部标签栏常驻的 4 个旗舰入口；其余收进「更多」抽屉 */
const MOBILE_PRIMARY: readonly Route[] = ["overview", "ledger", "accounts", "recurring"];

function useRoute(): [Route, (r: Route) => void] {
  const read = (): Route => {
    const raw = location.hash.replace(/^#\/?/, "").split("?")[0] ?? "";
    return ROUTE_ALIASES[raw] ?? "overview";
  };
  const [route, setRoute] = useState<Route>(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  const navigate = useCallback((r: Route) => {
    location.hash = `/${r}`;
  }, []);
  return [route, navigate];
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

/** 顶栏外观控制中心，与设置页共用外观偏好。 */
function AppearanceMenu({
  open: controlledOpen,
  onOpenChange,
}: {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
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
          aria-label={`外观设置：${choiceLabel} · ${accentLabel} · ${densityLabel}（快捷键 ⌘⇧L 切换深浅色）`}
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
              className="num rounded border border-border/80 bg-muted px-1.5 py-0.5 font-mono text-[11px] leading-none text-muted-foreground"
            >
              ⌘⇧L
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
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <label htmlFor="appearance-custom-hex" className="font-medium text-foreground">
                    自定义颜色
                  </label>
                  <span>{accent === "custom" ? "已启用" : "OKLCH 自动校正对比度"}</span>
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
                      <span className="num text-[11px] text-muted-foreground">{opt.hint}</span>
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

          <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-2.5 text-[11px] text-muted-foreground">
            <span>⌘⇧L 切换浅 / 深 / 系统</span>
            {isCustomized && (
              <button
                type="button"
                onClick={resetAppearance}
                data-testid="appearance-reset"
                className="inline-flex min-h-7 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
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

/** ⌘⇧L 快捷键轻量顶部提示 + 读屏 aria-live="polite" 状态播报区 */
function ThemeStatusLive() {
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
              className="num rounded border border-border/80 bg-muted px-1 py-0.5 font-mono text-[11px] leading-none text-muted-foreground"
            >
              ⌘⇧L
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

function PrivacyToggleButton() {
  const { masked, toggle } = usePrivacy();
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={masked}
      aria-label={masked ? "关闭隐私遮罩 (⌘⇧P)" : "开启隐私遮罩 (⌘⇧P)"}
      title={masked ? "关闭隐私遮罩 (⌘⇧P)" : "开启隐私遮罩 (⌘⇧P)"}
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
      className="mt-3 flex min-h-11 w-full items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted/50"
    >
      <span className="flex items-center gap-2">
        {masked ? (
          <EyeOff className="size-4 text-primary" strokeWidth={1.75} aria-hidden="true" />
        ) : (
          <Eye className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
        )}
        <span>隐私金额遮罩</span>
      </span>
      <span className="text-[11px] text-muted-foreground">{masked ? "已开启 · 点按恢复" : "已关闭"}</span>
    </button>
  );
}

export default function App() {
  const [route, go] = useRoute();
  const sidebarIndicator = useRef<HTMLSpanElement>(null);
  const previousRoute = useRef(route);

  useLayoutEffect(() => {
    const indicator = sidebarIndicator.current;
    const nav = indicator?.parentElement;
    const active = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!indicator || !nav || !active) return;
    const measure = () => {
      const height = active.offsetHeight;
      if (!height) {
        indicator.hidden = true;
        return;
      }
      nav.style.setProperty("--nav-y", `${active.offsetTop}px`);
      nav.style.setProperty("--nav-h", `${height}px`);
      indicator.hidden = false;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [route]);

  useEffect(() => {
    if (previousRoute.current === route) return;
    previousRoute.current = route;
    const main = document.getElementById("main");
    if (!main?.animate || readMotionMode() === "reduced") return;
    const animation = main.animate(
      [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }],
      { duration: 180, easing: getComputedStyle(main).getPropertyValue("--ease-out-quart").trim() },
    );
    return () => animation.cancel();
  }, [route]);

  const { info, scopeKey, setDataset } = useWorkspace();
  const [layoutPrefs, updateLayoutPrefs] = useWorkspaceLayoutPrefs();
  const { platform: keymapPlatform, config: keymapConfig, bindings: keyBindings } = useKeymapConfig();
  const isWideViewport = useWideViewport();
  const dockedReservePx = useDockedInspectorReservePx();
  const sidebarCollapsed = layoutPrefs.sidebarCollapsed;
  const activeDockReserve = isWideViewport ? dockedReservePx : 0;

  useEffect(() => {
    const rawPlat = (info?.platform || (typeof navigator !== "undefined" ? navigator.platform : "")).toLowerCase();
    const detected = rawPlat.includes("win") ? "windows" : rawPlat.includes("mac") || rawPlat.includes("darwin") ? "macos" : "linux";
    document.documentElement.dataset.platform = detected;
  }, [info?.platform]);
  const { session: authSession } = useAuth();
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
  const conflicts = useSyncConflicts();
  const unreadConflicts = conflicts.unreadCount;
  const [reviewMounted, setReviewMounted] = useState(false);
  const [pendingLedgerAccountId, setPendingLedgerAccountId] = useState<string | undefined>(undefined);
  const [scrollState, setScrollState] = useState({ scrollY: 0, scrollProgress: 0 });
  useEffect(() => {
    if (conflicts.reviewOpen) setReviewMounted(true);
  }, [conflicts.reviewOpen]);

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

  const navigateSettingsSection = useCallback(
    (sectionId?: string) => {
      if (sectionId) {
        sessionStorage.setItem("yunshu.settingsScrollTarget", sectionId);
      }
      if (route !== "settings") {
        go("settings");
      } else if (sectionId) {
        requestAnimationFrame(() => {
          const el = document.getElementById(sectionId);
          if (el) {
            el.scrollIntoView({ behavior: "smooth", block: "start" });
            sessionStorage.removeItem("yunshu.settingsScrollTarget");
          }
        });
      }
    },
    [route, go],
  );

  // 设置页按需滚动定位（供 WorkspaceAccountMenu / 命令面板跳转具体分区）
  useEffect(() => {
    if (route !== "settings") return;
    const targetId = sessionStorage.getItem("yunshu.settingsScrollTarget");
    if (!targetId) return;
    let attempts = 0;
    const tryScroll = () => {
      const el = document.getElementById(targetId);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
        sessionStorage.removeItem("yunshu.settingsScrollTarget");
        return;
      }
      if (++attempts < 12) {
        window.setTimeout(tryScroll, 80);
      }
    };
    window.setTimeout(tryScroll, 60);
  }, [route]);
  // 从「更多」抽屉直达：先收起 vaul 抽屉，等它退场后再开审阅抽屉，避免两层遮罩同时抢焦点与 pointer-events
  const openConflictsFromMore = () => {
    setMoreOpen(false);
    window.setTimeout(conflicts.openReview, 360);
  };

  const openSyncProxySettings = useCallback(() => {
    navigateSettingsSection("sync-proxy-panel");
    if (route === "settings") {
      window.dispatchEvent(new CustomEvent(EVENT_OPEN_SYNC_PROXY, { detail: { focus: "sync" } }));
    }
  }, [navigateSettingsSection, route]);

  // 窄屏导航：换页回到页顶；再点当前页也回到页顶（iOS 标签栏惯例）。桌面侧栏行为不变。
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

      // 1. 输入焦点内仍允许的全局命令（⌘K / Ctrl+K 搜索、⌘\ / Ctrl+\ 折叠左侧胶囊）
      if (matchesKeyBinding(e, keyBindings["open-search"], keymapPlatform)) {
        e.preventDefault();
        clearChord();
        setSearchOpen((open) => !open);
        return;
      }
      if (matchesKeyBinding(e, keyBindings["toggle-sidebar"], keymapPlatform)) {
        e.preventDefault();
        clearChord();
        updateLayoutPrefs({ sidebarCollapsed: !layoutPrefs.sidebarCollapsed });
        return;
      }

      if (editable) return;

      // 2. 非输入焦点：工作区与快记快捷键（跨平台 + 支持自定义录制与中文 IME 物理键兜底）
      if (matchesKeyBinding(e, keyBindings["toggle-dataset"], keymapPlatform)) {
        e.preventDefault();
        clearChord();
        const nextDataset = info?.dataset === "demo" ? "real" : "demo";
        void setDataset(nextDataset);
        return;
      }
      if (matchesKeyBinding(e, keyBindings["open-account-switcher"], keymapPlatform)) {
        e.preventDefault();
        clearChord();
        setAccountMenuOpen((v) => !v);
        return;
      }
      if (matchesKeyBinding(e, keyBindings["paste-quick-entry"], keymapPlatform)) {
        e.preventDefault();
        clearChord();
        void readClipboardImageFile().then((pastedFile) => {
          triggerPasteQuickEntry(pastedFile, route === "ledger", () => go("ledger"));
        });
        return;
      }
      if (matchesKeyBinding(e, keyBindings["quick-entry"], keymapPlatform)) {
        e.preventDefault();
        clearChord();
        sessionStorage.setItem("yunshu.openCreate", "1");
        window.dispatchEvent(new CustomEvent(EVENT_OPEN_QUICK_ENTRY));
        if (route !== "overview" && route !== "ledger") {
          go("ledger");
        }
        return;
      }
      if (matchesKeyBinding(e, keyBindings["import-csv"], keymapPlatform)) {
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
        if (matchesKeyBinding(e, keyBindings[navActionId], keymapPlatform)) {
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
      if (matchesKeyBinding(e, keyBindings["open-shortcuts"], keymapPlatform)) {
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
  }, [go, route, info?.dataset, setDataset, keymapMode, keymapConfig.preset, keyBindings, keymapPlatform, layoutPrefs.sidebarCollapsed, updateLayoutPrefs]);

  useEffect(() => {
    return () => {
      if (chordTimerRef.current != null) {
        window.clearTimeout(chordTimerRef.current);
      }
    };
  }, []);

  return (
    <PrivacyProvider>
    <PageAnchorProvider>
    <div className="yunshu-shell flex min-h-svh bg-background">
      <ThemeStatusLive />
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
        data-collapsed={sidebarCollapsed ? "true" : undefined}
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
              "app-titlebar-drag mb-4 flex items-center gap-2",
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
                <span className="rounded-md bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground">
                  2.1
                </span>
              )}
              <button
                type="button"
                data-testid="sidebar-collapse-toggle"
                onClick={() => updateLayoutPrefs({ sidebarCollapsed: !sidebarCollapsed })}
                aria-label={sidebarCollapsed ? "展开左侧导航胶囊" : "折叠为图标导航胶囊"}
                title={
                  sidebarCollapsed
                    ? `展开导航栏 (${formatKeyBinding(keyBindings["toggle-sidebar"], keymapPlatform)})`
                    : `折叠为紧凑胶囊 (${formatKeyBinding(keyBindings["toggle-sidebar"], keymapPlatform)})`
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

          <nav
            className={cn("relative flex flex-col gap-1", sidebarCollapsed && "w-full items-center")}
            aria-label="主导航"
          >
            <span ref={sidebarIndicator} hidden className="ys-nav-indicator" data-testid="sidebar-nav-indicator" aria-hidden="true" />
            {NAV.filter((n) => n.route !== "settings").map((n) => {
              const Icon = n.icon;
              const active = route === n.route;
              return (
                <button
                  key={n.route}
                  type="button"
                  onClick={() => go(n.route)}
                  aria-current={active ? "page" : undefined}
                  aria-label={sidebarCollapsed ? n.label : undefined}
                  title={sidebarCollapsed ? n.label : undefined}
                  data-testid={`nav-${n.route}`}
                  className={cn(
                    "ys-nav-pill group/nav relative flex h-10 cursor-pointer items-center rounded-[12px] border border-transparent text-sm transition-all",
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
              onClick={() => go("settings")}
              aria-current={route === "settings" ? "page" : undefined}
              aria-label={sidebarCollapsed ? "设置" : undefined}
              title={sidebarCollapsed ? "设置" : undefined}
              data-testid="nav-settings"
              className={cn(
                "ys-nav-pill group/nav relative flex h-9 cursor-pointer items-center rounded-[12px] border border-transparent text-sm transition-all",
                sidebarCollapsed ? "size-10 justify-center px-0" : "gap-2.5 px-2.5",
                route === "settings"
                  ? "font-medium text-foreground"
                  : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
              )}
            >
              <Settings2
                className={cn(
                  "size-[17px] shrink-0",
                  route === "settings" ? "text-primary" : "text-muted-foreground group-hover/nav:text-foreground",
                )}
                strokeWidth={1.75}
                aria-hidden="true"
              />
              {!sidebarCollapsed && <span className="truncate">设置</span>}
              {unreadConflicts > 0 && (
                <span
                  data-testid="sidebar-settings-conflict-badge"
                  className={cn(
                    "num inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-warning px-1 text-[11px] leading-none font-semibold text-background",
                    sidebarCollapsed ? "absolute -top-0.5 -right-0.5" : "ml-auto",
                  )}
                >
                  {unreadConflicts}
                  <span className="sr-only"> 条同步冲突未读</span>
                </span>
              )}
            </button>
            {!sidebarCollapsed && unreadConflicts > 0 && (
              <button
                type="button"
                data-testid="sidebar-conflict-cue"
                onClick={conflicts.openReview}
                className="flex min-h-9 items-center gap-1.5 rounded-xl border border-warning/40 bg-warning-bg px-2.5 py-1.5 text-left text-xs font-medium text-warning transition-colors hover:bg-warning-bg/80"
              >
                <GitMerge className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                <span className="truncate">{unreadConflicts} 条同步冲突待审阅</span>
              </button>
            )}
            {!sidebarCollapsed && authSession.status === "offline_degraded" && (
              <button
                type="button"
                data-testid="sidebar-offline-sync-cue"
                onClick={() => go("settings")}
                className="flex min-h-9 items-center gap-1.5 rounded-xl border border-warning/40 bg-warning-bg px-2.5 py-1.5 text-left text-xs font-medium text-warning transition-colors hover:bg-warning-bg/80"
              >
                <WifiOff className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                <span className="truncate">同步离线 · 本地只读</span>
              </button>
            )}
            {!sidebarCollapsed && (
              <div className="px-0.5 pt-1">
                <SyncProxyStatusIndicator
                  variant="menu"
                  testId="sidebar-proxy-indicator"
                  onOpenSettings={openSyncProxySettings}
                />
                <WorkspaceAccountMenu
                  open={accountMenuOpen}
                  onOpenChange={setAccountMenuOpen}
                  onNavigateSettings={navigateSettingsSection}
                  onOpenAppearance={() => setAppearanceOpen(true)}
                  onOpenShortcuts={() => setShortcutHelpOpen(true)}
                  data-testid="sidebar-runtime-status"
                />
              </div>
            )}
          </div>
        </div>
      </aside>
      <div
        className="ys-main-dock-aware flex min-w-0 flex-1 flex-col"
        style={activeDockReserve > 0 ? { paddingRight: `${activeDockReserve}px` } : undefined}
      >
        {/* UI-SPATIAL-V2 单层 56px 磨砂空间顶栏：彻底告别三层堆叠与遮挡 FAB */}
        <header
          className={cn(
            "yunshu-topbar ys-glass-topbar app-titlebar-drag sticky top-0 z-30 flex h-[calc(3.5rem+env(safe-area-inset-top))] items-center gap-3 px-4 pt-[env(safe-area-inset-top)] pr-[max(1rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))] md:z-20 md:px-6 md:pr-[max(1.5rem,env(safe-area-inset-right))] md:pl-6",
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
            <h1 className="truncate text-base leading-tight font-semibold tracking-tight md:text-xl">
              {TITLE[route]}
            </h1>
            <span className="max-sm:hidden">
              <DemoDataBanner />
            </span>
          </div>

          {/* 居中命令与一句话快记触发器 */}
          <div className="app-titlebar-no-drag hidden flex-1 justify-center md:flex">
            <button
              type="button"
              data-testid="global-search-trigger"
              onClick={() => setSearchOpen(true)}
              className="ys-spatial-command-pill flex h-9 w-full max-w-sm cursor-pointer items-center justify-between gap-2 rounded-full px-3.5 text-xs text-muted-foreground"
            >
              <span className="flex min-w-0 items-center gap-2 truncate">
                <Search className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden="true" />
                <span className="truncate">搜索或输入「午饭 45 招行卡」…</span>
              </span>
              <kbd
                data-testid="topbar-search-kbd"
                className="ys-kbd shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px]"
              >
                {formatKeyBinding(keyBindings["open-search"], keymapPlatform)}
              </kbd>
            </button>
          </div>

          <div className="app-titlebar-no-drag ml-auto flex shrink-0 items-center gap-1.5 md:ml-0 md:gap-2">
            {route !== "settings" && (
              <Button
                type="button"
                size="sm"
                data-testid="topbar-primary-cta"
                aria-label={
                  route === "accounts"
                    ? "添加账户"
                    : route === "investments"
                      ? "添加持仓"
                      : route === "recurring"
                        ? "新建周期"
                        : "记一笔"
                }
                onClick={() => {
                  if (route === "accounts") {
                    window.dispatchEvent(new CustomEvent(EVENT_OPEN_CREATE_ASSET));
                  } else if (route === "recurring") {
                    window.dispatchEvent(new CustomEvent(EVENT_OPEN_CREATE_SUB));
                  } else if (route === "investments") {
                    window.dispatchEvent(new CustomEvent("yunshu:open-create-investment"));
                  } else {
                    sessionStorage.setItem("yunshu.openCreate", "1");
                    window.dispatchEvent(new CustomEvent(EVENT_OPEN_QUICK_ENTRY));
                    if (route !== "overview" && route !== "ledger") {
                      go("ledger");
                    }
                  }
                }}
              >
                <Plus className="size-3.5" strokeWidth={2} aria-hidden="true" />
                <span className="max-sm:hidden">
                  {route === "accounts"
                    ? "添加账户"
                    : route === "investments"
                      ? "添加持仓"
                      : route === "recurring"
                        ? "新建周期"
                        : "记一笔"}
                </span>
              </Button>
            )}
            <PrivacyToggleButton />
            <AppearanceMenu open={appearanceOpen} onOpenChange={setAppearanceOpen} />
          </div>
        </header>
        <main
          id="main"
          tabIndex={-1}
          data-canvas-mode={layoutPrefs.wideCanvasMode}
          className={cn(
            "mx-auto w-full flex-1 rounded-sm p-4 pr-[max(1rem,env(safe-area-inset-right))] pb-[calc(5.5rem+env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] md:p-[var(--density-main-pad)] md:pr-[max(var(--density-main-pad),env(safe-area-inset-right))] md:pb-[max(var(--density-main-pad),env(safe-area-inset-bottom))]",
            layoutPrefs.wideCanvasMode === "full" ? "max-w-none" : "max-w-[1880px]",
          )}
        >
          {/* 先确认数据集，切换后丢弃旧页面的结果、筛选和抽屉。设置页单独保留分区。 */}
          {!info && route !== "settings" && <Skeleton className="h-96 w-full rounded-2xl" />}
          {info && route !== "settings" && (
            <AppErrorBoundary key={`eb:${scopeKey}:${route}`} scope={TITLE[route]} onNavigateHome={() => go("overview")}>
              <Suspense key={scopeKey} fallback={<Skeleton className="h-96 w-full rounded-2xl" />}>
                {route === "overview" && <TodayPage />}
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
              </Suspense>
            </AppErrorBoundary>
          )}
          {route === "settings" && (
            <AppErrorBoundary key="eb:settings" scope="设置" onNavigateHome={() => go("overview")}>
              <Suspense fallback={<Skeleton className="h-96 w-full rounded-2xl" />}>
                <SettingsPage onOpenLedgerForAccount={openLedgerForAccount} />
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
        moreBadge={unreadConflicts}
        onNavigate={goMobile}
        onOpenMore={() => setMoreOpen(true)}
        onOpenSearch={() => setSearchOpen(true)}
      />
      <MobileMoreDrawer
        open={moreOpen}
        onOpenChange={setMoreOpen}
        items={NAV}
        route={route}
        onNavigate={goMobile}
        badges={{ settings: unreadConflicts }}
      >
        {unreadConflicts > 0 && (
          <button
            type="button"
            data-testid="mobile-more-conflict-cue"
            onClick={openConflictsFromMore}
            className="mt-4 flex min-h-11 w-full items-center gap-1.5 rounded-lg border border-warning/40 bg-warning-bg px-3 text-left text-xs font-medium text-warning"
          >
            <GitMerge className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span className="truncate">{unreadConflicts} 条同步冲突待审阅 · 查看谁覆盖了哪个字段</span>
          </button>
        )}
        {authSession.status === "offline_degraded" && (
          <button
            type="button"
            onClick={() => goMobile("settings")}
            className="mt-4 flex min-h-11 w-full items-center gap-1.5 rounded-lg border border-warning/40 bg-warning-bg px-3 text-left text-xs font-medium text-warning"
          >
            <WifiOff className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            <span className="truncate">同步离线 · 本地只读 · 去设置处理</span>
          </button>
        )}
        <MobilePrivacyDrawerButton />
        <SyncProxyStatusIndicator
          variant="menu"
          testId="mobile-proxy-indicator"
          className="mt-2.5 min-h-11 rounded-lg px-3"
          onOpenSettings={() => {
            setMoreOpen(false);
            openSyncProxySettings();
          }}
        />
        <div className="mt-5 border-t border-border pt-3 text-xs text-muted-foreground">
          <WorkspaceAccountMenu
            compact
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
        {searchMounted && scopeKey && <GlobalSearchPalette key={scopeKey} open={searchOpen}
          onOpenChange={setSearchOpen} onNavigate={path => { location.hash = path; }} />}
        {shortcutHelpOpen && <ShortcutHelpDialog open onOpenChange={setShortcutHelpOpen}
          currentRoute={route} pendingChord={pendingChord} />}
      </Suspense>
      {pendingChord && (
        <div
          role="status"
          aria-live="polite"
          data-testid="chord-indicator"
          className="pointer-events-none fixed right-4 bottom-4 z-50 inline-flex items-center gap-1.5 rounded-lg border border-border bg-popover px-3 py-1.5 text-xs font-medium text-popover-foreground shadow-md max-md:bottom-[calc(var(--mobile-tabbar-h)+0.75rem)]"
        >
          <kbd className="ys-kbd num inline-flex h-5 min-w-5 items-center justify-center rounded px-1 font-mono text-[11px]">
            {pendingChord}
          </kbd>
          <span className="text-muted-foreground">→ 等待目标键 (o/l/a/i/s/p/,)</span>
        </div>
      )}
      <GlobalDropImportOverlay />
      {reviewMounted && (
        <Suspense fallback={null}>
          <ConflictReviewSheet />
        </Suspense>
      )}
    </div>
    </PageAnchorProvider>
    </PrivacyProvider>
  );
}
