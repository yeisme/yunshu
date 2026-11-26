// 零依赖的小型抗锯齿光栅器：路径 → 精确面积覆盖率 → 预乘合成。
// 覆盖率用“有符号面积累加”（与 font-rs / stb_truetype 同一思路），
// 对不自交的多边形给出精确的像素面积，不靠超采样，结果逐位可复现。

export const KAPPA = 0.5522847498307936;

const fmt = (v, digits) => {
  const s = (+v.toFixed(digits)).toString();
  return s === "-0" ? "0" : s;
};

export class Path {
  constructor() {
    this.cmds = [];
  }
  M(x, y) {
    this.cmds.push(["M", x, y]);
    return this;
  }
  L(x, y) {
    this.cmds.push(["L", x, y]);
    return this;
  }
  C(x1, y1, x2, y2, x, y) {
    this.cmds.push(["C", x1, y1, x2, y2, x, y]);
    return this;
  }
  Z() {
    this.cmds.push(["Z"]);
    return this;
  }
  translate(dx, dy) {
    const p = new Path();
    for (const c of this.cmds) {
      if (c[0] === "Z") p.cmds.push(["Z"]);
      else p.cmds.push([c[0], ...c.slice(1).map((v, i) => v + (i % 2 === 0 ? dx : dy))]);
    }
    return p;
  }
  /** 逐点变换（旋转、缩放等），返回新路径。 */
  map(fn) {
    const p = new Path();
    for (const c of this.cmds) {
      if (c[0] === "Z") {
        p.cmds.push(["Z"]);
        continue;
      }
      const out = [c[0]];
      for (let i = 1; i < c.length; i += 2) out.push(...fn(c[i], c[i + 1]));
      p.cmds.push(out);
    }
    return p;
  }
  toSVG(digits = 3) {
    return this.cmds
      .map((c) => (c[0] === "Z" ? "Z" : c[0] + c.slice(1).map((v) => fmt(v, digits)).join(" ")))
      .join("");
  }
  /** 展平为折线子路径（隐式闭合）。 */
  flatten() {
    const subs = [];
    let cur = null;
    let cx = 0;
    let cy = 0;
    for (const c of this.cmds) {
      if (c[0] === "M") {
        cur = [[c[1], c[2]]];
        subs.push(cur);
        cx = c[1];
        cy = c[2];
      } else if (c[0] === "L") {
        cur.push([c[1], c[2]]);
        cx = c[1];
        cy = c[2];
      } else if (c[0] === "C") {
        const [, x1, y1, x2, y2, x, y] = c;
        const len = Math.hypot(x1 - cx, y1 - cy) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x - x2, y - y2);
        const n = Math.min(256, Math.max(6, Math.ceil(len / 3)));
        for (let i = 1; i <= n; i++) {
          const t = i / n;
          const u = 1 - t;
          cur.push([
            u * u * u * cx + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x,
            u * u * u * cy + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y,
          ]);
        }
        cx = x;
        cy = y;
      }
    }
    return subs;
  }
}

/** 折线 → 覆盖率（0..1，Float32，w*h）。仅适用于不自交的闭合轮廓；环形请用两次覆盖率相减。 */
export function coverage(subpaths, w, h) {
  const stride = w + 2;
  const acc = new Float64Array(stride * h);
  const clampX = (v) => (v < 0 ? 0 : v > w ? w : v);

  const line = (x0, y0, x1, y1) => {
    if (y0 === y1) return;
    let dir = 1;
    if (y0 > y1) {
      [x0, x1] = [x1, x0];
      [y0, y1] = [y1, y0];
      dir = -1;
    }
    const dxdy = (x1 - x0) / (y1 - y0);
    let x = x0;
    let ys = y0;
    if (ys < 0) {
      x -= ys * dxdy;
      ys = 0;
    }
    const ye = Math.min(y1, h);
    for (let y = Math.floor(ys); y < ye; y++) {
      const dy = Math.min(y + 1, ye) - Math.max(y, ys);
      if (dy <= 0) continue;
      const xnext = x + dxdy * dy;
      const d = dy * dir;
      let xa = x;
      let xb = xnext;
      if (xa > xb) [xa, xb] = [xb, xa];
      xa = clampX(xa);
      xb = clampX(xb);
      const row = y * stride;
      const x0i = Math.floor(xa);
      const x1i = Math.ceil(xb);
      if (x1i <= x0i + 1) {
        const xmf = 0.5 * (xa + xb) - x0i;
        acc[row + x0i] += d - d * xmf;
        acc[row + x0i + 1] += d * xmf;
      } else {
        const s = 1 / (xb - xa);
        const x0f = xa - x0i;
        const a0 = 0.5 * s * (1 - x0f) * (1 - x0f);
        const x1f = xb - x1i + 1;
        const am = 0.5 * s * x1f * x1f;
        acc[row + x0i] += d * a0;
        if (x1i === x0i + 2) {
          acc[row + x0i + 1] += d * (1 - a0 - am);
        } else {
          const a1 = s * (1.5 - x0f);
          acc[row + x0i + 1] += d * (a1 - a0);
          for (let xi = x0i + 2; xi < x1i - 1; xi++) acc[row + xi] += d * s;
          const a2 = a1 + (x1i - x0i - 3) * s;
          acc[row + x1i - 1] += d * (1 - a2 - am);
        }
        acc[row + x1i] += d * am;
      }
      x = xnext;
    }
  };

  for (const sp of subpaths) {
    const n = sp.length;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const a = sp[i];
      const b = sp[(i + 1) % n];
      line(a[0], a[1], b[0], b[1]);
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let a = 0;
    const row = y * stride;
    for (let x = 0; x < w; x++) {
      a += acc[row + x];
      const v = Math.abs(a);
      out[y * w + x] = v > 1 ? 1 : v < 1e-6 ? 0 : v;
    }
  }
  return out;
}

export const pathCoverage = (path, w, h) => coverage(path.flatten(), w, h);

// ---- 高斯模糊（三次盒式模糊近似，零填充）----------------------------------------
function boxSizes(sigma, n) {
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  return Array.from({ length: n }, (_, i) => (i < m ? wl : wu));
}

function boxH(src, dst, w, h, r) {
  const inv = 1 / (r + r + 1);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    let sum = 0;
    for (let k = 0; k <= r && k < w; k++) sum += src[o + k];
    for (let x = 0; x < w; x++) {
      dst[o + x] = sum * inv;
      sum += (x + r + 1 < w ? src[o + x + r + 1] : 0) - (x - r >= 0 ? src[o + x - r] : 0);
    }
  }
}

function boxV(src, dst, w, h, r) {
  const inv = 1 / (r + r + 1);
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let k = 0; k <= r && k < h; k++) sum += src[k * w + x];
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = sum * inv;
      sum += (y + r + 1 < h ? src[(y + r + 1) * w + x] : 0) - (y - r >= 0 ? src[(y - r) * w + x] : 0);
    }
  }
}

export function gaussianBlur(mask, w, h, sigma) {
  if (sigma < 0.05) return mask;
  let a = Float32Array.from(mask);
  const b = new Float32Array(mask.length);
  for (const size of boxSizes(sigma, 3)) {
    const r = (size - 1) / 2;
    if (r < 1) continue;
    boxH(a, b, w, h, r);
    boxV(b, a, w, h, r);
  }
  return a;
}

// ---- 画布（预乘 RGBA，浮点，sRGB 值直接混合，与 SVG / 浏览器一致）-------------------
export const hex = (s) => {
  const v = s.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) / 255);
};

export class Canvas {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.px = new Float32Array(w * h * 4);
  }

  /** 以覆盖率蒙版为形状、rgb 为颜色做 source-over。 */
  fillMask(mask, rgb, alpha = 1) {
    const px = this.px;
    for (let i = 0; i < mask.length; i++) {
      const a = mask[i] * alpha;
      if (a <= 0) continue;
      const o = i * 4;
      const inv = 1 - a;
      px[o] = rgb[0] * a + px[o] * inv;
      px[o + 1] = rgb[1] * a + px[o + 1] * inv;
      px[o + 2] = rgb[2] * a + px[o + 2] * inv;
      px[o + 3] = a + px[o + 3] * inv;
    }
    return this;
  }

  fillPath(path, rgb, alpha = 1) {
    return this.fillMask(pathCoverage(path, this.w, this.h), rgb, alpha);
  }

  fillRect(x, y, w, h, rgb, alpha = 1) {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.w, Math.ceil(x + w));
    const y1 = Math.min(this.h, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) {
        const cx = Math.min(xx + 1, x + w) - Math.max(xx, x);
        const cy = Math.min(yy + 1, y + h) - Math.max(yy, y);
        const a = Math.max(0, cx) * Math.max(0, cy) * alpha;
        if (a <= 0) continue;
        const o = (yy * this.w + xx) * 4;
        const inv = 1 - a;
        this.px[o] = rgb[0] * a + this.px[o] * inv;
        this.px[o + 1] = rgb[1] * a + this.px[o + 1] * inv;
        this.px[o + 2] = rgb[2] * a + this.px[o + 2] * inv;
        this.px[o + 3] = a + this.px[o + 3] * inv;
      }
    }
    return this;
  }

  /** 把另一块画布（同为预乘浮点）按整数偏移叠上来。 */
  drawCanvas(src, dx, dy) {
    for (let y = 0; y < src.h; y++) {
      const ty = y + dy;
      if (ty < 0 || ty >= this.h) continue;
      for (let x = 0; x < src.w; x++) {
        const tx = x + dx;
        if (tx < 0 || tx >= this.w) continue;
        const so = (y * src.w + x) * 4;
        const sa = src.px[so + 3];
        if (sa <= 0) continue;
        const o = (ty * this.w + tx) * 4;
        const inv = 1 - sa;
        this.px[o] = src.px[so] + this.px[o] * inv;
        this.px[o + 1] = src.px[so + 1] + this.px[o + 1] * inv;
        this.px[o + 2] = src.px[so + 2] + this.px[o + 2] * inv;
        this.px[o + 3] = sa + this.px[o + 3] * inv;
      }
    }
    return this;
  }

  /** 预乘浮点 → 直通 8 位 RGBA；全透明像素的 RGB 归零，保证确定性且更利于压缩。 */
  toRGBA8() {
    const out = new Uint8Array(this.w * this.h * 4);
    for (let i = 0; i < this.w * this.h; i++) {
      const o = i * 4;
      const a = this.px[o + 3];
      if (a <= 0.0005) continue;
      const q = (v) => Math.max(0, Math.min(255, Math.round((v / a) * 255)));
      out[o] = q(this.px[o]);
      out[o + 1] = q(this.px[o + 1]);
      out[o + 2] = q(this.px[o + 2]);
      out[o + 3] = Math.max(0, Math.min(255, Math.round(a * 255)));
    }
    return { width: this.w, height: this.h, data: out };
  }

  static fromRGBA8({ width, height, data }) {
    const c = new Canvas(width, height);
    for (let i = 0; i < width * height; i++) {
      const a = data[i * 4 + 3] / 255;
      c.px[i * 4] = (data[i * 4] / 255) * a;
      c.px[i * 4 + 1] = (data[i * 4 + 1] / 255) * a;
      c.px[i * 4 + 2] = (data[i * 4 + 2] / 255) * a;
      c.px[i * 4 + 3] = a;
    }
    return c;
  }
}

/** 面积平均缩放（预乘空间）；放大时用最近邻，供像素放大预览。 */
export function resizeCanvas(src, nw, nh, mode = "area") {
  const out = new Canvas(nw, nh);
  if (mode === "nearest") {
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        const sx = Math.min(src.w - 1, Math.floor((x * src.w) / nw));
        const sy = Math.min(src.h - 1, Math.floor((y * src.h) / nh));
        out.px.set(src.px.subarray((sy * src.w + sx) * 4, (sy * src.w + sx) * 4 + 4), (y * nw + x) * 4);
      }
    }
    return out;
  }
  const tmp = new Float32Array(nw * src.h * 4);
  const sx = src.w / nw;
  for (let y = 0; y < src.h; y++) {
    for (let x = 0; x < nw; x++) {
      const a0 = x * sx;
      const a1 = (x + 1) * sx;
      const acc = [0, 0, 0, 0];
      for (let i = Math.floor(a0); i < Math.min(src.w, Math.ceil(a1)); i++) {
        const wgt = Math.min(i + 1, a1) - Math.max(i, a0);
        for (let c = 0; c < 4; c++) acc[c] += src.px[(y * src.w + i) * 4 + c] * wgt;
      }
      for (let c = 0; c < 4; c++) tmp[(y * nw + x) * 4 + c] = acc[c] / sx;
    }
  }
  const sy = src.h / nh;
  for (let x = 0; x < nw; x++) {
    for (let y = 0; y < nh; y++) {
      const a0 = y * sy;
      const a1 = (y + 1) * sy;
      const acc = [0, 0, 0, 0];
      for (let j = Math.floor(a0); j < Math.min(src.h, Math.ceil(a1)); j++) {
        const wgt = Math.min(j + 1, a1) - Math.max(j, a0);
        for (let c = 0; c < 4; c++) acc[c] += tmp[(j * nw + x) * 4 + c] * wgt;
      }
      for (let c = 0; c < 4; c++) out.px[(y * nw + x) * 4 + c] = acc[c] / sy;
    }
  }
  return out;
}
