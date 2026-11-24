import { useMemo } from "react";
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
}

function read(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export function useChartTheme(): ChartTheme {
  const { resolved, accent } = useTheme();
  return useMemo(() => {
    void resolved; // re-read the CSS variables whenever the theme or accent flips
    void accent;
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
    };
  }, [resolved, accent]);
}
