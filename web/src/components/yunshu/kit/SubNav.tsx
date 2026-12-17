import { useCallback, useLayoutEffect, useRef, useState, type ComponentType, type KeyboardEvent } from "react";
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
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null);

  const measure = useCallback(() => {
    const el = buttons.current.get(value);
    if (!el) return;
    const next = { x: el.offsetLeft, w: el.offsetWidth };
    setPill((prev) => (prev && prev.x === next.x && prev.w === next.w ? prev : next));
  }, [value]);

  useLayoutEffect(() => {
    measure();
    const node = wrap.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measure());
    observer.observe(node);
    return () => observer.disconnect();
  }, [measure, options.length]);

  const enabled = options.filter((o) => !o.disabled);
  const move = (e: KeyboardEvent<HTMLButtonElement>, current: T) => {
    const idx = enabled.findIndex((o) => o.value === current);
    const target =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? enabled[(idx + 1) % enabled.length]
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? enabled[(idx - 1 + enabled.length) % enabled.length]
          : e.key === "Home"
            ? enabled[0]
            : e.key === "End"
              ? enabled[enabled.length - 1]
              : undefined;
    if (!target) return;
    e.preventDefault();
    buttons.current.get(target.value)?.focus();
    if (target.value !== value) onChange(target.value);
  };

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
      {pill && (
        <span
          aria-hidden="true"
          className="ys-subnav-pill"
          style={{ translate: `${pill.x}px 0`, width: pill.w }}
        />
      )}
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
            tabIndex={active ? 0 : -1}
            disabled={opt.disabled}
            data-active={active ? "true" : "false"}
            data-testid={opt.testId ?? (testId ? `${testId}-${opt.value}` : undefined)}
            onClick={() => {
              if (!opt.disabled && !active) onChange(opt.value);
            }}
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
