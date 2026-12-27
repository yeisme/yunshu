import { defineConfig } from "mygo-cli";

export default defineConfig({
  name: "云枢",
  // Keep release filenames and the Linux desktop entry in ASCII.
  slug: "yunshu",
  identifier: "app.yunshu.desktop",
  version: "1.1.0",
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
  urlSchemes: ["yunshu"],
  license: "MIT",
  updates: {
    publicKey: "5gsY+GDAJ++/gzfmWryHOpLNU3ZO3cVSw9r7Qan9wmg=",
    github: "yeisme/yunshu",
    deltas: 3,
    changelog: "../CHANGELOG.md",
  },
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
  ios: {
    minimumSystemVersion: "17.0",
    orientations: ["portrait", "landscape"],
    launchScreen: {
      background: "#f6f5f1",
      image: "resources/icon.png",
    },
    backgroundModes: ["fetch"],
    infoPlist: {
      CFBundleDisplayName: "云枢",
      NSCameraUsageDescription: "云枢需要使用相机扫描多端同步配对二维码或拍摄票据附件。",
      NSFaceIDUsageDescription: "云枢使用面容 ID 保护您的本地财务数据与同步密钥。",
      NSLocalNetworkUsageDescription: "云枢需要访问本地局域网以连接您的个人同步主机。",
    },
  },
  android: {
    // applicationId 来自 identifier（app.yunshu.desktop）。首次分发前已冻结：
    // 改动等同于换一个新 App，本机账本无法迁移。
    minSdk: 26,
    permissions: ["CAMERA", "USE_BIOMETRIC"],
    adaptiveIcon: {
      foreground: "resources/icon.png",
      background: "#f6f5f1",
    },
    splash: "#f6f5f1",
    // 发布签名由 CI 注入（mobile-android.yml 解码 keystore 后设置 YUNSHU_ANDROID_KEYSTORE）；
    // 未设置时退回 MyGo 默认调试签名（不可覆盖升级）。
    ...(process.env.YUNSHU_ANDROID_KEYSTORE
      ? {
          keystore: process.env.YUNSHU_ANDROID_KEYSTORE,
          keyAlias: process.env.YUNSHU_ANDROID_KEY_ALIAS ?? "yunshu",
        }
      : {}),
    // 1_000_000 + github.run_number，保证单调递增且不回到 1；本地构建不带此变量。
    ...(process.env.YUNSHU_ANDROID_VERSION_CODE
      ? { versionCode: 1_000_000 + Number(process.env.YUNSHU_ANDROID_VERSION_CODE) }
      : {}),
  },
});
