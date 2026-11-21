import { lazy, Suspense } from "react";
import { CalendarDays, ChartPie, CircleCheck, ClockAlert, FileText, Gauge, Layers, Wallet } from "lucide-react";
import { Ledger, type DailyPoint, type MonthPoint, type TodayData, type WeekPoint } from "@/lib/api";
import { useApi } from "@/lib/use-api";
import { useWorkspace } from "@/lib/workspace";
import { money, moneyLabel, monthLabel, mmdd, percent, timeHM, PENDING_REASON, moneyCompact } from "@/lib/format";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { KpiCard } from "@/components/yunshu/KpiCard";
import { DeltaBadge } from "@/components/yunshu/DeltaBadge";
import { deltaStateOf } from "@/components/yunshu/delta";
import { StatusBadge } from "@/components/yunshu/StatusBadge";
import { EmptyState } from "@/components/yunshu/EmptyState";
import { SparseChart, type SparsePoint, type SparseState } from "@/components/yunshu/SparseChart";
import { EntriesTable } from "@/components/yunshu/EntriesTable";
import { DailySpendChart } from "@/components/yunshu/charts/DailySpendChart";
import { Sparkline } from "@/components/yunshu/charts/Sparkline";
import { Donut } from "@/components/yunshu/charts/Donut";
import { CategoryBars } from "@/components/yunshu/charts/CategoryBars";

// ECharts 只在这一页用，单独切块按需加载。
const CalendarHeatmap = lazy(() => import("@/components/yunshu/charts/EchartsPanels").then((m) => ({ default: m.CalendarHeatmap })));
const CategoryTreemap = lazy(() => import("@/components/yunshu/charts/EchartsPanels").then((m) => ({ default: m.CategoryTreemap })));
const BudgetGauge = lazy(() => import("@/components/yunshu/charts/EchartsPanels").then((m) => ({ default: m.BudgetGauge })));

const WEEK_STATE: Record<string, SparseState> = { closed: "observed", open: "open", no_record: "no_record", future: "future", unavailable: "gap" };
const MONTH_STATE: Record<string, SparseState> = { observed: "observed", zero: "no_record", missing_coverage: "gap", unavailable: "gap" };

const weeksToSparse = (w: WeekPoint[]): SparsePoint[] =>
  w.map((p) => ({
    key: p.week_start,
    label: p.state === "open" ? "本周" : mmdd(p.week_start),
    state: WEEK_STATE[p.state] ?? "gap",
    value: p.amount_minor,
    highlight: p.state === "open",
    note: `${mmdd(p.week_start)}–${mmdd(p.week_end)}${p.month_overlap ? "（跨月）" : ""} · ${p.entry_count} 笔`,
  }));

const monthsToSparse = (m: MonthPoint[]): SparsePoint[] =>
  m.map((p) => ({
    key: p.month,
    label: monthLabel(p.month),
    state: p.is_current && p.state === "observed" ? "open" : (MONTH_STATE[p.state] ?? "gap"),
    value: p.total_minor,
    highlight: p.is_current,
    note: p.state === "zero" ? "有来源，支出 0" : p.state === "missing_coverage" ? "来源未覆盖" : p.is_current ? "本月截至今天" : undefined,
  }));

function Section({ title, icon, description, children, className, action }: { title: string; icon: React.ReactNode; description?: string; children: React.ReactNode; className?: string; action?: React.ReactNode }) {
  return (
    <Card className={className}>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0">
        <div className="flex flex-col gap-1">
          <CardTitle className="flex items-center gap-2 text-base font-medium">
            {icon}
            {title}
          </CardTitle>
          {description && <CardDescription>{description}</CardDescription>}
        </div>
        {action}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function Kpis({ d, asOf }: { d: TodayData; asOf: string }) {
  const c = d.comparison;
  const cumulative = d.daily.map((p: DailyPoint) => (p.cumulative_minor == null ? null : p.cumulative_minor / 100));
  const reasons = Object.entries(
    d.pending.items.reduce<Record<string, number>>((m, it) => ({ ...m, [it.pending_reason]: (m[it.pending_reason] ?? 0) + 1 }), {}),
  ).map(([k, n]) => `${PENDING_REASON[k] ?? k} ${n}`);
  const cov = d.source_coverage;
  const stale = cov.sources.filter((s) => s.status !== "active");
  return (
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <KpiCard
        label="本月已确认支出"
        icon={<Wallet className="size-4" strokeWidth={1.5} />}
        value={money(d.mtd.total_minor)}
        unknown={d.mtd.total_minor == null}
        badge={<DeltaBadge state={deltaStateOf(c)} ratio={c.ratio} reason={c.state === "not_comparable" ? "不可比" : undefined} />}
        conclusion={
          c.state === "comparable" || c.state === "zero_base"
            ? `比上月同期（${c.previous_label}）${(c.delta_minor ?? 0) >= 0 ? "多" : "少"} ${money(Math.abs(c.delta_minor ?? 0))}`
            : `${c.reason}（${c.previous_label}）`
        }
        footnote={`现金制 · 只计已确认 · 截至 ${mmdd(asOf)} ${timeHM(asOf)}`}
        visual={<Sparkline values={cumulative} />}
      />
      <KpiCard
        label="待确认"
        icon={<ClockAlert className="size-4" strokeWidth={1.5} />}
        value={d.pending.cleared ? "清完了" : `${d.pending.count} 笔`}
        badge={d.pending.cleared ? <StatusBadge status="confirmed" /> : <StatusBadge status="pending" />}
        conclusion={d.pending.cleared ? "没有要处理的" : `${money(d.pending.amount_minor)} 不计入合计`}
        footnote={d.pending.cleared ? "队列入口仍保留" : reasons.join(" · ")}
      />
      <KpiCard
        label="本月占可支配"
        icon={<Gauge className="size-4" strokeWidth={1.5} />}
        value={d.budget.state === "observed" ? percent(d.budget.ratio) : "—"}
        unknown={d.budget.state !== "observed"}
        conclusion={d.budget.state === "observed" ? `可支配 ${money(d.budget.disposable_minor, "CNY", { whole: true })} / 月` : "算不出：没有收入口径"}
        footnote={d.budget.basis}
        visual={<Donut value={d.budget.state === "observed" ? d.budget.ratio : null} color={(d.budget.ratio ?? 0) >= 0.9 ? "var(--state-negative)" : "var(--series-accent)"} />}
      />
      <KpiCard
        label="来源覆盖"
        icon={<FileText className="size-4" strokeWidth={1.5} />}
        value={`${cov.covered}/${cov.required}`}
        badge={
          <span className={cov.state === "complete" ? "inline-flex h-6 items-center rounded-full bg-positive-bg px-2 text-xs font-medium text-positive" : "inline-flex h-6 items-center rounded-full bg-[var(--state-warning-bg)] px-2 text-xs font-medium text-warning"}>
            {cov.state === "complete" ? "完整" : "部分覆盖"}
          </span>
        }
        conclusion={stale.length ? `${stale.map((s) => s.name).join("、")}只到 ${stale.map((s) => mmdd(s.coverage_end ?? "")).join("、")}` : "所有来源都覆盖到今天"}
        footnote={`最后成功 ${cov.sources.map((s) => `${s.name} ${s.last_success_at ? mmdd(s.last_success_at) + " " + timeHM(s.last_success_at) : "从未"}`).join(" · ")}`}
        visual={<Donut value={cov.required ? cov.covered / cov.required : null} label={`${cov.covered}/${cov.required}`} color={cov.state === "complete" ? "var(--state-positive)" : "var(--state-warning)"} />}
      />
    </div>
  );
}

const Fallback = () => <Skeleton className="h-52 w-full" />;

export default function TodayPage() {
  const { version } = useWorkspace();
  const today = useApi(() => Ledger.today(), [version]);
  const entries = useApi(() => Ledger.entries("", "", "all", 60), [version]);
  if (today.loading && !today.data) {
    return (
      <div className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-36" />)}</div>
        <Skeleton className="h-80" />
      </div>
    );
  }
  if (today.error || !today.data) return <EmptyState variant="unavailable" onAction={today.reload} />;
  const { data: d, meta } = today.data;
  if (meta.coverage_state === "empty") return <EmptyState variant="no_source" onAction={() => undefined} />;
  const total = d.mtd.total_minor ?? 0;
  return (
    <div className="grid gap-4">
      <Kpis d={d} asOf={meta.as_of} />
      <div className="grid gap-4 xl:grid-cols-3">
        <Section
          className="xl:col-span-2"
          title="每日支出"
          icon={<CalendarDays className="size-4" strokeWidth={1.5} />}
          description={`柱 = 当日已确认；线 = 本月累计（右轴）。${d.comparison.state === "not_comparable" ? "上月同期无记录，不画对照线。" : ""}悬停看金额与笔数。`}
        >
          <DailySpendChart points={d.daily} today={meta.as_of.slice(0, 10)} />
        </Section>
        <Section title="占可支配" icon={<Gauge className="size-4" strokeWidth={1.5} />} description="本月已确认支出 ÷（税后收入 − 月供）">
          <Suspense fallback={<Fallback />}>
            <BudgetGauge budget={d.budget} />
          </Suspense>
          {d.budget.state === "observed" && (
            <p className="num mt-1 text-center text-sm text-muted-foreground">
              {money(d.budget.spent_minor)} / {money(d.budget.disposable_minor)}
            </p>
          )}
        </Section>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="周对比" icon={<Layers className="size-4" strokeWidth={1.5} />} description="周一起算；已结实心、本周虚线、无记录断线、未到虚框、缺口斜线">
          <SparseChart points={weeksToSparse(d.weekly)} format={(v) => moneyLabel(v)} compactFormat={moneyCompact} shareBase={total || undefined} ariaLabel="本月各周支出" />
        </Section>
        <Section title="近 6 个月" icon={<ChartPie className="size-4" strokeWidth={1.5} />} description="来源没覆盖的月份是缺口，不画成 0">
          <SparseChart points={monthsToSparse(d.monthly_trend)} format={(v) => moneyLabel(v)} compactFormat={moneyCompact} valueLabels="all" ariaLabel="近 6 个月支出" legend={false} />
        </Section>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="逐日热力" icon={<CalendarDays className="size-4" strokeWidth={1.5} />} description="颜色越深花得越多；灰格无记录，浅格未到">
          <Suspense fallback={<Fallback />}>
            <CalendarHeatmap points={d.daily} month={d.period_label} />
          </Suspense>
        </Section>
        <Section title="分类构成" icon={<ChartPie className="size-4" strokeWidth={1.5} />} description="未归类置顶并标琥珀；环比箭头只在上月可比时出现">
          <Tabs defaultValue="bars">
            <TabsList className="mb-3">
              <TabsTrigger value="bars">横条</TabsTrigger>
              <TabsTrigger value="treemap">树图</TabsTrigger>
            </TabsList>
            <TabsContent value="bars">
              <CategoryBars rows={d.categories} />
            </TabsContent>
            <TabsContent value="treemap">
              <Suspense fallback={<Fallback />}>
                <CategoryTreemap rows={d.categories} />
              </Suspense>
            </TabsContent>
          </Tabs>
        </Section>
      </div>
      <Section title="最近入账" icon={<CircleCheck className="size-4" strokeWidth={1.5} />} description="按发生时间倒序；待确认灰显、不计入划线，都不进合计">
        {entries.data ? <EntriesTable rows={entries.data.rows} /> : entries.error ? <EmptyState variant="unavailable" compact onAction={entries.reload} /> : <Skeleton className="h-64" />}
      </Section>
    </div>
  );
}
