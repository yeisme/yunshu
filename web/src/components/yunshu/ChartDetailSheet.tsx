import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  BarChart3,
  CalendarDays,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Database,
  Info,
  ShieldCheck,
} from "lucide-react";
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
  /** 可选头部前置视觉标识（如品牌图标或分类图标） */
  headerLeading?: ReactNode;
  /** 抽屉宽度三档：sm=384px（确认类） / md=448px（详情，默认） / lg=640px（复杂表单/月报） */
  size?: OverlayWidthTier;
  /** 点击遮罩是否允许关闭（详情类默认 true；高风险确认类传 false） */
  dismissible?: boolean;
  /** 通用图表下钻载荷：未传自定义 children 时自动渲染结构化明细 */
  payload?: ChartDrilldownPayload | null;
  children?: ReactNode;
  /** 来源与审计信息（默认折叠展示，避免技术标识抢占阅读视野） */
  evidence?: ReactNode;
  /** 折叠态下的人话摘要（如「已核验 1 条来源 · 第 2 版」） */
  evidenceSummary?: string;
  /** 是否隐藏默认底部来源折叠区（当自定义 children 内部自行承载来源折叠时使用） */
  hideEvidenceSection?: boolean;
  /** 连续步进导航（← / → 在同图表数据点间切换，忽略输入框焦点） */
  navigation?: {
    index: number;
    total: number;
    prevLabel?: string;
    nextLabel?: string;
    onPrev: () => void;
    onNext: () => void;
  };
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

function parseComparableMagnitude(raw: string): number | null {
  const cleaned = raw.replace(/[¥￥,\s%]/g, "").replace(/^[+−-]/, "");
  const m = cleaned.match(/^\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Shared right-side drilldown surface for chart and summary interactions. */
export function ChartDetailSheet({
  open,
  onClose,
  onClosed,
  title,
  subtitle,
  headerLeading,
  size = "md",
  dismissible = true,
  payload,
  children,
  evidence,
  evidenceSummary,
  hideEvidenceSection = false,
  navigation,
  actions,
  className,
}: ChartDetailSheetProps) {
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setEvidenceOpen(false);
    }
    wasOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!open || !navigation || navigation.total <= 1) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "ArrowLeft" && navigation.index > 0) {
        e.preventDefault();
        navigation.onPrev();
      } else if (e.key === "ArrowRight" && navigation.index < navigation.total - 1) {
        e.preventDefault();
        navigation.onNext();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, navigation]);

  const resolvedTitle = title || payload?.title || "数据明细";
  const resolvedSubtitle =
    subtitle ?? (payload ? [payload.time, payload.statusLabel].filter(Boolean).join(" · ") : undefined);

  const isMissingData = payload?.status === "gap" || payload?.status === "unavailable";

  const breakdownMagnitudes = (payload?.breakdown ?? []).map((item) => parseComparableMagnitude(item.value));
  const breakdownTotal = breakdownMagnitudes.reduce<number>((sum, n) => sum + (n ?? 0), 0);
  const showBreakdownBars =
    (payload?.breakdown?.length ?? 0) >= 2 &&
    breakdownTotal > 0 &&
    breakdownMagnitudes.filter((n) => n != null).length >= 2;

  const genericBody = payload ? (
    <div className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-3 rounded-lg border border-border bg-muted/20 p-4">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <BarChart3 className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            {payload.unit ? `数值（单位：${payload.unit}）` : "数值"}
          </span>
          <span
            className={cn(
              "num text-3xl leading-tight font-semibold tracking-tight",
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
          {isMissingData ? (
            <AlertTriangle className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <CheckCircle2 className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          )}
          {payload.statusLabel}
        </span>
      </div>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2.5 rounded-lg border border-border p-4 text-sm">
        <dt className="flex items-center gap-1.5 text-muted-foreground">
          <CalendarDays className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          时间
        </dt>
        <dd className="num text-right font-medium">{payload.time || "—"}</dd>
        <dt className="flex items-center gap-1.5 text-muted-foreground">
          <Database className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          数据来源
        </dt>
        <dd className="text-right text-xs leading-5">{payload.source || "本地账本"}</dd>
        {payload.note && (
          <>
            <dt className="flex items-center gap-1.5 text-muted-foreground">
              <Info className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              说明
            </dt>
            <dd className="text-right text-xs leading-5 text-muted-foreground">{payload.note}</dd>
          </>
        )}
      </dl>

      {payload.breakdown && payload.breakdown.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <BarChart3 className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            构成与明细
          </h3>
          <ul className="divide-y divide-border rounded-lg border border-border text-sm">
            {payload.breakdown.map((item, idx) => {
              const mag = breakdownMagnitudes[idx];
              const pct = showBreakdownBars && mag != null ? Math.min(100, Math.round((mag / breakdownTotal) * 100)) : null;
              return (
                <li key={`${item.label}-${idx}`} className="flex flex-col gap-1.5 px-3.5 py-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <span className="min-w-0 truncate text-muted-foreground">{item.label}</span>
                    <span
                      className={cn(
                        "num shrink-0 font-medium",
                        BREAKDOWN_TONE[item.tone ?? "default"],
                      )}
                    >
                      {item.value}
                    </span>
                  </div>
                  {pct != null && (
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${Math.max(4, pct)}%`,
                          backgroundColor: idx === 0 ? "var(--series-accent)" : "var(--series-3)",
                        }}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  ) : (
    <p className="text-sm text-muted-foreground">暂无明细数据</p>
  );

  const resolvedEvidence =
    evidence ??
    (payload ? (
      <div className="flex flex-col gap-1 text-xs text-muted-foreground">
        <p>
          {payload.source || "本地账本"} · {payload.statusLabel}
        </p>
        {payload.formula && <p className="font-mono text-[11px]">计算口径：{payload.formula}</p>}
      </div>
    ) : undefined);

  const resolvedEvidenceSummary =
    evidenceSummary ?? (payload ? `数据核验 · ${payload.statusLabel}` : "来源与核验信息");

  const resolvedActions =
    actions ?? (
      <div className="flex w-full items-center justify-between gap-2">
        <span className="text-[11px] text-muted-foreground">
          按 <kbd className="rounded border border-border bg-muted px-1 py-0.5 font-mono text-[11px]">Esc</kbd> 关闭
        </span>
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
        <SheetHeader className="shrink-0 border-b border-border p-6 pr-12 max-md:p-4 max-md:pr-12">
          <div className="flex items-start gap-3">
            {headerLeading && <div className="shrink-0">{headerLeading}</div>}
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <SheetTitle className="truncate text-base font-semibold">{resolvedTitle}</SheetTitle>
                {navigation && navigation.total > 1 && (
                  <div className="flex shrink-0 items-center gap-1" role="group" aria-label="相邻数据点切换">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      className="size-7 px-0"
                      disabled={navigation.index <= 0}
                      onClick={navigation.onPrev}
                      aria-label={navigation.prevLabel ?? "上一项"}
                      data-testid="sheet-nav-prev"
                    >
                      <ChevronLeft className="size-3.5" aria-hidden="true" />
                    </Button>
                    <span className="num px-1 text-[11px] text-muted-foreground">
                      {navigation.index + 1}/{navigation.total}
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      className="size-7 px-0"
                      disabled={navigation.index >= navigation.total - 1}
                      onClick={navigation.onNext}
                      aria-label={navigation.nextLabel ?? "下一项"}
                      data-testid="sheet-nav-next"
                    >
                      <ChevronRight className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                )}
              </div>
              {resolvedSubtitle ? (
                <SheetDescription className="text-xs leading-5">{resolvedSubtitle}</SheetDescription>
              ) : null}
            </div>
          </div>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto">
          {/* 窄屏抽屉满宽：内边距与页面主区一致收到 16px，把宽度留给图表与指标 */}
          <section className="p-6 max-md:p-4" aria-label="明细与分析">
            {children ?? genericBody}
          </section>
          {!hideEvidenceSection && resolvedEvidence && (
            <section className="border-t border-border bg-muted/15 px-6 py-4 max-md:px-4" aria-label="来源与核验">
              <button
                type="button"
                aria-expanded={evidenceOpen}
                onClick={() => setEvidenceOpen((v) => !v)}
                className="flex min-h-9 w-full items-center justify-between gap-2 rounded-md text-left text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <span className="flex min-w-0 items-center gap-1.5 font-medium">
                  <ShieldCheck className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                  <span className="truncate">{resolvedEvidenceSummary}</span>
                </span>
                <ChevronDown
                  className={cn(
                    "size-3.5 shrink-0 transition-transform duration-150",
                    evidenceOpen && "rotate-180",
                  )}
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </button>
              {evidenceOpen && <div className="mt-2.5 border-t border-border/70 pt-2.5">{resolvedEvidence}</div>}
            </section>
          )}
        </div>
        <SheetFooter className="shrink-0 border-t border-border bg-background p-4">{resolvedActions}</SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
