import { cn } from "@/lib/utils";

export type RingTone = "positive" | "warning" | "negative" | "neutral";
const TONE: Record<RingTone, string> = { positive: "var(--state-positive)", warning: "var(--state-warning)", negative: "var(--state-negative)", neutral: "var(--series-1)" };

export interface GoalProgressRingProps {
  /** 已完成 = 已付 + 已存，占资金需求的比例 0–1 */
  pct: number;
  /** 其中「已付」（已确认账目）的比例 0–1；画成更深的一段 */
  paidPct?: number;
  size?: number;
  stroke?: number;
  tone?: RingTone;
  /** 中心大字，默认百分比 */
  label?: string;
  /** 中心小字 */
  sublabel?: string;
  className?: string;
}

/** 环形进度：「已完成」实弧（已付更深 + 已存）与「还差」虚弧两段，还差的部分不是灰轨道而是可读的虚线。 */
export function GoalProgressRing({ pct, paidPct = 0, size = 96, stroke = 9, tone = "neutral", label, sublabel, className }: GoalProgressRingProps) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const done = Math.min(1, Math.max(0, pct));
  const paid = Math.min(done, Math.max(0, paidPct));
  const arc = (from: number, len: number) => ({ strokeDasharray: `${Math.max(0, len * c - 0.01)} ${c}`, strokeDashoffset: -from * c });
  return (
    <div className={cn("relative grid shrink-0 place-items-center", className)} style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="ys-goal-progress-ring -rotate-90" role="img" aria-label={`已完成 ${Math.round(done * 100)}%，还差 ${Math.round((1 - done) * 100)}%`}>
        {Array.from({ length: 10 }, (_, i) => (
          <path key={i} d={["M", size - stroke - 2, size / 2, "h", -Math.min(4, stroke / 2)].join(" ")}
            transform={"rotate(" + (36 * i) + " " + size / 2 + " " + size / 2 + ")"}
            stroke="currentColor" strokeOpacity={.52} strokeWidth={1.3} aria-hidden="true" />
        ))}
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--border)" strokeWidth={stroke} />
        {done < 1 && (
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--muted-foreground)" strokeOpacity={0.45} strokeWidth={1.5} strokeDasharray="3 4" style={{ strokeDashoffset: -done * c }} />
        )}
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={TONE[tone]} strokeWidth={stroke} strokeLinecap="butt" className="ys-svg-transition" filter="url(#ys-handdrawn-ink)" style={arc(paid, done - paid)} opacity={0.55} />
        {paid > 0 && <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={TONE[tone]} strokeWidth={stroke} className="ys-svg-transition" filter="url(#ys-handdrawn-ink)" style={arc(0, paid)} />}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center leading-tight">
        <span className="num text-base font-semibold">{label ?? `${Math.round(done * 100)}%`}</span>
        {sublabel && <span className="text-xs text-muted-foreground">{sublabel}</span>}
      </div>
    </div>
  );
}
