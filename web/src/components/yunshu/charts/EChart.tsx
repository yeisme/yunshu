import { useEffect, useRef, type KeyboardEventHandler } from "react";
import * as echarts from "echarts/core";
import { CalendarComponent, TooltipComponent, VisualMapComponent } from "echarts/components";
import { GaugeChart, HeatmapChart, TreemapChart } from "echarts/charts";
import { SVGRenderer } from "echarts/renderers";
import type { EChartsCoreOption } from "echarts/core";
import { cn } from "@/lib/utils";

// 按需注册：只打包用到的三种图，渲染器用 SVG（清晰、跟主题色走）。
echarts.use([CalendarComponent, TooltipComponent, VisualMapComponent, GaugeChart, HeatmapChart, TreemapChart, SVGRenderer]);

/** ECharts 的 React 外壳：跟容器尺寸走（ResizeObserver），option 变就 setOption，卸载时 dispose。 */
export function EChart({
  option,
  height,
  ariaLabel,
  onChartClick,
  onKeyDown,
  focusable = false,
}: {
  option: EChartsCoreOption;
  height: number;
  ariaLabel: string;
  onChartClick?: (params: unknown) => void;
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  focusable?: boolean;
}) {
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);
  const clickRef = useRef(onChartClick);
  clickRef.current = onChartClick;

  useEffect(() => {
    if (!el.current) return;
    const c = echarts.init(el.current, undefined, { renderer: "svg" });
    chart.current = c;
    c.on("click", (params) => clickRef.current?.(params));
    const ro = new ResizeObserver(() => c.resize());
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      c.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    chart.current?.setOption(option, { notMerge: true });
  }, [option]);

  return (
    <div
      ref={el}
      style={{ height }}
      className={cn(
        "w-full rounded-md",
        focusable && "cursor-pointer focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
      )}
      role={focusable ? "button" : "img"}
      tabIndex={focusable ? 0 : undefined}
      onKeyDown={onKeyDown}
      aria-label={ariaLabel}
    />
  );
}
