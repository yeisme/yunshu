import type { ReactNode } from "react";
import { LayoutGrid, type LucideIcon } from "lucide-react";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { cn } from "@/lib/utils";

export interface MobileNavItem<R extends string = string> {
  route: R;
  label: string;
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
        "num absolute inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 text-[11px] leading-none font-semibold text-background",
        className,
      )}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

/**
 * 窄屏（< 768px）底部标签栏：拇指区 4 个常驻入口 + 「更多」。
 *
 * - 常驻：今日 / 账本 / 目标 / 订阅（高频：看今天、确认账目、盯目标、续费提醒）；其余 5 页收进「更多」抽屉。
 * - 每格整列可点（≥ 78×56px，远超 44pt 触控下限），当前页用强调色 + 加粗图标 + aria-current="page"。
 * - 当前页在「更多」里时，「更多」格同样高亮（data-active），让用户知道自己在哪一组。
 * - 再点一次当前页 = 回到页顶（iOS 惯例），由 onNavigate 处理。
 * - 底部留出 env(safe-area-inset-bottom)，全面屏 Home 指示条不压住标签。
 */
export function MobileTabBar<R extends string>({
  items,
  primary,
  route,
  moreOpen,
  moreBadge = 0,
  onNavigate,
  onOpenMore,
}: {
  items: readonly MobileNavItem<R>[];
  primary: readonly R[];
  route: R;
  moreOpen: boolean;
  /** 「更多」格上的待处理数（如同步冲突未读）；0 不显示 */
  moreBadge?: number;
  onNavigate: (route: R) => void;
  onOpenMore: () => void;
}) {
  const inMore = !primary.includes(route);
  const currentLabel = items.find((i) => i.route === route)?.label ?? "";
  const moreBase = inMore ? `更多页面（当前：${currentLabel}）` : "更多页面";
  return (
    <nav
      data-testid="mobile-tabbar"
      aria-label="主导航（窄屏）"
      className="mobile-tabbar fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 backdrop-blur md:hidden"
    >
      <ul className="mx-auto grid max-w-xl grid-cols-5">
        {primary.map((r) => {
          const item = items.find((i) => i.route === r);
          if (!item) return null;
          const active = route === r;
          const Icon = item.icon;
          return (
            <li key={r} className="min-w-0">
              <button
                type="button"
                data-testid={`mobile-tab-${r}`}
                aria-current={active ? "page" : undefined}
                onClick={() => onNavigate(r)}
                className={cn(
                  "mobile-tab flex h-14 w-full min-w-0 flex-col items-center justify-center gap-1 text-[11px] leading-none font-medium transition-colors",
                  active ? "text-primary" : "text-muted-foreground",
                )}
              >
                <Icon className="size-[1.375rem] shrink-0" strokeWidth={active ? 2 : 1.6} aria-hidden="true" />
                <span className="max-w-full truncate">{item.label}</span>
              </button>
            </li>
          );
        })}
        <li className="min-w-0">
          <button
            type="button"
            data-testid="mobile-tab-more"
            data-active={inMore ? "true" : "false"}
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            aria-label={moreBadge > 0 ? `${moreBase}，${moreBadge} 条同步冲突未读` : moreBase}
            onClick={onOpenMore}
            className={cn(
              "mobile-tab flex h-14 w-full min-w-0 flex-col items-center justify-center gap-1 text-[11px] leading-none font-medium transition-colors",
              inMore || moreOpen ? "text-primary" : "text-muted-foreground",
            )}
          >
            <span className="relative inline-flex">
              <LayoutGrid className="size-[1.375rem] shrink-0" strokeWidth={inMore ? 2 : 1.6} aria-hidden="true" />
              {moreBadge > 0 && <CountBubble count={moreBadge} testId="mobile-tab-more-badge" className="-top-1.5 -right-2.5" />}
            </span>
            <span className="max-w-full truncate">更多</span>
          </button>
        </li>
      </ul>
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
          <DrawerTitle className="text-base font-semibold">全部页面</DrawerTitle>
          <DrawerDescription className="text-xs">按「钱 / 规划 / 生活」分组 · 下滑或点空白处收起</DrawerDescription>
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
                    return (
                      <li key={item.route} className="min-w-0">
                        <button
                          type="button"
                          data-testid={`mobile-more-route-${item.route}`}
                          aria-current={active ? "page" : undefined}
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
                          <span className="max-w-full leading-tight">{item.label}</span>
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
