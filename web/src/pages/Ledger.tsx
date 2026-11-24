import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Ban, ChartColumnBig, ChevronDown, ChevronUp, ClockAlert, FileUp, ReceiptText, Store, Wallet } from "lucide-react";
import { Ledger, type EntryRow } from "@/mygo";
import { useGo, useWorkspace } from "@/lib/go";
import { isPreview } from "@/lib/mygo-preview";
import { useSessionImportedEntries } from "@/lib/import-preview";
import { money, mmdd } from "@/lib/format";
import { dailyWindow, merchantCompare } from "@/lib/derive/ledger";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Section } from "@/components/yunshu/Section";
import { KpiCell, KpiStrip } from "@/components/yunshu/KpiCard";
import { DeltaBadge } from "@/components/yunshu/DeltaBadge";
import { EntriesTable } from "@/components/yunshu/EntriesTable";
import { EmptyState, LoadError } from "@/components/yunshu/EmptyState";
import { ImportWizardDialog } from "@/components/yunshu/import";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { StatusBadge } from "@/components/yunshu/StatusBadge";
import { Button } from "@/components/ui/button";
import { LedgerDailyChart, MerchantCompareBars } from "@/components/yunshu/charts/LedgerCharts";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";

const PENDING_PREVIEW_COUNT = 3;

/** 账本（本轮只读）：紧凑折叠待确认摘要 + 近 30 天 KPI 与两张对照图 + 全部流水。 */
export default function LedgerPage() {
  const { info, version } = useWorkspace();
  const [importOpen, setImportOpen] = useState(false);
  const [pendingExpandSignal, setPendingExpandSignal] = useState(0);
  const [pendingJumpLive, setPendingJumpLive] = useState("");
  const pendingSectionRef = useRef<HTMLDivElement | null>(null);
  const [drill, setDrill] = useState<{ title: string; subtitle: string; body: ReactNode; evidence?: ReactNode } | null>(null);
  useEffect(() => {
    if (sessionStorage.getItem("yunshu.openImport") === "1") {
      sessionStorage.removeItem("yunshu.openImport");
      setImportOpen(true);
    }
  }, []);

  const rows = useGo(() => Ledger.entries("", "", "all", 0), [version]);
  const today = useGo(() => Ledger.today(), [version]);
  const sessionImported = useSessionImportedEntries(info?.dataset);

  const rawRows = rows.data?.rows;
  const list = useMemo(() => {
    const base = rawRows ?? [];
    if (!isPreview() || sessionImported.length === 0) return base;
    const seen = new Set(base.map((r) => r.entry_id));
    return [...sessionImported.filter((r) => !seen.has(r.entry_id)), ...base];
  }, [rawRows, sessionImported]);

  const handleGoToPending = () => {
    setImportOpen(false);
    setPendingExpandSignal((n) => n + 1);
    setPendingJumpLive("已跳转至待确认队列，新导入账目不计入合计");
    setTimeout(() => {
      pendingSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      pendingSectionRef.current?.focus();
    }, 60);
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
        <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
          <p className="text-xs text-muted-foreground">导入第一份账单，开始建立自己的账本。</p>
          <Button type="button" size="sm" onClick={() => setImportOpen(true)} data-testid="ledger-open-import-btn">
            <FileUp className="size-4" aria-hidden="true" />
            导入 CSV
          </Button>
        </div>
        <EmptyState
          variant="no_data"
          title="还没有账单 · 导入第一份 CSV 建立账本"
          description="导入 CSV 后先进入待确认队列，确认后才会计入合计。"
          onAction={() => setImportOpen(true)}
          actionLabel="导入账单"
        />
        <ImportWizardDialog
          open={importOpen}
          onClose={() => setImportOpen(false)}
          existingEntries={list}
          onImported={() => rows.reload()}
          onGoToPending={handleGoToPending}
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
  const pending = list.filter((r) => r.status === "pending");
  const excluded = list.filter((r) => r.status === "excluded");
  const sum = (xs: typeof list) => xs.reduce((s, r) => s + r.amount_minor, 0);

  return (
    <div className="grid gap-4" data-testid="ledger-page">
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {pendingJumpLive}
      </div>
      {/* 紧凑页顶工具条（唯一 h1 与演示胶囊收敛于 App 顶栏） */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
        <span className="text-xs text-muted-foreground">待确认账目不计入合计；点击任一行或图表柱查看明细。</span>
        <Button type="button" size="sm" onClick={() => setImportOpen(true)} data-testid="ledger-open-import-btn">
          <FileUp className="size-4" aria-hidden="true" />
          导入 CSV
        </Button>
      </div>

      {/* 默认折叠的待确认摘要：仅前 3 条，确保 KPI 与两张对照图稳居首屏 */}
      <div
        id="ledger-pending-section"
        ref={pendingSectionRef}
        tabIndex={-1}
        className="rounded-xl focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        <PendingQueue
          rows={pending}
          expandSignal={pendingExpandSignal}
          onSelectRow={(row) =>
          setDrill({
            title: row.merchant_name ?? "未知商户",
            subtitle: `${row.business_date} · 待确认（不计入合计）`,
            body: (
              <div className="flex flex-col gap-3 text-sm">
                <dl className="grid grid-cols-[auto_1fr] gap-2">
                  <dt className="text-muted-foreground">金额</dt>
                  <dd className="num text-right font-medium">{money(row.amount_minor, row.currency)}</dd>
                  <dt className="text-muted-foreground">分类</dt>
                  <dd className="text-right">{row.category_name}</dd>
                  <dt className="text-muted-foreground">待确认原因</dt>
                  <dd className="text-right text-warning">{pendingReason(row.pending_reason)}</dd>
                </dl>
                <p className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
                  只读说明：确认、排除或改分类需要一次性 confirmation_token 与 expected_revision（当前第 {row.revision} 版），后端签发草稿票据后方可写入。
                </p>
              </div>
            ),
            evidence: (
              <p className="text-xs text-muted-foreground">
                Ledger.Entries · {row.entry_id} · 来源引用 {row.source_ref_count} 条
              </p>
            ),
          })
        }
        />
      </div>

      <KpiStrip columns={3} data-testid="ledger-kpi-grid">
        <KpiCell
          className="border-b sm:col-span-2 xl:col-span-1 xl:border-r xl:border-b-0"
          label="近 30 天已确认"
          icon={<Wallet className="size-4" strokeWidth={1.75} aria-hidden />}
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
          icon={<ClockAlert className="size-4" strokeWidth={1.75} aria-hidden />}
          value={`${pending.length}`}
          unit="笔"
          conclusion={pending.length ? `${money(sum(pending))} 不计入合计` : "没有要处理的"}
          footnote="确认后才进合计；点表格或待确认行看原因"
        />
        <KpiCell
          label="不计入"
          icon={<Ban className="size-4" strokeWidth={1.75} aria-hidden />}
          value={`${excluded.length}`}
          unit="笔"
          conclusion={excluded.length ? `${money(sum(excluded))} 永远不进合计` : "没有被排除的账"}
          footnote="重复、非个人、手动排除；划线显示，不删除"
        />
      </KpiStrip>

      <div className="grid gap-4 xl:grid-cols-5">
        <Section
          className="xl:col-span-3"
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
                title: `每日流水 · ${day.date}`,
                subtitle: dayRows.length ? `${dayRows.length} 笔流水` : "覆盖与缺口明细",
                body: dayRows.length ? (
                  <div className="divide-y">
                    {dayRows.map((r) => (
                      <div key={r.entry_id} className="flex items-center justify-between py-2 text-sm">
                        <span>{r.merchant_name ?? "未知商户"}</span>
                        <span className="num">{money(r.amount_minor, r.currency)}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">无数据，非 0</p>
                ),
                evidence: (
                  <p className="text-xs text-muted-foreground">
                    {day.state === "gap" ? "来源未覆盖该日" : "Ledger.DailyExpense + Ledger.Entries"}
                  </p>
                ),
              });
            }}
          />
        </Section>
        <Section
          className="xl:col-span-2"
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
              const merchantRows = list.filter((r) => r.merchant_name === merchant.merchant);
              setDrill({
                title: `商户流水 · ${merchant.merchant}`,
                subtitle: "近 30 天与前期对比",
                body: merchantRows.length ? (
                  <div className="divide-y">
                    {merchantRows.map((r) => (
                      <div key={r.entry_id} className="flex items-center justify-between py-2 text-sm">
                        <span>{r.business_date}</span>
                        <span className="num">{money(r.amount_minor, r.currency)}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">无数据，非 0</p>
                ),
                evidence: <p className="text-xs text-muted-foreground">Ledger.Entries · merchant={merchant.merchant}</p>,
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

      <Section title="全部流水" icon={ReceiptText} description="只读：确认、标不计入、改分类需要后端的 expected_revision 与审计；↑↓ 在行间移动，Enter 看详情">
        <EntriesTable rows={list} pageSize={50} />
      </Section>

      <ImportWizardDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        existingEntries={list}
        onImported={() => rows.reload()}
        onGoToPending={handleGoToPending}
      />
      <ChartDetailSheet open={drill != null} onClose={() => setDrill(null)} title={drill?.title ?? ""} subtitle={drill?.subtitle} evidence={drill?.evidence}>
        {drill?.body ?? <p className="text-sm text-muted-foreground">无数据</p>}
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

/** 默认折叠的待确认摘要：首屏只展前 3 条；展开态提供按原因筛选下拉与 aria-live 播报（UI-BEAUTY-V1 §B Ledger）。 */
function PendingQueue({
  rows,
  expandSignal = 0,
  onSelectRow,
}: {
  rows: EntryRow[];
  expandSignal?: number;
  onSelectRow: (row: EntryRow) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [reasonFilter, setReasonFilter] = useState<string>("all");
  useEffect(() => {
    if (expandSignal > 0) {
      setExpanded(true);
      setReasonFilter("all");
    }
  }, [expandSignal]);
  if (!rows.length) return null;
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

  const reasonCounts = rows.reduce<Record<string, number>>((acc, row) => {
    const label = pendingReason(row.pending_reason);
    acc[label] = (acc[label] ?? 0) + 1;
    return acc;
  }, {});
  const reasonSummary = Object.entries(reasonCounts).sort((a, b) => b[1] - a[1]);

  return (
    <Section
      title={`待确认队列（${rows.length} 笔）`}
      icon={ClockAlert}
      description={`合计 ${money(total)}，不计入本月与近 30 天统计 · 点按单行查看待确认原因`}
      action={
        canToggle ? (
          <Button
            size="sm"
            variant="outline"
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
                <ChevronUp className="size-4" aria-hidden />
                收起待确认队列
              </>
            ) : (
              <>
                <ChevronDown className="size-4" aria-hidden />
                展开 {rows.length} 笔待确认
              </>
            )}
          </Button>
        ) : undefined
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
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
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
                className="h-8 min-w-36 bg-card text-xs text-foreground"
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
        className={expanded ? "max-h-[420px] divide-y divide-border/70 overflow-y-auto pr-1" : "divide-y divide-border/70"}
      >
        {visible.length === 0 ? (
          <div className="flex items-center justify-between gap-3 py-4 text-xs text-muted-foreground">
            <span>「{activeOptionLabel}」下暂无待确认账目。</span>
            <Button size="sm" variant="outline" onClick={() => setReasonFilter("all")}>
              查看全部原因
            </Button>
          </div>
        ) : (
          visible.map((row) => (
            <button
              type="button"
              key={row.entry_id}
              onClick={() => onSelectRow(row)}
              className="today-entry-row flex min-h-11 w-full flex-wrap items-center gap-2.5 px-1.5 py-2 text-left"
            >
              <BrandIcon merchant={row.merchant_name} categoryId={row.category_id} size="sm" />
              <div className="min-w-36 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium">{row.merchant_name ?? "未知商户"}</span>
                  <StatusBadge status="pending" reason={row.pending_reason} compact />
                </div>
                <p className="num mt-0.5 text-xs text-muted-foreground">
                  {mmdd(row.business_date)} · {row.category_name} · {pendingReason(row.pending_reason)}
                </p>
              </div>
              <span className="num text-sm font-medium text-muted-foreground">{money(row.amount_minor, row.currency)}</span>
            </button>
          ))
        )}
      </div>
      {canToggle && !expanded && (
        <div className="flex items-center justify-between pt-1 text-xs text-muted-foreground">
          <span className="num">当前仅显示前 {PENDING_PREVIEW_COUNT} 笔摘要，其余 {rows.length - PENDING_PREVIEW_COUNT} 笔已折叠以保留首屏图表视野。</span>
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
