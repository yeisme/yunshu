import { defineConfig } from "mygo-cli";

export default defineConfig({
  name: "云枢",
  // 安装包文件名（dmg / exe / deb / 更新包）必须是 ASCII。不写的话 mygo 会把“云枢”转成拼音 yun-shu，
  // 得到 yun-shu-0.2.0-arm64.dmg；写死 yunshu，与 bundle id、Go 模块名一致。
  slug: "yunshu",
  identifier: "app.yunshu.desktop",
  version: "2.3.0",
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
  // 打包离线字体第三方开源许可证声明至 macOS .app/Contents/Resources/ 与 Windows 发行目录。
  resources: ["../THIRD_PARTY_FONT_LICENSES.md"],
  resourcesExclude: ["icon-dev.png", "icons"],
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
