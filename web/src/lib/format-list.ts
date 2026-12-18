/**
 * 有上限的列表文案（UI-SYSTEM-V3 §2.2 反文字墙）：
 * 超过 max 项时只列前 max 项，其余写成「等 N 项」，绝不把一组对象无上限地拼成一句话。
 *
 *   formatList(["微信", "支付宝"])                     → "微信、支付宝"
 *   formatList(["a", "b", "c", "d", "e"])              → "a、b、c 等 5 项"
 *   formatList(names, { max: 2, unit: "个来源" })      → "a、b 等 5 个来源"
 */
export function formatList(
  items: readonly (string | null | undefined)[],
  { max = 3, separator = "、", unit = "项" }: { max?: number; separator?: string; unit?: string } = {},
): string {
  const clean = items.map((item) => (item ?? "").trim()).filter((item) => item.length > 0);
  const limit = Math.max(1, Math.floor(max));
  if (clean.length <= limit) return clean.join(separator);
  return `${clean.slice(0, limit).join(separator)} 等 ${clean.length} ${unit}`;
}
