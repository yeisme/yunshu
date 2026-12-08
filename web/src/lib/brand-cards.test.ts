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

  test("audited Chinese & global retail/payment/transit merchants accurately match brand hues with WCAG AA >= 4.5:1 contrast", () => {
    const audited: ReadonlyArray<{
      merchant: string;
      expectedKey: string;
      hueRange: readonly [number, number];
      lightCard?: boolean;
    }> = [
      { merchant: "淘宝", expectedKey: "taobao", hueRange: [30, 45] },
      { merchant: "淘宝网", expectedKey: "taobao", hueRange: [30, 45] },
      { merchant: "天猫", expectedKey: "tmall", hueRange: [18, 30] },
      { merchant: "天猫超市", expectedKey: "tmall", hueRange: [18, 30] },
      { merchant: "京东", expectedKey: "jd", hueRange: [22, 35] },
      { merchant: "美团", expectedKey: "meituan", hueRange: [72, 95] },
      { merchant: "拼多多", expectedKey: "pinduoduo", hueRange: [20, 35] },
      { merchant: "星巴克", expectedKey: "starbucks", hueRange: [152, 172] },
      { merchant: "盒马", expectedKey: "hema", hueRange: [245, 265] },
      { merchant: "支付宝", expectedKey: "alipay", hueRange: [248, 268] },
      { merchant: "微信", expectedKey: "wechat", hueRange: [142, 162] },
      { merchant: "微信支付", expectedKey: "wechat", hueRange: [142, 162] },
      { merchant: "顺丰", expectedKey: "sf-express", hueRange: [240, 275] },
      { merchant: "滴滴", expectedKey: "didi", hueRange: [40, 56] },
      { merchant: "阿里云", expectedKey: "alibabacloud", hueRange: [38, 52] },
      { merchant: "网易云音乐", expectedKey: "neteasecloudmusic", hueRange: [18, 32] },
      { merchant: "中国移动", expectedKey: "china-mobile", hueRange: [225, 250] },
      { merchant: "Apple", expectedKey: "icloud", hueRange: [230, 255], lightCard: true },
      { merchant: "Netflix", expectedKey: "netflix", hueRange: [18, 32] },
      { merchant: "自如", expectedKey: "ziroom", hueRange: [38, 54] },
    ];

    for (const item of audited) {
      const theme = resolveBrandCardTheme(item.merchant);
      expect(theme.brandKey).toBe(item.expectedKey);
      expect(theme.isLightCard).toBe(Boolean(item.lightCard));
      expect(theme.brandHue >= item.hueRange[0] && theme.brandHue <= item.hueRange[1]).toBe(true);
      assertPureOklchTheme(item.merchant);
      // 淘宝绝不能落回绿色色相区间
      if (item.expectedKey === "taobao") {
        expect(theme.brandHue < 100).toBe(true);
      }
      // 顺丰速运保持低彩度黑曜石质感
      if (item.expectedKey === "sf-express") {
        const parsed = parseOklch(theme.surfaceColor);
        expect(parsed !== null && parsed.c < 0.025).toBe(true);
      }
    }

    // 微信读书仍准确命中独立蓝色卡片，不被微信绿抢占
    expect(resolveBrandCardTheme("微信读书").brandKey).toBe("weread");
    // 品牌库其他商户自动继承真实品牌色相（如小红书红、山姆蓝、抖音黑曜石）
    const xhs = resolveBrandCardTheme("小红书");
    expect(xhs.brandHue >= 15 && xhs.brandHue <= 35).toBe(true);
    assertPureOklchTheme("小红书");
    const sams = resolveBrandCardTheme("山姆会员商店");
    expect(sams.brandHue >= 230 && sams.brandHue <= 260).toBe(true);
    assertPureOklchTheme("山姆会员商店");
    const douyin = resolveBrandCardTheme("抖音商城");
    expect((parseOklch(douyin.surfaceColor)?.c ?? 1) < 0.025).toBe(true);
    assertPureOklchTheme("抖音商城");
  });

  test("v2.2.2 telecom, VPS, cloud & AI subscription brands expose monochrome SVG paths and WCAG AA >= 4.5:1 OKLCH cards", () => {
    const v222Brands: ReadonlyArray<{
      merchant: string;
      expectedKey: string;
      hueRange: readonly [number, number];
    }> = [
      { merchant: "中国联通", expectedKey: "china-unicom", hueRange: [14, 28] },
      { merchant: "中国电信", expectedKey: "china-telecom", hueRange: [240, 258] },
      { merchant: "RackNerd VPS（洛杉矶）", expectedKey: "racknerd", hueRange: [252, 272] },
      { merchant: "搬瓦工 VPS（CN2 GIA）", expectedKey: "bandwagonhost", hueRange: [162, 182] },
      { merchant: "VPS 云主机", expectedKey: "vps-cloud", hueRange: [266, 286] },
      { merchant: "Vultr", expectedKey: "vultr", hueRange: [236, 254] },
      { merchant: "DigitalOcean", expectedKey: "digitalocean", hueRange: [244, 262] },
      { merchant: "Cloudflare Pro", expectedKey: "cloudflare", hueRange: [40, 56] },
      { merchant: "Vercel", expectedKey: "vercel", hueRange: [245, 275] },
      { merchant: "Claude Pro", expectedKey: "claude", hueRange: [30, 48] },
      { merchant: "ChatGPT", expectedKey: "openai", hueRange: [164, 184] },
      { merchant: "Cursor", expectedKey: "cursor", hueRange: [258, 278] },
      { merchant: "腾讯云", expectedKey: "tencent-cloud", hueRange: [246, 266] },
      { merchant: "华为云", expectedKey: "huawei-cloud", hueRange: [14, 28] },
    ];

    for (const item of v222Brands) {
      const theme = resolveBrandCardTheme(item.merchant);
      expect(theme.brandKey).toBe(item.expectedKey);
      expect(theme.isLightCard).toBe(false);
      expect(theme.brandHue >= item.hueRange[0] && theme.brandHue <= item.hueRange[1]).toBe(true);
      assertPureOklchTheme(item.merchant);

      const silhouette = resolveBrandSilhouette(item.merchant);
      expect(silhouette.kind).toBe("path");
      expect(silhouette.viewBox).toBe("0 0 24 24");
      expect((silhouette.path ?? "").length > 10).toBe(true);
    }
  });

  test("oklchContrastRatio math matches WCAG 2.1 canonical white-on-black (~21:1) and equal-color (1:1)", () => {
    const whiteBlack = oklchContrastRatio("oklch(1 0 0)", "oklch(0 0 0)");
    expect(whiteBlack > 20.9 && whiteBlack <= 21.01).toBe(true);

    const same = oklchContrastRatio("oklch(0.5 0.1 240)", "oklch(0.5 0.1 240)");
    expect(Math.abs(same - 1) < 1e-5).toBe(true);
  });
});
