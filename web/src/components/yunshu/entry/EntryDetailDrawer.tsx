import { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Ban,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileText,
  History,
  PenLine,
  PieChart,
  Plus,
  RotateCcw,
  Scale,
  Store,
  Tag,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import type { EntryRow, WriteResult } from "@/mygo";
import { useWorkspace } from "@/lib/go";
import { recognizeBrand } from "@/lib/brands";
import {
  categoryCompatibleWithDirection,
  useCategories,
} from "@/lib/categories";
import { mmdd, money, moneyCompact, PENDING_REASON, percent, timeHM } from "@/lib/format";
import { deriveEntryAnalytics } from "@/lib/derive/entry-analytics";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { StatusBadge, type EntryStatus } from "@/components/yunshu/StatusBadge";
import { EntryVentureSection } from "@/components/yunshu/VentureAttributionControl";
import {
  CategorySharePanel,
  CollapsibleSourceDisclosure,
  getCategoryIcon,
  MerchantTrendChart,
  SidebarMetricStrip,
  SidebarSignalList,
  type SidebarMetricItem,
} from "@/components/yunshu/sidebar/SidebarAnalyticsWidgets";
import {
  categoryNameById,
  confirmEntries,
  deriveAccountOptions,
  directionLabel,
  generateIdempotencyKey,
  getPreviewEntryMeta,
  parseEntryApiError,
  UNCATEGORIZED_VALUE,
  updateEntry,
} from "./entry-service";

export interface EntryDetailDrawerProps {
  row: EntryRow | null;
  /** 全部流水（用于派生同商户走势、本月分类占比、重复预警等真实分析指标） */
  allRows: EntryRow[];
  onClose: () => void;
  onClosed?: () => void;
  /** 抽屉内点击同商户其他记录时切换焦点 */
  onSelectEntry?: (next: EntryRow) => void;
  /** 触发编辑弹窗 */
  onEdit?: (row: EntryRow) => void;
  /** 触发作废二次确认弹窗 */
  onVoid?: (row: EntryRow) => void;
  /** 抽屉内直接完成「确认入账」或「快速改分类」后的回调 */
  onMutated?: (result: WriteResult, summaryText: string) => void;
  /** 触发新建同商户账目弹窗 */
  onCreateSimilar?: (row: EntryRow) => void;
  /** 额外跳转按钮（如在今日/全局搜索中跳去账本） */
  onGoToLedger?: () => void;
}

const DIRECTION_ICON: Record<string, LucideIcon> = {
  expense: ArrowUpRight,
  income: ArrowDownLeft,
  refund: RotateCcw,
  transfer: ArrowLeftRight,
};

function statusExplanation(r: EntryRow): string {
  if (r.status === "confirmed") {
    return r.direction === "refund"
      ? "已确认退款，已从本月支出中扣减"
      : r.direction === "income"
        ? "已确认收入，已计入本月收支统计"
        : "已确认入账，计入本月与近 30 天支出合计";
  }
  if (r.status === "pending") {
    const reason = PENDING_REASON[r.pending_reason ?? ""] ?? "等待核对";
    return `待确认（${reason}）· 暂不计入本月合计，核对后可一键确认入账`;
  }
  if (r.status === "voided") {
    return "已作废 · 不计入任何统计，完整记录保留在历史轨迹中";
  }
  return "不计入 · 已排除出日常支出合计，仅保留记录";
}

function renderStatusBadge(row: EntryRow) {
  if (row.status === "voided") {
    return <StatusBadge status="excluded" label="已作废" />;
  }
  return <StatusBadge status={row.status as EntryStatus} reason={row.pending_reason} />;
}

/**
 * 统一账目右侧边栏（LAYOUT-SYSTEM-V1 `md` = 448px）：
 * - 顶部品牌图标 + 商户名 + 方向/日期副标题
 * - 金额主视区 + 人话状态说明（零开发者术语）
 * - 2×2 图标化核心属性（含一键行内改分类）
 * - 真实数据分析：核对信号 + 3 格核心指标条 + 商户历史单笔走势微图 + 本月分类占比与 Top 3 商户
 * - 同商户近期流水切换 + 事业分摊 + 默认折叠的来源核验区
 * - 底部真实可执行写操作：待确认支持一键「确认入账」、所有未作废项支持「编辑」「作废」
 */
export function EntryDetailDrawer({
  row,
  allRows,
  onClose,
  onClosed,
  onSelectEntry,
  onEdit,
  onVoid,
  onMutated,
  onCreateSimilar,
  onGoToLedger,
}: EntryDetailDrawerProps) {
  const { info } = useWorkspace();
  const { activeCategories } = useCategories(info?.dataset);
  const [inlineBusy, setInlineBusy] = useState<"confirm" | "category" | null>(null);
  const [inlineFeedback, setInlineFeedback] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  // 始终读取 allRows 中最新版本的该笔记录，确保抽屉内确认/改分类后界面立即同步
  const liveRow = useMemo(() => {
    if (!row) return null;
    return allRows.find((r) => r.entry_id === row.entry_id) ?? row;
  }, [row, allRows]);

  useEffect(() => {
    setInlineFeedback(null);
    setInlineBusy(null);
  }, [liveRow?.entry_id]);

  const brandMatch = useMemo(
    () => (liveRow ? recognizeBrand(liveRow.merchant_name) : null),
    [liveRow],
  );
  const accountOptions = useMemo(() => deriveAccountOptions(allRows), [allRows]);
  const analytics = useMemo(
    () => (liveRow ? deriveEntryAnalytics(liveRow, allRows) : null),
    [liveRow, allRows],
  );
  const previewMeta = useMemo(
    () => (liveRow ? getPreviewEntryMeta(liveRow.entry_id, info?.dataset) : null),
    [liveRow, info?.dataset],
  );

  const isVoided = liveRow?.status === "voided";
  const isPending = liveRow?.status === "pending";
  const canMutateInline = Boolean(liveRow && !isVoided && onMutated);
  const eligibleCategories = useMemo(
    () =>
      liveRow
        ? activeCategories.filter((c) => categoryCompatibleWithDirection(c.kind, liveRow.direction))
        : [],
    [activeCategories, liveRow],
  );
  const canReclassify = canMutateInline && eligibleCategories.length > 0;

  const handleConfirmSingle = async () => {
    if (!liveRow || !isPending || inlineBusy) return;
    setInlineBusy("confirm");
    setInlineFeedback(null);
    try {
      const results = await confirmEntries(
        [liveRow.entry_id],
        {
          idempotency_key: generateIdempotencyKey("confirm"),
          expected_revisions: { [liveRow.entry_id]: liveRow.revision },
          reason: "账目详情侧边栏确认入账",
        },
        { dataset: info?.dataset, allRows },
      );
      const first = results[0];
      const label = liveRow.merchant_name ?? "未知商户";
      const summary = `已确认「${label}」（${money(liveRow.amount_minor, liveRow.currency)}），现已计入本月支出`;
      setInlineFeedback({ tone: "success", text: summary });
      if (first) onMutated?.(first, summary);
    } catch (err) {
      setInlineFeedback({ tone: "error", text: parseEntryApiError(err).message });
    } finally {
      setInlineBusy(null);
    }
  };

  const handleQuickCategoryChange = async (nextValue: string) => {
    if (!liveRow || isVoided || inlineBusy) return;
    const nextCategoryId = nextValue === UNCATEGORIZED_VALUE ? null : nextValue;
    if ((liveRow.category_id ?? null) === nextCategoryId) return;
    setInlineBusy("category");
    setInlineFeedback(null);
    try {
      const res = await updateEntry(
        liveRow.entry_id,
        {
          idempotency_key: generateIdempotencyKey("edit"),
          expected_revision: liveRow.revision,
          category_id: nextCategoryId ?? "",
          reason: "账目详情侧边栏快速改分类",
        },
        { dataset: info?.dataset, accountOptions, currentRow: liveRow, allRows },
      );
      const nextCatName = categoryNameById(nextCategoryId);
      const summary = `已将「${liveRow.merchant_name ?? "未知商户"}」分类更新为「${nextCatName}」`;
      setInlineFeedback({ tone: "success", text: summary });
      onMutated?.(res, summary);
    } catch (err) {
      setInlineFeedback({ tone: "error", text: parseEntryApiError(err).message });
    } finally {
      setInlineBusy(null);
    }
  };

  const metricItems = useMemo<SidebarMetricItem[]>(() => {
    if (!liveRow || !analytics) return [];
    const deltaRatio = analytics.merchant.deltaVsAvgRatio;
    const deltaValue =
      deltaRatio != null
        ? percent(deltaRatio, 0, true)
        : analytics.merchant.totalCount <= 1
          ? "首笔"
          : "—";
    const deltaTone =
      deltaRatio == null
        ? "muted"
        : deltaRatio >= 0.25
          ? "warning"
          : deltaRatio <= -0.15
            ? "positive"
            : "default";

    const shareVal = analytics.category.shareRatio != null ? percent(analytics.category.shareRatio, 1) : "—";
    const shareSub =
      analytics.category.categoryRankInMonth != null
        ? `本月第 ${analytics.category.categoryRankInMonth} 大分类`
        : analytics.category.isProjected
          ? "确认后预计占比"
          : "暂无月度参考";

    return [
      {
        id: "merchant-total",
        icon: Store,
        label: "同商户累计",
        value:
          analytics.merchant.confirmedTotalMinor > 0
            ? moneyCompact(analytics.merchant.confirmedTotalMinor)
            : "—",
        sublabel: `共 ${analytics.merchant.totalCount} 笔记录`,
      },
      {
        id: "merchant-delta",
        icon: Scale,
        label: "较商户均值",
        value: deltaValue,
        tone: deltaTone,
        sublabel: analytics.merchant.cadenceLabel,
      },
      {
        id: "category-share",
        icon: PieChart,
        label: analytics.category.isProjected ? "预计类占比" : "占本月该类",
        value: shareVal,
        sublabel: shareSub,
      },
    ];
  }, [liveRow, analytics]);

  const DirIcon = liveRow ? (DIRECTION_ICON[liveRow.direction] ?? ArrowUpRight) : ArrowUpRight;
  const CatIcon = getCategoryIcon(liveRow?.category_id);

  const footerActions = liveRow ? (
    <div className="flex w-full items-center justify-between gap-2" data-testid="entry-detail-actions">
      <div className="flex flex-wrap items-center gap-2">
        {isPending && onMutated && (
          <Button
            type="button"
            size="sm"
            className="max-md:h-10"
            disabled={inlineBusy != null}
            aria-busy={inlineBusy === "confirm"}
            data-testid="drawer-confirm-entry-btn"
            onClick={() => void handleConfirmSingle()}
          >
            {inlineBusy === "confirm" ? (
              <Clock className="size-3.5" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="size-3.5" aria-hidden="true" />
            )}
            {inlineBusy === "confirm" ? "确认中…" : "确认入账"}
          </Button>
        )}
        {!isVoided && onEdit && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="max-md:h-10"
            disabled={inlineBusy != null}
            data-testid="drawer-edit-entry-btn"
            onClick={() => {
              const target = liveRow;
              onClose();
              onEdit(target);
            }}
          >
            <PenLine className="size-3.5" aria-hidden="true" />
            编辑
          </Button>
        )}
        {!isVoided && onVoid && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="max-md:h-10"
            disabled={inlineBusy != null}
            data-testid="drawer-void-entry-btn"
            onClick={() => {
              const target = liveRow;
              onClose();
              onVoid(target);
            }}
          >
            <Ban className="size-3.5 text-negative" aria-hidden="true" />
            作废
          </Button>
        )}
        {onGoToLedger && !onEdit && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="max-md:h-10"
            onClick={() => {
              onClose();
              onGoToLedger();
            }}
          >
            去账本处理
          </Button>
        )}
        {isVoided && (
          <span className="text-xs text-muted-foreground">已作废 · 保留历史记录</span>
        )}
      </div>
      <Button type="button" size="sm" variant="ghost" className="max-md:h-10" onClick={onClose}>
        关闭
      </Button>
    </div>
  ) : undefined;

  return (
    <ChartDetailSheet
      open={liveRow != null}
      onClose={onClose}
      onClosed={onClosed}
      size="md"
      hideEvidenceSection
      headerLeading={
        liveRow ? (
          <BrandIcon
            merchant={liveRow.merchant_name}
            categoryId={liveRow.category_id}
            size="lg"
            match={brandMatch ?? undefined}
            decorative
          />
        ) : undefined
      }
      title={liveRow?.merchant_name ?? "未知商户"}
      subtitle={
        liveRow
          ? `${directionLabel(liveRow.direction)} · ${liveRow.business_date} ${timeHM(liveRow.occurred_at)}`
          : undefined
      }
      actions={footerActions}
    >
      {liveRow && analytics && (
        <div className="flex flex-col gap-4" data-testid="entry-detail-body">
          {/* 1. 金额与状态主视区 */}
          <div className="flex flex-col gap-2">
            <div className="flex items-end justify-between gap-3">
              <MoneyCell
                className="text-3xl leading-none font-semibold tracking-tight"
                minor={liveRow.amount_minor}
                currency={liveRow.currency}
                direction={liveRow.direction as "expense"}
                muted={liveRow.status === "pending" || liveRow.status === "voided"}
                struck={liveRow.status === "excluded" || liveRow.status === "voided"}
              />
              {renderStatusBadge(liveRow)}
            </div>
            <p className="text-xs leading-5 text-muted-foreground max-md:text-balance">{statusExplanation(liveRow)}</p>
          </div>

          {/* 2. 侧边栏内即时写反馈条 */}
          {inlineFeedback && (
            <div
              role={inlineFeedback.tone === "error" ? "alert" : "status"}
              aria-live={inlineFeedback.tone === "error" ? "assertive" : "polite"}
              data-testid="drawer-inline-feedback"
              className={cn(
                "flex items-start gap-2 rounded-lg border px-3 py-2 text-xs",
                inlineFeedback.tone === "success"
                  ? "border-positive/35 bg-positive-bg text-positive"
                  : "border-negative/40 bg-negative-bg text-negative",
              )}
            >
              {inlineFeedback.tone === "success" ? (
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              )}
              <span className="leading-5 text-foreground">{inlineFeedback.text}</span>
            </div>
          )}

          {/* 3. 2×2 图标化核心属性格（分类支持行内直接调整） */}
          <div className="grid grid-cols-2 overflow-hidden rounded-lg border border-border">
            <div className="flex min-w-0 flex-col gap-1 border-r border-b border-border p-3">
              <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                <Tag className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                分类
              </span>
              {canReclassify ? (
                <Select
                  value={liveRow.category_id ?? UNCATEGORIZED_VALUE}
                  disabled={inlineBusy != null}
                  onValueChange={(val) => void handleQuickCategoryChange(val)}
                >
                  <SelectTrigger
                    aria-label="快速修改分类"
                    data-testid="drawer-quick-category-select"
                    size="sm"
                    className="h-7 w-full border-transparent bg-transparent px-1 text-xs font-medium shadow-none hover:bg-muted/50 max-md:h-9"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={UNCATEGORIZED_VALUE} className="text-xs">
                      <span className="inline-flex items-center gap-1.5">
                        {/* 徽章认 "uncategorized" 哨兵 id（未归类图标 + 警示配色），与表单值 UNCATEGORIZED_VALUE 不同 */}
                        <CategoryIconBadge categoryId="uncategorized" size="xs" />
                        <span>未归类</span>
                      </span>
                    </SelectItem>
                    {eligibleCategories.map((cat) => (
                      <SelectItem key={cat.category_id} value={cat.category_id} className="text-xs">
                        <span className="inline-flex items-center gap-1.5">
                          <CategoryIconBadge categoryId={cat.category_id} iconKey={cat.icon_key} size="xs" />
                          <span>{cat.name}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <span className="flex items-center gap-1.5 truncate text-xs font-medium text-foreground">
                  <CatIcon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                  <span className={cn("truncate", liveRow.category_id == null && "text-warning")}>
                    {liveRow.category_name || "未归类"}
                  </span>
                </span>
              )}
            </div>

            <div className="flex min-w-0 flex-col gap-1 border-b border-border p-3">
              <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                <Wallet className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                账户
              </span>
              <span className="truncate text-xs font-medium text-foreground" title={liveRow.account_name || "—"}>
                {liveRow.account_name || "—"}
              </span>
            </div>

            <div className="flex min-w-0 flex-col gap-1 border-r border-border p-3">
              <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                <CalendarDays className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                发生时间
              </span>
              <span className="num truncate text-xs font-medium text-foreground">
                {mmdd(liveRow.business_date)} {timeHM(liveRow.occurred_at)}
              </span>
            </div>

            <div className="flex min-w-0 flex-col gap-1 p-3">
              <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                <DirIcon className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                交易方向
              </span>
              <span className="truncate text-xs font-medium text-foreground">
                {directionLabel(liveRow.direction)}
                {analytics.monthImpact.sameDayCount > 1 && (
                  <span className="num ml-1 text-[11px] font-normal text-muted-foreground">
                    · 当日共 {analytics.monthImpact.sameDayCount} 笔
                  </span>
                )}
              </span>
            </div>
          </div>

          {/* 备注（仅当存在时展示） */}
          {previewMeta?.note && (
            <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2 text-xs">
              <FileText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              <span className="leading-5 text-foreground">{previewMeta.note}</span>
            </div>
          )}

          {/* 4. 事实核对信号 */}
          <SidebarSignalList signals={analytics.signals} />

          {/* 5. 核心数据分析：3 格指标条 + 商户单笔走势 + 本月分类占比 */}
          <div className="flex flex-col gap-3" data-testid="entry-detail-analytics">
            <SidebarMetricStrip items={metricItems} ariaLabel="账目消费分析指标" />
            <MerchantTrendChart
              series={analytics.merchant.series}
              avgMinor={analytics.merchant.avgMinor}
              currency={liveRow.currency}
              title={`「${liveRow.merchant_name ?? "该商户"}」近期单笔走势`}
            />
            <CategorySharePanel
              category={analytics.category}
              currentAmountMinor={liveRow.amount_minor}
              currency={liveRow.currency}
            />
          </div>

          {/* 6. 同商户近期其他记录（支持侧边栏内直接点按切换） */}
          {analytics.merchant.recentPeers.length > 0 && (
            <div className="flex flex-col gap-2" data-testid="entry-merchant-peers">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                  <History className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                  同商户近期记录
                </h3>
                {onCreateSimilar && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = liveRow;
                      onClose();
                      onCreateSimilar(target);
                    }}
                    className="inline-flex min-h-7 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-10 max-md:px-2.5"
                  >
                    <Plus className="size-3" aria-hidden="true" />
                    再记一笔
                  </button>
                )}
              </div>
              <ul className="divide-y divide-border rounded-lg border border-border">
                {analytics.merchant.recentPeers.slice(0, 3).map((peer) => {
                  const interactive = Boolean(onSelectEntry);
                  const content = (
                    <>
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="num text-xs text-muted-foreground">{mmdd(peer.business_date)}</span>
                        <span className="truncate text-xs font-medium text-foreground">
                          {peer.category_name || "未归类"}
                        </span>
                        {peer.status === "pending" && (
                          <span className="rounded bg-[var(--state-warning-bg)] px-1.5 py-0.5 text-[11px] text-warning">
                            待确认
                          </span>
                        )}
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <MoneyCell
                          minor={peer.amount_minor}
                          currency={peer.currency}
                          direction={peer.direction as "expense"}
                          muted={peer.status === "pending"}
                          struck={peer.status === "excluded"}
                          className="text-xs font-medium"
                        />
                        {interactive && (
                          <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
                        )}
                      </span>
                    </>
                  );
                  return (
                    <li key={peer.entry_id}>
                      {interactive ? (
                        <button
                          type="button"
                          onClick={() => onSelectEntry?.(peer)}
                          className="flex min-h-10 w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
                        >
                          {content}
                        </button>
                      ) : (
                        <div className="flex min-h-10 items-center justify-between gap-2 px-3 py-2">
                          {content}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {/* 7. 事业分摊 */}
          <EntryVentureSection row={liveRow} />

          {/* 8. 默认折叠的来源与版本核验（彻底隐藏原始技术标识） */}
          <CollapsibleSourceDisclosure
            entryId={liveRow.entry_id}
            sourceLabel={
              liveRow.source_ref_count > 0
                ? `已关联 ${liveRow.source_ref_count} 条账单凭据`
                : "手动记账 · 暂无外部凭据"
            }
            sourceRefCount={liveRow.source_ref_count}
            revision={liveRow.revision}
            extraFields={[
              { label: "记账时区", value: "Asia/Shanghai（北京时间）" },
              {
                label: "计入规则",
                value: liveRow.status === "confirmed" ? "已计入本月与近 30 天合计" : "不计入日常支出合计",
              },
            ]}
          />
        </div>
      )}
    </ChartDetailSheet>
  );
}
