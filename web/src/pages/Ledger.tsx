import { useEffect, useState, type ReactNode } from "react";
import { Ban, ChartColumnBig, ClockAlert, FileUp, ReceiptText, Store, Wallet } from "lucide-react";
import { Ledger, type EntryRow } from "@/mygo";
import { useGo, useWorkspace } from "@/lib/go";
import { isPreview } from "@/lib/mygo-preview";
import { money, mmdd } from "@/lib/format";
import { dailyWindow, merchantCompare } from "@/lib/derive/ledger";
import { Skeleton } from "@/components/ui/skeleton";
import { Section } from "@/components/yunshu/Section";
import { KpiCard } from "@/components/yunshu/KpiCard";
import { DeltaBadge } from "@/components/yunshu/DeltaBadge";
import { EntriesTable } from "@/components/yunshu/EntriesTable";
import { EmptyState, LoadError } from "@/components/yunshu/EmptyState";
import { ImportWizard } from "@/components/yunshu/ImportWizard";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { StatusBadge } from "@/components/yunshu/StatusBadge";
import { Button } from "@/components/ui/button";
import { LedgerDailyChart, MerchantCompareBars } from "@/components/yunshu/charts/LedgerCharts";
import { DemoDataBanner } from "@/components/yunshu/DemoDataBanner";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";

/** 账本（本轮只读）：近 30 天两张对照图 + 全部流水（分组 / 筛选 / 列显隐 / 行详情）。写操作要 expected_revision，等后端接上再开。 */
export default function LedgerPage() {
  const { version } = useWorkspace();
  const [importOpen, setImportOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const [drill, setDrill] = useState<{ title: string; subtitle: string; body: ReactNode; evidence?: ReactNode } | null>(null);
  useEffect(() => { if (sessionStorage.getItem("yunshu.openImport") === "1") { sessionStorage.removeItem("yunshu.openImport"); setImportOpen(true); } }, []);
  const rows = useGo(() => Ledger.entries("", "", "all", 0), [version]);
  const today = useGo(() => Ledger.today(), [version]);
  if (rows.loading && !rows.data) {
    return (
      <div className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-36" />)}</div>
        <Skeleton className="h-96" />
      </div>
    );
  }
  if (rows.error || !rows.data) return <LoadError error={rows.error} onRetry={rows.reload} />;
  const list = rows.data.rows;
  if (list.length === 0) return <div className="grid gap-4"><div className="flex items-center justify-between border-b pb-4"><div><h1 className="text-xl font-semibold">账本</h1><p className="mt-1 text-xs text-muted-foreground">导入第一份账单，开始建立自己的账本。</p></div><Button size="sm" onClick={() => setImportOpen(true)}><FileUp className="size-4" />导入 CSV</Button></div><EmptyState variant="no_data" title="还没有账单" description="导入 CSV 后先进入待确认队列，确认后才会计入合计。" onAction={() => setImportOpen(true)} actionLabel="导入账单" /><ImportWizard open={importOpen} onClose={() => setImportOpen(false)} onImported={rows.reload} /></div>;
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
    <div className="grid gap-4">
      <DemoDataBanner marker="演示数据 · 非真实" />
      <div className="flex items-center justify-between border-b pb-4"><div><h1 className="text-xl font-semibold">账本</h1><p className="mt-1 text-xs text-muted-foreground">待确认账目不会直接进入合计。</p></div><Button size="sm" onClick={() => setImportOpen(true)}><FileUp className="size-4" />导入 CSV</Button></div>
      <PendingQueue rows={pending} notice={notice} onNotice={setNotice} />
      <div className="grid gap-4 sm:grid-cols-3">
        <KpiCard
          label="近 30 天已确认"
          icon={<Wallet className="size-4" strokeWidth={1.75} />}
          value={money(daily.total)}
          badge={prevTotal != null && prevTotal > 0 ? <DeltaBadge state={daily.total > prevTotal ? "up" : daily.total < prevTotal ? "down" : "flat"} ratio={(daily.total - prevTotal) / prevTotal} /> : <DeltaBadge state="not_comparable" reason="不可比" />}
          conclusion={daily.average != null ? `覆盖的 ${daily.coveredDays} 天里日均 ${money(daily.average)}` : "这 30 天没有来源覆盖"}
          footnote={`${mmdd(daily.days[0]?.date ?? asOf)} 至 ${mmdd(asOf)} · 只算已确认 · 缺口日不当 0 天`}
        />
        <KpiCard
          label="待确认"
          icon={<ClockAlert className="size-4" strokeWidth={1.75} />}
          value={`${pending.length}`}
          unit="笔"
          conclusion={pending.length ? `${money(sum(pending))} 不计入合计` : "没有要处理的"}
          footnote="确认后才进合计；点表格里那一行看原因"
        />
        <KpiCard
          label="不计入"
          icon={<Ban className="size-4" strokeWidth={1.75} />}
          value={`${excluded.length}`}
          unit="笔"
          conclusion={excluded.length ? `${money(sum(excluded))} 永远不进合计` : "没有被排除的账"}
          footnote="重复、非个人、手动排除；划线显示，不删除"
        />
      </div>
      <div className="grid gap-4 xl:grid-cols-5">
        <Section
          className="xl:col-span-3"
          title="近 30 天每日"
          icon={ChartColumnBig}
          description="实心 = 已确认；琥珀虚框 = 待确认（不计入）；斜线 = 来源没覆盖；虚线 = 覆盖日的日均（对照）"
        >
          <LedgerDailyChart days={daily.days} average={daily.average} onDayClick={(day) => { const dayRows = list.filter((r) => r.business_date === day.date); setDrill({ title: `每日流水 · ${day.date}`, subtitle: dayRows.length ? `${dayRows.length} 笔流水` : "覆盖与缺口明细", body: dayRows.length ? <div className="divide-y">{dayRows.map((r) => <div key={r.entry_id} className="flex items-center justify-between py-2 text-sm"><span>{r.merchant_name ?? "未知商户"}</span><span className="num">{money(r.amount_minor, r.currency)}</span></div>)}</div> : <p className="text-sm text-muted-foreground">无数据，非 0</p>, evidence: <p className="text-xs text-muted-foreground">{day.state === "gap" ? "来源未覆盖该日" : "Ledger.DailyExpense + Ledger.Entries"}</p> }); }} />
        </Section>
        <Section
          className="xl:col-span-2"
          title="商户 Top 8 · 对比前 30 天"
          icon={Store}
          description={merchants.prevCovered ? `粗条 = 近 30 天，细条 = ${mmdd(merchants.prevStart)} 至 ${mmdd(merchants.prevEnd)}；只算已确认` : "前 30 天来源没覆盖完整，只画本期，不比较"}
        >
          <MerchantCompareBars rows={merchants.rows} prevCovered={merchants.prevCovered} onMerchantClick={(merchant) => { const merchantRows = list.filter((r) => r.merchant_name === merchant.merchant); setDrill({ title: `商户流水 · ${merchant.merchant}`, subtitle: "近 30 天与前期对比", body: merchantRows.length ? <div className="divide-y">{merchantRows.map((r) => <div key={r.entry_id} className="flex items-center justify-between py-2 text-sm"><span>{r.business_date}</span><span className="num">{money(r.amount_minor, r.currency)}</span></div>)}</div> : <p className="text-sm text-muted-foreground">无数据，非 0</p>, evidence: <p className="text-xs text-muted-foreground">Ledger.Entries · merchant={merchant.merchant}</p> }); }} />
          {merchants.restCount > 0 && <p className="num mt-3 text-xs text-muted-foreground">其余 {merchants.restCount} 个商户合计 {money(merchants.rest)}</p>}
        </Section>
      </div>
      <Section title="全部流水" icon={ReceiptText} description="只读：确认、标不计入、改分类需要后端的 expected_revision 与审计；↑↓ 在行间移动，Enter 看详情">
        <EntriesTable rows={list} pageSize={50} />
      </Section>
      <ImportWizard open={importOpen} onClose={() => setImportOpen(false)} onImported={rows.reload} />
      <ChartDetailSheet open={drill != null} onClose={() => setDrill(null)} title={drill?.title ?? ""} subtitle={drill?.subtitle} evidence={drill?.evidence}>{drill?.body ?? <p className="text-sm text-muted-foreground">无数据</p>}</ChartDetailSheet>
    </div>
  );
}

function PendingQueue({ rows, notice, onNotice }: { rows: EntryRow[]; notice: string; onNotice: (value: string) => void }) {
  if (!rows.length) return null;
  const total = rows.reduce((sum, row) => sum + row.amount_minor, 0);
  const action = (label: string) => onNotice(label + "需要一次性 confirmation_token 与 expected_revision，当前 binding 会拒绝无票据请求。");
  return <Section title="待确认队列" icon={ClockAlert} description={"共 " + rows.length + " 笔，合计 " + money(total) + "。确认后才进入统计。"}>
    {notice && <p className="mb-3 rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-xs text-warning" role="status">{notice}</p>}
    <div className="mb-3 flex items-center justify-between gap-2"><span className="text-xs text-muted-foreground">批量影响预览：确认后合计将增加 {money(total)}</span><Button size="xs" variant="outline" onClick={() => action("批量确认")}>批量确认</Button></div>
    <div className="divide-y divide-border/70">{rows.map((row) => <div key={row.entry_id} className="flex flex-wrap items-center gap-2.5 py-3"><BrandIcon merchant={row.merchant_name} categoryId={row.category_id} size="sm" /><div className="min-w-36 flex-1"><div className="flex items-center gap-2"><span className="truncate text-sm font-medium">{row.merchant_name ?? "未知商户"}</span><StatusBadge status="pending" reason={row.pending_reason} compact /></div><p className="mt-0.5 text-xs text-muted-foreground">{mmdd(row.business_date)} · {row.category_name} · {pendingReason(row.pending_reason)}</p></div><span className="num text-sm font-medium">{money(row.amount_minor, row.currency)}</span><div className="flex items-center gap-1"><Button size="xs" variant="outline" onClick={() => action("确认")}>确认</Button><Button size="xs" variant="ghost" onClick={() => action("排除")}>排除</Button><Button size="xs" variant="ghost" onClick={() => action("改分类")}>改分类</Button></div></div>)}</div>
  </Section>;
}
function pendingReason(reason: string | null): string { return ({ missing_evidence: "缺少来源证据", amount_inferred: "金额来自推断", source_conflict: "来源信息冲突", duplicate_candidate: "疑似重复", invalid_mapping: "列映射或分类待修" } as Record<string, string>)[reason ?? ""] ?? "待人工确认"; }
