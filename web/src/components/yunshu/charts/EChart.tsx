import { useEffect, useRef, type KeyboardEventHandler } from "react";
import * as echarts from "echarts/core";
import { CalendarComponent, TooltipComponent, VisualMapComponent } from "echarts/components";
import { GaugeChart, HeatmapChart, SankeyChart, TreemapChart } from "echarts/charts";
import { SVGRenderer } from "echarts/renderers";
import type { EChartsCoreOption } from "echarts/core";
import { cn } from "@/lib/utils";

// 按需注册：打包热力、矩形树、仪表、桑基图，渲染器用 SVG（清晰、跟主题色走）。
echarts.use([CalendarComponent, TooltipComponent, VisualMapComponent, GaugeChart, HeatmapChart, SankeyChart, TreemapChart, SVGRenderer]);

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** ECharts 的 React 外壳：跟容器尺寸走（ResizeObserver），option 变就 setOption，卸载时 dispose。 */
export function EChart({
  option,
  height,
  ariaLabel,
  onChartClick,
  onHover,
  onMouseOut,
  onKeyDown,
  focusable = false,
}: {
  option: EChartsCoreOption;
  height: number;
  ariaLabel: string;
  onChartClick?: (params: unknown) => void;
  onHover?: (params: unknown) => void;
  onMouseOut?: () => void;
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  focusable?: boolean;
}) {
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);
  const clickRef = useRef(onChartClick);
  const hoverRef = useRef(onHover);
  const outRef = useRef(onMouseOut);
  clickRef.current = onChartClick;
  hoverRef.current = onHover;
  outRef.current = onMouseOut;

  useEffect(() => {
    if (!el.current) return;
    const c = echarts.init(el.current, undefined, { renderer: "svg" });
    chart.current = c;
    c.on("click", (params) => clickRef.current?.(params));
    c.on("mouseover", (params) => hoverRef.current?.(params));
    c.on("mouseout", () => outRef.current?.());
    const ro = new ResizeObserver(() => c.resize());
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      c.dispose();
      chart.current = null;
    };
  }, []);

  useEffect(() => {
    const finalOption = prefersReducedMotion() ? { ...option, animation: false } : option;
    chart.current?.setOption(finalOption, { notMerge: true });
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
