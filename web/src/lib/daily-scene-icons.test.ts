import { describe, expect, test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { siGoogle, siWeread } from "simple-icons";
import { BRAND_EMBLEM_KEYS, BRAND_EMBLEMS } from "./brand-emblems";
import { BRANDS, recognizeBrand, type BrandKey } from "./brands";
import {
  DAILY_SCENE_ICONS,
  DAILY_SCENE_TONE_STYLES,
  getDailySceneByKey,
  matchDailyScene,
} from "./daily-scene-icons";
import { ThemeProvider } from "./theme";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { EntityAvatar } from "@/components/yunshu/EntityAvatar";
import { EntityIconPicker } from "@/components/yunshu/EntityIconPicker";

function renderWithTheme(node: ReactElement): string {
  const g = globalThis as Record<string, unknown>;
  const hadWindow = "window" in g;
  const hadDocument = "document" in g;
  const prevWindow = g.window;
  const prevDocument = g.document;

  g.window = {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  g.document = {
    documentElement: { dataset: {}, classList: { toggle() {}, add() {}, remove() {} } },
  };
  try {
    return renderToStaticMarkup(createElement(ThemeProvider, null, node));
  } finally {
    if (hadWindow) g.window = prevWindow;
    else delete g.window;
    if (hadDocument) g.document = prevDocument;
    else delete g.document;
  }
}

describe("brand vector emblems (Google One + 27 domestic/cloud/SaaS brands)", () => {
  test("Google One resolves to real siGoogle icon across all aliases", () => {
    for (const alias of ["Google One", "Google Storage", "Google Play", "Google Workspace", "Google Fi", "Google Drive"]) {
      const m = recognizeBrand(alias);
      expect(m.brand?.key).toBe("google-one");
      expect(m.brand?.icon?.path).toBe(siGoogle.path);
    }

    const html = renderWithTheme(createElement(BrandIcon, { merchant: "Google One" }));
    expect(html.includes('data-brand-tier="glyph"')).toBe(true);
    expect(html.includes(siGoogle.path)).toBe(true);
  });

  test("WeRead resolves to official siWeread vector icon", () => {
    const m = recognizeBrand("微信读书会员");
    expect(m.brand?.key).toBe("weread");
    expect(m.brand?.icon?.path).toBe(siWeread.path);
  });

  test("GreenCloudVPS and all 27 custom brand emblems have distinct valid SVG paths wired into BRANDS", () => {
    expect(BRAND_EMBLEM_KEYS.length >= 25).toBe(true);

    const uniquePaths = new Set<string>();
    for (const key of BRAND_EMBLEM_KEYS) {
      const emblem = BRAND_EMBLEMS[key];
      expect(emblem.slug).toBe(key);
      expect(emblem.path.length > 20).toBe(true);
      expect(/^[0-9A-Fa-f]{6}$/.test(emblem.hex)).toBe(true);
      uniquePaths.add(emblem.path);

      const brand = BRANDS[key as BrandKey];
      expect(Boolean(brand)).toBe(true);
      expect(brand.icon?.path).toBe(emblem.path);
    }
    expect(uniquePaths.size).toBe(BRAND_EMBLEM_KEYS.length);

    const merchantExpectations: [string, BrandKey][] = [
      ["GreenCloudVPS", "greencloudvps"],
      ["绿云", "greencloudvps"],
      ["腾讯云", "tencent-cloud"],
      ["OpenAI API", "openai"],
      ["ChatGPT Plus", "openai"],
      ["AWS", "aws"],
      ["Microsoft 365", "microsoft365"],
      ["Adobe Creative Cloud", "adobe"],
      ["WPS", "wps"],
      ["飞书文档", "feishu"],
      ["钉钉", "dingtalk"],
      ["语雀", "yuque"],
      ["夸克网盘", "quark"],
      ["阿里云盘", "aliyunpan"],
      ["中国移动", "china-mobile"],
      ["中国联通", "china-unicom"],
      ["中国电信", "china-telecom"],
      ["国家电网", "state-grid"],
      ["自如租房", "ziroom"],
      ["滴滴", "didi"],
      ["京东商城", "jd"],
      ["盒马鲜生", "hema"],
      ["拼多多", "pinduoduo"],
      ["爱奇艺VIP", "iqiyi"],
      ["优酷VIP", "youku"],
      ["腾讯视频VIP", "tencent-video"],
      ["QQ音乐", "qq-music"],
      ["瑞幸咖啡", "luckin"],
      ["顺丰速运", "sf-express"],
    ];

    for (const [merchant, expectedKey] of merchantExpectations) {
      const m = recognizeBrand(merchant);
      expect(m.brand?.key).toBe(expectedKey);
      expect(Boolean(m.brand?.icon?.path)).toBe(true);
    }
  });
});

describe("daily-scene semantic icons & BrandIcon/EntityAvatar/Picker integration", () => {
  test("defines at least 24 unique daily scene icons with tokenized CSS var tones", () => {
    expect(DAILY_SCENE_ICONS.length >= 24).toBe(true);
    const keys = new Set(DAILY_SCENE_ICONS.map((s) => s.key));
    expect(keys.size).toBe(DAILY_SCENE_ICONS.length);

    for (const scene of DAILY_SCENE_ICONS) {
      const tone = DAILY_SCENE_TONE_STYLES[scene.tone];
      expect(tone.fg.startsWith("var(--")).toBe(true);
      expect(tone.bg.startsWith("var(--")).toBe(true);
      expect(getDailySceneByKey(scene.key)?.key).toBe(scene.key);
    }
  });

  test("matches everyday Chinese merchants to expected daily scenes", () => {
    const cases: [string, string][] = [
      ["燃气费", "gas"],
      ["煤气费", "gas"],
      ["北京天然气缴费", "gas"],
      ["水费", "water"],
      ["自来水公司", "water"],
      ["小区物业费", "housing"],
      ["冬季供暖费", "housing"],
      ["家庭宽带网费", "broadband"],
      ["手机话费充值", "phone"],
      ["公司食堂", "canteen"],
      ["楼下面馆", "canteen"],
      ["沙县小吃", "canteen"],
      ["手冲咖啡馆", "coffee"],
      ["街角奶茶店", "coffee"],
      ["生鲜买菜", "grocery"],
      ["社区便利店", "grocery"],
      ["停车", "parking"],
      ["地下停车场缴费", "parking"],
      ["高速ETC过路费", "fuel"],
      ["地铁通勤一卡通", "transit"],
      ["高铁车票", "flight"],
      ["协和医院门诊", "medical"],
      ["益丰药店买药", "medical"],
      ["楼下理发店", "haircut"],
      ["游泳健身馆", "fitness"],
      ["爱宠宠物医院", "pet"],
      ["新华书店购书", "book"],
      ["同城闪送快递", "parcel"],
      ["朋友结婚红包", "gift"],
      ["万达影院电影票", "movie"],
      ["月度工资发放", "salary"],
    ];

    for (const [merchant, expectedKey] of cases) {
      expect(matchDailyScene(merchant)?.key).toBe(expectedKey);
    }

    expect(matchDailyScene("")).toBe(null);
    expect(matchDailyScene("   ")).toBe(null);
    expect(matchDailyScene("未登记街边小铺")).toBe(null);
  });

  test("BrandIcon renders Soft Duotone scene tier for non-brand daily scenes", () => {
    for (const [merchant, key] of [
      ["燃气费", "gas"],
      ["公司食堂", "canteen"],
      ["楼下面馆", "canteen"],
      ["水费", "water"],
      ["停车", "parking"],
      ["物业费", "housing"],
    ] as const) {
      const html = renderWithTheme(createElement(BrandIcon, { merchant }));
      expect(html.includes('data-brand-tier="scene"')).toBe(true);
      expect(html.includes(`data-daily-scene="${key}"`)).toBe(true);
      expect(html.includes('data-brand-registered="true"')).toBe(true);
    }
  });

  test("EntityAvatar and EntityIconPicker support scene:<key> presets under 日常场景", () => {
    const avatarHtml = renderWithTheme(
      createElement(EntityAvatar, {
        appearance: { icon_mode: "preset", icon_value: "scene:gas", card_style: "auto" },
        fallbackQuery: "燃气费",
      }),
    );
    expect(avatarHtml.includes('data-avatar-mode="scene"')).toBe(true);
    expect(avatarHtml.includes('data-daily-scene="gas"')).toBe(true);
    expect(avatarHtml.includes('data-brand-registered="true"')).toBe(true);

    const pickerHtml = renderWithTheme(
      createElement(EntityIconPicker, {
        entityType: "subscription",
        value: { icon_mode: "preset", icon_value: "scene:canteen", card_style: "auto" },
        onChange: () => {},
      }),
    );
    expect(pickerHtml.includes("entity-icon-preset-tab-daily")).toBe(true);
    expect(pickerHtml.includes("日常场景")).toBe(true);
    expect(pickerHtml.includes("entity-icon-preset-group-daily")).toBe(true);
    expect(pickerHtml.includes("entity-icon-preset-daily-canteen")).toBe(true);
  });
});
