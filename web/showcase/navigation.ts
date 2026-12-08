import type { AccentPresetId } from "@/lib/theme";

export const routes = [
  ["/", "概览"],
  ["/passes", "票根与卡包"],
  ["/charts", "图表"],
  ["/agent", "Agent"],
  ["/download", "下载"],
] as const;
export type Route = (typeof routes)[number][0];
export const accentNames: Record<AccentPresetId, string> = {
  blue: "钴蓝",
  cyan: "群青",
  green: "松绿",
  amber: "琥珀",
  purple: "紫檀",
  ink: "墨黑",
  pine: "苍松",
  terracotta: "陶土",
};
export const repository = "https://github.com/yeisme/yunshu";
export const release = repository + "/releases/tag/v1.0.0";
export const assetUrl = (name: string) => repository + "/releases/download/v1.0.0/" + name;
