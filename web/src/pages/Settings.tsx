import { useState, type ReactNode } from "react";
import { Ledger, BalanceSheet, type Source } from "@/mygo";
import { useGo, useWorkspace } from "@/lib/go";
import type { FreshnessRow } from "@/lib/derive/settings";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, LoadError } from "@/components/yunshu/EmptyState";
import { SourcesSection } from "@/components/yunshu/settings/SourcesSection";
import { RulesSection } from "@/components/yunshu/settings/RulesSection";
import { CoverageSection, HistorySection } from "@/components/yunshu/settings/HistorySection";
import { AppearanceSection, PolicySection } from "@/components/yunshu/settings/PolicySection";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { Button } from "@/components/ui/button";

/**
 * 设置：来源 · 归类规则 · 确认历史 · 口径 · 外观。
 * 每条来源行独立可点下钻，零嵌套交互控件（UI-BEAUTY-V1 §F.3）。
 */
export default function SettingsPage() {
  const [drill, setDrill] = useState<{ title: string; subtitle: string; body: ReactNode; evidence?: ReactNode } | null>(null);
  const { version } = useWorkspace();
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

  const openSourceDetail = (source: Source | null, row: FreshnessRow) => {
    setDrill({
      title: `来源水位 · ${row.name}`,
      subtitle: "同步状态、覆盖区间与缺口",
      body: source ? (
        <dl className="grid grid-cols-[auto_1fr] gap-2 text-sm">
          <dt className="text-muted-foreground">状态</dt>
          <dd className="text-right font-medium">{row.tier_label ?? (source.status === "active" ? "正常" : source.status)}</dd>
          <dt className="text-muted-foreground">最后成功</dt>
          <dd className="num text-right">{source.last_success_at ?? "无数据"}</dd>
          <dt className="text-muted-foreground">覆盖区间</dt>
          <dd className="num text-right">
            {source.coverage_start ?? "无数据"} → {source.coverage_end ?? "无数据"}
          </dd>
          <dt className="text-muted-foreground">缺口天数</dt>
          <dd className="num text-right">
            {row.coverage && row.coverage.gap_days > 0 ? `缺 ${row.coverage.gap_days} 天（截至 ${asOf.slice(0, 10)}）` : "无缺口"}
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

  return (
    <div className="grid items-start gap-4 xl:grid-cols-2" data-testid="settings-page">
      <div className="flex flex-col gap-4">
        <SourcesSection
          sources={d.source_coverage.sources}
          asOf={asOf}
          assets={sheet.data?.assets ?? null}
          liabilities={sheet.data?.liabilities ?? null}
          onRefresh={refresh}
          onSelectSource={openSourceDetail}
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
        {entries.data ? <HistorySection rows={rows} sources={d.source_coverage.sources} comparison={d.comparison} /> : !entries.error && <Skeleton className="h-80" />}
        <CoverageSection categories={d.categories} />
        <PolicySection d={d} asOf={asOf} />
        <AppearanceSection />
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
