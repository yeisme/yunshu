import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * 稀疏数据的五种状态（aggregation §4–§6 / refs/02 诚实规则）：
 *   observed 有数据 → 实心；open 进行中 → 实心浅色 + 虚线顶；no_record 已覆盖但没花钱 → 断线短横；
 *   future 还没到 → 虚框；gap 来源没覆盖（unavailable / missing_coverage）→ 缺口斜线。
 * 不补 0、不连假趋势：只有 observed/open 有柱高。
 */
export type SparseState = "observed" | "open" | "no_record" | "future" | "gap";

export interface SparsePoint {
  key: string;
  /** x 轴文字 */
  label: string;
  state: SparseState;
  value: number | null;
  /** hover 说明（日期范围、笔数） */
  note?: string;
  /** 强调（当前月/本周） */
  highlight?: boolean;
}

export interface SparseChartProps {
  points: SparsePoint[];
  /** 图形区高度 px */
  height?: number;
  format: (v: number) => string;
  /** 每根柱分到的宽度放不下 format 的标签时改用它（如 ¥1.16万）；悬停提示始终用 format（到分） */
  compactFormat?: (v: number) => string;
  /** 柱顶数值：全部 / 只标最大 / 不标 */
  valueLabels?: "all" | "max" | "none";
  /** 占比基数：给了就在数值下标「占 xx%」（≥50% 才标，避免刷屏） */
  shareBase?: number;
  ariaLabel: string;
  legend?: boolean;
  className?: string;
}

const STATE_TEXT: Record<SparseState, string> = { observed: "有数据", open: "进行中", no_record: "无记录", future: "未到", gap: "无数据（来源未覆盖）" };

export function SparseChart({ points, height = 160, format, compactFormat, valueLabels = "all", shareBase, ariaLabel, legend = true, className }: SparseChartProps) {
  const max = Math.max(1, ...points.map((p) => (p.state === "observed" || p.state === "open" ? (p.value ?? 0) : 0)));
  const maxKey = points.reduce<string | null>((k, p) => ((p.state === "observed" || p.state === "open") && (p.value ?? 0) === max ? p.key : k), null);
  const shown = (p: SparsePoint) => (p.state === "observed" || p.state === "open") && p.value != null && (valueLabels === "all" || (valueLabels === "max" && p.key === maxKey));
  // 量一下每根柱分到多宽：11px 数字约 6.4px/字，放不下就换紧凑标签，避免相邻标签压在一起
  const gridRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = gridRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => setWidth(entries[0]?.contentRect.width ?? 0));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const slot = width / Math.max(1, points.length) - 8;
  const longest = Math.max(0, ...points.filter(shown).map((p) => format(p.value ?? 0).length));
  const label = compactFormat && width > 0 && longest * 6.4 > slot ? compactFormat : format;
  return (
    <figure className={cn("m-0", className)} aria-label={ariaLabel}>
      <div ref={gridRef} className="grid items-end gap-2 border-b border-border" style={{ height, gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))` }}>
        {points.map((p) => {
          const h = p.value != null && (p.state === "observed" || p.state === "open") ? Math.max(3, (p.value / max) * 78) : 0;
          const showValue = shown(p);
          const share = shareBase && p.value != null && p.value / shareBase >= 0.5 ? Math.round((p.value / shareBase) * 1000) / 10 : null;
          return (
            <div
              key={p.key}
              tabIndex={0}
              className="group relative flex h-full min-w-0 flex-col items-center justify-end outline-none"
              title={`${p.label} · ${STATE_TEXT[p.state]}${p.value != null ? ` · ${format(p.value)}` : ""}${p.note ? ` · ${p.note}` : ""}`}
              aria-label={`${p.label}：${STATE_TEXT[p.state]}${p.value != null ? ` ${format(p.value)}` : ""}`}
            >
              <span className="mb-1 flex flex-col items-center text-[11px] leading-tight whitespace-nowrap">
                {showValue && <span className="num font-medium">{label(p.value ?? 0)}</span>}
                {share != null && <span className="num text-muted-foreground">{share}%</span>}
                {p.state === "no_record" && <span className="text-muted-foreground">无记录</span>}
                {p.state === "future" && <span className="text-muted-foreground">未到</span>}
              </span>
              {p.state === "observed" && (
                <span className={cn("block w-full max-w-11 rounded-t-[3px] transition-opacity group-hover:opacity-80", p.highlight ? "bg-[var(--series-accent)]" : "bg-[var(--series-1)]")} style={{ height: `${h}%` }} />
              )}
              {p.state === "open" && (
                <span className="block w-full max-w-11 rounded-t-[3px] border-2 border-b-0 border-dashed border-[var(--series-accent)] bg-[color-mix(in_oklab,var(--series-accent)_22%,transparent)]" style={{ height: `${h}%` }} />
              )}
              {p.state === "no_record" && (
                <span className="flex h-[3px] w-full max-w-11 items-center justify-between" aria-hidden>
                  <i className="block h-full w-[38%] rounded-full bg-muted-foreground/45" />
                  <i className="block h-full w-[38%] rounded-full bg-muted-foreground/45" />
                </span>
              )}
              {p.state === "future" && <span className="block h-[16%] w-full max-w-11 rounded-t-[3px] border border-b-0 border-dashed border-muted-foreground/60" aria-hidden />}
              {p.state === "gap" && (
                <span className="hatch flex h-[78%] w-full max-w-11 items-center justify-center rounded-t-[3px] border border-b-0 border-dashed border-muted-foreground/40" aria-hidden>
                  <span className="rounded bg-background/90 px-0.5 text-[10px] text-muted-foreground [writing-mode:vertical-rl]">无数据</span>
                </span>
              )}
            </div>
          );
        })}
      </div>
      <div className="mt-1.5 grid gap-2 text-center text-[11px] text-muted-foreground" style={{ gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))` }}>
        {points.map((p) => (
          <span key={p.key} className={cn("num truncate", p.highlight && "font-medium text-foreground")}>
            {p.label}
          </span>
        ))}
      </div>
      {legend && (
        <figcaption className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <LegendKey cls="bg-[var(--series-1)]">有数据</LegendKey>
          <LegendKey cls="border-2 border-dashed border-[var(--series-accent)]">进行中</LegendKey>
          <LegendKey cls="h-[3px] bg-muted-foreground/45">无记录</LegendKey>
          <LegendKey cls="border border-dashed border-muted-foreground/60">未到</LegendKey>
          <LegendKey cls="hatch border border-dashed border-muted-foreground/40">缺口</LegendKey>
        </figcaption>
      )}
    </figure>
  );
}

function LegendKey({ cls, children }: { cls: string; children: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <i className={cn("inline-block h-2.5 w-3 rounded-[2px]", cls)} aria-hidden />
      {children}
    </span>
  );
}

export interface SparseBarProps {
  /** Recharts 传给 <Bar shape> 的单柱参数（x / y / width / height / background / payload） */
  bar: unknown;
  /** 图表 <defs> 里斜线 pattern 的 id */
  hatchId: string;
  colors: { solid: string; accent: string; muted: string };
  /** 轴封顶时，超出的柱画断口并标实际金额（refs/02「断口」）；需要 payload.amount */
  overflow?: { surface: string; fg: string; format: (v: number) => string };
}

/**
 * 同一套稀疏语法给 Recharts 用：<Bar background shape={(bar) => <SparseBar bar={bar} … />}>。
 * 需要 <Bar background> 提供整条带的尺寸；payload.state 取 SparseState。
 */
export function SparseBar({ bar, hatchId, colors, overflow }: SparseBarProps) {
  const p = bar as {
    x: number; y: number; width: number; height: number;
    background?: { y: number; height: number };
    payload: { state: SparseState; highlight?: boolean; amount?: number };
  };
  const bandTop = p.background?.y ?? p.y;
  const bandH = p.background?.height ?? p.height;
  const base = bandTop + bandH;
  const w = Math.max(2, p.width);
  switch (p.payload.state) {
    case "observed": {
      const fill = p.payload.highlight ? colors.accent : colors.solid;
      if (overflow && p.y < bandTop - 0.5) {
        const top = bandTop + 2;
        return (
          <g>
            <rect x={p.x} y={top} width={w} height={base - top} rx={2} fill={fill} />
            <polygon points={`${p.x - 2},${top + 12} ${p.x + w + 2},${top + 7} ${p.x + w + 2},${top + 11} ${p.x - 2},${top + 16}`} fill={overflow.surface} />
            <text x={p.x + w + 4} y={top + 6} fontSize={11} fontWeight={600} fill={overflow.fg} className="num">
              {overflow.format(p.payload.amount ?? 0)}
            </text>
          </g>
        );
      }
      return <rect x={p.x} y={p.y} width={w} height={Math.max(2, p.height)} rx={2} fill={fill} />;
    }
    case "open":
      return <rect x={p.x} y={p.y} width={w} height={Math.max(2, p.height)} rx={2} fill={colors.accent} fillOpacity={0.25} stroke={colors.accent} strokeDasharray="3 2" />;
    case "no_record":
      return (
        <g>
          <rect x={p.x} y={base - 2} width={w * 0.38} height={2} rx={1} fill={colors.muted} opacity={0.6} />
          <rect x={p.x + w * 0.62} y={base - 2} width={w * 0.38} height={2} rx={1} fill={colors.muted} opacity={0.6} />
        </g>
      );
    case "future":
      return <rect x={p.x + 0.5} y={base - bandH * 0.12} width={w - 1} height={bandH * 0.12} rx={2} fill="none" stroke={colors.muted} strokeDasharray="3 2" opacity={0.8} />;
    case "gap":
      return <rect x={p.x} y={bandTop + bandH * 0.15} width={w} height={bandH * 0.85} rx={2} fill={`url(#${hatchId})`} stroke={colors.muted} strokeOpacity={0.35} strokeDasharray="3 2" />;
  }
}
