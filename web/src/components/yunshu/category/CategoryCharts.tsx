/**
 * Category analytics charts: the stable public entry point.
 *
 * Implementations live in ./charts/, one focused module per family:
 * - structure / distribution: StructureChart (bars · delta · treemap · donut views), ParetoChart
 * - trend / matrix: TrendChart (stacked · share · compare) + TrendMatrixView
 * - comparison / heatmap: WeekdayHeatmap (+ WeekdayCellDrillList), QuadrantScatter
 * - shared: primitives.tsx (heat ramp, tooltip card, tone maps) and chart-math.ts (pure, tested)
 *
 * Consumers import from here or from the category barrel; the symbols and props below are the
 * contract and do not change when the internals move.
 */
export { CategoryStructureChart, type StructureViewMode } from "./charts/StructureChart";
export { CategoryParetoChart } from "./charts/ParetoChart";
export { CategoryMonthlyTrendChart, type TrendViewMode } from "./charts/TrendChart";
export { CategoryWeekdayHeatmap, WeekdayCellDrillList } from "./charts/WeekdayHeatmap";
export { CategoryQuadrantScatter } from "./charts/QuadrantScatter";
