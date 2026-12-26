import { useMemo, useState } from "react";
import { Coins, Home, Landmark, TrendingUp, TriangleAlert, Wallet, Lock } from "@/lib/ink-icons";
import { type LucideIcon } from "lucide-react";
import type { AssetValuation, CurrencyExposureItem, Liability, NetWorthPoint } from "@/mygo";
import { Badge } from "@/components/ui/badge";
import { money, percent } from "@/lib/format";
import { formatRate } from "@/lib/fx";
import { cn } from "@/lib/utils";
import { deriveCurrencyExposureFallback } from "@/components/yunshu/balance";
import {
  ChartEmptyState,
  ChartHoverTooltip,
  ChartSparseSummary,
  ChartTooltipRow,
  ChartUnitBar,
  computeNiceScale,
  formatChartMoneyAxis,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  type ChartDrilldownPayload,
  type ChartPointSelectHandler,
} from "./shared";

export interface AllocationCompareItem {
  key: keyof NetWorthPoint;
  label: string;
  note: string;
  icon: LucideIcon;
  now: number;
  then: number;
  delta: number;
  shareNow: number;
  shareThen: number;
}

const CLASSES: { key: keyof NetWorthPoint; label: string; note: string; icon: LucideIcon }[] = [
  { key: "cash_minor", label: "现金类", note: "活期 · 货基", icon: Wallet },
  { key: "fixed_minor", label: "固收", note: "定期 · 短债", icon: Landmark },
  { key: "equity_minor", label: "权益", note: "指数基金", icon: TrendingUp },
  { key: "locked_minor", label: "锁定", note: "公积金", icon: Lock },
  { key: "self_use_minor", label: "自用", note: "按摊销余额", icon: Home },
];

type CompareTab = "class" | "currency";

/** 资产构成：支持「按资产类别（现在 vs 12 个月前）」与「按币种敞口（原币、折算人民币与汇率快照）」切换。 */
export function AllocationCompare({
  series,
  currencyExposure,
  assets = [],
  liabilities = [],
  unit = "元",
  highlightedClass = null,
  onHoverClass,
  onPointSelect,
}: {
  series: NetWorthPoint[];
  currencyExposure?: CurrencyExposureItem[];
  assets?: AssetValuation[];
  liabilities?: Liability[];
  unit?: string;
  highlightedClass?: keyof NetWorthPoint | null;
  onHoverClass?: (key: keyof NetWorthPoint | null) => void;
  onPointSelect?: ChartPointSelectHandler<AllocationCompareItem>;
}) {
  const theme = useAccessibleChartTheme();
  const [wrapRef, width] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const [tab, setTab] = useState<CompareTab>("class");

  const first = series[0];
  const last = series[series.length - 1];
  const vals: AllocationCompareItem[] =
    first && last
      ? CLASSES.map((c) => {
          const now = last[c.key] as number;
          const then = first[c.key] as number;
          const shareNow = last.assets_minor ? now / last.assets_minor : 0;
          const shareThen = first.assets_minor ? then / first.assets_minor : 0;
          return { ...c, now, then, delta: now - then, shareNow, shareThen };
        })
      : [];

  const nonZero = vals.filter((v) => v.now > 0 || v.then > 0);

  const exposureList = useMemo(() => {
    if (currencyExposure && currencyExposure.length > 0) {
      return currencyExposure;
    }
    return deriveCurrencyExposureFallback(assets, liabilities);
  }, [currencyExposure, assets, liabilities]);

  const buildPayload = (v: AllocationCompareItem): ChartDrilldownPayload<AllocationCompareItem> => ({
    chartId: "allocation-compare",
    title: `资产构成 · ${v.label}`,
    time: `${first?.d ?? "—"} → ${last?.d ?? "—"}`,
    value: money(v.now, "CNY", { whole: true }),
    rawValue: v.now,
    unit,
    source: "BalanceSheet.Snapshot · assets",
    status: "observed",
    statusLabel: `${v.note} · 12 个月对比`,
    note: `占比变化 ${percent(v.shareThen, 0)} → ${percent(v.shareNow, 0)}`,
    breakdown: [
      { label: `现在（${last?.d ?? "—"}）`, value: `${money(v.now, "CNY", { whole: true })}（占比 ${percent(v.shareNow, 1)}）` },
      { label: `12 个月前（${first?.d ?? "—"}）`, value: `${money(v.then, "CNY", { whole: true })}（占比 ${percent(v.shareThen, 1)}）`, tone: "muted" },
      {
        label: "12 个月变动",
        value: v.delta === 0 ? "持平" : money(v.delta, "CNY", { whole: true, sign: true }),
        tone: v.delta > 0 ? "positive" : v.delta < 0 ? "negative" : "muted",
      },
    ],
    formula: "balance-allocation-v1",
    raw: v,
  });

  const buildCurrencyPayload = (item: CurrencyExposureItem): ChartDrilldownPayload<CurrencyExposureItem> => {
    const rateLabel =
      item.currency === "CNY"
        ? "本位币 1:1"
        : item.fx_rate_num && item.fx_rate_den
          ? formatRate(item.currency, "CNY", item.fx_rate_num, item.fx_rate_den)
          : "缺少汇率快照";
    return {
      chartId: "currency-exposure",
      title: `币种敞口 · ${item.currency}`,
      time: "当前快照",
      value: item.fx_missing ? "待折算" : money(item.cny_assets_minor, "CNY", { whole: true }),
      rawValue: item.fx_missing ? null : item.cny_assets_minor,
      unit: "CNY",
      source: item.fx_snapshot_id ? `FX Snapshot ${item.fx_snapshot_id}` : "BalanceSheet.Snapshot · currency_exposure",
      status: item.fx_missing ? "unavailable" : item.fx_stale ? "partial" : "observed",
      statusLabel: item.fx_missing ? "缺少汇率快照" : item.fx_stale ? "汇率快照已过期" : "汇率有效",
      note: `${item.asset_count} 项资产 · ${item.liability_count} 项负债 · ${rateLabel}`,
      breakdown: [
        { label: `原币资产 (${item.currency})`, value: money(item.original_assets_minor, item.currency) },
        { label: "折算人民币资产", value: item.fx_missing ? "待折算" : money(item.cny_assets_minor, "CNY", { whole: true }) },
        { label: `原币负债 (${item.currency})`, value: money(item.original_liabilities_minor, item.currency), tone: "muted" },
        { label: "折算人民币负债", value: money(item.cny_liabilities_minor, "CNY", { whole: true }), tone: "negative" },
        {
          label: "净敞口 (CNY)",
          value: money(item.cny_net_minor, "CNY", { whole: true, sign: true }),
          tone: item.cny_net_minor >= 0 ? "positive" : "negative",
        },
        { label: "资产占比", value: item.share_ratio != null ? percent(item.share_ratio, 1) : "—" },
      ],
      formula: "balance-currency-exposure-v1",
      raw: item,
    };
  };

  const drill = useChartDrilldown<AllocationCompareItem>(vals.length, {
    onPointSelect,
    buildPayload: (idx) => {
      const v = vals[idx];
      return v ? buildPayload(v) : null;
    },
    insideButton,
  });

  const currencyDrill = useChartDrilldown<CurrencyExposureItem>(exposureList.length, {
    buildPayload: (idx) => {
      const item = exposureList[idx];
      return item ? buildCurrencyPayload(item) : null;
    },
    insideButton,
  });

  const tabBar = (
    <div className="flex items-center justify-between gap-2">
      <div
        className="inline-flex items-center gap-0.5 rounded-md bg-muted p-0.5"
        role="tablist"
        aria-label="资产构成分析维度"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === "class"}
          onClick={() => setTab("class")}
          data-testid="allocation-tab-class"
          className={cn(
            "h-8 rounded-sm px-2.5 text-xs font-medium transition-colors max-md:h-9",
            tab === "class"
              ? "bg-background text-foreground shadow-sm dark:bg-foreground/15"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          按资产类别
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "currency"}
          onClick={() => setTab("currency")}
          data-testid="allocation-tab-currency"
          className={cn(
            "h-8 rounded-sm px-2.5 text-xs font-medium transition-colors max-md:h-9",
            tab === "currency"
              ? "bg-background text-foreground shadow-sm dark:bg-foreground/15"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          按币种敞口
        </button>
      </div>
      {exposureList.length > 1 && (
        <span className="num text-2xs text-muted-foreground">{exposureList.length} 种币种</span>
      )}
    </div>
  );

  if (tab === "currency") {
    const maxCnyAssets = Math.max(100, ...exposureList.map((e) => Math.max(0, e.cny_assets_minor)));
    return (
      <div ref={wrapRef} className="flex flex-col gap-3" data-testid="currency-exposure-panel">
        {tabBar}
        {exposureList.length === 0 ? (
          <ChartEmptyState
            variant="unavailable"
            reason="暂无币种敞口数据"
            detail="录入资产或负债后，展示多币种原币余额与人民币折算占比。"
          />
        ) : (
          <>
            <ChartUnitBar unit="CNY / 原币" right={<span>点击币种查看敞口与汇率快照</span>} />
            <ul className="flex flex-col gap-2">
              {exposureList.map((item, idx) => {
                const barPct = item.fx_missing
                  ? 0
                  : Math.max(item.cny_assets_minor > 0 ? 3 : 0, (item.cny_assets_minor / maxCnyAssets) * 100);
                const rateText =
                  item.currency === "CNY"
                    ? "基准币种"
                    : item.fx_rate_num && item.fx_rate_den
                      ? formatRate(item.currency, "CNY", item.fx_rate_num, item.fx_rate_den)
                      : "暂无汇率快照";

                return (
                  <li key={item.currency}>
                    <ChartHoverTooltip
                      content={
                        <div className="flex min-w-44 flex-col gap-1">
                          <ChartTooltipRow
                            label={`原币资产 (${item.currency})`}
                            value={money(item.original_assets_minor, item.currency)}
                            color={item.fx_stale ? theme.warningSafe : theme.series3Safe}
                            swatch="dot"
                          />
                          <ChartTooltipRow
                            label="折算人民币"
                            value={item.fx_missing ? "待折算" : money(item.cny_assets_minor, "CNY", { whole: true })}
                          />
                          <ChartTooltipRow
                            label="净敞口 (CNY)"
                            value={money(item.cny_net_minor, "CNY", { whole: true, sign: true })}
                            valueClassName={item.cny_net_minor >= 0 ? "text-positive" : "text-negative"}
                          />
                          <ChartTooltipRow label="汇率快照" value={rateText} />
                        </div>
                      }
                    >
                      <button
                        type="button"
                        onClick={() => currencyDrill.triggerAt(idx, buildCurrencyPayload(item))}
                        data-testid={`currency-exposure-row-${item.currency}`}
                        className="grid min-h-[44px] w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-2.5 rounded-lg border border-border/80 bg-card px-3 py-2 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                      >
                        <div className="flex min-w-0 flex-col gap-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-sm font-semibold text-foreground">{item.currency}</span>
                            <span className="text-2xs text-muted-foreground">
                              {item.asset_count} 资产{item.liability_count > 0 ? ` · ${item.liability_count} 负债` : ""}
                            </span>
                            {item.fx_missing && (
                              <Badge variant="outline" className="h-5 border-warning/50 px-1.5 text-2xs text-warning">
                                <TriangleAlert className="mr-0.5 size-3" aria-hidden="true" />
                                缺汇率快照
                              </Badge>
                            )}
                            {!item.fx_missing && item.fx_stale && (
                              <Badge variant="outline" className="h-5 border-warning/50 px-1.5 text-2xs text-warning">
                                <TriangleAlert className="mr-0.5 size-3" aria-hidden="true" />
                                汇率已过期
                              </Badge>
                            )}
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                            <div
                              className="h-full rounded-full transition-[width] duration-200"
                              style={{
                                width: `${barPct}%`,
                                backgroundColor: item.fx_stale ? theme.warningSafe : theme.series3Safe,
                              }}
                            />
                          </div>
                          <span className="num text-2xs text-muted-foreground">
                            原币资产 {money(item.original_assets_minor, item.currency)} · {rateText}
                          </span>
                        </div>

                        <div className="flex shrink-0 flex-col items-end gap-0.5">
                          <span className="num text-sm font-semibold text-foreground">
                            {item.fx_missing ? "待折算" : money(item.cny_assets_minor, "CNY", { whole: true })}
                          </span>
                          <span className="num text-2xs text-muted-foreground">
                            {item.share_ratio != null ? `占比 ${percent(item.share_ratio, 1)}` : "未纳入合计"}
                          </span>
                        </div>
                      </button>
                    </ChartHoverTooltip>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        {currencyDrill.sheetElement}
      </div>
    );
  }

  if (!first || !last || nonZero.length === 0) {
    return (
      <div ref={wrapRef} className="flex flex-col gap-3">
        {tabBar}
        <ChartEmptyState
          variant="unavailable"
          reason="暂无资产构成估值快照"
          detail="缺少资产分类明细，无法对比现在与 12 个月前结构。"
        />
      </div>
    );
  }

  if (nonZero.length < 3) {
    const summaryItems = nonZero.map((v) => ({
      key: String(v.key),
      label: v.label,
      valueText: money(v.now, "CNY", { whole: true }),
      note: `${v.note} · 占比 ${percent(v.shareNow, 0)}`,
      icon: v.icon,
      payload: buildPayload(v),
    }));
    return (
      <div ref={wrapRef} className="flex flex-col gap-3">
        {tabBar}
        <ChartSparseSummary
          items={summaryItems}
          ariaLabel="资产构成稀疏摘要"
          insideButton={insideButton}
          summaryText={`仅 ${nonZero.length} 类资产有估值记录，少于 3 类时收紧为摘要卡片。`}
          onSelect={(_, pl) => {
            const idx = vals.findIndex((x) => x.key === pl.raw.key);
            drill.triggerAt(idx >= 0 ? idx : 0, pl);
          }}
        />
        {drill.sheetElement}
      </div>
    );
  }

  const maxMinor = Math.max(...vals.map((v) => Math.max(v.now, v.then)), 100);
  const scale = computeNiceScale(0, maxMinor / 100, { tickCount: 3, includeZero: true });
  const maxScaledMinor = Math.max(100, scale.domain[1] * 100);
  const compact = width > 0 && width < 380;

  return (
    <div ref={wrapRef} className="flex flex-col gap-3">
      {tabBar}
      <ChartUnitBar unit={unit} right={<span>点击类别行查看 12 月变化</span>} />
      <ul className="flex flex-col gap-2">
        {vals.map((v, idx) => {
          const Icon = v.icon ?? Coins;
          return (
            <li key={v.key}>
              <ChartHoverTooltip
                content={
                  <div className="flex min-w-44 flex-col gap-1">
                    <ChartTooltipRow
                      icon={Icon}
                      label={`现在（${last.d}）`}
                      value={money(v.now, "CNY", { whole: true })}
                      color={theme.series3Safe}
                    />
                    <ChartTooltipRow
                      label={`12 个月前（${first.d}）`}
                      value={money(v.then, "CNY", { whole: true })}
                      color={theme.series2Safe}
                    />
                    <ChartTooltipRow
                      label="占比变化"
                      value={`${percent(v.shareThen, 0)} → ${percent(v.shareNow, 0)}`}
                    />
                  </div>
                }
              >
                <button
                  type="button"
                  onMouseEnter={() => onHoverClass?.(v.key)}
                  onMouseLeave={() => onHoverClass?.(null)}
                  onFocus={() => onHoverClass?.(v.key)}
                  onBlur={() => onHoverClass?.(null)}
                  onClick={() => drill.triggerAt(idx, buildPayload(v))}
                  aria-label={`${v.label}（${v.note}），现在 ${money(v.now, "CNY", { whole: true })}，12 个月前 ${money(v.then, "CNY", { whole: true })}，查看明细`}
                  className={cn(
                    "grid w-full min-h-[44px] items-center gap-2.5 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    highlightedClass === v.key && "bg-muted/60 ring-1 ring-primary/40",
                    compact ? "grid-cols-[6rem_1fr_auto]" : "grid-cols-[7.25rem_1fr_auto]",
                    "max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-y-2",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="grid size-6 shrink-0 place-items-center rounded-[7px] border border-border/60 bg-muted/50 text-muted-foreground" aria-hidden="true">
                      <Icon className="size-3.5" strokeWidth={1.85} />
                    </span>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-sm font-medium">{v.label}</span>
                      <span className="truncate text-2xs text-muted-foreground">
                        {v.note}
                      </span>
                    </span>
                  </span>
                  <span className="flex flex-col gap-1 max-md:order-last max-md:col-span-2">
                    <span
                      className="h-2.5 rounded-full transition-[width] duration-200"
                      style={{
                        width: `${Math.max(1.5, (v.now / maxScaledMinor) * 100)}%`,
                        backgroundColor: theme.series3Safe,
                      }}
                    />
                    <span
                      className="h-1 rounded-full"
                      style={{
                        width: `${Math.max(v.then ? 1.5 : 0, (v.then / maxScaledMinor) * 100)}%`,
                        backgroundColor: theme.series2Safe,
                      }}
                    />
                  </span>
                  <span className="flex min-w-24 flex-col items-end">
                    <span className="num text-sm font-medium">{money(v.now, "CNY", { whole: true })}</span>
                    <span
                      className={cn(
                        "num text-2xs whitespace-nowrap",
                        v.delta > 0 ? "text-positive" : v.delta < 0 ? "text-negative" : "text-muted-foreground",
                      )}
                    >
                      {v.delta === 0 ? "持平" : money(v.delta, "CNY", { whole: true, sign: true })} · {percent(v.shareThen, 0)}→{percent(v.shareNow, 0)}
                    </span>
                  </span>
                </button>
              </ChartHoverTooltip>
            </li>
          );
        })}
      </ul>
      {/* 刻度尺 */}
      <div
        className={cn(
          "grid items-center gap-2.5 px-1.5 text-2xs text-muted-foreground",
          compact ? "grid-cols-[6rem_1fr_auto]" : "grid-cols-[7.25rem_1fr_auto]",
          "max-md:grid-cols-1 max-md:[&>span]:hidden",
        )}
        aria-hidden="true"
      >
        <span />
        <div className="num flex justify-between border-t border-border/60 pt-1">
          <span>{formatChartMoneyAxis(0)}</span>
          <span>{formatChartMoneyAxis(maxScaledMinor / 2)}</span>
          <span>{formatChartMoneyAxis(maxScaledMinor)}</span>
        </div>
        <span className="min-w-24" />
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <i className="h-2.5 w-4 rounded-full" style={{ backgroundColor: theme.series3Safe }} aria-hidden="true" />
          现在（{last.d}）
        </span>
        <span className="inline-flex items-center gap-1.5">
          <i className="h-1 w-4 rounded-full" style={{ backgroundColor: theme.series2Safe }} aria-hidden="true" />
          12 个月前（{first.d}）
        </span>
      </div>
      {drill.sheetElement}
    </div>
  );
}
