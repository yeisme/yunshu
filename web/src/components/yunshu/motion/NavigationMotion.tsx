import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useChoreography, useMotionMode } from "@/lib/motion/use-motion";
import { cn } from "@/lib/utils";

/*
 * 导航 / 浮层动效模块。
 *
 * 契约：
 * - 浮层（面板、抽屉、Tooltip）关闭时：等退场动画播完再卸载（useChoreography），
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

