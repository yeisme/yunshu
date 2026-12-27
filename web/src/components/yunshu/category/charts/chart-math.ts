import { currencyScale } from "@/lib/format";
/**
 * Pure geometry and formatting rules shared by the category charts. No React and no DOM, so each
 * rule is unit-tested on its own (chart-math.test.ts).
 */

/** Signed meaning of a change: spending up is bad news, income up is good news. */
export type DeltaTone = "positive" | "negative" | "neutral";

export function deltaTone(delta: number | null | undefined, direction: "expense" | "income"): DeltaTone {
  if (delta == null || !Number.isFinite(delta) || delta === 0) return "neutral";
  return (direction === "expense") === (delta < 0) ? "positive" : "negative";
}

/**
 * Phone heat-cell amount: whole yuan without grouping below 10k (4 digits ≈ 27px), "2.4万" above,
 * so an 11px figure still fits a ~32px cell.
 */
export function phoneCellAmount(minor: number, currency = "CNY"): string {
  const yuan = Math.abs(minor) / currencyScale(currency);
  return yuan >= 10000 ? `${(yuan / 10000).toFixed(1)}万` : String(Math.round(yuan));
}

/**
 * Polyline point lists for a row sparkline. Months without source coverage break the line rather
 * than drawing a fake zero; coordinates are rounded to 0.1px.
 */
export function sparklineSegments(
  series: ReadonlyArray<{ covered: boolean; amountMinor: number | null }>,
  peakMinor: number,
  width: number,
  height: number,
): string[] {
  const peak = peakMinor > 0 ? peakMinor : 1;
  const stepX = series.length > 1 ? (width - 4) / (series.length - 1) : 0;
  const segments: string[] = [];
  let current: string[] = [];
  series.forEach((pt, idx) => {
    if (!pt.covered || pt.amountMinor == null) {
      if (current.length > 0) {
        segments.push(current.join(" "));
        current = [];
      }
      return;
    }
    const x = 2 + idx * stepX;
    const y = height - 2 - Math.round((pt.amountMinor / peak) * (height - 5));
    current.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  });
  if (current.length > 0) segments.push(current.join(" "));
  return segments;
}

/** Median of a numeric sample; even-length samples average the middle pair, rounded. Null below 1 item. */
export function roundedMedian(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

/** Label offset from a bubble centre (dy is the text baseline). Added to the real cx / cy at render time. */
export interface ScatterLabelSlot {
  dx: number;
  dy: number;
  anchor: "start" | "end" | "middle";
}

/**
 * Narrow-screen scatter label placement. Bubbles go largest first; each takes the first of
 * right / left / above / below (then the four diagonals) that overlaps no placed label, no other
 * bubble, stays inside the plot, and sits closer to its own bubble than to any neighbour. When all
 * eight collide the bubble gets no label (null): tapping it still drills down, and the chips under
 * the chart reach it too. At 360px, ten bubbles share ~200px, so without this the names pile up.
 */
export function layoutScatterLabels(
  pts: ReadonlyArray<{ id: string; name: string; cx: number; cy: number; r: number }>,
  plot: { x0: number; x1: number; y0: number; y1: number },
): Map<string, ScatterLabelSlot | null> {
  type Box = { l: number; r: number; t: number; b: number };
  const PAD = 2;
  const hit = (a: Box, b: Box) => a.l < b.r + PAD && a.r + PAD > b.l && a.t < b.b + PAD && a.b + PAD > b.t;
  const textW = (name: string) => [...name].reduce((w, ch) => w + (ch.charCodeAt(0) > 0xff ? 11 : 6.5), 0);
  const circles: Box[] = pts.map((p) => ({ l: p.cx - p.r, r: p.cx + p.r, t: p.cy - p.r, b: p.cy + p.r }));
  const placed: Box[] = [];
  const out = new Map<string, ScatterLabelSlot | null>();
  for (const p of pts) {
    const w = textW(p.name);
    const mk = (anchor: ScatterLabelSlot["anchor"], x: number, baseline: number): [ScatterLabelSlot, Box] => {
      const l = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
      return [{ dx: x - p.cx, dy: baseline - p.cy, anchor }, { l, r: l + w, t: baseline - 10, b: baseline + 3 }];
    };
    const cands = [
      mk("start", p.cx + p.r + 4, p.cy + 3.5),
      mk("end", p.cx - p.r - 4, p.cy + 3.5),
      mk("middle", p.cx, p.cy - p.r - 4),
      mk("middle", p.cx, p.cy + p.r + 13),
      // 四个斜角：正右 / 正左 / 正上 / 正下都被占时再试
      mk("start", p.cx + p.r * 0.7 + 3, p.cy - p.r * 0.7 - 3),
      mk("start", p.cx + p.r * 0.7 + 3, p.cy + p.r * 0.7 + 12),
      mk("end", p.cx - p.r * 0.7 - 3, p.cy - p.r * 0.7 - 3),
      mk("end", p.cx - p.r * 0.7 - 3, p.cy + p.r * 0.7 + 12),
    ];
    // 标签框到某气泡圆心的最短距离：标签必须离「自己的」气泡最近，否则读者会把名字读到邻居头上
    const gap = (box: Box, q: { cx: number; cy: number }) =>
      Math.hypot(Math.max(box.l - q.cx, 0, q.cx - box.r), Math.max(box.t - q.cy, 0, q.cy - box.b));
    const pick = cands.find(([, box]) => {
      if (box.l < plot.x0 || box.r > plot.x1 + 8 || box.t < plot.y0 - 12 || box.b > plot.y1 + 4) return false;
      if (placed.some((o) => hit(box, o))) return false;
      if (circles.some((c, i) => pts[i]!.id !== p.id && hit(box, c))) return false;
      const own = gap(box, p);
      return !pts.some((q) => q.id !== p.id && gap(box, q) < own);
    });
    if (pick) placed.push(pick[1]);
    out.set(p.id, pick ? pick[0] : null);
  }
  return out;
}
