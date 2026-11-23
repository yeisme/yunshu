import { Ledger, BalanceSheet } from "@/mygo";
import { useGo, useWorkspace } from "@/lib/go";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, LoadError } from "@/components/yunshu/EmptyState";
import { SourcesSection } from "@/components/yunshu/settings/SourcesSection";
import { RulesSection } from "@/components/yunshu/settings/RulesSection";
import { CoverageSection, HistorySection } from "@/components/yunshu/settings/HistorySection";
import { AppearanceSection, PolicySection } from "@/components/yunshu/settings/PolicySection";
import { DemoDataBanner } from "@/components/yunshu/DemoDataBanner";

/**
 * 设置：来源 · 归类规则 · 确认历史 · 口径 · 外观（design/visual-v5/settings.html）。
 * 数据全部来自现有 Go 绑定：Ledger.Today（来源覆盖、分类、比较）、Ledger.Entries（账目行）、BalanceSheet.Snapshot（估值与负债）。
 */
export default function SettingsPage() {
  const { version } = useWorkspace();
  const today = useGo(() => Ledger.today(), [version]);
  const entries = useGo(() => Ledger.entries("", "", "all", 0), [version]);
  const sheet = useGo(() => BalanceSheet.snapshot(), []);
  const refresh = () => {
    today.reload();
    entries.reload();
    sheet.reload();
  };

  if (today.loading && !today.data) {
    return (
      <div className="grid gap-4 xl:grid-cols-2">
        <Skeleton className="h-96" />
        <Skeleton className="h-96" />
      </div>
    );
  }
  if (today.error || !today.data) return <LoadError error={today.error} onRetry={refresh} />;
  const { data: d, meta } = today.data;
  const rows = entries.data?.rows ?? [];
  const asOf = meta.as_of;

  return (
    <div className="grid items-start gap-4 xl:grid-cols-2">
      <div className="xl:col-span-2"><DemoDataBanner marker="演示数据 · 非真实" /></div>
      <div className="flex flex-col gap-4">
        <SourcesSection sources={d.source_coverage.sources} asOf={asOf} assets={sheet.data?.assets ?? null} liabilities={sheet.data?.liabilities ?? null} onRefresh={refresh} />
        {entries.error ? (
          <EmptyState variant="sync_failed" layout="banner" title="账目读取失败" description="归类规则与确认历史需要账目行；为避免误导，不显示上一次的结果。" onAction={entries.reload} />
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
    </div>
  );
}
