import { Fragment } from "react";
import { CircleCheck, TriangleAlert } from "@/lib/ink-icons";
import { OctagonAlert, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export type Tier = "green" | "yellow" | "red";
const TIER: Record<Tier, { text: string; cls: string; icon: LucideIcon; color: string }> = {
  green: { text: "健康", cls: "text-positive", icon: CircleCheck, color: "var(--state-positive)" },
  yellow: { text: "注意", cls: "text-warning", icon: TriangleAlert, color: "var(--state-warning)" },
  red: { text: "危险", cls: "text-negative", icon: OctagonAlert, color: "var(--state-negative)" },
};

export interface GaugePoint {
  /** 现在 / 买车后 / 买房后 */
  label: string;
  /** 时点（YYYY-MM-DD） */
  date?: string;
  value: number | null;
  tier: Tier;
}

export interface HealthGaugeProps {
  title: string;
  /** 公式一句话 */
  formula: string;
  format: (v: number) => string;
  /** 绿/黄分界与黄/红分界；higherIsBetter=true 时方向反过来 */
  green: number;
  red: number;
  higherIsBetter?: boolean;
  /** 刻度上限（超出的值钉在最右并标 ≥） */
  max: number;
  points: GaugePoint[];
  className?: string;
}

/** 标签横向推开到至少相隔 min%（保持左右顺序、整体居中于原簇）；游标本身留在真实位置，用引线连到标签。 */
function spreadLabels(xs: number[], min: number): number[] {
  const out = [...xs];
  for (let it = 0; it < 30; it++) {
    let moved = false;
    for (let k = 1; k < out.length; k++) {
      const gap = (out[k] ?? 0) - (out[k - 1] ?? 0);
      if (gap < min - 1e-6) {
        const d = (min - gap) / 2;
        out[k - 1] = (out[k - 1] ?? 0) - d;
        out[k] = (out[k] ?? 0) + d;
        moved = true;
      }
    }
    if (!moved) break;
  }
  return out;
}

/** 计算健康指标阈值刻度定位：中间刻度按真实 value/max 居中，窄屏过近时自动错行防碰撞。 */
export function computeGaugeTickLayout(midPos: number, highPos: number) {
  return {
    midPos,
    highPos,
    staggerHighOnNarrow: highPos - midPos < 18,
  };
}

/** 红黄绿阈值条 + 每个时点一个游标 + 下方「现在 / 买车后 / 买房后」三列推演（plan-v10 §6.2）。 */
export function HealthGauge({ title, formula, format, green, red, higherIsBetter = false, max, points, className }: HealthGaugeProps) {
  const pos = (v: number) => Math.round(Math.min(100, Math.max(0, (v / max) * 100)) * 100) / 100;
  const zones = higherIsBetter
    ? [{ from: 0, to: pos(red), tier: "red" as Tier }, { from: pos(red), to: pos(green), tier: "yellow" as Tier }, { from: pos(green), to: 100, tier: "green" as Tier }]
    : [{ from: 0, to: pos(green), tier: "green" as Tier }, { from: pos(green), to: pos(red), tier: "yellow" as Tier }, { from: pos(red), to: 100, tier: "red" as Tier }];
  const marks = points
    .flatMap((p, i) => (p.value == null ? [] : [{ key: p.label, label: p.label, i, value: p.value, tier: p.tier, x: pos(p.value) }]))
    .sort((a, b) => a.x - b.x);
  const labelX = spreadLabels(marks.map((m) => m.x), 9);
  const midThreshold = higherIsBetter ? red : green;
  const highThreshold = higherIsBetter ? green : red;
  const midPos = pos(midThreshold);
  const highPos = pos(highThreshold);
  const tickLayout = computeGaugeTickLayout(midPos, highPos);
  const isSingleScenario = points.length === 1;
  const singlePoint = isSingleScenario ? points[0] : null;
  const singleTier = singlePoint ? TIER[singlePoint.tier] : null;
  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        <span className="text-xs text-muted-foreground">{formula}</span>
      </div>
      <div className="relative pt-8 pb-2" aria-hidden="true">
        <div className="flex h-2 overflow-hidden rounded-full">
          {zones.map((z) => (
            <span key={z.tier} style={{ width: `${z.to - z.from}%`, background: TIER[z.tier].color, opacity: 0.28 }} />
          ))}
        </div>
        {/* 引线：标签（被推开后的位置）→ 游标（真实位置）。端点文字向内对齐，游标线仍精准指零点或上限。 */}
        <svg aria-hidden="true" focusable="false" className="pointer-events-none absolute inset-x-0 top-0 h-8 w-full overflow-visible" viewBox="0 0 100 32" preserveAspectRatio="none">
          {marks.map((m, k) => {
            const rawX = labelX[k] ?? m.x;
            const anchorX = rawX <= 6 ? Math.max(m.x, 1.5) : rawX >= 94 ? Math.min(m.x, 98.5) : rawX;
            return (
              <line key={m.key} x1={anchorX} y1={15} x2={m.x} y2={28} stroke="currentColor" strokeWidth={1} vectorEffect="non-scaling-stroke" className="text-muted-foreground/60" />
            );
          })}
        </svg>
        {marks.map((m, k) => {
          const rawX = labelX[k] ?? m.x;
          const alignLeft = rawX <= 6;
          const alignRight = !alignLeft && rawX >= 94;
          const labelStyle = alignLeft
            ? { left: "0%" }
            : alignRight
              ? { right: "0%" }
              : { left: `${rawX}%` };
          return (
            <Fragment key={m.key}>
              <span
                data-gauge-mark-label={m.key}
                data-gauge-mark-align={alignLeft ? "start" : alignRight ? "end" : "center"}
                className={cn(
                  "absolute top-0 text-xs leading-none whitespace-nowrap",
                  !alignLeft && !alignRight && "-translate-x-1/2",
                  m.i === 0 ? "font-semibold text-foreground" : "text-muted-foreground",
                )}
                style={labelStyle}
              >
                {m.i === 0 ? "现在" : m.label.replace("后", "")}
              </span>
              <span
                data-gauge-mark-pin={m.key}
                className="absolute top-7 h-4 w-[3px] -translate-x-1/2 rounded-full ring-2 ring-card"
                style={{ left: `${m.x}%`, background: m.i === 0 ? "var(--foreground)" : TIER[m.tier].color }}
                title={`${m.label} ${format(m.value)}`}
              />
            </Fragment>
          );
        })}
        <div
          data-testid="health-gauge-ticks"
          className={cn(
            "num relative mt-1.5 h-4 text-xs leading-4 text-muted-foreground",
            tickLayout.staggerHighOnNarrow && "max-sm:h-8",
          )}
        >
          <span data-gauge-tick="min" className="absolute top-0 left-0 whitespace-nowrap">0</span>
          <span
            data-gauge-tick="mid"
            style={{ left: `${midPos}%` }}
            className="absolute top-0 -translate-x-1/2 whitespace-nowrap"
          >
            {format(midThreshold)}
          </span>
          <span
            data-gauge-tick="high"
            style={{ left: `${highPos}%` }}
            className={cn(
              "absolute top-0 -translate-x-1/2 whitespace-nowrap",
              tickLayout.staggerHighOnNarrow && "max-sm:top-4",
            )}
          >
            {format(highThreshold)}
          </span>
          <span data-gauge-tick="max" className="absolute top-0 right-0 whitespace-nowrap">≥{format(max)}</span>
        </div>
      </div>
      {singlePoint && singleTier ? (
        <div
          data-testid="health-gauge-single-row"
          className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-t border-border-hairline pt-2"
        >
          <div className="flex items-baseline gap-2.5">
            <span className="num text-base font-semibold text-foreground">
              {singlePoint.value == null ? "—" : format(singlePoint.value)}
            </span>
            <span className={cn("inline-flex items-center gap-1 text-xs font-medium", singleTier.cls)}>
              <singleTier.icon className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
              {singleTier.text}
            </span>
          </div>
          {singlePoint.date && (
            <span className="num text-xs text-muted-foreground">{singlePoint.date.slice(0, 7)}</span>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-3 gap-2" data-testid="health-gauge-multi-grid">
          {points.map((p) => {
            const t = TIER[p.tier];
            return (
              <div key={p.label} className="rounded-lg bg-muted px-3 py-2">
                {/* 窄屏（< md）：标签与时点各占一行并固定两行高，三格数值对齐；时点整体不折（原先会在「2028-」处断行） */}
                <div className="text-xs text-muted-foreground max-md:flex max-md:min-h-8 max-md:flex-col">
                  {p.label}
                  {p.date && <span className="num ml-1 max-md:ml-0 max-md:whitespace-nowrap">{p.date.slice(0, 7)}</span>}
                </div>
                <div className="num text-base font-semibold">{p.value == null ? "—" : format(p.value)}</div>
                <div className={cn("flex items-center gap-1 text-xs font-medium", t.cls)}>
                  <t.icon className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
                  {t.text}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
