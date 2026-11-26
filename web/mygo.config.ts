import { defineConfig } from "mygo-cli";

export default defineConfig({
  name: "云枢",
  identifier: "app.yunshu.desktop",
  version: "0.2.0",
  copyright: "2026 叶树根",
  // mygo dev 加载 devUrl；mygo build 跑 buildCommand 并把 frontendDist 嵌进应用。
  devUrl: "http://localhost:5173",
  devCommand: "bun run dev:web",
  buildCommand: "bun run build:web",
  frontendDist: "dist",
  bindings: "src/mygo.ts",
  out: "build",
  macOS: {
    minimumSystemVersion: "13.0",
    infoPlist: {
      CFBundleDisplayName: "云枢",
      LSApplicationCategoryType: "public.app-category.finance",
      NSHumanReadableCopyright: "Copyright © 2026 叶树根",
      // 中文界面优先
      CFBundleLocalizations: ["zh_CN", "en"],
      CFBundleDevelopmentRegion: "zh_CN",
    },
  },
});
