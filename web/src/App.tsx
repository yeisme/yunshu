import { lazy, Suspense, useEffect, useState, type KeyboardEvent } from "react";
import {
  Briefcase,
  Check,
  ChevronDown,
  Cpu,
  Database,
  FlaskConical,
  Monitor,
  Moon,
  ReceiptText,
  Repeat,
  RotateCcw,
  Scale,
  Settings2,
  ShieldAlert,
  Sun,
  Tags,
  Target,
  WifiOff,
  type LucideIcon,
} from "lucide-react";
import { Popover } from "radix-ui";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Skeleton } from "@/components/ui/skeleton";
import {
  ACCENT_PRESETS,
  DENSITY_OPTIONS,
  THEME_OPTIONS,
  useTheme,
  type ThemeChoice,
} from "@/lib/theme";
import { useWorkspace } from "@/lib/go";
import { useAuth } from "@/lib/auth-context";
import { isPreview } from "@/lib/mygo-preview";
import { mmdd, timeHM } from "@/lib/format";
import { cn } from "@/lib/utils";
import { GlobalSearchPalette, SearchTriggerButton } from "@/components/yunshu/search";

const TodayPage = lazy(() => import("@/pages/Today"));
const GoalsPage = lazy(() => import("@/pages/Goals"));
const VenturesPage = lazy(() => import("@/pages/Ventures"));
const AssetsPage = lazy(() => import("@/pages/AssetsLiabilities"));
const ShockRunwayPage = lazy(() => import("@/pages/ShockRunway"));
const LedgerPage = lazy(() => import("@/pages/Ledger"));
const CategoriesPage = lazy(() => import("@/pages/Categories"));
const SubsPage = lazy(() => import("@/pages/Subs"));
const SettingsPage = lazy(() => import("@/pages/Settings"));

type Route = "today" | "ledger" | "categories" | "goals" | "ventures" | "balance" | "shock" | "subs" | "settings";
const NAV: { route: Route; label: string; icon: LucideIcon; group: string }[] = [
  { route: "today", label: "今日", icon: Sun, group: "钱" },
  { route: "ledger", label: "账本", icon: ReceiptText, group: "钱" },
  { route: "categories", label: "分类", icon: Tags, group: "钱" },
  { route: "goals", label: "目标", icon: Target, group: "规划" },
  { route: "ventures", label: "事业", icon: Briefcase, group: "规划" },
  { route: "balance", label: "资产负债", icon: Scale, group: "规划" },
  { route: "shock", label: "压力测试", icon: ShieldAlert, group: "规划" },
  { route: "subs", label: "订阅", icon: Repeat, group: "生活" },
  { route: "settings", label: "设置", icon: Settings2, group: "生活" },
];
const TITLE: Record<Route, string> = { today: "今日", ledger: "账本", categories: "分类", goals: "目标", ventures: "事业", balance: "资产负债", shock: "压力测试", subs: "订阅", settings: "设置" };
const SUBTITLE: Record<Route, string> = {
  today: "本月到现在为止 · 只算已确认",
  ledger: "每一笔都能回答「算不算」",
  categories: "多维分类图表分析、分类体系管理与归类规则",
  goals: "目标倒推每月要存多少",
  ventures: "投入与回报的因果账 · 分摊比例显式可见",
  balance: "净值、负债与四项健康指标",
  shock: "收入中断、一次性支出与固定成本上涨下的现金流跑道（只读）",
  subs: "一切按周期扣的钱：开始 → 当前周期 → 下次扣费 → 结束",
  settings: "同步 · 外观 · 账户 · 来源 · 归类规则 · 确认历史 · 口径",
};
const ROUTES = new Set<string>(Object.keys(TITLE));

function useRoute(): [Route, (r: Route) => void] {
  const read = (): Route => {
    const r = location.hash.replace(/^#\/?/, "");
    return (ROUTES.has(r) ? r : "today") as Route;
  };
  const [route, setRoute] = useState<Route>(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return [route, (r) => (location.hash = `/${r}`)];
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

/** 顶栏外观控制中心：统一承载深浅色、5 预设强调色、两档密度与 ⌘⇧L 快捷键说明。 */
function AppearanceMenu() {
  const { choice, resolved, setChoice, accent, setAccent, density, setDensity, resetAppearance } = useTheme();
  const [open, setOpen] = useState(false);

  const ModeIcon = themeIconFor(choice);
  const choiceLabel = THEME_OPTIONS.find((o) => o.value === choice)?.label ?? "跟随系统";
  const accentLabel = ACCENT_PRESETS.find((p) => p.id === accent)?.label ?? "系统蓝";
  const densityLabel = DENSITY_OPTIONS.find((d) => d.value === density)?.label ?? "舒适";
  const isCustomized = choice !== "system" || accent !== "blue" || density !== "comfortable";

  const themeValues = THEME_OPTIONS.map((o) => o.value);
  const accentValues = ACCENT_PRESETS.map((p) => p.id);
  const densityValues = DENSITY_OPTIONS.map((d) => d.value);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          data-testid="appearance-trigger"
          aria-label={`外观设置：${choiceLabel} · ${accentLabel} · ${densityLabel}（快捷键 ⌘⇧L 切换深浅色）`}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-xs text-foreground transition-colors hover:bg-muted"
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
          data-slot="appearance-popover"
          data-testid="appearance-popover"
          className="z-50 w-72 rounded-xl border border-border bg-popover/95 p-3.5 text-popover-foreground shadow-lg backdrop-blur-md"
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
                className="flex items-center justify-between gap-1"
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
                      onKeyDown={(e) => handleRadioGroupKeyDown(e, accentValues, accent, setAccent)}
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

function DatasetSwitch() {
  const { info, setDataset } = useWorkspace();
  if (!info) return null;
  return (
    <ToggleGroup type="single" size="sm" variant="segmented" value={info.dataset} onValueChange={(v) => v && void setDataset(v)} aria-label="数据集">
      {info.datasets.map((d) => (
        <Tooltip key={d.key}>
          <TooltipTrigger asChild>
            <ToggleGroupItem value={d.key} className="px-2.5 text-xs">
              {d.key === "demo" ? <FlaskConical className="size-3.5" strokeWidth={1.75} aria-hidden="true" /> : <Database className="size-3.5" strokeWidth={1.75} aria-hidden="true" />}
              {d.label}
            </ToggleGroupItem>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="max-w-64">{d.description}（{d.entry_count} 条）</TooltipContent>
        </Tooltip>
      ))}
    </ToggleGroup>
  );
}

function focusMain() {
  const main = document.getElementById("main");
  if (!main) return;
  main.focus();
  main.scrollIntoView({ block: "start" });
}

export default function App() {
  const [route, go] = useRoute();
  const { info } = useWorkspace();
  const { session: authSession } = useAuth();
  const [searchOpen, setSearchOpen] = useState(false);
  const preview = isPreview();
  const groups = [...new Set(NAV.map((n) => n.group))];
  return (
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
      <aside className="yunshu-sidebar sticky top-0 hidden h-svh w-56 shrink-0 flex-col border-r bg-sidebar px-3 py-4 md:flex">
        <div className="mb-5 flex items-center gap-2 px-2">
          <span className="grid size-7 place-items-center rounded-lg bg-primary text-sm font-semibold text-primary-foreground" aria-hidden="true">枢</span>
          <span className="font-semibold">云枢</span>
        </div>
        <nav className="flex flex-col gap-4" aria-label="主导航">
          {groups.map((g) => (
            <div key={g} className="flex flex-col gap-0.5">
              <span className="px-2 pb-1 text-xs font-medium text-muted-foreground">{g}</span>
              {NAV.filter((n) => n.group === g).map((n) => (
                <button
                  key={n.route}
                  type="button"
                  onClick={() => go(n.route)}
                  aria-current={route === n.route ? "page" : undefined}
                  className={cn(
                    "group/nav flex h-9 items-center gap-2.5 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-foreground/[0.04] hover:text-foreground",
                    // Finder 式选中：一档更实的灰阶底 + 强调色图标；不用整块强调色填充，保持侧栏安静
                    route === n.route && "bg-foreground/[0.07] font-medium text-foreground hover:bg-foreground/[0.07]",
                  )}
                >
                  <n.icon
                    className={cn("size-4 shrink-0", route === n.route ? "text-primary" : "text-muted-foreground group-hover/nav:text-foreground")}
                    strokeWidth={route === n.route ? 1.75 : 1.5}
                    aria-hidden="true"
                  />
                  {n.label}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="mt-auto flex flex-col gap-2 border-t border-sidebar-border px-2 pt-3 text-xs text-muted-foreground">
          {authSession.status === "offline_degraded" && (
            <button
              type="button"
              data-testid="sidebar-offline-sync-cue"
              onClick={() => go("settings")}
              className="flex min-h-9 items-center gap-1.5 rounded-md border border-warning/40 bg-warning-bg px-2 py-1.5 text-left text-xs font-medium text-warning transition-colors hover:bg-warning-bg/80"
            >
              <WifiOff className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              <span className="truncate">同步离线 · 本地只读</span>
            </button>
          )}
          <div className="flex flex-col gap-0.5" data-testid="sidebar-runtime-status">
            <span className="flex items-center gap-1.5 text-foreground/80">
              <Cpu className="size-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
              <span className="truncate">{preview ? "浏览器预览 · Go 响应快照" : `MyGo · ${info?.go_version ?? ""} · ${info?.platform ?? ""}`}</span>
            </span>
            {info && (
              <span className="num pl-5">
                数据截至 {mmdd(info.as_of)} {timeHM(info.as_of)}
                <span className="block truncate">{info.timezone}</span>
              </span>
            )}
          </div>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="yunshu-topbar sticky top-0 z-10 flex h-14 items-center gap-3 border-b bg-background/95 px-4 backdrop-blur md:px-6">
          <nav className="flex gap-1 md:hidden" aria-label="主导航（窄屏）">
            {NAV.map((n) => (
              <button key={n.route} type="button" onClick={() => go(n.route)} aria-label={n.label} aria-current={route === n.route ? "page" : undefined} className={cn("grid size-8 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/[0.04] hover:text-foreground", route === n.route && "bg-foreground/[0.07] text-primary")}>
                <n.icon className="size-4" strokeWidth={1.5} aria-hidden="true" />
              </button>
            ))}
          </nav>
          <div className="sr-only md:not-sr-only md:flex md:min-w-0 md:flex-1 md:flex-col">
            <h1 className="truncate text-xl leading-tight font-semibold">{TITLE[route]}</h1>
            <span className="truncate text-xs text-muted-foreground">{SUBTITLE[route]}</span>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {info?.dataset === "demo" && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    tabIndex={0}
                    role="status"
                    data-testid="demo-data-banner"
                    className="inline-flex h-7 items-center gap-1.5 rounded-full border border-warning/40 bg-warning-bg px-2.5 text-xs font-medium whitespace-nowrap text-warning"
                  >
                    <FlaskConical className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                    演示数据 · 非真实
                  </span>
                </TooltipTrigger>
                <TooltipContent side="bottom" className="max-w-72">
                  {preview
                    ? "固定种子演示数据 + 浏览器快照回放（非真实个人账本与工资单）"
                    : "固定种子生成的演示数据集，仅用于功能预览，与真实本地 SQLite 账本严格隔离"}
                </TooltipContent>
              </Tooltip>
            )}
            <SearchTriggerButton onClick={() => setSearchOpen(true)} />
            <DatasetSwitch />
            <AppearanceMenu />
          </div>
        </header>
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1400px] flex-1 rounded-sm p-4 md:p-[var(--density-main-pad)]">
          <Suspense fallback={<Skeleton className="h-96 w-full" />}>
            {route === "today" && <TodayPage />}
            {route === "ledger" && <LedgerPage />}
            {route === "categories" && <CategoriesPage />}
            {route === "goals" && <GoalsPage />}
            {route === "ventures" && <VenturesPage />}
            {route === "balance" && <AssetsPage />}
            {route === "shock" && <ShockRunwayPage />}
            {route === "subs" && <SubsPage />}
            {route === "settings" && <SettingsPage />}
          </Suspense>
        </main>
      </div>
      <GlobalSearchPalette
        open={searchOpen}
        onOpenChange={setSearchOpen}
        onNavigate={(path) => {
          location.hash = path;
        }}
      />
    </div>
  );
}
