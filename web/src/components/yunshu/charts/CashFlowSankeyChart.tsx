import { useMemo, useState } from "react";
import type { EntryRow } from "@/mygo";
import { buildCashFlowSankey, type SankeyNodeItem } from "@/lib/cashflow-sankey";
import { money } from "@/lib/format";
import {
  ChartEmptyState,
  ChartFloatingTooltip,
  ChartTooltipCard,
  ChartTooltipRow,
  ChartUnitBar,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  type ChartDrilldownPayload,
} from "./shared";

interface PositionedNode {
  readonly node: SankeyNodeItem;
  readonly index: number;
  readonly col: number;
  readonly x: number;
  readonly y: number;
  readonly h: number;
}

interface PositionedLink {
  readonly source: PositionedNode;
  readonly target: PositionedNode;
  readonly valueMinor: number;
  readonly sy: number;
  readonly ty: number;
  readonly thickness: number;
}

/** 纯原生 SVG 资金流向桑基图（收入 → 账户 → 支出分类，三次贝塞尔流带 + 邻接高亮 + 下钻）。 */
export function CashFlowSankeyChart({
  entries,
  height = 290,
  unit = "元",
  onSelectCategoryId,
}: {
  entries: readonly EntryRow[];
  height?: number;
  unit?: string;
  onSelectCategoryId?: (categoryId: string) => void;
}) {
  const t = useAccessibleChartTheme();
  const [wrapRef, measuredW] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);
  const [hoverNodeName, setHoverNodeName] = useState<string | null>(null);
  const [hoverEdgeKey, setHoverEdgeKey] = useState<string | null>(null);

  const model = useMemo(() => buildCashFlowSankey(entries, { topN: 8 }), [entries]);
  const width = measuredW > 120 ? measuredW : 640;

  const buildPayload = (node: SankeyNodeItem): ChartDrilldownPayload<SankeyNodeItem> => {
    const incoming = model.links
      .filter((l) => l.target === node.name)
      .sort((a, b) => b.valueMinor - a.valueMinor)
      .slice(0, 8);
    const outgoing = model.links
      .filter((l) => l.source === node.name)
      .sort((a, b) => b.valueMinor - a.valueMinor)
      .slice(0, 8);
    return {
      chartId: "cashflow-sankey",
      title: `资金流向 · ${node.name}`,
      time: model.mode === "income_to_expense" ? "收入 → 账户 → 支出" : "账户 → 支出分类（无收入对比）",
      value: money(node.valueMinor),
      rawValue: node.valueMinor,
      unit,
      source: "Ledger.Entries · 已确认流向",
      status: "observed",
      statusLabel:
        node.layer === "income"
          ? "收入来源"
          : node.layer === "account"
            ? "资金账户"
            : node.layer === "reserve"
              ? "资金净差额平衡项"
              : "支出分类",
      note: `共汇总 ${model.entryCount} 笔已确认账目`,
      breakdown: [
        ...incoming.map((l) => ({
          label: `流入 ← ${l.source}`,
          value: money(l.valueMinor),
          tone: "positive" as const,
        })),
        ...outgoing.map((l) => ({
          label: `流出 → ${l.target}`,
          value: money(l.valueMinor),
          tone: "default" as const,
        })),
      ],
      formula: "cashflow-sankey-v1",
      raw: node,
    };
  };

  const drill = useChartDrilldown<SankeyNodeItem>(model.nodes.length, {
    buildPayload: (idx) => {
      const node = model.nodes[idx];
      return node ? buildPayload(node) : null;
    },
    insideButton,
    ariaLabel: "资金流向桑基图",
  });

  const layout = useMemo(() => {
    if (model.mode === "empty" || model.links.length === 0) return null;

    const nodeWidth = 12;
    const nodeGap = 10;
    const padTop = 12;
    const padBottom = 12;
    const padLeft = 8;
    const labelReserveRight = Math.min(136, Math.round(width * 0.24));
    const innerH = Math.max(80, height - padTop - padBottom);
    const hasIncomeCol = model.nodes.some((n) => n.layer === "income");

    const colOf = (layer: SankeyNodeItem["layer"]): number => {
      if (!hasIncomeCol) {
        return layer === "account" ? 0 : 1;
      }
      if (layer === "income") return 0;
      if (layer === "account") return 1;
      return 2;
    };

    const colCount = hasIncomeCol ? 3 : 2;
    const colSpanW = Math.max(120, width - padLeft - labelReserveRight - nodeWidth);
    const colX = (col: number) =>
      colCount <= 1 ? padLeft : padLeft + (col / (colCount - 1)) * colSpanW;

    const columns: { node: SankeyNodeItem; index: number }[][] = Array.from(
      { length: colCount },
      () => [],
    );
    model.nodes.forEach((node, index) => {
      columns[colOf(node.layer)]!.push({ node, index });
    });

    const nodeMap = new Map<string, PositionedNode>();
    const positionedNodes: PositionedNode[] = [];

    columns.forEach((colItems, col) => {
      const totalVal = colItems.reduce((s, it) => s + Math.max(1, it.node.valueMinor), 0);
      const availH = Math.max(24, innerH - Math.max(0, colItems.length - 1) * nodeGap);
      let cursorY = padTop;
      const x = colX(col);

      colItems.forEach(({ node, index }) => {
        const rawH = totalVal > 0 ? (Math.max(1, node.valueMinor) / totalVal) * availH : availH;
        const h = Math.max(6, rawH);
        const pos: PositionedNode = { node, index, col, x, y: cursorY, h };
        positionedNodes.push(pos);
        nodeMap.set(node.name, pos);
        cursorY += h + nodeGap;
      });
    });

    const outOffset = new Map<string, number>();
    const inOffset = new Map<string, number>();
    const links: PositionedLink[] = [];

    for (const l of model.links) {
      const src = nodeMap.get(l.source);
      const dst = nodeMap.get(l.target);
      if (!src || !dst || l.valueMinor <= 0) continue;
      const srcFrac = Math.min(1, l.valueMinor / Math.max(1, src.node.valueMinor));
      const dstFrac = Math.min(1, l.valueMinor / Math.max(1, dst.node.valueMinor));
      const srcH = Math.max(2, srcFrac * src.h);
      const dstH = Math.max(2, dstFrac * dst.h);
      const thickness = Math.max(2, Math.min(srcH, dstH));

      const sUsed = outOffset.get(src.node.name) ?? 0;
      const tUsed = inOffset.get(dst.node.name) ?? 0;
      const sy = src.y + Math.min(src.h - thickness / 2, sUsed + thickness / 2);
      const ty = dst.y + Math.min(dst.h - thickness / 2, tUsed + thickness / 2);
      outOffset.set(src.node.name, sUsed + thickness);
      inOffset.set(dst.node.name, tUsed + thickness);

      links.push({ source: src, target: dst, valueMinor: l.valueMinor, sy, ty, thickness });
    }

    return { nodes: positionedNodes, links, nodeWidth, colCount };
  }, [model, width, height]);

  if (!layout || model.mode === "empty" || model.links.length === 0) {
    return (
      <div ref={wrapRef}>
        <ChartEmptyState
          variant="zero"
          reason="本区间暂无已确认资金流向"
          detail="导入并确认收入或支出账目后，这里会展示「来源 → 账户 → 消费去向」流向图。"
        />
      </div>
    );
  }

  const layerColor = (layer: SankeyNodeItem["layer"]) => {
    if (layer === "income") return t.positiveSafe;
    if (layer === "account") return t.accentSafe;
    if (layer === "reserve") return t.neutralSafe;
    return t.series1Safe;
  };

  const hoveredPosNode = hoverNodeName ? layout.nodes.find((n) => n.node.name === hoverNodeName) ?? null : null;
  const hoveredEdge = hoverEdgeKey
    ? layout.links.find((l) => `${l.source.node.name}->${l.target.node.name}` === hoverEdgeKey) ?? null
    : null;

  const activateNode = (pos: PositionedNode) => {
    if (pos.node.categoryId && onSelectCategoryId && pos.node.layer === "expense") {
      onSelectCategoryId(pos.node.categoryId);
      return;
    }
    drill.triggerAt(pos.index);
  };

  return (
    <div ref={wrapRef} className="flex flex-col gap-2" data-testid="cashflow-sankey-chart">
      <ChartUnitBar
        unit={unit}
        right={
          <span className="text-[11px] text-muted-foreground">
            {model.mode === "income_to_expense"
              ? `已确认流向 · 收入 ${money(model.totalIncomeMinor)} / 支出 ${money(model.totalExpenseMinor)}`
              : "本区间无已确认收入记录，仅展示「账户 → 支出分类」"}
          </span>
        }
      />

      <div className="relative">
        {hoveredEdge ? (
          <ChartFloatingTooltip
            x={(hoveredEdge.source.x + layout.nodeWidth + hoveredEdge.target.x) / 2}
            y={(hoveredEdge.sy + hoveredEdge.ty) / 2}
            containerWidth={width}
            containerHeight={height}
            placement="auto"
            estimatedWidth={228}
            estimatedHeight={72}
            data-testid="sankey-floating-tooltip"
          >
            <ChartTooltipCard
              title={`${hoveredEdge.source.node.name} → ${hoveredEdge.target.node.name}`}
              value={money(hoveredEdge.valueMinor)}
            />
          </ChartFloatingTooltip>
        ) : hoveredPosNode ? (
          <ChartFloatingTooltip
            x={hoveredPosNode.x + layout.nodeWidth / 2}
            y={hoveredPosNode.y + hoveredPosNode.h / 2}
            containerWidth={width}
            containerHeight={height}
            placement="auto"
            estimatedWidth={224}
            estimatedHeight={104}
            data-testid="sankey-floating-tooltip"
          >
            <ChartTooltipCard
              title={hoveredPosNode.node.name}
              value={money(hoveredPosNode.node.valueMinor)}
              subtitle={hoveredPosNode.node.layer === "expense" ? "点击查看分类深度分析" : "点击查看流入流出明细"}
            >
              <ChartTooltipRow
                label="层级"
                color={layerColor(hoveredPosNode.node.layer)}
                swatch="dot"
                value={
                  hoveredPosNode.node.layer === "income"
                    ? "收入来源"
                    : hoveredPosNode.node.layer === "account"
                      ? "资金账户"
                      : hoveredPosNode.node.layer === "reserve"
                        ? "净差额平衡"
                        : "支出分类"
                }
              />
            </ChartTooltipCard>
          </ChartFloatingTooltip>
        ) : null}

        <svg
          role="img"
          aria-label="资金流向桑基图，点击节点查看流入与流出构成"
          viewBox={`0 0 ${width} ${height}`}
          className="block h-auto w-full overflow-visible"
          onMouseLeave={() => {
            setHoverNodeName(null);
            setHoverEdgeKey(null);
          }}
        >
        {/* 贝塞尔资金流带 */}
        {layout.links.map((link) => {
          const key = `${link.source.node.name}->${link.target.node.name}`;
          const x0 = link.source.x + layout.nodeWidth;
          const x1 = link.target.x;
          const midX = (x0 + x1) / 2;
          const d = `M ${x0.toFixed(1)} ${link.sy.toFixed(1)} C ${midX.toFixed(1)} ${link.sy.toFixed(1)}, ${midX.toFixed(1)} ${link.ty.toFixed(1)}, ${x1.toFixed(1)} ${link.ty.toFixed(1)}`;
          const isAdjacent =
            hoverNodeName != null &&
            (link.source.node.name === hoverNodeName || link.target.node.name === hoverNodeName);
          const isFocused = hoverEdgeKey === key || isAdjacent;
          const isDimmed = (hoverNodeName != null || hoverEdgeKey != null) && !isFocused;

          return (
            <path
              key={key}
              d={d}
              fill="none"
              stroke={layerColor(link.source.node.layer)}
              strokeWidth={Number(link.thickness.toFixed(1))}
              strokeOpacity={isFocused ? (t.dark ? 0.52 : 0.44) : isDimmed ? 0.08 : t.dark ? 0.28 : 0.22}
              className="cursor-pointer transition-[stroke-opacity] duration-150"
              onMouseEnter={() => {
                setHoverNodeName(null);
                setHoverEdgeKey(key);
              }}
              onClick={() => activateNode(link.target)}
            />
          );
        })}

        {/* 节点矩形与标签 */}
        {layout.nodes.map((pos) => {
          const fill = layerColor(pos.node.layer);
          const isLastCol = pos.col === layout.colCount - 1;
          const labelX = isLastCol ? pos.x + layout.nodeWidth + 8 : pos.x + layout.nodeWidth + 6;
          const isDimmed = hoverNodeName != null && hoverNodeName !== pos.node.name;

          return (
            <g
              key={pos.node.name}
              className="cursor-pointer"
              opacity={isDimmed ? 0.48 : 1}
              onMouseEnter={() => {
                setHoverEdgeKey(null);
                setHoverNodeName(pos.node.name);
              }}
              onClick={() => activateNode(pos)}
            >
              <rect
                x={Number(pos.x.toFixed(1))}
                y={Number(pos.y.toFixed(1))}
                width={layout.nodeWidth}
                height={Number(pos.h.toFixed(1))}
                rx={3}
                fill={fill}
                stroke={t.surface}
                strokeWidth={1}
              />
              <text
                x={Number(labelX.toFixed(1))}
                y={Number((pos.y + pos.h / 2 + 4).toFixed(1))}
                textAnchor="start"
                fill={t.fg}
                fontSize={11}
                fontWeight={500}
              >
                {pos.node.name.length > 10 ? `${pos.node.name.slice(0, 9)}…` : pos.node.name}
              </text>
            </g>
          );
        })}
        </svg>
      </div>
      {drill.sheetElement}
    </div>
  );
}
