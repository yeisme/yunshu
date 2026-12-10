import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { detectDeviceShellPlatform, detectShellPlatform } from "@/App";
import { detectMobileBrowserKind } from "./InstallGuideSheet";

describe("Mobile platform detection & PWA assets", () => {
  test("detectDeviceShellPlatform distinguishes ios and android while keeping keymap platform valid", () => {
    expect(detectDeviceShellPlatform("ios/arm64", "", "")).toBe("ios");
    expect(detectDeviceShellPlatform("android/arm64", "", "")).toBe("android");
    expect(
      detectDeviceShellPlatform(
        undefined,
        "iPhone",
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15",
      ),
    ).toBe("ios");
    expect(
      detectDeviceShellPlatform(
        undefined,
        "Linux armv8l",
        "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36",
      ),
    ).toBe("android");
    expect(detectShellPlatform("ios/arm64", "", "")).toBe("linux");
    expect(detectShellPlatform("android/arm64", "", "")).toBe("linux");
    expect(detectShellPlatform("darwin/arm64", "", "")).toBe("macos");
  });

  test("detectMobileBrowserKind classifies iOS Safari and Android browsers", () => {
    expect(
      detectMobileBrowserKind("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1"),
    ).toBe("ios-safari");
    expect(
      detectMobileBrowserKind("Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/131.0"),
    ).toBe("android");
    expect(
      detectMobileBrowserKind("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6)"),
    ).toBe("other");
  });

  test("PWA manifest, icons, and service worker exist and follow security invariants", () => {
    const manifestPath = fileURLToPath(new URL("../../../../public/manifest.webmanifest", import.meta.url));
    const swPath = fileURLToPath(new URL("../../../../public/sw.js", import.meta.url));
    const icon192 = fileURLToPath(new URL("../../../../public/icons/icon-192.png", import.meta.url));
    const icon512 = fileURLToPath(new URL("../../../../public/icons/icon-512.png", import.meta.url));
    const appleIcon = fileURLToPath(new URL("../../../../public/icons/apple-touch-icon-180.png", import.meta.url));

    expect(existsSync(manifestPath)).toBe(true);
    expect(existsSync(swPath)).toBe(true);
    expect(existsSync(icon192)).toBe(true);
    expect(existsSync(icon512)).toBe(true);
    expect(existsSync(appleIcon)).toBe(true);

    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      display: string;
      shortcuts: { url: string }[];
      icons: { src: string }[];
    };
    expect(manifest.display).toBe("standalone");
    expect(manifest.icons.length >= 2).toBe(true);
    expect(manifest.shortcuts.some((s) => s.url.includes("quick=1"))).toBe(true);

    const sw = readFileSync(swPath, "utf8");
    expect(sw.includes('url.pathname.startsWith("/api/")')).toBe(true);
    expect(sw.includes('url.pathname.startsWith("/v1/")')).toBe(true);
  });

  test("removes legacy one-sentence quick-capture UI and keeps concise mobile button labels", () => {
    const quickSheetSrc = readFileSync(
      fileURLToPath(new URL("./MobileQuickEntrySheet.tsx", import.meta.url)),
      "utf8",
    );
    const widgetSrc = readFileSync(
      fileURLToPath(new URL("./WidgetGalleryPreview.tsx", import.meta.url)),
      "utf8",
    );
    const shortcutSrc = readFileSync(
      fileURLToPath(new URL("../ShortcutHelpDialog.tsx", import.meta.url)),
      "utf8",
    );
    const appSrc = readFileSync(
      fileURLToPath(new URL("../../../App.tsx", import.meta.url)),
      "utf8",
    );

    for (const src of [quickSheetSrc, widgetSrc, shortcutSrc, appSrc]) {
      expect(src.includes("一句话记账")).toBe(false);
      expect(src.includes("一句话快记")).toBe(false);
    }
    expect(quickSheetSrc.includes("parseQuickCapture")).toBe(false);
    expect(quickSheetSrc.includes("mqe-mode-quick")).toBe(false);
    expect(quickSheetSrc.includes("再记一笔")).toBe(true);
    expect(quickSheetSrc.includes("保存并再记一笔")).toBe(false);
    expect(appSrc.includes("mobile-more-quick-capture")).toBe(false);
    expect(appSrc.includes('shortLabel: "账户"')).toBe(true);
    expect(appSrc.includes('shortLabel: "周期"')).toBe(true);
  });
});
