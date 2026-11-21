import { lazy, Suspense, useEffect, useState } from "react";
import { Cpu, Monitor, Moon, ReceiptText, Repeat, Scale, Settings2, Sun, Target, type LucideIcon } from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { useTheme, type ThemeChoice } from "@/lib/theme";
import { useWorkspace } from "@/lib/go";
import { isPreview } from "@/lib/mygo-preview";
import { mmdd, timeHM } from "@/lib/format";
import { cn } from "@/lib/utils";

const TodayPage = lazy(() => import("@/pages/Today"));
const GoalsPage = lazy(() => import("@/pages/Goals"));
const AssetsPage = lazy(() => import("@/pages/AssetsLiabilities"));
const LedgerPage = lazy(() => import("@/pages/Ledger"));
const PlaceholderPage = lazy(() => import("@/pages/Placeholder"));

type Route = "today" | "ledger" | "goals" | "balance" | "subs" | "settings";
const NAV: { route: Route; label: string; icon: LucideIcon; group: string }[] = [
  { route: "today", label: "今日", icon: Sun, group: "钱" },
  { route: "ledger", label: "账本", icon: ReceiptText, group: "钱" },
  { route: "goals", label: "目标", icon: Target, group: "规划" },
  { route: "balance", label: "资产负债", icon: Scale, group: "规划" },
  { route: "subs", label: "订阅", icon: Repeat, group: "生活" },
  { route: "settings", label: "设置", icon: Settings2, group: "生活" },
];
const TITLE: Record<Route, string> = { today: "今日", ledger: "账本", goals: "目标", balance: "资产负债", subs: "订阅", settings: "设置" };

function useRoute(): [Route, (r: Route) => void] {
  const read = () => (location.hash.replace(/^#\/?/, "") || "today") as Route;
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
      <ToggleGroupItem value="light" aria-label="浅色"><Sun className="size-4" strokeWidth={1.5} /></ToggleGroupItem>
      <ToggleGroupItem value="system" aria-label="跟随系统"><Monitor className="size-4" strokeWidth={1.5} /></ToggleGroupItem>
      <ToggleGroupItem value="dark" aria-label="深色"><Moon className="size-4" strokeWidth={1.5} /></ToggleGroupItem>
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
            <ToggleGroupItem value={d.key} className="px-2.5 text-xs">{d.label}</ToggleGroupItem>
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
      <aside className="sticky top-0 hidden h-svh w-56 shrink-0 flex-col border-r bg-sidebar px-3 py-4 md:flex">
        <div className="mb-5 flex items-center gap-2 px-2">
          <span className="grid size-7 place-items-center rounded-lg bg-primary text-sm font-semibold text-primary-foreground">枢</span>
          <span className="font-semibold">云枢</span>
        </div>
        <nav className="flex flex-col gap-4" aria-label="主导航">
          {groups.map((g) => (
            <div key={g} className="flex flex-col gap-0.5">
              <span className="px-2 pb-1 text-[11px] font-medium text-muted-foreground">{g}</span>
              {NAV.filter((n) => n.group === g).map((n) => (
                <button
                  key={n.route}
                  type="button"
                  onClick={() => go(n.route)}
                  aria-current={route === n.route ? "page" : undefined}
                  className={cn("flex h-9 items-center gap-2.5 rounded-md px-2 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground", route === n.route && "bg-muted font-medium text-foreground")}
                >
                  <n.icon className="size-4" strokeWidth={1.5} />
                  {n.label}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="mt-auto flex flex-col gap-2 px-2 text-[11px] text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <Cpu className="size-3.5" strokeWidth={1.5} />
            {preview ? "浏览器预览 · Go 响应快照" : `MyGo · ${info?.go_version ?? ""} · ${info?.platform ?? ""}`}
          </span>
          {info && <span className="num">数据截至 {mmdd(info.as_of)} {timeHM(info.as_of)} · {info.timezone}</span>}
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex min-h-14 flex-wrap items-center gap-x-3 gap-y-2 border-b bg-background/95 px-4 py-2 backdrop-blur md:flex-nowrap md:px-6 md:py-0">
          <nav className="flex gap-1 md:hidden" aria-label="主导航（窄屏）">
            {NAV.map((n) => (
              <button key={n.route} type="button" onClick={() => go(n.route)} aria-label={n.label} aria-current={route === n.route ? "page" : undefined} className={cn("grid size-8 place-items-center rounded-md text-muted-foreground", route === n.route && "bg-muted text-foreground")}>
                <n.icon className="size-4" strokeWidth={1.5} />
              </button>
            ))}
          </nav>
          <h1 className="hidden text-lg font-semibold md:block">{TITLE[route]}</h1>
          {preview && <Badge variant="outline" className="hidden text-muted-foreground lg:inline-flex">浏览器预览：回放 Go 服务录下的真实响应</Badge>}
          <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
            {(route === "today" || route === "ledger") && <DatasetSwitch />}
            <ThemeSwitch />
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1400px] flex-1 p-4 md:p-6">
          <Suspense fallback={<Skeleton className="h-96 w-full" />}>
            {route === "today" && <TodayPage />}
            {route === "ledger" && <LedgerPage />}
            {route === "goals" && <GoalsPage />}
            {route === "balance" && <AssetsPage />}
            {route === "subs" && <PlaceholderPage title="订阅" why="订阅识别需要至少两期相邻扣费才能给出周期（aggregation §11），后端识别上线前不画散点。" />}
            {route === "settings" && <PlaceholderPage title="设置" why="来源配置、分类规则、导出放在下一轮。" />}
          </Suspense>
        </main>
      </div>
    </div>
  );
}
