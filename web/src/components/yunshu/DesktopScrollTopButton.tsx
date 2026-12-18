import { useEffect, useState } from "react";
import { ArrowUp } from "lucide-react";
import { useDockedInspectorReservePx } from "@/lib/workspace-layout";
import { cn } from "@/lib/utils";

export interface DesktopScrollTopButtonProps {
  /** 出现阈值（px），默认 480 */
  thresholdPx?: number;
  /** 基础右侧边距（px），默认 16，右抽屉停靠时自动叠加 useDockedInspectorReservePx() */
  baseRightPx?: number;
  className?: string;
}

const BUTTON_SIZE_PX = 36;
const BUTTON_BOTTOM_PX = 16;
const COLLISION_PAD_PX = 8;
const INTERACTIVE_SELECTOR =
  'button, a[href], input, select, textarea, [role="button"], [role="combobox"], [data-testid="subs-list-toolbar"]';

function prefersReducedMotion(): boolean {
  if (typeof document !== "undefined" && document.documentElement.dataset.motion === "reduced") {
    return true;
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
  return false;
}

function rectsOverlap(
  a: { left: number; top: number; right: number; bottom: number },
  b: DOMRect,
  pad: number,
): boolean {
  return !(
    a.right + pad <= b.left ||
    a.left - pad >= b.right ||
    a.bottom + pad <= b.top ||
    a.top - pad >= b.bottom
  );
}

/** 检测悬浮回顶按钮是否会与主内容区内可见的交互控件（如工具栏按钮、行尾操作菜单）重叠 */
function wouldOverlapMainControl(rightPx: number): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  const main = document.querySelector("#main");
  if (!main) return false;
  const btnRect = {
    right: window.innerWidth - rightPx,
    left: window.innerWidth - rightPx - BUTTON_SIZE_PX,
    bottom: window.innerHeight - BUTTON_BOTTOM_PX,
    top: window.innerHeight - BUTTON_BOTTOM_PX - BUTTON_SIZE_PX,
  };
  for (const el of main.querySelectorAll<HTMLElement>(INTERACTIVE_SELECTOR)) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.bottom < btnRect.top - COLLISION_PAD_PX || r.top > btnRect.bottom + COLLISION_PAD_PX) continue;
    if (rectsOverlap(btnRect, r, COLLISION_PAD_PX)) return true;
  }
  return false;
}

/**
 * 桌面端克制磨砂「回到顶部」悬浮图标按钮：
 * - 长页面滚动超过首屏后右下角显现，点击平滑回到顶部（尊重 prefers-reduced-motion）；
 * - 实时避让主内容区内的底部/右侧按钮（例如「+ 新建订阅」或行尾菜单），有重叠风险时自动隐退不遮挡；
 * - 右侧检视器并排停靠时自动向左让位。
 */
export function DesktopScrollTopButton({
  thresholdPx = 480,
  baseRightPx = 16,
  className,
}: DesktopScrollTopButtonProps) {
  const [visible, setVisible] = useState(false);
  const [occluded, setOccluded] = useState(false);
  const dockedReservePx = useDockedInspectorReservePx();
  const rightPx = baseRightPx + dockedReservePx;

  useEffect(() => {
    if (typeof window === "undefined") return;
    let rafId = 0;
    const evaluate = () => {
      rafId = 0;
      const scrollable = document.documentElement.scrollHeight - window.innerHeight;
      const shouldShow = scrollable > 240 && window.scrollY > thresholdPx;
      if (!shouldShow) {
        setVisible(false);
        setOccluded(false);
        return;
      }
      const blocked = wouldOverlapMainControl(rightPx);
      setOccluded(blocked);
      setVisible(!blocked);
    };
    const schedule = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(evaluate);
    };
    evaluate();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [thresholdPx, rightPx]);

  const handleScrollTop = () => {
    if (typeof window === "undefined") return;
    window.scrollTo({
      top: 0,
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
  };

  return (
    <button
      type="button"
      aria-label="回到顶部"
      title="回到顶部"
      data-testid="desktop-scroll-top-btn"
      data-visible={visible ? "true" : "false"}
      data-occluded={occluded ? "true" : "false"}
      tabIndex={visible ? 0 : -1}
      aria-hidden={!visible || undefined}
      onClick={handleScrollTop}
      style={{ right: `${rightPx}px`, bottom: `${BUTTON_BOTTOM_PX}px` }}
      className={cn(
        "fixed z-40 hidden size-9 items-center justify-center rounded-full border border-border bg-popover/90 text-foreground shadow-sm backdrop-blur-md transition-[opacity,transform,right,background-color] duration-200 hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:inline-flex",
        visible ? "pointer-events-auto translate-y-0 opacity-100" : "pointer-events-none translate-y-2 opacity-0",
        className,
      )}
    >
      <ArrowUp className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
      <span className="sr-only">回到顶部</span>
    </button>
  );
}
