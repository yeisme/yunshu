import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { cn } from "@/lib/utils";

/**
 * macOS 56px 顶栏单行内联二级导航插槽（v2.2）：
 * - 页面组件通过 `useTopbarSubnav(items, activeId, onChange)` 声明当前页面的二级标签；
 * - 顶栏中通过 `<TopbarSubnavSlot />` 就地渲染紧凑苹果风分段控制器，避免双重工具栏占用首屏垂直空间。
 * - State 与 Setter 拆分为独立 Context，保证 `useTopbarSubnav` 仅依赖稳定 setter，绝不触发重渲染循环。
 */

export interface TopbarSubnavItem {
  readonly id: string;
  readonly label: string;
  readonly badge?: string | number | null;
  readonly icon?: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  readonly disabled?: boolean;
  readonly testId?: string;
}

export interface TopbarSubnavState {
  readonly items: readonly TopbarSubnavItem[];
  readonly activeId: string;
  readonly onChange: (id: string) => void;
  readonly ariaLabel: string;
  readonly fingerprint: string;
}

type TopbarSubnavSetter = Dispatch<SetStateAction<TopbarSubnavState | null>>;

export const TopbarSubnavStateContext = createContext<TopbarSubnavState | null>(null);
export const TopbarSubnavSetterContext = createContext<TopbarSubnavSetter | null>(null);

export function TopbarSubnavProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<TopbarSubnavState | null>(null);
  return (
    <TopbarSubnavSetterContext.Provider value={setState}>
      <TopbarSubnavStateContext.Provider value={state}>
        {children}
      </TopbarSubnavStateContext.Provider>
    </TopbarSubnavSetterContext.Provider>
  );
}

export function itemsFingerprint(items: readonly TopbarSubnavItem[]): string {
  return items
    .map((it) => `${it.id}\u0001${it.label}\u0001${it.badge ?? ""}\u0001${it.disabled ? "1" : "0"}\u0001${it.testId ?? ""}`)
    .join("\u0002");
}

/** 幂等比对下一帧顶栏导航状态：内容未变时原样返回 prev，避免触发多余提交。 */
export function reconcileTopbarSubnavState(
  prev: TopbarSubnavState | null,
  next: Omit<TopbarSubnavState, "fingerprint"> | null,
): TopbarSubnavState | null {
  if (!next || next.items.length === 0) {
    return prev === null ? prev : null;
  }
  const fingerprint = itemsFingerprint(next.items);
  if (
    prev &&
    prev.fingerprint === fingerprint &&
    prev.activeId === next.activeId &&
    prev.ariaLabel === next.ariaLabel &&
    prev.onChange === next.onChange
  ) {
    return prev;
  }
  return {
    items: next.items,
    activeId: next.activeId,
    onChange: next.onChange,
    ariaLabel: next.ariaLabel,
    fingerprint,
  };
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
  const setState = useContext(TopbarSubnavSetterContext);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const itemsRef = useRef(items);
  itemsRef.current = items;

  const fingerprint = itemsFingerprint(items);
  const stableOnChange = useCallback((id: string) => {
    onChangeRef.current(id);
  }, []);

  useEffect(() => {
    if (!setState) return;
    if (itemsRef.current.length === 0) {
      setState((prev) => reconcileTopbarSubnavState(prev, null));
      return;
    }
    setState((prev) =>
      reconcileTopbarSubnavState(prev, {
        items: itemsRef.current,
        activeId,
        onChange: stableOnChange,
        ariaLabel,
      }),
    );
  }, [setState, fingerprint, activeId, stableOnChange, ariaLabel]);

  useEffect(() => {
    if (!setState) return;
    return () => {
      setState((prev) => reconcileTopbarSubnavState(prev, null));
    };
  }, [setState]);
}

/** 渲染在 56px 顶栏内部的单行分段导航胶囊；无注册项时返回 null。 */
export function TopbarSubnavSlot({ className }: { className?: string }) {
  const state = useContext(TopbarSubnavStateContext);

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
