import type { ReactNode } from "react";
import { useMotionMode } from "@/lib/motion/use-motion";
import { cn } from "@/lib/utils";

/*
 * 文字 / 数字微动效模块。
 *
 * 契约（与 MotionPrimitives 保持一致）：
 * - React 永远持有可访问的终态文本；视觉层 aria-hidden，屏幕阅读器只读到最终值。
 * - 首帧（含 SSR / headless）就是可读终态：动效只做「视觉跟随」，不负责「让内容出现」。
 * - reduced 模式跳过位移与循环，直接呈现终态；不用 scale(0)，不写十六进制色值。
 * - 样式随模块注入（React 19 <style href> 去重），只引用项目令牌，不修改 style.css。
 */

/* ---------------- 模块样式 ---------------- */

const CSS = `
/* 徽章计数交叉淡入：两层交叉，缩放从 0.6 起（不用 scale(0)） */
.ys-tm-badge { position: relative; display: inline-grid; min-width: 1.5em; place-items: center; }
.ys-tm-badge-layer { grid-area: 1 / 1; animation: ys-tm-badge-pop var(--m-pop) var(--ease-spring-pop) both; }
.ys-tm-badge[data-motion="reduced"] .ys-tm-badge-layer { animation: none; }
@keyframes ys-tm-badge-pop { from { opacity: 0; transform: scale(0.6); } to { opacity: 1; transform: scale(1); } }

/* 荧光笔扫过：具体渐变定义在 style.css（符合 visual 契约）。 */
.ys-tm-sweep[data-play="true"] { background-size: 0% 0.52em; animation: ys-tm-sweep var(--m-reveal) var(--ease-out-quart) 80ms forwards; }
.ys-tm-sweep[data-motion="reduced"], .ys-tm-sweep[data-active="true"][data-play="false"] { background-size: 100% 0.52em; animation: none; }
@keyframes ys-tm-sweep { to { background-size: 100% 0.52em; } }

@media (prefers-reduced-motion: reduce) {
  .ys-tm-badge-layer, .ys-tm-sweep { animation: none !important; transform: none !important; }
  .ys-tm-sweep[data-play="true"] { background-size: 100% 0.52em; }
}
`;

/**
 * 模块样式：React 19 的 href+precedence 负责 SSR 去重与提升，同一棵树只会输出一份 <style>。
 * 不用模块级「已注入」标记：那会在 SSR 多次独立渲染间泄漏状态，让后续渲染丢样式。
 */
function useStyles() {
  return <style href="ys-text-motion" precedence="default">{CSS}</style>;
}

/* ---------------- MorphingBadgeCount ---------------- */

export interface MorphingBadgeCountProps {
  count: number;
  max?: number;
  className?: string;
}

/** 99+ 截断；负数与非法值按 0。 */
export function badgeCountLabel(count: number, max = 99): string {
  const c = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
  const m = Number.isFinite(max) ? Math.max(1, Math.trunc(max)) : 99;
  return c > m ? `${m}+` : String(c);
}

/** 徽章数字变化平滑缩放交叉淡入。0 时仍渲染（保持布局稳定），由调用方决定是否隐藏。 */
export function MorphingBadgeCount({ count, max = 99, className }: MorphingBadgeCountProps) {
  const mode = useMotionMode();
  const label = badgeCountLabel(count, max);
  return (
    <>
      {useStyles()}
      <span className={cn("ys-tm-badge num", className)} data-motion={mode} data-zero={label === "0" ? "true" : undefined}>
        <span className="ys-tm-badge-layer" key={label}>{label}</span>
        <span className="sr-only">{label}</span>
      </span>
    </>
  );
}

/* ---------------- HighlightSweep ---------------- */

export interface HighlightSweepProps {
  children: ReactNode;
  active?: boolean;
  className?: string;
}

/** 关键词荧光笔扫过底纹高亮；reduced 时直接显示静态底纹，inactive 时不显示底纹。 */
export function HighlightSweep({ children, active = true, className }: HighlightSweepProps) {
  const mode = useMotionMode();
  const play = active && mode !== "reduced";
  return (
    <>
      {useStyles()}
      <span
        className={cn("ys-tm-sweep", className)}
        data-motion={mode}
        data-active={active ? "true" : undefined}
        data-play={play ? "true" : undefined}
        style={active ? undefined : { backgroundImage: "none" }}
      >
        {children}
      </span>
    </>
  );
}
