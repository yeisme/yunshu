import { useMemo } from "react";
import type { EChartsCoreOption } from "echarts/core";
import type { EntryRow } from "@/mygo";
import { buildCashFlowSankey, type SankeyNodeItem } from "@/lib/cashflow-sankey";
import { money } from "@/lib/format";
import { EChart } from "./EChart";
import {
  ChartEmptyState,
  ChartUnitBar,
  useAccessibleChartTheme,
  useChartDrilldown,
  useContainerWidth,
  useInsideButton,
  type ChartDrilldownPayload,
} from "./shared";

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
  const [wrapRef] = useContainerWidth<HTMLDivElement>();
  const insideButton = useInsideButton(wrapRef);

  const model = useMemo(() => buildCashFlowSankey(entries, { topN: 8 }), [entries]);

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

  const option = useMemo<EChartsCoreOption>(() => {
    const layerColor = (layer: SankeyNodeItem["layer"]) => {
      if (layer === "income") return t.positiveSafe;
      if (layer === "account") return t.accentSafe;
      if (layer === "reserve") return t.neutralSafe;
      return t.series1Safe;
    };
    return {
      tooltip: {
        trigger: "item",
        backgroundColor: t.surface,
        borderColor: t.grid,
        textStyle: { color: t.fg, fontSize: 12 },
        extraCssText: "border-radius:8px;border-width:1px",
        formatter: (params: { dataType?: string; data?: { name?: string; value?: number; source?: string; target?: string } }) => {
          const valMinor = Math.round((params.data?.value ?? 0) * 100);
          if (params.dataType === "edge" && params.data?.source && params.data?.target) {
            return `${params.data.source} → ${params.data.target}<br/><b>${money(valMinor)}</b>`;
          }
          return `${params.data?.name ?? ""}<br/><b>${money(valMinor)}</b>`;
        },
      },
      series: [
        {
          type: "sankey",
          left: 8,
          right: 120,
          top: 12,
          bottom: 12,
          nodeWidth: 12,
          nodeGap: 10,
          draggable: false,
          emphasis: { focus: "adjacency" },
          lineStyle: { color: "source", curveness: 0.45, opacity: t.dark ? 0.32 : 0.25 },
          label: { color: t.fg, fontSize: 11 },
          data: model.nodes.map((n) => ({
            name: n.name,
            value: Math.round(n.valueMinor) / 100,
            itemStyle: { color: layerColor(n.layer), borderColor: t.surface, borderWidth: 1 },
          })),
          links: model.links.map((l) => ({
            source: l.source,
            target: l.target,
            value: Math.round(l.valueMinor) / 100,
          })),
        },
      ],
    };
  }, [model, t]);

  if (model.mode === "empty" || model.links.length === 0) {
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
      <EChart
        option={option}
        height={height}
        ariaLabel="资金流向桑基图，点击节点查看流入与流出构成"
        onChartClick={(params) => {
          const p = params as { dataType?: string; data?: { name?: string } };
          if (p?.dataType !== "node" || !p.data?.name) return;
          const idx = model.nodes.findIndex((n) => n.name === p.data?.name);
          if (idx >= 0) {
            const node = model.nodes[idx]!;
            if (node.categoryId && onSelectCategoryId && node.layer === "expense") {
              onSelectCategoryId(node.categoryId);
              return;
            }
            drill.triggerAt(idx);
          }
        }}
      />
      {drill.sheetElement}
    </div>
  );
}
