import { useEffect, useId, useMemo, type CSSProperties, type ReactNode } from "react";
import { clamp01, EXTENDED_SPRINGS } from "@/lib/motion/physics";
import { useMotionMode, useSpringValue } from "@/lib/motion/use-motion";
import { cn } from "@/lib/utils";

/* ---------------- 1. AnimatedCheckmark ---------------- */

export interface AnimatedCheckmarkProps {
  size?: number;
  played?: boolean;
  tone?: "positive" | "primary";
  className?: string;
  "aria-label"?: string;
}

/** SVG 路径描边打钩动效（支持 reduced-motion 直接落定）。 */
export function AnimatedCheckmark({
  size = 24,
  played = true,
  tone = "positive",
  className,
  "aria-label": ariaLabel = "已完成",
}: AnimatedCheckmarkProps) {
  const mode = useMotionMode();
  const colorVar = tone === "positive" ? "var(--state-positive)" : "var(--primary)";
  const animate = played && mode !== "reduced";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      role="img"
      aria-label={ariaLabel}
      className={cn("shrink-0", animate && "ys-check-pop", className)}
      style={{ color: colorVar }}
    >
      <circle
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeOpacity="0.24"
      />
      <path
        d="M7.5 12.3L10.6 15.4L16.8 8.8"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={animate ? "ys-svg-draw-check" : undefined}
      />
    </svg>
  );
}

/* ---------------- 2. AnimatedCrossMark ---------------- */

export interface AnimatedCrossMarkProps {
  size?: number;
  played?: boolean;
  className?: string;
  "aria-label"?: string;
}

/** SVG 双笔画叉号错误/拒绝动效。 */
export function AnimatedCrossMark({
  size = 24,
  played = true,
  className,
  "aria-label": ariaLabel = "失败",
}: AnimatedCrossMarkProps) {
  const mode = useMotionMode();
  const animate = played && mode !== "reduced";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      role="img"
      aria-label={ariaLabel}
      className={cn("shrink-0", className)}
      style={{ color: "var(--state-negative)" }}
    >
      <circle
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeOpacity="0.24"
      />
      <path
        d="M8.5 8.5L15.5 15.5"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        className={animate ? "ys-svg-draw-cross-1" : undefined}
      />
      <path
        d="M15.5 8.5L8.5 15.5"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        className={animate ? "ys-svg-draw-cross-2" : undefined}
      />
    </svg>
  );
}

/* ---------------- 3. MorphingStatusDot ---------------- */

export type StatusDotState = "idle" | "syncing" | "ok" | "warn" | "error";

export interface MorphingStatusDotProps {
  status: StatusDotState;
  size?: number;
  label?: string;
  className?: string;
}

const DOT_TONE: Record<StatusDotState, string> = {
  idle: "var(--state-neutral)",
  syncing: "var(--primary)",
  ok: "var(--state-positive)",
  warn: "var(--state-warning)",
  error: "var(--state-negative)",
};

/** 形态与色相平滑过渡的状态圆点（syncing 时带轻柔脉冲环）。 */
export function MorphingStatusDot({
  status,
  size = 8,
  label,
  className,
}: MorphingStatusDotProps) {
  const mode = useMotionMode();
  const color = DOT_TONE[status];

  return (
    <span
      role="status"
      aria-label={label ?? status}
      data-status={status}
      className={cn("relative inline-flex items-center justify-center", className)}
      style={{ width: size, height: size }}
    >
      {status === "syncing" && mode !== "reduced" && (
        <span
          aria-hidden="true"
          className="ys-dot-ping absolute inset-0 rounded-full"
          style={{ backgroundColor: color }}
        />
      )}
      <span
        aria-hidden="true"
        className="h-full w-full rounded-full transition-[background-color,transform] duration-300"
        style={{
          backgroundColor: color,
          transform: status === "syncing" ? "scale(1.08)" : "scale(1)",
        }}
      />
    </span>
  );
}

/* ---------------- 4. AnimatedProgressRing ---------------- */

export interface AnimatedProgressRingProps {
  value: number; // 0..100
  size?: number;
  strokeWidth?: number;
  tone?: "primary" | "positive" | "warning" | "negative";
  label?: ReactNode;
  className?: string;
}

const RING_TONE: Record<NonNullable<AnimatedProgressRingProps["tone"]>, string> = {
  primary: "var(--primary)",
  positive: "var(--state-positive)",
  warning: "var(--state-warning)",
  negative: "var(--state-negative)",
};

/** 弹簧驱动 SVG 环形进度条（支持中间嵌入数字/图标）。 */
export function AnimatedProgressRing({
  value,
  size = 64,
  strokeWidth = 6,
  tone = "primary",
  label,
  className,
}: AnimatedProgressRingProps) {
  const target = clamp01(value / 100);
  const current = useSpringValue(target, EXTENDED_SPRINGS.gentle, 0.001);
  const r = (size - strokeWidth) / 2;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ * (1 - clamp01(current));

  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(target * 100)}
      className={cn("relative inline-flex items-center justify-center", className)}
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--border)"
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={RING_TONE[tone]}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={dashOffset}
        />
      </svg>
      {label !== undefined && (
        <span className="num absolute inset-0 flex items-center justify-center text-xs font-semibold">
          {label}
        </span>
      )}
    </div>
  );
}

/* ---------------- 5. LiquidProgressBar ---------------- */

export interface LiquidProgressBarProps {
  value: number; // 0..100
  tone?: "primary" | "positive" | "warning" | "negative";
  height?: number;
  className?: string;
  "aria-label"?: string;
}

/** 平滑渐进进度条（带前缘柔光，reduced 模式跳过流光）。 */
export function LiquidProgressBar({
  value,
  tone = "primary",
  height = 8,
  className,
  "aria-label": ariaLabel = "进度",
}: LiquidProgressBarProps) {
  const mode = useMotionMode();
  const pct = Math.round(clamp01(value / 100) * 1000) / 10;

  return (
    <div
      role="progressbar"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(pct)}
      className={cn("relative w-full overflow-hidden rounded-full bg-muted", className)}
      style={{ height }}
    >
      <div
        className={cn(
          "relative h-full rounded-full",
          mode !== "reduced" && "transition-[width] duration-500",
        )}
        style={{
          width: `${pct}%`,
          backgroundColor: RING_TONE[tone],
          transitionTimingFunction: "var(--m-spring-glide, cubic-bezier(0.22, 1, 0.36, 1))",
        }}
      >
        {mode === "expressive" && pct > 0 && pct < 100 && (
          <span aria-hidden="true" className="ys-progress-glint absolute inset-y-0 right-0 w-8" />
        )}
      </div>
    </div>
  );
}

/* ---------------- 6. ConfettiBurst ---------------- */

export interface ConfettiBurstProps {
  active: boolean;
  count?: number;
  className?: string;
}

interface ParticleSpec {
  id: number;
  tx: number;
  ty: number;
  rot: number;
  delay: number;
  tone: string;
}

const PARTICLE_TONES = [
  "var(--primary)",
  "var(--state-positive)",
  "var(--state-warning)",
  "var(--state-info-text)",
];

/** 轻量确定性粒子庆祝动效（目标达成 / 债务清零触发，reduced 模式下静默跳过）。 */
export function ConfettiBurst({ active, count = 18, className }: ConfettiBurstProps) {
  const mode = useMotionMode();
  const uid = useId();
  const particles = useMemo<ParticleSpec[]>(() => {
    return Array.from({ length: count }, (_, i) => {
      const angle = ((i / count) * Math.PI * 2) + ((i % 3) * 0.18);
      const dist = 36 + ((i * 19) % 44);
      return {
        id: i,
        tx: Math.round(Math.cos(angle) * dist),
        ty: Math.round(Math.sin(angle) * dist - 18),
        rot: ((i * 67) % 360) - 180,
        delay: (i % 4) * 28,
        tone: PARTICLE_TONES[i % PARTICLE_TONES.length]!,
      };
    });
  }, [count]);

  if (!active || mode === "reduced") return null;

  return (
    <span
      aria-hidden="true"
      data-confetti-id={uid}
      className={cn("pointer-events-none absolute inset-0 flex items-center justify-center overflow-visible", className)}
    >
      {particles.map((p) => (
        <span
          key={p.id}
          className="ys-confetti-piece absolute h-1.5 w-1.5 rounded-[2px]"
          style={
            {
              backgroundColor: p.tone,
              "--tx": `${p.tx}px`,
              "--ty": `${p.ty}px`,
              "--rot": `${p.rot}deg`,
              animationDelay: `${p.delay}ms`,
            } as CSSProperties
          }
        />
      ))}
    </span>
  );
}

/* ---------------- 7. PulseWaveBeacon ---------------- */

export interface PulseWaveBeaconProps {
  active?: boolean;
  size?: number;
  tone?: "primary" | "positive" | "warning";
  className?: string;
}

/** 同心雷达扩散波纹信标（适合局域网配对发现、主机广播指示）。 */
export function PulseWaveBeacon({
  active = true,
  size = 36,
  tone = "primary",
  className,
}: PulseWaveBeaconProps) {
  const mode = useMotionMode();
  const color = RING_TONE[tone];

  return (
    <span
      aria-hidden="true"
      className={cn("relative inline-flex items-center justify-center", className)}
      style={{ width: size, height: size, "--ys-beacon-color": color } as CSSProperties}
    >
      {active && mode !== "reduced" && (
        <>
          <span className="ys-beacon-ring absolute inset-0 rounded-full" />
          <span className="ys-beacon-ring ys-beacon-ring-delayed absolute inset-0 rounded-full" />
        </>
      )}
      <span
        className="h-2.5 w-2.5 rounded-full"
        style={{ backgroundColor: color }}
      />
    </span>
  );
}

/* ---------------- 8. SkeletonWave ---------------- */

export interface SkeletonWaveProps {
  className?: string;
  rounded?: "sm" | "md" | "lg" | "full";
}

const SKEL_ROUNDED = {
  sm: "rounded",
  md: "rounded-lg",
  lg: "rounded-2xl",
  full: "rounded-full",
} as const;

/** 定向骨架屏微光波（reduced 模式下保持柔和静态底色）。 */
export function SkeletonWave({ className, rounded = "md" }: SkeletonWaveProps) {
  const mode = useMotionMode();
  return (
    <div
      aria-hidden="true"
      className={cn(
        "relative overflow-hidden bg-muted/80",
        SKEL_ROUNDED[rounded],
        mode !== "reduced" && "ys-skeleton-wave",
        className,
      )}
    />
  );
}

/* ---------------- 9. ShakeOnError ---------------- */

export interface ShakeOnErrorProps {
  trigger: number | boolean;
  children: ReactNode;
  className?: string;
}

/** 校验错误阻尼横向抖动反馈（每次 trigger 递增或变 true 时触发 3 周期衰减抖动）。 */
export function ShakeOnError({ trigger, children, className }: ShakeOnErrorProps) {
  const mode = useMotionMode();
  const key = trigger ? String(trigger) : "none";

  return (
    <div
      key={mode === "reduced" ? "static" : key}
      data-shake={trigger && mode !== "reduced" ? "true" : "false"}
      className={cn(trigger && mode !== "reduced" && "ys-shake-error", className)}
    >
      {children}
    </div>
  );
}

/* ---------------- 10. SuccessFlashBorder ---------------- */

export interface SuccessFlashBorderProps {
  active: boolean;
  onDone?: () => void;
  children: ReactNode;
  className?: string;
}

/** 保存/提交成功后的边框绿光轻脉冲确认容器。 */
export function SuccessFlashBorder({
  active,
  onDone,
  children,
  className,
}: SuccessFlashBorderProps) {
  const mode = useMotionMode();

  useEffect(() => {
    if (!active || !onDone) return;
    const t = window.setTimeout(onDone, mode === "reduced" ? 120 : 680);
    return () => window.clearTimeout(t);
  }, [active, onDone, mode]);

  return (
    <div
      data-flash={active ? "true" : "false"}
      className={cn(
        "rounded-2xl transition-shadow duration-300",
        active && (mode === "reduced" ? "ring-2 ring-[var(--state-positive)]" : "ys-success-flash"),
        className,
      )}
    >
      {children}
    </div>
  );
}
