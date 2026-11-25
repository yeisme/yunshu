import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  Ban,
  ChartColumnBig,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClockAlert,
  FileUp,
  Plus,
  ReceiptText,
  RefreshCw,
  Store,
  Tags,
  Wallet,
  X,
} from "lucide-react";
import { Ledger, type EntryRow, type WriteResult } from "@/mygo";
import { useGo, useWorkspace } from "@/lib/go";
import { isPreview } from "@/lib/mygo-preview";
import { useSessionImportedEntries } from "@/lib/import-preview";
import { money, mmdd } from "@/lib/format";
import { useIsMobile } from "@/lib/use-mobile";
import { dailyWindow, merchantCompare } from "@/lib/derive/ledger";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Section } from "@/components/yunshu/Section";
import { PageToolbar } from "@/components/yunshu/PageToolbar";
import { KpiCell, KpiStrip } from "@/components/yunshu/KpiCard";
import { DeltaBadge } from "@/components/yunshu/DeltaBadge";
import { EmptyState, LoadError } from "@/components/yunshu/EmptyState";
import { ImportWizardDialog } from "@/components/yunshu/import";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { StatusBadge } from "@/components/yunshu/StatusBadge";
import { Button } from "@/components/ui/button";
import { LedgerDailyChart, MerchantCompareBars } from "@/components/yunshu/charts/LedgerCharts";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { DayDetailPanel, MerchantDetailPanel } from "@/components/yunshu/sidebar/DrilldownAnalyticsPanels";
import {
  confirmEntries,
  deriveAccountOptions,
  EntryDetailDrawer,
  EntryFormDialog,
  EntryLedgerTable,
  EntryVoidDialog,
  generateIdempotencyKey,
  parseEntryApiError,
  PendingBatchBar,
  updateEntry,
  useMergedEntryRows,
  voidEntry,
} from "@/components/yunshu/entry";
import { cn } from "@/lib/utils";

const PENDING_PREVIEW_COUNT = 3;

/**
 * 手机（< 768px）卡片内边距收紧到 16px：列表行 / 图表要尽量多留宽度（390 屏内容区 310 → 326px），
 * 与 KPI 条的 p-4 同一节奏。只作用于账本页的区块；想全站统一可改 Section 的默认内边距后删掉这个常量。
 */
const PHONE_CARD = "max-md:[--card-spacing:--spacing(4)]";

interface FeedbackBanner {
  tone: "success" | "error";
  text: string;
  detail?: string;
  refreshable?: boolean;
}

/** 账本：支持记一笔、行内编辑/作废与待确认队列批量操作，全部经由 internal/app 写接口。 */
export default function LedgerPage() {
  const { info, version } = useWorkspace();
  const isMobile = useIsMobile();
  const [importOpen, setImportOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [createPrefill, setCreatePrefill] = useState<{
    merchant?: string;
    date?: string;
    categoryId?: string | null;
  } | null>(null);
  const [inspectTarget, setInspectTarget] = useState<EntryRow | null>(null);
  const [editTarget, setEditTarget] = useState<EntryRow | null>(null);
  const [voidTarget, setVoidTarget] = useState<EntryRow | null>(null);

  const openCreateModal = (prefill?: { merchant?: string; date?: string; categoryId?: string | null }) => {
    setCreatePrefill(prefill ?? null);
    setCreateOpen(true);
  };

  const [pendingExpandSignal, setPendingExpandSignal] = useState(0);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [feedback, setFeedback] = useState<FeedbackBanner | null>(null);
  const [selectedPendingIds, setSelectedPendingIds] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState<"confirm" | "reclassify" | "exclude" | null>(null);
  const [batchProgress, setBatchProgress] = useState("");

  const pendingSectionRef = useRef<HTMLDivElement | null>(null);
  const batchConfirmKeyRef = useRef<{ sig: string; key: string } | null>(null);
  const [drill, setDrill] = useState<{
    title: string;
    subtitle: string;
    headerLeading?: ReactNode;
    body: ReactNode;
    evidence?: ReactNode;
    evidenceSummary?: string;
    actions?: ReactNode;
  } | null>(null);

  useEffect(() => {
    if (sessionStorage.getItem("yunshu.openImport") === "1") {
      sessionStorage.removeItem("yunshu.openImport");
      setImportOpen(true);
    }
    if (sessionStorage.getItem("yunshu.openCreate") === "1") {
      sessionStorage.removeItem("yunshu.openCreate");
      setCreateOpen(true);
    }
  }, []);

  const rows = useGo(() => Ledger.entries("", "", "all", 0), [version]);
  const today = useGo(() => Ledger.today(), [version]);
  const sessionImported = useSessionImportedEntries(info?.dataset);

  const rawRows = rows.data?.rows;
  const importedCombined = useMemo(() => {
    const base = rawRows ?? [];
    if (!isPreview() || sessionImported.length === 0) return base;
    const seen = new Set(base.map((r) => r.entry_id));
    return [...sessionImported.filter((r) => !seen.has(r.entry_id)), ...base];
  }, [rawRows, sessionImported]);

  const list = useMergedEntryRows(importedCombined, info?.dataset);
  const accountOptions = useMemo(() => deriveAccountOptions(list), [list]);

  const pending = useMemo(() => list.filter((r) => r.status === "pending"), [list]);
  const pendingIdSet = useMemo(() => new Set(pending.map((r) => r.entry_id)), [pending]);

  // 列表刷新后自动剔除已不再处于 pending 的勾选 ID
  useEffect(() => {
    setSelectedPendingIds((prev) => {
      const next = prev.filter((id) => pendingIdSet.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [pendingIdSet]);

  const selectedPendingRows = useMemo(
    () => pending.filter((r) => selectedPendingIds.includes(r.entry_id)),
    [pending, selectedPendingIds],
  );

  const reloadLedger = () => {
    rows.reload();
    today.reload();
  };

  const announceResult = (banner: FeedbackBanner) => {
    setFeedback(banner);
    setLiveAnnouncement(banner.detail ? `${banner.text} ${banner.detail}` : banner.text);
  };

  const handleGoToPending = () => {
    setImportOpen(false);
    setPendingExpandSignal((n) => n + 1);
    setLiveAnnouncement("已跳转至待确认队列，新导入账目不计入合计");
    setTimeout(() => {
      pendingSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      pendingSectionRef.current?.focus();
    }, 60);
  };

  const handleWriteSuccess = (res: WriteResult, summaryText: string) => {
    announceResult({
      tone: "success",
      text: summaryText,
      detail: `审计编号 ${res.audit_id}`,
    });
    reloadLedger();
  };

  /** 批量确认：单事务调用 Ledger.confirmEntries（全成功或全回滚），带 expected_revisions 与 idempotency_key。 */
  const handleBatchConfirm = async () => {
    if (selectedPendingRows.length === 0 || batchBusy) return;
    const targets = selectedPendingRows;
    const totalMinor = targets.reduce((s, r) => s + r.amount_minor, 0);
    setBatchBusy("confirm");
    setBatchProgress(`正在批量确认 ${targets.length} 笔…`);
    setFeedback(null);

    const expectedRevisions: Record<string, number> = {};
    for (const r of targets) expectedRevisions[r.entry_id] = r.revision;

    const batchSig = targets
      .map((r) => `${r.entry_id}:${r.revision}`)
      .sort()
      .join(",");
    if (!batchConfirmKeyRef.current || batchConfirmKeyRef.current.sig !== batchSig) {
      batchConfirmKeyRef.current = { sig: batchSig, key: generateIdempotencyKey("confirm") };
    }

    try {
      const results = await confirmEntries(
        targets.map((r) => r.entry_id),
        {
          idempotency_key: batchConfirmKeyRef.current.key,
          expected_revisions: expectedRevisions,
          reason: "账本待确认队列批量确认",
        },
        { dataset: info?.dataset, allRows: list },
      );
      batchConfirmKeyRef.current = null;
      setSelectedPendingIds([]);
      const firstAudit = results[0]?.audit_id ?? "";
      const lastAudit = results[results.length - 1]?.audit_id ?? "";
      announceResult({
        tone: "success",
        text: `已批量确认 ${results.length} 笔（合计 ${money(totalMinor)}），已计入统计`,
        detail:
          results.length > 1
            ? `已写入 ${results.length} 条连续审计链记录（${firstAudit} … ${lastAudit}）`
            : `审计编号 ${firstAudit}`,
      });
      reloadLedger();
    } catch (err) {
      const parsed = parseEntryApiError(err);
      if (!parsed.retryable) {
        batchConfirmKeyRef.current = null;
      }
      announceResult({
        tone: "error",
        text: `批量确认未提交（已整批回滚）：${parsed.message}`,
        refreshable: parsed.isRevisionConflict,
      });
    } finally {
      setBatchBusy(null);
      setBatchProgress("");
    }
  };

  /** 批量改分类：逐笔携带 expected_revision 调用 updateEntry，改分类不自动确认。 */
  const handleBatchReclassify = async (categoryId: string | null) => {
    if (selectedPendingRows.length === 0 || batchBusy) return;
    const targets = selectedPendingRows;
    setBatchBusy("reclassify");
    setFeedback(null);

    let okCount = 0;
    const failures: string[] = [];
    for (let i = 0; i < targets.length; i++) {
      const row = targets[i]!;
      setBatchProgress(`正在改分类 ${i + 1}/${targets.length}…`);
      try {
        await updateEntry(
          row.entry_id,
          {
            idempotency_key: generateIdempotencyKey("batch_cat"),
            expected_revision: row.revision,
            category_id: categoryId ?? "",
            reason: "待确认队列批量修改分类",
          },
          { dataset: info?.dataset, accountOptions, currentRow: row, allRows: list },
        );
        okCount += 1;
      } catch (err) {
        const parsed = parseEntryApiError(err);
        failures.push(`${row.merchant_name ?? row.entry_id}：${parsed.message}`);
      }
    }

    setBatchBusy(null);
    setBatchProgress("");
    setSelectedPendingIds([]);
    reloadLedger();

    if (failures.length === 0) {
      announceResult({
        tone: "success",
        text: `已为 ${okCount} 笔待确认账目更新分类（仍保持待确认，未自动计入合计）`,
      });
    } else {
      announceResult({
        tone: "error",
        text: `批量改分类完成：成功 ${okCount} 笔，失败 ${failures.length} 笔`,
        detail: failures[0],
      });
    }
  };

  /** 批量排除（作废）：二次确认后逐笔携带 expected_revision 调用 voidEntry，绝不物理删除。 */
  const handleBatchExclude = async () => {
    if (selectedPendingRows.length === 0 || batchBusy) return;
    const targets = selectedPendingRows;
    setBatchBusy("exclude");
    setFeedback(null);

    let okCount = 0;
    const failures: string[] = [];
    for (let i = 0; i < targets.length; i++) {
      const row = targets[i]!;
      setBatchProgress(`正在作废排除 ${i + 1}/${targets.length}…`);
      try {
        await voidEntry(
          row.entry_id,
          {
            idempotency_key: generateIdempotencyKey("batch_void"),
            expected_revision: row.revision,
            reason: "待确认队列批量排除作废",
          },
          { dataset: info?.dataset, currentRow: row, allRows: list },
        );
        okCount += 1;
      } catch (err) {
        const parsed = parseEntryApiError(err);
        failures.push(`${row.merchant_name ?? row.entry_id}：${parsed.message}`);
      }
    }

    setBatchBusy(null);
    setBatchProgress("");
    setSelectedPendingIds([]);
    reloadLedger();

    if (failures.length === 0) {
      announceResult({
        tone: "success",
        text: `已批量排除（作废）${okCount} 笔账目，记录仍保留在审计日志中`,
      });
    } else {
      announceResult({
        tone: "error",
        text: `批量排除完成：成功 ${okCount} 笔，失败 ${failures.length} 笔`,
        detail: failures[0],
      });
    }
  };

  if (rows.loading && !rows.data) {
    return (
      <div className="grid gap-4" aria-busy="true">
        <div className="grid gap-4 sm:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-36" />
          ))}
        </div>
        <Skeleton className="h-96" />
      </div>
    );
  }
  if (rows.error || !rows.data) return <LoadError error={rows.error} onRetry={rows.reload} />;

  if (list.length === 0) {
    return (
      <div className="grid gap-4" data-testid="ledger-page">
        <div className="sr-only" aria-live="polite" aria-atomic="true">
          {liveAnnouncement}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
          <p className="text-xs text-muted-foreground">导入第一份账单或手动记一笔，开始建立自己的账本。</p>
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" variant="outline" className="max-md:h-10" onClick={() => setImportOpen(true)} data-testid="ledger-open-import-btn">
              <FileUp className="size-4" aria-hidden="true" />
              导入 CSV
            </Button>
            <Button type="button" size="sm" className="max-md:h-10" onClick={() => setCreateOpen(true)} data-testid="ledger-create-entry-btn">
              <Plus className="size-4" aria-hidden="true" />
              记一笔
            </Button>
          </div>
        </div>
        <EmptyState
          variant="no_data"
          title="还没有账单 · 导入 CSV 或手动记一笔"
          description="新记或导入的账目先进入待确认队列，确认后才会计入合计。"
          onAction={() => setCreateOpen(true)}
          actionLabel="记一笔"
        />
        <ImportWizardDialog
          open={importOpen}
          onClose={() => setImportOpen(false)}
          existingEntries={list}
          onImported={() => reloadLedger()}
          onGoToPending={handleGoToPending}
        />
        <EntryFormDialog
          mode="create"
          open={createOpen}
          onClose={() => {
            setCreateOpen(false);
            setCreatePrefill(null);
          }}
          existingRows={list}
          onSuccess={handleWriteSuccess}
          initialMerchant={createPrefill?.merchant}
          initialDate={createPrefill?.date}
          initialCategoryId={createPrefill?.categoryId}
        />
      </div>
    );
  }

  const asOf = rows.data.meta.as_of.slice(0, 10);
  const sources = today.data?.data.source_coverage.sources ?? [];
  // 浏览器预览只回放最近 60 笔：更早的日子是「没载入」，按缺口画，不当 0
  const loadedFrom = isPreview() && list.length <= 60 ? (list.map((r) => r.business_date).sort()[0] ?? null) : null;
  const daily = dailyWindow(list, sources, asOf, 30, loadedFrom);
  const merchants = merchantCompare(list, sources, asOf, 30, 8, loadedFrom);
  const prevTotal = merchants.prevCovered ? merchants.rows.reduce((s, r) => s + (r.prev_minor ?? 0), 0) : null;
  const excludedOrVoided = list.filter((r) => r.status === "excluded" || r.status === "voided");
  const sum = (xs: typeof list) => xs.reduce((s, r) => s + r.amount_minor, 0);

  return (
    <div
      className={cn("grid gap-4", selectedPendingRows.length > 0 && "pb-24 max-md:pb-32")}
      data-testid="ledger-page"
    >
      <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="ledger-live-region">
        {liveAnnouncement}
      </div>

      {/* 紧凑页顶工具条（唯一 h1 与演示胶囊收敛于 App 顶栏） */}
      <PageToolbar
        lead="待确认账目不计入合计；支持手动记账、编辑/作废与待确认批量处理。"
        actions={
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="max-md:h-10"
              onClick={() => {
                location.hash = "/categories";
              }}
              data-testid="ledger-open-categories-btn"
            >
              <Tags className="size-4" aria-hidden="true" />
              分类分析
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="max-md:h-10"
              onClick={() => setImportOpen(true)}
              data-testid="ledger-open-import-btn"
            >
              <FileUp className="size-4" aria-hidden="true" />
              导入 CSV
            </Button>
            <Button
              type="button"
              size="sm"
              className="max-md:h-10"
              onClick={() => setCreateOpen(true)}
              data-testid="ledger-create-entry-btn"
            >
              <Plus className="size-4" aria-hidden="true" />
              记一笔
            </Button>
          </>
        }
      />

      {/* 写操作结果行内反馈条（遵循 LAYOUT-SYSTEM-V1 §7.6，不用浮动 toast） */}
      {feedback && (
        <div
          role={feedback.tone === "error" ? "alert" : "status"}
          aria-live={feedback.tone === "error" ? "assertive" : "polite"}
          data-testid="ledger-feedback-banner"
          className={cn(
            "flex items-start justify-between gap-3 rounded-lg border p-3 text-xs max-md:flex-wrap",
            feedback.tone === "success"
              ? "border-positive/35 bg-positive-bg text-positive"
              : "border-negative/40 bg-negative-bg text-negative",
          )}
        >
          <div className="flex min-w-0 items-start gap-2 max-md:flex-1">
            {feedback.tone === "success" ? (
              <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            )}
            <div className="min-w-0">
              <p className="font-medium text-foreground">{feedback.text}</p>
              {feedback.detail && <p className="mt-0.5 text-muted-foreground">{feedback.detail}</p>}
            </div>
          </div>
          {/* 手机：group 用 contents 展开成 banner 的直接子项，靠 order 让 × 留在首行右上角、刷新按钮折到下一行整行 */}
          <div className="flex shrink-0 items-center gap-1.5 max-md:contents">
            {feedback.refreshable && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="max-md:order-3 max-md:h-9 max-md:basis-full"
                onClick={() => {
                  reloadLedger();
                  setFeedback(null);
                }}
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                刷新最新数据
              </Button>
            )}
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="max-md:order-2 max-md:size-9 max-md:px-0"
              aria-label="关闭操作提示"
              onClick={() => setFeedback(null)}
            >
              <X className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        </div>
      )}

      {/* 默认折叠的待确认摘要：支持多选 checkbox 与全选，选中后弹出底部浮动批量操作条 */}
      <div
        id="ledger-pending-section"
        ref={pendingSectionRef}
        tabIndex={-1}
        className="rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        <PendingQueue
          rows={pending}
          expandSignal={pendingExpandSignal}
          selectedIds={selectedPendingIds}
          onChangeSelectedIds={setSelectedPendingIds}
          onSelectRow={(row) => setInspectTarget(row)}
        />
      </div>

      <KpiStrip columns={3} data-testid="ledger-kpi-grid">
        <KpiCell
          className="border-b sm:col-span-2 xl:col-span-1 xl:border-r xl:border-b-0"
          label="近 30 天已确认"
          icon={<Wallet className="size-4" strokeWidth={1.75} aria-hidden="true" />}
          value={money(daily.total)}
          badge={
            prevTotal != null && prevTotal > 0 ? (
              <DeltaBadge
                state={daily.total > prevTotal ? "up" : daily.total < prevTotal ? "down" : "flat"}
                ratio={(daily.total - prevTotal) / prevTotal}
              />
            ) : (
              <DeltaBadge state="not_comparable" reason="不可比" />
            )
          }
          conclusion={daily.average != null ? `覆盖的 ${daily.coveredDays} 天里日均 ${money(daily.average)}` : "这 30 天没有来源覆盖"}
          footnote={`${mmdd(daily.days[0]?.date ?? asOf)} 至 ${mmdd(asOf)} · 只算已确认 · 缺口日不当 0 天`}
        />
        <KpiCell
          className="border-b sm:border-r sm:border-b-0"
          label="待确认"
          icon={<ClockAlert className="size-4" strokeWidth={1.75} aria-hidden="true" />}
          value={`${pending.length}`}
          unit="笔"
          conclusion={pending.length ? `${money(sum(pending))} 不计入合计` : "没有要处理的"}
          footnote="勾选可批量确认；确认后才进合计"
        />
        <KpiCell
          label="不计入 / 已作废"
          icon={<Ban className="size-4" strokeWidth={1.75} aria-hidden="true" />}
          value={`${excludedOrVoided.length}`}
          unit="笔"
          conclusion={excludedOrVoided.length ? `${money(sum(excludedOrVoided))} 永远不进合计` : "没有被排除或作废的账"}
          footnote="重复、排除或作废；保留审计记录，不物理删除"
        />
      </KpiStrip>

      <div className="grid gap-4 xl:grid-cols-5">
        <Section
          className={cn("xl:col-span-3", PHONE_CARD)}
          title="近 30 天每日"
          icon={ChartColumnBig}
          description="实心 = 已确认；琥珀虚框 = 待确认（不计入）；斜线 = 来源没覆盖；虚线 = 覆盖日的日均（对照）"
        >
          <LedgerDailyChart
            days={daily.days}
            average={daily.average}
            onDayClick={(day) => {
              const dayRows = list.filter((r) => r.business_date === day.date);
              setDrill({
                title: `每日分析 · ${day.date}`,
                subtitle: dayRows.length
                  ? `${dayRows.length} 笔记录 · ${day.state === "gap" ? "部分来源滞后" : "来源覆盖完整"}`
                  : day.state === "gap"
                    ? "来源未覆盖该日（无数据，非 0）"
                    : "已覆盖 · 当日无消费",
                body: (
                  <DayDetailPanel
                    date={day.date}
                    allRows={list}
                    dailyAvgMinor={daily.average}
                    isGapDay={day.state === "gap"}
                    onSelectEntry={(r) => {
                      setDrill(null);
                      setInspectTarget(r);
                    }}
                  />
                ),
                evidenceSummary: day.state === "gap" ? "覆盖核验 · 该日存在来源缺口" : "覆盖核验 · 当日来源正常",
                evidence: (
                  <p className="text-xs text-muted-foreground">
                    {day.state === "gap"
                      ? `业务日 ${day.date} 未被全部账单来源覆盖，缺口日不按 0 参与日均计算。`
                      : `统计范围：${day.date} 北京时间，日均基准来自近 30 天已覆盖日。`}
                  </p>
                ),
                actions: (
                  <div className="flex w-full items-center justify-between gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="max-md:h-10"
                      onClick={() => {
                        setDrill(null);
                        openCreateModal({ date: day.date });
                      }}
                    >
                      <Plus className="size-3.5" aria-hidden="true" />
                      补记该日一笔
                    </Button>
                    <Button type="button" size="sm" variant="ghost" className="max-md:h-10" onClick={() => setDrill(null)}>
                      关闭
                    </Button>
                  </div>
                ),
              });
            }}
          />
        </Section>
        <Section
          className={cn("xl:col-span-2", PHONE_CARD)}
          title="商户 Top 8 · 对比前 30 天"
          icon={Store}
          description={
            merchants.prevCovered
              ? `粗条 = 近 30 天，细条 = ${mmdd(merchants.prevStart)} 至 ${mmdd(merchants.prevEnd)}；只算已确认`
              : "前 30 天来源没覆盖完整，只画本期，不比较"
          }
        >
          <MerchantCompareBars
            rows={merchants.rows}
            prevCovered={merchants.prevCovered}
            onMerchantClick={(merchant) => {
              setDrill({
                title: merchant.merchant,
                subtitle: merchants.prevCovered
                  ? `近 30 天对比 ${mmdd(merchants.prevStart)} 至 ${mmdd(merchants.prevEnd)}`
                  : "近 30 天消费趋势与历史明细",
                headerLeading: <BrandIcon merchant={merchant.merchant} size="lg" decorative />,
                body: (
                  <MerchantDetailPanel
                    merchantName={merchant.merchant}
                    allRows={list}
                    asOf={asOf}
                    prevCovered={merchants.prevCovered}
                    onSelectEntry={(r) => {
                      setDrill(null);
                      setInspectTarget(r);
                    }}
                  />
                ),
                evidenceSummary: merchants.prevCovered
                  ? "对比口径 · 前后 30 天均已覆盖"
                  : "对比口径 · 前 30 天来源未完全覆盖",
                evidence: (
                  <p className="text-xs text-muted-foreground">
                    按商户名称「{merchant.merchant}」汇总已确认支出；待确认与作废记录不计入区间对比。
                  </p>
                ),
                actions: (
                  <div className="flex w-full items-center justify-between gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="max-md:h-10"
                      onClick={() => {
                        setDrill(null);
                        openCreateModal({ merchant: merchant.merchant });
                      }}
                    >
                      <Plus className="size-3.5" aria-hidden="true" />
                      记一笔该商户
                    </Button>
                    <Button type="button" size="sm" variant="ghost" className="max-md:h-10" onClick={() => setDrill(null)}>
                      关闭
                    </Button>
                  </div>
                ),
              });
            }}
          />
          {merchants.restCount > 0 && (
            <p className="num mt-3 text-xs text-muted-foreground">
              其余 {merchants.restCount} 个商户合计 {money(merchants.rest)}
            </p>
          )}
        </Section>
      </div>

      <Section
        className={PHONE_CARD}
        title="全部流水"
        icon={ReceiptText}
        description={
          isMobile
            ? "点按一笔看详情与审计版本；编辑、作废、确认入账都在详情底部"
            : "悬停或键盘 Tab 至行尾可编辑或作废账目；↑↓ 在行间移动，Enter 看详情与审计版本"
        }
      >
        <EntryLedgerTable
          rows={list}
          pageSize={50}
          onEdit={(row) => setEditTarget(row)}
          onVoid={(row) => setVoidTarget(row)}
          onMutated={handleWriteSuccess}
          onCreateSimilar={(row) =>
            openCreateModal({
              merchant: row.merchant_name ?? undefined,
              categoryId: row.category_id,
            })
          }
          onCreateClick={() => openCreateModal()}
        />
      </Section>

      {/* 底部浮动待确认批量操作条 */}
      <PendingBatchBar
        selectedRows={selectedPendingRows}
        busyAction={batchBusy}
        progressText={batchProgress}
        onBatchConfirm={() => void handleBatchConfirm()}
        onBatchReclassify={(catId) => void handleBatchReclassify(catId)}
        onBatchExclude={() => void handleBatchExclude()}
        onClearSelection={() => setSelectedPendingIds([])}
      />

      {/* 记一笔居中弹窗 */}
      <EntryFormDialog
        mode="create"
        open={createOpen}
        onClose={() => {
          setCreateOpen(false);
          setCreatePrefill(null);
        }}
        existingRows={list}
        onSuccess={handleWriteSuccess}
        initialMerchant={createPrefill?.merchant}
        initialDate={createPrefill?.date}
        initialCategoryId={createPrefill?.categoryId}
      />

      {/* 编辑账目居中弹窗 */}
      <EntryFormDialog
        mode="edit"
        open={editTarget != null}
        entry={editTarget}
        onClose={() => setEditTarget(null)}
        existingRows={list}
        onSuccess={handleWriteSuccess}
        onRefreshRequested={reloadLedger}
      />

      {/* 统一账目深度分析侧边栏（供待确认队列及图表跳转单笔复用） */}
      <EntryDetailDrawer
        row={inspectTarget}
        allRows={list}
        onClose={() => setInspectTarget(null)}
        onSelectEntry={(next) => setInspectTarget(next)}
        onEdit={(row) => setEditTarget(row)}
        onVoid={(row) => setVoidTarget(row)}
        onMutated={handleWriteSuccess}
        onCreateSimilar={(row) =>
          openCreateModal({
            merchant: row.merchant_name ?? undefined,
            categoryId: row.category_id,
          })
        }
      />

      {/* 作废二次确认弹窗 */}
      <EntryVoidDialog
        open={voidTarget != null}
        entry={voidTarget}
        allRows={list}
        onClose={() => setVoidTarget(null)}
        onVoided={handleWriteSuccess}
        onRefreshRequested={reloadLedger}
      />

      <ImportWizardDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        existingEntries={list}
        onImported={() => reloadLedger()}
        onGoToPending={handleGoToPending}
      />
      <ChartDetailSheet
        open={drill != null}
        onClose={() => setDrill(null)}
        title={drill?.title ?? ""}
        subtitle={drill?.subtitle}
        headerLeading={drill?.headerLeading}
        evidence={drill?.evidence}
        evidenceSummary={drill?.evidenceSummary}
        actions={drill?.actions}
      >
        {drill?.body ?? <p className="text-sm text-muted-foreground">暂无明细数据</p>}
      </ChartDetailSheet>
    </div>
  );
}

const FILTER_REASON_OPTIONS: { key: string; label: string }[] = [
  { key: "missing_evidence", label: "缺证据" },
  { key: "amount_inferred", label: "金额推断" },
  { key: "source_conflict", label: "来源冲突" },
  { key: "duplicate_candidate", label: "疑似重复" },
];

/** 默认折叠的待确认摘要：支持每行 checkbox 与全选，选中后弹出底部浮动批量操作条。 */
function PendingQueue({
  rows,
  expandSignal = 0,
  selectedIds,
  onChangeSelectedIds,
  onSelectRow,
}: {
  rows: EntryRow[];
  expandSignal?: number;
  selectedIds: string[];
  onChangeSelectedIds: (next: string[]) => void;
  onSelectRow: (row: EntryRow) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [reasonFilter, setReasonFilter] = useState<string>("all");
  const selectAllRef = useRef<HTMLInputElement | null>(null);
  const isMobile = useIsMobile();

  useEffect(() => {
    if (expandSignal > 0) {
      setExpanded(true);
      setReasonFilter("all");
    }
  }, [expandSignal]);

  const total = rows.reduce((sum, row) => sum + row.amount_minor, 0);
  const countByKey = rows.reduce<Record<string, number>>((acc, row) => {
    const key = row.pending_reason ?? "other";
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});
  const extraReasons = Object.keys(countByKey).filter(
    (k) => !FILTER_REASON_OPTIONS.some((opt) => opt.key === k),
  );
  const filterOptions = [
    ...FILTER_REASON_OPTIONS,
    ...extraReasons.map((key) => ({ key, label: pendingReason(key === "other" ? null : key) })),
  ];
  const filteredRows =
    expanded && reasonFilter !== "all"
      ? rows.filter((row) => (row.pending_reason ?? "other") === reasonFilter)
      : rows;
  const filteredTotal = filteredRows.reduce((sum, row) => sum + row.amount_minor, 0);
  const visible = expanded ? filteredRows : rows.slice(0, PENDING_PREVIEW_COUNT);
  const canToggle = rows.length > PENDING_PREVIEW_COUNT;
  const activeOptionLabel = filterOptions.find((o) => o.key === reasonFilter)?.label ?? "全部原因";

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const visibleSelectedCount = visible.filter((r) => selectedSet.has(r.entry_id)).length;
  const allVisibleSelected = visible.length > 0 && visibleSelectedCount === visible.length;
  const someVisibleSelected = visibleSelectedCount > 0 && !allVisibleSelected;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  if (!rows.length) return null;

  const toggleOne = (entryId: string) => {
    if (selectedSet.has(entryId)) {
      onChangeSelectedIds(selectedIds.filter((id) => id !== entryId));
    } else {
      onChangeSelectedIds([...selectedIds, entryId]);
    }
  };

  const toggleAllVisible = () => {
    const visibleIds = visible.map((r) => r.entry_id);
    if (allVisibleSelected) {
      const drop = new Set(visibleIds);
      onChangeSelectedIds(selectedIds.filter((id) => !drop.has(id)));
    } else {
      const merged = new Set([...selectedIds, ...visibleIds]);
      onChangeSelectedIds([...merged]);
    }
  };

  const reasonCounts = rows.reduce<Record<string, number>>((acc, row) => {
    const label = pendingReason(row.pending_reason);
    acc[label] = (acc[label] ?? 0) + 1;
    return acc;
  }, {});
  const reasonSummary = Object.entries(reasonCounts).sort((a, b) => b[1] - a[1]);

  return (
    <Section
      className={PHONE_CARD}
      title={`待确认队列（${rows.length} 笔）`}
      icon={ClockAlert}
      description={`合计 ${money(total)}，不计入本月与近 30 天统计 · 勾选多笔可批量确认、改分类或排除`}
      action={
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex min-h-8 cursor-pointer items-center gap-2 rounded-md border border-border bg-card px-2.5 text-xs font-medium text-foreground select-none hover:bg-muted/40 max-md:min-h-10">
            <input
              ref={selectAllRef}
              type="checkbox"
              checked={allVisibleSelected}
              onChange={toggleAllVisible}
              aria-label={`全选当前显示的 ${visible.length} 笔待确认账目`}
              data-testid="pending-select-all"
              className="size-4 cursor-pointer rounded border-border accent-[var(--ring)] focus-visible:ring-2 focus-visible:ring-ring max-md:size-6"
            />
            <span>全选（{visible.length}）</span>
          </label>
          {canToggle && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="max-md:h-10"
              aria-expanded={expanded}
              aria-controls="ledger-pending-list"
              data-testid="toggle-pending-queue"
              onClick={() =>
                setExpanded((v) => {
                  if (v) setReasonFilter("all");
                  return !v;
                })
              }
            >
              {expanded ? (
                <>
                  <ChevronUp className="size-4" aria-hidden="true" />
                  收起待确认队列
                </>
              ) : (
                <>
                  <ChevronDown className="size-4" aria-hidden="true" />
                  展开 {rows.length} 笔待确认
                </>
              )}
            </Button>
          )}
        </div>
      }
      contentClassName="flex flex-col gap-2"
    >
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {expanded
          ? reasonFilter === "all"
            ? `已展开全部 ${rows.length} 笔待确认账目，合计 ${money(total)}`
            : `已按原因筛选「${activeOptionLabel}」，显示 ${filteredRows.length} 笔，合计 ${money(filteredTotal)}`
          : `已收起待确认队列，当前显示前 ${visible.length} 笔，共 ${rows.length} 笔`}
      </div>
      {expanded && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground max-md:flex-col max-md:items-stretch">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium text-foreground">按原因分布：</span>
            {reasonSummary.map(([label, count]) => (
              <span key={label} className="num">
                {label} {count} 笔
              </span>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="ledger-pending-reason-filter" className="whitespace-nowrap text-xs text-muted-foreground">
              按原因筛选
            </label>
            <Select value={reasonFilter} onValueChange={setReasonFilter}>
              <SelectTrigger
                id="ledger-pending-reason-filter"
                size="sm"
                aria-label="按原因筛选"
                data-testid="pending-reason-filter"
                className="h-8 min-w-36 bg-card text-xs text-foreground max-md:h-10 max-md:flex-1"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                <SelectItem value="all" className="num text-xs">
                  全部原因（{rows.length}）
                </SelectItem>
                {filterOptions.map((opt) => (
                  <SelectItem key={opt.key} value={opt.key} className="num text-xs">
                    {opt.label}（{countByKey[opt.key] ?? 0}）
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      )}
      <div
        id="ledger-pending-list"
        className={
          expanded
            ? "max-h-[420px] divide-y divide-border/70 overflow-y-auto pr-1 max-md:max-h-none max-md:overflow-visible max-md:pr-0"
            : "divide-y divide-border/70"
        }
      >
        {visible.length === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 py-4 text-xs text-muted-foreground">
            <span>「{activeOptionLabel}」下暂无待确认账目。</span>
            <Button type="button" size="sm" variant="outline" className="max-md:h-10" onClick={() => setReasonFilter("all")}>
              查看全部原因
            </Button>
          </div>
        ) : (
          visible.map((row) => {
            const checked = selectedSet.has(row.entry_id);
            const label = row.merchant_name ?? "未知商户";
            return (
              <div
                key={row.entry_id}
                data-testid={`pending-row-${row.entry_id}`}
                data-selected={checked ? "true" : undefined}
                className={cn(
                  "today-entry-row flex min-h-11 w-full items-center gap-2 px-1.5 py-1.5 max-md:min-h-14 max-md:gap-1 max-md:px-0",
                  checked && "bg-muted/40",
                )}
              >
                {/* 手机：整个 44×44 的 label 都是勾选热区，checkbox 本体 24px（WCAG 2.5.8），与右侧行按钮之间留 4px 间隔 */}
                <label className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-muted/60 max-md:size-11">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleOne(row.entry_id)}
                    aria-label={`选择待确认账目 ${label} ${money(row.amount_minor, row.currency)}`}
                    data-testid={`pending-checkbox-${row.entry_id}`}
                    className="size-4 cursor-pointer rounded border-border accent-[var(--ring)] focus-visible:ring-2 focus-visible:ring-ring max-md:size-6"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => onSelectRow(row)}
                  className="flex min-h-9 min-w-0 flex-1 flex-wrap items-center gap-2.5 rounded-sm text-left focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-12 max-md:flex-nowrap max-md:gap-3 max-md:py-1.5"
                >
                  <BrandIcon merchant={row.merchant_name} categoryId={row.category_id} size={isMobile ? "md" : "sm"} />
                  <div className="min-w-36 flex-1 max-md:min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium">{label}</span>
                      <StatusBadge status="pending" reason={row.pending_reason} compact />
                    </div>
                    {/* 手机：按「日期 · 分类 ·」/「原因」两段换行，不在原因文字中间断成单字 */}
                    <p className="num mt-0.5 text-xs text-muted-foreground">
                      <span className="max-md:whitespace-nowrap">
                        {mmdd(row.business_date)} · {row.category_name} ·
                      </span>{" "}
                      <span className="max-md:whitespace-nowrap">{pendingReason(row.pending_reason)}</span>
                    </p>
                  </div>
                  <span className="num text-sm font-medium whitespace-nowrap text-muted-foreground max-md:shrink-0">
                    {money(row.amount_minor, row.currency)}
                  </span>
                </button>
              </div>
            );
          })
        )}
      </div>
      {canToggle && !expanded && (
        <div className="flex items-center justify-between pt-1 text-xs text-muted-foreground">
          <span className="num">
            {isMobile
              ? `仅显示前 ${PENDING_PREVIEW_COUNT} 笔，其余 ${rows.length - PENDING_PREVIEW_COUNT} 笔已折叠。`
              : `当前仅显示前 ${PENDING_PREVIEW_COUNT} 笔摘要，其余 ${rows.length - PENDING_PREVIEW_COUNT} 笔已折叠以保留首屏图表视野。`}
          </span>
        </div>
      )}
    </Section>
  );
}

function pendingReason(reason: string | null): string {
  return (
    (
      {
        missing_evidence: "缺少来源证据",
        amount_inferred: "金额来自推断",
        source_conflict: "来源信息冲突",
        duplicate_candidate: "疑似重复",
        invalid_mapping: "列映射或分类待修",
      } as Record<string, string>
    )[reason ?? ""] ?? "待人工确认"
  );
}
