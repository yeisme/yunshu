import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import {
  AppearanceSection,
  MotionCurvePreview,
  ThemeMiniPreview,
  readDomResolvedTheme,
} from "./PolicySection";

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

  test("MotionCurvePreview renders distinct static SVG curve specimens for expressive, subtle, and reduced", () => {
    const expressiveHtml = renderToStaticMarkup(<MotionCurvePreview mode="expressive" />);
    const subtleHtml = renderToStaticMarkup(<MotionCurvePreview mode="subtle" />);
    const reducedHtml = renderToStaticMarkup(<MotionCurvePreview mode="reduced" />);
    expect(expressiveHtml.includes('data-testid="motion-curve-expressive"')).toBe(true);
    expect(subtleHtml.includes('data-testid="motion-curve-subtle"')).toBe(true);
    expect(reducedHtml.includes('data-testid="motion-curve-reduced"')).toBe(true);
    expect(expressiveHtml.includes('aria-hidden="true"')).toBe(true);
    expect(expressiveHtml !== subtleHtml).toBe(true);
    expect(subtleHtml !== reducedHtml).toBe(true);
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
      expect(html.includes('data-testid="motion-curve-expressive"')).toBe(true);
      expect(html.includes('data-testid="motion-curve-subtle"')).toBe(true);
      expect(html.includes('data-testid="motion-curve-reduced"')).toBe(true);
      expect(html.includes('data-testid="paper-texture-swatch"')).toBe(true);
      expect(html.includes('data-paper-preview="on"')).toBe(true);
      expect(html.includes("ys-ticket-notch-sm")).toBe(true);
      expect(html.includes("ys-ticket-tear")).toBe(true);
      expect(html.includes("齿孔实时纸样")).toBe(true);
      expect(html.includes("纸纹已启用")).toBe(true);
    } finally {
      g.document = prevDoc;
      g.window = prevWin;
    }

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
