import { Fragment, useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { LayoutGrid, Plus } from "@/lib/ink-icons";
import { type LucideIcon } from "lucide-react";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { readMotionMode } from "@/lib/motion/use-motion";
import { cn } from "@/lib/utils";

export interface MobileNavItem<R extends string = string> {
  route: R;
  label: string;
  /** 窄屏底部胶囊与四列宫格用的精简短名（2–3 字，防截断折行） */
  shortLabel?: string;
  icon: LucideIcon;
  group: string;
}

/** 角标数字（同步冲突未读等）：超过 99 显示 99+ */
function CountBubble({ count, className, testId }: { count: number; className?: string; testId?: string }) {
  return (
    <span
      aria-hidden="true"
      data-testid={testId}
      className={cn(
        "num absolute inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 text-2xs leading-none font-semibold text-background",
        className,
      )}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

function DockThumb({ index }: { index: number }) {
  const thumb = useRef<HTMLSpanElement>(null);
  const previous = useRef(index);
  useLayoutEffect(() => {
    if (thumb.current && previous.current !== index) {
      if (readMotionMode() === "expressive") thumb.current.dataset.moving = "true";
      else delete thumb.current.dataset.moving;
    }
    previous.current = index;
  }, [index]);
  return (
    <span ref={thumb} className="ys-dock-thumb" aria-hidden="true">
      <i key={index} />
    </span>
  );
}

/** 窄屏底部胶囊坞：四个常驻页围绕记账按钮，更多页面独立打开。 */
export function MobileTabBar<R extends string>({
  items,
  primary,
  route,
  moreOpen,
  moreBadge = 0,
  onNavigate,
  onOpenMore,
  onQuickEntry,
}: {
  items: readonly MobileNavItem<R>[];
  primary: readonly R[];
  route: R;
  moreOpen: boolean;
  /** 「更多」格上的待处理数（如同步冲突未读）；0 不显示 */
  moreBadge?: number;
  onNavigate: (route: R) => void;
  onOpenMore: () => void;
  onQuickEntry: () => void;
}) {
  const primaryIndex = primary.indexOf(route);
  const inMore = primaryIndex < 0;
  const activeIdx = primaryIndex < 2 ? primaryIndex : primaryIndex + 1;
  const currentLabel = items.find((i) => i.route === route)?.label ?? "";
  const moreBase = inMore ? `更多页面（当前：${currentLabel}）` : "更多页面";
  return (
    <nav
      data-testid="mobile-tabbar"
      aria-label="主导航（窄屏）"
      className="mobile-tabbar ys-dock md:hidden"
    >
      <div className="ys-dock-capsule ys-liquid-glass" style={{ "--active-idx": activeIdx } as CSSProperties}>
        {!inMore && <DockThumb index={activeIdx} />}
        <ul>
          {primary.map((r) => {
            const item = items.find((i) => i.route === r);
            if (!item) return null;
            const active = route === r;
            const Icon = item.icon;
            const displayLabel = item.shortLabel ?? item.label;
            return (
              <Fragment key={r}>
                {r === primary[2] && (
                  <li className="grid place-items-center">
                    <button type="button" aria-label="快速记一笔" aria-haspopup="dialog" onClick={onQuickEntry}
                      className="ys-dock-add" data-testid="mobile-quick-entry">
                      <Plus className="size-6" strokeWidth={2.25} aria-hidden="true" />
                    </button>
                  </li>
                )}
                <li className="min-w-0">
                  <button
                    type="button"
                    data-testid={`mobile-tab-${r}`}
                    aria-current={active ? "page" : undefined}
                    aria-label={displayLabel !== item.label ? item.label : undefined}
                    onClick={() => onNavigate(r)}
                    className="mobile-tab ys-dock-tab h-12 text-2xs leading-none font-medium"
                  >
                    <Icon className="size-5 shrink-0" strokeWidth={active ? 2 : 1.6} aria-hidden="true" />
                    <span className="max-w-full truncate">{displayLabel}</span>
                  </button>
                </li>
              </Fragment>
            );
          })}
        </ul>
      </div>
      <button
        type="button"
        data-testid="mobile-tab-more"
        data-active={inMore ? "true" : "false"}
        aria-haspopup="dialog"
        aria-expanded={moreOpen}
        aria-label={moreBadge > 0 ? `${moreBase}，${moreBadge} 条同步冲突未读` : moreBase}
        onClick={onOpenMore}
        className="mobile-tab ys-dock-orb ys-liquid-glass h-12 text-2xs leading-none font-medium"
      >
        <span className="relative inline-flex">
          <LayoutGrid className="size-5 shrink-0" strokeWidth={inMore ? 2 : 1.6} aria-hidden="true" />
          {moreBadge > 0 && <CountBubble count={moreBadge} testId="mobile-tab-more-badge" className="-top-1.5 -right-2.5" />}
        </span>
        <span className="max-w-full truncate">更多</span>
      </button>
    </nav>
  );
}

/**
 * 「更多」底部抽屉（vaul）：可下滑收起、点遮罩收起、Esc 收起。
 * 九个页面按侧栏同样的「钱 / 规划 / 生活」分组铺成 4 列宫格（每格 ≥ 72px 高），
 * 桌面顶栏里的数据集切换、运行时状态在窄屏收进这里（children）。
 */
export function MobileMoreDrawer<R extends string>({
  open,
  onOpenChange,
  items,
  route,
  onNavigate,
  badges,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: readonly MobileNavItem<R>[];
  route: R;
  onNavigate: (route: R) => void;
  /** 各页格子右上角的待处理数（如设置页的同步冲突未读）；0 / 缺省不显示 */
  badges?: Partial<Record<R, number>>;
  children?: ReactNode;
}) {
  const groups = [...new Set(items.map((i) => i.group))];
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent data-testid="mobile-more-sheet" className="md:hidden">
        <DrawerHeader className="px-4 pt-3 pb-1 text-left">
          <DrawerTitle className="text-left text-base font-semibold">全部页面</DrawerTitle>
          <DrawerDescription className="text-left text-xs">下滑或点空白处收起</DrawerDescription>
        </DrawerHeader>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          {groups.map((g) => (
            <section key={g} aria-label={g} className="pt-3">
              <h3 className="px-0.5 pb-2 text-xs font-medium text-muted-foreground">{g}</h3>
              <ul className="grid grid-cols-4 gap-2">
                {items
                  .filter((i) => i.group === g)
                  .map((item) => {
                    const active = item.route === route;
                    const Icon = item.icon;
                    const badge = badges?.[item.route] ?? 0;
                    const displayLabel = item.shortLabel ?? item.label;
                    return (
                      <li key={item.route} className="min-w-0">
                        <button
                          type="button"
                          data-testid={`mobile-more-route-${item.route}`}
                          aria-current={active ? "page" : undefined}
                          aria-label={displayLabel !== item.label ? item.label : undefined}
                          onClick={() => onNavigate(item.route)}
                          className={cn(
                            "relative flex h-[4.5rem] w-full min-w-0 flex-col items-center justify-center gap-1.5 rounded-xl border px-1 text-xs transition-colors",
                            active
                              ? "border-primary/50 bg-primary/10 font-medium text-foreground"
                              : "border-border bg-background text-foreground active:bg-muted",
                          )}
                        >
                          <Icon
                            className={cn("size-5 shrink-0", active ? "text-primary" : "text-muted-foreground")}
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                          <span className="max-w-full truncate leading-tight">{displayLabel}</span>
                          {badge > 0 && (
                            <>
                              <CountBubble count={badge} testId={`mobile-more-badge-${item.route}`} className="top-1.5 right-1.5" />
                              <span className="sr-only">，{badge} 条同步冲突未读</span>
                            </>
                          )}
                        </button>
                      </li>
                    );
                  })}
              </ul>
            </section>
          ))}
          {children}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
