import type { SimpleIcon } from "simple-icons";
import { siAmericanexpress, siJcb, siMastercard, siVisa } from "simple-icons";
import { BANK_EMBLEMS } from "./bank-emblems";

export type SingleCardNetworkKey =
  | "unionpay"
  | "visa"
  | "mastercard"
  | "amex"
  | "jcb"
  | "discover";

export type CardNetworkValue =
  | ""
  | SingleCardNetworkKey
  | "unionpay_visa"
  | "unionpay_mastercard"
  | "unionpay_jcb"
  | "unionpay_amex";

export interface CardNetworkOption {
  value: CardNetworkValue;
  label: string;
  group: "none" | "single" | "dual";
}

export interface CardNetworkBadgeSpec {
  key: SingleCardNetworkKey;
  label: string;
  shortLabel: string;
  hex: string;
  icon: SimpleIcon;
}

const DISCOVER_EMBLEM: SimpleIcon = {
  title: "Discover",
  slug: "discover",
  hex: "FF6000",
  path: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm-5.5 6.8h2.9c2.2 0 3.7 1.3 3.7 3.2s-1.5 3.2-3.7 3.2H6.5V8.8Zm2 1.7v3h.9c1 0 1.7-.6 1.7-1.5s-.7-1.5-1.7-1.5h-.9Zm7.2-.9a2.4 2.4 0 1 1 0 4.8 2.4 2.4 0 0 1 0-4.8Z",
  source: "yunshu-card-networks",
  svg: "",
};

export const SINGLE_CARD_NETWORKS: Record<SingleCardNetworkKey, CardNetworkBadgeSpec> = {
  unionpay: {
    key: "unionpay",
    label: "中国银联",
    shortLabel: "银联",
    hex: BANK_EMBLEMS.unionpay.hex,
    icon: BANK_EMBLEMS.unionpay,
  },
  visa: {
    key: "visa",
    label: "Visa",
    shortLabel: "Visa",
    hex: siVisa.hex,
    icon: siVisa,
  },
  mastercard: {
    key: "mastercard",
    label: "Mastercard",
    shortLabel: "MC",
    hex: siMastercard.hex,
    icon: siMastercard,
  },
  amex: {
    key: "amex",
    label: "American Express",
    shortLabel: "Amex",
    hex: siAmericanexpress.hex,
    icon: siAmericanexpress,
  },
  jcb: {
    key: "jcb",
    label: "JCB",
    shortLabel: "JCB",
    hex: siJcb.hex,
    icon: siJcb,
  },
  discover: {
    key: "discover",
    label: "Discover",
    shortLabel: "Discover",
    hex: DISCOVER_EMBLEM.hex,
    icon: DISCOVER_EMBLEM,
  },
};

export const CARD_NETWORK_OPTIONS: readonly CardNetworkOption[] = [
  { value: "", label: "无卡组织", group: "none" },
  { value: "unionpay", label: "银联 UnionPay", group: "single" },
  { value: "visa", label: "Visa", group: "single" },
  { value: "mastercard", label: "Mastercard", group: "single" },
  { value: "amex", label: "American Express", group: "single" },
  { value: "jcb", label: "JCB", group: "single" },
  { value: "discover", label: "Discover", group: "single" },
  { value: "unionpay_visa", label: "银联 + Visa 双标", group: "dual" },
  { value: "unionpay_mastercard", label: "银联 + Mastercard 双标", group: "dual" },
  { value: "unionpay_jcb", label: "银联 + JCB 双标", group: "dual" },
  { value: "unionpay_amex", label: "银联 + Amex 双标", group: "dual" },
] as const;

const OPTION_LABEL_MAP: Record<string, string> = Object.fromEntries(
  CARD_NETWORK_OPTIONS.map((o) => [o.value, o.label]),
);

const ALIAS_TO_SINGLE: Record<string, SingleCardNetworkKey> = {
  unionpay: "unionpay",
  cup: "unionpay",
  "银联": "unionpay",
  visa: "visa",
  mastercard: "mastercard",
  mc: "mastercard",
  "万事达": "mastercard",
  amex: "amex",
  americanexpress: "amex",
  "运通": "amex",
  jcb: "jcb",
  discover: "discover",
};

/**
 * 解析单标 / 双标卡组织字符串为有序徽标数组。
 * 示例：
 * - "unionpay" -> [unionpay]
 * - "unionpay_visa" -> [unionpay, visa]
 * - "" / null -> []
 */
export function parseCardNetworkBadges(network: string | null | undefined): CardNetworkBadgeSpec[] {
  if (!network) return [];
  const raw = network.trim().toLowerCase();
  if (!raw) return [];
  const parts = raw.split(/[+_,/\s]+/).filter(Boolean);
  const seen = new Set<SingleCardNetworkKey>();
  const out: CardNetworkBadgeSpec[] = [];
  for (const part of parts) {
    const key = ALIAS_TO_SINGLE[part];
    if (key && !seen.has(key)) {
      seen.add(key);
      out.push(SINGLE_CARD_NETWORKS[key]);
    }
  }
  return out;
}

export function cardNetworkLabel(network: string | null | undefined): string {
  if (!network) return "无";
  const key = network.trim().toLowerCase();
  if (OPTION_LABEL_MAP[key]) return OPTION_LABEL_MAP[key];
  const badges = parseCardNetworkBadges(key);
  if (badges.length === 0) return network;
  return badges.map((b) => b.shortLabel).join(" + ");
}

/** 根据账户类型与币种建议默认卡组织（仅作为表单新建时的温和推荐）。 */
export function suggestCardNetwork(accountType: string, currency = "CNY"): CardNetworkValue {
  if (accountType === "bank") {
    return currency.toUpperCase() === "CNY" ? "unionpay" : "visa";
  }
  if (accountType === "card") {
    return currency.toUpperCase() === "CNY" ? "unionpay_visa" : "visa";
  }
  return "";
}
