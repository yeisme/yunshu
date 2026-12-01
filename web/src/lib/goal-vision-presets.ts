/**
 * 目标愿景封面（Life Horizon Goals Gallery）
 *
 * 1. 六幅离线内置的编辑风插画封面：纯矢量 SVG，编码为 data:image/svg+xml，
 *    零网络 / 零 CDN，任意 DPI 都锐利。颜色只在本文件以 hsl() 定义（组件 TSX 内不出现色值）。
 * 2. 本地持久化适配层：演示模式继续使用 localStorage（按数据集 + 目标隔离）；
 *    真实账本（dataset === "real"）接入 SQLite Attachments 仓库（role="vision_cover" / "vision_gallery"）
 *    与 EntityMemo（vision_story / vision_preset 标签），并保留内存与 localStorage 镜像缓存以便即时首屏渲染。
 * 3. 图片压缩工具：粘贴 / 拖入 / 选择的照片在浏览器端等比缩放并转 WebP（不支持时回落 JPEG），
 *    让 data URL 足够小，能长期放在 localStorage 与附件库里。
 */

import { Attachments, type AttachmentItem } from "@/mygo";

/* ───────────────────────────── 类型 ───────────────────────────── */

export type GoalVisionPresetId =
  | "kyoto-autumn"
  | "hokkaido-snow"
  | "iceland-coast"
  | "warm-home"
  | "open-road"
  | "craft-desk";

export interface GoalVisionPreset {
  id: GoalVisionPresetId;
  /** 画面名，例如「京都秋枫」 */
  title: string;
  /** 适用的生活场景，例如「旅途」 */
  theme: string;
  /** 给读屏用的完整画面描述 */
  alt: string;
  /** 可直接放进 <img src> 的 data URL */
  dataUrl: string;
}

export interface GoalVisionPhoto {
  id: string;
  dataUrl: string;
  note?: string;
  addedAt: string;
}

export interface GoalVision {
  coverPresetId?: string;
  customCoverDataUrl?: string;
  motto?: string;
  gallery?: GoalVisionPhoto[];
}

/** 与 Storage 兼容的最小接口，测试时可注入内存实现 */
export interface GoalVisionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * 面向 Phase B 的仓储接口：届时由 SQLite Attachments 实现（照片落成附件，封面 / 宣言落成目标元数据），
 * 当前由 createLocalGoalVisionRepository 以 localStorage 实现。全部方法都是异步，调用方现在就按异步写。
 */
export interface GoalVisionRepository {
  load(goalId: string): Promise<GoalVision>;
  save(goalId: string, vision: GoalVision): Promise<GoalVision>;
  addPhoto(goalId: string, photo: { dataUrl: string; note?: string }): Promise<GoalVision>;
  removePhoto(goalId: string, photoId: string): Promise<GoalVision>;
  clear(goalId: string): Promise<void>;
}

/* ───────────────────────────── 常量 ───────────────────────────── */

export const GOAL_VISION_STORAGE_PREFIX = "yunshu.goal-vision.v1";
export const GOAL_VISION_MOTTO_MAX = 40;
export const GOAL_VISION_NOTE_MAX = 60;
export const GOAL_VISION_GALLERY_MAX = 12;
/** 单张压缩后 data URL 的上限（字符数，约 1.1 MB）；超过即拒绝，避免挤爆 localStorage */
export const GOAL_VISION_DATA_URL_MAX = 1_500_000;
/** 原始文件上限：再大的截图也先拒绝，提示用户换一张 */
export const GOAL_VISION_INPUT_MAX_BYTES = 25 * 1024 * 1024;
export const GOAL_VISION_ACCEPT = "image/png,image/jpeg,image/webp";
export const GOAL_VISION_CHANGE_EVENT = "yunshu:goal-vision-change";

const ACCEPTED_TYPES = new Set(["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"]);
const RASTER_DATA_URL = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

/* ─────────────────────────── SVG 小工具 ─────────────────────────── */

const W = 1600;
const H = 1000;

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const rect = (x: number, y: number, w: number, h: number, fill: string, extra = "") =>
  `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}" fill="${fill}"${extra}/>`;
const circle = (cx: number, cy: number, r: number, fill: string, extra = "") =>
  `<circle cx="${fmt(cx)}" cy="${fmt(cy)}" r="${fmt(r)}" fill="${fill}"${extra}/>`;
const ellipse = (cx: number, cy: number, rx: number, ry: number, fill: string, extra = "") =>
  `<ellipse cx="${fmt(cx)}" cy="${fmt(cy)}" rx="${fmt(rx)}" ry="${fmt(ry)}" fill="${fill}"${extra}/>`;
const path = (d: string, fill: string, extra = "") => `<path d="${d}" fill="${fill}"${extra}/>`;
const stroke = (d: string, color: string, width: number, extra = "") =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${fmt(width)}" stroke-linecap="round" stroke-linejoin="round"${extra}/>`;
const poly = (pts: number[], fill: string, extra = "") => {
  const out: string[] = [];
  for (let i = 0; i + 1 < pts.length; i += 2) out.push(`${fmt(pts[i]!)},${fmt(pts[i + 1]!)}`);
  return `<polygon points="${out.join(" ")}" fill="${fill}"${extra}/>`;
};

/** 可复现的伪随机（画面每次一致，不依赖 Math.random） */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 山顶积雪：沿两侧山坡下探 depth，底边做成锯齿 */
function snowcap(apex: [number, number], left: [number, number], right: [number, number], depth: number, fill: string) {
  const [ax, ay] = apex;
  const lx = ax + ((left[0] - ax) * depth) / (left[1] - ay);
  const rx = ax + ((right[0] - ax) * depth) / (right[1] - ay);
  const y = ay + depth;
  const span = rx - lx;
  return poly(
    [ax, ay, rx, y, lx + span * 0.82, y - depth * 0.12, lx + span * 0.66, y + depth * 0.2, lx + span * 0.5, y - depth * 0.05, lx + span * 0.32, y + depth * 0.22, lx + span * 0.16, y - depth * 0.1, lx, y],
    fill,
  );
}

function svgDoc(title: string, body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice" role="img"><title>${title}</title>${body}</svg>`;
}

export function svgToDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/* ───────────────────────────── 六幅画面 ───────────────────────────── */

function kyotoAutumn(): string {
  const P = {
    sky: "hsl(38, 44%, 91%)",
    sun: "hsl(22, 64%, 83%)",
    farHill: "hsl(20, 22%, 79%)",
    midHill: "hsl(14, 24%, 68%)",
    nearHill: "hsl(10, 24%, 50%)",
    stone: "hsl(28, 14%, 58%)",
    body: "hsl(8, 26%, 27%)",
    roof: "hsl(6, 22%, 19%)",
    trim: "hsl(28, 46%, 62%)",
    maple1: "hsl(10, 58%, 47%)",
    maple2: "hsl(20, 64%, 55%)",
    maple3: "hsl(34, 66%, 62%)",
    trunk: "hsl(14, 24%, 23%)",
    ground: "hsl(22, 26%, 36%)",
    leaf: "hsl(12, 60%, 52%)",
  };
  const out: string[] = [rect(0, 0, W, H, P.sky), circle(1190, 300, 150, P.sun)];
  out.push(path("M0 600 C 200 540 360 570 540 520 C 740 465 900 540 1080 505 C 1280 465 1450 520 1600 490 L1600 1000 L0 1000 Z", P.farHill));
  out.push(path("M0 700 C 240 640 420 680 640 630 C 860 580 1040 670 1260 625 C 1420 592 1520 615 1600 605 L1600 1000 L0 1000 Z", P.midHill));

  // 五重塔
  const cx = 1060;
  const baseY = 770;
  out.push(rect(cx - 190, baseY, 380, 18, P.stone));
  const bodies: string[] = [];
  const roofs: string[] = [];
  for (let i = 0; i < 5; i++) {
    const w = 330 - i * 46;
    const b = w * 0.52;
    const yb = baseY - i * 88;
    const ey = yb - 50;
    bodies.push(rect(cx - b / 2, ey, b, 54, P.body));
    bodies.push(rect(cx - b * 0.18, ey + 16, b * 0.36, 22, P.trim, ' opacity="0.55"'));
    roofs.push(
      path(
        `M${fmt(cx - w / 2)} ${fmt(ey - 10)} Q${fmt(cx - w * 0.38)} ${fmt(ey + 2)} ${fmt(cx - w * 0.25)} ${fmt(ey)} L${fmt(cx + w * 0.25)} ${fmt(ey)} Q${fmt(cx + w * 0.38)} ${fmt(ey + 2)} ${fmt(cx + w / 2)} ${fmt(ey - 10)} L${fmt(cx + w * 0.22)} ${fmt(ey - 36)} L${fmt(cx - w * 0.22)} ${fmt(ey - 36)} Z`,
        P.roof,
      ),
    );
    roofs.push(rect(cx - b / 2 - 8, ey, b + 16, 5, P.trim));
  }
  out.push(...bodies, ...roofs);
  const top = baseY - 4 * 88 - 86;
  out.push(rect(cx - 4, top - 120, 8, 122, P.roof));
  for (let k = 0; k < 5; k++) out.push(rect(cx - 15 + k * 1.5, top - 24 - k * 18, 30 - k * 3, 5, P.roof));
  out.push(circle(cx, top - 124, 7, P.roof));

  out.push(path("M0 820 C 300 770 600 800 900 780 C 1200 760 1400 790 1600 770 L1600 1000 L0 1000 Z", P.nearHill));

  // 红枫
  const r = rng(11);
  const maple = (x: number, y: number, s: number) => {
    const parts: string[] = [];
    parts.push(path(`M${fmt(x - 10 * s)} ${fmt(y)} L${fmt(x - 4 * s)} ${fmt(y - 230 * s)} L${fmt(x + 6 * s)} ${fmt(y - 230 * s)} L${fmt(x + 12 * s)} ${fmt(y)} Z`, P.trunk));
    parts.push(stroke(`M${fmt(x)} ${fmt(y - 150 * s)} L${fmt(x - 70 * s)} ${fmt(y - 230 * s)}`, P.trunk, 9 * s));
    parts.push(stroke(`M${fmt(x)} ${fmt(y - 170 * s)} L${fmt(x + 80 * s)} ${fmt(y - 250 * s)}`, P.trunk, 8 * s));
    const tones = [P.maple1, P.maple2, P.maple3, P.maple1, P.maple2];
    for (let i = 0; i < 16; i++) {
      const a = r() * Math.PI * 2;
      const d = r() * 120 * s;
      parts.push(circle(x + Math.cos(a) * d * 1.3, y - 280 * s + Math.sin(a) * d * 0.7, (52 + r() * 50) * s, tones[i % tones.length]!));
    }
    return parts.join("");
  };
  out.push(maple(250, 900, 1.15));
  out.push(maple(1540, 920, 0.95));
  out.push(path("M0 905 C 400 885 1000 910 1600 890 L1600 1000 L0 1000 Z", P.ground));

  for (let i = 0; i < 26; i++) {
    const x = 380 + r() * 1100;
    const y = 120 + r() * 760;
    const rot = Math.round(r() * 180);
    out.push(ellipse(x, y, 10, 5, i % 3 === 0 ? P.maple3 : P.leaf, ` transform="rotate(${rot} ${fmt(x)} ${fmt(y)})" opacity="0.9"`));
  }
  return svgDoc("京都秋枫", out.join(""));
}

function hokkaidoSnow(): string {
  const P = {
    sky: "hsl(208, 32%, 88%)",
    sun: "hsl(42, 70%, 95%)",
    far: "hsl(214, 20%, 76%)",
    cap: "hsl(210, 42%, 97%)",
    mid: "hsl(214, 16%, 65%)",
    forest: "hsl(212, 22%, 31%)",
    forest2: "hsl(212, 18%, 41%)",
    snow: "hsl(210, 46%, 98%)",
    drift: "hsl(212, 30%, 89%)",
    cabin: "hsl(6, 44%, 47%)",
    dark: "hsl(214, 20%, 26%)",
    window: "hsl(40, 84%, 72%)",
    birch: "hsl(40, 24%, 95%)",
    mark: "hsl(214, 14%, 30%)",
    flake: "hsl(0, 0%, 100%)",
  };
  const out: string[] = [rect(0, 0, W, H, P.sky), circle(420, 260, 100, P.sun)];
  out.push(poly([0, 640, 180, 470, 300, 540, 520, 330, 760, 560, 900, 470, 1080, 600, 1260, 500, 1450, 590, 1600, 520, 1600, 1000, 0, 1000], P.far));
  out.push(snowcap([180, 470], [0, 640], [300, 540], 42, P.cap));
  out.push(snowcap([520, 330], [300, 540], [760, 560], 78, P.cap));
  out.push(snowcap([900, 470], [760, 560], [1080, 600], 44, P.cap));
  out.push(snowcap([1260, 500], [1080, 600], [1450, 590], 38, P.cap));
  out.push(path("M0 720 C 200 660 380 700 560 660 C 760 615 940 690 1140 650 C 1320 615 1480 660 1600 640 L1600 1000 L0 1000 Z", P.mid));

  const r = rng(29);
  for (let x = -10; x < W + 20; x += 22 + r() * 14) {
    const h = 50 + r() * 70;
    const w = h * 0.42;
    const base = 742 - (x / W) * 26;
    out.push(poly([x, base - h, x + w / 2, base, x - w / 2, base], r() > 0.5 ? P.forest : P.forest2));
  }
  out.push(path("M0 760 C 380 715 820 755 1600 705 L1600 1000 L0 1000 Z", P.snow));

  // 小木屋
  out.push(ellipse(1125, 792, 130, 10, P.drift));
  out.push(rect(1180, 636, 16, 46, P.dark));
  out.push(rect(1040, 700, 170, 90, P.cabin));
  out.push(poly([1020, 705, 1125, 640, 1230, 705], P.dark));
  out.push(poly([1014, 702, 1125, 630, 1236, 702, 1224, 710, 1125, 648, 1026, 710], P.snow));
  out.push(rect(1072, 728, 30, 28, P.window));
  out.push(rect(1086, 728, 2, 28, P.dark));
  out.push(rect(1150, 735, 28, 55, P.dark));

  out.push(path("M0 880 C 300 850 520 870 760 860 C 1000 850 1300 880 1600 850 L1600 1000 L0 1000 Z", P.drift));
  out.push(path("M0 925 C 400 902 900 932 1600 905 L1600 1000 L0 1000 Z", P.snow));

  // 白桦
  const birch = (x: number, w: number, top: number) => {
    const parts = [rect(x, top, w, 980 - top, P.birch)];
    for (let y = top + 30; y < 940; y += 46 + r() * 40) parts.push(rect(x + (r() > 0.5 ? 0 : w * 0.4), y, w * 0.6, 4 + r() * 4, P.mark));
    return parts.join("");
  };
  out.push(stroke("M1438 640 L1380 590", P.birch, 4), stroke("M1500 560 L1560 510", P.birch, 4));
  out.push(birch(1430, 16, 470), birch(1494, 20, 420), birch(1552, 14, 520), birch(80, 18, 500));

  for (let i = 0; i < 70; i++) {
    out.push(circle(r() * W, r() * 880, 2 + r() * 3.5, P.flake, ' opacity="0.85"'));
  }
  return svgDoc("北海道雪原", out.join(""));
}

function icelandCoast(): string {
  const P = {
    sky: "hsl(200, 18%, 84%)",
    glow: "hsl(44, 40%, 92%)",
    cloud: "hsl(200, 20%, 91%)",
    cloud2: "hsl(204, 14%, 78%)",
    moss: "hsl(148, 14%, 44%)",
    rock: "hsl(205, 12%, 30%)",
    seaFar: "hsl(198, 20%, 60%)",
    sea: "hsl(196, 22%, 48%)",
    wave: "hsl(195, 32%, 84%)",
    stack: "hsl(206, 14%, 19%)",
    stack2: "hsl(206, 12%, 27%)",
    sand: "hsl(210, 8%, 23%)",
    wet: "hsl(205, 10%, 32%)",
    foam: "hsl(195, 36%, 94%)",
    bird: "hsl(206, 14%, 24%)",
  };
  const out: string[] = [rect(0, 0, W, H, P.sky), circle(1180, 300, 92, P.glow)];
  out.push(rect(120, 150, 540, 46, P.cloud, ' rx="23"'));
  out.push(rect(860, 104, 640, 56, P.cloud, ' rx="28"'));
  out.push(rect(560, 246, 400, 34, P.cloud2, ' rx="17" opacity="0.7"'));
  out.push(rect(1040, 330, 420, 30, P.cloud, ' rx="15"'));

  out.push(rect(0, 580, W, 90, P.seaFar));
  out.push(rect(0, 660, W, 180, P.sea));
  out.push(path("M0 468 C 120 452 260 468 380 498 C 470 520 540 556 610 592 L0 592 Z", P.moss));
  out.push(path("M0 516 C 150 512 300 528 420 552 C 500 568 560 584 610 592 L610 604 L0 604 Z", P.rock));

  const r = rng(47);
  for (const y of [612, 640, 676, 716, 756]) {
    for (let x = r() * 120; x < W; x += 150 + r() * 160) {
      const len = 40 + (y - 600) * 0.4;
      out.push(stroke(`M${fmt(x)} ${y} q${fmt(len / 2)} -7 ${fmt(len)} 0`, P.wave, 3, ' opacity="0.7"'));
    }
  }

  out.push(poly([975, 660, 986, 606, 1000, 588, 1013, 610, 1022, 660], P.stack2, ' opacity="0.8"'));
  out.push(poly([1080, 810, 1095, 560, 1120, 470, 1150, 430, 1175, 470, 1195, 600, 1210, 810], P.stack));
  out.push(poly([1250, 810, 1262, 600, 1285, 520, 1300, 360, 1318, 330, 1340, 380, 1352, 520, 1372, 640, 1385, 810], P.stack));
  out.push(poly([1440, 810, 1455, 640, 1470, 560, 1490, 520, 1515, 560, 1530, 680, 1545, 810], P.stack2));
  out.push(path("M1566 300 L1600 288 L1600 810 L1548 810 C 1552 600 1556 420 1566 300 Z", P.stack));

  out.push(path("M0 800 C 360 770 820 820 1600 780 L1600 1000 L0 1000 Z", P.sand));
  out.push(path("M0 812 C 360 784 820 834 1600 794 L1600 826 C 820 868 360 818 0 846 Z", P.wet));
  out.push(stroke("M0 806 C 360 776 820 826 1600 786", P.foam, 7));
  out.push(stroke("M120 830 C 420 812 700 846 980 838", P.foam, 3, ' opacity="0.6"'));

  for (const [x, y, s] of [[420, 330, 1], [470, 300, 0.8], [520, 350, 0.9], [760, 400, 0.7], [800, 380, 0.6]] as const) {
    out.push(stroke(`M${x} ${y} q${10 * s} ${-8 * s} ${20 * s} 0 q${10 * s} ${-8 * s} ${20 * s} 0`, P.bird, 3));
  }
  return svgDoc("冰岛海岸", out.join(""));
}

function warmHome(): string {
  const P = {
    sky: "hsl(30, 62%, 90%)",
    sun: "hsl(36, 84%, 78%)",
    hill: "hsl(78, 16%, 78%)",
    hill2: "hsl(84, 16%, 70%)",
    lawn: "hsl(88, 20%, 62%)",
    wall: "hsl(34, 32%, 96%)",
    shade: "hsl(30, 18%, 85%)",
    roof: "hsl(16, 20%, 30%)",
    glow: "hsl(40, 90%, 72%)",
    frame: "hsl(20, 18%, 28%)",
    door: "hsl(18, 34%, 42%)",
    walk: "hsl(34, 34%, 84%)",
    tree: "hsl(92, 18%, 44%)",
    tree2: "hsl(92, 20%, 54%)",
    trunk: "hsl(24, 24%, 30%)",
    hedge: "hsl(100, 16%, 38%)",
  };
  const framed = (x: number, y: number, w: number, h: number, cross: boolean) =>
    rect(x, y, w, h, P.glow) +
    rect(x, y, w, h, "none", ` stroke="${P.frame}" stroke-width="8"`) +
    (cross ? rect(x + w / 2 - 3, y, 6, h, P.frame) + rect(x, y + h / 2 - 3, w, 6, P.frame) : "");
  const out: string[] = [rect(0, 0, W, H, P.sky), circle(1240, 320, 170, P.sun)];
  out.push(path("M0 620 C 300 560 600 600 900 570 C 1200 540 1400 580 1600 560 L1600 1000 L0 1000 Z", P.hill));
  out.push(path("M0 690 C 400 650 800 690 1600 650 L1600 1000 L0 1000 Z", P.hill2));
  out.push(path("M0 760 C 500 740 1000 770 1600 740 L1600 1000 L0 1000 Z", P.lawn));

  out.push(rect(1040, 560, 260, 210, P.shade));
  out.push(rect(1030, 540, 282, 22, P.roof));
  out.push(framed(1080, 610, 180, 80, false));
  out.push(rect(930, 330, 34, 90, P.roof));
  out.push(poly([560, 770, 560, 480, 800, 300, 1040, 480, 1040, 770], P.wall));
  out.push(path("M524 492 L800 276 L1076 492 L1040 492 L800 316 L560 492 Z", P.roof));
  out.push(framed(740, 396, 120, 120, true));
  out.push(framed(600, 600, 150, 110, true));
  out.push(rect(860, 610, 92, 160, P.door));
  out.push(circle(936, 694, 6, P.glow));

  out.push(poly([886, 770, 930, 770, 1020, 1000, 800, 1000], P.walk));
  for (let x = 560; x <= 1300; x += 66) {
    if (x > 840 && x < 970) continue;
    out.push(circle(x, 776, 32, P.hedge));
  }
  out.push(rect(382, 560, 20, 220, P.trunk));
  out.push(circle(392, 520, 112, P.tree), circle(330, 584, 80, P.tree2), circle(454, 594, 86, P.tree), circle(392, 462, 78, P.tree2));
  out.push(rect(1424, 670, 12, 110, P.trunk));
  out.push(circle(1430, 634, 70, P.tree2), circle(1470, 670, 46, P.tree));
  return svgDoc("晨光居所", out.join(""));
}

function openRoad(): string {
  const P = {
    sky: "hsl(28, 56%, 86%)",
    skyLow: "hsl(20, 52%, 80%)",
    sun: "hsl(34, 80%, 72%)",
    mtnFar: "hsl(250, 14%, 66%)",
    mtn: "hsl(244, 12%, 52%)",
    plain: "hsl(40, 30%, 70%)",
    field: "hsl(44, 36%, 78%)",
    field2: "hsl(36, 28%, 62%)",
    road: "hsl(222, 9%, 30%)",
    edge: "hsl(40, 24%, 82%)",
    dash: "hsl(44, 72%, 86%)",
    car: "hsl(184, 24%, 36%)",
    carDark: "hsl(190, 22%, 24%)",
    glass: "hsl(200, 22%, 68%)",
    light: "hsl(4, 62%, 58%)",
    plate: "hsl(40, 20%, 92%)",
    tire: "hsl(220, 12%, 16%)",
    shadow: "hsl(222, 12%, 22%)",
    pole: "hsl(230, 10%, 36%)",
  };
  const out: string[] = [rect(0, 0, W, H, P.sky), rect(0, 400, W, 200, P.skyLow), circle(560, 520, 110, P.sun)];
  out.push(poly([0, 600, 0, 470, 160, 420, 300, 470, 460, 380, 640, 500, 760, 450, 900, 520, 1060, 400, 1240, 480, 1400, 430, 1600, 500, 1600, 600], P.mtnFar));
  out.push(poly([0, 600, 0, 540, 200, 500, 380, 560, 560, 520, 720, 580, 1000, 560, 1180, 510, 1360, 560, 1600, 530, 1600, 600], P.mtn));
  out.push(rect(0, 600, W, 400, P.plain));
  out.push(poly([0, 650, 720, 603, 0, 740], P.field));
  out.push(poly([0, 820, 700, 610, 0, 1000], P.field2, ' opacity="0.55"'));
  out.push(poly([1600, 650, 880, 603, 1600, 780], P.field2, ' opacity="0.7"'));
  out.push(poly([1600, 860, 900, 612, 1600, 1000], P.field));

  out.push(poly([770, 600, 830, 600, 1260, 1000, 340, 1000], P.road));
  out.push(poly([770, 600, 775, 600, 362, 1000, 340, 1000], P.edge));
  out.push(poly([825, 600, 830, 600, 1260, 1000, 1238, 1000], P.edge));
  for (const [y0, y1] of [[606, 612], [620, 632], [648, 668], [690, 722], [752, 800], [842, 914], [962, 1000]] as const) {
    const hw0 = 1 + ((y0 - 600) / 400) * 7;
    const hw1 = 1 + ((y1 - 600) / 400) * 7;
    out.push(poly([800 - hw0, y0, 800 + hw0, y0, 800 + hw1, y1, 800 - hw1, y1], P.dash));
  }

  // 电线杆
  const poles = [[1500, 900, 300], [1280, 760, 170], [1140, 690, 100], [1050, 650, 60], [990, 628, 36]] as const;
  const tops: string[] = [];
  for (const [x, y, h] of poles) {
    const w = Math.max(2, h / 34);
    out.push(rect(x - w / 2, y - h, w, h, P.pole));
    out.push(rect(x - h * 0.12, y - h * 0.94, h * 0.24, Math.max(2, w * 0.7), P.pole));
    tops.push(`${fmt(x)} ${fmt(y - h * 0.92)}`);
  }
  out.push(stroke(`M${tops.join(" L")}`, P.pole, 2, ' opacity="0.7"'));

  // 新能源车（背影）
  out.push(ellipse(965, 902, 106, 10, P.shadow, ' opacity="0.6"'));
  out.push(rect(880, 858, 34, 44, P.tire, ' rx="6"'), rect(1016, 858, 34, 44, P.tire, ' rx="6"'));
  out.push(path("M895 806 L918 752 Q922 744 932 744 L998 744 Q1008 744 1012 752 L1035 806 Z", P.carDark));
  out.push(path("M908 800 L926 758 L1004 758 L1022 800 Z", P.glass));
  out.push(rect(870, 800, 190, 78, P.car, ' rx="20"'));
  out.push(rect(884, 818, 162, 8, P.light, ' rx="4"'));
  out.push(rect(940, 842, 50, 16, P.plate, ' rx="3"'));
  return svgDoc("旷野公路", out.join(""));
}

function craftDesk(): string {
  const P = {
    wall: "hsl(36, 26%, 92%)",
    floor: "hsl(30, 18%, 80%)",
    frame: "hsl(30, 14%, 80%)",
    pane: "hsl(200, 32%, 87%)",
    hill: "hsl(110, 14%, 72%)",
    hill2: "hsl(120, 12%, 64%)",
    mullion: "hsl(30, 12%, 74%)",
    shelf: "hsl(28, 28%, 56%)",
    desk: "hsl(28, 34%, 52%)",
    deskEdge: "hsl(26, 30%, 42%)",
    leg: "hsl(26, 16%, 32%)",
    monitor: "hsl(222, 12%, 20%)",
    screen: "hsl(210, 22%, 85%)",
    chart: "hsl(14, 52%, 58%)",
    chart2: "hsl(200, 24%, 52%)",
    lamp: "hsl(222, 10%, 26%)",
    bulb: "hsl(42, 90%, 80%)",
    pot: "hsl(18, 34%, 62%)",
    leaf: "hsl(130, 18%, 40%)",
    leaf2: "hsl(120, 20%, 50%)",
    paper: "hsl(40, 30%, 98%)",
    keys: "hsl(220, 8%, 30%)",
    mug: "hsl(200, 18%, 60%)",
    books: ["hsl(12, 40%, 56%)", "hsl(200, 22%, 46%)", "hsl(40, 50%, 66%)", "hsl(150, 14%, 48%)", "hsl(24, 20%, 38%)"],
  };
  const out: string[] = [rect(0, 0, W, H, P.wall), rect(0, 760, W, 240, P.floor)];
  out.push(rect(180, 130, 560, 500, P.frame));
  out.push(rect(206, 156, 508, 448, P.pane));
  out.push(path("M206 520 C 300 470 420 500 520 460 C 600 430 680 470 714 455 L714 604 L206 604 Z", P.hill));
  out.push(path("M206 560 C 330 530 480 560 714 520 L714 604 L206 604 Z", P.hill2));
  out.push(rect(456, 156, 8, 448, P.mullion), rect(206, 376, 508, 8, P.mullion));
  out.push(rect(160, 628, 600, 18, P.frame));

  out.push(rect(980, 290, 460, 16, P.shelf));
  let bx = 1000;
  const widths = [34, 28, 42, 30, 36];
  const heights = [150, 128, 162, 118, 140];
  widths.forEach((w, i) => {
    out.push(rect(bx, 290 - heights[i]!, w, heights[i]!, P.books[i]!));
    bx += w + 4;
  });
  out.push(poly([bx + 6, 290, bx + 40, 290, bx + 96, 160, bx + 64, 152], P.books[1]!));
  out.push(rect(1340, 248, 60, 42, P.pot, ' rx="6"'));
  for (const [dx, dy, rot] of [[-24, -14, -40], [0, -30, 0], [24, -14, 40], [-12, -26, -18], [12, -26, 18]] as const) {
    const x = 1370 + dx;
    const y = 240 + dy;
    out.push(ellipse(x, y, 12, 30, dx === 0 ? P.leaf2 : P.leaf, ` transform="rotate(${rot} ${x} ${y})"`));
  }
  out.push(rect(980, 470, 460, 16, P.shelf));
  for (let i = 0; i < 4; i++) out.push(rect(1010 + i * 6, 470 - 22 * (i + 1), 190 - i * 14, 20, P.books[(i + 2) % 5]!));
  out.push(rect(1270, 368, 110, 102, P.frame));
  out.push(rect(1282, 380, 86, 78, P.pane));
  out.push(path("M1282 440 C 1310 420 1336 432 1368 414 L1368 458 L1282 458 Z", P.hill2));

  out.push(rect(110, 700, 1380, 28, P.desk));
  out.push(rect(110, 728, 1380, 8, P.deskEdge));
  out.push(rect(150, 736, 18, 264, P.leg), rect(1432, 736, 18, 264, P.leg));

  out.push(rect(760, 380, 440, 270, P.monitor, ' rx="12"'));
  out.push(rect(776, 396, 408, 226, P.screen, ' rx="4"'));
  for (let i = 0; i < 6; i++) out.push(rect(810 + i * 58, 600 - (40 + i * 14), 30, 40 + i * 14, P.chart2, ' opacity="0.35"'));
  out.push(stroke("M800 572 L860 532 L920 552 L990 474 L1060 494 L1150 424", P.chart, 6));
  out.push(rect(965, 650, 30, 40, P.monitor));
  out.push(rect(910, 688, 140, 12, P.monitor, ' rx="6"'));

  out.push(ellipse(380, 696, 60, 10, P.lamp));
  out.push(stroke("M380 690 L420 520 L560 452", P.lamp, 10));
  out.push(path("M540 430 L622 470 L602 512 L520 472 Z", P.lamp));
  out.push(circle(566, 500, 14, P.bulb));

  out.push(rect(820, 676, 260, 20, P.keys, ' rx="6"'));
  out.push(rect(560, 676, 180, 20, P.paper, ' rx="3"'));
  out.push(rect(580, 670, 140, 6, P.books[0]!, ' rx="3"'));
  out.push(rect(1250, 640, 56, 60, P.mug, ' rx="8"'));
  out.push(stroke("M1306 656 C 1330 656 1330 684 1306 684", P.mug, 8));

  out.push(rect(200, 620, 80, 80, P.pot, ' rx="6"'));
  for (const [dx, dy, rot, tone] of [[-30, -40, -35, 0], [0, -60, 0, 1], [30, -40, 35, 0], [-16, -56, -15, 1], [16, -56, 15, 0]] as const) {
    const x = 240 + dx;
    const y = 620 + dy;
    out.push(ellipse(x, y, 16, 44, tone ? P.leaf2 : P.leaf, ` transform="rotate(${rot} ${x} ${y})"`));
  }
  return svgDoc("极简书房", out.join(""));
}

/* ───────────────────────────── 预设表 ───────────────────────────── */

function preset(id: GoalVisionPresetId, title: string, theme: string, alt: string, build: () => string): GoalVisionPreset {
  return { id, title, theme, alt, dataUrl: svgToDataUrl(build()) };
}

export const GOAL_VISION_PRESETS: readonly GoalVisionPreset[] = [
  preset("kyoto-autumn", "京都秋枫", "旅途", "京都秋日：五重塔剪影立在暖色夕阳前，近处红枫与飘落的枫叶", kyotoAutumn),
  preset("hokkaido-snow", "北海道雪原", "冬旅", "北海道雪原：积雪群山、松林与白桦，雪地里亮着暖灯的红顶小木屋", hokkaidoSnow),
  preset("iceland-coast", "冰岛海岸", "远行", "冰岛海岸：黑沙滩、浪花与海中矗立的玄武岩海蚀柱，远处苔绿海崖", icelandCoast),
  preset("warm-home", "晨光居所", "首套房", "晨光里的居所：坡顶小屋亮着暖窗，门前小径、绿篱与大树", warmHome),
  preset("open-road", "旷野公路", "新能源出行", "旷野公路：一辆新能源车驶向远山与落日，路边电线杆渐远", openRoad),
  preset("craft-desk", "极简书房", "装备与成长", "极简书房：窗前木质书桌、显示器上的上升曲线、台灯、书架与绿植", craftDesk),
];

const PRESET_BY_ID = new Map<string, GoalVisionPreset>(GOAL_VISION_PRESETS.map((p) => [p.id, p]));

export function getGoalVisionPreset(id: string | null | undefined): GoalVisionPreset | undefined {
  return id ? PRESET_BY_ID.get(id) : undefined;
}

export function isGoalVisionPresetId(id: unknown): id is GoalVisionPresetId {
  return typeof id === "string" && PRESET_BY_ID.has(id);
}

/* ─────────────────────────── 默认画面推荐 ─────────────────────────── */

const KEYWORD_RULES: readonly [RegExp, GoalVisionPresetId][] = [
  [/北海道|札幌|小樽|雪|滑雪|流冰|冬/, "hokkaido-snow"],
  [/冰岛|挪威|极光|海岸|远行|北欧|新西兰/, "iceland-coast"],
  [/京都|日本|大阪|奈良|红叶|枫|出游|旅|游|度假|春节|假期/, "kyoto-autumn"],
  [/房|首付|公寓|安家|装修|居|家/, "warm-home"],
  [/车|新能源|电车|自驾|出行/, "open-road"],
  [/电脑|相机|设备|装备|书|学|课|成长|事业|工作室|手机|键盘/, "craft-desk"],
];

const CATEGORY_RULES: Record<string, GoalVisionPresetId> = {
  travel: "kyoto-autumn",
  housing: "warm-home",
  home: "warm-home",
  wedding: "warm-home",
  vehicle: "open-road",
  car: "open-road",
  gadget: "craft-desk",
  education: "craft-desk",
  career: "craft-desk",
  investment: "craft-desk",
  retirement: "iceland-coast",
  emergency: "warm-home",
  health: "iceland-coast",
};

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * 按目标名关键词 → 类别 → 目标 ID 稳定散列，推荐默认封面。
 * 「春节前出游」→ 京都秋枫；「首套房首付」→ 晨光居所；「换新能源车」→ 旷野公路。
 */
export function suggestGoalVisionPreset(goal: { name?: string | null; category?: string | null; goalId?: string | null }): GoalVisionPresetId {
  const name = goal.name?.trim() ?? "";
  if (name) {
    for (const [re, id] of KEYWORD_RULES) if (re.test(name)) return id;
  }
  const byCat = goal.category ? CATEGORY_RULES[goal.category] : undefined;
  if (byCat) return byCat;
  const seed = goal.goalId || name;
  if (!seed) return "craft-desk";
  return GOAL_VISION_PRESETS[hashString(seed) % GOAL_VISION_PRESETS.length]!.id;
}

export interface ResolvedGoalCover {
  src: string;
  alt: string;
  /** 正在使用的预设（自定义照片时为 null） */
  presetId: GoalVisionPresetId | null;
  isCustom: boolean;
  /** 未主动选择、由推荐规则给出 */
  isSuggested: boolean;
}

export function resolveGoalCover(
  vision: GoalVision | null | undefined,
  goal: { name?: string | null; category?: string | null; goalId?: string | null },
): ResolvedGoalCover {
  if (vision?.customCoverDataUrl && isAcceptedDataUrl(vision.customCoverDataUrl)) {
    return {
      src: vision.customCoverDataUrl,
      alt: `${goal.name ?? "目标"}的愿景封面（自己的照片）`,
      presetId: null,
      isCustom: true,
      isSuggested: false,
    };
  }
  const chosen = getGoalVisionPreset(vision?.coverPresetId);
  const p = chosen ?? getGoalVisionPreset(suggestGoalVisionPreset(goal))!;
  return { src: p.dataUrl, alt: p.alt, presetId: p.id, isCustom: false, isSuggested: !chosen };
}

/* ───────────────────────────── 校验与规范化 ───────────────────────────── */

export function isAcceptedImageType(type: string | null | undefined): boolean {
  return Boolean(type && ACCEPTED_TYPES.has(type.toLowerCase()));
}

export function isAcceptedDataUrl(value: unknown): value is string {
  return typeof value === "string" && value.length <= GOAL_VISION_DATA_URL_MAX && RASTER_DATA_URL.test(value);
}

/** 估算 data URL 解码后的字节数 */
export function estimateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return 0;
  const b64 = dataUrl.slice(comma + 1);
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((b64.length * 3) / 4) - pad);
}

const clip = (s: string, max: number) => Array.from(s).slice(0, max).join("");

export function normalizeGoalVision(raw: unknown): GoalVision {
  if (!raw || typeof raw !== "object") return {};
  const src = raw as Record<string, unknown>;
  const out: GoalVision = {};
  if (isGoalVisionPresetId(src.coverPresetId)) out.coverPresetId = src.coverPresetId;
  if (isAcceptedDataUrl(src.customCoverDataUrl)) out.customCoverDataUrl = src.customCoverDataUrl;
  if (typeof src.motto === "string") {
    const motto = clip(src.motto.replace(/\s+/g, " ").trim(), GOAL_VISION_MOTTO_MAX);
    if (motto) out.motto = motto;
  }
  if (Array.isArray(src.gallery)) {
    const seen = new Set<string>();
    const gallery: GoalVisionPhoto[] = [];
    for (const item of src.gallery) {
      if (!item || typeof item !== "object") continue;
      const p = item as Record<string, unknown>;
      if (typeof p.id !== "string" || !p.id || seen.has(p.id) || !isAcceptedDataUrl(p.dataUrl)) continue;
      seen.add(p.id);
      const photo: GoalVisionPhoto = {
        id: p.id,
        dataUrl: p.dataUrl,
        addedAt: typeof p.addedAt === "string" && p.addedAt ? p.addedAt : new Date(0).toISOString(),
      };
      if (typeof p.note === "string" && p.note.trim()) photo.note = clip(p.note.trim(), GOAL_VISION_NOTE_MAX);
      gallery.push(photo);
      if (gallery.length >= GOAL_VISION_GALLERY_MAX) break;
    }
    if (gallery.length) out.gallery = gallery;
  }
  return out;
}

export function isEmptyGoalVision(v: GoalVision): boolean {
  return !v.coverPresetId && !v.customCoverDataUrl && !v.motto && !(v.gallery && v.gallery.length);
}

/* ───────────────────────────── 存储 ───────────────────────────── */

export type GoalVisionErrorCode = "quota" | "gallery_full" | "invalid_image" | "too_large" | "decode_failed";

export class GoalVisionError extends Error {
  readonly code: GoalVisionErrorCode;
  constructor(code: GoalVisionErrorCode, message: string) {
    super(message);
    this.name = "GoalVisionError";
    this.code = code;
  }
}

const memoryFallback = (() => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  } satisfies GoalVisionStorage;
})();

function defaultStorage(): GoalVisionStorage {
  try {
    const ls = (globalThis as { localStorage?: GoalVisionStorage }).localStorage;
    if (ls) return ls;
  } catch {
    /* 隐私模式等禁用 localStorage 的环境 */
  }
  return memoryFallback;
}

export function goalVisionKey(dataset: string | null | undefined, goalId: string): string {
  return `${GOAL_VISION_STORAGE_PREFIX}:${dataset || "default"}:${goalId}`;
}

type Listener = (dataset: string, goalId: string) => void;
const listeners = new Set<Listener>();

/** 订阅愿景变化（同页面内即时；跨窗口经 storage 事件） */
export function subscribeGoalVision(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emit(dataset: string | null | undefined, goalId: string) {
  const ds = dataset || "default";
  for (const l of [...listeners]) {
    try {
      l(ds, goalId);
    } catch {
      /* 单个订阅者异常不影响其他订阅者 */
    }
  }
}

export function loadGoalVision(dataset: string | null | undefined, goalId: string, storage: GoalVisionStorage = defaultStorage()): GoalVision {
  try {
    const raw = storage.getItem(goalVisionKey(dataset, goalId));
    return raw ? normalizeGoalVision(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; code?: number };
  return e.name === "QuotaExceededError" || e.name === "NS_ERROR_DOM_QUOTA_REACHED" || e.code === 22 || e.code === 1014;
}

export function saveGoalVision(
  dataset: string | null | undefined,
  goalId: string,
  vision: GoalVision,
  storage?: GoalVisionStorage,
): GoalVision {
  const targetStorage = storage ?? defaultStorage();
  const next = normalizeGoalVision(vision);
  const key = goalVisionKey(dataset, goalId);
  try {
    if (isEmptyGoalVision(next)) targetStorage.removeItem(key);
    else targetStorage.setItem(key, JSON.stringify(next));
  } catch (err) {
    if (isQuotaError(err)) {
      if (dataset === "real" && storage === undefined && typeof window !== "undefined" && (globalThis as { mygo?: unknown }).mygo) {
        realVisionMemory.set(goalId, next);
        emit("real", goalId);
        void syncFullRealGoalVision(goalId, next).catch(() => undefined);
        return next;
      }
      throw new GoalVisionError("quota", "本地空间不够了：试着移除几张灵感图，或换一张更小的照片");
    }
    throw err;
  }
  if (dataset === "real") {
    realVisionMemory.set(goalId, next);
    if (storage === undefined && typeof window !== "undefined" && (globalThis as { mygo?: unknown }).mygo) {
      void syncFullRealGoalVision(goalId, next).catch(() => undefined);
    }
  }
  emit(dataset, goalId);
  return next;
}

export function updateGoalVision(
  dataset: string | null | undefined,
  goalId: string,
  patch: Partial<GoalVision> | ((prev: GoalVision) => GoalVision),
  storage: GoalVisionStorage = defaultStorage(),
): GoalVision {
  const prev = loadGoalVision(dataset, goalId, storage);
  const next = typeof patch === "function" ? patch(prev) : { ...prev, ...patch };
  return saveGoalVision(dataset, goalId, next, storage);
}

let idSeq = 0;
function newPhotoId(): string {
  idSeq += 1;
  const rand = Math.floor(Math.random() * 0xffffff).toString(36);
  return `ph_${Date.now().toString(36)}${idSeq.toString(36)}${rand}`;
}

export function addInspirationPhoto(
  dataset: string | null | undefined,
  goalId: string,
  photo: { dataUrl: string; note?: string },
  opts: { storage?: GoalVisionStorage; now?: () => Date; id?: string } = {},
): GoalVision {
  const storage = opts.storage ?? defaultStorage();
  if (!isAcceptedDataUrl(photo.dataUrl)) {
    throw new GoalVisionError("invalid_image", "只支持 PNG、JPG、WebP 图片");
  }
  const prev = loadGoalVision(dataset, goalId, storage);
  const gallery = prev.gallery ?? [];
  if (gallery.length >= GOAL_VISION_GALLERY_MAX) {
    throw new GoalVisionError("gallery_full", `灵感图集最多 ${GOAL_VISION_GALLERY_MAX} 张，先移除一张再添加`);
  }
  const item: GoalVisionPhoto = {
    id: opts.id ?? newPhotoId(),
    dataUrl: photo.dataUrl,
    addedAt: (opts.now?.() ?? new Date()).toISOString(),
    ...(photo.note?.trim() ? { note: clip(photo.note.trim(), GOAL_VISION_NOTE_MAX) } : {}),
  };
  return saveGoalVision(dataset, goalId, { ...prev, gallery: [...gallery, item] }, storage);
}

export function removeInspirationPhoto(
  dataset: string | null | undefined,
  goalId: string,
  photoId: string,
  storage: GoalVisionStorage = defaultStorage(),
): GoalVision {
  const prev = loadGoalVision(dataset, goalId, storage);
  const gallery = (prev.gallery ?? []).filter((p) => p.id !== photoId);
  return saveGoalVision(dataset, goalId, { ...prev, gallery }, storage);
}

export function clearGoalVision(dataset: string | null | undefined, goalId: string, storage: GoalVisionStorage = defaultStorage()): void {
  storage.removeItem(goalVisionKey(dataset, goalId));
  emit(dataset, goalId);
}

/** localStorage 版仓储；演示模式使用 */
export function createLocalGoalVisionRepository(dataset: string | null | undefined, storage?: GoalVisionStorage): GoalVisionRepository {
  return {
    load: async (goalId) => loadGoalVision(dataset, goalId, storage),
    save: async (goalId, vision) => saveGoalVision(dataset, goalId, vision, storage),
    addPhoto: async (goalId, photo) => addInspirationPhoto(dataset, goalId, photo, { storage }),
    removePhoto: async (goalId, photoId) => removeInspirationPhoto(dataset, goalId, photoId, storage),
    clear: async (goalId) => clearGoalVision(dataset, goalId, storage),
  };
}

/* ─────────────────────── SQLite Attachments 真实仓储 ─────────────────────── */

const VISION_PRESET_TAG_PREFIX = "vision_preset:";
const realVisionMemory = new Map<string, GoalVision>();
const realHydrateInflight = new Map<string, Promise<GoalVision>>();

function writeRealMirror(goalId: string, vision: GoalVision): GoalVision {
  const normalized = normalizeGoalVision(vision);
  realVisionMemory.set(goalId, normalized);
  try {
    const key = goalVisionKey("real", goalId);
    const storage = defaultStorage();
    if (isEmptyGoalVision(normalized)) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(normalized));
  } catch {
    /* SQLite 已持久化，localStorage 满时不阻断真实模式 */
  }
  emit("real", goalId);
  return normalized;
}

export function readCachedRealGoalVision(goalId: string): GoalVision {
  return realVisionMemory.get(goalId) ?? loadGoalVision("real", goalId);
}

function stripPresetTags(tags: readonly string[]): string[] {
  return tags.filter((t) => !t.startsWith(VISION_PRESET_TAG_PREFIX));
}

function extractPresetTag(tags: readonly string[] | undefined): GoalVisionPresetId | undefined {
  if (!tags) return undefined;
  for (const t of tags) {
    if (t.startsWith(VISION_PRESET_TAG_PREFIX)) {
      const id = t.slice(VISION_PRESET_TAG_PREFIX.length);
      if (isGoalVisionPresetId(id)) return id;
    }
  }
  return undefined;
}

/**
 * 从 SQLite Attachments + EntityMemo 水合真实账本的目标愿景封面、灵感图集与一句话宣言。
 */
export async function rehydrateRealGoalVision(goalId: string): Promise<GoalVision> {
  if (!goalId) return {};
  const existing = realHydrateInflight.get(goalId);
  if (existing) return existing;

  const task = (async (): Promise<GoalVision> => {
    try {
      const [atts, memo] = await Promise.all([
        Attachments.list("goal", goalId),
        Attachments.getMemo("goal", goalId),
      ]);
      const covers = atts
        .filter((a) => !a.removed_at && a.role === "vision_cover")
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      const latestCover = covers[0];
      let customCoverDataUrl: string | undefined;
      if (latestCover) {
        const res = await Attachments.readDataURL(latestCover.link_id, false).catch(() => null);
        if (res?.data_url && isAcceptedDataUrl(res.data_url)) {
          customCoverDataUrl = res.data_url;
        }
      }

      const galleryAtts = atts
        .filter((a) => !a.removed_at && a.role === "vision_gallery")
        .sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at))
        .slice(0, GOAL_VISION_GALLERY_MAX);

      const galleryResults = await Promise.all(
        galleryAtts.map(async (att): Promise<GoalVisionPhoto | null> => {
          const res = await Attachments.readDataURL(att.link_id, false).catch(() => null);
          if (!res?.data_url || !isAcceptedDataUrl(res.data_url)) return null;
          return {
            id: att.link_id,
            dataUrl: res.data_url,
            addedAt: att.created_at,
            ...(att.caption?.trim() ? { note: clip(att.caption.trim(), GOAL_VISION_NOTE_MAX) } : {}),
          };
        }),
      );
      const gallery = galleryResults.filter((p): p is GoalVisionPhoto => p !== null);

      const presetFromMemo = extractPresetTag(memo?.tags);
      const mottoFromMemo = memo?.vision_story?.trim()
        ? clip(memo.vision_story.trim(), GOAL_VISION_MOTTO_MAX)
        : undefined;

      const hydrated: GoalVision = {
        ...(!customCoverDataUrl && presetFromMemo ? { coverPresetId: presetFromMemo } : {}),
        ...(customCoverDataUrl ? { customCoverDataUrl } : {}),
        ...(mottoFromMemo ? { motto: mottoFromMemo } : {}),
        ...(gallery.length > 0 ? { gallery } : {}),
      };
      return writeRealMirror(goalId, hydrated);
    } catch {
      return readCachedRealGoalVision(goalId);
    } finally {
      realHydrateInflight.delete(goalId);
    }
  })();

  realHydrateInflight.set(goalId, task);
  return task;
}

export async function syncRealGoalMemoFields(
  goalId: string,
  patch: { motto?: string | null; coverPresetId?: string | null },
): Promise<void> {
  const currentMemo = await Attachments.getMemo("goal", goalId).catch(() => null);
  const baseTags = stripPresetTags(currentMemo?.tags ?? []);
  const nextPreset =
    patch.coverPresetId !== undefined
      ? patch.coverPresetId && isGoalVisionPresetId(patch.coverPresetId)
        ? patch.coverPresetId
        : null
      : extractPresetTag(currentMemo?.tags) ?? null;
  if (nextPreset) {
    baseTags.push(`${VISION_PRESET_TAG_PREFIX}${nextPreset}`);
  }
  const nextMotto =
    patch.motto !== undefined ? (patch.motto ?? "").trim() : (currentMemo?.vision_story ?? "");

  await Attachments.upsertMemo({
    entity_type: "goal",
    entity_id: goalId,
    tags: baseTags,
    order_no: currentMemo?.order_no ?? "",
    ...(currentMemo?.warranty_until ? { warranty_until: currentMemo.warranty_until } : {}),
    companion: currentMemo?.companion ?? "",
    location: currentMemo?.location ?? "",
    external_url: currentMemo?.external_url ?? "",
    vision_story: clip(nextMotto, GOAL_VISION_MOTTO_MAX),
    memo_markdown: currentMemo?.memo_markdown ?? "",
  });
}

async function removeActiveCoverLinks(goalId: string, keepLinkId?: string): Promise<void> {
  const atts = await Attachments.list("goal", goalId).catch(() => [] as AttachmentItem[]);
  for (const att of atts) {
    if (!att.removed_at && att.role === "vision_cover" && att.link_id !== keepLinkId) {
      await Attachments.remove(att.link_id).catch(() => undefined);
    }
  }
}

export async function saveRealGoalCoverPhoto(goalId: string, dataUrl: string): Promise<GoalVision> {
  if (!isAcceptedDataUrl(dataUrl)) {
    throw new GoalVisionError("invalid_image", "只支持 PNG、JPG、WebP 图片");
  }
  const mimeMatch = /^data:(image\/[a-z0-9+.-]+);base64,/i.exec(dataUrl);
  const mimeType = mimeMatch?.[1]?.toLowerCase() ?? "image/webp";
  const ext = mimeType === "image/png" ? "png" : mimeType === "image/jpeg" ? "jpg" : "webp";
  const created = await Attachments.attach({
    entity_type: "goal",
    entity_id: goalId,
    role: "vision_cover",
    orig_filename: `goal-cover-${goalId}.${ext}`,
    mime_type: mimeType,
    data_base64: dataUrl,
  });
  await removeActiveCoverLinks(goalId, created.link_id);
  await syncRealGoalMemoFields(goalId, { coverPresetId: null }).catch(() => undefined);
  return rehydrateRealGoalVision(goalId);
}

export async function clearRealGoalCoverPhoto(goalId: string): Promise<void> {
  await removeActiveCoverLinks(goalId);
}

export async function addRealGoalGalleryPhoto(
  goalId: string,
  photo: { dataUrl: string; note?: string },
): Promise<GoalVision> {
  if (!isAcceptedDataUrl(photo.dataUrl)) {
    throw new GoalVisionError("invalid_image", "只支持 PNG、JPG、WebP 图片");
  }
  const existing = await Attachments.list("goal", goalId).catch(() => [] as AttachmentItem[]);
  const galleryCount = existing.filter((a) => !a.removed_at && a.role === "vision_gallery").length;
  if (galleryCount >= GOAL_VISION_GALLERY_MAX) {
    throw new GoalVisionError("gallery_full", `灵感图集最多 ${GOAL_VISION_GALLERY_MAX} 张，先移除一张再添加`);
  }
  const mimeMatch = /^data:(image\/[a-z0-9+.-]+);base64,/i.exec(photo.dataUrl);
  const mimeType = mimeMatch?.[1]?.toLowerCase() ?? "image/webp";
  const ext = mimeType === "image/png" ? "png" : mimeType === "image/jpeg" ? "jpg" : "webp";
  await Attachments.attach({
    entity_type: "goal",
    entity_id: goalId,
    role: "vision_gallery",
    caption: photo.note?.trim() ? clip(photo.note.trim(), GOAL_VISION_NOTE_MAX) : undefined,
    sort_order: galleryCount,
    orig_filename: `goal-gallery-${Date.now()}.${ext}`,
    mime_type: mimeType,
    data_base64: photo.dataUrl,
  });
  return rehydrateRealGoalVision(goalId);
}

export async function removeRealGoalGalleryPhoto(goalId: string, linkId: string): Promise<GoalVision> {
  await Attachments.remove(linkId);
  return rehydrateRealGoalVision(goalId);
}

export async function syncFullRealGoalVision(goalId: string, vision: GoalVision): Promise<GoalVision> {
  const next = normalizeGoalVision(vision);
  writeRealMirror(goalId, next);
  if (next.customCoverDataUrl) {
    await saveRealGoalCoverPhoto(goalId, next.customCoverDataUrl);
  } else {
    await clearRealGoalCoverPhoto(goalId);
  }
  await syncRealGoalMemoFields(goalId, {
    motto: next.motto ?? null,
    coverPresetId: next.coverPresetId ?? null,
  });
  return rehydrateRealGoalVision(goalId);
}

export function createSqliteGoalVisionRepository(): GoalVisionRepository {
  return {
    load: (goalId) => rehydrateRealGoalVision(goalId),
    save: (goalId, vision) => syncFullRealGoalVision(goalId, vision),
    addPhoto: (goalId, photo) => addRealGoalGalleryPhoto(goalId, photo),
    removePhoto: (goalId, photoId) => removeRealGoalGalleryPhoto(goalId, photoId),
    clear: async (goalId) => {
      const atts = await Attachments.list("goal", goalId).catch(() => [] as AttachmentItem[]);
      for (const a of atts) {
        if (!a.removed_at) await Attachments.remove(a.link_id).catch(() => undefined);
      }
      await syncRealGoalMemoFields(goalId, { motto: null, coverPresetId: null }).catch(() => undefined);
      clearGoalVision("real", goalId);
      realVisionMemory.delete(goalId);
    },
  };
}

if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("storage", (e) => {
    if (!e.key?.startsWith(`${GOAL_VISION_STORAGE_PREFIX}:`)) return;
    const rest = e.key.slice(GOAL_VISION_STORAGE_PREFIX.length + 1);
    const sep = rest.indexOf(":");
    if (sep > 0) emit(rest.slice(0, sep), rest.slice(sep + 1));
  });
}

/* ───────────────────────────── 图片压缩 ───────────────────────────── */

/** 等比缩放到长边不超过 maxEdge（不放大） */
export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { width: 0, height: 0 };
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** 从粘贴 / 拖放的 DataTransfer 里取第一张可用图片 */
export function extractImageFile(data: DataTransfer | null | undefined): File | null {
  if (!data) return null;
  if (data.items) {
    for (const item of Array.from(data.items)) {
      if (item.kind === "file" && isAcceptedImageType(item.type)) {
        const f = item.getAsFile();
        if (f) return f;
      }
    }
  }
  if (data.files) {
    for (const f of Array.from(data.files)) if (isAcceptedImageType(f.type)) return f;
  }
  return null;
}

export interface CompressOptions {
  /** 长边像素上限：封面 1600（16:10 视网膜屏足够），灵感图 1280 */
  maxEdge?: number;
  quality?: number;
}

/**
 * 浏览器端压缩：解码 → 等比缩放 → WebP（不支持时 JPEG）。
 * 若首轮结果仍超过上限，再降一档尺寸和质量重试一次。
 */
export async function compressImageToDataUrl(file: Blob, opts: CompressOptions = {}): Promise<string> {
  if (!isAcceptedImageType(file.type)) throw new GoalVisionError("invalid_image", "只支持 PNG、JPG、WebP 图片");
  if (file.size > GOAL_VISION_INPUT_MAX_BYTES) throw new GoalVisionError("too_large", "图片超过 25 MB，换一张小一点的吧");
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new GoalVisionError("decode_failed", "这张图片无法读取，换一张试试");
  }
  try {
    const attempt = (maxEdge: number, quality: number) => {
      const size = fitWithin(bitmap!.width, bitmap!.height, maxEdge);
      const canvas = document.createElement("canvas");
      canvas.width = size.width;
      canvas.height = size.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new GoalVisionError("decode_failed", "浏览器无法处理这张图片");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap!, 0, 0, size.width, size.height);
      const webp = canvas.toDataURL("image/webp", quality);
      return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/jpeg", quality);
    };
    const maxEdge = opts.maxEdge ?? 1600;
    const quality = opts.quality ?? 0.82;
    let url = attempt(maxEdge, quality);
    if (url.length > GOAL_VISION_DATA_URL_MAX) url = attempt(Math.round(maxEdge * 0.7), Math.max(0.6, quality - 0.15));
    if (url.length > GOAL_VISION_DATA_URL_MAX) throw new GoalVisionError("too_large", "压缩后仍然太大，换一张小一点的吧");
    return url;
  } finally {
    bitmap.close();
  }
}
