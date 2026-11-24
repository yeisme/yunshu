import { Database, Landmark, Plug, PlugZap, RefreshCw, Wallet } from "lucide-react";
import type { AssetValuation, Liability, Source } from "@/mygo";
import { ledgerFreshness, liabilityLinks, valuationFreshness, type FreshnessRow } from "@/lib/derive/settings";
import { mmdd, timeHM } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/yunshu/Section";
import { FreshnessBar, FreshnessLegend, ageText, TIER_TEXT } from "@/components/yunshu/FreshnessBar";
import { cn } from "@/lib/utils";

const TIER_CLS: Record<string, string> = {
  fresh: "text-positive",
  recent: "text-info",
  aging: "text-muted-foreground",
  stale: "text-warning",
  never: "text-muted-foreground",
};

function FreshList({
  rows,
  icon: Icon,
  onSelectRow,
}: {
  rows: FreshnessRow[];
  icon: typeof Database;
  onSelectRow?: (row: FreshnessRow) => void;
}) {
  return (
    <ul className="flex flex-col divide-y">
      {rows.map((r) => {
        const never = r.tier === "never";
        const when = r.last_at ? (r.last_at.length > 10 ? `${mmdd(r.last_at)} ${timeHM(r.last_at)}` : mmdd(r.last_at)) : null;
        const tierLabel = r.tier_label ?? TIER_TEXT[r.tier];
        const rowBody = (
          <>
            <div className="flex min-w-0 items-start gap-2.5">
              <span
                className={cn(
                  "mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg",
                  never ? "border border-dashed text-muted-foreground" : "bg-muted text-foreground",
                )}
              >
                {never ? <Plug className="size-4" strokeWidth={1.75} aria-hidden /> : <Icon className="size-4" strokeWidth={1.75} aria-hidden />}
              </span>
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate text-sm font-medium">{r.name}</span>
                <span className="num text-xs text-muted-foreground">
                  {r.kind_label}
                  {when ? ` · 最后成功 ${when}` : ""}
                </span>
                {r.coverage?.end && (
                  <span className="num text-xs text-muted-foreground">
                    覆盖到 {mmdd(r.coverage.end)}
                    {r.coverage.gap_days > 0 && <span className="ml-1 font-medium text-warning">（缺 {r.coverage.gap_days} 天）</span>}
                  </span>
                )}
              </div>
            </div>
            <div className="order-last col-span-2 flex flex-col gap-1 sm:order-none sm:col-span-1">
              <FreshnessBar tier={r.tier} level={r.level} label={`${r.name}：${tierLabel}，${ageText(r.age_days)}，${r.threshold_why}`} />
              <span className="text-xs text-muted-foreground">{r.threshold_days != null ? `阈值 ${r.threshold_days} 天` : "—"}</span>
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
          "grid w-full grid-cols-[minmax(0,1fr)_6.5rem] items-center gap-x-4 gap-y-1.5 rounded-md px-1.5 py-2.5 text-left sm:grid-cols-[minmax(0,1fr)_7.5rem_6.5rem]";

        return (
          <li key={r.key} className="first:pt-0 last:pb-0">
            {onSelectRow ? (
              <button
                type="button"
                onClick={() => onSelectRow(r)}
                data-testid={`source-row-${r.key}`}
                className={cn(rowClass, "transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring")}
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

/** 数据来源：账单来源 + 资产估值 + 负债接入；每条来源为独立可点击行，彻底消除嵌套按钮。 */
export function SourcesSection({
  sources,
  asOf,
  assets,
  liabilities,
  onRefresh,
  onSelectSource,
}: {
  sources: Source[];
  asOf: string;
  assets: AssetValuation[] | null;
  liabilities: Liability[] | null;
  onRefresh: () => void;
  onSelectSource?: (source: Source | null, row: FreshnessRow) => void;
}) {
  const ledger = ledgerFreshness(sources, asOf);
  const valuations = assets ? valuationFreshness(assets) : [];
  const links = liabilities ? liabilityLinks(liabilities) : [];
  const sourceById = new Map(sources.map((s) => [s.source_id, s]));

  return (
    <Section
      title="数据来源"
      icon={Database}
      description="水位 = 新鲜度，覆盖滞后或过期标琥珀；点按单条来源查看覆盖区间与同步明细"
      action={
        <Button size="sm" variant="outline" onClick={onRefresh}>
          <RefreshCw className="size-4" strokeWidth={1.75} aria-hidden />
          刷新
        </Button>
      }
      contentClassName="flex flex-col gap-5"
    >
      <div className="flex flex-col gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">账单来源</h3>
        <FreshList
          rows={ledger}
          icon={Database}
          onSelectRow={onSelectSource ? (row) => onSelectSource(sourceById.get(row.key) ?? null, row) : undefined}
        />
      </div>
      {valuations.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">资产估值（规划用）</h3>
          <FreshList rows={valuations} icon={Wallet} />
        </div>
      )}
      {links.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">负债接入</h3>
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
