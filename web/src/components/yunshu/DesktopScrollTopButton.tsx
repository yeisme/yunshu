import { useEffect, useState } from "react";
import { ArrowUp } from "lucide-react";
import { useDockedInspectorReservePx } from "@/lib/workspace-layout";
import { cn } from "@/lib/utils";

export interface DesktopScrollTopButtonProps {
  /** 出现阈值（px），默认 360 */
  thresholdPx?: number;
  /** 基础右侧边距（px），默认 24，右抽屉停靠时自动叠加 useDockedInspectorReservePx() */
  baseRightPx?: number;
  className?: string;
}

function prefersReducedMotion(): boolean {
  if (typeof document !== "undefined" && document.documentElement.dataset.motion === "reduced") {
    return true;
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
  return false;
}

/**
 * 桌面端克制磨砂「回到顶部」悬浮胶囊（v2.2）：
 * - 当 window.scrollY > 360 时平滑显现，点击回到页面顶部（尊重 prefers-reduced-motion）；
 * - 当右侧 Inspector 处于并排停靠态时，自动通过 useDockedInspectorReservePx() 向左平滑避让，绝不遮挡或重叠。
 */
export function DesktopScrollTopButton({
  thresholdPx = 360,
  baseRightPx = 24,
  className,
}: DesktopScrollTopButtonProps) {
  const [visible, setVisible] = useState(false);
  const dockedReservePx = useDockedInspectorReservePx();

  useEffect(() => {
    if (typeof window === "undefined") return;
    const sync = () => {
      setVisible(window.scrollY > thresholdPx);
    };
    sync();
    window.addEventListener("scroll", sync, { passive: true });
    return () => {
      window.removeEventListener("scroll", sync);
    };
  }, [thresholdPx]);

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
      data-testid="desktop-scroll-top-btn"
      data-visible={visible ? "true" : "false"}
      tabIndex={visible ? 0 : -1}
      aria-hidden={!visible || undefined}
      onClick={handleScrollTop}
      style={{ right: `${baseRightPx + dockedReservePx}px` }}
      className={cn(
        "fixed bottom-6 z-40 hidden h-9 items-center gap-1.5 rounded-full border border-border bg-popover/90 px-3 text-xs font-medium text-foreground shadow-md backdrop-blur-md transition-[opacity,transform,right,background-color] duration-200 hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:inline-flex",
        visible ? "pointer-events-auto translate-y-0 opacity-100" : "pointer-events-none translate-y-2 opacity-0",
        className,
      )}
    >
      <ArrowUp className="size-3.5 text-muted-foreground" aria-hidden="true" />
      <span>回到顶部</span>
    </button>
  );
}
