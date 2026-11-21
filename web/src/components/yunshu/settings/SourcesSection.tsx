import { Database, Landmark, Plug, PlugZap, RefreshCw, Wallet } from "lucide-react";
import type { AssetValuation, Liability, Source } from "@/mygo";
import { ledgerFreshness, liabilityLinks, valuationFreshness, type FreshnessRow } from "@/lib/derive/settings";
import { mmdd, timeHM } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/yunshu/Section";
import { FreshnessBar, FreshnessLegend, ageText, TIER_TEXT } from "@/components/yunshu/FreshnessBar";
import { cn } from "@/lib/utils";

const TIER_CLS: Record<string, string> = {
  fresh: "text-positive", recent: "text-info", aging: "text-muted-foreground", stale: "text-warning", never: "text-muted-foreground",
};

function FreshList({ rows, icon: Icon }: { rows: FreshnessRow[]; icon: typeof Database }) {
  return (
    <ul className="flex flex-col divide-y">
      {rows.map((r) => {
        const never = r.tier === "never";
        const when = r.last_at ? (r.last_at.length > 10 ? `${mmdd(r.last_at)} ${timeHM(r.last_at)}` : mmdd(r.last_at)) : null;
        return (
          <li key={r.key} className="grid grid-cols-[minmax(0,1fr)_6.5rem] items-center gap-x-4 gap-y-1.5 py-2.5 first:pt-0 last:pb-0 sm:grid-cols-[minmax(0,1fr)_8rem_6.5rem]">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg", never ? "border border-dashed text-muted-foreground" : "bg-muted text-foreground")}>
                {never ? <Plug className="size-4" strokeWidth={1.75} aria-hidden /> : <Icon className="size-4" strokeWidth={1.75} aria-hidden />}
              </span>
              <div className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-medium">{r.name}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {r.kind_label}
                  {when && ` · 最后成功 ${when}`}
                  {r.coverage?.end && ` · 覆盖到 ${mmdd(r.coverage.end)}`}
                  {r.coverage && r.coverage.gap_days > 0 && <span className="text-warning">（缺 {r.coverage.gap_days} 天）</span>}
                </span>
              </div>
            </div>
            <div className="order-last col-span-2 flex flex-col gap-1 sm:order-none sm:col-span-1">
              <FreshnessBar tier={r.tier} level={r.level} label={`${r.name}：${ageText(r.age_days)}，${r.threshold_why}`} />
              <span className="text-xs text-muted-foreground">{r.threshold_days != null ? `阈值 ${r.threshold_days} 天` : "—"}</span>
            </div>
            <div className="flex flex-col items-end text-right">
              {never ? (
                <Button size="sm" variant="outline" disabled title="导入器在 Go 侧接入后可用；现在先手动导入 CSV">
                  <PlugZap className="size-4" strokeWidth={1.75} aria-hidden />连接
                </Button>
              ) : (
                <>
                  <span className={cn("num text-sm font-medium", TIER_CLS[r.tier])}>{TIER_TEXT[r.tier]}</span>
                  <span className="num text-xs text-muted-foreground">{ageText(r.age_days)}</span>
                </>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** 数据来源：账单来源 + 资产估值 + 负债接入，各自的新鲜度用水位表示，阈值来自显式配置。 */
export function SourcesSection({ sources, asOf, assets, liabilities, onRefresh }: { sources: Source[]; asOf: string; assets: AssetValuation[] | null; liabilities: Liability[] | null; onRefresh: () => void }) {
  const ledger = ledgerFreshness(sources, asOf);
  const valuations = assets ? valuationFreshness(assets) : [];
  const links = liabilities ? liabilityLinks(liabilities) : [];
  return (
    <Section
      title="数据来源"
      icon={Database}
      description="水位 = 新鲜度，越满越新；过期阈值 = 来源周期 + 宽限，按来源类型显式配置（不是写死的 35 天）"
      action={
        <Button size="sm" variant="outline" onClick={onRefresh}>
          <RefreshCw className="size-4" strokeWidth={1.75} aria-hidden />刷新
        </Button>
      }
      contentClassName="flex flex-col gap-5"
    >
      <div className="flex flex-col gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">账单来源</h3>
        <FreshList rows={ledger} icon={Database} />
      </div>
      {valuations.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">资产估值（规划用，演示数据）</h3>
          <FreshList rows={valuations} icon={Wallet} />
        </div>
      )}
      {links.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-muted-foreground">负债接入</h3>
          <ul className="flex flex-wrap gap-2">
            {links.map((l) => (
              <li key={l.name} className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs", l.link === "unlinked" && "border-dashed text-warning")}>
                {l.link === "unlinked" ? <Plug className="size-3.5" strokeWidth={1.75} aria-hidden /> : <Landmark className="size-3.5" strokeWidth={1.75} aria-hidden />}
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
