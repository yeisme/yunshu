import { describe, expect, test } from "bun:test";
import { BRAND_LIST, BRANDS, brandContrastColor, brandSurfaceBg, normalizeMerchant, recognizeBrand } from "./brands";

describe("brands registry & recognition", () => {
  test("contains at least 125 registered brands with unique keys", () => {
    expect(BRAND_LIST.length >= 125).toBe(true);
    const keys = new Set(BRAND_LIST.map((b) => b.key));
    expect(keys.size).toBe(BRAND_LIST.length);
  });

  test("no duplicate normalized aliases across brands", () => {
    const seen = new Map<string, string>();
    const collisions: string[] = [];
    for (const b of BRAND_LIST) {
      for (const candidate of [b.name, ...b.aliases]) {
        const norm = normalizeMerchant(candidate);
        if (!norm) continue;
        const prev = seen.get(norm);
        if (prev && prev !== b.key) {
          collisions.push(`${norm}: ${prev} vs ${b.key}`);
        } else {
          seen.set(norm, b.key);
        }
      }
    }
    expect(collisions).toEqual([]);
  });

  test("recognizes Chinese banks, AI/SaaS, EV and retail merchants accurately", () => {
    expect(recognizeBrand("招商银行信用卡").brand?.key).toBe("cmb");
    expect(recognizeBrand("中国工商银行手机银行").brand?.key).toBe("icbc");
    expect(recognizeBrand("Claude Pro").brand?.key).toBe("claude");
    expect(recognizeBrand("ChatGPT Plus").brand?.key).toBe("openai");
    expect(recognizeBrand("DeepSeek API").brand?.key).toBe("deepseek");
    expect(recognizeBrand("Cursor Pro").brand?.key).toBe("cursor");
    expect(recognizeBrand("瑞幸咖啡（中关村店）").brand?.key).toBe("luckin");
    expect(recognizeBrand("蔚来NIO Power充电").brand?.key).toBe("nio");
    expect(recognizeBrand("百度网盘会员").brand?.key).toBe("baidu");
    expect(recognizeBrand("汇丰银行卓越理财").brand?.key).toBe("hsbc");
    expect(recognizeBrand("渣打银行信用卡").brand?.key).toBe("standardchartered");
    expect(recognizeBrand("Amex Platinum").brand?.key).toBe("amex");
    expect(recognizeBrand("中国国航").brand?.key).toBe("airchina");
    expect(recognizeBrand("东方航空").brand?.key).toBe("ceair");
    expect(recognizeBrand("南方航空").brand?.key).toBe("csair");
    expect(recognizeBrand("Google One").brand?.key).toBe("google-one");
    expect(recognizeBrand("Cloudflare Workers").brand?.key).toBe("cloudflare");
    expect(recognizeBrand("Cloudflare Pro").brand?.key).toBe("cloudflare");
    expect(recognizeBrand("中国联通").brand?.key).toBe("china-unicom");
    expect(recognizeBrand("中国电信").brand?.key).toBe("china-telecom");
    expect(recognizeBrand("RackNerd VPS（洛杉矶）").brand?.key).toBe("racknerd");
    expect(recognizeBrand("搬瓦工 VPS（CN2 GIA）").brand?.key).toBe("bandwagonhost");
    expect(recognizeBrand("VPS 云主机").brand?.key).toBe("vps-cloud");
    expect(recognizeBrand("Vultr VPS").brand?.key).toBe("vultr");
    expect(recognizeBrand("华为云").brand?.key).toBe("huawei-cloud");
    expect(recognizeBrand("华为商城").brand?.key).toBe("huawei");
    expect(recognizeBrand("未登记的街边小店").brand).toBe(null);
  });

  test("light/dark contrast helpers protect high-luminance and near-black hexes", () => {
    expect(brandContrastColor(BRANDS.apple.hex, true)).toBe("var(--foreground)");
    expect(brandContrastColor("FFC300", false).includes("color-mix")).toBe(true);
    expect(brandSurfaceBg("FFC300", false, "initial").includes("color-mix")).toBe(true);
  });
});
