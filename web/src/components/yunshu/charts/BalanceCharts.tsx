import type { NetWorthPoint } from "@/mygo";
import { money, percent } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  ChartEmptyState,
  ChartHoverTooltip,
  ChartSparseSummary,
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
  now: number;
  then: number;
  delta: number;
  shareNow: number;
  shareThen: number;
}

const CLASSES: { key: keyof NetWorthPoint; label: string; note: string }[] = [
  { key: "cash_minor", label: "现金类", note: "活期、货币基金" },
  { key: "fixed_minor", label: "固收", note: "定期、短债" },
  { key: "equity_minor", label: "权益", note: "指数基金" },
  { key: "locked_minor", label: "锁定", note: "公积金" },
  { key: "self_use_minor", label: "自用", note: "按摊销余额" },
];

/** 资产构成：现在（粗条）vs 12 个月前（细条），右侧写变化额与占比变化。只吃 Go 给的净值序列首尾两点。 */
export function AllocationCompare({
  series,
  unit = "元",
  highlightedClass = null,
  onHoverClass,
  onPointSelect,
}: {
  series: NetWorthPoint[];
  unit?: string;
  highlightedClass?: keyof NetWorthPoint | null;
  onHoverClass?: (key: keyof NetWorthPoint | null) => void;
  onPointSelect?: ChartPointSelectHandler<AllocationCompareItem>;
}) {
  const theme = useAccessibleChartTheme();
  const [wrapRef, width] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);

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

  const drill = useChartDrilldown<AllocationCompareItem>(vals.length, {
    onPointSelect,
    buildPayload: (idx) => {
      const v = vals[idx];
      return v ? buildPayload(v) : null;
    },
    insideButton,
  });

  if (!first || !last || nonZero.length === 0) {
    return (
      <div ref={wrapRef}>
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
      payload: buildPayload(v),
    }));
    return (
      <div ref={wrapRef}>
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
      <ChartUnitBar unit={unit} right={<span>点击类别行查看 12 月变化</span>} />
      <ul className="flex flex-col gap-2">
        {vals.map((v, idx) => (
          <li key={v.key}>
            <ChartHoverTooltip content={`现在 ${money(v.now)} · 12 个月前 ${money(v.then)}`}>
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
                  compact ? "grid-cols-[4.5rem_1fr_auto]" : "grid-cols-[5.5rem_1fr_auto]",
                  // 窄屏（< md）：类别 | 金额与变化 两列，条形用 order 挪到第二行并通栏
                  "max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-y-2",
                )}
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-sm font-medium">{v.label}</span>
                  <span className="truncate text-[11px] text-muted-foreground">
                    {v.note}
                  </span>
                </span>
                <span className="flex flex-col gap-1 max-md:order-last max-md:col-span-2">
                  <span
                    className="h-2.5 rounded-full"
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
                      "num text-[11px] whitespace-nowrap",
                      v.delta > 0 ? "text-positive" : v.delta < 0 ? "text-negative" : "text-muted-foreground",
                    )}
                  >
                    {v.delta === 0 ? "持平" : money(v.delta, "CNY", { whole: true, sign: true })} · {percent(v.shareThen, 0)}→{percent(v.shareNow, 0)}
                  </span>
                </span>
              </button>
            </ChartHoverTooltip>
          </li>
        ))}
      </ul>
      {/* 刻度尺 */}
      <div
        className={cn(
          "grid items-center gap-2.5 px-1.5 text-[11px] text-muted-foreground",
          compact ? "grid-cols-[4.5rem_1fr_auto]" : "grid-cols-[5.5rem_1fr_auto]",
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
