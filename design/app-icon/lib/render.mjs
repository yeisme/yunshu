// 渲染层：版面 → 画布。master / macos / glyph 三种外形共用同一条绘制流程。
import { Canvas, hex, pathCoverage, gaussianBlur } from "./raster.mjs";
import { layoutFor, platePath, roundedRect } from "./geometry.mjs";

const rr = (r) => roundedRect(r.x, r.y, r.w, r.h, r.r);

/**
 * @param {object} tokens
 * @param {"master"|"macos"|"glyph"} kind
 * @param {number} S 画布边长（像素）
 * @param {{dev?:boolean}} [opts] dev：把蓝轴换成 axis-dev，开发版 Dock 图标一眼可辨
 */
export function renderIcon(tokens, kind, S, opts = {}) {
  const L = layoutFor(tokens, kind, S);
  const col = tokens.color;
  const cv = new Canvas(S, S);

  if (kind === "glyph") {
    const ink = hex(col["template-ink"]);
    const a = tokens.alpha["template-bars"];
    cv.fillPath(rr(L.glyph.axis), ink, 1);
    L.glyph.bars.forEach((b, i) => cv.fillPath(rr(b), ink, a[i]));
    return { canvas: cv, layout: L };
  }

  if (L.shadow) {
    const moved = platePath(L.plate).translate(0, L.shadow.dy);
    const mask = gaussianBlur(pathCoverage(moved, S, S), S, S, L.shadow.sigma);
    cv.fillMask(mask, hex(col.shadow), L.shadow.opacity);
  }
  const outer = pathCoverage(platePath(L.plate), S, S);
  cv.fillMask(outer, hex(col.plate), 1);
  if (L.hairline) {
    const inner = pathCoverage(platePath(L.plate, L.hairline.width), S, S);
    const ring = new Float32Array(outer.length);
    for (let i = 0; i < ring.length; i++) ring[i] = Math.max(0, outer[i] - inner[i]);
    cv.fillMask(ring, hex(col.hairline), tokens.alpha.hairline);
  }
  cv.fillPath(rr(L.glyph.axis), hex(opts.dev ? col["axis-dev"] : col.axis));
  const bars = ["bar-1", "bar-2", "bar-3"];
  L.glyph.bars.forEach((b, i) => cv.fillPath(rr(b), hex(col[bars[i]])));
  return { canvas: cv, layout: L };
}
