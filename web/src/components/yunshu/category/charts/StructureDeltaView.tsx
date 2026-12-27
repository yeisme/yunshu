import { useRef, useState } from "react";
import type { CategoryAnalyticsSuite } from "@/lib/derive/category-analytics";
import { CategoryIconBadge } from "@/components/yunshu/CategoryIconBadge";
import { currencyUnit, money, moneyCompact, percent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ChartEmptyState, ChartTooltipRow, ChartUnitBar } from "@/components/yunshu/charts/shared";
import { deltaTone } from "./chart-math";
import { CategoryFloatingTooltip, DELTA_FILL, DELTA_TEXT_CLASS } from "./primitives";

/** 模式 D：同期增减归因（居中零轴发散条形图） */
export function StructureDeltaView({
  suite,
  selectedCategoryId,
  onSelectCategory,
}: {
  suite: CategoryAnalyticsSuite;
  selectedCategoryId?: string | null;
  onSelectCategory: (categoryId: string) => void;
}) {
  const { comparable, netDeltaMinor, totalIncreaseMinor, totalDecreaseMinor, items } = suite.deltaBreakdown;
  const wrapRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<{
    item: (typeof items)[number];
    x: number;
    y: number;
    offsetY: number;
    containerWidth: number;
    containerHeight: number;
  } | null>(null);

  const activateDeltaTooltip = (el: HTMLElement, item: (typeof items)[number], clientX?: number) => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const wrapRect = wrap.getBoundingClientRect();
    const rowRect = el.getBoundingClientRect();
    const anchorX =
      clientX != null && Number.isFinite(clientX)
        ? Math.min(wrapRect.width - 12, Math.max(12, clientX - wrapRect.left))
        : rowRect.left - wrapRect.left + rowRect.width * 0.55;
    setHovered({
      item,
      x: anchorX,
      y: rowRect.top - wrapRect.top + rowRect.height / 2,
      offsetY: Math.round(rowRect.height / 2) + 6,
      containerWidth: wrapRect.width || 560,
      containerHeight: wrapRect.height || 260,
    });
  };

  if (!comparable) {
    return (
      <ChartEmptyState
        variant="unavailable"
        reason="上期来源未完全覆盖，无法计算增减归因"
        detail="切换到「本月」「近 3 月」或「近 6 月」等具备同期可比来源的区间，即可查看各分类增量与减量拆解。"
      />
    );
  }
  if (items.length === 0) {
    return <ChartEmptyState variant="zero" reason="本期与上期各分类金额完全持平" detail="区间内没有发生正负差额变动。" />;
  }

  const maxAbsDelta = Math.max(100, ...items.map((d) => Math.abs(d.deltaMinor)));
  const netTone = deltaTone(netDeltaMinor, suite.direction);
  const summary = [
    {
      key: "net",
      label: "区间净变动",
      text: netDeltaMinor != null ? money(netDeltaMinor, suite.currency, { sign: true }) : "—",
      // 净变动恰好为 0 是确定的事实，用正文色；未知才灰显
      cls: netDeltaMinor === 0 ? "text-foreground" : DELTA_TEXT_CLASS[netTone],
    },
    {
      key: "up",
      label: "增项合计",
      text: `+${money(totalIncreaseMinor, suite.currency)}`,
      cls: DELTA_TEXT_CLASS[deltaTone(1, suite.direction)],
    },
    {
      key: "down",
      label: "降项合计",
      text: totalDecreaseMinor < 0 ? `−${money(Math.abs(totalDecreaseMinor), suite.currency)}` : "—",
      cls: DELTA_TEXT_CLASS[deltaTone(-1, suite.direction)],
    },
  ];

  return (
    <div ref={wrapRef} className="relative flex flex-col gap-3" data-testid="category-delta-view">
      {/* 净变动三栏摘要条 */}
      <div className="grid grid-cols-3 divide-x divide-border rounded-lg border border-border bg-muted/20">
        {summary.map((cell) => (
          <div key={cell.key} className="flex flex-col gap-0.5 px-3 py-2">
            <span className="text-2xs text-muted-foreground">{cell.label}</span>
            <span className={cn("num text-sm font-semibold max-md:whitespace-nowrap", cell.cls)}>{cell.text}</span>
          </div>
        ))}
      </div>

      <ChartUnitBar
        unit={currencyUnit(suite.currency) + "（较上期差额）"}
        right={
          <span>
            对比上期 {suite.prevFrom?.slice(0, 7)} 至 {suite.prevTo?.slice(0, 7)} · 按变动幅度降序
          </span>
        }
      />

      <ul className="flex flex-col divide-y divide-border/70" aria-label="分类较上期增减归因" onMouseLeave={() => setHovered(null)}>
        {items.slice(0, 10).map((item) => {
          const isUp = item.deltaMinor > 0;
          const pct = Math.max(4, Math.min(100, (Math.abs(item.deltaMinor) / maxAbsDelta) * 100));
          const tone = deltaTone(item.deltaMinor, suite.direction);
          const fillToken = DELTA_FILL[tone];
          const barStyle = { width: `${pct}%`, backgroundColor: fillToken };
          const isSelected = selectedCategoryId != null && selectedCategoryId === item.categoryId;

          return (
            <li key={item.categoryId}>
              <button
                type="button"
                data-selected={isSelected ? "true" : undefined}
                aria-current={isSelected ? "true" : undefined}
                onMouseEnter={(e) => activateDeltaTooltip(e.currentTarget, item, e.clientX)}
                onMouseLeave={() => setHovered((cur) => (cur?.item.categoryId === item.categoryId ? null : cur))}
                onFocus={(e) => activateDeltaTooltip(e.currentTarget, item)}
                onBlur={() => setHovered((cur) => (cur?.item.categoryId === item.categoryId ? null : cur))}
                onClick={() => onSelectCategory(item.categoryId)}
                className={cn(
                  "grid min-h-11 w-full grid-cols-[minmax(0,6.5rem)_1fr_auto] items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:grid-cols-[minmax(0,1fr)_auto] max-md:gap-y-1.5 max-md:py-2.5",
                  isSelected && "ys-selected-row",
                )}
                aria-label={`${item.name}，较上期${isUp ? "增加" : "减少"} ${money(Math.abs(item.deltaMinor), suite.currency)}，点击查看分类分析`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <CategoryIconBadge categoryId={item.categoryId} iconKey={item.iconKey} size="sm" />
                  <span className={cn("truncate text-sm font-medium", isSelected ? "text-primary font-semibold" : "text-foreground")}>{item.name}</span>
                </span>

                {/* 居中零轴左右发散条（窄屏：order-3 + 跨两列 = 第二行整宽，上期/本期标签不再被挤成两行） */}
                <span className="flex flex-col gap-1 max-md:order-3 max-md:col-span-2">
                  <span className="grid h-2.5 w-full grid-cols-2 items-center" aria-hidden="true">
                    <span className="flex h-full justify-end border-r border-border pr-0.5">
                      {!isUp && <span className="block h-full rounded-l-full" style={barStyle} />}
                    </span>
                    <span className="flex h-full justify-start pl-0.5">
                      {isUp && <span className="block h-full rounded-r-full" style={barStyle} />}
                    </span>
                  </span>
                  <span className="num flex items-center justify-between text-2xs text-muted-foreground">
                    <span>上期 {moneyCompact(item.prevMinor, suite.currency)}</span>
                    <span>本期 {moneyCompact(item.currentMinor, suite.currency)}</span>
                  </span>
                </span>

                <span className="flex min-w-24 flex-col items-end max-md:order-2">
                  <span className={cn("num text-sm font-medium", DELTA_TEXT_CLASS[tone])}>
                    {isUp ? "+" : "−"}
                    {money(Math.abs(item.deltaMinor), suite.currency)}
                  </span>
                  <span className="num text-2xs text-muted-foreground">
                    {item.deltaRatio != null ? percent(item.deltaRatio, 1, true) : "新增发生"}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {hovered && (
        (() => {
          const isUp = hovered.item.deltaMinor > 0;
          const tone = deltaTone(hovered.item.deltaMinor, suite.direction);
          return (
            <CategoryFloatingTooltip
              x={hovered.x}
              y={hovered.y}
              containerWidth={hovered.containerWidth}
              containerHeight={hovered.containerHeight}
              offsetX={14}
              offsetY={hovered.offsetY}
              estimatedHeight={108}
              categoryId={hovered.item.categoryId}
              iconKey={hovered.item.iconKey}
              title={hovered.item.name}
              value={`${isUp ? "+" : "−"}${money(Math.abs(hovered.item.deltaMinor), suite.currency)}`}
              valueClassName={DELTA_TEXT_CLASS[tone]}
              testId="structure-delta-floating-tooltip"
            >
              <ChartTooltipRow label="上期" value={money(hovered.item.prevMinor, suite.currency)} />
              <ChartTooltipRow label="本期" value={money(hovered.item.currentMinor, suite.currency)} />
              {hovered.item.deltaRatio != null && (
                <ChartTooltipRow
                  label="变动幅度"
                  value={percent(hovered.item.deltaRatio, 1, true)}
                  valueClassName={DELTA_TEXT_CLASS[tone]}
                />
              )}
            </CategoryFloatingTooltip>
          );
        })()
      )}
    </div>
  );
}
