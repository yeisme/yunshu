import { useLayoutEffect, useRef, type ComponentType, type KeyboardEvent } from "react";
import { cn } from "@/lib/utils";

export interface SubNavOption<T extends string> {
  value: T;
  label: string;
  /** lucide 图标或同签名组件 */
  icon?: ComponentType<{ className?: string; strokeWidth?: number; "aria-hidden"?: boolean }>;
  badge?: number | string | null;
  disabled?: boolean;
  /** 覆盖默认 testId（默认 `${testId}-${value}`） */
  testId?: string;
}

export interface SubNavProps<T extends string> {
  options: readonly SubNavOption<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  /** sm：顶栏 28px；md：页内 32px */
  size?: "sm" | "md";
  /** 窄屏拉满宽度、选项等分 */
  stretch?: boolean;
  className?: string;
  testId?: string;
}

/** 点击与键盘共用同一条选中路径。受控值临时失效时，首个可用项仍可通过 Tab 进入。 */
export function createSubNavControls<T extends string>(
  options: readonly SubNavOption<T>[],
  value: T,
  onChange: (next: T) => void,
  focus: (next: T) => void,
) {
  const enabled = options.filter((option) => !option.disabled);
  const tabStop = enabled.some((option) => option.value === value) ? value : enabled[0]?.value;
  function select(option: SubNavOption<T>) {
    if (!option.disabled && option.value !== value) onChange(option.value);
  }
  function move(event: Pick<KeyboardEvent, "key" | "preventDefault">, current: T) {
    const index = enabled.findIndex((option) => option.value === current);
    if (index < 0) return;
    let target: SubNavOption<T> | undefined;
    switch (event.key) {
      case "ArrowRight":
      case "ArrowDown":
        target = enabled[(index + 1) % enabled.length];
        break;
      case "ArrowLeft":
      case "ArrowUp":
        target = enabled[(index - 1 + enabled.length) % enabled.length];
        break;
      case "Home":
        target = enabled[0];
        break;
      case "End":
        target = enabled.at(-1);
        break;
    }
    if (!target) return;
    event.preventDefault();
    focus(target.value);
    select(target);
  }
  return { tabStop, select, move };
}

/**
 * 二级切换（UI-SYSTEM-V3 §2.2「SubNav」）：全站唯一的分段控件，顶栏插槽与页内共用。
 * 选中胶囊随选项弹簧滑动（微交互），方向键 / Home / End 在选项间移动并切换（roving tabindex）。
 */
export function SubNav<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = "md",
  stretch = false,
  className,
  testId,
}: SubNavProps<T>) {
  const wrap = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLSpanElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  // 顶栏滚动时会重新构造 options，只有增删、重排才需要重新订阅尺寸。
  const order = JSON.stringify(options.map((option) => option.value));

  useLayoutEffect(() => {
    const node = wrap.current;
    const indicator = pill.current;
    if (!node || !indicator) return;
    const active = buttons.current.get(value);
    if (!active) {
      indicator.hidden = true;
      return;
    }
    const measure = () => {
      // 以滚动容器为坐标系，按压缩放与横向滚动都不影响测量。
      const { offsetLeft, offsetWidth } = active;
      const width = node.clientWidth;
      if (!width || !offsetWidth) {
        indicator.hidden = true;
        return;
      }
      indicator.style.setProperty("--pill-x", `${offsetLeft}px`);
      indicator.style.setProperty("--pill-scale", String(offsetWidth / width));
      indicator.hidden = false;
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    // 字体或前面选项的徽标变宽时，容器与当前选项可能都没有变宽。
    for (const button of buttons.current.values()) observer.observe(button);
    return () => observer.disconnect();
  }, [value, order, size, stretch]);

  const { tabStop, move, select } = createSubNavControls(options, value, onChange, (next) => {
    buttons.current.get(next)?.focus();
  });

  return (
    <div
      ref={wrap}
      role="tablist"
      aria-label={ariaLabel}
      data-testid={testId}
      data-size={size}
      data-stretch={stretch ? "true" : undefined}
      data-horizontal-scroll="true"
      data-mobile-scroll={testId ?? "subnav"}
      className={cn("ys-subnav ys-scrollbar-none", className)}
    >
      <span ref={pill} hidden aria-hidden="true" className="ys-subnav-pill" />
      {options.map((opt) => {
        const active = opt.value === value;
        const Icon = opt.icon;
        return (
          <button
            key={opt.value}
            ref={(node) => {
              if (node) buttons.current.set(opt.value, node);
              else buttons.current.delete(opt.value);
            }}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={opt.value === tabStop ? 0 : -1}
            disabled={opt.disabled}
            data-active={active ? "true" : "false"}
            data-testid={opt.testId ?? (testId ? `${testId}-${opt.value}` : undefined)}
            onClick={() => select(opt)}
            onKeyDown={(e) => move(e, opt.value)}
            className="ys-subnav-btn"
          >
            {Icon ? <Icon className="size-3.5 shrink-0 max-[400px]:hidden" strokeWidth={1.75} aria-hidden /> : null}
            <span>{opt.label}</span>
            {opt.badge != null && opt.badge !== "" && opt.badge !== 0 ? (
              <span className="ys-subnav-badge num">{opt.badge}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
