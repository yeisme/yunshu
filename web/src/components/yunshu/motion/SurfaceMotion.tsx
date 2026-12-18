import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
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

/* ---------------- 2. FlipCard3D ---------------- */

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

/* ---------------- 3. SharedPillIndicator ---------------- */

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
