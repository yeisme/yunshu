import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import { MotionStudioSection } from "@/components/yunshu/motion/MotionStudioSection";
import { AppearanceSection, ThemeMiniPreview, readDomResolvedTheme, shouldShowMotionSystemOverride } from "./PolicySection";

describe("PolicySection macOS Theme Thumbnails & Resolved Theme Sync", () => {
  test("ThemeMiniPreview scopes light, dark, and 50/50 system split thumbnails via CSS classes", () => {
    const lightHtml = renderToStaticMarkup(<ThemeMiniPreview mode="light" />);
    expect(lightHtml.includes('data-testid="theme-thumb-light"')).toBe(true);
    expect(lightHtml.includes("ys-theme-thumb-light")).toBe(true);
    expect(lightHtml.includes("ys-theme-thumb-dark")).toBe(false);
    expect(lightHtml.includes("ys-theme-thumb-split")).toBe(false);

    const darkHtml = renderToStaticMarkup(<ThemeMiniPreview mode="dark" />);
    expect(darkHtml.includes('data-testid="theme-thumb-dark"')).toBe(true);
    expect(darkHtml.includes("ys-theme-thumb-dark")).toBe(true);
    expect(darkHtml.includes("ys-theme-thumb-light")).toBe(false);

    const systemHtml = renderToStaticMarkup(<ThemeMiniPreview mode="system" />);
    expect(systemHtml.includes('data-testid="theme-thumb-system"')).toBe(true);
    expect(systemHtml.includes("ys-theme-thumb-split")).toBe(true);
    expect(systemHtml.includes("ys-theme-thumb-light")).toBe(true);
    expect(systemHtml.includes("ys-theme-thumb-dark")).toBe(true);
    expect(systemHtml.includes("ys-theme-thumb-seam")).toBe(true);
  });

  test("readDomResolvedTheme reflects external html.dark toggles and falls back cleanly without DOM", () => {
    const g = globalThis as Record<string, unknown>;
    const prevDoc = g.document;
    try {
      g.document = undefined;
      expect(readDomResolvedTheme("light")).toBe("light");
      expect(readDomResolvedTheme("dark")).toBe("dark");

      g.document = {
        documentElement: {
          classList: { contains: (cls: string) => cls === "dark" },
        },
      };
      expect(readDomResolvedTheme("light")).toBe("dark");

      g.document = {
        documentElement: {
          classList: { contains: () => false },
        },
      };
      expect(readDomResolvedTheme("dark")).toBe("light");
    } finally {
      g.document = prevDoc;
    }
  });

  test("theme, density and motion use one checked indicator and one keyboard stop per group", () => {
    const html = renderToStaticMarkup(<ThemeProvider><AppearanceSection /></ThemeProvider>);
    const options = html.match(/<button[^>]*class="settings-choice [^>]*>[\s\S]*?<\/button>/g) ?? [];
    expect(options.length).toBe(8);
    const groups = html.match(/<div[^>]*role="radiogroup"[^>]*>/g) ?? [];
    const aligned = groups.filter((group) => /theme-preview-group|density-option-group|motion-option-group/.test(group));
    expect(aligned.length).toBe(3);
    for (const group of aligned) {
      expect(group.includes("w-full min-w-0 max-w-[520px] gap-3 max-md:gap-2")).toBe(true);
    }
    for (const prefix of ["settings-theme-option-", "settings-density-option-", "motion-option-"]) {
      const group = options.filter((option) => option.includes(prefix));
      expect(group.filter((option) => option.includes('aria-checked="true"')).length).toBe(1);
      expect(group.filter((option) => /tabindex="0"/i.test(option)).length).toBe(1);
      for (const option of group) {
        const selected = option.includes('aria-checked="true"');
        expect(option.includes("settings-choice-check ml-auto")).toBe(true);
        expect(option.includes("focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring")).toBe(true);
        const button = option.slice(0, option.indexOf(">"));
        expect(button.includes("background-color:var(--ledger-selected)")).toBe(selected);
        expect(button.includes("color:var(--ledger-ink)")).toBe(selected);
        expect(button.includes("--ledger-action")).toBe(false);
        expect(option.includes("place-items-center rounded-full")).toBe(true);
        expect(option.includes("invisible")).toBe(!selected);
      }
    }
    expect(/24px · 标准|16px · 高密|跟手弹簧与落印|无过冲、更短|即时切换/.test(html)).toBe(false);
  });

  test("motion radios preserve stored choices and name the same default in the reset prompt", () => {
    const g = globalThis as Record<string, unknown>;
    const previous = g.localStorage;
    try {
      for (const [value, label] of [
        ["expressive", "弹簧过渡"], ["subtle", "轻微过渡"], ["reduced", "减少动态效果"],
      ] as const) {
        g.localStorage = { getItem: (key: string) => key === "yunshu.motion" ? value : null };
        const html = renderToStaticMarkup(<ThemeProvider><AppearanceSection /></ThemeProvider>);
        const radio = html.match(/<button[^>]*data-testid="motion-option-[^"]+"[^>]*>[\s\S]*?<\/button>/g)
          ?.find((button) => button.includes(`motion-option-${value}`));
        expect(radio?.includes(`aria-label="${label}"`)).toBe(true);
        expect(radio?.includes(`>${label}</span>`)).toBe(true);
        expect(radio?.includes('aria-checked="true"')).toBe(true);
        expect(/弹簧灵动|克制极简|无动效/.test(html)).toBe(false);
        if (value !== "expressive") expect(html.includes("舒适密度、弹簧过渡、开启纸感")).toBe(true);
      }
    } finally {
      if (previous === undefined) delete g.localStorage;
      else g.localStorage = previous;
    }
  });

  test("custom color is a keyboard-selectable swatch and the editor is only mounted for that selection", () => {
    const g = globalThis as Record<string, unknown>;
    const previous = g.localStorage;
    try {
      for (const accent of ["blue", "pine", "custom"]) {
        g.localStorage = { getItem: (key: string) => key === "yunshu.accent" ? accent : null };
        const html = renderToStaticMarkup(<ThemeProvider><AppearanceSection /></ThemeProvider>);
        const option = html.match(/<button[^>]*data-testid="settings-accent-option-custom"[^>]*>/)?.[0] ?? "";
        expect(option.includes('role="radio"')).toBe(true);
        expect(option.includes('aria-checked="true"')).toBe(accent === "custom");
        expect(/tabindex="0"/i.test(option)).toBe(accent === "custom");
        for (const id of ["settings-custom-hex-input", "settings-custom-color-picker", "settings-custom-apply"]) {
          expect(html.includes(id)).toBe(accent === "custom");
        }
      }
    } finally {
      if (previous === undefined) delete g.localStorage;
      else g.localStorage = previous;
    }
  });

  test("AppearanceSection reflects external html.dark class in live summary badge and obeys strict contracts", () => {
    const g = globalThis as Record<string, unknown>;
    const prevDoc = g.document;
    const prevWin = g.window;
    g.document = {
      documentElement: {
        classList: {
          contains: (cls: string) => cls === "dark",
          toggle: () => true,
        },
        style: { colorScheme: "", setProperty: () => {}, removeProperty: () => {} },
        dataset: {},
      },
    };
    g.window = {
      matchMedia: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    try {
      const html = renderToStaticMarkup(
        <ThemeProvider>
          <AppearanceSection />
        </ThemeProvider>,
      );
      expect(html.includes('data-testid="appearance-live-badge"')).toBe(true);
      expect(html.includes("当前深色")).toBe(true);
      expect(html.includes('data-testid="theme-thumb-light"')).toBe(true);
      expect(html.includes('data-testid="theme-thumb-dark"')).toBe(true);
      expect(html.includes('data-testid="theme-thumb-system"')).toBe(true);
    } finally {
      g.document = prevDoc;
      g.window = prevWin;
    }

    // D15 + D16: single controlled motion preview, valid aria-controls target, no duplicate labels
    const previewHtml = renderToStaticMarkup(
      <ThemeProvider>
        <AppearanceSection motionPreview={<MotionStudioSection />} />
      </ThemeProvider>,
    );
    expect(previewHtml.includes("调整列表行高和间距")).toBe(false);
    const previewSection = previewHtml.match(/<section[^>]*data-testid="motion-studio-section"[\s\S]*?<\/section>/)?.[0] ?? "";
    expect(previewSection.includes("预览动效")).toBe(true);
    expect(previewSection.includes("查看预览")).toBe(false);
    expect(previewSection.includes("弹簧过渡")).toBe(false);
    expect(previewSection.includes("动效预览")).toBe(false);
    expect(previewSection.includes('aria-controls="settings-motion-preview-panel"')).toBe(true);
    expect(previewSection.includes('id="settings-motion-preview-panel" hidden=""')).toBe(true);
    expect(previewHtml.includes('data-testid="motion-studio-tabs"')).toBe(false);
    expect(previewHtml.includes('data-testid="motion-system-override-note"')).toBe(false);

    // Expanded controlled state mounts MotionStudioSection headless without duplicate toggles/sections
    const expandedPreviewHtml = renderToStaticMarkup(
      <ThemeProvider>
        <AppearanceSection motionPreview={<MotionStudioSection />} defaultMotionPreviewOpen />
      </ThemeProvider>,
    );
    expect(expandedPreviewHtml.match(/data-testid="motion-studio-section"/g)?.length).toBe(1);
    expect(expandedPreviewHtml.match(/data-testid="motion-studio-toggle"/g)?.length).toBe(1);
    expect(expandedPreviewHtml.includes("收起动效预览")).toBe(true);
    expect(expandedPreviewHtml.includes('aria-expanded="true"')).toBe(true);
    expect(expandedPreviewHtml.includes('data-testid="motion-studio-tabs"')).toBe(true);
    expect(expandedPreviewHtml.includes('id="settings-motion-preview-panel" hidden=""')).toBe(false);

    // System reduced-motion override matrix (only shown when effective !== selected)
    expect(shouldShowMotionSystemOverride("expressive", "expressive")).toBe(false);
    expect(shouldShowMotionSystemOverride("subtle", "subtle")).toBe(false);
    expect(shouldShowMotionSystemOverride("reduced", "reduced")).toBe(false);
    expect(shouldShowMotionSystemOverride("expressive", "reduced")).toBe(true);
    expect(shouldShowMotionSystemOverride("subtle", "reduced")).toBe(true);

    const policySrc = readFileSync(
      fileURLToPath(new URL("./PolicySection.tsx", import.meta.url)),
      "utf8",
    );
    expect(policySrc.includes("querySelector")).toBe(false);
    expect(policySrc.includes("previewToggleRef.current?.focus()")).toBe(true);

    const src = readFileSync(
      fileURLToPath(new URL("./PolicySection.tsx", import.meta.url)),
      "utf8",
    );
    expect(/#[0-9a-f]{3,8}\b/i.test(src)).toBe(false);
    expect(/\brgba?\s*\(/i.test(src)).toBe(false);
    expect(src.includes("animate-" + "spin")).toBe(false);
    const bareToken = ["outline", "none"].join("-");
    const bareLines = src
      .split(/\r?\n/)
      .filter((line) => line.includes(bareToken) && !line.includes("focus-visible:"));
    expect(bareLines).toEqual([]);

    const css = readFileSync(
      fileURLToPath(new URL("../../../style.css", import.meta.url)),
      "utf8",
    );
    expect(css.includes(".ys-theme-thumb-light")).toBe(true);
    expect(css.includes(".dark .ys-theme-thumb-light")).toBe(true);
    expect(css.includes(".ys-theme-thumb-dark")).toBe(true);
    expect(css.includes(".ys-theme-thumb-split")).toBe(true);
  });
});
