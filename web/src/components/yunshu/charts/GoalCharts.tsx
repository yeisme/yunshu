import { ICONS } from "@/lib/icons";
import type { Goal } from "@/mygo";
import { addMonths, daysBetween, money, mmdd } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  ChartEmptyState,
  ChartHoverTooltip,
  ChartSparseSummary,
  ChartTooltipCard,
  ChartTooltipRow,
  ChartUnitBar,
  computeNiceScale,
  formatChartMoneyAxis,
  pickResponsiveIndices,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
} from "./shared";

const CAT_ICON = {
  emergency: ICONS.goal.emergency,
  travel: ICONS.goal.travel,
  housing: ICONS.goal.home,
  home: ICONS.goal.home,
  education: ICONS.goal.education,
  retirement: ICONS.goal.retirement,
  gadget: ICONS.goal.gadget,
  vehicle: ICONS.goal.car,
  car: ICONS.goal.car,
  health: ICONS.goal.health,
  wedding: ICONS.goal.wedding,
  investment: ICONS.goal.investment,
  career: ICONS.goal.career,
} as const;
const iconOf = (g: Goal) => CAT_ICON[g.category as keyof typeof CAT_ICON] ?? ICONS.goal.custom;

/**
 * 每月需存 vs 现在速度（含公积金自动划入），最后一行把各目标需存加总，对照每月可支配结余。
 * 只吃 Go 规划服务算好的 required_monthly / pace / progress，不在前端重算公式。
 */
export function RequiredVsPace({
  goals,
  surplus,
  unit = "元/月",
  highlightedGoalId = null,
  onHoverGoal,
  onPointSelect,
}: {
  goals: Goal[];
  surplus: number;
  unit?: string;
  highlightedGoalId?: string | null;
  onHoverGoal?: (goalId: string | null) => void;
  onPointSelect?: ChartPointSelectHandler<Goal>;
}) {
  const theme = useAccessibleChartTheme();
  const [wrapRef, width] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);

  const rows = goals.map((g) => ({
    g,
    need: g.required_monthly.pmt_minor,
    pace: g.pace.v_minor + g.progress.auto_inflow_minor,
  }));

  const buildPayload = (g: Goal): ChartDrilldownPayload<Goal> => {
    const need = g.required_monthly.pmt_minor;
    const pace = g.pace.v_minor + g.progress.auto_inflow_minor;
    const short = need - pace;
    return {
      chartId: "required-vs-pace",
      title: `目标储蓄 · ${g.name}`,
      time: `到位日 ${g.funds_needed_by}（${g.required_monthly.n} 期）`,
      value: money(need, "CNY", { whole: true }),
      rawValue: need,
      unit,
      source: `Planner.Goals · ${g.pace.source || "规划快照"}`,
      status: short > 0 ? "partial" : "observed",
      statusLabel: g.feasibility.label,
      note: short > 0 ? `按当前速度每月差 ${money(short, "CNY", { whole: true })}` : `按当前速度每月富余 ${money(-short, "CNY", { whole: true })}`,
      breakdown: [
        { label: "按期每月需存", value: money(need) },
        { label: "当前总速度", value: money(pace), tone: "default" },
        { label: "其中手动储蓄", value: money(g.pace.v_minor), tone: "muted" },
        { label: "其中公积金自动划入", value: money(g.progress.auto_inflow_minor), tone: "muted" },
        {
          label: short > 0 ? "月度差额" : "月度富余",
          value: money(Math.abs(short), "CNY", { whole: true }),
          tone: short > 0 ? "negative" : "positive",
        },
      ],
      formula: "plan-goal-pmt-v1",
      raw: g,
    };
  };

  const drill = useChartDrilldown<Goal>(goals.length, {
    onPointSelect,
    buildPayload: (idx) => {
      const g = goals[idx];
      return g ? buildPayload(g) : null;
    },
    insideButton,
  });

  if (goals.length === 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant="unavailable"
          reason="尚未设定储蓄目标"
          detail="添加财务目标后，将对比每月需存与当前储蓄速度。"
        />
      </div>
    );
  }

  if (goals.length < 3) {
    const summaryItems = rows.map(({ g, need, pace }) => ({
      key: g.goal_id,
      label: g.short_name,
      valueText: `${money(need, "CNY", { whole: true })}/月`,
      note: `现在速度 ${money(pace, "CNY", { whole: true })}/月 · ${g.feasibility.label}`,
      payload: buildPayload(g),
    }));
    return (
      <div ref={wrapRef}>
        <ChartSparseSummary
          items={summaryItems}
          ariaLabel="目标月存对照摘要"
          insideButton={insideButton}
          summaryText={`只有 ${goals.length} 个目标，收紧为摘要视图；可支配结余 ${money(surplus, "CNY", { whole: true })}/月。`}
          onSelect={(idx, pl) => drill.triggerAt(idx, pl)}
        />
        {drill.sheetElement}
      </div>
    );
  }

  const totalNeed = rows.reduce((s, r) => s + r.need, 0);
  const maxMinor = Math.max(...rows.map((r) => Math.max(r.need, r.pace)), 100);
  const scale = computeNiceScale(0, maxMinor / 100, { tickCount: 3, includeZero: true });
  const maxScaledMinor = Math.max(100, scale.domain[1] * 100);
  const scaleTotal = Math.max(totalNeed, surplus, 1);
  const narrow = width > 0 && width < 430;

  return (
    <div ref={wrapRef} data-chart-interactive="true" className="flex flex-col gap-3">
      <ChartUnitBar unit={unit} right={<span>点击目标行查看构成</span>} />
      <ul className="flex flex-col gap-2">
        {rows.map(({ g, need, pace }, idx) => {
          const Icon = iconOf(g);
          const short = need - pace;
          const absShort = Number.isSafeInteger(Math.abs(short)) ? Math.abs(short) : null;
          const goalCur = g.currency || "CNY";
          const autoSharePct = pace > 0 ? Math.round((g.progress.auto_inflow_minor / pace) * 100) : 0;
          const proj = g.projected_date;
          const timingText =
            proj == null
              ? "按当前速度达不成"
              : proj > g.funds_needed_by
                ? `晚 ${Math.max(1, daysBetween(g.funds_needed_by, proj))} 天`
                : `早 ${Math.max(1, daysBetween(proj, g.funds_needed_by))} 天`;

          return (
            <li key={g.goal_id}>
              <ChartHoverTooltip
                content={
                  <ChartTooltipCard
                    title={g.name}
                    value={g.feasibility.label}
                    className="min-w-[180px] border-0 bg-transparent p-0 shadow-none backdrop-blur-none"
                  >
                    <ChartTooltipRow
                      label="每月需存"
                      value={money(need, goalCur, { whole: true })}
                      color={theme.series3Safe}
                    />
                    <ChartTooltipRow
                      label="当前总速度"
                      value={money(pace, goalCur, { whole: true })}
                      color={theme.accentSafe}
                    />
                    <ChartTooltipRow
                      label="公积金自动"
                      value={
                        g.progress.auto_inflow_minor > 0
                          ? `${money(g.progress.auto_inflow_minor, goalCur, { whole: true })}（占 ${autoSharePct}%）`
                          : "无（0%）"
                      }
                    />
                    <ChartTooltipRow
                      label={short > 0 ? "月度缺口" : "月度富余"}
                      value={`${short > 0 ? "差 " : "余 "}${money(absShort, goalCur, { whole: true })}/月`}
                      color={short > 0 ? theme.negativeSafe : theme.positiveSafe}
                      swatch="dot"
                    />
                    <ChartTooltipRow label="预计偏差" value={timingText} />
                  </ChartTooltipCard>
                }
              >
                <button
                  type="button"
                  onMouseEnter={() => onHoverGoal?.(g.goal_id)}
                  onMouseLeave={() => onHoverGoal?.(null)}
                  onFocus={() => onHoverGoal?.(g.goal_id)}
                  onBlur={() => onHoverGoal?.(null)}
                  onClick={() => drill.triggerAt(idx, buildPayload(g))}
                  aria-label={`${g.short_name}：每月需存 ${money(need, "CNY", { whole: true })}，现在速度 ${money(pace, "CNY", { whole: true })}，查看明细`}
                  className={cn(
                    "grid w-full min-h-[44px] items-center gap-2.5 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    highlightedGoalId === g.goal_id && "bg-muted/60 ring-1 ring-primary/40",
                    narrow ? "grid-cols-[4.75rem_1fr_auto]" : "grid-cols-[6rem_1fr_auto]",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
                    <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                    <span className="truncate">{g.short_name}</span>
                  </span>
                  <span className="flex flex-col gap-1">
                    <span
                      className="h-2.5 rounded-full"
                      style={{ width: `${Math.max(1.5, (need / maxScaledMinor) * 100)}%`, backgroundColor: theme.series3Safe }}
                    />
                    <span
                      className="h-2.5 rounded-full"
                      style={{ width: `${Math.max(1.5, (pace / maxScaledMinor) * 100)}%`, backgroundColor: theme.accentSafe }}
                    />
                  </span>
                  <span className={cn("flex flex-col items-end", narrow ? "min-w-20" : "min-w-26")}>
                    <span className="num text-sm font-medium">{money(need, "CNY", { whole: true })}</span>
                    <span className={cn("num text-[11px] whitespace-nowrap", short > 0 ? "text-negative" : "text-positive")}>
                      {short > 0 ? `差 ${money(absShort, "CNY", { whole: true })}` : `余 ${money(absShort, "CNY", { whole: true })}`}
                    </span>
                  </span>
                </button>
              </ChartHoverTooltip>
            </li>
          );
        })}
      </ul>
      {/* 坐标轴刻度 */}
      <div
        className={cn(
          "grid items-center gap-2.5 px-1.5 text-[11px] text-muted-foreground",
          narrow ? "grid-cols-[4.75rem_1fr_auto]" : "grid-cols-[6rem_1fr_auto]",
        )}
        aria-hidden="true"
      >
        <span />
        <div className="num flex justify-between border-t border-border/60 pt-1 whitespace-nowrap">
          <span>{formatChartMoneyAxis(0)}</span>
          <span>{formatChartMoneyAxis(maxScaledMinor / 2)}</span>
          <span>{formatChartMoneyAxis(maxScaledMinor)}</span>
        </div>
        <span className={narrow ? "min-w-20" : "min-w-26"} />
      </div>

      <div data-chart-interactive="true" className="flex flex-col gap-2 border-t border-border pt-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
          <span className="font-medium">各目标需存合计 vs 每月可支配结余</span>
          <span className={cn("num text-xs font-medium", totalNeed > surplus ? "text-negative" : "text-positive")}>
            {totalNeed > surplus
              ? `超出 ${money(Number.isSafeInteger(totalNeed - surplus) ? totalNeed - surplus : null, "CNY", { whole: true })}/月`
              : `还剩 ${money(Number.isSafeInteger(surplus - totalNeed) ? surplus - totalNeed : null, "CNY", { whole: true })}/月`}
          </span>
        </div>
        <div
          className="relative h-4 w-full overflow-hidden rounded-full bg-muted"
          role="img"
          aria-label={`需存合计 ${money(totalNeed)}，结余 ${money(surplus)}`}
        >
          {rows.reduce<{ left: number; els: React.ReactNode[] }>(
            (acc, { g, need }, i) => {
              const w = (need / scaleTotal) * 100;
              acc.els.push(
                <span
                  key={g.goal_id}
                  className="absolute inset-y-0 border-r border-card"
                  style={{
                    left: `${acc.left}%`,
                    width: `${w}%`,
                    backgroundColor: theme.series3Safe,
                    opacity: Math.max(0.45, 0.95 - i * 0.2),
                  }}
                />,
              );
              acc.left += w;
              return acc;
            },
            { left: 0, els: [] },
          ).els}
          <span
            className="absolute inset-y-0 w-0.5"
            style={{ left: `calc(${(surplus / scaleTotal) * 100}% - 1px)`, backgroundColor: theme.referenceSafe }}
          />
        </div>
        <div className="num flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
          <span>需存合计 {money(totalNeed, "CNY", { whole: true })}</span>
          <span style={{ color: theme.referenceSafe }}>竖线 = 结余 {money(surplus, "CNY", { whole: true })}</span>
        </div>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <i className="h-2.5 w-4 rounded-full" style={{ backgroundColor: theme.series3Safe }} aria-hidden="true" />
          每月需存（不假设收益）
        </span>
        <span className="inline-flex items-center gap-1.5">
          <i className="h-2.5 w-4 rounded-full" style={{ backgroundColor: theme.accentSafe }} aria-hidden="true" />
          现在速度（含公积金自动）
        </span>
      </div>
      {drill.sheetElement}
    </div>
  );
}

/** 到位日 vs 预计达成：空心圈 = 资金到位死线，实心点 = 按现在速度预计；连线红 = 晚、绿 = 早。 */
export function DeadlineTimeline({
  goals,
  asOf,
  highlightedGoalId = null,
  onHoverGoal,
  onPointSelect,
}: {
  goals: Goal[];
  asOf: string;
  highlightedGoalId?: string | null;
  onHoverGoal?: (goalId: string | null) => void;
  onPointSelect?: ChartPointSelectHandler<Goal>;
}) {
  const theme = useAccessibleChartTheme();
  const [wrapRef, width] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);

  const buildPayload = (g: Goal): ChartDrilldownPayload<Goal> => {
    const p = g.projected_date;
    const late = p != null && p > g.funds_needed_by;
    const gapText =
      p == null
        ? "按当前速度达不成"
        : late
          ? `晚 ${(g.late_months ?? 0).toFixed(1)} 个月`
          : `早 ${Math.max(1, daysBetween(p, g.funds_needed_by))} 天`;
    return {
      chartId: "deadline-timeline",
      title: `目标时间线 · ${g.name}`,
      time: `到位 ${g.funds_needed_by} → 预计 ${p ?? "达不成"}`,
      value: gapText,
      rawValue: g.late_months,
      unit: "时间",
      source: `Planner.Simulate · ${g.pace.source || "规划快照"}`,
      status: p == null ? "unavailable" : late ? "partial" : "observed",
      statusLabel: g.feasibility.label,
      note: `${g.lead_reason} · 需存 ${g.required_monthly.n} 期`,
      breakdown: [
        { label: "资金到位死线", value: g.funds_needed_by },
        { label: "预计达成日", value: p ?? "—（达不成）", tone: p == null || late ? "negative" : "positive" },
        { label: "目标总额", value: money(g.progress.total_minor, "CNY", { whole: true }) },
        { label: "尚需存入", value: money(g.progress.remain_minor, "CNY", { whole: true }), tone: "muted" },
      ],
      formula: "plan-timeline-v1",
      raw: g,
    };
  };

  const drill = useChartDrilldown<Goal>(goals.length, {
    onPointSelect,
    buildPayload: (idx) => {
      const g = goals[idx];
      return g ? buildPayload(g) : null;
    },
    insideButton,
  });

  if (goals.length === 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant="unavailable"
          reason="尚未设定目标时间线"
          detail="设定资金到位日后，可对照按当前速度的预计达成时间。"
        />
      </div>
    );
  }

  if (goals.length < 3) {
    const summaryItems = goals.map((g) => ({
      key: g.goal_id,
      label: g.short_name,
      valueText: g.projected_date ?? "达不成",
      note: `到位死线 ${g.funds_needed_by} · ${g.feasibility.label}`,
      payload: buildPayload(g),
    }));
    return (
      <div ref={wrapRef}>
        <ChartSparseSummary
          items={summaryItems}
          ariaLabel="目标到位时间摘要"
          insideButton={insideButton}
          summaryText={`只有 ${goals.length} 个目标，收紧为时间对照摘要。`}
          onSelect={(idx, pl) => drill.triggerAt(idx, pl)}
        />
        {drill.sheetElement}
      </div>
    );
  }

  const dates = goals.flatMap((g) => [g.funds_needed_by, g.projected_date].filter((d): d is string => !!d));
  const end = addMonths(`${dates.sort().at(-1)?.slice(0, 4) ?? asOf.slice(0, 4)}-12-01`, 1, 1);
  const start = `${asOf.slice(0, 4)}-01-01`;
  const span = Math.max(1, daysBetween(start, end));
  const x = (d: string) => Math.max(0, Math.min(100, (daysBetween(start, d) / span) * 100));
  const years: string[] = [];
  for (let y = +start.slice(0, 4); y <= +end.slice(0, 4); y++) {
    if (`${y}-01-01` <= end) years.push(`${y}-01-01`);
  }

  const narrow = width > 0 && width < 430;
  const labelColPx = narrow ? 76 : 96;
  const plotWidth = Math.max(180, (width > 0 ? width : 480) - labelColPx);
  // 窄屏（手机）：末位年份标签右对齐、向左吃进约一个标签宽，会和倒数第二个挤成「2030 2031」。
  // 这里按真实像素区间（首个左对齐 / 末个右对齐 / 其余居中）从左往右贪心保留，相邻至少留 10px；桌面沿用原抽稀结果。
  const visibleYearIdx = (() => {
    const base = pickResponsiveIndices(years.length, plotWidth, 44);
    if (!narrow) return base;
    const LABEL_W = 28;
    const keep = new Set<number>();
    let prevRight = -Infinity;
    for (const i of [...base].sort((a, b) => a - b)) {
      const pct = x(years[i]!);
      const px = (pct / 100) * plotWidth;
      const left = pct < 6 ? px : pct > 94 ? px - LABEL_W : px - LABEL_W / 2;
      if (left >= prevRight + 10) {
        keep.add(i);
        prevRight = left + LABEL_W;
      }
    }
    return keep;
  })();

  return (
    <div ref={wrapRef} className="flex flex-col gap-2">
      <ChartUnitBar unit="时间（年）" right={<span>点击目标行查看里程碑</span>} />
      <div
        className={cn(
          "relative h-5 text-[11px] text-muted-foreground",
          narrow ? "ml-[4.75rem]" : "ml-[6rem]",
        )}
        aria-hidden="true"
      >
        {years.map((y, idx) => {
          if (!visibleYearIdx.has(idx)) return null;
          const pct = x(y);
          return (
            <span
              key={y}
              className={cn(
                "num absolute whitespace-nowrap",
                pct < 6 ? "translate-x-0" : pct > 94 ? "-translate-x-full" : "-translate-x-1/2",
              )}
              style={{ left: `${pct}%` }}
            >
              {y.slice(0, 4)}
            </span>
          );
        })}
      </div>
      <div className="relative">
        <div
          className={cn(
            "pointer-events-none absolute inset-y-0 right-0",
            narrow ? "left-[4.75rem]" : "left-[6rem]",
          )}
          aria-hidden="true"
        >
          {years.map((y) => (
            <span key={y} className="absolute inset-y-0 border-l border-border/70" style={{ left: `${x(y)}%` }} />
          ))}
          <span
            className="absolute inset-y-0 border-l border-dashed"
            style={{ left: `${x(asOf)}%`, borderColor: theme.accentSafe }}
          />
        </div>
        <ul className="relative flex flex-col gap-1">
          {goals.map((g, idx) => {
            const Icon = iconOf(g);
            const p = g.projected_date;
            const late = p != null && p > g.funds_needed_by;
            const a = x(g.funds_needed_by);
            const b = p ? x(p) : null;
            const rightMost = Math.max(a, b ?? a);
            const leftMost = Math.min(a, b ?? a);
            // 边界避让：右侧空间不足 42% 且左侧有余地时，将标签放到左侧对齐，避免超出右边界裁剪
            const placeLeft = rightMost > 58 && leftMost > 26;
            const deltaText = p == null ? "达不成" : late ? `晚 ${(g.late_months ?? 0).toFixed(1)} 个月` : `早 ${Math.max(1, daysBetween(p, g.funds_needed_by))} 天`;
            const dateText = `${mmdd(g.funds_needed_by)} → ${p ? mmdd(p) : "—"}`;

            return (
              <li key={g.goal_id}>
                <ChartHoverTooltip
                  content={(() => {
                    const pace = g.pace.v_minor + g.progress.auto_inflow_minor;
                    const short = g.required_monthly.pmt_minor - pace;
                    const absShort = Number.isSafeInteger(Math.abs(short)) ? Math.abs(short) : null;
                    const autoSharePct = pace > 0 ? Math.round((g.progress.auto_inflow_minor / pace) * 100) : 0;
                    const diffDays = p != null ? daysBetween(p, g.funds_needed_by) : null;
                    const daysLabel =
                      diffDays == null
                        ? "按当前速度达不成"
                        : diffDays >= 0
                          ? `提前 ${Math.max(1, diffDays)} 天`
                          : `延后 ${Math.abs(diffDays)} 天（约 ${(g.late_months ?? 0).toFixed(1)} 月）`;
                    const goalCur = g.currency || "CNY";
                    return (
                      <ChartTooltipCard
                        title={g.name}
                        value={g.feasibility.label}
                        className="min-w-[180px] border-0 bg-transparent p-0 shadow-none backdrop-blur-none"
                      >
                        <ChartTooltipRow label="资金到位死线" value={g.funds_needed_by} />
                        <ChartTooltipRow
                          label="预计达成日"
                          value={p ?? "达不成"}
                          color={late || p == null ? theme.negativeSafe : theme.positiveSafe}
                          swatch="dot"
                        />
                        <ChartTooltipRow label="早/晚天数" value={daysLabel} />
                        <ChartTooltipRow
                          label={short > 0 ? "月度缺口" : "月度富余"}
                          value={`${short > 0 ? "差 " : "余 "}${money(absShort, goalCur, { whole: true })}/月`}
                        />
                        <ChartTooltipRow
                          label="公积金自动占比"
                          value={
                            g.progress.auto_inflow_minor > 0
                              ? `${money(g.progress.auto_inflow_minor, goalCur, { whole: true })}（${autoSharePct}%）`
                              : "无（0%）"
                          }
                        />
                      </ChartTooltipCard>
                    );
                  })()}
                >
                  <button
                    type="button"
                    onMouseEnter={() => onHoverGoal?.(g.goal_id)}
                    onMouseLeave={() => onHoverGoal?.(null)}
                    onFocus={() => onHoverGoal?.(g.goal_id)}
                    onBlur={() => onHoverGoal?.(null)}
                    onClick={() => drill.triggerAt(idx, buildPayload(g))}
                    aria-label={`${g.short_name}：资金到位 ${g.funds_needed_by}，预计 ${p ?? "达不成"}（${deltaText}），查看明细`}
                    className={cn(
                      "grid w-full min-h-[46px] items-center rounded-md px-1 py-2 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      highlightedGoalId === g.goal_id && "bg-muted/60 ring-1 ring-primary/40",
                      narrow ? "grid-cols-[4.75rem_1fr]" : "grid-cols-[6rem_1fr]",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-1.5 pr-2 text-sm font-medium">
                      <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                      <span className="truncate">{g.short_name}</span>
                    </span>
                    <span className="relative h-7">
                      {b != null && (
                        <span
                          className="absolute top-1/2 h-0.5 -translate-y-1/2"
                          style={{
                            left: `${leftMost}%`,
                            width: `${Math.abs(b - a)}%`,
                            backgroundColor: late ? theme.negativeSafe : theme.positiveSafe,
                          }}
                        />
                      )}
                      <span
                        className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-foreground bg-card"
                        style={{ left: `${a}%` }}
                      />
                      {b != null && (
                        <span
                          className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full"
                          style={{ left: `${b}%`, backgroundColor: late ? theme.negativeSafe : theme.positiveSafe }}
                        />
                      )}
                      {placeLeft ? (
                        <span
                          className="absolute top-1/2 flex -translate-y-1/2 flex-col items-end rounded bg-card/95 px-1 text-right leading-tight"
                          style={{ right: `${100 - leftMost + 2.2}%` }}
                        >
                          <span
                            className="num text-[11px] font-medium whitespace-nowrap"
                            style={{ color: late || p == null ? theme.negativeSafe : theme.positiveSafe }}
                          >
                            {deltaText}
                          </span>
                          <span className="num text-[11px] whitespace-nowrap text-muted-foreground">{dateText}</span>
                        </span>
                      ) : (
                        <span
                          className="absolute top-1/2 flex -translate-y-1/2 flex-col items-start rounded bg-card/95 px-1 leading-tight"
                          style={{ left: `${Math.min(82, rightMost + 2.2)}%` }}
                        >
                          <span
                            className="num text-[11px] font-medium whitespace-nowrap"
                            style={{ color: late || p == null ? theme.negativeSafe : theme.positiveSafe }}
                          >
                            {deltaText}
                          </span>
                          <span className="num text-[11px] whitespace-nowrap text-muted-foreground">{dateText}</span>
                        </span>
                      )}
                    </span>
                  </button>
                </ChartHoverTooltip>
              </li>
            );
          })}
        </ul>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <i className="size-3 rounded-full border-2 border-foreground bg-card" aria-hidden="true" />
          资金到位死线
        </span>
        <span className="inline-flex items-center gap-1.5">
          <i className="size-3 rounded-full" style={{ backgroundColor: theme.positiveSafe }} aria-hidden="true" />
          预计（按期）
        </span>
        <span className="inline-flex items-center gap-1.5">
          <i className="size-3 rounded-full" style={{ backgroundColor: theme.negativeSafe }} aria-hidden="true" />
          预计（晚了）
        </span>
        <span className="inline-flex items-center gap-1.5">
          <i className="inline-block h-3 w-0 border-l-2 border-dashed" style={{ borderColor: theme.accentSafe }} aria-hidden="true" />
          今天
        </span>
      </div>
      {drill.sheetElement}
    </div>
  );
}
