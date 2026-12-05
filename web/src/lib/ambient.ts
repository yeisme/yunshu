// ambient.ts：品牌 → 漆面。只输出数字（色相 h、浅色彩度 c、深色彩度 cd），绝不输出颜色字符串。
import { recognizeBrand } from "@/lib/brands";
import { merchantSwatchIndex } from "@/lib/brand-swatch";

export interface AmbientTint {
  readonly h: number;
  readonly c: number;
  readonly cd: number;
}

const LIGHT_CAP = 0.085;
const DARK_CAP = 0.045;
export const NEUTRAL_TINT: AmbientTint = { h: 60, c: 0, cd: 0 };

/** 8 个确定性色板（style.css 浅色 --brand-swatch-1..8）的 OKLCH 实算值，附录 D。 */
const SWATCH_TINTS: readonly AmbientTint[] = [
  { h: 247.5, c: 0.076, cd: 0.038 },
  { h: 186.4, c: 0.085, cd: 0.043 },
  { h: 277.0, c: 0.085, cd: 0.045 },
  { h: 2.4, c: 0.085, cd: 0.045 },
  { h: 37.3, c: 0.085, cd: 0.045 },
  { h: 151.3, c: 0.085, cd: 0.045 },
  { h: 242.7, c: 0.085, cd: 0.045 },
  { h: 285.8, c: 0.015, cd: 0.007 },
];

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** 6 位十六进制（无前缀，来自 brands 数据）→ OKLCH；非法输入返回 null。 */
export function hexToOklch(hex6: string): { l: number; c: number; h: number } | null {
  if (!/^[0-9a-f]{6}$/i.test(hex6)) return null;
  const n = Number.parseInt(hex6, 16);
  const r = toLinear(((n >> 16) & 255) / 255);
  const g = toLinear(((n >> 8) & 255) / 255);
  const b = toLinear((n & 255) / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    c: Math.hypot(A, B),
    h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360,
  };
}

function clampTint(h: number, c: number): AmbientTint {
  if (c < 0.02) return NEUTRAL_TINT; // X / GitHub / Apple 这类近无彩品牌 → 石墨漆
  return { h: Math.round(h * 10) / 10, c: Math.min(c, LIGHT_CAP), cd: Math.min(c * 0.5, DARK_CAP) };
}

export function ambientForMerchant(merchant: string | null | undefined): AmbientTint {
  const hex = recognizeBrand(merchant).brand?.hex;
  const o = hex ? hexToOklch(hex) : null;
  if (o) return clampTint(o.h, o.c);
  if (merchant && merchant.trim()) return SWATCH_TINTS[merchantSwatchIndex(merchant)] ?? NEUTRAL_TINT;
  return NEUTRAL_TINT;
}

/** 只写数字型变量（a11y 运行时扫描不会命中）。 */
export function writeAmbient(el: HTMLElement, slot: "a" | "b", t: AmbientTint): void {
  el.style.setProperty(`--ambient-${slot}-h`, t.h.toFixed(1));
  el.style.setProperty(`--ambient-${slot}-c`, t.c.toFixed(3));
  el.style.setProperty(`--ambient-${slot}-cd`, t.cd.toFixed(3));
}
