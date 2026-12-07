import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { cn } from "@/lib/utils";

/**
 * macOS 56px 顶栏单行内联二级导航插槽（v2.2）：
 * - 页面组件通过 `useTopbarSubnav(items, activeId, onChange)` 声明当前页面的二级标签；
 * - 顶栏中通过 `<TopbarSubnavSlot />` 就地渲染紧凑苹果风分段控制器，避免双重工具栏占用首屏垂直空间。
 */

export interface TopbarSubnavItem {
  readonly id: string;
  readonly label: string;
  readonly badge?: string | number | null;
  readonly icon?: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  readonly disabled?: boolean;
  readonly testId?: string;
}

interface TopbarSubnavState {
  readonly items: readonly TopbarSubnavItem[];
  readonly activeId: string;
  readonly onChange: (id: string) => void;
  readonly ariaLabel: string;
}

interface TopbarSubnavContextValue {
  readonly state: TopbarSubnavState | null;
  readonly setState: (next: TopbarSubnavState | null) => void;
}

const TopbarSubnavContext = createContext<TopbarSubnavContextValue | null>(null);

export function TopbarSubnavProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<TopbarSubnavState | null>(null);
  const value = useMemo<TopbarSubnavContextValue>(() => ({ state, setState }), [state]);
  return <TopbarSubnavContext.Provider value={value}>{children}</TopbarSubnavContext.Provider>;
}

function itemsFingerprint(items: readonly TopbarSubnavItem[]): string {
  return items
    .map((it) => `${it.id}\u0001${it.label}\u0001${it.badge ?? ""}\u0001${it.disabled ? "1" : "0"}\u0001${it.testId ?? ""}`)
    .join("\u0002");
}

/**
 * 在页面中注册顶栏单行二级导航。
 * 组件卸载时自动清空顶栏插槽；若未包裹 `TopbarSubnavProvider` 则安全降级为空操作。
 */
export function useTopbarSubnav(
  items: readonly TopbarSubnavItem[],
  activeId: string,
  onChange: (id: string) => void,
  ariaLabel = "页面二级视图切换",
): void {
  const ctx = useContext(TopbarSubnavContext);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const itemsRef = useRef(items);
  itemsRef.current = items;

  const fingerprint = itemsFingerprint(items);
  const stableOnChange = useCallback((id: string) => {
    onChangeRef.current(id);
  }, []);

  useEffect(() => {
    if (!ctx) return;
    if (itemsRef.current.length === 0) {
      ctx.setState(null);
      return;
    }
    ctx.setState({
      items: itemsRef.current,
      activeId,
      onChange: stableOnChange,
      ariaLabel,
    });
  }, [ctx, fingerprint, activeId, stableOnChange, ariaLabel]);

  useEffect(() => {
    if (!ctx) return;
    return () => {
      ctx.setState(null);
    };
  }, [ctx]);
}

/** 渲染在 56px 顶栏内部的单行分段导航胶囊；无注册项时返回 null。 */
export function TopbarSubnavSlot({ className }: { className?: string }) {
  const ctx = useContext(TopbarSubnavContext);
  const state = ctx?.state ?? null;

  if (!state || state.items.length === 0) return null;

  return (
    <div
      role="tablist"
      aria-label={state.ariaLabel}
      data-testid="topbar-subnav-slot"
      className={cn(
        "ys-spatial-segment inline-flex max-w-full items-center gap-0.5 overflow-x-auto rounded-[10px] border border-border bg-muted/75 p-0.5",
        className,
      )}
    >
      {state.items.map((item) => {
        const active = item.id === state.activeId;
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={item.disabled}
            data-testid={item.testId ?? `topbar-subnav-${item.id}`}
            onClick={() => {
              if (!item.disabled && item.id !== state.activeId) {
                state.onChange(item.id);
              }
            }}
            className={cn(
              "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[8px] px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45",
              active
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {Icon ? <Icon className="size-3.5 shrink-0" aria-hidden /> : null}
            <span>{item.label}</span>
            {item.badge != null && item.badge !== "" ? (
              <span
                className={cn(
                  "num rounded-full px-1.5 py-0.5 text-[11px] leading-none font-medium",
                  active ? "bg-primary/12 text-primary" : "bg-muted text-muted-foreground",
                )}
              >
                {item.badge}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
