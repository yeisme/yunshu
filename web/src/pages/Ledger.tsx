import { Ban, ChartColumnBig, ClockAlert, ReceiptText, Store, Wallet } from "lucide-react";
import { Ledger } from "@/mygo";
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
import { LedgerDailyChart, MerchantCompareBars } from "@/components/yunshu/charts/LedgerCharts";

/** 账本（本轮只读）：近 30 天两张对照图 + 全部流水（分组 / 筛选 / 列显隐 / 行详情）。写操作要 expected_revision，等后端接上再开。 */
export default function LedgerPage() {
  const { version } = useWorkspace();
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
  if (list.length === 0) return <EmptyState variant="no_data" />;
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
          <LedgerDailyChart days={daily.days} average={daily.average} />
        </Section>
        <Section
          className="xl:col-span-2"
          title="商户 Top 8 · 对比前 30 天"
          icon={Store}
          description={merchants.prevCovered ? `粗条 = 近 30 天，细条 = ${mmdd(merchants.prevStart)} 至 ${mmdd(merchants.prevEnd)}；只算已确认` : "前 30 天来源没覆盖完整，只画本期，不比较"}
        >
          <MerchantCompareBars rows={merchants.rows} prevCovered={merchants.prevCovered} />
          {merchants.restCount > 0 && <p className="num mt-3 text-xs text-muted-foreground">其余 {merchants.restCount} 个商户合计 {money(merchants.rest)}</p>}
        </Section>
      </div>
      <Section title="全部流水" icon={ReceiptText} description="只读：确认、标不计入、改分类需要后端的 expected_revision 与审计；↑↓ 在行间移动，Enter 看详情">
        <EntriesTable rows={list} pageSize={50} />
      </Section>
    </div>
  );
}
