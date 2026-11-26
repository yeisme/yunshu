// DMG 窗口底图。版式沿用 mygo（660×400，图标 128，app 在左 Applications 在右），只在两个图标之间画一支箭头。
// 全部扁平色、无渐变（UI-BEAUTY-V1）。箭头由与图标横杠同语言的胶囊构成，颜色取 system-blue（“主操作”语义）。
import { Canvas, hex } from "./raster.mjs";
import { roundedRect } from "./geometry.mjs";
import { renderIcon } from "./render.mjs";

/** 以 (x1,y1)→(x2,y2) 为轴线、粗 t 的圆头线段（胶囊）。 */
function capsule(x1, y1, x2, y2, t) {
  const len = Math.hypot(x2 - x1, y2 - y1);
  const ang = Math.atan2(y2 - y1, x2 - x1);
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  return roundedRect(cx - (len + t) / 2, cy - t / 2, len + t, t, t / 2).map((x, y) => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c]);
}

/** 箭头在窗口里的几何（点）：中心取两个图标中心连线的中点，水平方向。 */
export function arrowGeometry(dmg) {
  const cx = (dmg.app.x + dmg.applications.x) / 2;
  const cy = (dmg.app.y + dmg.applications.y) / 2;
  const half = dmg["arrow-length"] / 2;
  const t = dmg["arrow-stroke"];
  const head = dmg["arrow-length"] * 0.3;
  return { cx, cy, x0: cx - half, tip: cx + half, t, head };
}

export function renderDmgBackground(tokens, scale = 1) {
  const d = tokens.dmg;
  const cv = new Canvas(d.window.width * scale, d.window.height * scale);
  cv.fillRect(0, 0, cv.w, cv.h, hex(d.background));
  const g = arrowGeometry(d);
  const k = (v) => v * scale;
  const blue = hex(d.arrow);
  // 轴：从起点到箭尖
  cv.fillPath(capsule(k(g.x0), k(g.cy), k(g.tip - g.t * 0.35), k(g.cy), k(g.t)), blue);
  // 箭头：两条从箭尖向后 ±45° 的圆头线段
  const dx = g.head * Math.SQRT1_2;
  cv.fillPath(capsule(k(g.tip), k(g.cy), k(g.tip - dx), k(g.cy - dx), k(g.t)), blue);
  cv.fillPath(capsule(k(g.tip), k(g.cy), k(g.tip - dx), k(g.cy + dx), k(g.t)), blue);
  return cv;
}

/**
 * 评审用的预览：把底图、app 图标（128pt = 2x 渲染）和 Applications 占位放在 mygo 的真实坐标上，
 * 直观检查箭头与两个图标槽位的关系。Applications 的真实图标是系统资源，这里只画占位。
 */
export function renderDmgPreview(tokens) {
  const d = tokens.dmg;
  const scale = 2;
  const cv = renderDmgBackground(tokens, scale);
  const size = d["icon-size"] * scale;
  const app = renderIcon(tokens, "macos", size).canvas;
  cv.drawCanvas(app, Math.round((d.app.x - d["icon-size"] / 2) * scale), Math.round((d.app.y - d["icon-size"] / 2) * scale));
  // Applications 占位：与 app 同尺寸的浅灰圆角方块
  const ax = Math.round((d.applications.x - d["icon-size"] / 2) * scale);
  const ay = Math.round((d.applications.y - d["icon-size"] / 2) * scale);
  cv.fillPath(roundedRect(ax + size * 0.1, ay + size * 0.1, size * 0.8, size * 0.8, size * 0.18), hex("#C7C7CC"));
  return cv;
}
