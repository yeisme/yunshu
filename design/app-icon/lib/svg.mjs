// SVG 输出：与光栅渲染吃同一份 solveGlyph 结果，保证矢量源和位图产物是同一个几何。
import { solveGlyph } from "./geometry.mjs";

const n = (v) => {
  const s = (+v.toFixed(3)).toString();
  return s === "-0" ? "0" : s;
};

const rect = (r, fill) => `<rect x="${n(r.x)}" y="${n(r.y)}" width="${n(r.w)}" height="${n(r.h)}" rx="${n(r.r)}" fill="${fill}"/>`;

/** 满铺主图标（icon-source.svg）。 */
export function masterSVG(tokens) {
  const S = tokens.grid;
  const c = tokens.color;
  const g = solveGlyph(tokens.glyph, { k: 1, cx: S / 2, cy: S / 2 });
  const hw = tokens.plate["hairline-width"];
  const R = tokens.plate.radius;
  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}" viewBox="0 0 ${S} ${S}">`,
    `  <title>云枢 App Icon</title>`,
    `  <!-- 由 design/app-icon/make-icons.mjs 从 tokens.json 生成；要改图标请改 tokens.json，不要手改本文件 -->`,
    `  <!-- 底板：Apple 深灰，无渐变 -->`,
    `  ${rect({ x: 0, y: 0, w: S, h: S, r: R }, c.plate)}`,
    `  <!-- 发丝线描边，模拟 macOS 图标顶面：宽 ${hw}，落在底板内侧 -->`,
    `  <rect x="${n(hw / 2)}" y="${n(hw / 2)}" width="${n(S - hw)}" height="${n(S - hw)}" rx="${n(R - hw / 2)}" fill="none" stroke="${c.hairline}" stroke-opacity="${tokens.alpha.hairline}" stroke-width="${hw}"/>`,
    `  <!-- 轴心：系统蓝竖轴 -->`,
    `  ${rect(g.axis, c.axis)}`,
    `  <!-- 三条横杠：左端对齐，长度递减，纵向等距 -->`,
    ...g.bars.map((b, i) => `  ${rect(b, c[`bar-${i + 1}`])}`),
    `</svg>`,
    ``,
  ];
  return lines.join("\n");
}
