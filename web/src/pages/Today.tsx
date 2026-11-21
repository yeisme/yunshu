import { useMemo } from "react";
import {
  AlertCircle,
  Check,
  Clock3,
  FileUp,
  Gauge,
  ListChecks,
  RefreshCw,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { StatusBadge, type EntryStatus } from "@/components/yunshu/StatusBadge";
import { Ledger, type DailyPoint, type EntryRow, type Meta, type PendingQueue, type TodayData } from "@/mygo";
import { useGo, useWorkspace } from "@/lib/go";
import { money, mmdd, percent, timeHM } from "@/lib/format";
import { cn } from "@/lib/utils";

type TodayState = "complete" | "empty" | "partial" | "error";

const STATE_LABEL: Record<TodayState, string> = {
  complete: "完整",
  empty: "暂无记录",
  partial: "存在缺口",
  error: "读取失败",
};

function stateFrom(meta: Meta | undefined, error: Error | null): TodayState {
  if (error) return "error";
  if (!meta || meta.coverage_state === "empty") return "empty";
  return meta.coverage_state === "partial" ? "partial" : "complete";
}

function StateMark({ state, className }: { state: TodayState; className?: string }) {
  const icon = state === "complete" ? <Check className="size-3" aria-hidden /> : state === "error" ? <AlertCircle className="size-3" aria-hidden /> : <span className="size-1.5 rounded-full bg-current" aria-hidden />;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 text-[11px] font-medium",
        state === "partial" && "text-warning",
        state === "error" && "text-negative",
        className,
      )}
      data-state={state}
    >
      {icon}
      {STATE_LABEL[state]}
    </span>
  );
}

function InlineState({
  state,
  error,
  onRetry,
  emptyTitle = "还没有账单",
}: {
  state: TodayState;
  error?: Error | null;
  onRetry: () => void;
  emptyTitle?: string;
}) {
  if (state === "complete") return null;
  if (state === "partial") {
    return (
      <p className="mt-2 flex items-center gap-1.5 text-xs text-warning">
        <span className="h-3 w-3 hatch border border-warning/40" aria-hidden />
        缺口不补零，只显示已覆盖部分
      </p>
    );
  }
  if (state === "empty") {
    return (
      <div className="flex flex-wrap items-center gap-2 py-2">
        <span className="text-sm text-muted-foreground">{emptyTitle}</span>
        <Button size="xs" variant="outline" className="transition-colors duration-120" onClick={() => (location.hash = "/ledger")}>
          <FileUp className="size-3.5" aria-hidden />
          导入账单
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2 py-2 text-xs text-negative" role="alert">
      <AlertCircle className="size-4" aria-hidden />
      <span>{error?.message ?? "读取失败，未显示旧数据"}</span>
      <Button size="xs" variant="outline" className="transition-colors duration-120" onClick={onRetry}>
        <RefreshCw className="size-3.5" aria-hidden />
        重试
      </Button>
    </div>
  );
}

function Metric({
  label,
  value,
  note,
  icon: Icon,
  state,
  primary,
}: {
  label: string;
  value: string;
  note: string;
  icon: LucideIcon;
  state: TodayState;
  primary?: boolean;
}) {
  return (
    <div className={cn("min-w-0 flex-1 py-3", primary && "min-[900px]:min-w-[220px]")} data-state={state}>
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon className="size-3.5 shrink-0" strokeWidth={1.6} aria-hidden />
        <span>{label}</span>
        {state !== "complete" && <StateMark state={state} className="ml-auto" />}
      </div>
      <div className={cn("num mt-1 truncate font-semibold tracking-tight transition-opacity duration-200", primary ? "text-2xl" : "text-lg", state === "error" && "text-muted-foreground")}>{value}</div>
      <div className="mt-0.5 truncate text-xs text-muted-foreground">{note}</div>
    </div>
  );
}

function KpiStrip({ data, state, asOf, onRetry }: { data: TodayData | null; state: TodayState; asOf?: string; onRetry: () => void }) {
  const today = data?.daily.find((point) => point.business_date === (asOf?.slice(0, 10) ?? ""));
  const todayAmount = today?.state === "observed" ? today.amount_minor : null;
  const budgetObserved = data?.budget.state === "observed" && data.budget.ratio != null;
  const blank = state === "empty" || state === "error";
  return (
    <div className="border-y border-border/80" data-testid="today-kpi-strip" data-state={state}>
      <div className="grid divide-y divide-border/70 sm:grid-cols-2 sm:divide-x sm:divide-y-0 min-[900px]:grid-cols-4">
        <Metric primary label="本月已确认支出" value={blank ? "—" : money(data?.mtd.total_minor)} note={state === "partial" ? "只计已覆盖来源" : "现金制 · 只算已确认"} icon={Wallet} state={state} />
        <Metric label="今日已确认" value={blank ? "—" : money(todayAmount)} note={today?.state === "no_record" ? "来源已覆盖，今天为 0" : "业务日支出"} icon={Clock3} state={state} />
        <Metric label="待确认" value={blank ? "—" : data?.pending.cleared ? "清完了" : `${data?.pending.count ?? 0} 笔`} note={data?.pending.cleared ? "没有要处理的" : "不计入本月合计"} icon={ListChecks} state={state} />
        <Metric label="占可支配" value={blank || !budgetObserved ? "—" : percent(data?.budget.ratio)} note={budgetObserved ? "本月支出 ÷ 可支配额" : data?.budget.unavailable_cause || "没有收入口径"} icon={Gauge} state={budgetObserved ? state : state === "error" ? "error" : "empty"} />
      </div>
      {state !== "complete" && <div className="border-t border-border/70 px-3"><InlineState state={state} onRetry={onRetry} /></div>}
    </div>
  );
}

interface SparkPoint {
  date: string;
  label: string;
  amount: number | null;
  count: number;
  isToday: boolean;
}

function DailySparkline({ points, today, state, error, onRetry }: { points: DailyPoint[]; today: string; state: TodayState; error: Error | null; onRetry: () => void }) {
  const rows = useMemo<SparkPoint[]>(
    () => points.map((point) => ({
      date: point.business_date,
      label: mmdd(point.business_date),
      amount: point.state === "observed" && point.amount_minor != null ? point.amount_minor / 100 : null,
      count: point.entry_count,
      isToday: point.business_date === today,
    })),
    [points, today],
  );
  if (state === "error") return <InlineState state={state} error={error} onRetry={onRetry} />;
  if (state === "empty" || !rows.some((row) => row.amount != null)) {
    return (
      <div className="py-2" data-state="empty">
        <div className="h-24 border-b border-dashed border-muted-foreground/40" aria-hidden />
        <InlineState state="empty" onRetry={onRetry} emptyTitle="还没有日支出记录" />
      </div>
    );
  }
  return (
    <div data-state={state}>
      <div className="h-28 w-full min-w-0" aria-label="日支出 sparkline">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows} margin={{ top: 10, right: 8, left: 8, bottom: 2 }}>
            <XAxis dataKey="label" hide />
            <YAxis hide domain={[0, "auto"]} />
            <Tooltip
              cursor={{ stroke: "var(--border)", strokeWidth: 1 }}
              content={({ active, payload }) => {
                const point = active && payload?.[0]?.payload as SparkPoint | undefined;
                if (!point || point.amount == null) return null;
                return (
                  <div className="rounded-md border bg-popover px-2.5 py-1.5 text-xs shadow-sm">
                    <span className="num font-medium">{point.label} · {money(Math.round(point.amount * 100))}</span>
                    <span className="ml-2 text-muted-foreground">{point.count} 笔</span>
                  </div>
                );
              }}
            />
            <Line
              dataKey="amount"
              type="linear"
              stroke="var(--series-1)"
              strokeWidth={1.75}
              connectNulls={false}
              isAnimationActive
              animationDuration={200}
              dot={(point: { cx?: number; cy?: number; payload?: SparkPoint }) => point.payload?.isToday && point.cx != null && point.cy != null ? <circle cx={point.cx} cy={point.cy} r={3.5} fill="#0A84FF" stroke="var(--background)" strokeWidth={1.5} /> : <g />}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>日支出 · 缺口断线，不补 0</span>
        <span>{rows.find((row) => row.isToday)?.amount == null ? "今天暂无已确认记录" : "蓝点 = 今天"}</span>
      </div>
      {state === "partial" && <InlineState state="partial" onRetry={onRetry} />}
    </div>
  );
}

function progressState(pageState: TodayState, available: boolean, partial: boolean): TodayState {
  if (pageState === "error") return "error";
  if (!available) return "empty";
  return pageState === "partial" || partial ? "partial" : "complete";
}

function ProgressRing({ label, value, state, conclusion, detail }: { label: string; value: number | null; state: TodayState; conclusion: string; detail: string }) {
  const pct = value == null ? 0 : Math.max(0, Math.min(1, value));
  const radius = 31;
  const circumference = 2 * Math.PI * radius;
  const dash = circumference * pct;
  return (
    <div className="flex min-w-0 flex-col items-center text-center" data-state={state}>
      <div className="relative size-[76px]" role="img" aria-label={`${label}：${state === "error" ? "读取失败" : value == null ? "暂无数据" : `${Math.round(pct * 100)}%`}`}>
        <svg viewBox="0 0 76 76" className="size-full -rotate-90" aria-hidden="true">
          <circle cx="38" cy="38" r={radius} fill="none" stroke="var(--border)" strokeWidth="6" strokeDasharray={state === "partial" ? "4 4" : undefined} />
          {state !== "empty" && state !== "error" && <circle cx="38" cy="38" r={radius} fill="none" stroke={state === "partial" ? "var(--state-warning)" : "#0A84FF"} strokeWidth="6" strokeLinecap="round" strokeDasharray={`${dash} ${circumference - dash}`} className="transition-[stroke-dasharray] duration-200" />}
        </svg>
        <span className={cn("num absolute inset-0 grid place-items-center text-sm font-semibold", state === "error" && "text-negative", state === "empty" && "text-muted-foreground")}>{state === "error" ? "!" : value == null ? "—" : `${Math.round(pct * 100)}%`}</span>
      </div>
      <span className="mt-2 text-xs font-medium">{label}</span>
      <span className="mt-0.5 max-w-32 text-[11px] leading-4 text-muted-foreground">{conclusion}</span>
      <span className="mt-1 max-w-32 text-[10px] leading-4 text-muted-foreground/80">{detail}</span>
      {state === "empty" && <button type="button" className="mt-1 text-[11px] font-medium text-[#0A84FF] underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-[#0A84FF]" onClick={() => (location.hash = "/ledger")}>导入账单</button>}
    </div>
  );
}

function Rings({ data, state, error, onRetry }: { data: TodayData | null; state: TodayState; error: Error | null; onRetry: () => void }) {
  const coverage = data?.source_coverage;
  const coverageAvailable = coverage != null && coverage.required > 0;
  const coverageValue = coverageAvailable ? coverage.covered / coverage.required : null;
  const coverageState = progressState(state, coverageAvailable, coverage?.state === "partial");
  const categories = data?.categories ?? [];
  const categoryTotal = categories.reduce((sum, row) => sum + row.entry_count, 0);
  const uncategorized = categories.filter((row) => row.category_id === "uncategorized" || row.category_id == null).reduce((sum, row) => sum + row.entry_count, 0);
  const categoryAvailable = categoryTotal > 0;
  const categoryValue = categoryAvailable ? (categoryTotal - uncategorized) / categoryTotal : null;
  const categoryState = progressState(state, categoryAvailable, uncategorized > 0);
  const budgetAvailable = data?.budget.state === "observed" && data.budget.ratio != null;
  const budgetValue = budgetAvailable ? data.budget.ratio : null;
  const budgetState = progressState(state, budgetAvailable, false);
  return (
    <section className="border-b border-border/80 pb-5" data-testid="today-rings">
      <div className="mb-4 flex items-center justify-between gap-3"><div><h2 className="text-sm font-semibold">节奏与水位</h2><p className="mt-1 text-xs text-muted-foreground">环形只表达已知比例，缺口保持可见</p></div>{state !== "complete" && <StateMark state={state} />}</div>
      {state === "error" ? <InlineState state={state} error={error} onRetry={onRetry} /> : <div className="grid grid-cols-1 gap-5 min-[640px]:grid-cols-3 min-[900px]:grid-cols-1">
        <ProgressRing label="来源覆盖" value={coverageValue} state={coverageState} conclusion={coverageState === "empty" ? "还没有来源" : coverageState === "partial" ? "部分来源已过期" : "来源覆盖完整"} detail={coverageAvailable ? `${coverage.covered}/${coverage.required} 个来源` : "需要先导入账单"} />
        <ProgressRing label="归类进度" value={categoryValue} state={categoryState} conclusion={categoryState === "empty" ? "还没有账目" : categoryState === "partial" ? `${uncategorized} 笔待归类` : "每笔都有分类"} detail={categoryAvailable ? `${categoryTotal - uncategorized}/${categoryTotal} 笔已归类` : "不把未知当成已归类"} />
        <ProgressRing label="预算水位" value={budgetValue} state={budgetState} conclusion={budgetState === "empty" ? "没有收入口径" : budgetValue != null && budgetValue >= 0.9 ? "接近可支配上限" : "在可支配范围内"} detail={budgetAvailable ? `${money(data.budget.spent_minor)} / ${money(data.budget.disposable_minor)}` : data?.budget.unavailable_cause || "不显示伪精确比例"} />
      </div>}
    </section>
  );
}

function PendingQueuePanel({ pending, state, error, onRetry }: { pending: PendingQueue | null; state: TodayState; error: Error | null; onRetry: () => void }) {
  const empty = pending == null || pending.cleared || pending.items.length === 0;
  return (
    <section className="border-b border-border/80 py-5" data-testid="today-pending" data-state={state}>
      <div className="mb-3 flex items-center justify-between gap-3"><div><h2 className="text-sm font-semibold">待处理队列</h2><p className="mt-1 text-xs text-muted-foreground">待确认不进入本月合计</p></div>{state !== "complete" && <StateMark state={state} />}</div>
      {state === "error" ? <InlineState state={state} error={error} onRetry={onRetry} /> : state === "empty" ? <InlineState state="empty" onRetry={onRetry} emptyTitle="还没有账单" /> : empty ? <div className="flex items-center gap-2 py-2 text-sm text-muted-foreground"><Check className="size-4" aria-hidden />今日无待处理事项</div> : <div className="divide-y divide-border/70">
        {pending.items.slice(0, 5).map((item) => <div key={item.entry_id} className="flex items-center gap-2.5 py-2.5 transition-colors duration-120 hover:bg-muted/40"><BrandIcon merchant={item.merchant_name} size="sm" /><div className="min-w-0 flex-1"><p className="truncate text-sm">{item.merchant_name ?? "未知商户"}</p><p className="text-xs text-muted-foreground">{mmdd(item.business_date)}</p></div><MoneyCell minor={item.amount_minor} currency={item.currency} direction="expense" muted className="text-xs" /><StatusBadge status="pending" reason={item.pending_reason} compact /></div>)}
      </div>}
      {state === "partial" && <InlineState state="partial" onRetry={onRetry} />}
    </section>
  );
}

function RecentEntries({ rows, state, error, onRetry }: { rows: EntryRow[]; state: TodayState; error: Error | null; onRetry: () => void }) {
  return (
    <section className="border-b border-border/80 py-5" data-testid="today-recent" data-state={state}>
      <div className="mb-3 flex items-center justify-between gap-3"><div><h2 className="text-sm font-semibold">最近账目</h2><p className="mt-1 text-xs text-muted-foreground">已确认与待确认并列，金额右对齐</p></div><span className="text-xs text-muted-foreground">最多 8 笔</span></div>
      {state === "error" ? <InlineState state={state} error={error} onRetry={onRetry} /> : rows.length === 0 || state === "empty" ? <InlineState state="empty" onRetry={onRetry} emptyTitle="还没有账单" /> : <div className="divide-y divide-border/70">
        {rows.slice(0, 8).map((row) => <div key={row.entry_id} className="flex min-h-11 items-center gap-2.5 py-2 transition-colors duration-120 hover:bg-muted/40"><BrandIcon merchant={row.merchant_name} categoryId={row.category_id} size="sm" /><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{row.merchant_name ?? "未知商户"}</p><p className="truncate text-xs text-muted-foreground">{row.category_name} · {mmdd(row.business_date)} {timeHM(row.occurred_at)}</p></div><StatusBadge status={row.status as EntryStatus} reason={row.pending_reason} compact /><MoneyCell minor={row.amount_minor} currency={row.currency} direction={row.direction as "expense" | "income" | "refund" | "transfer"} muted={row.status === "pending"} struck={row.status === "excluded"} className="min-w-20 text-sm font-medium" /></div>)}
      </div>}
      {state === "partial" && <InlineState state="partial" onRetry={onRetry} />}
    </section>
  );
}

function TodayHeader({ asOf, state }: { asOf?: string; state: TodayState }) {
  return <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border/80 pb-4"><div><p className="text-xs text-muted-foreground">{asOf ? `截至 ${mmdd(asOf)} ${timeHM(asOf)} · 北京时间` : "本地账本"}</p><h1 className="mt-1 text-xl font-semibold tracking-tight">今天</h1>{state !== "complete" && <p className="mt-1 text-xs text-muted-foreground">{state === "empty" ? "导入后开始记录，不用示例数字填空" : state === "partial" ? "部分来源未覆盖，数字按已知范围计算" : "本次未读到数据"}</p>}</div><div className="flex items-center gap-2"><Button size="sm" variant="outline" className="transition-colors duration-120" onClick={() => (location.hash = "/ledger")}><FileUp className="size-4" aria-hidden />导入 CSV</Button><Button size="sm" className="bg-[#0A84FF] text-white hover:bg-[#0A84FF]/90 focus-visible:ring-[#0A84FF]/40" onClick={() => (location.hash = "/ledger")}><Wallet className="size-4" aria-hidden />记一笔</Button></div></header>;
}

export default function TodayPage() {
  const { version } = useWorkspace();
  const today = useGo(() => Ledger.today(), [version]);
  const screen = today.data;
  const data = screen?.data ?? null;
  const meta = screen?.meta;
  const state = stateFrom(meta, today.error);
  const asOf = meta?.as_of;
  if (today.loading && !today.data) return <div className="grid gap-4" aria-busy="true"><div className="h-8 w-40 animate-pulse bg-muted" /><div className="h-20 animate-pulse border-y bg-muted/30" /><div className="h-72 animate-pulse border-b bg-muted/20" /></div>;
  return <div className="grid gap-5" data-testid="today-workbench" data-state={state}><TodayHeader asOf={asOf} state={state} /><KpiStrip data={data} state={state} asOf={asOf} onRetry={today.reload} /><div className="grid min-w-0 grid-cols-1 min-[900px]:grid-cols-[64fr_36fr]"><main className="min-w-0 min-[900px]:pr-6"><section className="border-b border-border/80 pb-5" data-testid="today-sparkline" data-state={state}><div className="mb-3 flex items-center justify-between gap-3"><div><h2 className="text-sm font-semibold">日支出</h2><p className="mt-1 text-xs text-muted-foreground">缺口断线，不把未知填成 0</p></div><StateMark state={state} /></div><DailySparkline points={data?.daily ?? []} today={asOf?.slice(0, 10) ?? ""} state={state} error={today.error} onRetry={today.reload} /></section><RecentEntries rows={data?.recent_entries ?? []} state={state} error={today.error} onRetry={today.reload} /></main><aside className="min-w-0 min-[900px]:border-l min-[900px]:border-border/80 min-[900px]:pl-6"><Rings data={data} state={state} error={today.error} onRetry={today.reload} /><PendingQueuePanel pending={data?.pending ?? null} state={state} error={today.error} onRetry={today.reload} /></aside></div></div>;
}
