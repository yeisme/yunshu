import { describe, expect, test } from "bun:test";
import {
  CURATED_BRAND_NAMES,
  extractOklchStops,
  oklchContrastRatio,
  parseOklch,
  resolveBrandCardRecipe,
  resolveBrandCardTheme,
  resolveBrandSilhouette,
} from "./brand-cards";

const REQUIRED_BRANDS = [
  "iCloud+",
  "Apple",
  "Netflix",
  "Spotify",
  "ChatGPT Plus",
  "OpenAI",
  "Claude Pro",
  "JetBrains",
  "GitHub Copilot",
  "B站大会员",
  "百度网盘",
  "阿里云",
  "腾讯云",
  "网易云音乐",
  "微信读书",
  "中国移动",
  "爱奇艺VIP",
  "YouTube Premium",
  "Adobe Creative Cloud",
  "Microsoft 365",
  "Notion AI",
] as const;

const HEX_PATTERN = /#[\da-f]{3,8}\b/i;

function assertPureOklchTheme(merchant: string) {
  const theme = resolveBrandCardTheme(merchant);

  // 所有色彩字段必须是纯 OKLCH（零十六进制色）
  const colorFields = [
    theme.bgGradient,
    theme.surfaceColor,
    theme.inkColor,
    theme.mutedInkColor,
    theme.pillBg,
    theme.borderColor,
    theme.watermarkColor,
  ];
  for (const css of colorFields) {
    expect(HEX_PATTERN.test(css)).toBe(false);
    expect(css.includes("oklch(")).toBe(true);
  }

  expect(theme.brandHue >= 0 && theme.brandHue < 360).toBe(true);
  expect(parseOklch(theme.surfaceColor) !== null).toBe(true);
  expect(parseOklch(theme.inkColor) !== null).toBe(true);
  expect(parseOklch(theme.mutedInkColor) !== null).toBe(true);
  expect(parseOklch(theme.pillBg) !== null).toBe(true);

  // WCAG AA >= 4.5:1 数学验证：主文字 vs surfaceColor 以及渐变首尾全部色标
  const surfaceRatio = oklchContrastRatio(theme.inkColor, theme.surfaceColor);
  expect(surfaceRatio >= 4.5).toBe(true);

  const stops = extractOklchStops(theme.bgGradient);
  expect(stops.length >= 2).toBe(true);
  for (const stop of stops) {
    const stopCss = `oklch(${stop.l} ${stop.c} ${stop.h})`;
    const stopRatio = oklchContrastRatio(theme.inkColor, stopCss);
    expect(stopRatio >= 4.5).toBe(true);
  }

  // 次级文字经 alpha 合成后也必须满足 WCAG AA >= 4.5:1
  const mutedRatio = oklchContrastRatio(theme.mutedInkColor, theme.surfaceColor);
  expect(mutedRatio >= 4.5).toBe(true);
}

describe("Brand-Colored Full-Card OKLCH Palette", () => {
  test("all 19+ required Chinese & global subscription brands resolve to pure OKLCH with WCAG AA >= 4.5:1", () => {
    expect(CURATED_BRAND_NAMES.length >= 19).toBe(true);
    for (const merchant of REQUIRED_BRANDS) {
      const theme = resolveBrandCardTheme(merchant);
      expect(theme.brandKey !== null).toBe(true);
      assertPureOklchTheme(merchant);
    }
  });

  test("iCloud/Apple and Notion use light porcelain cards while rich-color brands use dark cards", () => {
    expect(resolveBrandCardTheme("iCloud+").isLightCard).toBe(true);
    expect(resolveBrandCardTheme("Apple One").isLightCard).toBe(true);
    expect(resolveBrandCardTheme("Notion").isLightCard).toBe(true);

    expect(resolveBrandCardTheme("Netflix").isLightCard).toBe(false);
    expect(resolveBrandCardTheme("Spotify").isLightCard).toBe(false);
    expect(resolveBrandCardTheme("B站").isLightCard).toBe(false);
    expect(resolveBrandCardTheme("阿里云").isLightCard).toBe(false);
    expect(resolveBrandCardTheme("腾讯云").isLightCard).toBe(false);
  });

  test("deterministic OKLCH fallback for unknown merchants guarantees WCAG AA >= 4.5:1 across diverse names", () => {
    const unknowns = [
      "星云播客年费",
      "Acme Cloud Pro",
      "极客时间专栏",
      "深蓝健身月卡",
      "Nordic Coffee Club",
      "小众独立杂志",
      "Quantum Sync",
      "竹林茶社",
      "12345 未知商户",
      "",
      ...Array.from({ length: 64 }, (_, i) => `自定义订阅服务-${i * 37}`),
    ];

    for (const merchant of unknowns) {
      assertPureOklchTheme(merchant);
    }

    // 确定性：同一未知商户反复解析完全一致
    const first = resolveBrandCardTheme("极客时间专栏");
    const second = resolveBrandCardTheme("  极客时间专栏  ");
    expect(first).toEqual(second);
  });

  test("every required subscription brand exposes a clean monochrome SVG silhouette path", () => {
    for (const merchant of REQUIRED_BRANDS) {
      const silhouette = resolveBrandSilhouette(merchant);
      expect(silhouette.kind).toBe("path");
      expect(silhouette.viewBox).toBe("0 0 24 24");
      expect(typeof silhouette.path).toBe("string");
      expect((silhouette.path ?? "").length > 10).toBe(true);
    }

    // 未知商户优雅降级为单字字标
    const fallback = resolveBrandSilhouette("独立烘焙周卡");
    expect(fallback.kind).toBe("monogram");
    expect(fallback.path).toBe(null);
    expect(fallback.monogram).toBe("独");
  });

  test("resolveBrandCardRecipe provides 84px frameless transparent monochrome hero icon + 220px 12% watermark", () => {
    const recipe = resolveBrandCardRecipe("Netflix");
    expect(recipe.heroIcon.sizePx).toBe(84);
    expect(recipe.heroIcon.frameless).toBe(true);
    expect(recipe.heroIcon.style.width).toBe("84px");
    expect(recipe.heroIcon.style.height).toBe("84px");
    expect(recipe.heroIcon.style.background).toBe("transparent");
    expect(recipe.heroIcon.style.border).toBe("none");
    expect(recipe.heroIcon.color).toBe(recipe.theme.inkColor);

    expect(recipe.watermark.sizePx).toBe(220);
    expect(recipe.watermark.opacity).toBe(0.12);
    expect(recipe.watermark.frameless).toBe(true);
    expect(recipe.watermark.style.width).toBe("220px");
    expect(recipe.watermark.style.height).toBe("220px");
    expect(recipe.watermark.style.opacity).toBe(0.12);
    expect(recipe.watermark.style.pointerEvents).toBe("none");
  });

  test("oklchContrastRatio math matches WCAG 2.1 canonical white-on-black (~21:1) and equal-color (1:1)", () => {
    const whiteBlack = oklchContrastRatio("oklch(1 0 0)", "oklch(0 0 0)");
    expect(whiteBlack > 20.9 && whiteBlack <= 21.01).toBe(true);

    const same = oklchContrastRatio("oklch(0.5 0.1 240)", "oklch(0.5 0.1 240)");
    expect(Math.abs(same - 1) < 1e-5).toBe(true);
  });
});
