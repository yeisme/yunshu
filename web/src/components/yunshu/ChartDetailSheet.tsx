import { useEffect, useRef, type ReactNode } from "react";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  type OverlayWidthTier,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface ChartDrilldownBreakdownItem {
  label: string;
  value: string;
  tone?: "default" | "positive" | "negative" | "warning" | "muted";
}

export type ChartPointStatus =
  | "observed"
  | "open"
  | "no_record"
  | "future"
  | "gap"
  | "partial"
  | "unavailable";

export interface ChartDrilldownPayload<T = unknown> {
  /** 图表标识 */
  chartId?: string;
  /** 标题（如日期、月份、商户、目标名） */
  title: string;
  /** 时间标签（如 2026-11-30、2026-11、第 3 月） */
  time: string;
  /** 主数值可读文本（未知或缺口显示 "—"） */
  value: string;
  /** 原始数值（分或标量，null 表示未知/缺口） */
  rawValue?: number | null;
  /** 单位（如 元、元/月、%） */
  unit?: string;
  /** 数据来源（如 Ledger.Entries · 已确认） */
  source: string;
  /** 数据状态 */
  status: ChartPointStatus;
  /** 状态中文说明 */
  statusLabel: string;
  /** 补充说明（笔数、缺口原因、share_bp 等） */
  note?: string;
  /** 细分构成列表 */
  breakdown?: ChartDrilldownBreakdownItem[];
  /** 公式 / 审计标记 */
  formula?: string;
  /** 原始数据项 */
  raw: T;
}

export type ChartPointSelectHandler<T = unknown> = (
  index: number,
  payload: ChartDrilldownPayload<T>,
) => void;

export interface ChartDetailSheetProps {
  open: boolean;
  onClose: () => void;
  onClosed?: () => void;
  title?: string;
  subtitle?: string;
  /** 抽屉宽度三档：sm=384px（确认类） / md=448px（详情，默认） / lg=640px（复杂表单/月报） */
  size?: OverlayWidthTier;
  /** 点击遮罩是否允许关闭（详情类默认 true；高风险确认类传 false） */
  dismissible?: boolean;
  /** 通用图表下钻载荷：未传自定义 children 时自动渲染结构化明细 */
  payload?: ChartDrilldownPayload | null;
  children?: ReactNode;
  evidence?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

const STATUS_BADGE_STYLE: Record<ChartPointStatus, string> = {
  observed: "border-border bg-muted/50 text-foreground",
  open: "border-[var(--series-accent)]/40 bg-[color-mix(in_oklab,var(--series-accent)_12%,transparent)] text-[var(--series-accent)]",
  no_record: "border-border bg-muted/40 text-muted-foreground",
  future: "border-dashed border-border bg-transparent text-muted-foreground",
  gap: "border-dashed border-warning/60 bg-[var(--state-warning-bg)] text-warning",
  partial: "border-dashed border-warning/60 bg-[var(--state-warning-bg)] text-warning",
  unavailable: "border-border bg-muted/40 text-muted-foreground",
};

const BREAKDOWN_TONE: Record<NonNullable<ChartDrilldownBreakdownItem["tone"]>, string> = {
  default: "text-foreground",
  positive: "text-positive",
  negative: "text-negative",
  warning: "text-warning",
  muted: "text-muted-foreground",
};

/** Shared right-side drilldown surface for chart and summary interactions. */
export function ChartDetailSheet({
  open,
  onClose,
  onClosed,
  title,
  subtitle,
  size = "md",
  dismissible = true,
  payload,
  children,
  evidence,
  actions,
  className,
}: ChartDetailSheetProps) {
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    wasOpenRef.current = open;
  }, [open]);

  const resolvedTitle = title || payload?.title || "数据明细";
  const resolvedSubtitle =
    subtitle ?? (payload ? [payload.time, payload.statusLabel].filter(Boolean).join(" · ") : undefined);

  const isMissingData = payload?.status === "gap" || payload?.status === "unavailable";

  const genericBody = payload ? (
    <div className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-3 rounded-lg border bg-muted/20 p-3.5">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs text-muted-foreground">
            {payload.unit ? `数值（单位：${payload.unit}）` : "数值"}
          </span>
          <span
            className={cn(
              "num text-xl leading-tight font-semibold tracking-tight",
              isMissingData && "text-warning",
            )}
          >
            {isMissingData ? "—" : payload.value}
          </span>
          {isMissingData && (
            <span className="text-xs text-warning">无数据，非 0（来源未覆盖或缺失）</span>
          )}
        </div>
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium",
            STATUS_BADGE_STYLE[payload.status],
          )}
        >
          {isMissingData && (
            <i
              aria-hidden="true"
              className="inline-block size-2.5 rounded-[2px] border border-dashed border-warning/70"
              style={{
                backgroundImage:
                  "repeating-linear-gradient(135deg, color-mix(in oklab, var(--state-warning) 55%, transparent) 0 1px, transparent 1px 4px)",
              }}
            />
          )}
          {payload.statusLabel}
        </span>
      </div>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2.5 rounded-lg border p-3.5 text-sm">
        <dt className="text-muted-foreground">时间</dt>
        <dd className="num text-right font-medium">{payload.time || "—"}</dd>
        <dt className="text-muted-foreground">数值</dt>
        <dd className="num text-right font-medium">{isMissingData ? "—（无数据，非 0）" : payload.value}</dd>
        <dt className="text-muted-foreground">来源</dt>
        <dd className="text-right text-xs leading-5">{payload.source || "无来源可追"}</dd>
        <dt className="text-muted-foreground">状态</dt>
        <dd className="text-right text-xs leading-5 font-medium">{payload.statusLabel}</dd>
        {payload.note && (
          <>
            <dt className="text-muted-foreground">说明</dt>
            <dd className="text-right text-xs leading-5 text-muted-foreground">{payload.note}</dd>
          </>
        )}
      </dl>

      {payload.breakdown && payload.breakdown.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">构成与明细</h3>
          <ul className="divide-y rounded-lg border text-sm">
            {payload.breakdown.map((item, idx) => (
              <li key={`${item.label}-${idx}`} className="flex items-center justify-between gap-3 px-3.5 py-2">
                <span className="min-w-0 truncate text-muted-foreground">{item.label}</span>
                <span
                  className={cn(
                    "num shrink-0 font-medium",
                    BREAKDOWN_TONE[item.tone ?? "default"],
                  )}
                >
                  {item.value}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  ) : (
    <p className="text-sm text-muted-foreground">无数据</p>
  );

  const resolvedEvidence =
    evidence ??
    (payload ? (
      <div className="flex flex-col gap-1 text-xs text-muted-foreground">
        <p>
          {payload.source || "无来源可追"} · {payload.statusLabel}
        </p>
        {payload.formula && <p className="font-mono text-[11px]">口径：{payload.formula}</p>}
      </div>
    ) : undefined);

  const resolvedActions =
    actions ?? (
      <div className="flex w-full items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">只读预览，暂无写操作</span>
        <Button size="sm" variant="outline" onClick={onClose}>
          关闭
        </Button>
      </div>
    );

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next && open) onClose();
      }}
    >
      <SheetContent
        side="right"
        size={size}
        preventOutsideClose={!dismissible}
        className={cn("gap-0", className)}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = openerRef.current;
          setTimeout(() => {
            if (target?.isConnected) target.focus();
            else document.getElementById("main")?.focus();
            onClosed?.();
          }, 0);
        }}
      >
        <SheetHeader className="border-b p-6">
          <SheetTitle className="text-base">{resolvedTitle}</SheetTitle>
          {resolvedSubtitle ? <SheetDescription className="text-xs">{resolvedSubtitle}</SheetDescription> : null}
        </SheetHeader>
        <div className="flex-1 overflow-y-auto">
          <section className="p-6" aria-label="明细">
            {children ?? genericBody}
          </section>
          <section className="border-t bg-muted/20 p-6" aria-label="证据">
            <h3 className="mb-2 text-xs font-medium text-muted-foreground">来源与证据</h3>
            <p className="mb-2 text-[11px] text-muted-foreground">来源引用 · 覆盖状态 · 审计 ID</p>
            {resolvedEvidence ?? <p className="text-sm text-muted-foreground">无来源可追</p>}
          </section>
        </div>
        <SheetFooter className="border-t p-4">{resolvedActions}</SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
