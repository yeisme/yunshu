import { describe, expect, test } from "bun:test";
import { BANK_EMBLEM_KEYS, BANK_EMBLEMS } from "./bank-emblems";
import { BRANDS, recognizeBrand, type BrandKey } from "./brands";
import {
  CARD_NETWORK_OPTIONS,
  cardNetworkLabel,
  parseCardNetworkBadges,
  suggestCardNetwork,
} from "./card-networks";

const REQUIRED_BANK_KEYS = [
  "cmb",
  "icbc",
  "ccb",
  "abc",
  "boc",
  "bocom",
  "citic",
  "spdb",
  "cib",
  "cmbc",
  "pab",
  "ceb",
  "psbc",
  "huaxia",
  "cgb",
  "bankofbeijing",
  "bankofshanghai",
  "ningbobank",
  "unionpay",
  "futu",
  "tiger",
  "ibkr",
  "schwab",
] as const;

describe("bank-emblems & BRANDS integration", () => {
  test("provides 22+ distinct geometric SVG emblems wired into BRANDS", () => {
    expect(BANK_EMBLEM_KEYS.length >= 22).toBe(true);

    const uniquePaths = new Set<string>();
    for (const key of REQUIRED_BANK_KEYS) {
      const emblem = BANK_EMBLEMS[key];
      expect(Boolean(emblem)).toBe(true);
      expect(emblem.slug).toBe(key);
      expect(emblem.path.length > 20).toBe(true);
      expect(/^[0-9A-Fa-f]{6}$/.test(emblem.hex)).toBe(true);
      uniquePaths.add(emblem.path);

      const brand = BRANDS[key as BrandKey];
      expect(Boolean(brand)).toBe(true);
      expect(brand.icon !== null).toBe(true);
      expect(brand.icon?.path).toBe(emblem.path);
    }
    expect(uniquePaths.size).toBe(REQUIRED_BANK_KEYS.length);
  });

  test("recognizes bank aliases and resolves real SVG glyph icons", () => {
    const cmb = recognizeBrand("招行信用卡");
    expect(cmb.brand?.key).toBe("cmb");
    expect(cmb.brand?.icon?.path).toBe(BANK_EMBLEMS.cmb.path);

    const nbcb = recognizeBrand("宁波银行储蓄卡");
    expect(nbcb.brand?.key).toBe("ningbobank");
    expect(nbcb.brand?.icon?.path).toBe(BANK_EMBLEMS.ningbobank.path);

    const futu = recognizeBrand("moomoo 证券");
    expect(futu.brand?.key).toBe("futu");
    expect(futu.brand?.icon?.path).toBe(BANK_EMBLEMS.futu.path);
  });
});

describe("card-networks single and dual-brand parsing", () => {
  test("exports single and dual-brand network options", () => {
    const values = CARD_NETWORK_OPTIONS.map((o) => o.value);
    for (const expected of [
      "",
      "unionpay",
      "visa",
      "mastercard",
      "amex",
      "jcb",
      "discover",
      "unionpay_visa",
      "unionpay_mastercard",
      "unionpay_jcb",
      "unionpay_amex",
    ] as const) {
      expect(values.includes(expected)).toBe(true);
    }
  });

  test("parses empty, single, dual-brand, and unknown card networks safely", () => {
    expect(parseCardNetworkBadges("")).toEqual([]);
    expect(parseCardNetworkBadges(null)).toEqual([]);
    expect(parseCardNetworkBadges(undefined)).toEqual([]);
    expect(parseCardNetworkBadges("unknown_net")).toEqual([]);

    const single = parseCardNetworkBadges("unionpay");
    expect(single.map((b) => b.key)).toEqual(["unionpay"]);
    expect((single[0]?.icon.path.length ?? 0) > 10).toBe(true);

    const discover = parseCardNetworkBadges("discover");
    expect(discover.map((b) => b.key)).toEqual(["discover"]);

    const dualVisa = parseCardNetworkBadges("unionpay_visa");
    expect(dualVisa.map((b) => b.key)).toEqual(["unionpay", "visa"]);

    const dualMc = parseCardNetworkBadges("unionpay_mastercard");
    expect(dualMc.map((b) => b.key)).toEqual(["unionpay", "mastercard"]);

    const dualJcb = parseCardNetworkBadges("unionpay_jcb");
    expect(dualJcb.map((b) => b.key)).toEqual(["unionpay", "jcb"]);

    const dualAmex = parseCardNetworkBadges("unionpay_amex");
    expect(dualAmex.map((b) => b.key)).toEqual(["unionpay", "amex"]);
  });

  test("labels and suggests card networks appropriately", () => {
    expect(cardNetworkLabel("")).toBe("无");
    expect(cardNetworkLabel("unionpay_visa").includes("银联")).toBe(true);
    expect(cardNetworkLabel("unionpay_visa").includes("Visa")).toBe(true);
    expect(suggestCardNetwork("bank", "CNY")).toBe("unionpay");
    expect(suggestCardNetwork("bank", "USD")).toBe("visa");
    expect(suggestCardNetwork("card", "CNY")).toBe("unionpay_visa");
    expect(suggestCardNetwork("wallet", "CNY")).toBe("");
  });
});
