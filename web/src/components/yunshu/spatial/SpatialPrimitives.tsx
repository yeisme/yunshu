import { useState, type ReactNode } from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";
import { formatChineseMagnitudeHint } from "@/components/yunshu/balance/asset-presets";
import { cn } from "@/lib/utils";

export interface SpatialCardProps {
  children: ReactNode;
  variant?: "default" | "hero" | "well";
  padding?: "compact" | "default" | "hero";
  interactive?: boolean;
  className?: string;
  "data-testid"?: string;
}

const PAD_CLASS: Record<NonNullable<SpatialCardProps["padding"]>, string> = {
  compact: "p-4 max-md:p-3",
  default: "p-5 max-md:p-4",
  hero: "p-6 max-md:p-4",
};

/**
 * UI-SPATIAL-V2 统一空间卡片容器：
 * - default：一级 Bento 悬浮卡（16px 圆角 + 物理阴影 + 深色 1px 折光）
 * - hero：焦点主卡（20px 圆角 + 极轻径向柔光烘托大号数字）
 * - well：次级轻槽（表单折叠组、KPI 副块、引导预设区）
 */
export function SpatialCard({
  children,
  variant = "default",
  padding = "default",
  interactive = false,
  className,
  "data-testid": testId,
}: SpatialCardProps) {
  return (
    <div
      data-slot="spatial-card"
      data-testid={testId}
      className={cn(
        "min-w-0 max-w-full",
        variant === "hero" && "ys-spatial-hero rounded-[20px]",
        variant === "default" && "ys-spatial-card rounded-2xl",
        variant === "well" && "ys-spatial-well rounded-xl",
        interactive && variant !== "well" && "ys-spatial-card-interactive",
        PAD_CLASS[padding],
        className,
      )}
    >
      {children}
    </div>
  );
}

export interface SpatialSegmentOption<T extends string> {
  value: T;
  label: string;
  icon?: LucideIcon;
  badge?: number | string;
}

/** Apple 级分段控制器（用于「周期与目标」「规划与工具」等单页平滑切换） */
export function SpatialSegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className,
  "data-testid": testId,
}: {
  options: readonly SpatialSegmentOption<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  className?: string;
  "data-testid"?: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      data-testid={testId}
      data-horizontal-scroll="true"
      data-mobile-scroll={testId || "spatial-segment"}
      className={cn("ys-spatial-segment ys-scrollbar-none max-w-full overflow-x-auto", className)}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        const Icon = opt.icon;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={active}
            data-active={active ? "true" : "false"}
            data-testid={testId ? `${testId}-${opt.value}` : undefined}
            onClick={() => onChange(opt.value)}
            className="ys-spatial-segment-btn shrink-0 cursor-pointer whitespace-nowrap max-sm:gap-1 max-sm:px-2 max-sm:text-xs"
          >
            {Icon && <Icon className="size-3.5 shrink-0 max-[400px]:hidden" strokeWidth={1.8} aria-hidden="true" />}
            <span>{opt.label}</span>
            {opt.badge !== undefined && opt.badge !== 0 && (
              <span className="num rounded-full bg-primary/12 px-1.5 py-0.5 text-[11px] leading-none font-semibold text-primary">
                {opt.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

const CURRENCY_SYMBOL: Record<string, string> = {
  CNY: "¥",
  USD: "$",
  HKD: "HK$",
  EUR: "€",
  JPY: "¥",
  GBP: "£",
  SGD: "S$",
  AUD: "A$",
  CAD: "C$",
};

/** 弹窗顶部大号 Hero 金额输入框（零原生 spinner + 实时中文数量级提示） */
export function SpatialAmountInput({
  id,
  label,
  value,
  onChange,
  onBlur,
  currency = "CNY",
  placeholder = "0.00",
  error,
  errorId,
  errorTestId,
  hint,
  disabled,
  autoFocus,
  "data-testid": testId,
}: {
  id?: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  currency?: string;
  placeholder?: string;
  error?: string;
  errorId?: string;
  errorTestId?: string;
  hint?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  "data-testid"?: string;
}) {
  const sym = CURRENCY_SYMBOL[currency.toUpperCase()] ?? `${currency} `;
  const magnitudeHint = formatChineseMagnitudeHint(value);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
          {label}
        </label>
        <span className="num text-xs font-medium text-primary">
          {magnitudeHint ?? hint ?? ""}
        </span>
      </div>
      <div
        className={cn(
          "ys-amount-hero-wrap flex items-baseline gap-2 px-4 py-3",
          error && "border-destructive",
        )}
      >
        <span className="num shrink-0 text-xl font-semibold text-muted-foreground select-none">
          {sym}
        </span>
        <input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          placeholder={placeholder}
          disabled={disabled}
          autoFocus={autoFocus}
          data-testid={testId}
          aria-invalid={Boolean(error)}
          aria-describedby={error && errorId ? errorId : undefined}
          className="num w-full min-w-0 rounded-md bg-transparent text-3xl leading-none font-semibold tracking-tight text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none placeholder:text-muted-foreground/45 disabled:opacity-50"
        />
        <span className="shrink-0 rounded-md bg-muted px-2 py-0.5 font-mono text-[11px] font-medium text-muted-foreground">
          {currency.toUpperCase()}
        </span>
      </div>
      {error && (
        <p id={errorId} role="alert" data-testid={errorTestId} className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** 渐进披露折叠块：把低频高级字段干净收进「更多设置 ▾」，根治 ERP 表单疲劳 */
export function SpatialCollapsibleSection({
  title,
  summary,
  defaultOpen = false,
  children,
  className,
  "data-testid": testId,
}: {
  title: string;
  summary?: string;
  defaultOpen?: boolean;
  children: ReactNode;
  className?: string;
  "data-testid"?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div
      data-testid={testId}
      className={cn("ys-spatial-well overflow-hidden rounded-xl", className)}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-10 w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-foreground/[0.03]"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span>{title}</span>
          {!open && summary && (
            <span className="truncate font-normal text-muted-foreground">· {summary}</span>
          )}
        </span>
        <ChevronDown
          className={cn(
            "size-4 shrink-0 text-muted-foreground transition-transform duration-150",
            open && "rotate-180",
          )}
          aria-hidden="true"
        />
      </button>
      {open && (
        <div className="flex flex-col gap-3 border-t border-border-hairline px-3.5 py-3.5">
          {children}
        </div>
      )}
    </div>
  );
}

/** 温润精致的引导空态（告别死黑死灰大块） */
export function SpatialEmptyState({
  icon: Icon,
  title,
  description,
  actions,
  presets,
  className,
  "data-testid": testId,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  actions?: ReactNode;
  presets?: ReactNode;
  className?: string;
  "data-testid"?: string;
}) {
  return (
    <SpatialCard
      variant="hero"
      padding="hero"
      data-testid={testId}
      className={cn("flex flex-col items-center justify-center gap-4 text-center", className)}
    >
      <div className="flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
        <Icon className="size-6" strokeWidth={1.75} aria-hidden="true" />
      </div>
      <div className="flex max-w-md flex-col gap-1.5">
        <h2 className="text-base font-semibold text-foreground">{title}</h2>
        <p className="text-sm leading-relaxed text-muted-foreground">{description}</p>
      </div>
      {presets && <div className="w-full max-w-xl pt-1">{presets}</div>}
      {actions && <div className="flex flex-wrap items-center justify-center gap-2 pt-1">{actions}</div>}
    </SpatialCard>
  );
}
