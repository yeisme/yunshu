import { useId, useState, type ReactNode } from "react";
import { ArrowUpRight, ChevronDown, ChevronUp, Pencil, Plus, Wallet } from "@/lib/ink-icons";
import { PowerOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { GhostDeck, ObjectSurface } from "@/components/yunshu/objects";
import { cn } from "@/lib/utils";
import type { BudgetItem, BudgetProgress } from "@/mygo";
import { budgetStatusStyle } from "./BudgetProgressStrip";

export type BudgetEnvelopePace = "steady" | "fast" | "exceeded" | "inactive";

export interface BudgetEnvelopeMetrics {
  effectiveLimitMinor: number;
  spentMinor: number | null;
  remainingMinor: number | null;
  dailyRemainingMinor: number | null;
  overrunMinor: number;
  usagePct: number | null;
  barPct: number;
  isOverrun: boolean;
  calendarPacePct: number | null;
  pace: BudgetEnvelopePace;
  statusLabel: string;
  statusTone: "ok" | "warning" | "exceeded" | "inactive";
}

/**
 * Pure projection of budget item + reported monthly progress into envelope display metrics.
 */
export function computeBudgetEnvelopeMetrics(
  item: Pick<BudgetItem, "enabled" | "month" | "limit_minor">,
  progress?: BudgetProgress,
  daysElapsed?: number,
  daysInMonth?: number,
): BudgetEnvelopeMetrics {
  const effectiveLimitMinor = progress
    ? progress.carryover_minor > 0
      ? progress.effective_limit_minor
      : progress.limit_minor
    : item.limit_minor;

  const hasCalendarPace =
    daysInMonth !== undefined &&
    daysInMonth > 0 &&
    daysElapsed !== undefined &&
    Number.isFinite(daysElapsed) &&
    Number.isFinite(daysInMonth);

  const calendarPacePct = hasCalendarPace
    ? Math.min(100, Math.max(0, (daysElapsed / daysInMonth) * 100))
    : null;

  if (!progress) {
    const inactiveLabel = !item.enabled
      ? "已停用"
      : item.month === "default"
        ? "本月已单独设置"
        : "其他月份";
    return {
      effectiveLimitMinor,
      spentMinor: null,
      remainingMinor: null,
      dailyRemainingMinor: null,
      overrunMinor: 0,
      usagePct: null,
      barPct: 0,
      isOverrun: false,
      calendarPacePct,
      pace: "inactive",
      statusLabel: inactiveLabel,
      statusTone: "inactive",
    };
  }

  const usagePct = progress.usage_bp / 100;
  const barPct = Math.min(100, Math.max(0, usagePct));
  const isOverrun =
    progress.status === "exceeded" || progress.usage_bp > 10000 || progress.remaining_minor < 0;
  const overrunMinor = progress.remaining_minor < 0 ? -progress.remaining_minor : 0;

  const pace: BudgetEnvelopePace = isOverrun
    ? "exceeded"
    : calendarPacePct !== null && progress.spent_minor > 0 && usagePct > calendarPacePct
      ? "fast"
      : "steady";

  const statusTone =
    progress.status === "exceeded" || isOverrun
      ? "exceeded"
      : progress.status === "warning"
        ? "warning"
        : progress.status === "ok"
          ? "ok"
          : "inactive";

  return {
    effectiveLimitMinor,
    spentMinor: progress.spent_minor,
    remainingMinor: progress.remaining_minor,
    dailyRemainingMinor: progress.daily_remaining_minor,
    overrunMinor,
    usagePct,
    barPct,
    isOverrun,
    calendarPacePct,
    pace,
    statusLabel: budgetStatusStyle(progress.status).label,
    statusTone,
  };
}

export interface BudgetEnvelopeCardProps {
  item: BudgetItem;
  name: string;
  progress?: BudgetProgress;
  daysElapsed?: number;
  daysInMonth?: number;
  highlighted?: boolean;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (nextOpen: boolean) => void;
  busy?: boolean;
  readOnlyReason?: string;
  onEdit?: (item: BudgetItem) => void;
  onDisable?: (item: BudgetItem) => void;
  onInspectCategory?: (categoryId: string) => void;
  rolloverSlot?: ReactNode;
  className?: string;
}

/**
 * UI-SYSTEM-V4 黄铜绕线扣预算信封（paper + brass）：
 * - 合拢态：暖牛皮宣口袋正面展示分类名、已用比例、消耗进度条、朱砂「今」日刻度针、超支警示线与等宽金额，零露头裁切字。
 * - 解扣态：点击黄铜扣旋开 90° 并抽拉宣纸内签（ObjectSurface material="paper" + .ys-envelope-slip），呈现剩余可用、日均节奏、滚存口径与快捷操作。
 */
export function BudgetEnvelopeCard({
  item,
  name,
  progress,
  daysElapsed,
  daysInMonth,
  highlighted = false,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  busy = false,
  readOnlyReason = "",
  onEdit,
  onDisable,
  onInspectCategory,
  rolloverSlot,
  className,
}: BudgetEnvelopeCardProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const open = controlledOpen ?? internalOpen;
  const slipId = useId();

  const toggleOpen = () => {
    const next = !open;
    if (controlledOpen === undefined) {
      setInternalOpen(next);
    }
    onOpenChange?.(next);
  };

  const metrics = computeBudgetEnvelopeMetrics(item, progress, daysElapsed, daysInMonth);
  const currency = progress?.currency || item.currency || "CNY";
  const canInspectCategory = item.scope === "category" && Boolean(item.category_id) && Boolean(onInspectCategory);

  const statusTextClass =
    metrics.statusTone === "exceeded"
      ? "text-negative border-negative/35"
      : metrics.statusTone === "warning"
        ? "text-warning border-warning/35"
        : metrics.statusTone === "ok"
          ? "text-positive border-positive/35"
          : "text-(--paper-ink-muted) border-(--paper-edge)";

  const fillBarClass =
    metrics.statusTone === "exceeded"
      ? "bg-negative"
      : metrics.statusTone === "warning"
        ? "bg-warning"
        : metrics.statusTone === "ok"
          ? "bg-positive"
          : "bg-(--envelope-ink)/35";

  const paceLabel =
    metrics.pace === "exceeded"
      ? "已超出预算"
      : metrics.pace === "fast"
        ? "节奏偏快"
        : metrics.pace === "steady"
          ? "节奏稳健"
          : "未计入当月";

  const paceBadgeClass =
    metrics.pace === "exceeded"
      ? "bg-negative-bg text-negative"
      : metrics.pace === "fast"
        ? "bg-warning-bg text-warning"
        : metrics.pace === "steady"
          ? "bg-positive-bg text-positive"
          : "bg-muted text-muted-foreground";

  return (
    <article
      data-testid={`budget-envelope-${item.budget_id}`}
      data-open={open ? "true" : "false"}
      data-status={metrics.statusTone}
      className={cn(
        "relative flex min-w-0 flex-col rounded-2xl",
        highlighted && "ring-2 ring-ring ring-offset-2 ring-offset-background",
        !item.enabled && "opacity-80",
        className,
      )}
    >
      {/* 抽拉宣纸凭证内签：合拢时完全归零收拢，零裁切露字；解扣时平滑上抽 */}
      <div
        data-slip-state={open ? "open" : "closed"}
        aria-hidden={!open}
        className={cn(
          "grid transition-[grid-template-rows,opacity,margin] duration-300 motion-reduce:transition-none [[data-motion=reduced]_&]:transition-none",
          open
            ? "visible -mb-20 grid-rows-[1fr] opacity-100"
            : "pointer-events-none invisible mb-0 grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="min-h-0 overflow-hidden px-3 pt-1">
          <ObjectSurface
            id={slipId}
            material="paper"
            role="region"
            aria-label={`${name} 预算内签详情`}
            data-testid={`budget-envelope-slip-${item.budget_id}`}
            className={cn(
              "ys-envelope-slip rounded-xl px-4 pt-3.5 pb-6",
              open ? "mt-20" : "mt-0",
            )}
          >
            <div className="relative z-1 flex min-w-0 flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-(--paper-edge) pb-2 text-xs text-(--paper-ink-muted)">
                <span>
                  {metrics.isOverrun
                    ? "本月超支差额"
                    : metrics.remainingMinor !== null
                      ? "本月剩余可用"
                      : "预算配置摘要"}
                </span>
                {daysElapsed !== undefined && daysInMonth !== undefined && daysInMonth > 0 ? (
                  <span className="num text-2xs">
                    第 {daysElapsed} / {daysInMonth} 日
                  </span>
                ) : (
                  <span className="num text-2xs">
                    {item.month === "default" ? "每月通用" : item.month}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-baseline justify-between gap-2">
                {metrics.remainingMinor !== null ? (
                  <MoneyCell
                    minor={metrics.remainingMinor}
                    currency={currency}
                    className={cn(
                      "text-xl font-semibold tracking-tight",
                      metrics.remainingMinor < 0 ? "text-negative" : "text-positive",
                    )}
                  />
                ) : (
                  <span className="text-sm font-medium text-(--paper-ink)">
                    限额 <MoneyCell minor={metrics.effectiveLimitMinor} currency={currency} />
                  </span>
                )}

                <span
                  data-testid="budget-pace-badge"
                  className={cn("rounded-full px-2 py-0.5 text-2xs font-medium", paceBadgeClass)}
                >
                  {paceLabel}
                  {metrics.calendarPacePct !== null ? ` · 日历 ${Math.round(metrics.calendarPacePct)}%` : ""}
                </span>
              </div>

              {metrics.dailyRemainingMinor !== null && (
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-(--paper-ink-muted)">
                  <span>
                    剩余日均建议{" "}
                    <MoneyCell
                      minor={metrics.dailyRemainingMinor}
                      currency={currency}
                      className="font-semibold text-(--paper-ink)"
                    />
                  </span>
                  <span className="num text-2xs">预警阈值 {item.warn_pct}%</span>
                </div>
              )}

              {rolloverSlot ? <div className="pt-0.5">{rolloverSlot}</div> : null}

              <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-(--paper-edge) pt-2">
                {canInspectCategory && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    tabIndex={open ? undefined : -1}
                    className="max-md:min-h-9"
                    onClick={() => onInspectCategory?.(item.category_id)}
                    data-testid={`budget-envelope-inspect-${item.budget_id}`}
                  >
                    查看分类
                    <ArrowUpRight className="size-3.5" aria-hidden="true" />
                  </Button>
                )}
                {onEdit && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    tabIndex={open ? undefined : -1}
                    disabled={busy}
                    className="max-md:min-h-9"
                    onClick={() => onEdit(item)}
                    data-testid={`budget-envelope-edit-${item.budget_id}`}
                  >
                    <Pencil className="size-3" aria-hidden="true" />
                    编辑
                  </Button>
                )}
                {item.enabled && onDisable && (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    tabIndex={open ? undefined : -1}
                    disabled={busy || Boolean(readOnlyReason)}
                    className="max-md:min-h-9"
                    onClick={() => onDisable(item)}
                    data-testid={`budget-envelope-disable-${item.budget_id}`}
                  >
                    <PowerOff className="size-3" aria-hidden="true" />
                    停用
                  </Button>
                )}
              </div>
            </div>
          </ObjectSurface>
        </div>
      </div>

      {/* 牛皮宣信封主袋 + 折盖 + 黄铜绕线扣 */}
      <div className="ys-envelope-pocket relative z-10 min-w-0 px-4 pt-12 pb-4">
        {/* 顶盖折面（纯语义 token，零渐变） */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 z-1 h-11 border-t border-(--paper-highlight)/40"
          style={{
            backgroundColor: "var(--envelope-flap)",
            clipPath: "polygon(0 0, 100% 0, 50% 100%)",
          }}
        />

        {/* 顶部左右元信息（位于折盖两侧） */}
        <div className="absolute inset-x-4 top-2.5 z-2 flex items-center justify-between gap-2">
          <span className="num text-2xs font-medium tracking-wide text-(--envelope-ink)/80">
            {item.month === "default" ? "每月通用" : item.month}
          </span>
          <span
            className={cn(
              "rounded-full border bg-(--paper) px-2 py-0.5 text-2xs font-medium",
              statusTextClass,
            )}
          >
            {metrics.statusLabel}
          </span>
        </div>

        {/* 居中黄铜绕线扣按钮（原生无障碍按钮，点击旋开 90° 抽拉内签） */}
        <div className="absolute top-5 left-1/2 z-3 -translate-x-1/2">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={slipId}
            aria-label={open ? `扣回${name}预算信封黄铜扣，收起内签` : `解开${name}预算信封黄铜扣，抽出内签`}
            data-testid={`budget-envelope-clasp-${item.budget_id}`}
            onClick={toggleOpen}
            className="group grid size-9 cursor-pointer place-items-center rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
          >
            <span
              className="ys-brass-button grid place-items-center"
              data-open={open ? "true" : "false"}
              aria-hidden="true"
            >
              <span className="size-1.5 rounded-full bg-(--brass-ink)/55" />
            </span>
          </button>
        </div>

        {/* 正面核心信息 */}
        <div className="relative z-2 flex min-w-0 flex-col gap-2.5 pt-2">
          <div className="flex min-w-0 items-baseline justify-between gap-2">
            <h3 className="min-w-0 truncate text-base font-semibold tracking-tight text-(--envelope-ink)">
              {name}
            </h3>
            <span className="num shrink-0 text-sm font-semibold text-(--envelope-ink)">
              {metrics.usagePct !== null ? `${metrics.usagePct}%` : "—"}
            </span>
          </div>

          {/* 进度条 + 朱砂「今」日刻度针 */}
          <div className="flex flex-col gap-1">
            {metrics.calendarPacePct !== null && (
              <div className="relative h-3.5" aria-hidden="true">
                <span
                  className="absolute -translate-x-1/2 text-2xs leading-none font-semibold text-(--seal-ink)"
                  style={{ left: `${metrics.calendarPacePct}%` }}
                >
                  今
                </span>
              </div>
            )}
            <div
              role="progressbar"
              aria-label={`${name}预算使用率`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(metrics.barPct)}
              aria-valuetext={metrics.usagePct !== null ? `${metrics.usagePct}%` : "未启用"}
              className="ys-budget-scale relative h-2.5 w-full bg-(--envelope-ink)/15"
            >
              <div
                className={cn(
                  "h-full rounded-full transition-[width] duration-300 motion-reduce:transition-none [[data-motion=reduced]_&]:transition-none",
                  fillBarClass,
                )}
                style={{ width: `${metrics.barPct}%` }}
              />
              {metrics.calendarPacePct !== null && (
                <span
                  data-testid="budget-pace-marker"
                  title={`本月日历进度 ${Math.round(metrics.calendarPacePct)}%`}
                  className="pointer-events-none absolute -top-1 h-4.5 w-0.5 -translate-x-1/2 rounded-full bg-(--seal-ink)"
                  style={{ left: `${metrics.calendarPacePct}%` }}
                />
              )}
            </div>
          </div>

          {/* 超支警示线（> 100% 时明确标示，采用宣纸底确保亮暗双主题高对比度） */}
          {metrics.isOverrun && metrics.overrunMinor > 0 && (
            <div
              data-testid="budget-overrun-rule"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-negative/40 bg-(--paper) px-2.5 py-1 text-xs font-medium text-negative"
            >
              <span>超支警示线 · 已突破本月限额</span>
              <span className="num whitespace-nowrap">
                超出 <MoneyCell minor={metrics.overrunMinor} currency={currency} />
              </span>
            </div>
          )}

          {/* 底部等宽金额与抽签提示 */}
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-(--envelope-edge) pt-2 text-xs text-(--envelope-ink)/85">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
              {metrics.spentMinor !== null ? (
                <span className="whitespace-nowrap">
                  已用{" "}
                  <MoneyCell
                    minor={metrics.spentMinor}
                    currency={currency}
                    className="font-semibold text-(--envelope-ink)"
                  />
                </span>
              ) : (
                <span className="whitespace-nowrap">暂未统计当月实支</span>
              )}
              <span className="whitespace-nowrap">
                预算{" "}
                <MoneyCell
                  minor={metrics.effectiveLimitMinor}
                  currency={currency}
                  className="font-semibold text-(--envelope-ink)"
                />
              </span>
            </div>

            <button
              type="button"
              onClick={toggleOpen}
              aria-expanded={open}
              aria-controls={slipId}
              className="inline-flex min-h-6 cursor-pointer items-center gap-1 rounded-sm text-2xs font-medium text-(--envelope-ink)/80 transition-colors hover:text-(--envelope-ink) focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-9"
            >
              <span>{open ? "收起内签" : "抽拉内签"}</span>
              {open ? (
                <ChevronUp className="size-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="size-3.5" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </div>
    </article>
  );
}

export interface BudgetEnvelopeDeckProps {
  items: readonly BudgetItem[];
  progressMap: ReadonlyMap<string, BudgetProgress>;
  resolveName: (item: BudgetItem) => string;
  daysElapsed?: number;
  daysInMonth?: number;
  selectedBudgetId?: string | null;
  busy?: boolean;
  readOnlyReason?: string;
  onEdit: (item: BudgetItem) => void;
  onDisable: (item: BudgetItem) => void;
  onInspectCategory?: (categoryId: string) => void;
  renderRollover?: (item: BudgetItem, progress?: BudgetProgress) => ReactNode;
  onCreate?: () => void;
  onCopyFromPrev?: () => void;
  copyDisabled?: boolean;
  actionsDisabled?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  className?: string;
}

/**
 * 预算信封展陈列阵 + 空态横幅幽灵信封（GhostDeck shape="landscape"）。
 */
export function BudgetEnvelopeDeck({
  items,
  progressMap,
  resolveName,
  daysElapsed,
  daysInMonth,
  selectedBudgetId,
  busy = false,
  readOnlyReason = "",
  onEdit,
  onDisable,
  onInspectCategory,
  renderRollover,
  onCreate,
  onCopyFromPrev,
  copyDisabled = false,
  actionsDisabled = false,
  emptyTitle = "还没有设置预算",
  emptyDescription,
  className,
}: BudgetEnvelopeDeckProps) {
  if (items.length === 0) {
    return (
      <GhostDeck
        shape="landscape"
        size="compact"
        icon={Wallet}
        objectLabel="预算信封"
        title={emptyTitle}
        description={
          emptyDescription ||
          readOnlyReason ||
          "为总支出或常用分类装订一只黄铜扣预算信封，随时核对消耗进度与日均余量。"
        }
        actions={
          onCreate || onCopyFromPrev ? (
            <>
              {onCreate && (
                <Button
                  type="button"
                  size="sm"
                  disabled={actionsDisabled}
                  className="max-md:h-9"
                  onClick={onCreate}
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  设置预算
                </Button>
              )}
              {onCopyFromPrev && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={copyDisabled}
                  className="max-md:h-9"
                  onClick={onCopyFromPrev}
                >
                  复制上月预算
                </Button>
              )}
            </>
          ) : undefined
        }
        testId="budget-envelope-empty-ghost"
        className={className}
      />
    );
  }

  return (
    <div
      data-testid="budget-envelope-deck"
      className={cn("grid min-w-0 grid-cols-1 items-end gap-4 md:grid-cols-2", className)}
    >
      {items.map((item) => {
        const row = progressMap.get(item.budget_id);
        return (
          <BudgetEnvelopeCard
            key={item.budget_id}
            item={item}
            name={resolveName(item)}
            progress={row}
            daysElapsed={daysElapsed}
            daysInMonth={daysInMonth}
            highlighted={selectedBudgetId === item.budget_id}
            busy={busy}
            readOnlyReason={readOnlyReason}
            onEdit={onEdit}
            onDisable={onDisable}
            onInspectCategory={onInspectCategory}
            rolloverSlot={renderRollover ? renderRollover(item, row) : undefined}
          />
        );
      })}
    </div>
  );
}
