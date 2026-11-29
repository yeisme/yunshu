import { useLayoutEffect, useMemo, useState } from "react";
import { useTheme } from "./theme";

/** 图表主题全部从 shadcn 令牌（src/style.css）派生，深浅色切换时重新读取。 */
export interface ChartTheme {
  dark: boolean;
  fg: string;
  muted: string;
  grid: string;
  surface: string;
  series1: string;
  series2: string;
  series3: string;
  accent: string;
  reference: string;
  chartGap: string;
  chartZero: string;
  chartLow: string;
  chartMid: string;
  chartHigh: string;
  positive: string;
  negative: string;
  warning: string;
  info: string;
  neutral: string;
  chart: string[];
  categories: string[];
}

function read(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function useChartTheme(): ChartTheme {
  const { resolved, accent } = useTheme();
  const [syncTick, setSyncTick] = useState(0);

  // 确保在 ThemeProvider 的 useLayoutEffect 写入 html.dark 之后再次校准读取 CSS 令牌，
  // 彻底消除浅/深切换瞬间读到上一主题颜色的滞后问题。
  useLayoutEffect(() => {
    setSyncTick((v) => v + 1);
  }, [resolved, accent]);

  return useMemo(() => {
    void resolved;
    void accent;
    void syncTick;
    return {
      dark: resolved === "dark",
      fg: read("--foreground"),
      muted: read("--muted-foreground"),
      grid: read("--border"),
      surface: read("--card"),
      series1: read("--series-1"),
      series2: read("--series-2"),
      series3: read("--series-3"),
      accent: read("--series-accent"),
      reference: read("--series-reference"),
      chartGap: read("--chart-gap"),
      chartZero: read("--chart-zero"),
      chartLow: read("--chart-low"),
      chartMid: read("--chart-mid"),
      chartHigh: read("--chart-high"),
      positive: read("--state-positive"),
      negative: read("--state-negative"),
      warning: read("--state-warning"),
      info: read("--state-info"),
      neutral: read("--state-neutral"),
      chart: ["--chart-1", "--chart-2", "--chart-3", "--chart-4", "--chart-5"].map(read),
      categories: ["--cat-1", "--cat-2", "--cat-3", "--cat-4", "--cat-5", "--cat-6", "--cat-7", "--cat-8"].map(read),
    };
  }, [resolved, accent, syncTick]);
}
