import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import { ObjectsShowcase } from "./ObjectsShowcase";

describe("ObjectsShowcase motion preview", () => {
  test("leads with concise interactive previews and keeps full samples behind a secondary collapse", () => {
    const html = renderToStaticMarkup(
      <ThemeProvider>
        <ObjectsShowcase />
      </ThemeProvider>,
    );
    expect(html.includes('data-testid="objects-showcase"')).toBe(true);
    expect(html.includes('data-testid="objects-showcase-quick-preview"')).toBe(true);
    expect(html.includes('data-testid="objects-preview-expand"')).toBe(true);
    expect(html.includes('data-testid="objects-preview-card-stage"')).toBe(true);
    expect(html.includes('data-testid="objects-preview-button"')).toBe(true);
    expect(html.includes("列表展开")).toBe(true);
    expect(html.includes("卡片切换")).toBe(true);
    expect(html.includes("按钮反馈")).toBe(true);
    expect(html.includes('data-testid="objects-showcase-gallery-toggle"')).toBe(true);
    expect(html.includes('aria-expanded="false"')).toBe(true);
    expect(html.includes('id="objects-showcase-gallery" hidden=""')).toBe(true);
    expect(html.includes('data-testid="objects-showcase-folio-book"')).toBe(false);
    expect(html.includes("<h1")).toBe(false);
  });

  test("expanded gallery uses plain user-facing labels with zero internal design jargon or version numbers", () => {
    const html = renderToStaticMarkup(
      <ThemeProvider>
        <ObjectsShowcase defaultGalleryOpen />
      </ThemeProvider>,
    );
    expect(html.includes('data-testid="objects-showcase-nav"')).toBe(true);
    expect(html.includes('data-testid="objects-showcase-folio-book"')).toBe(true);
    for (const label of ["翻页", "材质", "卡片", "拖放与面板"]) {
      expect(html.includes(label)).toBe(true);
    }
    const src = readFileSync(fileURLToPath(new URL("./ObjectsShowcase.tsx", import.meta.url)), "utf8");
    for (const banned of [
      "精装书册样册",
      "六材标本台",
      "六材器物馆",
      "器物馆",
      "朱砂丝带",
      "3D 脊折翻页",
      "台面与幽灵态",
      "UI-SYSTEM-V4",
      "V4 新增",
      "DEMO VOL.12",
    ]) {
      expect(src.includes(banned)).toBe(false);
    }
    for (const preserved of [
      "objects-showcase-wallet",
      "objects-showcase-holdings",
      "objects-showcase-ghost-portrait",
      "objects-showcase-ghost-landscape",
      "objects-showcase-notice",
    ]) {
      expect(src.includes(preserved)).toBe(true);
    }
    for (const mat of ["paper", "linen", "eink", "enamel", "porcelain", "brass"]) {
      expect(src.includes(`material: "${mat}"`)).toBe(true);
    }
  });
});
