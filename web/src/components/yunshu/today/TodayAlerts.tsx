import { lazy, Suspense, useState } from "react";
import { Notice } from "@/components/yunshu/kit/Notice";
import { spanLabel, type CoverageSummary } from "@/lib/coverage-summary";
import { mmdd } from "@/lib/format";
import { ChevronRight, RefreshCw } from "@/lib/ink-icons";
import { settingsPath } from "@/lib/settings-navigation";
import type { AssetValuation } from "@/mygo";

const ValuationCheckinSheet = lazy(() => import("@/components/yunshu/ValuationCheckinSheet")
  .then(module => ({ default: module.ValuationCheckinSheet })));

export const sourceSettingsHref = "#" + settingsPath("settings-sources");

// 同一日内，资产或来源变动也应重新提示。排序避免接口返回顺序影响关闭状态。
export function todayAlertKeys(scope: string, summary: CoverageSummary,
  stale: readonly Pick<AssetValuation, "asset_id" | "valuation_at">[]) {
  const prefix = [scope, summary.asOfDate];
  const assets = stale.map(asset => [asset.asset_id, asset.valuation_at]).sort();
  const affected = summary.lagging.length ? summary.lagging : summary.groups.filter(group => group.kind === "feed");
  const sources = affected.map(group => [group.key, group.until]).sort();
  const gaps = summary.currentGaps.map(gap => [gap.from, gap.to]).sort();
  return {
    valuation: JSON.stringify([...prefix, "valuation", assets]),
    sync: JSON.stringify([...prefix, "sync", sources, gaps, summary.month.gaps]),
  };
}

const alertRow = "[&_.ys-notice-row]:flex! [&_.ys-notice-row]:items-center! [&_.ys-notice-actions]:self-center [&_.ys-notice-actions]:flex-nowrap [&_.ys-notice-actions>button:last-child]:max-md:size-10";
const action = "inline-flex min-h-8 shrink-0 items-center gap-0.5 rounded-sm px-1.5 text-xs font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11";

type Props = {
  scope: string;
  dataset?: string;
  summary: CoverageSummary;
  stale: AssetValuation[];
  onUpdated: () => void;
};

export function TodayAlerts({ scope, dataset, summary, stale, onUpdated }: Props) {
  const [checkin, setCheckin] = useState<AssetValuation[] | null>(null);
  const keys = todayAlertKeys(scope, summary, stale);
  // 纯手工记账的空白日不代表同步异常。
  const syncGap = summary.month.gaps > 0 && summary.groups.some(group => group.kind === "feed");
  const lagging = summary.lagging;
  const points = lagging.length ? lagging.map(group => {
    // 状态已在标题中给出，保留来源名里的账户、机构等其他括号信息。
    const label = group.name.replace(/[（(](?:最近|近期)?(?:同步不完整|同步滞后|待同步)[）)]\s*$/u, "").trim() || group.name;
    return (
      <span key={group.key} className="inline-flex min-w-0 items-center gap-1">
        <span className="truncate" title={group.name}>{label}</span>
        {group.until && <time dateTime={group.until} className="num shrink-0">· 截至 {mmdd(group.until)}</time>}
      </span>
    );
  }) : summary.currentGaps.map(gap => spanLabel(gap) + " 未覆盖");

  return (
    <>
      {stale.length > 0 && (
        <Notice key={keys.valuation} dismissKey={keys.valuation} testId="today-valuation-alert" tone="warning" className={alertRow}
          title={stale.length + " 项资产估值已过期"}
          action={
            <button type="button" aria-haspopup="dialog" className={action} onClick={() => setCheckin(stale)}>
              更新估值<ChevronRight className="size-3" aria-hidden="true" />
            </button>
          }
        />
      )}
      {(lagging.length > 0 || syncGap) && (
        <Notice key={keys.sync} dismissKey={keys.sync} testId="today-sync-alert" tone="warning" className={alertRow} icon={RefreshCw}
          title={lagging.length ? lagging.length + " 个来源待同步" : summary.headline}
          points={points} maxPoints={2}
          action={
            <a className={action} href={sourceSettingsHref}>
              查看来源<ChevronRight className="size-3" aria-hidden="true" />
            </a>
          }
        />
      )}
      {checkin && (
        <Suspense fallback={<span role="status" className="text-xs text-muted-foreground">正在打开估值盘点…</span>}>
          <ValuationCheckinSheet open assets={checkin} asOfDate={summary.asOfDate} dataset={dataset}
            initialAssetId={checkin.length === 1 ? checkin[0]?.asset_id : null}
            onClose={() => setCheckin(null)}
            onUpdated={updated => {
              // 保持本次盘点的资产清单，避免刷新后已保存的行消失或覆盖其他行的草稿。
              setCheckin(current => current && current.map(asset => "assets" in updated
                ? updated.assets.find(item => item.asset_id === asset.asset_id) ?? asset
                : updated.asset_id === asset.asset_id ? updated : asset));
              onUpdated();
            }}
          />
        </Suspense>
      )}
    </>
  );
}
