import { Database, Landmark, Plug, PlugZap, RefreshCw, Wallet } from "lucide-react";
import type { AssetValuation, Liability, Source } from "@/mygo";
import { ledgerFreshness, liabilityLinks, valuationFreshness, type FreshnessRow } from "@/lib/derive/settings";
import { mmdd, timeHM } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { Section } from "@/components/yunshu/Section";
import { FreshnessBar, FreshnessLegend, ageText, TIER_TEXT } from "@/components/yunshu/FreshnessBar";
import { recognizeBrand } from "@/lib/brands";
import { cn } from "@/lib/utils";

const TIER_CLS: Record<string, string> = {
  fresh: "text-positive",
  recent: "text-info",
  aging: "text-muted-foreground",
  stale: "text-warning",
  never: "text-muted-foreground",
};

function coverageLine(r: FreshnessRow) {
  if (r.tier === "never") {
    return (
      <span className="num text-xs text-muted-foreground">
        覆盖到 —（未连接）
      </span>
    );
  }
  if (r.coverage) {
    const endText = r.coverage.end ? mmdd(r.coverage.end) : "—";
    const gap = r.coverage.gap_days;
    return (
      <span className="num text-xs text-muted-foreground">
        覆盖到 {endText}
        <span className={cn("ml-1", gap > 0 && "font-medium text-warning")}>
          （缺 {gap} 天）
        </span>
      </span>
    );
  }
  if (r.last_at) {
    const overdue =
      r.age_days != null && r.threshold_days != null && r.age_days > r.threshold_days
        ? Math.max(1, Math.round(r.age_days - r.threshold_days))
        : 0;
    return (
      <span className="num text-xs text-muted-foreground">
        覆盖到 {mmdd(r.last_at)}
        <span className={cn("ml-1", overdue > 0 && "font-medium text-warning")}>
          （缺 {overdue} 天）
        </span>
      </span>
    );
  }
  return <span className="num text-xs text-muted-foreground">覆盖到 —</span>;
}

function FreshList({
  rows,
  icon: Icon,
  testIdPrefix,
  onSelectRow,
}: {
  rows: FreshnessRow[];
  icon: typeof Database;
  testIdPrefix: string;
  onSelectRow?: (row: FreshnessRow) => void;
}) {
  return (
    <ul className="flex flex-col divide-y">
      {rows.map((r) => {
        const never = r.tier === "never";
        const when = r.last_at ? (r.last_at.length > 10 ? `${mmdd(r.last_at)} ${timeHM(r.last_at)}` : mmdd(r.last_at)) : null;
        const tierLabel = r.tier_label ?? TIER_TEXT[r.tier];
        const brandMatch = !never ? recognizeBrand(r.name) : { brand: null, via: "none" as const };
        const rowBody = (
          <>
            <div className="flex min-w-0 items-start gap-2.5">
              {brandMatch.brand ? (
                <BrandIcon merchant={r.name} match={brandMatch} size="md" decorative className="mt-0.5" />
              ) : (
                <span
                  className={cn(
                    "mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg",
                    never ? "border border-dashed text-muted-foreground" : "bg-muted text-foreground",
                  )}
                >
                  {never ? <Plug className="size-4" strokeWidth={1.75} aria-hidden /> : <Icon className="size-4" strokeWidth={1.75} aria-hidden />}
                </span>
              )}
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate text-sm font-medium">{r.name}</span>
                <span className="num text-xs text-muted-foreground">
                  {r.kind_label}
                  {when ? ` · 最后成功 ${when}` : ""}
                </span>
                {coverageLine(r)}
              </div>
            </div>
            <div className="order-last col-span-2 flex flex-col gap-1 sm:order-none sm:col-span-1">
              <FreshnessBar tier={r.tier} level={r.level} label={`${r.name}：${tierLabel}，${ageText(r.age_days)}，${r.threshold_why}`} />
              <span className="num text-xs text-muted-foreground">{r.threshold_days != null ? `阈值 ${r.threshold_days} 天` : "—"}</span>
            </div>
            <div className="flex flex-col items-end text-right">
              {never ? (
                <span className="inline-flex h-7 items-center gap-1 rounded-md border border-dashed px-2 text-xs text-muted-foreground">
                  <PlugZap className="size-3.5" strokeWidth={1.75} aria-hidden />
                  未连接
                </span>
              ) : (
                <>
                  <span className={cn("num text-sm font-medium", TIER_CLS[r.tier])}>{tierLabel}</span>
                  <span className="num text-xs text-muted-foreground">{ageText(r.age_days)}</span>
                </>
              )}
            </div>
          </>
        );

        const rowClass =
          "grid w-full min-h-11 grid-cols-[minmax(0,1fr)_6.5rem] items-center gap-x-4 gap-y-1.5 rounded-md px-1.5 py-2.5 text-left sm:grid-cols-[minmax(0,1fr)_7.5rem_6.5rem]";

        return (
          <li key={r.key} className="first:pt-0 last:pb-0">
            {onSelectRow ? (
              <button
                type="button"
                onClick={() => onSelectRow(r)}
                data-testid={`${testIdPrefix}-${r.key}`}
                className={cn(rowClass, "transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring")}
              >
                {rowBody}
              </button>
            ) : (
              <div className={rowClass}>{rowBody}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** 数据来源：按「账单来源 / 资产估值」分组并加组标题，每条来源显示覆盖到 MM-DD（缺 N 天），独立按钮下钻。 */
export function SourcesSection({
  sources,
  asOf,
  assets,
  liabilities,
  groupTitles = { ledger: "账单来源", valuation: "资产估值" },
  onRefresh,
  onSelectSource,
  onSelectValuation,
}: {
  sources: Source[];
  asOf: string;
  assets: AssetValuation[] | null;
  liabilities: Liability[] | null;
  groupTitles?: { ledger: string; valuation: string };
  onRefresh: () => void;
  onSelectSource?: (source: Source | null, row: FreshnessRow) => void;
  onSelectValuation?: (asset: AssetValuation | null, row: FreshnessRow) => void;
}) {
  const ledger = ledgerFreshness(sources, asOf);
  const valuations = assets ? valuationFreshness(assets) : [];
  const links = liabilities ? liabilityLinks(liabilities) : [];
  const sourceById = new Map(sources.map((s) => [s.source_id, s]));
  const assetById = new Map((assets ?? []).map((a) => [a.asset_id, a]));

  const ledgerConnected = ledger.filter((r) => r.tier !== "never").length;
  const ledgerStale = ledger.filter((r) => r.tier === "stale").length;
  const valStale = valuations.filter((r) => r.tier === "stale").length;

  return (
    <Section
      title="数据来源"
      icon={Database}
      description="按「账单来源」与「资产估值」分组；覆盖滞后或超阈值标琥珀，点按单条查看明细"
      action={
        <Button size="sm" variant="outline" onClick={onRefresh}>
          <RefreshCw className="size-4" strokeWidth={1.75} aria-hidden />
          刷新
        </Button>
      }
      contentClassName="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-2" data-testid="sources-group-ledger">
        <div className="flex items-center justify-between gap-2 border-b border-border/70 pb-1.5">
          <h3 className="text-xs font-semibold text-foreground">{groupTitles.ledger}</h3>
          <span className="num text-xs text-muted-foreground">
            {ledgerConnected} 已连接
            {ledgerStale > 0 ? <span className="text-warning"> · {ledgerStale} 滞后</span> : ""}
          </span>
        </div>
        <FreshList
          rows={ledger}
          icon={Database}
          testIdPrefix="source-row"
          onSelectRow={onSelectSource ? (row) => onSelectSource(sourceById.get(row.key) ?? null, row) : undefined}
        />
      </div>

      {valuations.length > 0 && (
        <div className="flex flex-col gap-2" data-testid="sources-group-valuation">
          <div className="flex items-center justify-between gap-2 border-b border-border/70 pb-1.5">
            <h3 className="text-xs font-semibold text-foreground">{groupTitles.valuation}</h3>
            <span className="num text-xs text-muted-foreground">
              规划用 · {valuations.length} 项
              {valStale > 0 ? <span className="text-warning"> · {valStale} 过期</span> : ""}
            </span>
          </div>
          <FreshList
            rows={valuations}
            icon={Wallet}
            testIdPrefix="valuation-row"
            onSelectRow={onSelectValuation ? (row) => onSelectValuation(assetById.get(row.key) ?? null, row) : undefined}
          />
        </div>
      )}

      {links.length > 0 && (
        <div className="flex flex-col gap-2" data-testid="sources-group-liability">
          <div className="flex items-center justify-between gap-2 border-b border-border/70 pb-1.5">
            <h3 className="text-xs font-semibold text-foreground">负债接入</h3>
            <span className="num text-xs text-muted-foreground">{links.length} 项</span>
          </div>
          <ul className="flex flex-wrap gap-2">
            {links.map((l) => (
              <li
                key={l.name}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs",
                  l.link === "unlinked" && "border-dashed text-warning",
                )}
              >
                {l.link === "unlinked" ? (
                  <Plug className="size-3.5" strokeWidth={1.75} aria-hidden />
                ) : (
                  <Landmark className="size-3.5" strokeWidth={1.75} aria-hidden />
                )}
                <span className="font-medium">{l.name}</span>
                <span className="text-muted-foreground">{l.note}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <FreshnessLegend />
    </Section>
  );
}
