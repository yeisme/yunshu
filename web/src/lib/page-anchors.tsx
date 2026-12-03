import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export interface PageAnchorItem {
  id: string;
  label: string;
  icon?: LucideIcon;
}

export interface AnchorRectLike {
  top: number;
  height?: number;
}

export type AnchorRectMap = Record<string, AnchorRectLike | null | undefined>;

const DEFAULT_THRESHOLD_TOP = 148;
const BOTTOM_SNAP_EPSILON = 24;

/**
 * 纯函数：根据当前各分区在视口内的 top 位置与滚动位置计算激活锚点 ID。
 * 供 ScrollSpy 运行时与单元测试共用。
 */
export function resolveActiveAnchorId(
  anchors: readonly Pick<PageAnchorItem, "id">[],
  rects: AnchorRectMap,
  scrollY: number,
  docHeight: number,
  viewportHeight: number,
  thresholdTop: number = DEFAULT_THRESHOLD_TOP,
): string | null {
  if (anchors.length === 0) return null;

  const valid = anchors.filter((a) => {
    const r = rects[a.id];
    return r != null && Number.isFinite(r.top);
  });

  if (valid.length === 0) {
    return anchors[0]?.id ?? null;
  }

  // 页面确有纵向溢出且已滚到底部附近：高亮最后一个有效分区
  if (
    docHeight > viewportHeight + BOTTOM_SNAP_EPSILON &&
    scrollY > 0 &&
    scrollY + viewportHeight >= docHeight - BOTTOM_SNAP_EPSILON
  ) {
    return valid[valid.length - 1]!.id;
  }

  // 回到页面顶部附近且首个分区尚未滚出视野
  const firstRect = rects[valid[0]!.id]!;
  if (scrollY <= 8 && firstRect.top >= 0) {
    return valid[0]!.id;
  }

  let activeId = valid[0]!.id;
  for (const anchor of valid) {
    const rect = rects[anchor.id]!;
    if (rect.top <= thresholdTop) {
      activeId = anchor.id;
    } else {
      break;
    }
  }
  return activeId;
}

interface PageAnchorContextValue {
  anchors: readonly PageAnchorItem[];
  setAnchors: (next: readonly PageAnchorItem[]) => void;
}

const PageAnchorContext = createContext<PageAnchorContextValue | null>(null);

export function PageAnchorProvider({ children }: { children: ReactNode }) {
  const [anchors, setAnchorsState] = useState<readonly PageAnchorItem[]>([]);

  const setAnchors = useCallback((next: readonly PageAnchorItem[]) => {
    setAnchorsState(next);
  }, []);

  const value = useMemo<PageAnchorContextValue>(
    () => ({ anchors, setAnchors }),
    [anchors, setAnchors],
  );

  return <PageAnchorContext.Provider value={value}>{children}</PageAnchorContext.Provider>;
}

/**
 * 页面级分区锚点注册 Hook：挂载 / routeKey 变化时注册，卸载时自动清空避免残留到下一路由。
 */
export function usePageAnchors(anchors: readonly PageAnchorItem[], routeKey?: string): void {
  const ctx = useContext(PageAnchorContext);
  const latestRef = useRef(anchors);
  latestRef.current = anchors;

  const signature = `${routeKey ?? ""}:${anchors.map((a) => `${a.id}\u0000${a.label}`).join("\u0001")}`;

  useEffect(() => {
    if (!ctx) return;
    ctx.setAnchors(latestRef.current);
    return () => {
      ctx.setAnchors([]);
    };
  }, [ctx, signature]);
}

export function resolveAnchorScrollBehavior(): ScrollBehavior {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  }
  return "smooth";
}

/**
 * 粘性分区目录跳转条：仅当当前路由注册 >= 2 个分区时渲染，保持已有无锚点页面布局零变动。
 */
export function PageAnchorBar() {
  const ctx = useContext(PageAnchorContext);
  const anchors = ctx?.anchors ?? [];
  const [activeId, setActiveId] = useState<string | null>(() => anchors[0]?.id ?? null);

  const computeActive = useCallback(() => {
    if (anchors.length < 2) {
      setActiveId(null);
      return;
    }
    const rects: AnchorRectMap = {};
    for (const a of anchors) {
      const el = document.getElementById(a.id);
      if (el) {
        const r = el.getBoundingClientRect();
        rects[a.id] = { top: r.top, height: r.height };
      }
    }
    const doc = document.documentElement;
    const next = resolveActiveAnchorId(
      anchors,
      rects,
      window.scrollY,
      doc.scrollHeight,
      window.innerHeight,
    );
    setActiveId(next);
  }, [anchors]);

  useEffect(() => {
    if (anchors.length < 2) {
      setActiveId(null);
      return;
    }

    let rafId = 0;
    const scheduleUpdate = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        computeActive();
      });
    };

    computeActive();
    window.addEventListener("scroll", scheduleUpdate, { passive: true });
    window.addEventListener("resize", scheduleUpdate, { passive: true });
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
    };
  }, [anchors, computeActive]);

  if (anchors.length < 2) return null;

  const handleJump = (id: string) => {
    setActiveId(id);
    const target = document.getElementById(id);
    if (target) {
      target.scrollIntoView({ behavior: resolveAnchorScrollBehavior(), block: "start" });
    }
  };

  return (
    <div
      data-testid="page-anchor-bar"
      className="sticky top-[calc(3.5rem+env(safe-area-inset-top))] z-20 border-b border-border/70 bg-background/85 px-4 py-1.5 pr-[max(1rem,env(safe-area-inset-right))] pl-[max(1rem,env(safe-area-inset-left))] backdrop-blur-md md:z-10 md:px-6 md:pr-[max(1.5rem,env(safe-area-inset-right))] md:pl-6"
    >
      <nav
        aria-label="页面分区导航"
        data-mobile-scroll="page-anchors"
        className="no-scrollbar flex items-center gap-1.5 overflow-x-auto"
      >
        {anchors.map((item) => {
          const Icon = item.icon;
          const active = activeId === item.id;
          return (
            <button
              key={item.id}
              type="button"
              data-testid={`page-anchor-${item.id}`}
              aria-current={active ? "location" : undefined}
              onClick={() => handleJump(item.id)}
              className={cn(
                "inline-flex h-6 shrink-0 items-center gap-1 rounded-full border px-2.5 text-xs whitespace-nowrap transition-colors max-md:h-8",
                active
                  ? "border-primary/30 bg-primary/12 font-medium text-primary"
                  : "border-transparent bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {Icon && (
                <Icon
                  className={cn("size-3 shrink-0", active ? "text-primary" : "text-muted-foreground")}
                  strokeWidth={1.85}
                  aria-hidden="true"
                  focusable="false"
                />
              )}
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
