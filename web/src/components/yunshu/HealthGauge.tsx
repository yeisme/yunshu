import { CircleCheck, TriangleAlert, OctagonAlert, type LucideIcon } from "lucide-react";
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

/** 红黄绿阈值条 + 每个时点一个游标 + 下方「现在 / 买车后 / 买房后」三列推演（plan-v10 §6.2）。 */
export function HealthGauge({ title, formula, format, green, red, higherIsBetter = false, max, points, className }: HealthGaugeProps) {
  const pos = (v: number) => Math.min(100, Math.max(0, (v / max) * 100));
  const zones = higherIsBetter
    ? [{ from: 0, to: pos(red), tier: "red" as Tier }, { from: pos(red), to: pos(green), tier: "yellow" as Tier }, { from: pos(green), to: 100, tier: "green" as Tier }]
    : [{ from: 0, to: pos(green), tier: "green" as Tier }, { from: pos(green), to: pos(red), tier: "yellow" as Tier }, { from: pos(red), to: 100, tier: "red" as Tier }];
  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">{formula}</span>
      </div>
      <div className="relative pt-7 pb-4">
        <div className="flex h-2 overflow-hidden rounded-full">
          {zones.map((z) => (
            <span key={z.tier} style={{ width: `${z.to - z.from}%`, background: TIER[z.tier].color, opacity: 0.28 }} />
          ))}
        </div>
        {points.map((p, i) =>
          p.value == null ? null : (
            <span key={p.label} className={cn("absolute flex -translate-x-1/2 items-center", i === 1 ? "top-5 flex-col-reverse" : "top-0 flex-col")} style={{ left: `${pos(p.value)}%`, marginTop: i === 2 ? -12 : 0 }} title={`${p.label} ${format(p.value)}`}>
              <span className={cn("text-[10px] leading-none whitespace-nowrap", i === 0 ? "font-semibold text-foreground" : "text-muted-foreground", i === 1 && "mt-1")}>
                {i === 0 ? "现在" : p.label.replace("后", "")}
              </span>
              <span className={cn("w-[3px] rounded-full ring-2 ring-card", i === 2 ? "mt-0.5 h-[28px]" : i === 1 ? "h-4" : "mt-0.5 h-4")} style={{ background: i === 0 ? "var(--foreground)" : TIER[p.tier].color }} />
            </span>
          ),
        )}
        <div className="num mt-1.5 flex justify-between text-[10px] text-muted-foreground">
          <span>0</span>
          <span style={{ marginLeft: `${pos(higherIsBetter ? red : green) - 8}%` }}>{format(higherIsBetter ? red : green)}</span>
          <span>{format(higherIsBetter ? green : red)}</span>
          <span>≥{format(max)}</span>
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {points.map((p) => {
          const t = TIER[p.tier];
          return (
            <div key={p.label} className="rounded-lg border px-2.5 py-2">
              <div className="text-[11px] text-muted-foreground">
                {p.label}
                {p.date && <span className="num ml-1">{p.date.slice(0, 7)}</span>}
              </div>
              <div className="num text-base font-semibold">{p.value == null ? "—" : format(p.value)}</div>
              <div className={cn("flex items-center gap-1 text-[11px] font-medium", t.cls)}>
                <t.icon className="size-3.5" strokeWidth={1.5} />
                {t.text}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
