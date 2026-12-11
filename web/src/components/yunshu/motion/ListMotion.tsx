import {
  Children,
  cloneElement,
  isValidElement,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { clamp01, computeStaggerDelay, projectRelease, rubberBand } from "@/lib/motion/physics";
import { readMotionMode, useChoreography, useMotionMode, usePointerVelocity } from "@/lib/motion/use-motion";
import { cn } from "@/lib/utils";

/*
 * 列表 / 网格 / 手势动效模块。
 *
 * 契约：
 * - 首帧即终态可读：入场动画用 `backwards` 填充，但内容始终在 DOM 中、可被 SR 与搜索引擎读取。
 * - reduced：跳过位移与循环（Marquee 静止、Stagger 直接呈现），但折叠 / 滑动等「状态变化」仍然发生。
 * - 手势：Pointer Events（鼠标 / 触摸 / 触控笔统一），setPointerCapture，松手按速度投射，
 *   越界用 physics.rubberBand 阻尼，绝不改变点击目标尺寸。
 * - 样式随模块注入（React 19 <style href> 去重），只引用项目令牌。
 */

/* ---------------- 模块样式 ---------------- */

const CSS = `
.ys-lm-stagger { display: flex; flex-direction: column; }
.ys-lm-stagger[data-direction="left"], .ys-lm-stagger[data-direction="right"] { flex-direction: row; }
.ys-lm-stagger > .ys-lm-cell { animation: ys-lm-enter var(--m-lift) var(--ease-out-quart) var(--delay, 0ms) backwards; }
.ys-lm-stagger[data-direction="up"] > .ys-lm-cell { --dx: 0; --dy: 12px; }
.ys-lm-stagger[data-direction="down"] > .ys-lm-cell { --dx: 0; --dy: -12px; }
.ys-lm-stagger[data-direction="left"] > .ys-lm-cell { --dx: 12px; --dy: 0; }
.ys-lm-stagger[data-direction="right"] > .ys-lm-cell { --dx: -12px; --dy: 0; }
.ys-lm-stagger[data-motion="subtle"] > .ys-lm-cell { --dy: calc(var(--dy) * 0.5); animation-duration: var(--m-expand); }
.ys-lm-stagger[data-motion="reduced"] > .ys-lm-cell { animation: none; }
@keyframes ys-lm-enter { from { opacity: 0; transform: translate3d(var(--dx, 0), var(--dy, 12px), 0); } to { opacity: 1; transform: none; } }

.ys-lm-grid { display: grid; grid-template-columns: repeat(var(--cols, 3), minmax(0, 1fr)); }
.ys-lm-grid > .ys-lm-cell { animation: ys-lm-enter var(--m-lift) var(--ease-out-quart) var(--delay, 0ms) backwards; --dy: 10px; }
.ys-lm-grid[data-motion="subtle"] > .ys-lm-cell { --dy: 5px; animation-duration: var(--m-expand); }
.ys-lm-grid[data-motion="reduced"] > .ys-lm-cell { animation: none; }

/* 折叠行：grid-template-rows 0fr→1fr，不需要测量高度，无跳变。 */
.ys-lm-collapse { display: grid; grid-template-rows: 0fr; transition: grid-template-rows var(--m-lift) var(--ease-spring-lift); }
.ys-lm-collapse[data-open="true"] { grid-template-rows: 1fr; }
.ys-lm-collapse[data-motion="reduced"] { transition: none; }
.ys-lm-collapse-inner { min-height: 0; overflow: hidden; }
.ys-lm-collapse-inner > * { opacity: 0; transform: translateY(-4px); transition: opacity var(--m-expand) var(--m-ease), transform var(--m-expand) var(--m-ease); }
.ys-lm-collapse[data-open="true"] .ys-lm-collapse-inner > * { opacity: 1; transform: none; transition-delay: 60ms; }
.ys-lm-collapse[data-motion="reduced"] .ys-lm-collapse-inner > * { transition: none; transform: none; opacity: 1; }

/* 重排容器：transform 由 Web Animations（FLIP）驱动，不触发布局、不经 React 状态。 */
.ys-lm-reorder { position: relative; }
.ys-lm-reorder[data-flipping="true"] { z-index: 1; pointer-events: none; }

/* 滑动手势行 */
.ys-lm-swipe { position: relative; overflow: hidden; touch-action: pan-y; }
.ys-lm-swipe-action { position: absolute; inset-block: 0; display: flex; align-items: center; padding-inline: 1rem; color: var(--primary-foreground); font-weight: 600; user-select: none; }
.ys-lm-swipe-action[data-side="left"] { left: 0; justify-content: flex-start; background-color: var(--state-negative); }
.ys-lm-swipe-action[data-side="right"] { right: 0; justify-content: flex-end; background-color: var(--primary); }
.ys-lm-swipe-foreground { position: relative; background-color: var(--card); transform: translate3d(var(--drag, 0px), 0, 0); transition: transform var(--m-glide) var(--ease-spring-glide); }
.ys-lm-swipe[data-dragging="true"] .ys-lm-swipe-foreground { transition: none; }
.ys-lm-swipe[data-motion="reduced"] .ys-lm-swipe-foreground { transition: transform var(--m-instant) linear; }

/* 下拉刷新 */
.ys-lm-pull { position: relative; overflow: hidden; touch-action: pan-y; }
.ys-lm-pull-stage { transform: translate3d(0, var(--pull, 0px), 0); transition: transform var(--m-glide) var(--ease-spring-glide); }
.ys-lm-pull[data-dragging="true"] .ys-lm-pull-stage { transition: none; }
.ys-lm-pull-indicator { position: absolute; inset-inline: 0; top: 0; height: var(--hold, 56px); display: grid; place-items: center; pointer-events: none; }
.ys-lm-pull-spinner { width: 24px; height: 24px; border-radius: 9999px; border: 2px solid var(--border); border-top-color: var(--primary); opacity: var(--pull-alpha, 0); transform: rotate(calc(var(--pull-alpha, 0) * 270deg)); transition: transform var(--m-glide) var(--m-ease); }
.ys-lm-pull[data-refreshing="true"] .ys-lm-pull-spinner { animation: ys-lm-spin 800ms linear infinite; opacity: 1; }
@keyframes ys-lm-spin { to { transform: rotate(360deg); } }

/* 堆叠卡片 */
.ys-lm-stack { position: relative; display: grid; place-items: center; perspective: 1200px; touch-action: pan-y; }
.ys-lm-stack-card { grid-area: 1 / 1; transform: translate3d(var(--tx, 0px), var(--ty, 0px), var(--tz, 0px)) scale(var(--sc, 1)); transition: transform var(--m-glide) var(--ease-spring-glide), opacity var(--m-glide) var(--m-ease); cursor: grab; }
.ys-lm-stack[data-dragging="true"] .ys-lm-stack-card[data-active="true"] { transition: none; cursor: grabbing; }
.ys-lm-stack-card[data-active="true"] { z-index: 2; }
.ys-lm-stack-card:not([data-active="true"]) { pointer-events: none; }
.ys-lm-stack[data-motion="reduced"] .ys-lm-stack-card { transition: none; cursor: default; }

/* 跑马灯：两份内容首尾相接，translateX(-50%) 无缝循环。 */
.ys-lm-marquee { display: flex; overflow: hidden; }
.ys-lm-marquee-track { display: flex; flex: none; min-width: 100%; animation: ys-lm-marquee var(--duration, 24s) linear infinite; }
.ys-lm-marquee-track > * { flex: none; }
.ys-lm-marquee-clone { display: contents; }
@keyframes ys-lm-marquee { to { transform: translate3d(-50%, 0, 0); } }
.ys-lm-marquee[data-pause="true"] .ys-lm-marquee-track { animation-play-state: paused; }
.ys-lm-marquee[data-static="true"] .ys-lm-marquee-track { animation: none; }

@media (prefers-reduced-motion: reduce) {
  .ys-lm-stagger > .ys-lm-cell, .ys-lm-grid > .ys-lm-cell { animation: none !important; }
  .ys-lm-collapse, .ys-lm-collapse-inner > *, .ys-lm-swipe-foreground, .ys-lm-pull-stage, .ys-lm-stack-card { transition: none !important; }
  .ys-lm-pull[data-refreshing="true"] .ys-lm-pull-spinner { animation: none !important; }
  .ys-lm-marquee-track { animation: none !important; }
}
`;

function useStyles() {
  return <style href="ys-list-motion" precedence="default">{CSS}</style>;
}

type Direction = "up" | "down" | "left" | "right";

/** 取子元素 key（元素用自身 key，文本用下标），保证重排时 React 能正确复用。 */
function childKey(child: ReactNode, index: number): React.Key {
  return isValidElement<{ key?: React.Key }>(child) ? child.key ?? index : index;
}

/* ---------------- StaggerList ---------------- */

export interface StaggerListProps {
  children: ReactNode;
  direction?: Direction;
  staggerMs?: number;
  className?: string;
}

/** 编排式列表依次入场。每个直接子元素被包进一个 cell；文本子元素同样被包裹。 */
export function StaggerList({ children, direction = "up", staggerMs = 36, className }: StaggerListProps) {
  const mode = useMotionMode();
  const items = Children.toArray(children);
  const step = Math.max(0, Number.isFinite(staggerMs) ? staggerMs : 0);
  return (
    <>
      {useStyles()}
      <div className={cn("ys-lm-stagger", className)} data-motion={mode} data-direction={direction} role="list">
        {items.map((child, i) => (
          <div
            className="ys-lm-cell"
            role="listitem"
            key={childKey(child, i)}
            style={{ "--delay": `${computeStaggerDelay(i, items.length, { stepMs: step })}ms` } as CSSProperties}
          >
            {child}
          </div>
        ))}
      </div>
    </>
  );
}

/* ---------------- StaggerGrid ---------------- */

export interface StaggerGridProps {
  children: ReactNode;
  columns?: number;
  staggerMs?: number;
  origin?: "top-left" | "center";
  className?: string;
}

/** 2D 网格波浪入场：top-left 为行优先线性延迟；center 为到中心距离的径向延迟。 */
export function StaggerGrid({ children, columns = 3, staggerMs = 28, origin = "top-left", className }: StaggerGridProps) {
  const mode = useMotionMode();
  const items = Children.toArray(children);
  const cols = Math.max(1, Math.trunc(Number.isFinite(columns) ? columns : 3));
  const step = Math.max(0, Number.isFinite(staggerMs) ? staggerMs : 0);
  return (
    <>
      {useStyles()}
      <div className={cn("ys-lm-grid", className)} data-motion={mode} role="list" style={{ "--cols": cols } as CSSProperties}>
        {items.map((child, i) => (
          <div
            className="ys-lm-cell"
            role="listitem"
            key={childKey(child, i)}
            style={{ "--delay": `${computeStaggerDelay(i, items.length, { stepMs: step, pattern: origin === "center" ? "radial" : "linear", columns: cols })}ms` } as CSSProperties}
          >
            {child}
          </div>
        ))}
      </div>
    </>
  );
}

/* ---------------- AnimatedCollapseRow ---------------- */

export interface AnimatedCollapseRowProps {
  open: boolean;
  children: ReactNode;
  durationMs?: number;
  className?: string;
}

/**
 * 平滑行高 + 透明度折叠展开（无跳变）。
 * 关闭后内容卸载，容器 inert + 对 SR 隐藏，焦点不会落入隐藏区域。
 */
export function AnimatedCollapseRow({ open, children, durationMs, className }: AnimatedCollapseRowProps) {
  const mode = useMotionMode();
  const phase = useChoreography(open, { enterMs: 260, exitMs: 220 });
  const mounted = open || phase === "exit";
  const style =
    durationMs != null && Number.isFinite(durationMs) ? ({ "--m-lift": `${Math.max(0, durationMs)}ms` } as CSSProperties) : undefined;
  return (
    <>
      {useStyles()}
      <div
        className={cn("ys-lm-collapse", className)}
        data-motion={mode}
        data-open={open ? "true" : undefined}
        data-phase={phase}
        style={style}
        {...(open ? {} : { inert: true, "aria-hidden": true })}
      >
        <div className="ys-lm-collapse-inner">{mounted ? children : null}</div>
      </div>
    </>
  );
}

/* ---------------- ReorderableSpringItem ---------------- */

export interface ReorderableSpringItemProps {
  index: number;
  children: ReactNode;
  className?: string;
}

/** FLIP 时长（ms）；reduced 为 0（瞬移），subtle 更短。 */
export function flipDurationMs(mode: string): number {
  return mode === "reduced" ? 0 : mode === "subtle" ? 220 : 380;
}

/**
 * 基于位置变化的平滑过渡容器（FLIP：First-Last-Invert-Play）。
 *
 * index 变化时：layout effect 里比较新旧 getBoundingClientRect，用 Web Animations 从反向位移
 * 弹回 0。不经过 React 状态，零额外重渲染；动画只碰 transform，不触发布局。reduced 直接落位。
 */
export function ReorderableSpringItem({ index, children, className }: ReorderableSpringItemProps) {
  const mode = useMotionMode();
  const ref = useRef<HTMLDivElement>(null);
  const prevRect = useRef<DOMRect | null>(null);
  const prevIndex = useRef(index);
  const [flipping, setFlipping] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const prev = prevRect.current;
    const moved = prevIndex.current !== index;
    prevIndex.current = index;
    const next = el.getBoundingClientRect();
    prevRect.current = next;
    const duration = flipDurationMs(mode);
    if (duration === 0 || readMotionMode() === "reduced") return;
    const dx = prev && moved ? prev.left - next.left : 0;
    const dy = prev && moved ? prev.top - next.top : 0;
    if (dx === 0 && dy === 0) return;
    // Invert + Play：从「看起来还在旧位置」弹到新位置。
    const anim = el.animate(
      [{ transform: `translate3d(${dx}px, ${dy}px, 0)` }, { transform: "translate3d(0, 0, 0)" }],
      { duration, easing: "cubic-bezier(0.25, 1.1, 0.5, 1)", fill: "forwards" },
    );
    setFlipping(true);
    void anim.finished.then(
      () => {
        anim.cancel();
        setFlipping(false);
      },
      () => setFlipping(false),
    );
  }, [index, mode]);

  return (
    <>
      {useStyles()}
      <div ref={ref} className={cn("ys-lm-reorder", className)} data-motion={mode} data-flipping={flipping ? "true" : undefined} data-index={index}>
        {children}
      </div>
    </>
  );
}

/* ---------------- SwipeToActionRow ---------------- */

export interface SwipeToActionRowProps {
  leftAction?: ReactNode;
  rightAction?: ReactNode;
  /** 操作栏宽度 / 触发阈值（px）；默认 96 */
  threshold?: number;
  /** 手势向左滑过阈值（露出 rightAction） */
  onSwipeLeft?: () => void;
  /** 手势向右滑过阈值（露出 leftAction） */
  onSwipeRight?: () => void;
  children: ReactNode;
  className?: string;
}

/** 手势位移语义：正 = 手指向右（露出左侧操作栏），负 = 手指向左（露出右侧操作栏）。 */
export type SwipeSide = "left" | "right";

export interface SwipeBounds {
  /** 存在左侧操作栏：允许向右拖动露出 */
  revealLeft: boolean;
  /** 存在右侧操作栏：允许向左拖动露出 */
  revealRight: boolean;
}

/** 单轴手势状态机：返回阻尼后的位移与已越过的方向（与 onSwipe* 同名）。纯函数，便于测试。 */
export function swipeOffset(
  raw: number,
  bounds: SwipeBounds,
  actionWidth: number,
  width: number,
): { offset: number; past: SwipeSide | null } {
  const w = Math.max(1, actionWidth);
  const min = bounds.revealRight ? -w : 0;
  const max = bounds.revealLeft ? w : 0;
  const clamped = Math.max(min, Math.min(max, raw));
  // 超出可揭示范围（含没有操作栏的方向）一律橡皮筋阻尼，松手回弹。
  const offset =
    raw < min ? min + rubberBand(raw - min, width, 0.55) : raw > max ? max + rubberBand(raw - max, width, 0.55) : clamped;
  const past: SwipeSide | null = offset <= -w ? "left" : offset >= w ? "right" : null;
  return { offset, past };
}

/** 松手决策：投射位置越过操作栏宽度即触发（含甩动），否则回弹到 0。 */
export function swipeRelease(
  offset: number,
  velocity: number,
  actionWidth: number,
): { settle: number; fire: SwipeSide | null } {
  const w = Math.max(1, actionWidth);
  const projected = projectRelease(offset, velocity, 0.16);
  const fire: SwipeSide | null = projected <= -w ? "left" : projected >= w ? "right" : null;
  return { settle: fire ? (fire === "left" ? -w : w) : 0, fire };
}

const DEFAULT_SWIPE_THRESHOLD = 96;

/** 滑动手势揭示操作栏（含橡皮筋阻尼与回弹）。向右滑露出 leftAction，向左滑露出 rightAction。 */
export function SwipeToActionRow({
  leftAction,
  rightAction,
  threshold = DEFAULT_SWIPE_THRESHOLD,
  onSwipeLeft,
  onSwipeRight,
  children,
  className,
}: SwipeToActionRowProps) {
  const mode = useMotionMode();
  const [drag, setDrag] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [armed, setArmed] = useState<SwipeSide | null>(null);
  const start = useRef<{ x: number; y: number; axis: "x" | "y" | null } | null>(null);
  const widthRef = useRef(320);
  const velocity = usePointerVelocity();
  const actionWidth = Math.max(24, Number.isFinite(threshold) ? threshold : DEFAULT_SWIPE_THRESHOLD);
  const hasLeft = leftAction != null;
  const hasRight = rightAction != null;

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    start.current = { x: e.clientX, y: e.clientY, axis: null };
    velocity.reset();
    velocity.push(e.clientX);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const s = start.current;
    if (!s) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (s.axis === null) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      // 纵向意图交给浏览器滚动，不抢占。
      if (Math.abs(dy) > Math.abs(dx)) {
        start.current = null;
        return;
      }
      s.axis = "x";
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragging(true);
    }
    velocity.push(e.clientX);
    widthRef.current = e.currentTarget.clientWidth || widthRef.current;
    const { offset, past } = swipeOffset(dx, { revealLeft: hasLeft, revealRight: hasRight }, actionWidth, widthRef.current);
    setDrag(offset);
    setArmed(past);
  };

  const endGesture = (cancelled: boolean) => {
    const s = start.current;
    start.current = null;
    if (!s || s.axis !== "x") return;
    setDragging(false);
    setArmed(null);
    if (cancelled) {
      setDrag(0);
      return;
    }
    const { settle, fire } = swipeRelease(drag, velocity.read(), actionWidth);
    setDrag(settle);
    if (fire === "left") onSwipeLeft?.();
    else if (fire === "right") onSwipeRight?.();
    // 触发后回弹闭合，避免操作栏常驻；reduced 立即复位。
    if (fire) window.setTimeout(() => setDrag(0), mode === "reduced" ? 0 : 180);
  };

  return (
    <>
      {useStyles()}
      <div
        className={cn("ys-lm-swipe", className)}
        data-motion={mode}
        data-dragging={dragging ? "true" : undefined}
        data-armed={armed ?? undefined}
        data-offset={Math.round(drag)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => endGesture(false)}
        onPointerCancel={() => endGesture(true)}
      >
        {hasLeft && (
          <div className="ys-lm-swipe-action" data-side="left" inert={drag <= 0} aria-hidden={drag <= 0 ? true : undefined}>
            {leftAction}
          </div>
        )}
        {hasRight && (
          <div className="ys-lm-swipe-action" data-side="right" inert={drag >= 0} aria-hidden={drag >= 0 ? true : undefined}>
            {rightAction}
          </div>
        )}
        <div className="ys-lm-swipe-foreground" style={{ "--drag": `${drag}px` } as CSSProperties}>
          {children}
        </div>
      </div>
    </>
  );
}

/* ---------------- PullToRefreshStage ---------------- */

export interface PullToRefreshStageProps {
  /** 受控下拉距离（px），由外层滚动容器提供；≤0 表示未下拉 */
  pullDistance: number;
  refreshing: boolean;
  threshold?: number;
  children: ReactNode;
  className?: string;
}

/** 下拉到该位移即视为越过阈值（指示器完全露出）。 */
export const PULL_HOLD_PX = 56;

/** 把原始下拉距离映射为张力位移：越拉越紧（阻尼增强）。纯函数。 */
export function pullTension(raw: number, threshold: number): number {
  const d = Math.max(0, Number.isFinite(raw) ? raw : 0);
  const t = Math.max(1, threshold);
  // 以 2×阈值 为满行程基准做橡皮筋归一化：到阈值时约露出 2/3，之后增量递减。
  const full = rubberBand(t * 2, t * 2, 0.55);
  return full <= 0 ? 0 : Math.min(PULL_HOLD_PX + 16, Math.round((rubberBand(d, t * 2, 0.55) / full) * PULL_HOLD_PX));
}

/** 下拉张力 + 刷新旋转反馈。内容整体下移，指示器在顶部随进度渐显并预旋转。 */
export function PullToRefreshStage({ pullDistance, refreshing, threshold = 72, children, className }: PullToRefreshStageProps) {
  const mode = useMotionMode();
  const t = Math.max(16, Number.isFinite(threshold) ? threshold : 72);
  const tension = refreshing ? PULL_HOLD_PX : pullTension(pullDistance, t);
  const progress = refreshing ? 1 : clamp01(tension / PULL_HOLD_PX);
  return (
    <>
      {useStyles()}
      <div
        className={cn("ys-lm-pull", className)}
        data-motion={mode}
        data-refreshing={refreshing ? "true" : undefined}
        data-pull={Math.round(tension)}
        data-past-threshold={refreshing || tension >= PULL_HOLD_PX ? "true" : undefined}
        style={{ "--pull": `${tension}px`, "--pull-alpha": progress.toFixed(3), "--hold": `${PULL_HOLD_PX}px` } as CSSProperties}
      >
        <div className="ys-lm-pull-indicator" aria-hidden="true">
          <span className="ys-lm-pull-spinner" data-state={refreshing ? "spinning" : "pulling"} />
        </div>
        <div className="ys-lm-pull-stage">
          <span className="sr-only" role="status" aria-live="polite">
            {refreshing ? "正在刷新" : ""}
          </span>
          {children}
        </div>
      </div>
    </>
  );
}

/* ---------------- CarouselStack ---------------- */

export interface CarouselStackProps<T> {
  items: readonly T[];
  activeIndex: number;
  onSelect?: (index: number) => void;
  renderItem: (item: T, index: number) => ReactNode;
  className?: string;
}

export interface StackPose {
  tx: number;
  ty: number;
  tz: number;
  scale: number;
  alpha: number;
  depth: number;
}

/** 堆叠位置：活动卡在前，其余按与活动卡的有符号距离后退 / 缩小；纯函数。 */
export function stackPose(offset: number, maxVisible = 3): StackPose {
  const d = Math.trunc(Number.isFinite(offset) ? offset : 0);
  const depth = Math.min(Math.abs(d), maxVisible);
  if (d === 0) return { tx: 0, ty: 0, tz: 0, scale: 1, alpha: 1, depth: 0 };
  const dir = d > 0 ? 1 : -1;
  const fade = 1 - depth / (maxVisible + 1);
  return {
    tx: dir * depth * 14,
    ty: -depth * 10,
    tz: -depth * 90,
    scale: Number(Math.max(0.72, 1 - depth * 0.06).toFixed(4)),
    alpha: Number(Math.max(0, fade).toFixed(3)),
    depth,
  };
}

/** 拖拽预览方向：右拖（正）= 回到上一张，左拖（负）= 前进到下一张。 */
export const STACK_DRAG_RATIO = 0.18;

/** 堆叠卡片组拖拽切换与景深缩放。键盘 ← → 切换；拖拽超过宽度 18% 或甩动即翻页。 */
export function CarouselStack<T>({ items, activeIndex, onSelect, renderItem, className }: CarouselStackProps<T>) {
  const mode = useMotionMode();
  const count = items.length;
  const safeIndex = count === 0 ? 0 : Math.max(0, Math.min(count - 1, Math.trunc(activeIndex) || 0));
  const [drag, setDrag] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [preview, setPreview] = useState(0);
  const start = useRef<{ x: number; y: number; axis: "x" | "y" | null; width: number } | null>(null);
  const velocity = usePointerVelocity();

  const go = useCallback(
    (next: number) => {
      if (next === safeIndex || next < 0 || next >= count) return;
      onSelect?.(next);
    },
    [safeIndex, count, onSelect],
  );

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const width = e.currentTarget.clientWidth || 320;
    start.current = { x: e.clientX, y: e.clientY, axis: null, width };
    velocity.reset();
    velocity.push(e.clientX);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const s = start.current;
    if (!s) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    if (s.axis === null) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dy) > Math.abs(dx)) {
        start.current = null;
        return;
      }
      s.axis = "x";
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragging(true);
    }
    velocity.push(e.clientX);
    const atEdge = (safeIndex === 0 && dx > 0) || (safeIndex === count - 1 && dx < 0);
    const x = atEdge ? rubberBand(dx, s.width, 0.55) : dx;
    setDrag(x);
    setPreview(Math.abs(x) > s.width * STACK_DRAG_RATIO ? (x < 0 ? 1 : -1) : 0);
  };
  const endGesture = (cancelled: boolean) => {
    const s = start.current;
    start.current = null;
    if (!s || s.axis !== "x") return;
    setDragging(false);
    setDrag(0);
    setPreview(0);
    if (cancelled) return;
    const projected = projectRelease(drag, velocity.read(), 0.16);
    if (projected < -s.width * STACK_DRAG_RATIO) go(safeIndex + 1);
    else if (projected > s.width * STACK_DRAG_RATIO) go(safeIndex - 1);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      go(safeIndex - 1);
    } else if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      go(safeIndex + 1);
    }
  };

  return (
    <>
      {useStyles()}
      <div
        className={cn("ys-lm-stack", className)}
        data-motion={mode}
        data-dragging={dragging ? "true" : undefined}
        data-preview={preview !== 0 ? (preview > 0 ? "next" : "prev") : undefined}
        data-count={count}
        data-active-index={safeIndex}
        role="group"
        aria-roledescription="轮播"
        aria-label={count > 0 ? `第 ${safeIndex + 1} 项，共 ${count} 项` : "空轮播"}
        tabIndex={count > 1 ? 0 : undefined}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => endGesture(false)}
        onPointerCancel={() => endGesture(true)}
      >
        <span className="sr-only" role="status" aria-live="polite">
          {dragging && preview !== 0 ? (preview > 0 ? "下一项" : "上一项") : ""}
        </span>
        {items.map((item, i) => {
          const base = i - safeIndex;
          const target = dragging && base === 0 ? base : base - (dragging ? preview : 0);
          const pose = stackPose(target);
          const dragged = dragging && base === 0 ? drag : 0;
          const isActive = base === 0;
          return (
            <div
              key={i}
              className="ys-lm-stack-card"
              data-active={isActive ? "true" : undefined}
              data-depth={pose.depth}
              aria-hidden={isActive ? undefined : true}
              inert={isActive ? undefined : true}
              style={
                {
                  "--tx": `${pose.tx + dragged}px`,
                  "--ty": `${pose.ty}px`,
                  "--tz": `${pose.tz}px`,
                  "--sc": mode === "reduced" ? 1 : pose.scale,
                  opacity: pose.alpha,
                  visibility: pose.alpha <= 0 ? "hidden" : undefined,
                } as CSSProperties
              }
            >
              {renderItem(item, i)}
            </div>
          );
        })}
      </div>
    </>
  );
}

/* ---------------- MarqueeStrip ---------------- */

export interface MarqueeStripProps {
  children: ReactNode;
  /** 滚动速度（px/秒）；默认 40 */
  speedPxPerSec?: number;
  pauseOnHover?: boolean;
  className?: string;
}

/** 速度 → 周期：时长 = 轨道宽度 / 速度；宽度未知返回 0（交给 CSS 默认值）。 */
export function marqueeDurationSec(trackWidthPx: number, speedPxPerSec: number): number {
  const w = Math.max(0, Number.isFinite(trackWidthPx) ? trackWidthPx : 0);
  const s = Math.max(1, Number.isFinite(speedPxPerSec) ? speedPxPerSec : 40);
  return w <= 0 ? 0 : Math.max(4, Number((w / s).toFixed(3)));
}

/** 无缝水平滚动条：内容渲染两份首尾相接，hover / 键盘焦点在内暂停，reduced 静止只展示一份。 */
export function MarqueeStrip({ children, speedPxPerSec = 40, pauseOnHover = true, className }: MarqueeStripProps) {
  const mode = useMotionMode();
  const trackRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [paused, setPaused] = useState(false);
  const staticMode = mode === "reduced";
  useLayoutEffect(() => {
    const el = trackRef.current;
    if (!el || staticMode) return;
    const measure = () => setWidth(el.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [staticMode]);
  const seconds = marqueeDurationSec(width, speedPxPerSec);
  const canPause = pauseOnHover && !staticMode;
  return (
    <>
      {useStyles()}
      <div
        className={cn("ys-lm-marquee", className)}
        data-motion={mode}
        data-static={staticMode ? "true" : undefined}
        data-pause={canPause && paused ? "true" : undefined}
        onMouseEnter={canPause ? () => setPaused(true) : undefined}
        onMouseLeave={canPause ? () => setPaused(false) : undefined}
        onFocusCapture={canPause ? () => setPaused(true) : undefined}
        onBlurCapture={canPause ? () => setPaused(false) : undefined}
      >
        <div ref={trackRef} className="ys-lm-marquee-track" style={{ "--duration": seconds > 0 ? `${seconds}s` : undefined } as CSSProperties}>
          {children}
          {!staticMode && (
            <>
              {Children.map(children, (child, i) => (
                <div className="ys-lm-marquee-clone" data-clone="true" aria-hidden="true" inert key={`clone-${i}`}>
                  {isValidElement<{ tabIndex?: number }>(child) ? cloneElement(child, { tabIndex: -1 }) : child}
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </>
  );
}
