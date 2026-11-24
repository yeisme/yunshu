import { useState, type ReactNode } from "react";
import { Ledger, BalanceSheet, type AssetValuation, type Source } from "@/mygo";
import { useGo, useWorkspace } from "@/lib/go";
import { ledgerFreshness, valuationFreshness, type FreshnessRow } from "@/lib/derive/settings";
import { money, mmdd, timeHM } from "@/lib/format";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, LoadError } from "@/components/yunshu/EmptyState";
import { SourcesSection } from "@/components/yunshu/settings/SourcesSection";
import { RulesSection } from "@/components/yunshu/settings/RulesSection";
import { CoverageSection, HistorySection } from "@/components/yunshu/settings/HistorySection";
import { AppearanceSection, PolicySection } from "@/components/yunshu/settings/PolicySection";
import { ExportSection } from "@/components/yunshu/settings/ExportSection";
import { BackupSection } from "@/components/yunshu/settings/BackupSection";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { Button } from "@/components/ui/button";

const SOURCE_GROUPS = {
  ledger: "账单来源",
  valuation: "资产估值",
} as const;

/**
 * 设置：顶部健康摘要 + 账单来源/资产估值分组 + 归类规则 + 可折叠确认历史与口径说明 + 外观。
 * 每条来源行独立可点下钻，零嵌套交互控件（UI-BEAUTY-V1 §F.3）。
 */
export default function SettingsPage() {
  const [drill, setDrill] = useState<{ title: string; subtitle: string; body: ReactNode; evidence?: ReactNode } | null>(null);
  const { info, version } = useWorkspace();
  const today = useGo(() => Ledger.today(), [version]);
  const entries = useGo(() => Ledger.entries("", "", "all", 0), [version]);
  const sheet = useGo(() => BalanceSheet.snapshot(), [version]);
  const refresh = () => {
    today.reload();
    entries.reload();
    sheet.reload();
  };

  if (today.loading && !today.data) {
    return (
      <div className="grid gap-4 xl:grid-cols-2" aria-busy="true">
        <Skeleton className="h-96" />
        <Skeleton className="h-96" />
      </div>
    );
  }
  if (today.error || !today.data) return <LoadError error={today.error} onRetry={refresh} />;
  const { data: d, meta } = today.data;
  const rows = entries.data?.rows ?? [];
  const asOf = meta.as_of;
  const ledgerRows = ledgerFreshness(d.source_coverage.sources, asOf);
  const connectedCount = ledgerRows.filter((r) => r.tier !== "never").length;
  const ledgerStaleCount = ledgerRows.filter((r) => r.tier === "stale").length;
  const valuationRows = sheet.data?.assets ? valuationFreshness(sheet.data.assets) : [];
  const valuationStaleCount = valuationRows.filter((r) => r.tier === "stale").length;

  const openSourceDetail = (source: Source | null, row: FreshnessRow) => {
    setDrill({
      title: `${SOURCE_GROUPS.ledger} · ${row.name}`,
      subtitle: "同步状态、覆盖区间与缺口",
      body: source ? (
        <dl className="grid grid-cols-[auto_1fr] gap-2 text-sm">
          <dt className="text-muted-foreground">状态</dt>
          <dd className="text-right font-medium">{row.tier_label ?? (source.status === "active" ? "正常" : source.status)}</dd>
          <dt className="text-muted-foreground">最后成功</dt>
          <dd className="num text-right">{source.last_success_at ?? "—"}</dd>
          <dt className="text-muted-foreground">覆盖区间</dt>
          <dd className="num text-right">
            {source.coverage_start ?? "—"} → {source.coverage_end ?? "—"}
          </dd>
          <dt className="text-muted-foreground">缺口天数</dt>
          <dd className="num text-right">
            {row.coverage && row.coverage.gap_days > 0 ? `缺 ${row.coverage.gap_days} 天（截至 ${asOf.slice(0, 10)}）` : "缺 0 天"}
          </dd>
          <dt className="text-muted-foreground">阈值策略</dt>
          <dd className="text-right text-xs text-muted-foreground">{row.threshold_why}</dd>
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">该来源尚未连接，可在账本页导入 CSV 建立来源覆盖。</p>
      ),
      evidence: (
        <p className="text-xs text-muted-foreground">
          {source ? `Ledger.Today.source_coverage · source_id=${source.source_id}` : "未连接导入器"}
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
      subtitle: "估值新鲜度与阈值",
      body: asset ? (
        <dl className="grid grid-cols-[auto_1fr] gap-2 text-sm">
          <dt className="text-muted-foreground">当前估值</dt>
          <dd className="num text-right font-medium">{money(asset.market_value_minor)}</dd>
          <dt className="text-muted-foreground">估值来源</dt>
          <dd className="text-right">{row.kind_label}</dd>
          <dt className="text-muted-foreground">估值日期</dt>
          <dd className="num text-right">{asset.valuation_at ?? "—"}</dd>
          <dt className="text-muted-foreground">超阈值天数</dt>
          <dd className="num text-right">{overdue > 0 ? `超阈值 ${overdue} 天（已 ${asset.stale_days ?? "—"} 天）` : "缺 0 天（有效期内）"}</dd>
          <dt className="text-muted-foreground">阈值策略</dt>
          <dd className="text-right text-xs text-muted-foreground">{row.threshold_why}</dd>
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">暂无该资产的估值快照。</p>
      ),
      evidence: (
        <p className="text-xs text-muted-foreground">
          {asset ? `BalanceSheet.Snapshot · asset_id=${asset.asset_id}` : "无来源可追"}
        </p>
      ),
    });
  };

  return (
    <div className="grid gap-4" data-testid="settings-page">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2.5 text-xs text-muted-foreground" data-testid="settings-health-bar">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="num">
            {SOURCE_GROUPS.ledger}：{connectedCount - ledgerStaleCount}/{connectedCount} 正常
            {ledgerStaleCount > 0 ? <span className="text-warning">（{ledgerStaleCount} 滞后）</span> : ""}
          </span>
          {valuationRows.length > 0 && (
            <span className="num">
              {SOURCE_GROUPS.valuation}：{valuationRows.length - valuationStaleCount}/{valuationRows.length} 有效
              {valuationStaleCount > 0 ? <span className="text-warning">（{valuationStaleCount} 过期）</span> : ""}
            </span>
          )}
        </div>
        <span className="num">截至 {mmdd(asOf)} {timeHM(asOf)}</span>
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-2">
        <div className="flex flex-col gap-4">
          <SourcesSection
            sources={d.source_coverage.sources}
            asOf={asOf}
            assets={sheet.data?.assets ?? null}
            liabilities={sheet.data?.liabilities ?? null}
            groupTitles={SOURCE_GROUPS}
            onRefresh={refresh}
            onSelectSource={openSourceDetail}
            onSelectValuation={openValuationDetail}
          />
          {entries.error ? (
            <EmptyState
              variant="sync_failed"
              layout="banner"
              title="账目读取失败"
              description="归类规则与确认历史需要账目行；为避免误导，不显示上一次的结果。"
              onAction={entries.reload}
            />
          ) : entries.loading && !entries.data ? (
            <Skeleton className="h-80" />
          ) : (
            <RulesSection rows={rows} categories={d.categories} />
          )}
        </div>
        <div className="flex flex-col gap-4">
          {entries.data ? <HistorySection rows={rows} sources={d.source_coverage.sources} comparison={d.comparison} /> : !entries.error && <Skeleton className="h-28" />}
          <CoverageSection categories={d.categories} />
          <PolicySection d={d} asOf={asOf} />
          <AppearanceSection />
          {entries.data ? (
            <ExportSection
              rows={rows}
              asOf={asOf}
              categories={d.categories}
              sources={d.source_coverage.sources}
              dataset={info?.dataset}
            />
          ) : !entries.error && <Skeleton className="h-64" />}
          <BackupSection dataset={info?.dataset} asOf={asOf} />
        </div>
      </div>

      <ChartDetailSheet
        open={drill != null}
        onClose={() => setDrill(null)}
        title={drill?.title ?? ""}
        subtitle={drill?.subtitle}
        evidence={drill?.evidence}
        actions={
          <div className="flex w-full items-center justify-between gap-2">
            <Button size="sm" variant="outline" onClick={refresh}>
              刷新来源
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDrill(null)}>
              关闭
            </Button>
          </div>
        }
      >
        {drill?.body ?? <p className="text-sm text-muted-foreground">无数据</p>}
      </ChartDetailSheet>
    </div>
  );
}
