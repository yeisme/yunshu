import { Building2 } from "lucide-react";
import { ChevronRight, HeartPulse, Landmark, Wallet } from "@/lib/ink-icons";
import { money } from "@/lib/format";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { cn } from "@/lib/utils";
import { DeltaBadge } from "@/components/yunshu/DeltaBadge";
import { KpiCell, KpiStrip } from "@/components/yunshu/KpiCard";
import { Notice } from "@/components/yunshu/kit/Notice";
import type { BalanceSheetScreen, NetWorthPoint } from "@/mygo";

export function NetWorthDelta({ series, deltaMinor }: {
  series: readonly Pick<NetWorthPoint, "d" | "nw_minor">[];
  deltaMinor: number;
}) {
  const { masked } = usePrivacy();
  const first = series[0];
  if (masked || series.length < 2 || !first || first.d === series.at(-1)?.d || !first.nw_minor
    || !Number.isFinite(first.nw_minor) || !Number.isFinite(deltaMinor)) {
    return null;
  }
  if (deltaMinor === 0) return <DeltaBadge state="flat" />;
  const ratio = deltaMinor / Math.abs(first.nw_minor);
  // 百分比仅显示一位小数，极小变动改用实际差额，避免显示“多 0.0%”。
  const small = Math.abs(ratio) < 0.0005;
  return (
    <DeltaBadge
      state={deltaMinor > 0 ? "up" : "down"}
      ratio={small ? undefined : ratio}
      deltaMinor={small ? deltaMinor : undefined}
      upIsGood
    />
  );
}

type OverviewSnapshot = Pick<BalanceSheetScreen, "health" | "assets" | "liabilities" | "net_worth_series" | "net_worth_change">;

function sameAssetTotal(snapshot: OverviewSnapshot) {
  const now = snapshot.health[0]?.metrics;
  return now && now.net_worth_minor === now.assets_minor
    && !snapshot.liabilities.some(item => item.link_status === "unlinked");
}

export function BalanceBasisNote({ snapshot }: { snapshot: OverviewSnapshot }) {
  const { masked } = usePrivacy();
  const now = snapshot.health[0]?.metrics;
  return (
    <span>
      首期快照基准
      {now && (sameAssetTotal(snapshot) ? " · 与总资产相同"
        : " · 总资产 " + (masked ? PRIVACY_MASK_TEXT : money(now.assets_minor, "CNY", { whole: true })))}
    </span>
  );
}

function healthLabel(worst: string) {
  return worst === "green" ? "正常" : worst === "yellow" ? "需留意" : worst === "red" ? "有风险" : "待补充";
}

function healthToneClass(worst: string) {
  if (worst === "yellow") return "text-warning";
  if (worst === "red") return "text-negative";
  if (worst !== "green") return "text-muted-foreground";
  return undefined;
}

export function BalanceOverview({ snapshot, onCheckin }: {
  snapshot: OverviewSnapshot;
  onCheckin: (assetId: string | null) => void;
}) {
  const { masked } = usePrivacy();
  const { health, assets, liabilities, net_worth_series: series, net_worth_change: change } = snapshot;
  const now = health[0]?.metrics;
  const unlinked = liabilities.filter(item => item.link_status === "unlinked");
  const stale = assets.filter(asset => asset.valuation_status === "stale")
    .sort((a, b) => (b.stale_days ?? -1) - (a.stale_days ?? -1));
  const oldest = stale[0];
  const amount = (minor: number, sign = false) => masked ? PRIVACY_MASK_TEXT : money(minor, "CNY", { whole: true, sign });
  const hasPeriod = series.length >= 2 && series[0]?.d !== series.at(-1)?.d;
  const firstSnapshot = series.length > 0 && !hasPeriod;
  return (
    <div id="balance-overview" className="@container/balance grid min-w-0 scroll-mt-28 gap-3 max-md:scroll-mt-24">
      {now && (
        <KpiStrip columns={firstSnapshot ? 2 : 4} data-testid="balance-kpi-strip"
          className={cn(
            "max-sm:grid-cols-2 max-sm:[&>[data-slot=kpi-cell]]:p-3 max-sm:[&_.text-3xl]:text-xl max-sm:[&_.text-2xl]:text-lg max-sm:[&_.num]:break-all",
            firstSnapshot && [
              "border-0 bg-(--ledger-quiet) text-(--ledger-ink) @3xl/balance:grid-cols-[1.25fr_1fr_1fr_1fr]",
              "[&>[data-slot=kpi-cell]]:border-(--ledger-line)/60 [&>[data-slot=kpi-cell]:not(:first-child)_.num]:font-medium",
              "@3xl/balance:[&>[data-slot=kpi-cell]>div:nth-child(2)]:items-baseline @3xl/balance:[&>[data-slot=kpi-cell]>div:nth-child(2)]:justify-start @3xl/balance:[&>[data-slot=kpi-cell]>div:nth-child(2)]:gap-0",
              "@3xl/balance:[&>[data-slot=kpi-cell]>div:nth-child(2)]:before:content-['0'] @3xl/balance:[&>[data-slot=kpi-cell]>div:nth-child(2)]:before:w-0 @3xl/balance:[&>[data-slot=kpi-cell]>div:nth-child(2)]:before:overflow-hidden @3xl/balance:[&>[data-slot=kpi-cell]>div:nth-child(2)]:before:invisible @3xl/balance:[&>[data-slot=kpi-cell]>div:nth-child(2)]:before:text-3xl @3xl/balance:[&>[data-slot=kpi-cell]>div:nth-child(2)]:before:font-semibold",
            ],
          )}>
          <KpiCell
            className={cn("border-b border-r", firstSnapshot ? "@3xl/balance:border-b-0" : "xl:border-b-0")}
            label="净值"
            icon={<Landmark className="size-4" aria-hidden="true" />}
            value={amount(now.net_worth_minor)}
            badge={hasPeriod ? <NetWorthDelta series={series} deltaMinor={change.delta_minor} /> : undefined}
            footnote={!hasPeriod ? (firstSnapshot ? undefined : "暂无净值快照")
              : !series[0]?.nw_minor ? "期初净值为零，暂无可比涨跌幅"
              : <span className="num">结余 {amount(change.savings_minor, true)} · 市值变动 {amount(change.market_minor, true)}</span>}
          />
          <KpiCell
            className={cn(
              "border-b",
              firstSnapshot
                ? "@3xl/balance:border-r @3xl/balance:border-b-0 [&_.text-3xl]:text-2xl"
                : "xl:border-r xl:border-b-0",
            )}
            label="可随时动用"
            icon={<Wallet className="size-4" aria-hidden="true" />}
            value={amount(now.liquid_minor)}
            footnote={!firstSnapshot && !sameAssetTotal(snapshot) && <span className="num">总资产 {amount(now.assets_minor)}</span>}
          />
          <KpiCell
            className="border-r"
            label={unlinked.length ? "已接入负债" : "负债"}
            icon={<Building2 className="size-4" aria-hidden="true" />}
            value={amount(now.liabilities_minor)}
            compactValue
            footnote={unlinked.length
              ? <span className="text-warning">{unlinked.map(item => item.name).join("、")}未接入</span>
              : now.short_term_minor || now.debt_service_minor
                ? <span className="num">短期负债 {amount(now.short_term_minor)} · 月供 {masked ? PRIVACY_MASK_TEXT : money(now.debt_service_minor)}</span>
                : undefined}
          />
          <KpiCell
            label="四项健康指标"
            icon={<HeartPulse className="size-4" aria-hidden="true" />}
            value={healthToneClass(now.worst)
              ? <span className={healthToneClass(now.worst)}>{healthLabel(now.worst)}</span>
              : healthLabel(now.worst)}
            compactValue
            footnote={health.slice(1).map(point => point.label + " " + healthLabel(point.metrics.worst)).join(" · ")}
          />
        </KpiStrip>
      )}
      {oldest && (
        <Notice
          tone="warning"
          testId="balance-stale-valuation"
          className="max-[360px]:[&_.ys-notice-title]:line-clamp-3!"
          title={<>
            <strong className="num font-semibold">
              {oldest.name}估值已过期{oldest.stale_days != null ? ` ${oldest.stale_days} 天` : ""}
            </strong>
            {stale.length > 1 && `，另有 ${stale.length - 1} 项过期`}，净值按上次估值计算
          </>}
          action={
            <button type="button" aria-haspopup="dialog"
              className="inline-flex min-h-8 shrink-0 items-center gap-0.5 rounded-sm px-1.5 text-xs font-medium text-(--ledger-green) hover:underline focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11"
              onClick={() => onCheckin(stale.length === 1 ? oldest.asset_id : null)}>
              更新估值<ChevronRight className="size-3" aria-hidden="true" />
            </button>
          }
        />
      )}
    </div>
  );
}
