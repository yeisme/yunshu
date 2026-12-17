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
import { SubNav } from "@/components/yunshu/kit/SubNav";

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

/** 渲染在 56px 顶栏内部的单行分段导航（UI-SYSTEM-V3 SubNav sm 档）；无注册项时返回 null。 */
export function TopbarSubnavSlot({ className }: { className?: string }) {
  const state = useContext(TopbarSubnavStateContext);

  if (!state || state.items.length === 0) return null;

  return (
    <SubNav
      size="sm"
      ariaLabel={state.ariaLabel}
      testId="topbar-subnav-slot"
      className={className}
      value={state.activeId}
      onChange={(id) => state.onChange(id)}
      options={state.items.map((item) => ({
        value: item.id,
        label: item.label,
        icon: item.icon,
        badge: item.badge,
        disabled: item.disabled,
        testId: item.testId ?? `topbar-subnav-${item.id}`,
      }))}
    />
  );
}
