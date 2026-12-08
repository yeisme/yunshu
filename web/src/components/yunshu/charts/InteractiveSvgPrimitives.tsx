import { useId, useMemo, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ChartFloatingTooltip } from "./shared";

export interface SvgChartTooltipItem {
  label: string;
  value: string;
  color?: string;
}

export interface SvgChartTooltipProps {
  title: ReactNode;
  value?: ReactNode;
  subtitle?: ReactNode;
  items?: readonly SvgChartTooltipItem[];
  align?: "left" | "center" | "right";
  /** 当外层已由 ChartFloatingTooltip 提供 role="status" 时传 false，避免重复朗读。 */
  live?: boolean;
  className?: string;
}

export function SvgChartTooltip({
  title,
  value,
  subtitle,
  items,
  align = "center",
  live = true,
  className,
}: SvgChartTooltipProps) {
  return (
    <div
      role={live ? "status" : undefined}
      aria-live={live ? "polite" : undefined}
      className={cn(
        "pointer-events-none z-30 min-w-[164px] max-w-[280px] rounded-xl border border-border/80 bg-popover/95 px-2.5 py-2 text-xs text-popover-foreground shadow-lg backdrop-blur-md",
        align === "left" && "text-left",
        align === "center" && "text-left",
        align === "right" && "text-right",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-3 font-medium whitespace-nowrap text-foreground">
        <span className="min-w-0 truncate">{title}</span>
        {value != null ? <span className="num shrink-0 font-semibold">{value}</span> : null}
      </div>
      {subtitle != null ? (
        <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{subtitle}</div>
      ) : null}
      {items && items.length > 0 ? (
        <div className="mt-1 flex flex-col gap-0.5 border-t border-border/70 pt-1">
          {items.map((item, idx) => (
            <div key={`${item.label}-${idx}`} className="flex items-center justify-between gap-3 text-[11px] whitespace-nowrap">
              <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                {item.color ? (
                  <span
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-[2px]"
                    style={{ backgroundColor: item.color }}
                  />
                ) : null}
                <span className="truncate">{item.label}</span>
              </span>
              <span className="num shrink-0 font-medium text-foreground">{item.value}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

// ---- SvgSparkline ----

export interface SvgSparklineProps {
  values: readonly (number | null)[];
  labels?: readonly string[];
  color?: string;
  width?: number;
  height?: number;
  showZeroBaseline?: boolean;
  ariaLabel?: string;
  decorative?: boolean;
  formatValue?: (val: number) => string;
  onHoverIndex?: (index: number | null) => void;
  /** 仅用于测试/预设初始悬停索引，默认 null。 */
  initialHoverIndex?: number | null;
  className?: string;
}

export function SvgSparkline({
  values,
  labels,
  color = "var(--primary)",
  width = 128,
  height = 36,
  showZeroBaseline = false,
  ariaLabel = "趋势折线图",
  decorative = false,
  formatValue,
  onHoverIndex,
  initialHoverIndex = null,
  className,
}: SvgSparklineProps) {
  const gradId = useId();
  const [hoverIdx, setHoverIdx] = useState<number | null>(initialHoverIndex);

  const geometry = useMemo(() => {
    const padX = 4;
    const padY = 4;
    const innerW = Math.max(1, width - padX * 2);
    const innerH = Math.max(1, height - padY * 2);
    const valid = values.filter((v): v is number => v != null && Number.isFinite(v));
    if (valid.length === 0) {
      return {
        points: [] as { idx: number; x: number; y: number; value: number }[],
        linePath: "",
        areaPath: "",
        zeroY: null as number | null,
      };
    }

    const rawMin = Math.min(...valid, showZeroBaseline ? 0 : Infinity);
    const rawMax = Math.max(...valid, showZeroBaseline ? 0 : -Infinity);
    const min = Number.isFinite(rawMin) ? rawMin : 0;
    const max = Number.isFinite(rawMax) ? rawMax : 1;
    const span = max - min;

    const toY = (v: number) => {
      if (span <= 0) return padY + innerH / 2;
      return padY + innerH - ((v - min) / span) * innerH;
    };

    const count = values.length;
    const pts: { idx: number; x: number; y: number; value: number }[] = [];
    for (let i = 0; i < count; i++) {
      const v = values[i];
      if (v == null || !Number.isFinite(v)) continue;
      const x = count <= 1 ? padX + innerW / 2 : padX + (i / (count - 1)) * innerW;
      pts.push({ idx: i, x, y: toY(v), value: v });
    }

    let linePath = "";
    let areaPath = "";
    if (pts.length >= 2) {
      linePath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
      const baseY = showZeroBaseline && min <= 0 && max >= 0 ? toY(0) : padY + innerH;
      const first = pts[0]!;
      const last = pts[pts.length - 1]!;
      areaPath = `${linePath} L${last.x.toFixed(1)},${baseY.toFixed(1)} L${first.x.toFixed(1)},${baseY.toFixed(1)} Z`;
    }

    const zeroY = showZeroBaseline && min <= 0 && max >= 0 ? toY(0) : null;
    return { points: pts, linePath, areaPath, zeroY };
  }, [values, width, height, showZeroBaseline]);

  const activePoint =
    hoverIdx != null ? geometry.points.find((p) => p.idx === hoverIdx) ?? null : null;

  const setActive = (idx: number | null) => {
    setHoverIdx(idx);
    onHoverIndex?.(idx);
  };

  return (
    <div className={cn("relative inline-block min-w-0", className)}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto w-full overflow-visible"
        aria-hidden={decorative ? "true" : undefined}
        role={decorative ? undefined : "img"}
        aria-label={decorative ? undefined : ariaLabel}
        onMouseLeave={() => setActive(null)}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.24" />
            <stop offset="100%" stopColor={color} stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {geometry.zeroY != null ? (
          <line
            x1={2}
            x2={width - 2}
            y1={geometry.zeroY}
            y2={geometry.zeroY}
            stroke="var(--border)"
            strokeWidth={1}
            strokeDasharray="2 2"
          />
        ) : null}

        {geometry.areaPath ? <path d={geometry.areaPath} fill={`url(#${gradId})`} /> : null}
        {geometry.linePath ? (
          <path
            d={geometry.linePath}
            fill="none"
            stroke={color}
            strokeWidth={1.75}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : null}

        {geometry.points.length === 1 ? (
          <circle
            cx={geometry.points[0]!.x}
            cy={geometry.points[0]!.y}
            r={2.5}
            fill={color}
          />
        ) : null}

        {!decorative
          ? geometry.points.map((pt) => {
              const stepW = Math.max(8, width / Math.max(1, values.length));
              return (
                <rect
                  key={pt.idx}
                  x={Math.max(0, pt.x - stepW / 2)}
                  y={0}
                  width={stepW}
                  height={height}
                  fill="transparent"
                  onMouseEnter={() => setActive(pt.idx)}
                />
              );
            })
          : null}

        {activePoint ? (
          <circle
            cx={activePoint.x}
            cy={activePoint.y}
            r={3}
            fill={color}
            stroke="var(--card)"
            strokeWidth={1.5}
          />
        ) : null}
      </svg>

      {!decorative && activePoint ? (
        <ChartFloatingTooltip
          x={activePoint.x}
          containerWidth={width}
          aboveContainer
          edgePadding={0}
          data-testid="svg-sparkline-tooltip"
        >
          <SvgChartTooltip
            title={labels?.[activePoint.idx] ?? `第 ${activePoint.idx + 1} 期`}
            value={formatValue ? formatValue(activePoint.value) : String(activePoint.value)}
            live={false}
            className="min-w-[120px] px-2 py-1"
          />
        </ChartFloatingTooltip>
      ) : null}
    </div>
  );
}

// ---- SvgDonutChart ----

export interface SvgDonutSegment {
  id: string;
  label: string;
  value: number;
  color: string;
}

export interface SvgDonutChartProps {
  segments: readonly SvgDonutSegment[];
  size?: number;
  strokeWidth?: number;
  centerLabel?: ReactNode;
  centerSublabel?: ReactNode;
  ariaLabel: string;
  selectedId?: string | null;
  onSelectSegment?: (segment: SvgDonutSegment) => void;
  onHoverSegment?: (segment: SvgDonutSegment | null) => void;
  className?: string;
}

export function SvgDonutChart({
  segments,
  size = 112,
  strokeWidth = 12,
  centerLabel,
  centerSublabel,
  ariaLabel,
  selectedId,
  onSelectSegment,
  onHoverSegment,
  className,
}: SvgDonutChartProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const radius = Math.max(8, (size - strokeWidth) / 2);
  const circumference = 2 * Math.PI * radius;

  const arcs = useMemo(() => {
    const positive = segments.filter((s) => Number.isFinite(s.value) && s.value > 0);
    const total = positive.reduce((acc, s) => acc + s.value, 0);
    if (total <= 0) return { total: 0, items: [] as Array<SvgDonutSegment & { dash: number; offset: number; pct: number }> };
    let cursor = 0;
    const items = positive.map((seg) => {
      const ratio = seg.value / total;
      const dash = ratio * circumference;
      const item = {
        ...seg,
        dash,
        offset: -cursor,
        pct: Math.round(ratio * 100),
      };
      cursor += dash;
      return item;
    });
    return { total, items };
  }, [segments, circumference]);

  const activeSegment =
    arcs.items.find((s) => s.id === (hoveredId ?? selectedId)) ?? null;

  return (
    <div className={cn("relative inline-flex shrink-0 items-center justify-center", className)}>
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        className="-rotate-90"
        role="img"
        aria-label={ariaLabel}
        onMouseLeave={() => {
          setHoveredId(null);
          onHoverSegment?.(null);
        }}
      >
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--border)"
          strokeWidth={strokeWidth}
        />
        {arcs.items.map((seg) => {
          const isHighlighted = hoveredId === seg.id || selectedId === seg.id;
          const isDimmed = Boolean((hoveredId || selectedId) && !isHighlighted);
          return (
            <circle
              key={seg.id}
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke={seg.color}
              strokeWidth={isHighlighted ? strokeWidth + 2 : strokeWidth}
              strokeDasharray={`${Math.max(0.5, seg.dash)} ${circumference}`}
              strokeDashoffset={seg.offset}
              opacity={isDimmed ? 0.42 : 1}
              className={cn(
                "ys-svg-transition",
                onSelectSegment && "cursor-pointer",
              )}
              onMouseEnter={() => {
                setHoveredId(seg.id);
                onHoverSegment?.(seg);
              }}
              onClick={() => onSelectSegment?.(seg)}
            />
          );
        })}
      </svg>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center leading-tight">
        {activeSegment ? (
          <>
            <span className="num text-base font-semibold text-foreground">{activeSegment.pct}%</span>
            <span className="max-w-[68px] truncate text-[11px] text-muted-foreground">{activeSegment.label}</span>
          </>
        ) : (
          <>
            {centerLabel != null ? (
              <span className="num text-base font-semibold text-foreground">{centerLabel}</span>
            ) : null}
            {centerSublabel != null ? (
              <span className="text-[11px] text-muted-foreground">{centerSublabel}</span>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

// ---- SvgStackedRatioBar ----

export interface SvgStackedSegment {
  id: string;
  label: string;
  value: number;
  displayValue?: string;
  color: string;
}

export interface SvgStackedRatioBarProps {
  segments: readonly SvgStackedSegment[];
  height?: number;
  ariaLabel: string;
  selectedId?: string | null;
  onSelectSegment?: (segment: SvgStackedSegment) => void;
  showLegend?: boolean;
  /** 仅用于测试/预设初始悬停分段，默认 null。 */
  initialHoveredId?: string | null;
  className?: string;
}

export function SvgStackedRatioBar({
  segments,
  height = 12,
  ariaLabel,
  selectedId,
  onSelectSegment,
  showLegend = true,
  initialHoveredId = null,
  className,
}: SvgStackedRatioBarProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(initialHoveredId);

  const computed = useMemo(() => {
    const positive = segments.filter((s) => Number.isFinite(s.value) && s.value > 0);
    const total = positive.reduce((acc, s) => acc + s.value, 0);
    if (total <= 0) return { total: 0, items: [] as Array<SvgStackedSegment & { xPct: number; wPct: number; pct: number }> };
    let xPct = 0;
    const items = positive.map((seg) => {
      const ratio = seg.value / total;
      const wPct = ratio * 100;
      const item = {
        ...seg,
        xPct,
        wPct,
        pct: Math.round(ratio * 100),
      };
      xPct += wPct;
      return item;
    });
    return { total, items };
  }, [segments]);

  const hovered = hoveredId != null ? computed.items.find((s) => s.id === hoveredId) ?? null : null;

  return (
    <div className={cn("min-w-0 space-y-2", className)}>
      <div className="relative">
        {hovered ? (
          <ChartFloatingTooltip
            xPct={hovered.xPct + hovered.wPct / 2}
            aboveContainer
            edgePadding={0}
            data-testid="stacked-ratio-bar-tooltip"
          >
            <SvgChartTooltip
              title={
                <span className="flex min-w-0 items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-[2px]"
                    style={{ backgroundColor: hovered.color }}
                  />
                  <span className="truncate">{hovered.label}</span>
                </span>
              }
              value={`${hovered.pct}%`}
              subtitle={hovered.displayValue}
              live={false}
            />
          </ChartFloatingTooltip>
        ) : null}

        <svg
          viewBox={`0 0 100 ${height}`}
          preserveAspectRatio="none"
          className="block w-full overflow-hidden rounded-full bg-muted"
          style={{ height }}
          role="img"
          aria-label={ariaLabel}
          onMouseLeave={() => setHoveredId(null)}
        >
          {computed.items.length === 0 ? (
            <rect x={0} y={0} width={100} height={height} fill="var(--border)" />
          ) : (
            computed.items.map((seg) => {
              const isSelected = selectedId === seg.id || hoveredId === seg.id;
              const isDimmed = Boolean((selectedId || hoveredId) && !isSelected);
              return (
                <rect
                  key={seg.id}
                  x={seg.xPct}
                  y={0}
                  width={Math.max(0.4, seg.wPct)}
                  height={height}
                  fill={seg.color}
                  opacity={isDimmed ? 0.42 : 1}
                  className={cn("ys-svg-transition", onSelectSegment && "cursor-pointer")}
                  onMouseEnter={() => setHoveredId(seg.id)}
                  onClick={() => onSelectSegment?.(seg)}
                />
              );
            })
          )}
        </svg>
      </div>

      {showLegend && computed.items.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {computed.items.map((seg) => {
            const activePill = selectedId === seg.id;
            if (onSelectSegment) {
              return (
                <button
                  key={seg.id}
                  type="button"
                  aria-pressed={activePill}
                  onClick={() => onSelectSegment(seg)}
                  onMouseEnter={() => setHoveredId(seg.id)}
                  onMouseLeave={() => setHoveredId((cur) => (cur === seg.id ? null : cur))}
                  onFocus={() => setHoveredId(seg.id)}
                  onBlur={() => setHoveredId((cur) => (cur === seg.id ? null : cur))}
                  className={cn(
                    "inline-flex min-h-6 max-md:min-h-9 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    activePill
                      ? "border-primary/40 bg-info-bg font-medium text-info-text"
                      : "border-border bg-card text-muted-foreground hover:text-foreground",
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: seg.color }}
                  />
                  <span className="truncate">{seg.label}</span>
                  <span className="num font-medium text-foreground">{seg.pct}%</span>
                </button>
              );
            }
            return (
              <span
                key={seg.id}
                onMouseEnter={() => setHoveredId(seg.id)}
                onMouseLeave={() => setHoveredId((cur) => (cur === seg.id ? null : cur))}
                className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground"
              >
                <span
                  aria-hidden="true"
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: seg.color }}
                />
                <span>{seg.label}</span>
                <span className="num font-medium text-foreground">{seg.pct}%</span>
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

// ---- SvgPaceCurve ----

export interface SvgPaceCurveProps {
  targetMinor: number;
  savedMinor: number;
  requiredMonthlyMinor: number;
  simulatedMonthlyMinor: number;
  monthsRemaining: number;
  deadlineLabel?: string;
  formatAmount?: (minor: number) => string;
  ariaLabel?: string;
  /** 仅用于测试/预设初始悬停步进，默认 null。 */
  initialHoverStep?: number | null;
  className?: string;
}

export function SvgPaceCurve({
  targetMinor,
  savedMinor,
  requiredMonthlyMinor,
  simulatedMonthlyMinor,
  monthsRemaining,
  deadlineLabel = "目标日",
  formatAmount,
  ariaLabel = "储蓄节奏对比轨迹",
  initialHoverStep = null,
  className,
}: SvgPaceCurveProps) {
  const simAreaId = useId();
  const [hoverStep, setHoverStep] = useState<number | null>(initialHoverStep);

  const width = 260;
  const height = 88;
  const padL = 8;
  const padR = 8;
  const padT = 12;
  const padB = 18;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const valid =
    Number.isFinite(targetMinor) &&
    targetMinor > 0 &&
    Number.isFinite(monthsRemaining) &&
    monthsRemaining > 0;

  const chart = useMemo(() => {
    if (!valid) return null;
    const steps = Math.max(2, Math.min(24, Math.ceil(monthsRemaining)));
    const safeSaved = Math.max(0, Number.isFinite(savedMinor) ? savedMinor : 0);
    const reqMonthly = Math.max(0, Number.isFinite(requiredMonthlyMinor) ? requiredMonthlyMinor : 0);
    const simMonthly = Math.max(0, Number.isFinite(simulatedMonthlyMinor) ? simulatedMonthlyMinor : 0);

    const points: Array<{ step: number; month: number; reqVal: number; simVal: number }> = [];
    let maxVal = targetMinor;
    for (let i = 0; i <= steps; i++) {
      const m = (i / steps) * monthsRemaining;
      const reqVal = Math.min(targetMinor * 1.15, safeSaved + reqMonthly * m);
      const simVal = Math.min(targetMinor * 1.15, safeSaved + simMonthly * m);
      maxVal = Math.max(maxVal, reqVal, simVal);
      points.push({ step: i, month: m, reqVal, simVal });
    }
    const ySpan = Math.max(1, maxVal);
    const toX = (step: number) => padL + (step / steps) * plotW;
    const toY = (val: number) => padT + plotH - (Math.max(0, val) / ySpan) * plotH;

    const reqPath = points
      .map((p, i) => `${i === 0 ? "M" : "L"}${toX(p.step).toFixed(1)},${toY(p.reqVal).toFixed(1)}`)
      .join(" ");
    const simPath = points
      .map((p, i) => `${i === 0 ? "M" : "L"}${toX(p.step).toFixed(1)},${toY(p.simVal).toFixed(1)}`)
      .join(" ");
    const last = points[points.length - 1]!;
    const first = points[0]!;
    const simAreaPath = `${simPath} L${toX(last.step).toFixed(1)},${(padT + plotH).toFixed(1)} L${toX(first.step).toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

    return {
      steps,
      points,
      toX,
      toY,
      targetY: toY(targetMinor),
      deadlineX: toX(steps),
      reqPath,
      simPath,
      simAreaPath,
    };
  }, [valid, targetMinor, savedMinor, requiredMonthlyMinor, simulatedMonthlyMinor, monthsRemaining, plotW, plotH]);

  if (!chart) {
    return (
      <div className={cn("rounded-lg border border-dashed border-border px-3 py-2 text-[11px] text-muted-foreground", className)}>
        <svg
          viewBox={`0 0 ${width} 42`}
          className="block h-9 w-full"
          role="img"
          aria-label={ariaLabel}
        >
          <line
            x1={padL}
            x2={width - padR}
            y1={21}
            y2={21}
            stroke="var(--border)"
            strokeWidth={1.5}
            strokeDasharray="3 3"
          />
        </svg>
        <p className="mt-1 text-center">暂无足够目标金额或剩余期限以绘制节奏曲线</p>
      </div>
    );
  }

  const activePoint = hoverStep != null ? chart.points[hoverStep] ?? null : null;
  const fmt = formatAmount ?? ((v: number) => `¥${Math.round(v / 100).toLocaleString("zh-CN")}`);

  return (
    <div className={cn("min-w-0 space-y-1", className)}>
      <div className="relative">
        {activePoint ? (
          <ChartFloatingTooltip
            x={chart.toX(activePoint.step)}
            y={chart.toY(activePoint.simVal)}
            containerWidth={width}
            containerHeight={height}
            aboveContainer
            edgePadding={0}
            data-testid="svg-pace-curve-tooltip"
          >
            <SvgChartTooltip
              title={`第 ${Math.round(activePoint.month)} 月`}
              items={[
                { label: "模拟速度", value: fmt(Math.round(activePoint.simVal)), color: "var(--primary)" },
                { label: "按需轨迹", value: fmt(Math.round(activePoint.reqVal)), color: "var(--muted-foreground)" },
              ]}
              live={false}
            />
          </ChartFloatingTooltip>
        ) : null}

        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="block h-auto w-full overflow-visible"
          role="img"
          aria-label={ariaLabel}
          onMouseLeave={() => setHoverStep(null)}
        >
        <defs>
          <linearGradient id={simAreaId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.22" />
            <stop offset="100%" stopColor="var(--primary)" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Target amount horizontal line */}
        <line
          x1={padL}
          x2={width - padR}
          y1={chart.targetY}
          y2={chart.targetY}
          stroke="var(--state-positive)"
          strokeWidth={1}
          strokeDasharray="3 3"
          opacity={0.75}
        />

        {/* Deadline vertical marker */}
        <line
          x1={chart.deadlineX}
          x2={chart.deadlineX}
          y1={padT}
          y2={padT + plotH}
          stroke="var(--border)"
          strokeWidth={1}
        />

        {/* Simulated area & required dashed curve */}
        <path d={chart.simAreaPath} fill={`url(#${simAreaId})`} />
        <path
          d={chart.reqPath}
          fill="none"
          stroke="var(--muted-foreground)"
          strokeWidth={1.5}
          strokeDasharray="4 3"
        />
        <path
          d={chart.simPath}
          fill="none"
          stroke="var(--primary)"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {activePoint ? (
          <>
            <line
              x1={chart.toX(activePoint.step)}
              x2={chart.toX(activePoint.step)}
              y1={padT}
              y2={padT + plotH}
              stroke="var(--primary)"
              strokeOpacity={0.45}
              strokeWidth={1}
            />
            <circle
              cx={chart.toX(activePoint.step)}
              cy={chart.toY(activePoint.simVal)}
              r={3}
              fill="var(--primary)"
              stroke="var(--card)"
              strokeWidth={1.5}
            />
          </>
        ) : null}

        {/* Axis footer labels inside SVG */}
        <text x={padL} y={height - 3} fontSize="10" fill="var(--muted-foreground)">
          当前
        </text>
        <text x={width - padR} y={height - 3} fontSize="10" fill="var(--muted-foreground)" textAnchor="end">
          {deadlineLabel}
        </text>

        {/* Hover strips */}
        {chart.points.map((pt) => {
          const sliceW = plotW / Math.max(1, chart.points.length - 1);
          return (
            <rect
              key={pt.step}
              x={Math.max(padL, chart.toX(pt.step) - sliceW / 2)}
              y={padT}
              width={sliceW}
              height={plotH}
              fill="transparent"
              onMouseEnter={() => setHoverStep(pt.step)}
            />
          );
        })}
        </svg>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1">
            <span aria-hidden="true" className="inline-block h-0.5 w-3 bg-primary" />
            <span>模拟速度</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span aria-hidden="true" className="inline-block h-0.5 w-3 border-t border-dashed border-muted-foreground" />
            <span>按需轨迹</span>
          </span>
        </span>
      </div>
    </div>
  );
}
