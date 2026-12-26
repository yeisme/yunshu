import { useEffect, useRef, useState } from "react";
import { Check, RefreshCw } from "@/lib/ink-icons";
import { ArrowDown } from "lucide-react";
import { useWorkspace } from "@/lib/go";
import { useIsMobile } from "@/lib/use-mobile";
import { cn } from "@/lib/utils";

export const EVENT_MOBILE_PULL_REFRESH = "yunshu:mobile-pull-refresh";

const TRIGGER_PX = 68;
const MAX_PULL_PX = 92;

/**
 * 移动端原生手感下拉刷新条：仅在触屏窄屏（<768px）且页面位于顶部且无打开浮层时激活。
 * 松手后刷新本机工作区并派发 `yunshu:mobile-pull-refresh` 供同步层触发增量拉取。
 */
export function MobilePullToRefresh() {
  const isMobile = useIsMobile();
  const { refresh } = useWorkspace();
  const [pullPx, setPullPx] = useState(0);
  const [phase, setPhase] = useState<"idle" | "pulling" | "ready" | "refreshing" | "done">("idle");
  const startYRef = useRef<number | null>(null);
  const pullRef = useRef(0);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isMobile || typeof window === "undefined") return;

    const hasOpenModal = () =>
      Boolean(document.querySelector('[role="dialog"][data-state="open"], [vaul-drawer][data-state="open"]'));

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1 || window.scrollY > 2 || hasOpenModal()) {
        startYRef.current = null;
        return;
      }
      startYRef.current = e.touches[0]?.clientY ?? null;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (startYRef.current == null) return;
      if (window.scrollY > 2) {
        startYRef.current = null;
        pullRef.current = 0;
        setPullPx(0);
        setPhase("idle");
        return;
      }
      const dy = (e.touches[0]?.clientY ?? 0) - startYRef.current;
      if (dy <= 6) {
        pullRef.current = 0;
        setPullPx(0);
        setPhase("idle");
        return;
      }
      const damped = Math.min(MAX_PULL_PX, Math.round(dy * 0.45));
      pullRef.current = damped;
      setPullPx(damped);
      setPhase(damped >= TRIGGER_PX ? "ready" : "pulling");
    };

    const onTouchEnd = () => {
      if (startYRef.current == null) return;
      startYRef.current = null;
      const reached = pullRef.current >= TRIGGER_PX;
      pullRef.current = 0;
      if (!reached) {
        setPullPx(0);
        setPhase("idle");
        return;
      }
      setPullPx(44);
      setPhase("refreshing");
      window.dispatchEvent(new CustomEvent(EVENT_MOBILE_PULL_REFRESH));
      refresh();
      if (timerRef.current != null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        setPhase("done");
        timerRef.current = window.setTimeout(() => {
          setPullPx(0);
          setPhase("idle");
        }, 650);
      }, 450);
    };

    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    window.addEventListener("touchend", onTouchEnd, { passive: true });
    window.addEventListener("touchcancel", onTouchEnd, { passive: true });
    return () => {
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
      window.removeEventListener("touchend", onTouchEnd);
      window.removeEventListener("touchcancel", onTouchEnd);
      if (timerRef.current != null) window.clearTimeout(timerRef.current);
    };
  }, [isMobile, refresh]);

  if (!isMobile || phase === "idle") return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="mobile-pull-refresh"
      style={{ transform: `translate3d(-50%, ${Math.max(8, pullPx - 28)}px, 0)` }}
      className="pointer-events-none fixed top-[calc(3.5rem+env(safe-area-inset-top))] left-1/2 z-30 inline-flex items-center gap-1.5 rounded-full border border-border bg-popover/95 px-3 py-1.5 text-xs font-medium text-foreground shadow-md backdrop-blur-md transition-transform duration-150"
    >
      {phase === "done" ? (
        <>
          <Check className="size-3.5 text-positive" aria-hidden="true" />
          <span>已刷新最新账本</span>
        </>
      ) : phase === "refreshing" ? (
        <>
          <RefreshCw className="size-3.5 text-primary" aria-hidden="true" />
          <span>正在同步刷新…</span>
        </>
      ) : (
        <>
          <ArrowDown
            className={cn("size-3.5 text-muted-foreground transition-transform duration-150", phase === "ready" && "rotate-180 text-primary")}
            aria-hidden="true"
          />
          <span>{phase === "ready" ? "松手立即刷新与同步" : "下拉刷新"}</span>
        </>
      )}
    </div>
  );
}
