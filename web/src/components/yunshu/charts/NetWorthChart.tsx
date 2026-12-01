import { useEffect, useMemo, useState } from "react";
import { Camera, Layers, TrendingDown, TrendingUp } from "lucide-react";
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, type ChartConfig } from "@/components/ui/chart";
import type { AttachmentItem, NetWorthPoint } from "@/mygo";
import { money } from "@/lib/format";
import { useIsMobile } from "@/lib/use-mobile";
import { cn } from "@/lib/utils";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { EvidenceGallery, listEntityEvidence } from "@/components/yunshu/evidence";
import {
  applyNetWorthBasis,
  filterNetWorthSeriesByWindow,
  type NetWorthWindowMode,
} from "@/components/yunshu/balance";
import { parseYearMonthIndex } from "@/components/yunshu/balance/balance-service";
import {
  ChartAreaGradientDef,
  ChartEmptyState,
  ChartFocusBar,
  ChartSparseSummary,
  ChartTooltipCard,
  ChartTooltipRow,
  ChartUnitBar,
  computeNiceScale,
  computeTickInterval,
  formatChartMoneyAxis,
  GapLegendSwatch,
  InteractiveChartLegend,
  MobileChartReadoutBar,
  resolveRechartsClickIndex,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  useInteractiveSeries,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
} from "./shared";

const config = {
  cash: { label: "现金类", color: "var(--series-accent)" },
  fixed: { label: "固收", color: "var(--series-2)" },
  equity: { label: "权益", color: "var(--series-1)" },
  locked: { label: "公积金（锁定）", color: "var(--series-3)" },
  use: { label: "自用资产", color: "var(--state-neutral)" },
  liab: { label: "负债", color: "var(--state-negative)" },
  nw: { label: "净值", color: "var(--foreground)" },
} satisfies ChartConfig;

const AREA_CLASS_KEY: Record<"cash" | "fixed" | "equity" | "locked" | "use", keyof NetWorthPoint> = {
  cash: "cash_minor",
  fixed: "fixed_minor",
  equity: "equity_minor",
  locked: "locked_minor",
  use: "self_use_minor",
};

const NET_WORTH_SERIES_KEYS = ["nw", "assets", "liab"] as const;

/** 净值曲线：资产按类别堆叠在 0 上方、负债画在 0 下方、净值一条线；支持时间窗口、口径切换、盘点事件标点与下钻凭证查看。 */
export function NetWorthChart({
  points,
  height = 300,
  unit = "元",
  dataset,
  highlightedClass = null,
  onPointSelect,
}: {
  points: NetWorthPoint[];
  height?: number;
  unit?: string;
  dataset?: string | null;
  highlightedClass?: keyof NetWorthPoint | null;
  onPointSelect?: ChartPointSelectHandler<NetWorthPoint>;
}) {
  const theme = useAccessibleChartTheme();
  const isMobile = useIsMobile();
  const [wrapRef, width] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const [windowMode, setWindowMode] = useState<NetWorthWindowMode>("ALL");
  const [excludeSelfUse, setExcludeSelfUse] = useState(false);
  const [excludeLocked, setExcludeLocked] = useState(false);
  const [endOffset, setEndOffset] = useState(0);
  const series = useInteractiveSeries(NET_WORTH_SERIES_KEYS);
  const [touchedIdx, setTouchedIdx] = useState<number | null>(null);

  const [checkinInspectPoint, setCheckinInspectPoint] = useState<NetWorthPoint | null>(null);
  const [checkinAttachments, setCheckinAttachments] = useState<Record<string, AttachmentItem[]>>({});
  const [loadingCheckinProof, setLoadingCheckinProof] = useState(false);

  useEffect(() => {
    setEndOffset(0);
  }, [points.length, windowMode]);

  const basisPoints = useMemo(
    () => applyNetWorthBasis(points, { excludeSelfUse, excludeLocked }),
    [points, excludeSelfUse, excludeLocked],
  );

  const { visiblePoints, maxOffset, clampedOffset } = useMemo(() => {
    if (windowMode === "ALL" || basisPoints.length === 0) {
      return { visiblePoints: basisPoints, maxOffset: 0, clampedOffset: 0 };
    }
    const defaultWindowed = filterNetWorthSeriesByWindow(basisPoints, windowMode);
    if (defaultWindowed.length === basisPoints.length) {
      return { visiblePoints: defaultWindowed, maxOffset: 0, clampedOffset: 0 };
    }
    const span = windowMode === "3M" ? 3 : windowMode === "6M" ? 6 : 12;
    const uniqueMonths: number[] = [];
    for (const p of basisPoints) {
      const m = parseYearMonthIndex(p.d);
      if (m != null && !uniqueMonths.includes(m)) uniqueMonths.push(m);
    }
    uniqueMonths.sort((a, b) => a - b);
    if (uniqueMonths.length <= 1) {
      return { visiblePoints: defaultWindowed, maxOffset: 0, clampedOffset: 0 };
    }
    const firstMonth = uniqueMonths[0]!;
    let stopIdx = 0;
    for (let i = 0; i < uniqueMonths.length; i++) {
      if (uniqueMonths[i]! - (span - 1) <= firstMonth) {
        stopIdx = i;
      }
    }
    const nextMaxOffset = Math.max(0, uniqueMonths.length - 1 - stopIdx);
    const nextClamped = Math.min(endOffset, nextMaxOffset);
    const anchorMonth = uniqueMonths[uniqueMonths.length - 1 - nextClamped]!;
    const eligible = basisPoints.filter((p) => {
      const m = parseYearMonthIndex(p.d);
      return m == null || m <= anchorMonth;
    });
    return {
      visiblePoints: filterNetWorthSeriesByWindow(eligible, windowMode),
      maxOffset: nextMaxOffset,
      clampedOffset: nextClamped,
    };
  }, [basisPoints, windowMode, endOffset]);

  const rows = visiblePoints.map((p) => ({
    d: p.d.slice(2, 7).replace("-", "/"),
    date: p.d,
    cash: p.cash_minor / 100,
    fixed: p.fixed_minor / 100,
    equity: p.equity_minor / 100,
    locked: p.locked_minor / 100,
    use: p.self_use_minor / 100,
    liab: -p.liabilities_minor / 100,
    nw: p.nw_minor / 100,
    flags: p.flags,
    checkinIds: p.checkin_ids ?? [],
    raw: p,
  }));

  const buildPayload = (p: NetWorthPoint, idx: number): ChartDrilldownPayload<NetWorthPoint> => {
    const prev = idx > 0 ? basisPoints[idx - 1] : undefined;
    const delta = prev ? Number(BigInt(p.nw_minor) - BigInt(prev.nw_minor)) : null;
    const hasFlags = p.flags.length > 0;
    const checkinCount = p.checkin_ids?.length ?? 0;
    const basisTags = [
      excludeSelfUse ? "已扣除自用资产" : null,
      excludeLocked ? "不含锁定资产" : null,
    ].filter(Boolean);
    return {
      chartId: "net-worth",
      title: `净值快照 · ${p.d}`,
      time: p.d,
      value: money(p.nw_minor, "CNY", { whole: true }),
      rawValue: p.nw_minor,
      unit,
      source: "BalanceSheet.Snapshot",
      status: hasFlags ? "partial" : "observed",
      statusLabel: hasFlags
        ? `估值有缺项（${p.flags.join("、")}）`
        : checkinCount > 0
          ? `含 ${checkinCount} 笔盘点记录`
          : "月末估值完整",
      note:
        [
          delta != null ? `较上月 ${money(delta, "CNY", { whole: true, sign: true })}` : "首期基准快照",
          ...basisTags,
        ].join(" · "),
      breakdown: [
        { label: "净值", value: money(p.nw_minor, "CNY", { whole: true }) },
        { label: "资产合计", value: money(p.assets_minor, "CNY", { whole: true }), tone: "positive" },
        { label: "现金类", value: money(p.cash_minor, "CNY", { whole: true }), tone: "muted" },
        { label: "固收", value: money(p.fixed_minor, "CNY", { whole: true }), tone: "muted" },
        { label: "权益", value: money(p.equity_minor, "CNY", { whole: true }), tone: "muted" },
        ...(!excludeLocked
          ? [{ label: "公积金（锁定）", value: money(p.locked_minor, "CNY", { whole: true }), tone: "muted" as const }]
          : []),
        ...(!excludeSelfUse
          ? [{ label: "自用资产（摊销）", value: money(p.self_use_minor, "CNY", { whole: true }), tone: "muted" as const }]
          : []),
        { label: "负债合计", value: money(-p.liabilities_minor, "CNY", { whole: true }), tone: "negative" },
      ],
      formula: basisTags.length ? `balance-snapshot-v1 (${basisTags.join(", ")})` : "balance-snapshot-v1",
      raw: p,
    };
  };

  const inspectCheckinPoint = async (pt: NetWorthPoint) => {
    setCheckinInspectPoint(pt);
    const ids = pt.checkin_ids ?? [];
    if (ids.length === 0) {
      setCheckinAttachments({});
      return;
    }
    setLoadingCheckinProof(true);
    try {
      const entries = await Promise.all(
        ids.map(async (cid) => {
          const items = await listEntityEvidence("valuation", cid, dataset).catch(() => []);
          return [cid, items] as const;
        }),
      );
      const map: Record<string, AttachmentItem[]> = {};
      for (const [cid, items] of entries) {
        map[cid] = items;
      }
      setCheckinAttachments(map);
    } finally {
      setLoadingCheckinProof(false);
    }
  };

  const drill = useChartDrilldown<NetWorthPoint>(rows.length, {
    onPointSelect,
    buildPayload: (idx) => {
      const pt = visiblePoints[idx];
      if (!pt) return null;
      const globalIdx = basisPoints.indexOf(pt);
      return buildPayload(pt, globalIdx >= 0 ? globalIdx : idx);
    },
    insideButton,
    ariaLabel: "净值曲线",
  });

  const renderCheckinMarkers = (pts: readonly NetWorthPoint[]) => {
    const withCheckins = pts.filter((p) => (p.checkin_ids?.length ?? 0) > 0);
    if (withCheckins.length === 0) return null;
    return (
      <div
        className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border/70 bg-muted/20 px-2.5 py-2 text-xs"
        data-testid="networth-checkin-markers"
      >
        <span className="inline-flex items-center gap-1 text-muted-foreground">
          <Camera className="size-3.5" aria-hidden="true" />
          估值盘点节点：
        </span>
        {withCheckins.map((pt) => (
          <button
            key={pt.d}
            type="button"
            onClick={() => void inspectCheckinPoint(pt)}
            data-testid={`networth-checkin-marker-${pt.d}`}
            className="num inline-flex h-8 items-center gap-1 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:h-9"
          >
            <span>{pt.d}</span>
            <span className="text-muted-foreground">({pt.checkin_ids?.length ?? 0}笔)</span>
          </button>
        ))}
      </div>
    );
  };

  const checkinProofSheet = (
    <ChartDetailSheet
      open={checkinInspectPoint != null}
      onClose={() => setCheckinInspectPoint(null)}
      title={`净值盘点快照 · ${checkinInspectPoint?.d ?? ""}`}
      subtitle="估值快照构成与关联盘点凭据"
      evidence={
        checkinInspectPoint ? (
          <p className="text-xs text-muted-foreground">
            BalanceSheet.Snapshot · checkin_ids={(checkinInspectPoint.checkin_ids ?? []).join(", ")}
          </p>
        ) : undefined
      }
    >
      {checkinInspectPoint && (
        <div className="flex flex-col gap-4">
          <dl className="grid grid-cols-[auto_1fr] gap-2 text-sm">
            <dt className="text-muted-foreground">净值</dt>
            <dd className="num text-right font-semibold">{money(checkinInspectPoint.nw_minor, "CNY", { whole: true })}</dd>
            <dt className="text-muted-foreground">资产合计</dt>
            <dd className="num text-right text-positive">{money(checkinInspectPoint.assets_minor, "CNY", { whole: true })}</dd>
            <dt className="text-muted-foreground">负债合计</dt>
            <dd className="num text-right text-negative">{money(-checkinInspectPoint.liabilities_minor, "CNY", { whole: true })}</dd>
          </dl>
          <div className="flex flex-col gap-2.5 border-t border-border pt-3">
            <h3 className="text-sm font-medium text-foreground">
              关联盘点凭据（{(checkinInspectPoint.checkin_ids ?? []).length} 笔）
            </h3>
            {loadingCheckinProof ? (
              <p className="text-xs text-muted-foreground">正在加载关联截图凭证…</p>
            ) : (
              (checkinInspectPoint.checkin_ids ?? []).map((cid) => {
                const items = checkinAttachments[cid] ?? [];
                return (
                  <div key={cid} className="flex flex-col gap-2 rounded-lg border border-border bg-muted/20 p-2.5">
                    <span className="font-mono text-xs text-muted-foreground">盘点编号：{cid}</span>
                    <EvidenceGallery
                      items={items}
                      dataset={dataset}
                      compact
                      emptyText="该次盘点暂未附带截图凭据"
                    />
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </ChartDetailSheet>
  );

  if (points.length === 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant="unavailable"
          reason="暂无月末净值估值快照"
          detail="补充资产或负债估值快照后，展示净值变化曲线。"
        />
      </div>
    );
  }

  if (points.length < 3) {
    const summaryItems = basisPoints.map((p, idx) => ({
      key: p.d,
      label: p.d,
      valueText: money(p.nw_minor, "CNY", { whole: true }),
      note: `资产 ${money(p.assets_minor, "CNY", { whole: true })} · 负债 ${money(p.liabilities_minor, "CNY", { whole: true })}`,
      payload: buildPayload(p, idx),
    }));
    return (
      <div ref={wrapRef} className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="净值口径切换">
          <button
            type="button"
            aria-pressed={excludeSelfUse}
            onClick={() => setExcludeSelfUse((v) => !v)}
            data-testid="networth-toggle-exclude-self-use"
            className={cn(
              "h-8 rounded-md border px-2.5 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:h-9",
              excludeSelfUse
                ? "border-primary bg-primary/10 font-medium text-primary"
                : "border-border bg-background text-muted-foreground hover:text-foreground",
            )}
          >
            扣除自用资产
          </button>
          <button
            type="button"
            aria-pressed={excludeLocked}
            onClick={() => setExcludeLocked((v) => !v)}
            data-testid="networth-toggle-exclude-locked"
            className={cn(
              "h-8 rounded-md border px-2.5 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:h-9",
              excludeLocked
                ? "border-primary bg-primary/10 font-medium text-primary"
                : "border-border bg-background text-muted-foreground hover:text-foreground",
            )}
          >
            仅看可动用/不含锁定
          </button>
        </div>
        <ChartSparseSummary
          items={summaryItems}
          ariaLabel="净值估值稀疏摘要"
          insideButton={insideButton}
          summaryText={`只有 ${points.length} 个估值点，少于 3 个点暂不拉伸为空图。补充更多月末估值后再显示曲线。`}
          onSelect={(idx, pl) => drill.triggerAt(idx, pl)}
        />
        {renderCheckinMarkers(basisPoints)}
        {drill.sheetElement}
        {checkinProofSheet}
      </div>
    );
  }

  const minLiab = Math.min(0, ...rows.map((r) => r.liab));
  const maxAssets = Math.max(100, ...rows.map((r) => r.cash + r.fixed + r.equity + r.locked + r.use));
  const scale = computeNiceScale(minLiab, maxAssets, { tickCount: 5, includeZero: true });
  const xInterval = computeTickInterval(rows.length, width, 48, 68);
  const flaggedRows = rows.filter((r) => r.flags.length > 0);
  const activeRow = rows[drill.activeIndex];

  const layerColor = {
    use: theme.neutralSafe,
    locked: theme.series3Safe,
    equity: theme.series1Safe,
    fixed: theme.series2Safe,
    cash: theme.accentSafe,
  } as const;

  const showAssets = !series.isMuted("assets");
  const showLiab = !series.isMuted("liab");
  const showNw = !series.isMuted("nw");
  const firstVis = visiblePoints[0];
  const lastVis = visiblePoints[visiblePoints.length - 1];
  const windowDeltaMinor =
    firstVis && lastVis ? Number(BigInt(lastVis.nw_minor) - BigInt(firstVis.nw_minor)) : null;
  const touchedRow = isMobile && touchedIdx != null ? rows[touchedIdx] ?? null : null;

  return (
    <div
      ref={wrapRef}
      {...drill.containerProps}
      data-chart-interactive="true"
      className="flex flex-col gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {/* 紧凑工具栏：时间窗口 + 净值口径切换 + 图例 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-0.5 rounded-md bg-muted p-0.5" role="group" aria-label="净值曲线时间窗口">
            {(
              [
                { id: "3M", label: "近3月" },
                { id: "6M", label: "近6月" },
                { id: "1Y", label: "近1年" },
                { id: "ALL", label: "全部" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={windowMode === opt.id}
                onClick={() => setWindowMode(opt.id)}
                data-testid={`networth-window-${opt.id}`}
                className={cn(
                  "h-8 rounded-sm px-2.5 text-xs font-medium transition-colors max-md:h-9",
                  windowMode === opt.id
                    ? "bg-background text-foreground shadow-sm dark:bg-foreground/15"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="inline-flex flex-wrap items-center gap-1.5" role="group" aria-label="净值计算口径">
            <button
              type="button"
              aria-pressed={excludeSelfUse}
              onClick={() => setExcludeSelfUse((v) => !v)}
              data-testid="networth-toggle-exclude-self-use"
              className={cn(
                "h-8 rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:h-9",
                excludeSelfUse
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
              )}
            >
              扣除自用资产
            </button>
            <button
              type="button"
              aria-pressed={excludeLocked}
              onClick={() => setExcludeLocked((v) => !v)}
              data-testid="networth-toggle-exclude-locked"
              className={cn(
                "h-8 rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:h-9",
                excludeLocked
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
              )}
            >
              仅看可动用/不含锁定
            </button>
          </div>
        </div>

        <InteractiveChartLegend
          items={[
            { key: "nw", label: "净值", color: "var(--foreground)", icon: TrendingUp },
            { key: "assets", label: "资产堆叠", color: "var(--series-accent)", icon: Layers },
            { key: "liab", label: "负债", color: "var(--state-negative)", icon: TrendingDown },
          ]}
          muted={series.muted}
          hoveredKey={series.hoveredKey}
          onHover={series.setHoveredKey}
          onToggleMute={series.toggleMute}
          onIsolate={series.isolate}
          onReset={series.reset}
        />
      </div>

      {windowMode !== "ALL" && maxOffset > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border/70 bg-muted/15 px-2.5 py-1.5 text-[11px] text-muted-foreground">
          <span className="num">
            滑窗：{firstVis?.d ?? "—"} → {lastVis?.d ?? "—"}
          </span>
          <input
            type="range"
            min={0}
            max={maxOffset}
            value={maxOffset - clampedOffset}
            onChange={(e) => setEndOffset(maxOffset - Number(e.target.value))}
            aria-label="净值曲线时间区间游标"
            className="h-4 min-w-24 flex-1 cursor-pointer accent-[var(--primary)]"
          />
          {windowDeltaMinor != null && (
            <span className={cn("num font-medium", windowDeltaMinor >= 0 ? "text-positive" : "text-negative")}>
              区间净变化 {money(windowDeltaMinor, "CNY", { whole: true, sign: true })}
            </span>
          )}
        </div>
      )}

      <ChartUnitBar
        unit={unit}
        right={
          flaggedRows.length > 0 ? (
            <span className="inline-flex items-center gap-1.5 text-[11px] text-warning">
              <GapLegendSwatch />
              琥珀虚线 = 月末估值有缺项（不补 0）
            </span>
          ) : (
            <span>点击或 ←→ + Enter 查单月快照</span>
          )
        }
      />

      {isMobile && (
        <MobileChartReadoutBar
          activeItem={
            touchedRow
              ? {
                  title: touchedRow.date,
                  value: money(touchedRow.raw.nw_minor, "CNY", { whole: true }),
                  subtitle: `资产 ${money(touchedRow.raw.assets_minor, "CNY", { whole: true })} · 负债 ${money(-touchedRow.raw.liabilities_minor, "CNY", { whole: true })}`,
                  icon: TrendingUp,
                  color: "var(--series-accent)",
                }
              : null
          }
          onInspect={() => {
            if (touchedIdx == null) return;
            const pt = visiblePoints[touchedIdx];
            if (pt && (pt.checkin_ids?.length ?? 0) > 0 && !onPointSelect) {
              void inspectCheckinPoint(pt);
            } else {
              drill.triggerAt(touchedIdx);
            }
          }}
          onDismiss={() => setTouchedIdx(null)}
        />
      )}

      <ChartContainer config={config} className="aspect-auto w-full" style={{ height }}>
        <ComposedChart
          data={rows}
          accessibilityLayer={false}
          margin={{ top: 12, right: 18, left: 4, bottom: 0 }}
          stackOffset="sign"
          onClick={(state, event) => {
            if (insideButton) event?.stopPropagation?.();
            const idx = resolveRechartsClickIndex(state, rows, "d", event, { leftAxisPx: 66, rightPadPx: 18 });
            if (idx == null) return;
            if (isMobile) {
              if (touchedIdx === idx) {
                const pt = visiblePoints[idx];
                if (pt && (pt.checkin_ids?.length ?? 0) > 0 && !onPointSelect) {
                  void inspectCheckinPoint(pt);
                } else {
                  drill.triggerAt(idx);
                }
              } else {
                setTouchedIdx(idx);
              }
              return;
            }
            const pt = visiblePoints[idx];
            if (pt && (pt.checkin_ids?.length ?? 0) > 0 && !onPointSelect) {
              void inspectCheckinPoint(pt);
            } else {
              drill.triggerAt(idx);
            }
          }}
        >
          <defs>
            {(["use", "locked", "equity", "fixed", "cash"] as const).map((k) => (
              <ChartAreaGradientDef
                key={k}
                id={`nw-area-${k}`}
                color={layerColor[k]}
                topOpacity={theme.dark ? 0.34 : 0.28}
                bottomOpacity={0.04}
              />
            ))}
            <ChartAreaGradientDef
              id="nw-area-liab"
              color={theme.negativeSafe}
              topOpacity={theme.dark ? 0.28 : 0.22}
              bottomOpacity={0.04}
            />
          </defs>
          <CartesianGrid vertical={false} stroke={theme.grid} strokeDasharray="3 3" />
          <XAxis dataKey="d" tickLine={false} axisLine={false} interval={xInterval} minTickGap={16} padding={{ left: 6, right: 10 }} tickMargin={8} />
          <YAxis
            tickLine={false}
            axisLine={false}
            width={62}
            domain={scale.domain}
            ticks={scale.ticks}
            tickFormatter={(v: number) => formatChartMoneyAxis(v * 100)}
          />
          <ReferenceLine y={0} stroke={theme.fg} strokeOpacity={0.38} strokeWidth={1.25} />
          {flaggedRows.map((r) => (
            <ReferenceLine
              key={`gap-${r.d}`}
              x={r.d}
              stroke={theme.warningSafe}
              strokeDasharray="3 2"
              strokeOpacity={0.55}
            />
          ))}
          {activeRow && (
            <ReferenceLine x={activeRow.d} stroke={theme.accentSafe} strokeOpacity={0.35} strokeWidth={1.5} />
          )}
          <ChartTooltip
            cursor={{ stroke: "var(--border)", strokeWidth: 1, strokeDasharray: "3 3" }}
            content={({ active, payload }) => {
              const r = active && payload?.[0] ? (payload[0].payload as (typeof rows)[number]) : null;
              if (!r) return null;
              return (
                <ChartTooltipCard
                  title={r.date}
                  value={`净值 ${money(r.raw.nw_minor)}`}
                  icon={TrendingUp}
                  subtitle={
                    r.checkinIds.length > 0
                      ? `含 ${r.checkinIds.length} 笔估值盘点（点击查看凭证）`
                      : r.flags.length > 0
                        ? r.flags.join(" · ")
                        : undefined
                  }
                >
                  {(
                    [
                      { k: "cash", label: config.cash.label, val: r.raw.cash_minor, color: layerColor.cash },
                      { k: "fixed", label: config.fixed.label, val: r.raw.fixed_minor, color: layerColor.fixed },
                      { k: "equity", label: config.equity.label, val: r.raw.equity_minor, color: layerColor.equity },
                      { k: "locked", label: config.locked.label, val: r.raw.locked_minor, color: layerColor.locked },
                      { k: "use", label: config.use.label, val: r.raw.self_use_minor, color: layerColor.use },
                    ] as const
                  ).map((item) => (
                    <ChartTooltipRow
                      key={item.k}
                      label={item.label}
                      value={money(item.val)}
                      color={item.color}
                      swatch="dot"
                      dimmed={series.hoveredKey != null && series.hoveredKey !== "assets"}
                    />
                  ))}
                  <ChartTooltipRow
                    label="负债"
                    value={money(-r.raw.liabilities_minor)}
                    color={theme.negativeSafe}
                    swatch="dot"
                    valueClassName="text-negative"
                    dimmed={series.hoveredKey != null && series.hoveredKey !== "liab"}
                  />
                </ChartTooltipCard>
              );
            }}
          />
          {showAssets &&
            (["use", "locked", "equity", "fixed", "cash"] as const).map((k) => {
              const matched = highlightedClass != null && AREA_CLASS_KEY[k] === highlightedClass;
              const dimmedByClass = highlightedClass != null && !matched;
              const seriesOpacity = series.getOpacity("assets");
              return (
                <Area
                  key={k}
                  dataKey={k}
                  stackId="assets"
                  type="monotone"
                  stroke={layerColor[k]}
                  strokeWidth={matched ? 2.5 : 1.5}
                  strokeOpacity={(dimmedByClass ? 0.35 : theme.dark ? 0.92 : 0.78) * seriesOpacity}
                  fill={`url(#nw-area-${k})`}
                  fillOpacity={(matched ? 1 : dimmedByClass ? 0.35 : 0.9) * seriesOpacity}
                  isAnimationActive={false}
                />
              );
            })}
          {showLiab && (
            <Area
              dataKey="liab"
              stackId="liab"
              type="monotone"
              stroke={theme.negativeSafe}
              strokeWidth={1.75}
              strokeOpacity={series.getOpacity("liab")}
              fill="url(#nw-area-liab)"
              fillOpacity={series.getOpacity("liab")}
              isAnimationActive={false}
            />
          )}
          {showNw && (
            <Line
              dataKey="nw"
              type="monotone"
              stroke={theme.fg}
              strokeWidth={2.25}
              strokeOpacity={series.getOpacity("nw")}
              isAnimationActive={false}
              dot={(p: { cx?: number; cy?: number; index?: number; payload?: { flags: string[]; checkinIds: string[]; raw: NetWorthPoint } }) => {
                if (p.cx == null || p.cy == null) return <g key={p.index} />;
                const hasCheckin = (p.payload?.checkinIds?.length ?? 0) > 0;
                const hasFlags = (p.payload?.flags?.length ?? 0) > 0;
                const nwOp = series.getOpacity("nw");
                return (
                  <circle
                    key={p.index}
                    cx={p.cx}
                    cy={p.cy}
                    r={hasCheckin ? 5 : hasFlags ? 4.5 : p.index === drill.activeIndex ? 4 : 2.5}
                    fill={hasCheckin ? theme.accentSafe : hasFlags ? theme.surface : theme.fg}
                    fillOpacity={nwOp}
                    stroke={hasCheckin ? theme.surface : hasFlags ? theme.warningSafe : theme.fg}
                    strokeOpacity={nwOp}
                    strokeWidth={hasCheckin || hasFlags ? 2 : 1.5}
                  />
                );
              }}
            />
          )}
        </ComposedChart>
      </ChartContainer>

      {/* 盘点事件节点标记条：可直接点击查阅对应估值盘点明细与截图凭证 */}
      {renderCheckinMarkers(visiblePoints)}

      {drill.activePayload && (
        <ChartFocusBar
          label={drill.activePayload.time}
          value={drill.activePayload.value}
          index={drill.activeIndex}
          total={rows.length}
          onPrev={() => drill.setActiveIndex(Math.max(0, drill.activeIndex - 1))}
          onNext={() => drill.setActiveIndex(Math.min(rows.length - 1, drill.activeIndex + 1))}
          onInspect={() => drill.triggerAt(drill.activeIndex)}
        />
      )}

      {drill.sheetElement}

      {/* 含盘点事件点的凭证与详情抽屉 */}
      {checkinProofSheet}
    </div>
  );
}
