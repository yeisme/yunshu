import { PaperBar, ReadingRule } from "./PaperPlot";
import { useMemo, useState } from "react";
import { subscriptionChargeHistory, type PriceChange, type Subscription } from "@/lib/derive/subscriptions";
import { addDays, daysBetween, mmdd, money, moneyLabel } from "@/lib/format";
import {
  ChartEmptyState,
  ChartFloatingTooltip,
  ChartTooltipCard,
  ChartTooltipRow,
  computeNiceScale,
  formatChartMoneyAxis,
  useAccessibleChartTheme,
  useContainerWidth,
} from "./shared";

type ChargePoint = ReturnType<typeof subscriptionChargeHistory>["trend"][number];

function changeText(change: PriceChange, currency: string) {
  const direction = change.to_minor > change.from_minor ? "涨价" : "降价";
  return `${direction} ${money(change.from_minor, currency)} → ${money(change.to_minor, currency)}`;
}

function chargeStatus(point: ChargePoint) {
  return point.status === "confirmed" ? "已确认" : "待确认 · 不计入累计";
}

export function SubscriptionChargeCharts({
  sub,
  asOf,
  chargeLabel,
}: {
  sub: Subscription;
  asOf: string;
  chargeLabel: string;
}) {
  const theme = useAccessibleChartTheme();
  const [wrapRef, measuredW] = useContainerWidth<HTMLDivElement>();
  const [activeChargeIdx, setActiveChargeIdx] = useState<number | null>(null);
  const [activeCumIdx, setActiveCumIdx] = useState<number | null>(null);

  const { from, trend, cumulative, confirmedTotal, confirmedCount } = useMemo(
    () => subscriptionChargeHistory(sub, asOf),
    [sub, asOf],
  );
  const { currency } = sub;
  const unit = currency === "CNY" ? "元" : currency;
  const firstConfirmed = cumulative[0]?.date;
  const lastConfirmed = cumulative.at(-1)?.date;
  const elapsed = firstConfirmed
    ? cumulative.map((point) => ({ ...point, day: daysBetween(firstConfirmed, point.date) }))
    : [];
  const tickMoney = (minor: number) =>
    currency === "CNY" && (minor % 100 === 0 || Math.abs(minor) >= 1_000_000)
      ? formatChartMoneyAxis(minor)
      : moneyLabel(minor, currency);
  const hasChange = trend.some((point) => point.change);

  if (sub.charges.length === 0) {
    return <ChartEmptyState reason="账本里还没有扣费记录" detail="首笔扣费入账后显示金额与累计支出。" />;
  }

  const chartW = measuredW > 120 ? measuredW - 24 : 360;

  // 1) 扣费金额趋势柱图几何
  const barH = 156;
  const barPadL = 56;
  const barPadR = 12;
  const barPadT = 18;
  const barPadB = 24;
  const barPlotW = Math.max(40, chartW - barPadL - barPadR);
  const barPlotH = Math.max(40, barH - barPadT - barPadB);
  const maxTrendMinor = Math.max(100, ...trend.map((p) => p.amount_minor));
  const barScale = computeNiceScale(0, maxTrendMinor, { tickCount: 4, includeZero: true });
  const barMax = barScale.domain[1] || 1;
  const barYAt = (minor: number) => barPadT + barPlotH - (minor / barMax) * barPlotH;
  const slotW = barPlotW / Math.max(1, trend.length);
  const barW = Math.max(6, Math.min(25, slotW * 0.62));
  const barStep = Math.max(1, Math.ceil(trend.length / Math.max(2, Math.floor(barPlotW / 48))));

  // 2) 累计支出阶梯折线几何
  const cumH = 118;
  const cumPadL = 56;
  const cumPadR = 12;
  const cumPadT = 14;
  const cumPadB = 24;
  const cumPlotW = Math.max(40, chartW - cumPadL - cumPadR);
  const cumPlotH = Math.max(36, cumH - cumPadT - cumPadB);
  const maxCumMinor = Math.max(100, ...elapsed.map((p) => p.total_minor));
  const cumScale = computeNiceScale(0, maxCumMinor, { tickCount: 3, includeZero: true });
  const cumMax = cumScale.domain[1] || 1;
  const minDay = elapsed[0]?.day ?? 0;
  const maxDay = Math.max(minDay + 1, elapsed.at(-1)?.day ?? 1);
  const cumXAt = (day: number) => cumPadL + ((day - minDay) / (maxDay - minDay)) * cumPlotW;
  const cumYAt = (minor: number) => cumPadT + cumPlotH - (minor / cumMax) * cumPlotH;

  // stepAfter 阶梯路径
  const stepPath = elapsed
    .map((pt, idx) => {
      const x = Number(cumXAt(pt.day).toFixed(1));
      const y = Number(cumYAt(pt.total_minor).toFixed(1));
      if (idx === 0) return `M ${x} ${y}`;
      const prevY = Number(cumYAt(elapsed[idx - 1]!.total_minor).toFixed(1));
      return `L ${x} ${prevY} L ${x} ${y}`;
    })
    .join(" ");

  const activeCharge = activeChargeIdx != null ? trend[activeChargeIdx] ?? null : null;
  const activeCum = activeCumIdx != null ? elapsed[activeCumIdx] ?? null : null;

  return (
    <div ref={wrapRef} className="grid min-w-0 gap-4">
      <figure className="min-w-0 rounded-lg border border-border p-3">
        <figcaption className="mb-2">
          <h3 className="text-sm font-semibold">扣费金额趋势</h3>
          <p className="num mt-0.5 text-xs text-muted-foreground">
            {from} 至 {asOf} · {trend.length} 笔{chargeLabel} · {unit}
          </p>
        </figcaption>
        {trend.length === 0 ? (
          <ChartEmptyState reason="近 12 个月没有扣费记录" detail="较早的扣费可在全部明细中查看。" />
        ) : trend.length === 1 && trend[0] ? (
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-md bg-muted px-3 py-2">
            <span className="num text-xs text-muted-foreground">
              {trend[0].date} · {chargeStatus(trend[0])}
            </span>
            <span className="num font-semibold">{money(trend[0].amount_minor, currency)}</span>
            {trend[0].change && <span className="num basis-full text-xs">{changeText(trend[0].change, currency)}</span>}
          </div>
        ) : (
          <>
            <div className="relative">
              {activeCharge && activeChargeIdx != null && (
                <ChartFloatingTooltip
                  x={barPadL + activeChargeIdx * slotW + slotW / 2}
                  y={barYAt(activeCharge.amount_minor)}
                  containerWidth={chartW}
                  containerHeight={barH}
                  placement="top"
                  estimatedWidth={206}
                  estimatedHeight={92}
                  data-testid="sub-charge-trend-tooltip"
                >
                  <ChartTooltipCard
                    title={activeCharge.date}
                    value={money(activeCharge.amount_minor, currency)}
                    subtitle={chargeStatus(activeCharge)}
                  >
                    {activeCharge.change && (
                      <ChartTooltipRow
                        label={activeCharge.change.to_minor > activeCharge.change.from_minor ? "涨价" : "降价"}
                        value={`${money(activeCharge.change.from_minor, currency)} → ${money(activeCharge.change.to_minor, currency)}`}
                        color={
                          activeCharge.change.to_minor > activeCharge.change.from_minor
                            ? theme.negativeSafe
                            : theme.positiveSafe
                        }
                        swatch="dot"
                      />
                    )}
                  </ChartTooltipCard>
                </ChartFloatingTooltip>
              )}

              <svg
                role="img"
                aria-label="扣费金额趋势，按扣费顺序"
                viewBox={`0 0 ${chartW} ${barH}`}
                className="block h-auto w-full overflow-visible"
                onMouseLeave={() => setActiveChargeIdx(null)}
              >
                {barScale.ticks.map((tickVal, idx) => {
                  const y = barYAt(tickVal);
                  return (
                    <g key={idx}>
                      <line
                        x1={barPadL}
                        x2={chartW - barPadR}
                        y1={Number(y.toFixed(1))}
                        y2={Number(y.toFixed(1))}
                        stroke={theme.grid}
                      />
                      <text
                        x={barPadL - 6}
                        y={Number((y + 3.5).toFixed(1))}
                        textAnchor="end"
                        fill={theme.muted}
                        fontSize={11}
                        className="num"
                      >
                        {tickMoney(Math.round(tickVal))}
                      </text>
                    </g>
                  );
                })}

                {trend.map((point, idx) => {
                  const slotX = barPadL + idx * slotW;
                  const x = slotX + (slotW - barW) / 2;
                  const y = barYAt(point.amount_minor);
                  const h = Math.max(2, barPadT + barPlotH - y);
                  const isActive = activeChargeIdx === idx;
                  const isDimmed = activeChargeIdx != null && !isActive;
                  const up = point.change ? point.change.to_minor > point.change.from_minor : false;

                  return (
                    <g
                      key={point.entry_id}
                      className="cursor-pointer"
                      opacity={isDimmed ? 0.45 : 1}
                      onMouseEnter={() => setActiveChargeIdx(idx)}
                    >
                      <rect
                        x={Number(slotX.toFixed(1))}
                        y={barPadT}
                        width={Number(slotW.toFixed(1))}
                        height={barPlotH}
                        fill={isActive ? "var(--muted)" : "transparent"}
                        fillOpacity={isActive ? 0.45 : 0}
                      />
                      {point.status === "confirmed" ?
                        <PaperBar x={x} y={y} width={barW} height={h} fill={theme.series1Safe} /> :
                        <rect x={x} y={y} width={barW} height={h} rx={2} fill="transparent"
                          stroke={theme.warningSafe} strokeDasharray="3 2" strokeWidth={1.5} />}
                      {hasChange && point.change && (
                        <path
                          data-price-change={up ? "up" : "down"}
                          aria-hidden="true"
                          transform={`translate(${Number((x + barW / 2).toFixed(1))} ${Number((y - 8).toFixed(1))})`}
                          d={up ? "M0 -4 L4 3 H-4 Z" : "M-4 -3 H4 L0 4 Z"}
                          fill={up ? theme.negativeSafe : theme.positiveSafe}
                        />
                      )}
                      {(idx % barStep === 0 || idx === trend.length - 1) && (
                        <text
                          x={Number((x + barW / 2).toFixed(1))}
                          y={barH - 6}
                          textAnchor="middle"
                          fill={theme.muted}
                          fontSize={11}
                          className="num"
                        >
                          {mmdd(point.date)}
                        </text>
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>

            <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground" aria-label="扣费图例">
              <li className="flex items-center gap-1.5">
                <span className="size-2.5 rounded-xs" style={{ background: theme.series1Safe }} aria-hidden="true" />
                已确认
              </li>
              <li className="flex items-center gap-1.5">
                <span className="size-2.5 rounded-xs border-[1.5px]" style={{ borderColor: theme.warningSafe }} aria-hidden="true" />
                待确认
              </li>
              {trend.some(({ change }) => change && change.to_minor > change.from_minor) && (
                <li className="flex items-center gap-1">
                  <span className="text-negative" aria-hidden="true">▲</span>涨价
                </li>
              )}
              {trend.some(({ change }) => change && change.to_minor < change.from_minor) && (
                <li className="flex items-center gap-1">
                  <span className="text-positive" aria-hidden="true">▼</span>降价
                </li>
              )}
            </ul>
            <p className="mt-1.5 text-xs text-muted-foreground">按扣费顺序排列，无记录日期不补值。</p>
          </>
        )}
      </figure>

      <figure className="min-w-0 rounded-lg border border-border p-3">
        <figcaption className="mb-2">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h3 className="text-sm font-semibold">累计支出</h3>
            {firstConfirmed && (
              <span className="num text-xl leading-none font-semibold tracking-tight">
                {money(confirmedTotal, currency)}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {chargeLabel} · 已确认 {confirmedCount} 笔 · 待确认不计入
          </p>
          {firstConfirmed && (
            <p className="num mt-0.5 text-xs text-muted-foreground">
              {firstConfirmed}
              {firstConfirmed !== lastConfirmed && ` 至 ${lastConfirmed}`} · {unit}
            </p>
          )}
        </figcaption>
        {!firstConfirmed ? (
          <ChartEmptyState reason="还没有已确认扣费" />
        ) : elapsed.length > 1 ? (
          <div className="relative">
            {activeCum && (
              <ChartFloatingTooltip
                x={cumXAt(activeCum.day)}
                y={cumYAt(activeCum.total_minor)}
                containerWidth={chartW}
                containerHeight={cumH}
                placement="auto"
                estimatedWidth={196}
                estimatedHeight={72}
                data-testid="sub-charge-cum-tooltip"
              >
                <ChartTooltipCard
                  title={`截至 ${activeCum.date}`}
                  value={money(activeCum.total_minor, currency)}
                  subtitle="累计已确认支出"
                />
              </ChartFloatingTooltip>
            )}

            <svg
              role="img"
              aria-label="累计已确认扣费，按实际日期"
              viewBox={`0 0 ${chartW} ${cumH}`}
              className="block h-auto w-full overflow-visible"
              onMouseLeave={() => setActiveCumIdx(null)}
            >
              {cumScale.ticks.map((tickVal, idx) => {
                const y = cumYAt(tickVal);
                return (
                  <g key={idx}>
                    <line
                      x1={cumPadL}
                      x2={chartW - cumPadR}
                      y1={Number(y.toFixed(1))}
                      y2={Number(y.toFixed(1))}
                      stroke={theme.grid}
                    />
                    <text
                      x={cumPadL - 6}
                      y={Number((y + 3.5).toFixed(1))}
                      textAnchor="end"
                      fill={theme.muted}
                      fontSize={11}
                      className="num"
                    >
                      {tickMoney(Math.round(tickVal))}
                    </text>
                  </g>
                );
              })}

              {activeCumIdx != null && elapsed[activeCumIdx] && <ReadingRule
                x={cumXAt(elapsed[activeCumIdx].day)} top={cumPadT} bottom={cumPadT + cumPlotH} />}
              <path
                d={stepPath}
                filter="url(#ys-handdrawn-ink)"
                fill="none"
                stroke={theme.accentSafe}
                strokeWidth={2}
                strokeLinejoin="round"
              />

              {elapsed.map((pt, idx) => {
                const x = cumXAt(pt.day);
                const y = cumYAt(pt.total_minor);
                const prevX = idx > 0 ? (cumXAt(elapsed[idx - 1]!.day) + x) / 2 : cumPadL;
                const nextX = idx < elapsed.length - 1 ? (x + cumXAt(elapsed[idx + 1]!.day)) / 2 : chartW - cumPadR;
                const isFirstOrLast = idx === 0 || idx === elapsed.length - 1;
                const dateText = (elapsed.at(-1)?.day ?? 0) >= 365 ? addDays(firstConfirmed, pt.day).slice(2) : mmdd(pt.date);
                const isHovered = activeCumIdx === idx;

                return (
                  <g
                    key={`${pt.date}-${idx}`}
                    className="cursor-pointer"
                    onMouseEnter={() => setActiveCumIdx(idx)}
                  >
                    <rect
                      x={Number(prevX.toFixed(1))}
                      y={cumPadT}
                      width={Number(Math.max(8, nextX - prevX).toFixed(1))}
                      height={cumPlotH}
                      fill="transparent"
                    />
                    {(elapsed.length <= 12 || isHovered) && (
                      <circle
                        cx={Number(x.toFixed(1))}
                        cy={Number(y.toFixed(1))}
                        r={isHovered ? 4 : 2.5}
                        fill={theme.accentSafe}
                      />
                    )}
                    {isFirstOrLast && (
                      <text
                        x={Number(x.toFixed(1))}
                        y={cumH - 6}
                        textAnchor={idx === 0 ? "start" : "end"}
                        fill={theme.muted}
                        fontSize={11}
                        className="num"
                      >
                        {dateText}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>
        ) : null}
      </figure>
    </div>
  );
}
