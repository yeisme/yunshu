import { lazy, Suspense, useEffect, useState } from "react";
import { Briefcase, Cpu, Database, FlaskConical, Monitor, Moon, ReceiptText, Repeat, Scale, Settings2, ShieldAlert, Sun, Target, type LucideIcon } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { useTheme, type ThemeChoice } from "@/lib/theme";
import { useWorkspace } from "@/lib/go";
import { isPreview } from "@/lib/mygo-preview";
import { mmdd, timeHM } from "@/lib/format";
import { cn } from "@/lib/utils";

const TodayPage = lazy(() => import("@/pages/Today"));
const GoalsPage = lazy(() => import("@/pages/Goals"));
const VenturesPage = lazy(() => import("@/pages/Ventures"));
const AssetsPage = lazy(() => import("@/pages/AssetsLiabilities"));
const ShockRunwayPage = lazy(() => import("@/pages/ShockRunway"));
const LedgerPage = lazy(() => import("@/pages/Ledger"));
const SubsPage = lazy(() => import("@/pages/Subs"));
const SettingsPage = lazy(() => import("@/pages/Settings"));

type Route = "today" | "ledger" | "goals" | "ventures" | "balance" | "shock" | "subs" | "settings";
const NAV: { route: Route; label: string; icon: LucideIcon; group: string }[] = [
  { route: "today", label: "今日", icon: Sun, group: "钱" },
  { route: "ledger", label: "账本", icon: ReceiptText, group: "钱" },
  { route: "goals", label: "目标", icon: Target, group: "规划" },
  { route: "ventures", label: "事业", icon: Briefcase, group: "规划" },
  { route: "balance", label: "资产负债", icon: Scale, group: "规划" },
  { route: "shock", label: "压力测试", icon: ShieldAlert, group: "规划" },
  { route: "subs", label: "订阅", icon: Repeat, group: "生活" },
  { route: "settings", label: "设置", icon: Settings2, group: "生活" },
];
const TITLE: Record<Route, string> = { today: "今日", ledger: "账本", goals: "目标", ventures: "事业", balance: "资产负债", shock: "压力测试", subs: "订阅", settings: "设置" };
const SUBTITLE: Record<Route, string> = {
  today: "本月到现在为止 · 只算已确认",
  ledger: "每一笔都能回答「算不算」",
  goals: "目标倒推每月要存多少",
  ventures: "投入与回报的因果账 · 分摊比例显式可见",
  balance: "净值、负债与四项健康指标",
  shock: "收入中断、一次性支出与固定成本上涨下的现金流跑道（只读）",
  subs: "一切按周期扣的钱：开始 → 当前周期 → 下次扣费 → 结束",
  settings: "来源 · 归类规则 · 确认历史 · 口径 · 外观",
};
const ROUTES = new Set<string>(Object.keys(TITLE));
/** 只在键盘聚焦时显示的「跳到正文」：用按钮挪焦点，不改 hash（hash 归路由用） */
const NAV_FOCUS = "outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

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

function ThemeSwitch() {
  const { choice, setChoice } = useTheme();
  return (
    <ToggleGroup type="single" size="sm" variant="outline" value={choice} onValueChange={(v) => v && setChoice(v as ThemeChoice)} aria-label="深浅色">
      <ToggleGroupItem value="light" aria-label="浅色"><Sun className="size-4" strokeWidth={1.5} aria-hidden /></ToggleGroupItem>
      <ToggleGroupItem value="system" aria-label="跟随系统"><Monitor className="size-4" strokeWidth={1.5} aria-hidden /></ToggleGroupItem>
      <ToggleGroupItem value="dark" aria-label="深色"><Moon className="size-4" strokeWidth={1.5} aria-hidden /></ToggleGroupItem>
    </ToggleGroup>
  );
}

function DatasetSwitch() {
  const { info, setDataset } = useWorkspace();
  if (!info) return null;
  return (
    <ToggleGroup type="single" size="sm" variant="outline" value={info.dataset} onValueChange={(v) => v && void setDataset(v)} aria-label="数据集">
      {info.datasets.map((d) => (
        <Tooltip key={d.key}>
          <TooltipTrigger asChild>
            <ToggleGroupItem value={d.key} className="px-2.5 text-xs">
              {d.key === "demo" ? <FlaskConical className="size-3.5" strokeWidth={1.75} aria-hidden /> : <Database className="size-3.5" strokeWidth={1.75} aria-hidden />}
              {d.label}
            </ToggleGroupItem>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="max-w-64">{d.description}（{d.entry_count} 条）</TooltipContent>
        </Tooltip>
      ))}
    </ToggleGroup>
  );
}

export default function App() {
  const [route, go] = useRoute();
  const { info } = useWorkspace();
  const preview = isPreview();
  const groups = [...new Set(NAV.map((n) => n.group))];
  return (
    <div className="flex min-h-svh bg-background">
      <button type="button" className="skip-link" onClick={() => document.getElementById("main")?.focus()}>
        跳到正文
      </button>
      <aside className="sticky top-0 hidden h-svh w-56 shrink-0 flex-col border-r bg-sidebar px-3 py-4 md:flex">
        <div className="mb-5 flex items-center gap-2 px-2">
          <span className="grid size-7 place-items-center rounded-lg bg-primary text-sm font-semibold text-primary-foreground">枢</span>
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
                  className={cn("flex h-9 items-center gap-2.5 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground", NAV_FOCUS, route === n.route && "bg-muted font-medium text-foreground")}
                >
                  <n.icon className="size-4" strokeWidth={1.5} aria-hidden />
                  {n.label}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="mt-auto flex flex-col gap-2 px-2 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <Cpu className="size-3.5" strokeWidth={1.5} aria-hidden />
            {preview ? "浏览器预览 · Go 响应快照" : `MyGo · ${info?.go_version ?? ""} · ${info?.platform ?? ""}`}
          </span>
          {info && <span className="num">数据截至 {mmdd(info.as_of)} {timeHM(info.as_of)} · {info.timezone}</span>}
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex h-14 items-center gap-3 border-b bg-background/95 px-4 backdrop-blur md:px-6">
          <nav className="flex gap-1 md:hidden" aria-label="主导航（窄屏）">
            {NAV.map((n) => (
              <button key={n.route} type="button" onClick={() => go(n.route)} aria-label={n.label} aria-current={route === n.route ? "page" : undefined} className={cn("grid size-8 place-items-center rounded-md text-muted-foreground", NAV_FOCUS, route === n.route && "bg-muted text-foreground")}>
                <n.icon className="size-4" strokeWidth={1.5} aria-hidden />
              </button>
            ))}
          </nav>
          <div className="hidden min-w-0 flex-1 flex-col md:flex">
            <h1 className="truncate text-lg leading-tight font-semibold">{TITLE[route]}</h1>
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
                    className="inline-flex h-7 items-center gap-1.5 rounded-full border border-warning/40 bg-[var(--state-warning-bg)] px-2.5 text-xs font-medium whitespace-nowrap text-warning"
                  >
                    <FlaskConical className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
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
            <DatasetSwitch />
            <ThemeSwitch />
          </div>
        </header>
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[1400px] flex-1 p-4 outline-none md:p-6">
          <Suspense fallback={<Skeleton className="h-96 w-full" />}>
            {route === "today" && <TodayPage />}
            {route === "ledger" && <LedgerPage />}
            {route === "goals" && <GoalsPage />}
            {route === "ventures" && <VenturesPage />}
            {route === "balance" && <AssetsPage />}
            {route === "shock" && <ShockRunwayPage />}
            {route === "subs" && <SubsPage />}
            {route === "settings" && <SettingsPage />}
          </Suspense>
        </main>
      </div>
    </div>
  );
}
