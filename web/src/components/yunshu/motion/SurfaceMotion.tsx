import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  computeMagneticPull2D,
  computeTilt3D,
  EXTENDED_SPRINGS,
} from "@/lib/motion/physics";
import { getMotionScale, useMotionMode, useSpring2D } from "@/lib/motion/use-motion";
import { cn } from "@/lib/utils";

/* ---------------- 1. Tilt3DCard ---------------- */

export interface Tilt3DCardProps {
  children: ReactNode;
  maxDeg?: number;
  glare?: boolean;
  disabled?: boolean;
  className?: string;
  "data-testid"?: string;
}

/** 指针追踪 3D 透视倾斜卡片（带可选镜面高光，reduced 模式下静止）。 */
export function Tilt3DCard({
  children,
  maxDeg = 9,
  glare = true,
  disabled = false,
  className,
  "data-testid": testId,
}: Tilt3DCardProps) {
  const mode = useMotionMode();
  const scale = getMotionScale(mode);
  const cardRef = useRef<HTMLDivElement>(null);
  const [raw, setRaw] = useState({ nx: 0, ny: 0, hovered: false });

  const effectiveDeg = disabled ? 0 : maxDeg * scale;
  const spring = useSpring2D(raw.nx, raw.ny, EXTENDED_SPRINGS.snappy);
  const pose = computeTilt3D(spring.x, spring.y, effectiveDeg);

  const onPointerMove = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (disabled || scale === 0 || e.pointerType === "touch") return;
      const el = cardRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
      setRaw({ nx, ny, hovered: true });
    },
    [disabled, scale],
  );

  const onPointerLeave = useCallback(() => {
    setRaw({ nx: 0, ny: 0, hovered: false });
  }, []);

  return (
    <div
      ref={cardRef}
      data-testid={testId}
      data-motion-mode={mode}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      style={
        {
          transform:
            scale === 0
              ? undefined
              : `perspective(900px) rotateX(${pose.rotateX}deg) rotateY(${pose.rotateY}deg)`,
          transformStyle: "preserve-3d",
        } as CSSProperties
      }
      className={cn("relative overflow-hidden rounded-2xl transition-shadow duration-200", className)}
    >
      {children}
      {glare && scale > 0 && raw.hovered && (
        <span
          aria-hidden="true"
          className="ys-tilt-glare pointer-events-none absolute inset-0 rounded-[inherit] transition-opacity duration-200"
          style={
            {
              "--glare-x": `${pose.glareX}%`,
              "--glare-y": `${pose.glareY}%`,
            } as CSSProperties
          }
        />
      )}
    </div>
  );
}

/* ---------------- 2. SpotlightCard ---------------- */

export interface SpotlightCardProps {
  children: ReactNode;
  radiusPx?: number;
  className?: string;
  "data-testid"?: string;
}

/** 鼠标跟随径向聚光灯卡片（Linear / Raycast 风格，零硬编码色值）。 */
export function SpotlightCard({
  children,
  radiusPx = 240,
  className,
  "data-testid": testId,
}: SpotlightCardProps) {
  const mode = useMotionMode();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number; active: boolean }>({
    x: 50,
    y: 50,
    active: false,
  });

  const onMove = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (mode === "reduced" || e.pointerType === "touch") return;
      const rect = ref.current?.getBoundingClientRect();
      if (!rect) return;
      setPos({
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        active: true,
      });
    },
    [mode],
  );

  return (
    <div
      ref={ref}
      data-testid={testId}
      onPointerMove={onMove}
      onPointerLeave={() => setPos((p) => ({ ...p, active: false }))}
      className={cn(
        "relative overflow-hidden rounded-2xl border border-border bg-card transition-colors duration-200",
        className,
      )}
    >
      {mode !== "reduced" && (
        <div
          aria-hidden="true"
          className="ys-spotlight-glow pointer-events-none absolute inset-0 transition-opacity duration-300"
          style={
            {
              opacity: pos.active ? (mode === "subtle" ? 0.5 : 1) : 0,
              "--spot-r": `${radiusPx}px`,
              "--spot-x": `${pos.x}px`,
              "--spot-y": `${pos.y}px`,
            } as CSSProperties
          }
        />
      )}
      <div className="relative z-10">{children}</div>
    </div>
  );
}

/* ---------------- 3. MagneticButton ---------------- */

export interface MagneticButtonProps {
  children: ReactNode;
  radiusPx?: number;
  strength?: number;
  disabled?: boolean;
  onClick?: () => void;
  className?: string;
  "aria-label"?: string;
  "data-testid"?: string;
}

/** 磁吸交互按钮：指针进入半径内轻柔吸附，移出后弹簧回位。 */
export function MagneticButton({
  children,
  radiusPx = 72,
  strength = 0.32,
  disabled = false,
  onClick,
  className,
  "aria-label": ariaLabel,
  "data-testid": testId,
}: MagneticButtonProps) {
  const mode = useMotionMode();
  const scale = getMotionScale(mode);
  const btnRef = useRef<HTMLButtonElement>(null);
  const [target, setTarget] = useState({ x: 0, y: 0 });
  const spring = useSpring2D(target.x, target.y, EXTENDED_SPRINGS.snappy);

  const onMove = useCallback(
    (e: PointerEvent<HTMLButtonElement>) => {
      if (disabled || scale === 0 || e.pointerType === "touch") return;
      const rect = btnRef.current?.getBoundingClientRect();
      if (!rect) return;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const pull = computeMagneticPull2D(e.clientX - cx, e.clientY - cy, radiusPx, strength * scale);
      setTarget({ x: pull.x, y: pull.y });
    },
    [disabled, scale, radiusPx, strength],
  );

  return (
    <button
      ref={btnRef}
      type="button"
      disabled={disabled}
      aria-label={ariaLabel}
      data-testid={testId}
      onClick={onClick}
      onPointerMove={onMove}
      onPointerLeave={() => setTarget({ x: 0, y: 0 })}
      style={{
        transform: scale === 0 ? undefined : `translate3d(${spring.x.toFixed(2)}px, ${spring.y.toFixed(2)}px, 0)`,
      }}
      className={cn(
        "ys-btn-tactile inline-flex cursor-pointer items-center justify-center rounded-xl transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
    >
      {children}
    </button>
  );
}

/* ---------------- 4. RippleSurface ---------------- */

interface RippleItem {
  id: number;
  x: number;
  y: number;
  size: number;
}

export interface RippleSurfaceProps {
  children: ReactNode;
  onClick?: (e: MouseEvent<HTMLDivElement>) => void;
  disabled?: boolean;
  className?: string;
  "data-testid"?: string;
}

/** 触点扩散水波纹表面（reduced 模式下静默跳过波纹）。 */
export function RippleSurface({
  children,
  onClick,
  disabled = false,
  className,
  "data-testid": testId,
}: RippleSurfaceProps) {
  const mode = useMotionMode();
  const hostRef = useRef<HTMLDivElement>(null);
  const seqRef = useRef(0);
  const [ripples, setRipples] = useState<RippleItem[]>([]);

  const spawn = useCallback(
    (e: PointerEvent<HTMLDivElement>) => {
      if (disabled || mode === "reduced") return;
      const rect = hostRef.current?.getBoundingClientRect();
      if (!rect) return;
      const size = Math.max(rect.width, rect.height) * 1.45;
      const id = ++seqRef.current;
      const x = e.clientX - rect.left - size / 2;
      const y = e.clientY - rect.top - size / 2;
      setRipples((prev) => [...prev.slice(-3), { id, x, y, size }]);
      window.setTimeout(() => {
        setRipples((prev) => prev.filter((item) => item.id !== id));
      }, 520);
    },
    [disabled, mode],
  );

  return (
    <div
      ref={hostRef}
      data-testid={testId}
      onPointerDown={spawn}
      onClick={disabled ? undefined : onClick}
      className={cn("relative overflow-hidden", className)}
    >
      {children}
      {ripples.map((r) => (
        <span
          key={r.id}
          aria-hidden="true"
          className="ys-ripple-wave pointer-events-none absolute rounded-full"
          style={{
            left: r.x,
            top: r.y,
            width: r.size,
            height: r.size,
          }}
        />
      ))}
    </div>
  );
}

/* ---------------- 5. FlipCard3D ---------------- */

export interface FlipCard3DProps {
  flipped: boolean;
  front: ReactNode;
  back: ReactNode;
  axis?: "Y" | "X";
  onToggle?: () => void;
  className?: string;
  "data-testid"?: string;
}

/** 3D 卡片正反面翻转容器（保持内容可读，支持键盘 Enter/Space 触发）。 */
export function FlipCard3D({
  flipped,
  front,
  back,
  axis = "Y",
  onToggle,
  className,
  "data-testid": testId,
}: FlipCard3DProps) {
  const mode = useMotionMode();
  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (!onToggle) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onToggle();
      }
    },
    [onToggle],
  );

  const rotateExpr = axis === "X" ? `rotateX(${flipped ? 180 : 0}deg)` : `rotateY(${flipped ? 180 : 0}deg)`;
  const backRotate = axis === "X" ? "rotateX(180deg)" : "rotateY(180deg)";

  if (mode === "reduced") {
    return (
      <div
        data-testid={testId}
        data-flipped={flipped ? "true" : "false"}
        role={onToggle ? "button" : undefined}
        tabIndex={onToggle ? 0 : undefined}
        onClick={onToggle}
        onKeyDown={onKeyDown}
        className={cn("relative", className)}
      >
        {flipped ? back : front}
      </div>
    );
  }

  return (
    <div
      data-testid={testId}
      data-flipped={flipped ? "true" : "false"}
      role={onToggle ? "button" : undefined}
      tabIndex={onToggle ? 0 : undefined}
      onClick={onToggle}
      onKeyDown={onKeyDown}
      style={{ perspective: "1100px" }}
      className={cn("relative", onToggle && "cursor-pointer", className)}
    >
      <div
        className="relative h-full w-full transition-transform duration-500"
        style={{
          transformStyle: "preserve-3d",
          transform: rotateExpr,
          transitionTimingFunction: "var(--m-spring-snap, cubic-bezier(0.22, 1, 0.36, 1))",
        }}
      >
        <div
          aria-hidden={flipped}
          className="h-full w-full"
          style={{ backfaceVisibility: "hidden" }}
        >
          {front}
        </div>
        <div
          aria-hidden={!flipped}
          className="absolute inset-0 h-full w-full"
          style={{ backfaceVisibility: "hidden", transform: backRotate }}
        >
          {back}
        </div>
      </div>
    </div>
  );
}

/* ---------------- 6. SharedPillIndicator ---------------- */

export interface SharedPillOption<T extends string> {
  value: T;
  label: string;
}

export interface SharedPillIndicatorProps<T extends string> {
  options: readonly SharedPillOption<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  className?: string;
  "data-testid"?: string;
}

/** FLIP 共享胶囊指示器：切换选项时滑块平滑跟随目标宽度与位置。 */
export function SharedPillIndicator<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className,
  "data-testid": testId,
}: SharedPillIndicatorProps<T>) {
  const mode = useMotionMode();
  const wrapRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const [rect, setRect] = useState<{ left: number; width: number } | null>(null);

  const measure = useCallback(() => {
    const wrap = wrapRef.current;
    const activeEl = itemRefs.current.get(value);
    if (!wrap || !activeEl) return;
    const nextLeft = activeEl.offsetLeft;
    const nextWidth = activeEl.offsetWidth;
    setRect((prev) =>
      prev && prev.left === nextLeft && prev.width === nextWidth
        ? prev
        : { left: nextLeft, width: nextWidth },
    );
  }, [value]);

  useLayoutEffect(() => {
    measure();
  }, [measure, options.length]);

  useEffect(() => {
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [measure]);

  return (
    <div
      ref={wrapRef}
      role="tablist"
      aria-label={ariaLabel}
      data-testid={testId}
      className={cn(
        "relative inline-flex items-center gap-1 rounded-full border border-border bg-muted/60 p-1",
        className,
      )}
    >
      {rect && (
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute inset-y-1 rounded-full bg-card shadow-xs",
            mode !== "reduced" && "transition-[transform,width] duration-300",
          )}
          style={{
            width: rect.width,
            transform: `translate3d(${rect.left - 4}px, 0, 0)`,
            transitionTimingFunction: "var(--m-spring-glide, cubic-bezier(0.22, 1, 0.36, 1))",
          }}
        />
      )}
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(el) => {
              if (el) itemRefs.current.set(opt.value, el);
              else itemRefs.current.delete(opt.value);
            }}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.value)}
            className={cn(
              "relative z-10 cursor-pointer rounded-full px-3 py-1 text-xs font-medium transition-colors",
              active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/* ---------------- 7. ExpandableSurface ---------------- */

export interface ExpandableSurfaceProps {
  open: boolean;
  children: ReactNode;
  className?: string;
  "data-testid"?: string;
}

/** 零布局抖动折叠容器（CSS Grid 0fr -> 1fr 平滑过渡，内容不裁剪焦点）。 */
export function ExpandableSurface({
  open,
  children,
  className,
  "data-testid": testId,
}: ExpandableSurfaceProps) {
  const mode = useMotionMode();
  return (
    <div
      data-testid={testId}
      data-open={open ? "true" : "false"}
      aria-hidden={!open}
      className={cn(
        "grid",
        mode !== "reduced" && "transition-[grid-template-rows,opacity] duration-300",
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        className,
      )}
      style={{
        transitionTimingFunction: "var(--m-ease, cubic-bezier(0.22, 1, 0.36, 1))",
      }}
    >
      <div className="overflow-hidden">{children}</div>
    </div>
  );
}

/* ---------------- 8. ParallaxLayer ---------------- */

export interface ParallaxLayerProps {
  children: ReactNode;
  offsetX?: number;
  offsetY?: number;
  depth?: number;
  className?: string;
}

/** 多平面视差层：按 depth 系数将输入偏移量转为平滑 GPU 位移。 */
export function ParallaxLayer({
  children,
  offsetX = 0,
  offsetY = 0,
  depth = 0.25,
  className,
}: ParallaxLayerProps) {
  const mode = useMotionMode();
  const scale = getMotionScale(mode);
  const tx = offsetX * depth * scale;
  const ty = offsetY * depth * scale;

  return (
    <div
      className={cn("transition-transform duration-150 ease-out", className)}
      style={{
        transform: scale === 0 ? undefined : `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0)`,
      }}
    >
      {children}
    </div>
  );
}

/* ---------------- 9. GlassSheenOverlay ---------------- */

export interface GlassSheenOverlayProps {
  active?: boolean;
  className?: string;
}

/** 斜向玻璃高光扫过层（置于 relative overflow-hidden 卡片内）。 */
export function GlassSheenOverlay({ active = false, className }: GlassSheenOverlayProps) {
  const mode = useMotionMode();
  if (mode === "reduced") return null;
  return (
    <span
      aria-hidden="true"
      data-active={active ? "true" : "false"}
      className={cn(
        "ys-glass-sheen pointer-events-none absolute inset-0",
        active && "ys-glass-sheen-active",
        className,
      )}
    />
  );
}

/* ---------------- 10. BreathingHalo ---------------- */

export interface BreathingHaloProps {
  active?: boolean;
  tone?: "primary" | "positive" | "warning" | "negative";
  children: ReactNode;
  className?: string;
}

const HALO_TONE: Record<NonNullable<BreathingHaloProps["tone"]>, string> = {
  primary: "var(--primary)",
  positive: "var(--state-positive)",
  warning: "var(--state-warning)",
  negative: "var(--state-negative)",
};

/** 静谧呼吸光环（用于同步主机在线、实时监听等状态指示）。 */
export function BreathingHalo({
  active = true,
  tone = "primary",
  children,
  className,
}: BreathingHaloProps) {
  const mode = useMotionMode();
  return (
    <span
      className={cn("relative inline-flex items-center justify-center", className)}
      style={{ "--ys-halo-color": HALO_TONE[tone] } as CSSProperties}
    >
      {active && mode !== "reduced" && (
        <span aria-hidden="true" className="ys-breathing-halo pointer-events-none absolute -inset-1 rounded-full" />
      )}
      <span className="relative z-10">{children}</span>
    </span>
  );
}
