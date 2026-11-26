// 设计评审用的总览图（icon-sizes.png）：全部由 tokens 渲染，没有手工合成。
// 内含 Dock 前后对比、各尺寸档像素放大、菜单栏模板图、Windows 任务栏各缩放档。
import { Canvas, gaussianBlur, hex, pathCoverage, resizeCanvas } from "./raster.mjs";
import { renderIcon } from "./render.mjs";
import { layoutFor, platePath, roundedRect } from "./geometry.mjs";

// 3×5 点阵字体，只含图上用得到的字符（无需任何字体文件）
const FONT = {
  0: ["111", "101", "101", "101", "111"], 1: ["010", "110", "010", "010", "111"], 2: ["111", "001", "111", "100", "111"],
  3: ["111", "001", "111", "001", "111"], 4: ["101", "101", "111", "001", "001"], 5: ["111", "100", "111", "001", "111"],
  6: ["111", "100", "111", "101", "111"], 7: ["111", "001", "001", "001", "001"], 8: ["111", "101", "111", "101", "111"],
  9: ["111", "101", "111", "001", "111"], x: ["000", "101", "010", "101", "000"], "-": ["000", "000", "111", "000", "000"],
  " ": ["000", "000", "000", "000", "000"], A: ["010", "101", "111", "101", "101"], B: ["110", "101", "110", "101", "110"],
  C: ["011", "100", "100", "100", "011"], D: ["110", "101", "101", "101", "110"], E: ["111", "100", "110", "100", "111"],
  I: ["111", "010", "010", "010", "111"], K: ["101", "101", "110", "101", "101"], M: ["101", "111", "111", "101", "101"],
  N: ["110", "101", "101", "101", "101"], O: ["111", "101", "101", "101", "111"], P: ["111", "101", "111", "100", "100"],
  R: ["110", "101", "110", "101", "101"], S: ["011", "100", "010", "001", "110"], T: ["111", "010", "010", "010", "010"],
  U: ["101", "101", "101", "101", "111"], V: ["101", "101", "101", "101", "010"], W: ["101", "101", "111", "111", "101"],
  X: ["101", "101", "010", "101", "101"], F: ["111", "100", "110", "100", "100"], L: ["100", "100", "100", "100", "111"],
  H: ["101", "101", "111", "101", "101"], G: ["011", "100", "101", "101", "011"], Y: ["101", "101", "010", "010", "010"],
  ":": ["000", "010", "000", "010", "000"], ".": ["000", "000", "000", "000", "010"],
};

function text(cv, str, x, y, scale, rgb, alpha = 1) {
  let cx = x;
  for (const ch of str) {
    const g = FONT[ch];
    if (g) g.forEach((row, ry) => [...row].forEach((bit, rx) => bit === "1" && cv.fillRect(cx + rx * scale, y + ry * scale, scale, scale, rgb, alpha)));
    cx += 4 * scale;
  }
  return cx - x;
}
/** 供评审图复用的点阵文字。 */
export const drawLabel = text;

const tile = (cv, x, y, w, h, r, color, alpha = 1) => cv.fillPath(roundedRect(x, y, w, h, r), hex(color), alpha);
/** 浅色面板放在浅色页面上会“消失”，加一圈 1px 描边。 */
const framed = (cv, x, y, w, h, r, color, border) => {
  tile(cv, x - 1, y - 1, w + 2, h + 2, r + 1, border);
  tile(cv, x, y, w, h, r, color);
};

function tint(src, rgb) {
  const out = new Canvas(src.w, src.h);
  for (let i = 0; i < src.w * src.h; i++) {
    const a = src.px[i * 4 + 3];
    out.px[i * 4] = rgb[0] * a;
    out.px[i * 4 + 1] = rgb[1] * a;
    out.px[i * 4 + 2] = rgb[2] * a;
    out.px[i * 4 + 3] = a;
  }
  return out;
}

/** 同一套版面规则画“别家应用”的占位图标，用来对照留白与大小。 */
function genericIcon(tokens, S, color) {
  const L = layoutFor(tokens, "macos", S);
  const cv = new Canvas(S, S);
  if (L.shadow) {
    const mask = gaussianBlur(pathCoverage(platePath(L.plate).translate(0, L.shadow.dy), S, S), S, S, L.shadow.sigma);
    cv.fillMask(mask, hex("#000000"), L.shadow.opacity);
  }
  cv.fillMask(pathCoverage(platePath(L.plate), S, S), hex(color));
  const c = S / 2;
  cv.fillPath(roundedRect(c - S * 0.12, c - S * 0.12, S * 0.24, S * 0.24, S * 0.12), hex("#FFFFFF"), 0.85);
  return cv;
}

/** 重现上一轮的问题：满铺深色底板，四角却是不透明白色。 */
function legacyIcon(tokens, S) {
  const cv = new Canvas(S, S);
  cv.fillRect(0, 0, S, S, hex("#FFFFFF"));
  cv.drawCanvas(renderIcon(tokens, "master", S).canvas, 0, 0);
  return cv;
}

export function buildSheet(tokens) {
  const W = 1800;
  const H = 1900; // 足够高，实际高度由返回值的 height 裁切
  const pad = 40;
  const ink = hex("#1C1C1E");
  const sub = hex("#636366");
  const cv = new Canvas(W, H);
  cv.fillRect(0, 0, W, H, hex("#F2F2F7"));

  // ---- 1. 四张大图 ----------------------------------------------------------------
  let y = pad;
  text(cv, "MASTER 1024", pad, y, 3, ink);
  text(cv, "MACOS 1024", pad + 420, y, 3, ink);
  text(cv, "MACOS 1024 DARK", pad + 840, y, 3, ink);
  text(cv, "DEV 1024", pad + 1260, y, 3, ink);
  y += 32;
  const big = 380;
  const bigImgs = [
    renderIcon(tokens, "master", 1024).canvas,
    renderIcon(tokens, "macos", 1024).canvas,
    renderIcon(tokens, "macos", 1024).canvas,
    renderIcon(tokens, "macos", 1024, { dev: true }).canvas,
  ];
  bigImgs.forEach((img, i) => {
    const x = pad + i * 420;
    tile(cv, x, y, big, big, 24, i === 2 ? "#2C2C2E" : "#E5E5EA");
    cv.drawCanvas(resizeCanvas(img, 360, 360), x + 10, y + 10);
  });
  y += big + 50;

  // ---- 2. 尺寸档：1:1 与像素放大 ----------------------------------------------------
  text(cv, "MACOS ICNS LAYERS 32 64 128 256 AT 1X   PIXEL VIEW: WIN 16 AND MAC 32", pad, y, 3, ink);
  y += 32;
  const sizes = [32, 64, 128, 256];
  const strip = (x, bg) => {
    tile(cv, x, y, 640, 330, 20, bg);
    let sx = x + 24;
    for (const s of sizes) {
      cv.drawCanvas(renderIcon(tokens, "macos", s).canvas, sx, y + 24);
      text(cv, String(s), sx, y + 24 + 256 + 14, 3, bg === "#2C2C2E" ? hex("#F2F2F7") : ink);
      sx += s + 24;
    }
  };
  strip(pad, "#E5E5EA");
  strip(pad + 660, "#2C2C2E");
  tile(cv, pad + 1320, y, 380, 330, 20, "#E5E5EA");
  const z16 = resizeCanvas(renderIcon(tokens, "master", 16).canvas, 16 * 10, 16 * 10, "nearest");
  const z32 = resizeCanvas(renderIcon(tokens, "macos", 32).canvas, 32 * 5, 32 * 5, "nearest");
  cv.drawCanvas(z16, pad + 1320 + 24, y + 24);
  cv.drawCanvas(z32, pad + 1320 + 24 + 160 + 20, y + 24);
  text(cv, "WIN 16 X10", pad + 1320 + 24, y + 24 + 160 + 14, 3, ink);
  text(cv, "MAC 32 X5", pad + 1320 + 24 + 180, y + 24 + 160 + 14, 3, ink);
  y += 330 + 50;

  // ---- 3. Dock 对比：旧（白角满铺） / 新（Big Sur 模板） ---------------------------------
  text(cv, "DOCK 64PT AT 2X   SLOT 2 IS BEFORE: WHITE CORNERS   SLOT 3 IS AFTER: BIG SUR GRID", pad, y, 3, ink);
  y += 32;
  const dockIcon = 128;
  const generic = ["#5E5CE6", "#30D158", "#FF9F0A", "#8E8E93"];
  const dock = (x, bg) => {
    tile(cv, x, y, 840, 176, 36, bg);
    const slots = [genericIcon(tokens, dockIcon, generic[0]), legacyIcon(tokens, dockIcon), renderIcon(tokens, "macos", dockIcon).canvas, genericIcon(tokens, dockIcon, generic[1]), genericIcon(tokens, dockIcon, generic[2])];
    slots.forEach((s, i) => cv.drawCanvas(s, x + 28 + i * 160, y + 24));
  };
  dock(pad, "#D1D1D6");
  dock(pad + 880, "#3A3A3C");
  y += 176 + 50;

  // ---- 4. 菜单栏模板图（18pt，2x = 36px） -------------------------------------------------
  text(cv, "MENU BAR TEMPLATE 18PT AT 2X   BLACK ON LIGHT   WHITE ON DARK   AND 4X PIXEL VIEW", pad, y, 3, ink);
  y += 32;
  const glyph = renderIcon(tokens, "glyph", 36).canvas;
  const bar = (yy, bg, fg, border) => {
    if (border) framed(cv, pad, yy, 800, 48, 0, bg, border);
    else tile(cv, pad, yy, 800, 48, 0, bg);
    const dot = (cx) => cv.fillPath(roundedRect(cx, yy + 10, 28, 28, 14), hex(fg), 0.55);
    dot(pad + 24);
    cv.drawCanvas(tint(glyph, hex(fg)), pad + 24 + 28 + 24, yy + 6);
    dot(pad + 24 + 28 + 24 + 36 + 24);
    dot(pad + 24 + 28 + 24 + 36 + 24 + 28 + 24);
  };
  bar(y, "#FFFFFF", "#000000", "#C7C7CC");
  bar(y + 72, "#1E1E1E", "#FFFFFF", null);
  const mag = resizeCanvas(glyph, 36 * 4, 36 * 4, "nearest");
  framed(cv, pad + 840, y, 168, 168, 16, "#FFFFFF", "#C7C7CC");
  cv.drawCanvas(tint(mag, hex("#000000")), pad + 840 + 12, y + 12);
  tile(cv, pad + 840 + 188, y, 168, 168, 16, "#1E1E1E");
  cv.drawCanvas(tint(mag, hex("#FFFFFF")), pad + 840 + 188 + 12, y + 12);
  y += 168 + 50;

  // ---- 5. Windows 任务栏：100% / 125% / 150% / 200% 取到的像素层 ---------------------------
  text(cv, "WINDOWS ICO LAYERS 16 20 24 32 40 48 64 (1X)", pad, y, 3, ink);
  y += 32;
  const win = [16, 20, 24, 32, 40, 48, 64];
  const taskbar = (x, bg) => {
    if (bg === "#FFFFFF") framed(cv, x, y, 840, 96, 0, bg, "#C7C7CC");
    else tile(cv, x, y, 840, 96, 0, bg);
    let wx = x + 24;
    for (const s of win) {
      cv.drawCanvas(renderIcon(tokens, "master", s).canvas, wx, y + 8);
      text(cv, String(s), wx, y + 8 + 64 + 8, 2, bg === "#202020" ? hex("#F2F2F7") : ink);
      wx += s + 36;
    }
  };
  taskbar(pad, "#202020");
  taskbar(pad + 880, "#FFFFFF");
  y += 96 + pad;
  return { canvas: cv, height: y };
}
