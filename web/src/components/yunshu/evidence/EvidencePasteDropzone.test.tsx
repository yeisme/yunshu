import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import {
  EvidencePasteDropzone,
  formatPasteShortcutHint,
  resolvePasteShortcutPlatform,
} from "./EvidencePasteDropzone";

describe("EvidencePasteDropzone platform-aware paste shortcut hints", () => {
  test("resolves macOS, Windows, and Linux platforms and formats ⌘V vs Ctrl+V", () => {
    expect(resolvePasteShortcutPlatform("macos")).toBe("macos");
    expect(resolvePasteShortcutPlatform("windows")).toBe("windows");
    expect(resolvePasteShortcutPlatform("linux")).toBe("linux");

    expect(
      resolvePasteShortcutPlatform(undefined, "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)", "MacIntel"),
    ).toBe("macos");
    expect(
      resolvePasteShortcutPlatform(undefined, "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Win32"),
    ).toBe("windows");
    expect(
      resolvePasteShortcutPlatform(undefined, "Mozilla/5.0 (X11; Linux x86_64)", "Linux x86_64"),
    ).toBe("linux");

    expect(formatPasteShortcutHint("macos")).toBe("⌘V");
    expect(formatPasteShortcutHint("windows")).toBe("Ctrl+V");
    expect(formatPasteShortcutHint("linux")).toBe("Ctrl+V");
  });

  test("renders ⌘V hints on macOS and Ctrl+V with zero Apple ⌘ symbols on Windows and Linux", () => {
    const macHtml = renderToStaticMarkup(
      <EvidencePasteDropzone entityType="entry" entityID="led_1" dataset="real" platform="macos" />,
    );
    expect(macHtml.includes("自动清 EXIF/GPS · 支持 ⌘V 粘贴截图或链接")).toBe(true);
    expect(macHtml.includes("按 ⌘V 粘贴截图或 https:// 链接")).toBe(true);
    expect(macHtml.includes("Ctrl+V")).toBe(false);

    const winRealHtml = renderToStaticMarkup(
      <EvidencePasteDropzone entityType="entry" entityID="led_1" dataset="real" platform="windows" />,
    );
    expect(winRealHtml.includes("自动清 EXIF/GPS · 支持 Ctrl+V 粘贴截图或链接")).toBe(true);
    expect(winRealHtml.includes("按 Ctrl+V 粘贴截图或 https:// 链接")).toBe(true);
    expect(winRealHtml.includes("⌘")).toBe(false);

    const winDemoHtml = renderToStaticMarkup(
      <EvidencePasteDropzone entityType="entry" entityID="led_1" dataset="demo" platform="windows" />,
    );
    expect(winDemoHtml.includes("支持 Ctrl+V 截图粘贴与远程链接")).toBe(true);
    expect(winDemoHtml.includes("⌘")).toBe(false);

    const linuxHtml = renderToStaticMarkup(
      <EvidencePasteDropzone entityType="entry" entityID="led_1" dataset="demo" platform="linux" />,
    );
    expect(linuxHtml.includes("支持 Ctrl+V 截图粘贴与远程链接")).toBe(true);
    expect(linuxHtml.includes("按 Ctrl+V 粘贴截图或 https:// 链接")).toBe(true);
    expect(linuxHtml.includes("⌘")).toBe(false);
  });

  test("respects document.documentElement.dataset.platform when no explicit platform prop is passed", () => {
    const g = globalThis as Record<string, unknown>;
    const prevDoc = g.document;
    g.document = { documentElement: { dataset: { platform: "windows" } } };
    try {
      const html = renderToStaticMarkup(
        <EvidencePasteDropzone entityType="entry" entityID="led_1" dataset="demo" />,
      );
      expect(html.includes("支持 Ctrl+V 截图粘贴与远程链接")).toBe(true);
      expect(html.includes("⌘")).toBe(false);
    } finally {
      g.document = prevDoc;
    }
  });

  test("satisfies strict static visual, hex, and focus-ring contracts", () => {
    const src = readFileSync(
      fileURLToPath(new URL("./EvidencePasteDropzone.tsx", import.meta.url)),
      "utf8",
    );
    expect(/#[0-9a-f]{3,8}\b/i.test(src)).toBe(false);
    expect(/\brgba?\s*\(/i.test(src)).toBe(false);
    expect(src.includes("animate-" + "spin")).toBe(false);
    const bareToken = ["outline", "none"].join("-");
    const bareFocusLines = src
      .split(/\r?\n/)
      .filter((line) => line.includes(bareToken) && !line.includes("focus-visible:"));
    expect(bareFocusLines).toEqual([]);
  });
});
