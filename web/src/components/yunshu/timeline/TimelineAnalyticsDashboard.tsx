import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Flag, Layers, Sparkles, Star, AlertTriangle } from "lucide-react";
import {
  SvgDonutChart,
  type SvgDonutSegment,
} from "@/components/yunshu/charts/InteractiveSvgPrimitives";
import {
  TIMELINE_BUCKET_META,
  TIMELINE_BUCKET_ORDER,
  TIMELINE_MODULE_META,
  TIMELINE_MODULE_ORDER,
  type TimelineBucketId,
  type TimelineModuleKind,
  type TimelineNode,
} from "@/lib/timeline-events";
import type { TaskStats } from "@/lib/timeline-tasks";
import { cn } from "@/lib/utils";

export const TIMELINE_DASHBOARD_COLLAPSED_KEY = "yunshu.timeline.dashboardCollapsed.v1";

export type TimelineStatusFilter = "all" | "open" | "done";
export type TimelineFocusFilter = "starred" | "overdue" | "high" | null;

export interface TimelineAnalyticsDashboardProps {
  nodes: readonly TimelineNode[];
  overallTaskStats: TaskStats;
  statusFilter: TimelineStatusFilter;
  onStatusFilterChange: (next: TimelineStatusFilter) => void;
  moduleFilter: TimelineModuleKind | null;
  onModuleFilterChange: (next: TimelineModuleKind | null) => void;
  bucketFilter: TimelineBucketId | null;
  onBucketFilterChange: (next: TimelineBucketId | null) => void;
  focusFilter: TimelineFocusFilter;
  onFocusFilterChange: (next: TimelineFocusFilter) => void;
}

function readDashboardCollapsed(): boolean {
  try {
    if (typeof localStorage !== "undefined") {
      return localStorage.getItem(TIMELINE_DASHBOARD_COLLAPSED_KEY) === "1";
    }
  } catch {
    // Ignore storage read failure
  }
  return false;
}

function writeDashboardCollapsed(collapsed: boolean): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(TIMELINE_DASHBOARD_COLLAPSED_KEY, collapsed ? "1" : "0");
    }
  } catch {
    // Ignore storage write failure
  }
}

export function TimelineAnalyticsDashboard({
  nodes,
  overallTaskStats,
  statusFilter,
  onStatusFilterChange,
  moduleFilter,
  onModuleFilterChange,
  bucketFilter,
  onBucketFilterChange,
  focusFilter,
  onFocusFilterChange,
}: TimelineAnalyticsDashboardProps) {
  const [collapsed, setCollapsed] = useState<boolean>(readDashboardCollapsed);
  const [hoveredBucket, setHoveredBucket] = useState<TimelineBucketId | null>(null);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      writeDashboardCollapsed(next);
      return next;
    });
  };

  const donutSegments = useMemo<SvgDonutSegment[]>(() => {
    const done = overallTaskStats.done;
    const overdue = overallTaskStats.overdue;
    const remaining = Math.max(0, overallTaskStats.open - overdue);
    return [
      { id: "done", label: "已完成", value: done, color: "var(--state-positive)" },
      { id: "overdue", label: "已逾期", value: overdue, color: "var(--state-negative)" },
      { id: "open", label: "待推进", value: remaining, color: "var(--primary)" },
    ];
  }, [overallTaskStats]);

  const moduleBreakdown = useMemo(() => {
    const counts = new Map<TimelineModuleKind, { nodes: number; openTasks: number; doneTasks: number }>();
    for (const mod of TIMELINE_MODULE_ORDER) {
      counts.set(mod, { nodes: 0, openTasks: 0, doneTasks: 0 });
    }
    for (const node of nodes) {
      const entry = counts.get(node.module);
      if (!entry) continue;
      entry.nodes += 1;
      entry.openTasks += node.taskStats.open;
      entry.doneTasks += node.taskStats.done;
    }
    const maxNodes = Math.max(1, ...Array.from(counts.values()).map((v) => v.nodes));
    return TIMELINE_MODULE_ORDER.map((mod) => {
      const stats = counts.get(mod)!;
      return {
        module: mod,
        label: TIMELINE_MODULE_META[mod].label,
        ...stats,
        barPct: Math.round((stats.nodes / maxNodes) * 100),
      };
    });
  }, [nodes]);

  const bucketLoad = useMemo(() => {
    const map = new Map<TimelineBucketId, { nodes: number; openTasks: number }>();
    for (const id of TIMELINE_BUCKET_ORDER) {
      map.set(id, { nodes: 0, openTasks: 0 });
    }
    for (const node of nodes) {
      const cur = map.get(node.bucketId);
      if (!cur) continue;
      cur.nodes += 1;
      cur.openTasks += node.taskStats.open;
    }
    const maxLoad = Math.max(1, ...Array.from(map.values()).map((v) => v.nodes + v.openTasks));
    return TIMELINE_BUCKET_ORDER.map((id) => {
      const entry = map.get(id)!;
      return {
        id,
        label: TIMELINE_BUCKET_META[id].shortLabel,
        nodes: entry.nodes,
        openTasks: entry.openTasks,
        totalLoad: entry.nodes + entry.openTasks,
        maxLoad,
      };
    });
  }, [nodes]);

  const activeBucketInfo = useMemo(() => {
    const targetId = hoveredBucket ?? bucketFilter;
    if (!targetId) return null;
    return bucketLoad.find((b) => b.id === targetId) ?? null;
  }, [hoveredBucket, bucketFilter, bucketLoad]);

  const handleDonutSelect = (seg: SvgDonutSegment) => {
    if (seg.id === "done") {
      onStatusFilterChange(statusFilter === "done" ? "all" : "done");
      return;
    }
    if (seg.id === "overdue") {
      onFocusFilterChange(focusFilter === "overdue" ? null : "overdue");
      return;
    }
    onStatusFilterChange(statusFilter === "open" ? "all" : "open");
  };

  return (
    <section
      aria-label="推进总览"
      data-timeline-dashboard="true"
      className="min-w-0 rounded-xl border border-border bg-card p-4"
    >
      {/* Collapsible Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="m-0 text-sm font-semibold text-foreground">
          <button
            type="button"
            aria-expanded={!collapsed}
            onClick={toggleCollapsed}
            className="inline-flex min-h-6 max-md:min-h-9 items-center gap-2 rounded-md px-1 text-sm font-semibold text-foreground transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            {collapsed ? (
              <ChevronRight aria-hidden="true" className="size-4 text-muted-foreground" />
            ) : (
              <ChevronDown aria-hidden="true" className="size-4 text-muted-foreground" />
            )}
            <Sparkles aria-hidden="true" className="size-4 text-primary" />
            <span>推进总览</span>
          </button>
        </h2>

        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="num">
            {nodes.length} 个里程碑 · {overallTaskStats.done}/{overallTaskStats.total} 项待办已完成
          </span>
          {overallTaskStats.overdue > 0 ? (
            <span className="num rounded-full bg-negative-bg px-2 py-0.5 text-[11px] font-medium text-negative">
              {overallTaskStats.overdue} 项已逾期
            </span>
          ) : null}
        </div>
      </div>

      {!collapsed ? (
        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
          {/* Panel 1: Completion Donut */}
          <article className="flex min-w-0 flex-col justify-between gap-3 rounded-xl border border-border bg-background/60 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-foreground">待办完成率</h3>
              <span className="num text-[11px] text-muted-foreground">
                点击圆环筛选
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <SvgDonutChart
                segments={donutSegments}
                size={96}
                strokeWidth={11}
                centerLabel={`${overallTaskStats.completionPct}%`}
                centerSublabel="完成率"
                ariaLabel={`待办完成率 ${overallTaskStats.completionPct}%`}
                selectedId={
                  focusFilter === "overdue"
                    ? "overdue"
                    : statusFilter === "done"
                      ? "done"
                      : statusFilter === "open"
                        ? "open"
                        : null
                }
                onSelectSegment={handleDonutSelect}
              />

              <div className="min-w-0 flex-1 space-y-1.5">
                {[
                  {
                    id: "done" as const,
                    label: "已完成",
                    count: overallTaskStats.done,
                    dotCls: "bg-positive",
                    active: statusFilter === "done",
                    onClick: () => onStatusFilterChange(statusFilter === "done" ? "all" : "done"),
                  },
                  {
                    id: "open" as const,
                    label: "待推进",
                    count: Math.max(0, overallTaskStats.open - overallTaskStats.overdue),
                    dotCls: "bg-primary",
                    active: statusFilter === "open" && focusFilter !== "overdue",
                    onClick: () => {
                      onFocusFilterChange(null);
                      onStatusFilterChange(statusFilter === "open" ? "all" : "open");
                    },
                  },
                  {
                    id: "overdue" as const,
                    label: "已逾期",
                    count: overallTaskStats.overdue,
                    dotCls: "bg-negative",
                    active: focusFilter === "overdue",
                    onClick: () => onFocusFilterChange(focusFilter === "overdue" ? null : "overdue"),
                  },
                ].map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    aria-pressed={row.active}
                    onClick={row.onClick}
                    className={cn(
                      "flex min-h-6 max-md:min-h-9 w-full items-center justify-between gap-2 rounded-md border px-2 py-1 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      row.active
                        ? "border-primary/40 bg-info-bg text-info-text"
                        : "border-transparent bg-card/70 text-muted-foreground hover:border-border hover:text-foreground",
                    )}
                  >
                    <span className="flex items-center gap-1.5">
                      <span aria-hidden="true" className={cn("size-2 rounded-full", row.dotCls)} />
                      <span>{row.label}</span>
                    </span>
                    <span className="num font-semibold text-foreground">{row.count}</span>
                  </button>
                ))}
              </div>
            </div>
          </article>

          {/* Panel 2: Module Distribution & Focus Pills */}
          <article className="flex min-w-0 flex-col justify-between gap-3 rounded-xl border border-border bg-background/60 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <Layers aria-hidden="true" className="size-3.5 text-primary" />
                <span>模块分布与焦点</span>
              </h3>
              {moduleFilter ? (
                <button
                  type="button"
                  onClick={() => onModuleFilterChange(null)}
                  className="min-h-6 max-md:min-h-9 rounded px-1.5 text-[11px] font-medium text-primary hover:bg-info-bg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  清除模块筛选
                </button>
              ) : null}
            </div>

            <div className="space-y-1.5">
              {moduleBreakdown.map((item) => {
                const active = moduleFilter === item.module;
                return (
                  <button
                    key={item.module}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onModuleFilterChange(active ? null : item.module)}
                    className={cn(
                      "flex min-h-6 max-md:min-h-9 w-full items-center gap-2 rounded-md border px-2 py-1 text-left text-[11px] transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      active
                        ? "border-primary/40 bg-info-bg text-info-text"
                        : "border-transparent hover:bg-card",
                    )}
                  >
                    <span className="w-16 shrink-0 truncate font-medium text-foreground">
                      {item.label}
                    </span>
                    <span className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                      <span
                        className={cn(
                          "ys-svg-transition block h-full rounded-full",
                          active ? "bg-primary" : "bg-primary/65",
                        )}
                        style={{ width: `${item.nodes > 0 ? Math.max(10, item.barPct) : 0}%` }}
                      />
                    </span>
                    <span className="num w-14 shrink-0 text-right text-muted-foreground">
                      {item.nodes} 项/{item.openTasks} 办
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Focus Pills */}
            <div className="flex flex-wrap items-center gap-2 border-t border-border/70 pt-2">
              <button
                type="button"
                aria-pressed={focusFilter === "starred"}
                onClick={() => onFocusFilterChange(focusFilter === "starred" ? null : "starred")}
                className={cn(
                  "inline-flex min-h-6 max-md:min-h-9 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  focusFilter === "starred"
                    ? "border-warning/40 bg-warning-bg text-warning"
                    : "border-border bg-card text-muted-foreground hover:text-foreground",
                )}
              >
                <Star aria-hidden="true" className={cn("size-3", focusFilter === "starred" && "fill-current")} />
                <span>星标</span>
                <span className="num">{overallTaskStats.starred}</span>
              </button>

              <button
                type="button"
                aria-pressed={focusFilter === "overdue"}
                onClick={() => onFocusFilterChange(focusFilter === "overdue" ? null : "overdue")}
                className={cn(
                  "inline-flex min-h-6 max-md:min-h-9 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  focusFilter === "overdue"
                    ? "border-negative/40 bg-negative-bg text-negative"
                    : "border-border bg-card text-muted-foreground hover:text-foreground",
                )}
              >
                <AlertTriangle aria-hidden="true" className="size-3" />
                <span>逾期</span>
                <span className="num">{overallTaskStats.overdue}</span>
              </button>

              <button
                type="button"
                aria-pressed={focusFilter === "high"}
                onClick={() => onFocusFilterChange(focusFilter === "high" ? null : "high")}
                className={cn(
                  "inline-flex min-h-6 max-md:min-h-9 items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  focusFilter === "high"
                    ? "border-negative/40 bg-negative-bg text-negative"
                    : "border-border bg-card text-muted-foreground hover:text-foreground",
                )}
              >
                <Flag aria-hidden="true" className="size-3" />
                <span>高优</span>
                <span className="num">{overallTaskStats.highPriorityOpen}</span>
              </button>
            </div>
          </article>

          {/* Panel 3: Time Bucket Load SVG Bar Chart */}
          <article className="flex min-w-0 flex-col justify-between gap-3 rounded-xl border border-border bg-background/60 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-foreground">时间区间负荷</h3>
              {bucketFilter ? (
                <button
                  type="button"
                  onClick={() => onBucketFilterChange(null)}
                  className="min-h-6 max-md:min-h-9 rounded px-1.5 text-[11px] font-medium text-primary hover:bg-info-bg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  全部区间
                </button>
              ) : (
                <span className="num text-[11px] text-muted-foreground">
                  {activeBucketInfo
                    ? `${activeBucketInfo.label}：${activeBucketInfo.nodes} 节点 / ${activeBucketInfo.openTasks} 待办`
                    : "点击柱条筛选区间"}
                </span>
              )}
            </div>

            <div className="space-y-2">
              <svg
                viewBox="0 0 250 84"
                className="block h-20 w-full overflow-visible"
                role="img"
                aria-label="各时间区间里程碑与待办负荷柱状图"
                onMouseLeave={() => setHoveredBucket(null)}
              >
                <line x1={6} x2={244} y1={72} y2={72} stroke="var(--border)" strokeWidth={1} />
                {bucketLoad.map((bucket, idx) => {
                  const colW = 48;
                  const x = 10 + idx * colW;
                  const barW = 28;
                  const maxH = 56;
                  const nodesH = bucket.totalLoad > 0 ? Math.max(4, Math.round((bucket.nodes / bucket.maxLoad) * maxH)) : 0;
                  const tasksH = bucket.openTasks > 0 ? Math.max(3, Math.round((bucket.openTasks / bucket.maxLoad) * maxH)) : 0;
                  const totalH = Math.min(maxH, nodesH + tasksH);
                  const active = bucketFilter === bucket.id || hoveredBucket === bucket.id;
                  const dimmed = Boolean((bucketFilter || hoveredBucket) && !active);
                  const barColor =
                    bucket.id === "overdue"
                      ? "var(--state-negative)"
                      : bucket.id === "today_week"
                        ? "var(--primary)"
                        : bucket.id === "archive"
                          ? "var(--state-positive)"
                          : "var(--series-2)";

                  return (
                    <g
                      key={bucket.id}
                      opacity={dimmed ? 0.42 : 1}
                      className="ys-svg-transition cursor-pointer"
                      onMouseEnter={() => setHoveredBucket(bucket.id)}
                      onClick={() => onBucketFilterChange(bucketFilter === bucket.id ? null : bucket.id)}
                    >
                      <rect x={x - 6} y={4} width={40} height={72} fill="transparent" />
                      {totalH > 0 ? (
                        <rect
                          x={x}
                          y={72 - totalH}
                          width={barW}
                          height={totalH}
                          rx={4}
                          fill={barColor}
                        />
                      ) : (
                        <rect
                          x={x}
                          y={69}
                          width={barW}
                          height={3}
                          rx={1.5}
                          fill="var(--border)"
                        />
                      )}
                      {bucket.totalLoad > 0 ? (
                        <text
                          x={x + barW / 2}
                          y={Math.max(10, 68 - totalH)}
                          textAnchor="middle"
                          fontSize="10"
                          fill="var(--foreground)"
                        >
                          {bucket.nodes}
                        </text>
                      ) : null}
                    </g>
                  );
                })}
              </svg>

              <div className="grid grid-cols-5 gap-1">
                {bucketLoad.map((bucket) => {
                  const active = bucketFilter === bucket.id;
                  return (
                    <button
                      key={bucket.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onBucketFilterChange(active ? null : bucket.id)}
                      onMouseEnter={() => setHoveredBucket(bucket.id)}
                      onMouseLeave={() => setHoveredBucket(null)}
                      className={cn(
                        "min-h-6 max-md:min-h-9 truncate rounded px-1 text-center text-[11px] transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                        active
                          ? "bg-info-bg font-semibold text-info-text"
                          : "text-muted-foreground hover:bg-card hover:text-foreground",
                      )}
                    >
                      {bucket.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </article>
        </div>
      ) : null}
    </section>
  );
}
