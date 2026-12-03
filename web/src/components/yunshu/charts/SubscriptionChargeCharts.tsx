import { useMemo, useState, type KeyboardEvent } from "react";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, Line, LineChart, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip } from "@/components/ui/chart";
import { subscriptionChargeHistory, type PriceChange, type Subscription } from "@/lib/derive/subscriptions";
import { addDays, daysBetween, mmdd, money, moneyLabel } from "@/lib/format";
import { ChartEmptyState, formatChartMoneyAxis, useAccessibleChartTheme } from "./shared";

const chartClass = "aspect-auto w-full min-w-0 [&_.recharts-surface:focus-visible]:outline-2 [&_.recharts-surface:focus-visible]:-outline-offset-2 [&_.recharts-surface:focus-visible]:outline-ring";
const axis = { tickLine: false, axisLine: false, tick: { fontSize: 11 } };
const chartMargin = { top: 15, right: 15, bottom: 0, left: 0 };

type ChargePoint = ReturnType<typeof subscriptionChargeHistory>["trend"][number];
type CumulativePoint = ReturnType<typeof subscriptionChargeHistory>["cumulative"][number];

function changeText(change: PriceChange, currency: string) {
  const direction = change.to_minor > change.from_minor ? "涨价" : "降价";
  return `${direction} ${money(change.from_minor, currency)} → ${money(change.to_minor, currency)}`;
}

function chargeStatus(point: ChargePoint) {
  return point.status === "confirmed" ? "已确认" : "待确认 · 不计入累计";
}

function useChartTooltipInteraction() {
  // 抽屉自动聚焦首图时保持图面干净，方向键和指针仍可查看数据。
  const [enabled, setEnabled] = useState(false);
  return {
    enabled,
    events: {
      onPointerMove: () => setEnabled(true),
      onPointerDown: () => setEnabled(true),
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") setEnabled(true);
      },
      onBlur: () => setEnabled(false),
    },
  };
}

export function SubscriptionChargeCharts({ sub, asOf, chargeLabel }: { sub: Subscription; asOf: string; chargeLabel: string }) {
  const theme = useAccessibleChartTheme();
  const trendTooltip = useChartTooltipInteraction();
  const cumulativeTooltip = useChartTooltipInteraction();
  const [activeCharge, setActiveCharge] = useState<ChargePoint | null>(null);
  const { from, trend, cumulative, confirmedTotal, confirmedCount } = useMemo(() => subscriptionChargeHistory(sub, asOf), [sub, asOf]);
  const { currency } = sub;
  const unit = currency === "CNY" ? "元" : currency;
  const firstConfirmed = cumulative[0]?.date;
  const lastConfirmed = cumulative.at(-1)?.date;
  const elapsed = firstConfirmed ? cumulative.map((point) => ({ ...point, day: daysBetween(firstConfirmed, point.date) })) : [];
  const dates = new Map(trend.map((point) => [point.entry_id, point.date]));
  const tickMoney = (minor: number) => currency === "CNY" && (minor % 100 === 0 || Math.abs(minor) >= 1_000_000)
    ? formatChartMoneyAxis(minor)
    : moneyLabel(minor, currency);
  const hasChange = trend.some((point) => point.change);

  if (sub.charges.length === 0) {
    return <ChartEmptyState reason="账本里还没有扣费记录" detail="首笔扣费入账后显示金额与累计支出。" />;
  }

  return (
    <div className="grid min-w-0 gap-4">
      <figure className="min-w-0 rounded-lg border border-border p-3">
        <figcaption className="mb-2">
          <h3 className="text-sm font-semibold">扣费金额趋势</h3>
          <p className="num mt-0.5 text-xs text-muted-foreground">{from} 至 {asOf} · {trend.length} 笔{chargeLabel} · {unit}</p>
        </figcaption>
        {trend.length === 0 ? (
          <ChartEmptyState reason="近 12 个月没有扣费记录" detail="较早的扣费可在全部明细中查看。" />
        ) : trend.length === 1 && trend[0] ? (
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-md bg-muted px-3 py-2">
            <span className="num text-xs text-muted-foreground">{trend[0].date} · {chargeStatus(trend[0])}</span>
            <span className="num font-semibold">{money(trend[0].amount_minor, currency)}</span>
            {trend[0].change && <span className="num basis-full text-xs">{changeText(trend[0].change, currency)}</span>}
          </div>
        ) : (
          <>
            <ChartContainer config={{}} className={chartClass} style={{ height: 156 }} {...trendTooltip.events}>
              <BarChart
                data={trend}
                margin={chartMargin}
                title="扣费金额趋势，按扣费顺序"
                onMouseMove={(state) => {
                  const rawIdx = (state as { activeTooltipIndex?: unknown } | undefined)?.activeTooltipIndex;
                  const idx = typeof rawIdx === "number" ? rawIdx : Number(rawIdx);
                  if (Number.isInteger(idx) && idx >= 0 && idx < trend.length) {
                    setActiveCharge(trend[idx] ?? null);
                  }
                }}
                onMouseLeave={() => setActiveCharge(null)}
              >
                <CartesianGrid vertical={false} stroke={theme.grid} />
                <XAxis {...axis} tick={{ fill: theme.muted, fontSize: 11 }} dataKey="entry_id" height={25} tickMargin={7} minTickGap={16} interval="preserveStartEnd"
                  tickFormatter={(id: string) => mmdd(dates.get(id) ?? "")} />
                <YAxis {...axis} tick={{ fill: theme.muted, fontSize: 11 }} width={57} tickCount={4} allowDecimals={false} tickFormatter={tickMoney} />
                <ChartTooltip cursor={trendTooltip.enabled && { fill: "var(--muted)" }} content={({ active, payload }) => {
                  const point = trendTooltip.enabled && active ? payload?.[0]?.payload as ChargePoint | undefined : undefined;
                  return point && (
                    <div className="rounded-md border border-border bg-popover/95 px-2.5 py-2 text-xs text-popover-foreground shadow-sm">
                      <p className="num">{point.date} · {chargeStatus(point)}</p>
                      <p className="num font-semibold">{money(point.amount_minor, currency)}</p>
                      {point.change && <p className="num mt-1">{changeText(point.change, currency)}</p>}
                    </div>
                  );
                }} />
                <Bar dataKey="amount_minor" radius={[3, 3, 0, 0]} maxBarSize={25} minPointSize={1} isAnimationActive={false}>
                  {trend.map((point) => (
                    <Cell key={point.entry_id}
                      fill={point.status === "confirmed" ? theme.series1Safe : "transparent"}
                      stroke={point.status === "pending" ? theme.warningSafe : undefined}
                      strokeWidth={point.status === "pending" ? 1.5 : undefined} />
                  ))}
                  {hasChange && <LabelList dataKey="change" content={({ value, viewBox }) => {
                    if (!value || !viewBox || !("x" in viewBox)) return null;
                    const change = value as unknown as PriceChange;
                    const up = change.to_minor > change.from_minor;
                    const { x = 0, y = 0, width = 0 } = viewBox;
                    return <path data-price-change={up ? "up" : "down"} aria-hidden="true"
                      transform={`translate(${x + width / 2} ${y - 8})`}
                      d={up ? "M0 -4 L4 3 H-4 Z" : "M-4 -3 H4 L0 4 Z"}
                      fill={up ? theme.negativeSafe : theme.positiveSafe} />;
                  }} />}
                </Bar>
              </BarChart>
            </ChartContainer>
            <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground" aria-label="扣费图例">
              <li className="flex items-center gap-1.5"><span className="size-2.5 rounded-xs" style={{ background: theme.series1Safe }} aria-hidden="true" />已确认</li>
              <li className="flex items-center gap-1.5"><span className="size-2.5 rounded-xs border-[1.5px]" style={{ borderColor: theme.warningSafe }} aria-hidden="true" />待确认</li>
              {trend.some(({ change }) => change && change.to_minor > change.from_minor) && (
                <li className="flex items-center gap-1"><span className="text-negative" aria-hidden="true">▲</span>涨价</li>
              )}
              {trend.some(({ change }) => change && change.to_minor < change.from_minor) && (
                <li className="flex items-center gap-1"><span className="text-positive" aria-hidden="true">▼</span>降价</li>
              )}
            </ul>
            <div role="status" aria-live="polite" className="mt-1.5 flex min-h-6 flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>{activeCharge ? `${activeCharge.date} · ${chargeStatus(activeCharge)}` : "按扣费顺序排列，无记录日期不补值。"}</span>
              {activeCharge && (
                <span className="num font-medium text-foreground">
                  {money(activeCharge.amount_minor, currency)}
                  {activeCharge.change ? `（${changeText(activeCharge.change, currency)}）` : ""}
                </span>
              )}
            </div>
          </>
        )}
      </figure>

      <figure className="min-w-0 rounded-lg border border-border p-3">
        <figcaption className="mb-2">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h3 className="text-sm font-semibold">累计支出</h3>
            {firstConfirmed && <span className="num text-xl leading-none font-semibold tracking-tight">{money(confirmedTotal, currency)}</span>}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{chargeLabel} · 已确认 {confirmedCount} 笔 · 待确认不计入</p>
          {firstConfirmed && <p className="num mt-0.5 text-xs text-muted-foreground">
            {firstConfirmed}{firstConfirmed !== lastConfirmed && ` 至 ${lastConfirmed}`} · {unit}
          </p>}
        </figcaption>
        {!firstConfirmed ? (
          <ChartEmptyState reason="还没有已确认扣费" />
        ) : elapsed.length > 1 ? (
          <ChartContainer config={{}} className={chartClass} style={{ height: 118 }} {...cumulativeTooltip.events}>
            <LineChart data={elapsed} margin={chartMargin} title="累计已确认扣费，按实际日期">
              <CartesianGrid vertical={false} stroke={theme.grid} />
              <XAxis {...axis} tick={{ fill: theme.muted, fontSize: 11 }} dataKey="day" type="number" scale="linear" domain={["dataMin", "dataMax"]}
                ticks={elapsed.map((point) => point.day)} height={24} tickMargin={6} minTickGap={14} interval="preserveStartEnd"
                tickFormatter={(day: number) => {
                  const date = addDays(firstConfirmed, day);
                  return (elapsed.at(-1)?.day ?? 0) >= 365 ? date.slice(2) : mmdd(date);
                }} />
              <YAxis {...axis} tick={{ fill: theme.muted, fontSize: 11 }} width={57} tickCount={3} allowDecimals={false} tickFormatter={tickMoney} />
              <ChartTooltip cursor={cumulativeTooltip.enabled} content={({ active, payload }) => {
                const point = cumulativeTooltip.enabled && active ? payload?.[0]?.payload as CumulativePoint | undefined : undefined;
                return point && (
                  <div className="rounded-md border border-border bg-popover/95 px-2.5 py-2 text-xs text-popover-foreground shadow-sm">
                    <p className="num">截至 {point.date} · 已确认</p>
                    <p className="num font-semibold">{money(point.total_minor, currency)}</p>
                  </div>
                );
              }} />
              <Line dataKey="total_minor" type="stepAfter" stroke={theme.accentSafe} strokeWidth={2}
                connectNulls={false} dot={elapsed.length <= 12 ? { r: 2, fill: theme.accentSafe, strokeWidth: 0 } : false}
                activeDot={{ r: 4 }} isAnimationActive={false} />
            </LineChart>
          </ChartContainer>
        ) : null}
      </figure>
    </div>
  );
}
