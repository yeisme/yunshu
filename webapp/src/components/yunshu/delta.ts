export type DeltaState = "up" | "down" | "flat" | "not_comparable";

/** 把口径层的 comparison 翻成徽章状态。 */
export function deltaStateOf(c: { state: string; delta_minor: number | null }): DeltaState {
  if (c.state !== "comparable" && c.state !== "zero_base") return "not_comparable";
  const d = c.delta_minor ?? 0;
  return d > 0 ? "up" : d < 0 ? "down" : "flat";
}
