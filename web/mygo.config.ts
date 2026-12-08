import { defineConfig } from "mygo-cli";

export default defineConfig({
  name: "云枢",
  // Keep release filenames and the Linux desktop entry in ASCII.
  slug: "yunshu",
  identifier: "app.yunshu.desktop",
  version: "1.0.0",
  copyright: "2026 叶树根",
  // mygo dev 加载 devUrl；mygo build 跑 buildCommand 并把 frontendDist 嵌进应用。
  devUrl: "http://localhost:5173",
  devCommand: "bun run dev:web",
  buildCommand: "bun run build:web",
  frontendDist: "dist",
  bindings: "src/mygo.ts",
  out: "build",
  // mygo 用此 PNG 生成 Windows EXE 的图标资源和 NSIS 安装器的 ICO。
  icon: "resources/icon.png",
  // 打包离线字体第三方开源许可证声明至各平台的应用资源目录。
  resources: ["../THIRD_PARTY_FONT_LICENSES.md"],
  resourcesExclude: ["icon-dev.png", "icons"],
  license: "MIT",
  linux: {
    formats: ["deb", "rpm", "pkgbuild"],
    comment: "Personal ledger, subscriptions and budgets stored locally in SQLite",
    categories: ["Office", "Finance"],
  },
  windows: {
    displayName: "云枢",
    installDirName: "Yunshu",
  },
  macos: {
    // 逐尺寸绘制的 10 层 icns（含 16/32 像素 1x 层，Big Sur 模板：留白 + 连续曲率外形 + 投影）。
    // 不写这一行的话 mygo 会把 icon.png 缩成 8 层，且 icon.png 是满铺图，Dock 里会比别的图标大一圈。
    icon: "resources/icons/AppIcon.icns",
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
