import { expect, test } from "bun:test";
import { ambientForMerchant, hexToOklch, NEUTRAL_TINT, writeAmbient } from "./ambient";
import { merchantSwatchIndex } from "./brand-swatch";
import { hashMerchantSwatch } from "@/components/yunshu/BrandIcon";

test("all eight Appendix D tints retain BrandIcon's zero-based merchant mapping", () => {
  const rows = [
    ["小铺4", 247.5, 0.076, 0.038], ["小铺7", 186.4, 0.085, 0.043],
    ["小铺2", 277.0, 0.085, 0.045], ["小铺5", 2.4, 0.085, 0.045],
    ["小铺0", 37.3, 0.085, 0.045], ["小铺3", 151.3, 0.085, 0.045],
    ["小铺6", 242.7, 0.085, 0.045], ["小铺1", 285.8, 0.015, 0.007],
  ] as const;
  rows.forEach(([name, h, c, cd], i) => {
    expect(ambientForMerchant(name)).toEqual({ h, c, cd });
    expect(merchantSwatchIndex(name)).toBe(i);
    expect(hashMerchantSwatch(name)).toBe("var(--brand-swatch-" + (i + 1) + ")");
  });
  expect(merchantSwatchIndex("  ＦＯＯ ")).toBe(merchantSwatchIndex("foo"));
});

test("brand colors derive numeric hues and capped chroma; achromatic and missing brands are neutral", () => {
  expect(hexToOklch("bad")).toBe(null);
  for (const [hex, hue] of [["D97757", 38.8], ["1DB954", 148.9]] as const) {
    expect(Math.round(hexToOklch(hex)!.h * 10) / 10).toBe(hue);
  }
  for (const [name, h] of [["Claude", 38.8], ["Netflix", 28], ["iCloud", 252.5]] as const) {
    expect(ambientForMerchant(name)).toEqual({ h, c: 0.085, cd: 0.045 });
  }
  for (const name of [null, undefined, "  ", "X"]) expect(ambientForMerchant(name)).toEqual(NEUTRAL_TINT);
});

test("ambient writes only the requested slot's numeric variables", () => {
  const props: Record<string, string> = {};
  const el = { style: { setProperty(key: string, v: string) { props[key] = v; } } } as HTMLElement;
  writeAmbient(el, "b", ambientForMerchant("小铺4"));
  expect(props).toEqual({ "--ambient-b-h": "247.5", "--ambient-b-c": "0.076", "--ambient-b-cd": "0.038" });
});
