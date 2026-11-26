// 几何层：把 tokens.json 解算成“某个像素尺寸下的版面”。
// 不碰像素，只产出路径与矩形，渲染（raster）和 SVG 输出都吃同一份结果，不会各画各的。
import { Path } from "./raster.mjs";

const rad = (d) => (d * Math.PI) / 180;

/** 以圆心 (cx,cy)、半径 r，从 a0 到 a1（弧度，屏幕坐标里顺时针为正）追加三次贝塞尔近似，每段不超过 45°。 */
export function arcCubics(path, cx, cy, r, a0, a1) {
  const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 4) - 1e-9));
  const step = (a1 - a0) / n;
  const h = (4 / 3) * Math.tan(step / 4) * r;
  for (let i = 0; i < n; i++) {
    const t0 = a0 + i * step;
    const t1 = t0 + step;
    const x3 = cx + r * Math.cos(t1);
    const y3 = cy + r * Math.sin(t1);
    path.C(
      cx + r * Math.cos(t0) - h * Math.sin(t0),
      cy + r * Math.sin(t0) + h * Math.cos(t0),
      x3 + h * Math.sin(t1),
      y3 - h * Math.cos(t1),
      x3,
      y3,
    );
  }
}

/** 圆角矩形（圆角为标准圆弧），r 超过半边长时按胶囊处理。 */
export function roundedRect(x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  const p = new Path().M(x + r, y).L(x + w - r, y);
  arcCubics(p, x + w - r, y + r, r, -Math.PI / 2, 0);
  p.L(x + w, y + h - r);
  arcCubics(p, x + w - r, y + h - r, r, 0, Math.PI / 2);
  p.L(x + r, y + h);
  arcCubics(p, x + r, y + h - r, r, Math.PI / 2, Math.PI);
  p.L(x, y + r);
  arcCubics(p, x + r, y + r, r, Math.PI, (3 * Math.PI) / 2);
  return p.Z();
}

/**
 * 连续曲率圆角方形（macOS Big Sur 之后的图标外形，Figma “corner smoothing”）。
 * 每个角由 贝塞尔 → 圆弧 → 贝塞尔 构成，与直边 G1 连续；smoothing=0 时退化为普通圆角。
 * 参数含义见 Figma 的 squircle 文章：p=(1+s)R 是角占用的边长，a/b/c/d 为两段贝塞尔的控制距离。
 */
export function squirclePath(x, y, size, radius, smoothing) {
  const R = radius;
  let s = smoothing;
  let p = (1 + s) * R;
  const budget = size / 2;
  if (p > budget) {
    s = Math.min(s, budget / R - 1);
    p = Math.min(p, budget);
  }
  const arcMeasure = 90 * (1 - s);
  const arcLen = Math.sin(rad(arcMeasure / 2)) * R * Math.SQRT2;
  const alpha = (90 - arcMeasure) / 2;
  const c = R * Math.tan(rad(alpha / 2)) * Math.cos(rad(45 * s));
  const d = c * Math.tan(rad(45 * s));
  const b = (p - arcLen - c - d) / 3;
  const a = 2 * b;

  // 右上角，局部坐标：起点 (W-p,0)，终点 (W,p)
  const W = size;
  const t0 = rad(45 * s);
  const t1 = t0 + rad(arcMeasure);
  const hArc = (4 / 3) * Math.tan(rad(arcMeasure) / 4) * R;
  const S0 = [W - p, 0];
  const P3 = [S0[0] + a + b + c, d];
  const P4 = [P3[0] + arcLen, P3[1] + arcLen];
  const corner = [
    [S0[0] + a, 0, S0[0] + a + b, 0, P3[0], P3[1]],
    [P3[0] + hArc * Math.cos(t0), P3[1] + hArc * Math.sin(t0), P4[0] - hArc * Math.cos(t1), P4[1] - hArc * Math.sin(t1), P4[0], P4[1]],
    [P4[0] + d, P4[1] + c, P4[0] + d, P4[1] + b + c, P4[0] + d, P4[1] + a + b + c],
  ];
  // 绕方形中心顺时针转 90°：(x,y) → (W-y, x)
  const rot = (pt, k) => {
    let [px, py] = pt;
    for (let i = 0; i < k; i++) [px, py] = [W - py, px];
    return [px, py];
  };
  const path = new Path().M(...S0);
  for (let k = 0; k < 4; k++) {
    if (k > 0) path.L(...rot(S0, k));
    for (const seg of corner) {
      const pts = [rot([seg[0], seg[1]], k), rot([seg[2], seg[3]], k), rot([seg[4], seg[5]], k)];
      path.C(pts[0][0], pts[0][1], pts[1][0], pts[1][1], pts[2][0], pts[2][1]);
    }
  }
  return path.Z().translate(x, y);
}

/** 主图标字形（蓝轴 + 三条递减横杠）。k = 每个设计网格单位对应的像素；snap 时全部取整到像素格。 */
export function solveGlyph(g, { k, cx, cy, snap = false, minStroke = 0, minGap = 0 }) {
  let tBar = g["stroke-bar"] * k;
  let tAxis = g["stroke-axis"] * k;
  let gap = g.gap * k;
  let pitch = g.pitch * k;
  let lens = g.length.map((l) => l * k);
  if (snap) {
    tBar = Math.max(Math.round(tBar), minStroke, 1);
    tAxis = Math.max(Math.round(tAxis), minStroke, 1);
    gap = Math.max(Math.round(gap), minGap, 1);
    pitch = Math.max(Math.round(pitch), tBar + minGap);
    lens = lens.map((l) => Math.max(Math.round(l), tBar));
    for (let i = 1; i < lens.length; i++) if (lens[i] >= lens[i - 1]) lens[i] = Math.max(tBar, lens[i - 1] - 1);
  }
  const H = 2 * pitch + tBar;
  const W = tAxis + gap + lens[0];
  let x0 = cx - W / 2;
  let y0 = cy - H / 2;
  if (snap) {
    x0 = Math.round(x0);
    y0 = Math.round(y0);
  }
  return {
    bbox: { x: x0, y: y0, w: W, h: H },
    axis: { x: x0, y: y0, w: tAxis, h: H, r: tAxis / 2 },
    bars: lens.map((w, i) => ({ x: x0 + tAxis + gap, y: y0 + i * pitch, w, h: tBar, r: tBar / 2 })),
  };
}

/** 按像素尺寸取尺寸档。 */
export function tierFor(tokens, px) {
  return tokens.tiers.find((t) => px <= t["max-px"]) ?? tokens.tiers[tokens.tiers.length - 1];
}

/**
 * 解算版面。kind：
 *  - "master"：满铺圆角方形（Windows / Linux / mygo 默认图标源）
 *  - "macos" ：Big Sur 模板（留白 + 连续曲率外形 + 投影），Dock 与 Finder 用
 *  - "glyph" ：只有字形（菜单栏模板图）
 */
export function layoutFor(tokens, kind, S) {
  const grid = tokens.grid;
  const tier = tierFor(tokens, S);
  if (kind === "glyph") {
    const m = tokens.menubar;
    const Hm = 2 * tokens.glyph.pitch + tokens.glyph["stroke-bar"];
    const k = (S * m.fill) / Hm;
    return {
      kind,
      S,
      tier: { id: "menubar" },
      plate: null,
      shadow: null,
      hairline: null,
      glyph: solveGlyph(tokens.glyph, { k, cx: S / 2, cy: S / 2, snap: m.snap, minStroke: m["min-stroke"], minGap: m["min-gap"] }),
    };
  }
  const isMac = kind === "macos";
  const body = isMac ? S * (tier["body-ratio"] ?? tokens.macos.body / grid) : S;
  const off = (S - body) / 2;
  const plate = isMac
    ? { shape: "squircle", x: off, y: off, size: body, r: tokens.macos["radius-ratio"] * body, smoothing: tokens.macos.smoothing }
    : { shape: "rrect", x: 0, y: 0, size: S, r: (tokens.plate.radius * S) / grid };
  const hw = (tokens.plate["hairline-width"] * body) / grid;
  return {
    kind,
    S,
    tier,
    plate,
    shadow: isMac && tier.shadow > 0
      ? {
          dy: (tokens.macos.shadow.dy * S) / grid,
          sigma: (tokens.macos.shadow.blur / 2) * (S / grid),
          opacity: tokens.macos.shadow.opacity * tier.shadow,
        }
      : null,
    hairline: tier.hairline && hw >= 0.25 ? { width: hw } : null,
    glyph: solveGlyph(tokens.glyph, {
      k: (body / grid) * tier["glyph-scale"],
      cx: S / 2,
      cy: S / 2,
      snap: tier.snap,
      minStroke: tier["min-stroke"],
      minGap: tier["min-gap"],
    }),
  };
}

/** 版面里的底板路径；inset > 0 时给出向内收缩后的同形路径（画发丝线用）。 */
export function platePath(plate, inset = 0) {
  if (plate.shape === "squircle") {
    return squirclePath(plate.x + inset, plate.y + inset, plate.size - 2 * inset, Math.max(0, plate.r - inset), plate.smoothing);
  }
  return roundedRect(plate.x + inset, plate.y + inset, plate.size - 2 * inset, plate.size - 2 * inset, Math.max(0, plate.r - inset));
}
