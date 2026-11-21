import path from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "src") },
  },
  server: { port: 5174 },
  preview: { port: 4174 },
  build: {
    // 最大的块是 EchartsPanels：已按需引入 echarts/core（日历热力 / 矩形树图 / 仪表盘 + SVG 渲染器），
    // 且只在今日页懒加载；压缩后约 525 kB（gzip 178 kB），主体是 zrender。阈值设 600 kB，再涨仍会报警。
    chunkSizeWarningLimit: 600,
  },
});
