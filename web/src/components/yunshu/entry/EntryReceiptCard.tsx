import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Ban,
  CheckCircle2,
  Eye,
  FileCheck2,
  ReceiptText,
  RotateCcw,
  RotateCw,
  type LucideIcon,
} from "lucide-react";
import type { EntryRow } from "@/mygo";
import { recognizeBrand, type BrandMatch } from "@/lib/brands";
import { mmdd, PENDING_REASON, timeHM } from "@/lib/format";
import { formatCurrencyAmount } from "@/lib/fx";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { StatusBadge, type EntryStatus } from "@/components/yunshu/StatusBadge";
import {
  FlipCard,
  GhostDeck,
  ObjectDeck,
  ObjectSurface,
  Stamp,
  createScrubChannel,
} from "@/components/yunshu/objects";
import { directionLabel } from "./entry-service";

const DIRECTION_ICON: Record<string, LucideIcon> = {
  expense: ArrowUpRight,
  income: ArrowDownLeft,
  refund: RotateCcw,
  transfer: ArrowLeftRight,
};

export type ReceiptStampLabel = "已确认" | "已作废";

export function formatReceiptSerial(entryId: string, businessDate: string): string {
  const datePart = (businessDate || "").replace(/[^0-9]/g, "").slice(0, 8) || "00000000";
  const tail = (entryId || "").replace(/[^a-zA-Z0-9]/g, "").slice(-4).toUpperCase() || "0000";
  return `NO. ${datePart}-${tail}`;
}

export function resolveReceiptStamp(status: string): ReceiptStampLabel | null {
  if (status === "confirmed") return "已确认";
  if (status === "voided") return "已作废";
  return null;
}

function renderReceiptStatusBadge(row: EntryRow) {
  if (row.status === "voided") {
    return <StatusBadge status="excluded" label="已作废" />;
  }
  return <StatusBadge status={row.status as EntryStatus} reason={row.pending_reason} />;
}

export interface EntryReceiptCardProps {
  row: EntryRow;
  statusExplanation?: string;
  settledCnyMinor?: number | null;
  settledRateShort?: string | null;
  isForeignCurrency?: boolean;
  brandMatch?: BrandMatch | null;
  /** 本次会话中刚完成确认/作废时触发朱砂落印动效 */
  justStamped?: boolean;
  /** 仅用于单测与演示的初始翻面态 */
  initialFlipped?: boolean;
  className?: string;
  testId?: string;
}

/**
 * UI-SYSTEM-V4 流水主角器物：「齿孔消费小票」。
 * - 正面：`ObjectSurface material="paper"` + `.ys-perforated-top` 物理齿孔边 + 金额主视区 + 朱砂 `Stamp`（「已确认」/「已作废」）。
 * - 背面：`FlipCard` 3D 翻面至 `ObjectSurface material="porcelain"` 来源凭据、归类口径与业务日切分核验层。
 */
export function EntryReceiptCard({
  row,
  statusExplanation,
  settledCnyMinor = null,
  settledRateShort = null,
  isForeignCurrency = false,
  brandMatch,
  justStamped = false,
  initialFlipped = false,
  className,
  testId = "entry-receipt-card",
}: EntryReceiptCardProps) {
  const [flipped, setFlipped] = useState(initialFlipped);

  useEffect(() => {
    setFlipped(initialFlipped);
  }, [row.entry_id, initialFlipped]);

  const resolvedBrand = useMemo(
    () => brandMatch ?? recognizeBrand(row.merchant_name),
    [brandMatch, row.merchant_name],
  );
  const DirIcon = DIRECTION_ICON[row.direction] ?? ArrowUpRight;
  const serial = formatReceiptSerial(row.entry_id, row.business_date);
  const stampLabel = resolveReceiptStamp(row.status);
  const pendingReasonText =
    row.status === "pending"
      ? PENDING_REASON[row.pending_reason ?? ""] ?? "等待人工复核"
      : null;

  const frontFace = (
    <ObjectSurface
      material="paper"
      data-testid="entry-receipt-front"
      className="ys-perforated-top flex h-full flex-col justify-between gap-3 px-4 pt-5 pb-4 text-left"
    >
      <div className="relative z-1 flex flex-col gap-3">
        {/* 小票眉行：流水序号 + 方向时间 + 状态徽章 */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="num font-mono text-2xs tracking-wider text-muted-foreground">
            {serial}
          </span>
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {isForeignCurrency && settledCnyMinor == null && (
              <span
                data-testid="drawer-unsettled-badge"
                className="rounded-md border border-warning/40 bg-warning-bg px-2 py-0.5 text-2xs font-medium text-warning"
              >
                待结算
              </span>
            )}
            {renderReceiptStatusBadge(row)}
          </div>
        </div>

        {/* 商户抬头 + 方向/分类标签 */}
        <div className="flex items-center gap-2.5">
          <BrandIcon
            merchant={row.merchant_name}
            categoryId={row.category_id}
            size="md"
            match={resolvedBrand ?? undefined}
            decorative
          />
          <div className="min-w-0 flex-1">
            <p className="truncate text-base font-semibold tracking-tight text-foreground">
              {row.merchant_name || "未知商户"}
            </p>
            <p className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <DirIcon className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                {directionLabel(row.direction)}
              </span>
              <span aria-hidden="true">·</span>
              <span>{row.category_name || "未归类"}</span>
            </p>
          </div>
        </div>

        {/* 金额主视区 */}
        <div className="flex flex-col gap-1 pr-14">
          <span className="text-2xs font-medium tracking-wide text-muted-foreground">
            {settledCnyMinor != null ? "人民币结算金额" : "入账金额"}
          </span>
          {settledCnyMinor != null ? (
            <>
              <MoneyCell
                className={cn(
                  "text-left text-3xl leading-none font-semibold tracking-tight text-foreground",
                  (row.status === "pending" || row.status === "voided") && "opacity-80",
                  (row.status === "excluded" || row.status === "voided") && "line-through opacity-75",
                )}
                minor={settledCnyMinor}
                currency="CNY"
                direction={row.direction as "expense"}
              />
              <span
                className="num font-mono text-xs text-muted-foreground"
                data-testid="drawer-original-amount-sub"
              >
                原币 {formatCurrencyAmount(row.amount_minor, row.currency, { symbol: true })}
                {settledRateShort && settledRateShort !== "—" ? ` · @${settledRateShort}` : ""}
              </span>
            </>
          ) : (
            <MoneyCell
              className={cn(
                "text-left text-3xl leading-none font-semibold tracking-tight text-foreground",
                (row.status === "pending" || row.status === "voided") && "opacity-80",
                (row.status === "excluded" || row.status === "voided") && "line-through opacity-75",
              )}
              minor={row.amount_minor}
              currency={row.currency}
              direction={row.direction as "expense"}
            />
          )}
        </div>
      </div>

      {/* 小票底栏虚线撕口 + 账户与说明 */}
      <div className="relative z-1 flex flex-col gap-1 border-t border-dashed border-border pt-2.5">
        <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
          <span className="truncate font-medium text-foreground">{row.account_name || "未指定账户"}</span>
          <span className="num shrink-0 font-mono">
            {mmdd(row.business_date)} {timeHM(row.occurred_at)}
          </span>
        </div>
        {statusExplanation && (
          <p className="text-2xs leading-relaxed text-muted-foreground max-md:text-balance">
            {statusExplanation}
          </p>
        )}
      </div>

      {/* 朱砂印：仅已确认 / 已作废态落印，置于右下空白位不遮挡金额 */}
      {stampLabel && (
        <span
          className="pointer-events-none absolute right-3 bottom-12 z-2"
          data-testid="entry-receipt-stamp"
        >
          <Stamp
            label={stampLabel as Parameters<typeof Stamp>[0]["label"]}
            arc={mmdd(row.business_date)}
            size={56}
            animate={justStamped}
          />
        </span>
      )}
    </ObjectSurface>
  );

  const backFace = (
    <ObjectSurface
      material="porcelain"
      data-testid="entry-receipt-back"
      className="flex h-full flex-col justify-between gap-3 px-4 py-4 text-left"
    >
      <div className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2 border-b border-border pb-2">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <FileCheck2 className="size-3.5 shrink-0 text-primary" strokeWidth={1.75} aria-hidden="true" />
            来源与记账口径
          </span>
          <span className="num rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
            v{row.revision}
          </span>
        </div>

        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
          <dt className="text-muted-foreground">来源凭据</dt>
          <dd className="text-right font-medium text-foreground">
            {row.source_ref_count > 0
              ? `已关联 ${row.source_ref_count} 条导入账单凭据`
              : "手动记账 · 无外部导入源"}
          </dd>

          <dt className="text-muted-foreground">归类口径</dt>
          <dd className="truncate text-right font-medium text-foreground">
            {row.category_name ? `归类为「${row.category_name}」` : "尚未归类 · 等待复核"}
          </dd>

          {pendingReasonText && (
            <>
              <dt className="text-muted-foreground">待核对原因</dt>
              <dd className="text-right font-medium text-warning">{pendingReasonText}</dd>
            </>
          )}

          <dt className="text-muted-foreground">业务日切分</dt>
          <dd className="num text-right text-foreground">
            {row.business_date} · Asia/Shanghai
          </dd>

          <dt className="text-muted-foreground">统计计入</dt>
          <dd className="text-right text-foreground">
            {row.status === "confirmed"
              ? "已计入本月与近 30 天合计"
              : row.status === "pending"
                ? "待确认 · 暂不计入合计"
                : "不计入日常支出统计"}
          </dd>
        </dl>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-border pt-2 text-2xs text-muted-foreground">
        <span className="num font-mono">{serial}</span>
        <span>原始记录完整留痕 · 不物理删除</span>
      </div>
    </ObjectSurface>
  );

  return (
    <div className={cn("flex flex-col gap-2", className)} data-testid={testId}>
      <FlipCard
        flipped={flipped}
        front={frontFace}
        back={backFace}
        testId="entry-receipt-flip"
      />
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="text-2xs text-muted-foreground">
          {flipped ? "背面 · 来源凭据与记账口径" : "正面 · 齿孔消费小票"}
        </span>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-pressed={flipped}
          data-testid="entry-receipt-flip-btn"
          onClick={() => setFlipped((prev) => !prev)}
          className="h-7 gap-1 px-2 text-2xs text-muted-foreground hover:text-foreground"
        >
          <RotateCw className="size-3" strokeWidth={1.75} aria-hidden="true" />
          {flipped ? "翻回小票正面" : "翻面看口径"}
        </Button>
      </div>
    </div>
  );
}

export interface PendingReceiptDeckProps {
  rows: readonly EntryRow[];
  onInspect: (row: EntryRow) => void;
  onQuickConfirm?: (row: EntryRow) => void;
  onQuickExclude?: (row: EntryRow) => void;
  /** 空态展示幽灵小票叠时的引导按钮 */
  emptyActions?: React.ReactNode;
  showEmptyGhost?: boolean;
  className?: string;
  testId?: string;
}

/**
 * UI-SYSTEM-V4 流水待确认小票叠（竖幅宣纸 `ObjectDeck`）：
 * 仅在存在待核对记录时于队列下方提供直观翻阅与一键确认/排除，不干扰表格与既有测试标识。
 */
export function PendingReceiptDeck({
  rows,
  onInspect,
  onQuickConfirm,
  onQuickExclude,
  emptyActions,
  showEmptyGhost = false,
  className,
  testId = "ledger-pending-receipt-deck",
}: PendingReceiptDeckProps) {
  const [selected, setSelected] = useState(0);
  const clampedSelected = rows.length > 0 ? Math.min(selected, rows.length - 1) : 0;
  const channel = useMemo(() => createScrubChannel(rows.map((_, idx) => idx)), [rows]);

  useEffect(() => {
    if (selected !== clampedSelected) setSelected(clampedSelected);
  }, [selected, clampedSelected]);

  useLayoutEffect(() => {
    channel.index(clampedSelected, true);
    return () => channel.stop();
  }, [channel, clampedSelected]);

  if (rows.length === 0) {
    if (!showEmptyGhost) return null;
    return (
      <GhostDeck
        shape="portrait"
        icon={ReceiptText}
        objectLabel="消费小票"
        title="还没有待核对小票"
        description="新记、导入或 Agent 推送的账目先落入待确认小票叠，核对压印后才计入本月合计。"
        actions={emptyActions}
        className={className}
        testId={testId}
      />
    );
  }

  const current = rows[clampedSelected] ?? rows[0]!;

  return (
    <div
      className={cn("flex min-w-0 flex-col gap-3 py-1", className)}
      data-testid={testId}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2">
          <ReceiptText className="size-4 text-primary" strokeWidth={1.75} aria-hidden="true" />
          <h3 className="text-xs font-semibold text-foreground">待确认小票叠</h3>
          <span className="num text-2xs text-muted-foreground">
            第 {clampedSelected + 1} / {rows.length} 张
          </span>
        </div>
        <span className="text-2xs text-muted-foreground">
          左右翻阅小票 · 点按主票查看完整核对信息
        </span>
      </div>

      <ObjectDeck
        items={rows}
        getKey={(r) => r.entry_id}
        selected={clampedSelected}
        channel={channel}
        onCommit={setSelected}
        shape="portrait"
        onOpen={(r) => onInspect(r)}
        centerLabel={(r) =>
          `查看待确认小票：${r.merchant_name || "未知商户"}，${formatCurrencyAmount(r.amount_minor, r.currency)}`
        }
        testIds={{
          deck: "pending-receipt-object-deck",
          center: "pending-receipt-center-card",
          prev: "pending-receipt-prev-btn",
          next: "pending-receipt-next-btn",
        }}
        navLabels={{ prev: "上一张待确认小票", next: "下一张待确认小票" }}
        mobileScrollId="pending-receipt-deck"
        renderFace={(r) => {
          const reasonLabel = PENDING_REASON[r.pending_reason ?? ""] ?? "等待核对";
          const serial = formatReceiptSerial(r.entry_id, r.business_date);
          return (
            <ObjectSurface
              material="paper"
              className="ys-perforated-top flex size-full flex-col justify-between gap-2 px-4 pt-5 pb-3.5 text-left"
            >
              <span className="relative z-1 flex flex-col gap-2">
                <span className="flex items-center justify-between gap-1.5">
                  <span className="num truncate font-mono text-2xs text-muted-foreground">
                    {serial}
                  </span>
                  <span className="shrink-0 rounded bg-warning-bg px-1.5 py-0.5 text-2xs font-medium text-warning">
                    {reasonLabel}
                  </span>
                </span>
                <span className="flex items-center gap-2">
                  <BrandIcon
                    merchant={r.merchant_name}
                    categoryId={r.category_id}
                    size="sm"
                    decorative
                  />
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
                    {r.merchant_name || "未知商户"}
                  </span>
                </span>
                <span className="pt-1">
                  <MoneyCell
                    minor={r.amount_minor}
                    currency={r.currency}
                    direction={r.direction as "expense"}
                    className="text-2xl font-semibold tracking-tight text-foreground"
                  />
                </span>
              </span>

              <span className="relative z-1 flex flex-col gap-1 border-t border-dashed border-border pt-2 text-2xs text-muted-foreground">
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate">{r.category_name || "未归类"}</span>
                  <span className="num shrink-0 font-mono">{mmdd(r.business_date)}</span>
                </span>
                <span className="truncate text-foreground/80">{r.account_name || "未指定账户"}</span>
              </span>
            </ObjectSurface>
          );
        }}
      />

      {/* 紧凑动作栏置于 ObjectDeck 下方，避免按钮内嵌套按钮 */}
      <div className="flex flex-wrap items-center justify-center gap-2 px-1">
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-testid="pending-receipt-inspect-btn"
          onClick={() => onInspect(current)}
          className="max-md:min-h-9"
        >
          <Eye className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          翻看小票详情
        </Button>
        {onQuickConfirm && (
          <Button
            type="button"
            size="xs"
            data-testid="pending-receipt-confirm-btn"
            onClick={() => onQuickConfirm(current)}
            className="max-md:min-h-9"
          >
            <CheckCircle2 className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            确认入账
          </Button>
        )}
        {onQuickExclude && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            data-testid="pending-receipt-exclude-btn"
            onClick={() => onQuickExclude(current)}
            className="text-muted-foreground hover:text-negative max-md:min-h-9"
          >
            <Ban className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            排除
          </Button>
        )}
      </div>
    </div>
  );
}
