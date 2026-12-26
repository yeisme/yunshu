import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, RefreshCw, AlertTriangle, Database } from "@/lib/ink-icons";
import { BalanceSheet, Ledger, type AssetValuation, type Source } from "@/mygo";
import { useGo, useWorkspace } from "@/lib/go";
import { ledgerFreshness, liabilityLinks, valuationFreshness, type FreshnessRow } from "@/lib/derive/settings";
import { mmdd, money, timeHM } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { YunshuIcon } from "@/components/yunshu/YunshuIcon";
import { LoadError } from "@/components/yunshu/EmptyState";
import { FxSnapshotsSection } from "./FxSnapshotsSection";
import { SourcesSection } from "./SourcesSection";
import { useSettingsDisclosure } from "./SettingsNavigation";

const SOURCE_GROUPS = { ledger: "账单来源", valuation: "资产估值" } as const;
const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function DetailList({ items }: { items: readonly { label: string; value: string; num?: boolean; muted?: boolean }[] }) {
  return (
    <dl className="ys-inspector-section grid grid-cols-[auto_1fr] gap-2.5 p-4 text-sm">
      {items.map((it) => (
        <div key={it.label} className="contents">
          <dt className="text-muted-foreground">{it.label}</dt>
          <dd className={cn("text-right", it.num && "num", it.muted ? "text-xs text-muted-foreground" : "font-medium")}>
            {it.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function AccountDataSettings({ onAnnounce }: { onAnnounce: (text: string) => void }) {
  const { version } = useWorkspace();
  const [sourcesExpanded, setSourcesExpanded] = useSettingsDisclosure("settings-sources");
  const [drill, setDrill] = useState<{ title: string; subtitle: string; body: ReactNode; evidence?: ReactNode } | null>(null);
  const today = useGo(() => Ledger.today(), [version]);
  const sheet = useGo(() => BalanceSheet.snapshot(), [version]);

  const refresh = () => {
    today.reload();
    sheet.reload();
    onAnnounce("正在刷新账单来源和资产估值");
  };

  if (today.error) return <LoadError error={today.error} onRetry={today.reload} />;
  if (!today.data) return <Skeleton className="h-28 w-full rounded-xl" />;

  const { data: d, meta } = today.data;
  const asOf = meta.as_of;
  const ledgerRows = ledgerFreshness(d.source_coverage.sources, asOf);
  const connectedLedgerRows = ledgerRows.filter((r) => r.tier !== "never");
  const ledgerStaleRows = connectedLedgerRows.filter((r) => r.tier === "stale");
  const ledgerHealthyCount = connectedLedgerRows.length - ledgerStaleRows.length;

  const valuationRows = sheet.data?.assets ? valuationFreshness(sheet.data.assets) : [];
  const valuationStaleRows = valuationRows.filter((r) => r.tier === "stale");
  const valuationHealthyCount = valuationRows.length - valuationStaleRows.length;

  const liabilityRows = sheet.data?.liabilities ? liabilityLinks(sheet.data.liabilities) : [];
  const liabilityUnlinkedCount = liabilityRows.filter((l) => l.link === "unlinked").length;

  const totalSourceItems = ledgerRows.length + valuationRows.length;
  const sourceById = new Map(d.source_coverage.sources.map((s) => [s.source_id, s]));
  const assetById = new Map((sheet.data?.assets ?? []).map((a) => [a.asset_id, a]));

  const openSourceDetail = (source: Source | null, row: FreshnessRow) => {
    setDrill({
      title: `${SOURCE_GROUPS.ledger} · ${row.name}`,
      subtitle: "同步状态、覆盖区间与缺口",
      body: source ? (
        <DetailList
          items={[
            { label: "状态", value: row.tier_label ?? (source.status === "active" ? "正常" : source.status) },
            { label: "最后成功", value: source.last_success_at ?? "—", num: true },
            { label: "覆盖区间", value: `${source.coverage_start ?? "—"} → ${source.coverage_end ?? "—"}`, num: true },
            { label: "缺口天数", value: row.coverage && row.coverage.gap_days > 0 ? `缺 ${row.coverage.gap_days} 天（截至 ${asOf.slice(0, 10)}）` : "无缺口", num: true },
            { label: "有效期说明", value: row.threshold_why, muted: true },
          ]}
        />
      ) : (
        <p className="text-sm text-muted-foreground">该来源尚未连接，可在账本页导入 CSV 建立来源覆盖。</p>
      ),
      evidence: (
        <p className="text-xs text-muted-foreground">
          {source ? `来源编号 ${source.source_id}` : "未连接导入器"}
        </p>
      ),
    });
  };

  const openValuationDetail = (asset: AssetValuation | null, row: FreshnessRow) => {
    const overdue =
      row.age_days != null && row.threshold_days != null && row.age_days > row.threshold_days
        ? Math.max(1, Math.round(row.age_days - row.threshold_days))
        : 0;
    setDrill({
      title: `${SOURCE_GROUPS.valuation} · ${row.name}`,
      subtitle: "估值日期与有效期",
      body: asset ? (
        <DetailList
          items={[
            { label: "当前估值", value: money(asset.market_value_minor), num: true },
            { label: "估值来源", value: row.kind_label },
            { label: "估值日期", value: asset.valuation_at ?? "—", num: true },
            { label: "过期时间", value: overdue > 0 ? `已过期 ${overdue} 天（已 ${asset.stale_days ?? "—"} 天）` : "仍在有效期内", num: true },
            { label: "有效期说明", value: row.threshold_why, muted: true },
          ]}
        />
      ) : (
        <p className="text-sm text-muted-foreground">暂无该资产的估值快照。</p>
      ),
      evidence: (
        <p className="text-xs text-muted-foreground">
          {asset ? `资产编号 ${asset.asset_id}` : "无来源可追"}
        </p>
      ),
    });
  };

  const attentionRows = [
    ...ledgerStaleRows.map((row) => ({
      key: `src-${row.key}`,
      testId: `attention-source-${row.key}`,
      name: row.name,
      meta: `${SOURCE_GROUPS.ledger} · 覆盖到 ${row.coverage?.end ? mmdd(row.coverage.end) : "—"}`,
      warn: `（缺 ${row.coverage?.gap_days ?? 0} 天）`,
      onClick: () => openSourceDetail(sourceById.get(row.key) ?? null, row),
    })),
    ...valuationStaleRows.map((row) => {
      const overdue =
        row.age_days != null && row.threshold_days != null && row.age_days > row.threshold_days
          ? Math.max(1, Math.round(row.age_days - row.threshold_days))
          : 0;
      return {
        key: `val-${row.key}`,
        testId: `attention-valuation-${row.key}`,
        name: row.name,
        meta: `${SOURCE_GROUPS.valuation} · 估值于 ${row.last_at ? mmdd(row.last_at) : "—"}`,
        warn: `（已过期 ${overdue} 天）`,
        onClick: () => openValuationDetail(assetById.get(row.key) ?? null, row),
      };
    }),
  ];

  const sourceStatCells = [
    { label: SOURCE_GROUPS.ledger, primary: `${ledgerHealthyCount}/${connectedLedgerRows.length} 正常`, warn: ledgerStaleRows.length > 0 ? `· ${ledgerStaleRows.length} 滞后` : "" },
    { label: SOURCE_GROUPS.valuation, primary: valuationRows.length > 0 ? `${valuationHealthyCount}/${valuationRows.length} 有效` : "—", warn: valuationStaleRows.length > 0 ? `· ${valuationStaleRows.length} 过期` : "" },
    { label: "负债接入", primary: liabilityRows.length > 0 ? `${liabilityRows.length - liabilityUnlinkedCount}/${liabilityRows.length} 已接入` : "—", warn: liabilityUnlinkedCount > 0 ? `· ${liabilityUnlinkedCount} 未接入` : "" },
  ];

  return (
    <>
      <FxSnapshotsSection asOf={asOf} onAnnounce={onAnnounce} />
      <section id="settings-sources" className="settings-section flex flex-col gap-4" data-testid="settings-sources-summary">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Database className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              数据来源
            </h3>
            <p className="text-xs text-muted-foreground">数据截至 {mmdd(asOf)} {timeHM(asOf)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" variant="outline" onClick={refresh} data-testid="sources-refresh-btn" className="max-md:h-9">
              <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              刷新
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-expanded={sourcesExpanded}
              aria-controls="settings-sources-full"
              data-testid="toggle-sources-full"
              className="max-md:h-9"
              onClick={() => {
                const next = !sourcesExpanded;
                setSourcesExpanded(next);
                onAnnounce(next ? `已展开全部 ${totalSourceItems} 项数据来源与资产估值明细` : "已收起数据来源完整明细，仅保留状态摘要");
              }}
            >
              {sourcesExpanded ? "收起全部明细" : `查看全部（${totalSourceItems} 项）`}
              <ChevronDown className={cn("size-3.5 transition-transform duration-150", sourcesExpanded && "rotate-180")} strokeWidth={1.75} aria-hidden="true" />
            </Button>
          </div>
        </div>

        {sheet.error && <LoadError error={sheet.error} onRetry={sheet.reload} />}
        <div className="grid grid-cols-1 divide-y divide-border rounded-xl border border-border-hairline sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          {sourceStatCells.map((cell) => (
            <div key={cell.label} className="flex flex-col gap-0.5 px-3.5 py-2.5">
              <span className="text-xs text-muted-foreground">{cell.label}</span>
              <span className="num text-sm font-medium text-foreground">
                {cell.primary}
                {cell.warn && <span className="ml-1.5 text-xs text-warning">{cell.warn}</span>}
              </span>
            </div>
          ))}
        </div>

        {!sourcesExpanded ? (
          attentionRows.length > 0 ? (
            <ul className="divide-y divide-border-hairline" data-testid="sources-attention-list">
              {attentionRows.map((item) => (
                <li key={item.key}>
                  <button
                    type="button"
                    onClick={item.onClick}
                    data-testid={item.testId}
                    className={cn("flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted/50", FOCUS_RING)}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <AlertTriangle className="size-4 shrink-0 text-warning" strokeWidth={1.75} aria-hidden="true" />
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate text-sm font-medium text-foreground">{item.name}</span>
                        <span className="num text-xs text-muted-foreground">
                          {item.meta}
                          <span className="ml-1 font-medium text-warning">{item.warn}</span>
                        </span>
                      </span>
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                      查明细
                      <ChevronRight className="size-3.5" aria-hidden="true" />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">{sheet.error ? "暂时无法读取资产估值" : "暂无需要更新的来源"}</p>
          )
        ) : (
          <div id="settings-sources-full" data-testid="settings-sources-full" className="border-t border-border-hairline pt-4">
            <SourcesSection
              sources={d.source_coverage.sources}
              asOf={asOf}
              assets={sheet.data?.assets ?? null}
              liabilities={sheet.data?.liabilities ?? null}
              groupTitles={SOURCE_GROUPS}
              onSelectSource={openSourceDetail}
              onSelectValuation={openValuationDetail}
            />
          </div>
        )}
      </section>

      <ChartDetailSheet
        open={drill != null}
        onClose={() => setDrill(null)}
        headerLeading={<YunshuIcon icon={Database} tone="info" size="lg" decorative />}
        title={drill?.title ?? ""}
        subtitle={drill?.subtitle}
        evidence={drill?.evidence}
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            <Button size="sm" variant="outline" onClick={refresh}>刷新来源</Button>
            <Button size="sm" variant="ghost" onClick={() => setDrill(null)}>关闭</Button>
          </div>
        }
      >
        {drill?.body ?? <p className="text-sm text-muted-foreground">无数据</p>}
      </ChartDetailSheet>
    </>
  );
}
