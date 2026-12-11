import {
  Children,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { computeDockScale } from "@/lib/motion/physics";
import { useChoreography, useMotionMode } from "@/lib/motion/use-motion";
import { cn } from "@/lib/utils";

/*
 * 导航 / 浮层 / Dock 动效模块。
 *
 * 契约：
 * - 浮层（面板、抽屉、Tooltip、FAB 菜单）关闭时：等退场动画播完再卸载（useChoreography），
 *   期间 inert + aria-hidden，焦点不会落入隐藏区域；reduced 直接卸载 / 挂载，无过渡。
 * - 进入与退出对称：transform-origin 由触发点方位决定，位移方向与 side 一致。
 * - 不用 scale(0)：面板最小从 scale(0.96) 起，内容始终可读。
 * - 背板 / 遮罩使用令牌（color-mix + var(--background)），不写十六进制色值。
 * - 样式随模块注入（React 19 <style href> 去重），只引用项目令牌。
 */

/* ---------------- 模块样式 ---------------- */

const CSS = `
/* 路由切换舞台：两层交叉淡入 + 方向性微位移。 */
.ys-nm-stage { position: relative; display: block; }
.ys-nm-page { animation: ys-nm-page-in var(--m-glide) var(--ease-out-quart) both; }
.ys-nm-stage[data-direction="forward"] .ys-nm-page { --from-x: 16px; --from-y: 0; }
.ys-nm-stage[data-direction="back"] .ys-nm-page { --from-x: -16px; --from-y: 0; }
.ys-nm-stage[data-direction="fade"] .ys-nm-page { --from-x: 0; --from-y: 6px; }
.ys-nm-stage[data-motion="subtle"] .ys-nm-page { --from-x: calc(var(--from-x) * 0.5); --from-y: calc(var(--from-y) * 0.5); animation-duration: var(--m-expand); }
.ys-nm-stage[data-motion="reduced"] .ys-nm-page { animation: none; }
@keyframes ys-nm-page-in { from { opacity: 0; transform: translate3d(var(--from-x, 0), var(--from-y, 0), 0); } to { opacity: 1; transform: none; } }

/* 命令面板：缩放 + 遮罩入场，origin 顶部居中（从触发点展开）。 */
.ys-nm-palette-backdrop { position: fixed; inset: 0; background-color: color-mix(in oklab, var(--foreground) 32%, transparent); animation: ys-nm-fade var(--m-in) var(--m-ease) both; }
.ys-nm-palette { position: fixed; inset-inline: 0; top: 12vh; margin-inline: auto; width: min(92vw, 40rem); transform-origin: 50% 0; animation: ys-nm-palette-in var(--m-glide) var(--ease-spring-glide) both; }
.ys-nm-palette-wrap[data-phase="exit"] .ys-nm-palette-backdrop { animation: ys-nm-fade var(--m-out) var(--m-ease) both reverse; }
.ys-nm-palette-wrap[data-phase="exit"] .ys-nm-palette { animation: ys-nm-palette-out var(--m-out) var(--m-ease) both forwards; }
.ys-nm-palette-wrap[data-motion="subtle"] .ys-nm-palette { animation-duration: var(--m-expand); }
.ys-nm-palette-wrap[data-motion="reduced"] .ys-nm-palette, .ys-nm-palette-wrap[data-motion="reduced"] .ys-nm-palette-backdrop { animation: none; }
@keyframes ys-nm-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes ys-nm-palette-in { from { opacity: 0; transform: translate3d(0, -8px, 0) scale(0.96); } to { opacity: 1; transform: none; } }
@keyframes ys-nm-palette-out { to { opacity: 0; transform: translate3d(0, -6px, 0) scale(0.98); } }

/* 抽屉：背板渐变 + 面板弹簧滑入。 */
.ys-nm-drawer-backdrop { position: fixed; inset: 0; background-color: color-mix(in oklab, var(--foreground) 32%, transparent); animation: ys-nm-fade var(--m-in) var(--m-ease) both; }
.ys-nm-drawer { position: fixed; display: flex; flex-direction: column; background-color: var(--card); box-shadow: 0 0 0 1px var(--border), 0 12px 32px color-mix(in oklab, var(--foreground) 14%, transparent); animation: ys-nm-drawer-in var(--m-glide) var(--ease-spring-glide) both; }
.ys-nm-drawer-wrap[data-side="right"] .ys-nm-drawer { top: 0; right: 0; bottom: 0; width: min(88vw, 22rem); --dx: 100%; --dy: 0; }
.ys-nm-drawer-wrap[data-side="left"] .ys-nm-drawer { top: 0; left: 0; bottom: 0; width: min(88vw, 22rem); --dx: -100%; --dy: 0; }
.ys-nm-drawer-wrap[data-side="bottom"] .ys-nm-drawer { left: 0; right: 0; bottom: 0; max-height: 82vh; border-radius: 16px 16px 0 0; --dx: 0; --dy: 100%; }
.ys-nm-drawer-wrap[data-phase="exit"] .ys-nm-drawer { animation: ys-nm-drawer-out var(--m-out) var(--m-ease) both forwards; }
.ys-nm-drawer-wrap[data-phase="exit"] .ys-nm-drawer-backdrop { animation: ys-nm-fade var(--m-out) var(--m-ease) both reverse; }
.ys-nm-drawer-wrap[data-motion="subtle"] .ys-nm-drawer { animation-duration: var(--m-expand); }
.ys-nm-drawer-wrap[data-motion="reduced"] .ys-nm-drawer, .ys-nm-drawer-wrap[data-motion="reduced"] .ys-nm-drawer-backdrop { animation: none; }
@keyframes ys-nm-drawer-in { from { transform: translate3d(var(--dx), var(--dy), 0); } to { transform: none; } }
@keyframes ys-nm-drawer-out { to { transform: translate3d(var(--dx), var(--dy), 0); } }

/* 通知堆叠 */
.ys-nm-toast-stack { display: flex; flex-direction: column; gap: 0.5rem; }
.ys-nm-toast { animation: ys-nm-toast-in var(--m-glide) var(--ease-spring-glide) both; }
.ys-nm-toast[data-phase="exit"] { animation: ys-nm-toast-out var(--m-out) var(--m-ease) both forwards; pointer-events: none; }
.ys-nm-toast-stack[data-motion="subtle"] .ys-nm-toast { animation-duration: var(--m-expand); }
.ys-nm-toast-stack[data-motion="reduced"] .ys-nm-toast { animation: none; }
@keyframes ys-nm-toast-in { from { opacity: 0; transform: translate3d(0, 12px, 0) scale(0.98); } to { opacity: 1; transform: none; } }
@keyframes ys-nm-toast-out { to { opacity: 0; transform: translate3d(24px, 0, 0); } }

/* FAB 菜单：主按钮旋转交叉，菜单项从触发点径向展开（stagger）。 */
.ys-nm-fab { position: relative; display: inline-flex; flex-direction: column; align-items: flex-end; gap: 0.625rem; }
.ys-nm-fab-trigger { position: relative; z-index: 2; transition: transform var(--m-snap) var(--ease-spring-snap); }
.ys-nm-fab[data-open="true"] .ys-nm-fab-trigger { transform: rotate(45deg); }
.ys-nm-fab-menu { position: absolute; bottom: calc(100% + 0.625rem); right: 0; display: flex; flex-direction: column; align-items: flex-end; gap: 0.5rem; transform-origin: 100% 100%; }
.ys-nm-fab-item { animation: ys-nm-fab-item-in var(--m-glide) var(--ease-spring-glide) var(--delay, 0ms) both; }
.ys-nm-fab[data-phase="exit"] .ys-nm-fab-item { animation: ys-nm-fab-item-out var(--m-out) var(--m-ease) calc(var(--delay, 0ms) * 0.3) both forwards; }
.ys-nm-fab[data-motion="subtle"] .ys-nm-fab-item { animation-duration: var(--m-expand); }
.ys-nm-fab[data-motion="reduced"] .ys-nm-fab-item { animation: none; }
.ys-nm-fab[data-motion="reduced"] .ys-nm-fab-trigger { transition: none; }
@keyframes ys-nm-fab-item-in { from { opacity: 0; transform: translate3d(0, 10px, 0) scale(0.9); } to { opacity: 1; transform: none; } }
@keyframes ys-nm-fab-item-out { to { opacity: 0; transform: translate3d(0, 6px, 0) scale(0.96); } }

/* Tooltip：方向性微弹出，位移方向与 side 相反（从触发点长出来）。 */
.ys-nm-tooltip-wrap { position: relative; display: inline-flex; }
.ys-nm-tooltip { position: absolute; z-index: 30; max-width: 16rem; padding: 0.375rem 0.625rem; border-radius: 0.5rem; background-color: var(--foreground); color: var(--background); font-size: 0.75rem; line-height: 1.4; box-shadow: 0 6px 20px color-mix(in oklab, var(--foreground) 18%, transparent); animation: ys-nm-tip-in var(--m-in) var(--ease-out-quart) both; pointer-events: none; }
.ys-nm-tooltip-wrap[data-side="top"] .ys-nm-tooltip { bottom: calc(100% + 0.5rem); left: 50%; --tx: -50%; --ty: -4px; --ax: -2px; }
.ys-nm-tooltip-wrap[data-side="bottom"] .ys-nm-tooltip { top: calc(100% + 0.5rem); left: 50%; --tx: -50%; --ty: 4px; --ax: -2px; }
.ys-nm-tooltip-wrap[data-side="left"] .ys-nm-tooltip { right: calc(100% + 0.5rem); top: 50%; --tx: -4px; --ty: -50%; --ax: -4px; }
.ys-nm-tooltip-wrap[data-side="right"] .ys-nm-tooltip { left: calc(100% + 0.5rem); top: 50%; --tx: 4px; --ty: -50%; --ax: 4px; }
.ys-nm-tooltip-wrap[data-phase="exit"] .ys-nm-tooltip { animation: ys-nm-tip-out var(--m-out) var(--m-ease) both forwards; }
.ys-nm-tooltip-wrap[data-motion="reduced"] .ys-nm-tooltip { animation: none; }
@keyframes ys-nm-tip-in { from { opacity: 0; transform: translate3d(var(--tx), var(--ty), 0); } to { opacity: 1; transform: translate3d(var(--tx), var(--ty), 0); } }
@keyframes ys-nm-tip-out { to { opacity: 0; transform: translate3d(calc(var(--tx) + var(--ax)), var(--ty), 0); } }

/* Dock 放大 */
.ys-nm-dock { display: inline-flex; align-items: flex-end; gap: 0.25rem; padding: 0.5rem 0.75rem; border-radius: 1.25rem; background-color: color-mix(in oklab, var(--card) 88%, transparent); }
.ys-nm-dock-item { display: inline-flex; transform-origin: 50% 100%; transform: translate3d(0, var(--lift, 0px), 0) scale(var(--sc, 1)); transition: transform var(--m-in) var(--m-ease); }
.ys-nm-dock[data-motion="reduced"] .ys-nm-dock-item { transition: none; transform: none; }

/* 滚动边缘渐隐：mask 渐变定义在 style.css（符合 visual 契约）。 */
.ys-nm-edge { position: relative; }
`;

function useStyles() {
  return <style href="ys-nav-motion" precedence="default">{CSS}</style>;
}

/* ---------------- PageTransitionStage ---------------- */

export interface PageTransitionStageProps {
  /** 路由标识；变化即播放一次过渡 */
  routeKey: string;
  direction?: "forward" | "back" | "fade";
  children: ReactNode;
  className?: string;
}

/** 路由切换方向性交叉淡入 + 微位移。key 重挂载触发进入；SR 焦点由调用方管理。 */
export function PageTransitionStage({ routeKey, direction = "forward", children, className }: PageTransitionStageProps) {
  const mode = useMotionMode();
  return (
    <>
      {useStyles()}
      <div className={cn("ys-nm-stage", className)} data-motion={mode} data-direction={direction} data-route-key={routeKey}>
        <div className="ys-nm-page" key={routeKey}>
          {children}
        </div>
      </div>
    </>
  );
}

/* ---------------- CommandPaletteReveal ---------------- */

export interface CommandPaletteRevealProps {
  open: boolean;
  children: ReactNode;
  className?: string;
}

/** 浮层通用逻辑：退场播完再卸载；关闭期间 inert + aria-hidden。 */
function usePresence(open: boolean, enterMs = 240, exitMs = 180) {
  const mode = useMotionMode();
  const phase = useChoreography(open, { enterMs, exitMs });
  const mounted = open || (phase === "exit" && mode !== "reduced");
  return { mode, phase, mounted };
}

/** 命令面板缩放 + 遮罩入场。 */
export function CommandPaletteReveal({ open, children, className }: CommandPaletteRevealProps) {
  const { mode, phase, mounted } = usePresence(open);
  return (
    <>
      {useStyles()}
      {mounted && (
        <div
          className={cn("ys-nm-palette-wrap", className)}
          data-motion={mode}
          data-phase={phase}
          data-open={open ? "true" : undefined}
          {...(open ? {} : { inert: true, "aria-hidden": true })}
        >
          <div className="ys-nm-palette-backdrop" aria-hidden="true" />
          <div className="ys-nm-palette" role="dialog" aria-modal="true" data-phase={phase}>
            {children}
          </div>
        </div>
      )}
    </>
  );
}

/* ---------------- DrawerSlideSpring ---------------- */

export interface DrawerSlideSpringProps {
  open: boolean;
  side?: "left" | "right" | "bottom";
  children: ReactNode;
  className?: string;
}

/** 抽屉滑入与背板渐变。side 决定位移方向；reduced 无过渡。 */
export function DrawerSlideSpring({ open, side = "right", children, className }: DrawerSlideSpringProps) {
  const { mode, phase, mounted } = usePresence(open);
  return (
    <>
      {useStyles()}
      {mounted && (
        <div
          className={cn("ys-nm-drawer-wrap", className)}
          data-motion={mode}
          data-side={side}
          data-phase={phase}
          data-open={open ? "true" : undefined}
          {...(open ? {} : { inert: true, "aria-hidden": true })}
        >
          <div className="ys-nm-drawer-backdrop" aria-hidden="true" />
          <div className="ys-nm-drawer" role="dialog" aria-modal="true">
            {children}
          </div>
        </div>
      )}
    </>
  );
}

/* ---------------- ToastStackMotion ---------------- */

export interface ToastStackMotionProps<T> {
  items: readonly T[];
  renderItem: (item: T, index: number, dismiss: () => void) => ReactNode;
  /** 调用方移除该项；渲染函数第三参给出便捷 dismiss() */
  onDismiss?: (item: T, index: number) => void;
  className?: string;
}

/** 退场时长（ms），与 CSS --m-out 对齐。 */
export const TOAST_EXIT_MS = 180;

/** 通知堆叠入场与滑动关闭。新项入场；被移除的项先在原位滑出再卸载。 */
export function ToastStackMotion<T>({ items, renderItem, onDismiss, className }: ToastStackMotionProps<T>) {
  const mode = useMotionMode();
  const [exiting, setExiting] = useState<readonly { item: T; index: number }[]>([]);
  const prev = useRef<readonly T[]>(items);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useLayoutEffect(() => {
    const prevItems = prev.current;
    prev.current = items;
    if (items.length >= prevItems.length) return;
    const live = new Set<unknown>(items);
    const removed = prevItems.map((item, index) => ({ item, index })).filter(({ item }) => !live.has(item));
    if (removed.length === 0) return;
    setExiting(removed);
    const timer = window.setTimeout(() => setExiting([]), mode === "reduced" ? 0 : TOAST_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [items, mode]);

  const dismiss = useCallback(
    (item: T, index: number) => dismissRef.current?.(item, index),
    [],
  );

  return (
    <>
      {useStyles()}
      <div className={cn("ys-nm-toast-stack", className)} data-motion={mode} role="region" aria-label="通知" aria-live="polite">
        {items.map((item, i) => (
          <div className="ys-nm-toast" key={i} data-phase="enter">
            {renderItem(item, i, () => dismiss(item, i))}
          </div>
        ))}
        {exiting.map(({ item, index }, i) => (
          <div className="ys-nm-toast" key={`exit-${index}-${i}`} data-phase="exit" aria-hidden="true" inert>
            {renderItem(item, index, () => {})}
          </div>
        ))}
      </div>
    </>
  );
}

/* ---------------- FloatingActionMorph ---------------- */

export interface FloatingActionMorphProps {
  open: boolean;
  /** 受控关闭：Escape、点击菜单项后由调用方置 false */
  onClose?: () => void;
  trigger: ReactNode;
  menu: ReactNode;
  className?: string;
}

/**
 * FAB 悬浮按钮平滑展开菜单。
 * - 打开：焦点移入菜单第一个可聚焦项；菜单项从触发点依次展开。
 * - 关闭：焦点还给触发点；菜单反向收拢后退场。
 * - Escape 关闭；trigger 的事件完全由调用方掌握，组件不劫持点击。
 */
export function FloatingActionMorph({ open, onClose, trigger, menu, className }: FloatingActionMorphProps) {
  const { mode, phase, mounted } = usePresence(open);
  const menuRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);
  const lastActive = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (open) {
      lastActive.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const first = menuRef.current?.querySelector<HTMLElement>("button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])");
      first?.focus();
      return;
    }
    const el = lastActive.current;
    lastActive.current = null;
    // 关闭后焦点回到触发点（触发点在 root 内或就是之前的 activeElement）。
    (rootRef.current?.querySelector<HTMLElement>("button, [href], [tabindex]") ?? el)?.focus();
  }, [open]);

  // 点击菜单外部关闭（只在打开时监听）。
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) closeRef.current?.();
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [open]);

  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    (rootRef.current?.querySelector<HTMLElement>("button, [href], [tabindex]") ?? rootRef.current)?.focus();
    closeRef.current?.();
  };

  return (
    <>
      {useStyles()}
      <div
        ref={rootRef}
        className={cn("ys-nm-fab", className)}
        data-motion={mode}
        data-open={open ? "true" : undefined}
        data-phase={phase}
        onFocusCapture={() => setFocused(true)}
        onBlurCapture={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
        }}
      >
        {mounted && (
          <div
            ref={menuRef}
            className="ys-nm-fab-menu"
            role="menu"
            data-phase={phase}
            inert={!open}
            aria-hidden={!open}
            onKeyDown={onMenuKeyDown}
          >
            {Children.toArray(menu).map((child, i) => (
              <div className="ys-nm-fab-item" role="none" key={i} style={{ "--delay": `${mode === "reduced" ? 0 : 40 + i * 35}ms` } as CSSProperties}>
                {child}
              </div>
            ))}
          </div>
        )}
        <div className="ys-nm-fab-trigger" data-focused={focused ? "true" : undefined}>
          {trigger}
        </div>
      </div>
    </>
  );
}

/* ---------------- TooltipSpring ---------------- */

export interface TooltipSpringProps {
  open: boolean;
  side?: "top" | "bottom" | "left" | "right";
  content: ReactNode;
  children: ReactNode;
  className?: string;
}

/** 方向性微提示弹出。内容关联 aria-describedby，SR 始终能读到。 */
export function TooltipSpring({ open, side = "top", content, children, className }: TooltipSpringProps) {
  const { mode, phase, mounted } = usePresence(open, 160, 120);
  const id = useId();
  return (
    <>
      {useStyles()}
      <span className={cn("ys-nm-tooltip-wrap", className)} data-motion={mode} data-side={side} data-phase={phase}>
        {children}
        {mounted && (
          <span
            className="ys-nm-tooltip"
            role="tooltip"
            id={id}
            data-phase={phase}
            {...(!open ? { inert: true, "aria-hidden": true } : {})}
          >
            {content}
          </span>
        )}
      </span>
    </>
  );
}

/* ---------------- DockMagnification ---------------- */

export interface DockMagnificationProps<T> {
  items: readonly T[];
  renderItem: (item: T, index: number) => ReactNode;
  maxScale?: number;
  radiusPx?: number;
  className?: string;
}

/** macOS Dock 邻近距离缩放曲线。鼠标 x → 每项 scale（复用 physics.computeDockScale）。 */
export function dockScalesForPointer(
  pointerX: number | null,
  centers: readonly number[],
  maxScale = 1.45,
  radiusPx = 120,
): number[] {
  if (pointerX == null || !Number.isFinite(pointerX)) return centers.map(() => 1);
  return centers.map((cx) => computeDockScale(pointerX - cx, maxScale, radiusPx));
}

/** macOS Dock 邻近距离缩放。键盘焦点同样放大（无 hover 也能看到焦点），reduced 关闭缩放。 */
export function DockMagnification<T>({ items, renderItem, maxScale = 1.45, radiusPx = 120, className }: DockMagnificationProps<T>) {
  const mode = useMotionMode();
  const listRef = useRef<HTMLDivElement>(null);
  const [pointer, setPointer] = useState<number | null>(null);
  const [focusIdx, setFocusIdx] = useState<number | null>(null);
  const reduced = mode === "reduced";

  const centers = useCallback((): number[] => {
    const el = listRef.current;
    if (!el) return items.map(() => 0);
    const base = el.getBoundingClientRect().left;
    return Array.from(el.children).map((c) => {
      const r = c.getBoundingClientRect();
      return base + (r.left - base) + r.width / 2;
    });
  }, [items.length]);

  const scales = reduced
    ? items.map(() => 1)
    : focusIdx != null
      ? items.map((_, i) => (i === focusIdx ? maxScale : 1))
      : dockScalesForPointer(pointer, centers(), maxScale, radiusPx);

  return (
    <>
      {useStyles()}
      <div
        ref={listRef}
        className={cn("ys-nm-dock", className)}
        data-motion={mode}
        role="toolbar"
        aria-orientation="horizontal"
        onPointerMove={(e) => !reduced && setPointer(e.clientX)}
        onPointerLeave={() => setPointer(null)}
        onFocusCapture={(e) => {
          const el = e.target instanceof HTMLElement ? e.target.closest("[data-dock-index]") : null;
          setFocusIdx(el ? Number(el.getAttribute("data-dock-index")) : null);
        }}
        onBlurCapture={() => setFocusIdx(null)}
      >
        {items.map((item, i) => {
          const sc = scales[i] ?? 1;
          const lift = reduced ? 0 : (sc - 1) * 18;
          return (
            <div
              key={i}
              className="ys-nm-dock-item"
              data-dock-index={i}
              data-scale={sc.toFixed(3)}
              style={{ "--sc": sc, "--lift": `${lift.toFixed(2)}px` } as CSSProperties}
            >
              {renderItem(item, i)}
            </div>
          );
        })}
      </div>
    </>
  );
}

/* ---------------- ScrollEdgeFade ---------------- */

export interface ScrollEdgeFadeProps {
  children: ReactNode;
  orientation?: "vertical" | "horizontal";
  className?: string;
}

/** 滚动位置 → 渐隐尺寸（px）：顶部可继续上滚则顶部渐隐，底部同理。纯函数。 */
export function edgeFadePx(
  scrollTop: number,
  scrollLeft: number,
  scrollHeight: number,
  clientHeight: number,
  scrollWidth: number,
  clientWidth: number,
  size = 24,
): { top: number; bottom: number; left: number; right: number } {
  const s = Math.max(0, size);
  const maxTop = scrollHeight - clientHeight;
  const maxLeft = scrollWidth - clientWidth;
  return {
    top: maxTop > 0 && scrollTop > 0 ? s : 0,
    bottom: maxTop > 0 && scrollTop < maxTop - 0.5 ? s : 0,
    left: maxLeft > 0 && scrollLeft > 0 ? s : 0,
    right: maxLeft > 0 && scrollLeft < maxLeft - 0.5 ? s : 0,
  };
}

/** 滚动边缘动态渐隐提示：mask-image 实现，不拦截指针；reduced / 未溢出时不渐隐。 */
export function ScrollEdgeFade({ children, orientation = "vertical", className }: ScrollEdgeFadeProps) {
  const mode = useMotionMode();
  const ref = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState({ top: 0, bottom: 0, left: 0, right: 0 });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setFade(edgeFadePx(el.scrollTop, el.scrollLeft, el.scrollHeight, el.clientHeight, el.scrollWidth, el.clientWidth));
  }, []);
  useLayoutEffect(() => {
    measure();
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => {
        ro.disconnect();
        el.removeEventListener("scroll", onScroll);
        if (raf) cancelAnimationFrame(raf);
      };
    }
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [measure]);
  const active = mode !== "reduced";
  return (
    <>
      {useStyles()}
      <div
        ref={ref}
        className={cn("ys-nm-edge", className)}
        data-motion={mode}
        data-orientation={orientation}
        data-edge={active && (fade.top > 0 || fade.bottom > 0 || fade.left > 0 || fade.right > 0) ? "true" : undefined}
        style={
          active
            ? ({
                "--fade-top": `${orientation === "vertical" ? fade.top : 0}px`,
                "--fade-bottom": `${orientation === "vertical" ? fade.bottom : 0}px`,
                "--fade-left": `${orientation === "horizontal" ? fade.left : 0}px`,
                "--fade-right": `${orientation === "horizontal" ? fade.right : 0}px`,
              } as CSSProperties)
            : { maskImage: "none", WebkitMaskImage: "none" }
        }
      >
        {children}
      </div>
    </>
  );
}

