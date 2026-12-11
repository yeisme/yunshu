// 纯函数物理与几何：无 DOM、无 React，全部可在 bun:test 里直接断言。
export interface SpringConfig {
  readonly zeta: number;
  readonly omega: number;
}

/** 与 style.css 的 linear() 曲线同参（附录 B）：settle ≈ ln(500)/(ζω) */
export const SPRINGS = {
  snap: { zeta: 0.72, omega: 18.8 }, // 460ms，过冲 3.8%：卡组 / 标尺落位、撕票
  glide: { zeta: 0.82, omega: 19.9 }, // 380ms，过冲 1.1%：胶囊滑块、侧栏滑块、标尺吸附
  pop: { zeta: 0.5, omega: 29.6 }, // 420ms，过冲 16.3%：勾选
  lift: { zeta: 0.68, omega: 18.3 }, // 500ms，过冲 5.4%：卡包抽卡
} as const satisfies Record<string, SpringConfig>;

/** 扩展弹簧预设（供新开源动效组件与 Motion Studio 使用，保持附录 B SPRINGS 契约不变）。 */
export const EXTENDED_SPRINGS = {
  ...SPRINGS,
  gentle: { zeta: 0.9, omega: 12.5 }, // 550ms，近无过冲：页面切入、手风琴展开
  snappy: { zeta: 0.78, omega: 26.0 }, // 300ms，干脆回弹：按钮按压、Tooltip、标签切换
  bouncy: { zeta: 0.45, omega: 22.0 }, // 620ms，活泼过冲：徽章弹出、图标微交互
  velvet: { zeta: 0.96, omega: 15.0 }, // 430ms，临界阻尼顺滑：模态框、抽屉
  taut: { zeta: 0.88, omega: 32.0 }, // 220ms，极快响应：Hover 指示器、快捷键反馈
  elasticSoft: { zeta: 0.58, omega: 16.4 }, // 650ms，柔和弹性：卡片翻转、3D 落位
} as const satisfies Record<string, SpringConfig>;

/** 半隐式欧拉单步；返回 [x, v]。 */
export function stepSpring(x: number, v: number, target: number, cfg: SpringConfig, dt: number): [number, number] {
  const a = -2 * cfg.zeta * cfg.omega * v - cfg.omega * cfg.omega * (x - target);
  const nv = v + a * dt;
  return [x + nv * dt, nv];
}

/** 推进一帧：固定 1/240s 子步，单帧最多推进 50ms（掉帧保护），30–120Hz 手感一致。 */
export function advanceSpring(x: number, v: number, target: number, cfg: SpringConfig, frameDt: number): [number, number] {
  let rest = Math.min(frameDt, 0.05);
  let nx = x;
  let nv = v;
  while (rest > 1e-6) {
    const h = Math.min(1 / 240, rest);
    [nx, nv] = stepSpring(nx, nv, target, cfg, h);
    rest -= h;
  }
  return [nx, nv];
}

export function isSpringAtRest(x: number, v: number, target: number, eps = 0.0015): boolean {
  return Math.abs(x - target) < eps && Math.abs(v) < eps * 10;
}

/** iOS 橡皮筋：越界距离 → 视觉位移（与 dimension 同单位）。 */
export function rubberBand(overshoot: number, dimension: number, c = 0.55): number {
  const o = Math.abs(overshoot);
  return Math.sign(overshoot) * (1 - 1 / ((o * c) / dimension + 1)) * dimension;
}

export function clampWithRubber(raw: number, min: number, max: number, dimension = 1): number {
  if (raw < min) return min + rubberBand(raw - min, dimension);
  if (raw > max) return max + rubberBand(raw - max, dimension);
  return raw;
}

/** 惯性投射：松手位置 + 速度 × 时间常数（秒）。 */
export function projectRelease(pos: number, velocity: number, tau = 0.18): number {
  return pos + velocity * tau;
}

/** detents 必须升序。 */
export function nearestDetent(value: number, detents: readonly number[]): number {
  if (detents.length === 0) return value;
  let lo = 0;
  let hi = detents.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (detents[mid]! < value) lo = mid + 1;
    else hi = mid;
  }
  const right = detents[lo]!;
  const left = detents[Math.max(0, lo - 1)]!;
  return Math.abs(value - left) <= Math.abs(right - value) ? left : right;
}

/** 磁吸：半径内按距离线性增强的拉力；返回吸附后位置与当前所在停靠点。 */
export function magneticPull(pos: number, detents: readonly number[], radius = 0.32, strength = 0.38): { pos: number; detent: number | null } {
  if (detents.length === 0) return { pos, detent: null };
  const d = nearestDetent(pos, detents);
  const dist = Math.abs(pos - d);
  if (dist >= radius) return { pos, detent: null };
  return { pos: pos + (d - pos) * strength * (1 - dist / radius), detent: d };
}

/** 最近 windowMs 内样本的最小二乘斜率（单位 / 秒）；t 为 performance.now() 毫秒。 */
export function estimateVelocity(samples: readonly { t: number; x: number }[], windowMs = 80): number {
  const last = samples.at(-1);
  if (!last) return 0;
  const win = samples.filter((s) => last.t - s.t <= windowMs);
  if (win.length < 2) return 0;
  const mt = win.reduce((a, s) => a + s.t, 0) / win.length;
  const mx = win.reduce((a, s) => a + s.x, 0) / win.length;
  let num = 0;
  let den = 0;
  for (const s of win) {
    num += (s.t - mt) * (s.x - mx);
    den += (s.t - mt) ** 2;
  }
  return den === 0 ? 0 : (num / den) * 1000;
}

export interface FanGeometry {
  readonly cardW: number;
  readonly cardH: number;
  readonly rotStep: number;
  readonly txStep: number;
  readonly tyQuad: number;
  readonly scaleStep: number;
  readonly originY: number;
}
export const FAN_MOBILE: FanGeometry = { cardW: 156, cardH: 224, rotStep: 7, txStep: 22, tyQuad: 5, scaleStep: 0.05, originY: 1.32 };
export const FAN_DESKTOP: FanGeometry = { cardW: 184, cardH: 256, rotStep: 7.5, txStep: 40, tyQuad: 5, scaleStep: 0.045, originY: 1.32 };
/** v2.1 大画幅 3D 景深悬浮叠卡舞台几何（约 1.8×~2.1× 面积，后排 2~3 张卡清晰露边） */
export const FAN_STAGE_DESKTOP: FanGeometry = { cardW: 252, cardH: 334, rotStep: 8.5, txStep: 86, tyQuad: 10, scaleStep: 0.085, originY: 1.32 };
export const FAN_STAGE_WIDE: FanGeometry = { cardW: 292, cardH: 372, rotStep: 9, txStep: 112, tyQuad: 12, scaleStep: 0.09, originY: 1.32 };
/** v2.3 手机端大画幅全宽沉浸卡默认几何（390px 屏下约 312×412px，两侧露边提示左右滑切） */
export const FAN_STAGE_MOBILE: FanGeometry = { cardW: 312, cardH: 412, rotStep: 4.5, txStep: 296, tyQuad: 10, scaleStep: 0.09, originY: 1.25 };

/** 按移动端舞台实际宽度流体计算大画幅卡尺寸，绝不再缩成小邮票 */
export function computeMobileStageGeometry(stageWidth: number): FanGeometry {
  const safeWidth = Math.max(280, stageWidth);
  const cardW = Math.round(Math.max(264, Math.min(352, safeWidth * 0.82)));
  const cardH = Math.round(cardW * 1.32);
  const txStep = Math.round(cardW * 0.94);
  return {
    ...FAN_STAGE_MOBILE,
    cardW,
    cardH,
    txStep,
  };
}

export interface FanPose {
  tx: number;
  ty: number;
  rot: number;
  scale: number;
  opacity: number;
  z: number;
}

export interface FanStagePose3D extends FanPose {
  tz: number;
  rotY: number;
  blurPx: number;
}

export function fanPose(f: number, g: FanGeometry): FanPose {
  const a = Math.abs(f);
  const rot = (Math.max(-2, Math.min(2, f)) + (a > 2 ? Math.sign(f) * (a - 2) * 0.5 : 0)) * g.rotStep;
  return {
    tx: f * g.txStep,
    ty: g.tyQuad * f * f,
    rot,
    scale: 1 - g.scaleStep * Math.min(a, 2.5),
    opacity: Math.max(0, Math.min(1, 2.6 - a)),
    z: 100 - Math.round(a * 10),
  };
}

export function fanStagePose3D(f: number, g: FanGeometry): FanStagePose3D {
  const a = Math.abs(f);
  const clamped = Math.min(a, 3.2);
  const rot = (Math.max(-2.4, Math.min(2.4, f)) + (a > 2.4 ? Math.sign(f) * (a - 2.4) * 0.4 : 0)) * g.rotStep;
  const rotY = Math.max(-16, Math.min(16, -f * 7.5));
  const tz = -Math.round(clamped * 48);
  const scale = Math.max(0.72, 1 - g.scaleStep * Math.min(a, 3));
  const opacity = a <= 0.05 ? 1 : Math.max(0, Math.min(0.92, 1.02 - a * 0.25));
  const blurPx = a <= 0.85 ? 0 : Math.min(1.8, (a - 0.85) * 0.75);
  return {
    tx: f * g.txStep,
    ty: g.tyQuad * Math.min(a, 2.8) * Math.min(a, 2.8),
    tz,
    rot,
    rotY,
    scale,
    opacity: Number(opacity.toFixed(3)),
    blurPx: Number(blurPx.toFixed(2)),
    z: 100 - Math.round(a * 12),
  };
}

export function fanCssTransform(f: number, g: FanGeometry): string {
  const p = fanPose(f, g);
  return `translate3d(${p.tx.toFixed(2)}px, ${p.ty.toFixed(2)}px, 0) rotate(${p.rot.toFixed(3)}deg) scale(${p.scale.toFixed(4)})`;
}

export function fanStageCssTransform3D(f: number, g: FanGeometry): string {
  const p = fanStagePose3D(f, g);
  return `translate3d(${p.tx.toFixed(2)}px, ${p.ty.toFixed(2)}px, ${p.tz.toFixed(1)}px) rotateY(${p.rotY.toFixed(2)}deg) rotate(${p.rot.toFixed(3)}deg) scale(${p.scale.toFixed(4)})`;
}

/** 手机端全宽沉浸轮播 3D 姿态：主卡 1:1 饱满居中，左右邻卡以景深缩进露边，滑切更具空间立体感 */
export function mobileCarouselPose3D(f: number, g: FanGeometry): FanStagePose3D {
  const a = Math.abs(f);
  const clamped = Math.min(a, 2.2);
  const tx = f * g.txStep;
  const ty = g.tyQuad * Math.min(a, 1.8) * Math.min(a, 1.8);
  const tz = clamped === 0 ? 0 : -Math.round(clamped * 42);
  const rotY = f === 0 ? 0 : Math.max(-14, Math.min(14, -f * 11));
  const rot = Math.max(-6, Math.min(6, f * g.rotStep));
  const scale = Math.max(0.82, 1 - g.scaleStep * Math.min(a, 1.8));
  const opacity = a <= 0.05 ? 1 : a >= 1.85 ? 0 : Math.max(0, Math.min(0.84, 1.04 - a * 0.34));
  const blurPx = a <= 0.85 ? 0 : Math.min(1.4, (a - 0.85) * 0.9);
  return {
    tx,
    ty,
    tz,
    rot,
    rotY,
    scale,
    opacity: Number(opacity.toFixed(3)),
    blurPx: Number(blurPx.toFixed(2)),
    z: 100 - Math.round(a * 16),
  };
}

export function mobileCarouselCssTransform3D(f: number, g: FanGeometry): string {
  const p = mobileCarouselPose3D(f, g);
  return `translate3d(${p.tx.toFixed(2)}px, ${p.ty.toFixed(2)}px, ${p.tz.toFixed(1)}px) rotateY(${p.rotY.toFixed(2)}deg) rotate(${p.rot.toFixed(3)}deg) scale(${p.scale.toFixed(4)})`;
}

/** f 处卡片轴对齐包围盒相对卡片中心的最大横向伸展（px）。附录 C：mobile 176.5 / desktop 240.5。 */
export function fanReach(g: FanGeometry, f = 2): number {
  const p = fanPose(f, g);
  const th = (p.rot * Math.PI) / 180;
  const ox = g.cardW / 2;
  const oy = g.cardH * g.originY;
  let reach = 0;
  for (const [x, y] of [[0, 0], [g.cardW, 0], [0, g.cardH], [g.cardW, g.cardH]] as const) {
    const dx = (x - ox) * p.scale;
    const dy = (y - oy) * p.scale;
    const rx = dx * Math.cos(th) - dy * Math.sin(th) + ox + p.tx;
    reach = Math.max(reach, Math.abs(rx - g.cardW / 2));
  }
  return reach;
}

export function computeFanScale(stageWidth: number, g: FanGeometry, air = 8): number {
  return Math.max(0.6, Math.min(1, (stageWidth / 2 - air) / fanReach(g)));
}

/** 卡序 ↔ 天数分段线性映射；days 为每张卡的 dayOffset（非降序）。 */
export function indexToDay(pos: number, days: readonly number[]): number {
  if (days.length === 0) return 0;
  const i = Math.max(0, Math.min(days.length - 1, Math.floor(pos)));
  const j = Math.min(days.length - 1, i + 1);
  return days[i]! + (days[j]! - days[i]!) * Math.max(0, Math.min(1, pos - i));
}

export function dayToIndex(day: number, days: readonly number[]): number {
  if (days.length === 0) return 0;
  if (day <= days[0]!) return 0;
  for (let i = 0; i < days.length - 1; i++) {
    const a = days[i]!;
    const b = days[i + 1]!;
    if (day <= b) return b === a ? i : i + (day - a) / (b - a);
  }
  return days.length - 1;
}

export const easeOutQuart = (t: number): number => 1 - (1 - t) ** 4;
export const easeOutExpo = (t: number): number => (t >= 1 ? 1 : t <= 0 ? 0 : 1 - 2 ** (-10 * t));
export const easeInOutCubic = (t: number): number => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
export const easeOutBack = (t: number, s = 1.70158): number => 1 + (s + 1) * (t - 1) ** 3 + s * (t - 1) ** 2;
export const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);

/** 整数分插值：每一帧都是安全整数（money-frontend 契约精神）。 */
export function lerpMinor(from: number, to: number, t: number): number {
  // Work from the nearer endpoint to preserve exact cents across large sign changes.
  return Math.round(t <= 0.5 ? from + (to - from) * t : to + (from - to) * (1 - t));
}

export type StaggerPattern = "linear" | "reverse" | "center-out" | "radial";

export interface StaggerDelayOptions {
  baseMs?: number;
  stepMs?: number;
  maxMs?: number;
  pattern?: StaggerPattern;
  columns?: number;
}

/** 计算列表或 2D 网格元素的交错延迟（ms），带上限封顶防止长列表拖沓。 */
export function computeStaggerDelay(index: number, count: number, opts: StaggerDelayOptions = {}): number {
  const { baseMs = 0, stepMs = 36, maxMs = 420, pattern = "linear", columns = 1 } = opts;
  if (count <= 1 || index < 0) return baseMs;
  const safeIdx = Math.min(index, count - 1);
  let rank = safeIdx;
  if (pattern === "reverse") {
    rank = count - 1 - safeIdx;
  } else if (pattern === "center-out") {
    const mid = (count - 1) / 2;
    rank = Math.abs(safeIdx - mid);
  } else if (pattern === "radial" && columns > 1) {
    const rows = Math.ceil(count / columns);
    const r = Math.floor(safeIdx / columns);
    const c = safeIdx % columns;
    const midR = (rows - 1) / 2;
    const midC = (columns - 1) / 2;
    rank = Math.hypot(r - midR, c - midC);
  }
  return Math.round(baseMs + Math.min(maxMs, rank * stepMs));
}

/** 2D 磁吸位移：指针进入半径内时返回平滑偏移量（px）。 */
export function computeMagneticPull2D(
  dx: number,
  dy: number,
  radius = 64,
  strength = 0.35,
): { x: number; y: number; active: boolean } {
  const dist = Math.hypot(dx, dy);
  if (dist >= radius || radius <= 0) return { x: 0, y: 0, active: false };
  const falloff = (1 - dist / radius) * strength;
  return { x: dx * falloff, y: dy * falloff, active: true };
}

/** 归一化坐标 [-1, 1] → 3D 卡片倾角与高光坐标（百分比 0..100）。 */
export function computeTilt3D(
  normX: number,
  normY: number,
  maxDeg = 10,
): { rotateX: number; rotateY: number; glareX: number; glareY: number } {
  const nx = Math.max(-1, Math.min(1, normX));
  const ny = Math.max(-1, Math.min(1, normY));
  return {
    rotateX: Number((-ny * maxDeg).toFixed(2)),
    rotateY: Number((nx * maxDeg).toFixed(2)),
    glareX: Number(((nx + 1) * 50).toFixed(1)),
    glareY: Number(((ny + 1) * 50).toFixed(1)),
  };
}

/** macOS Dock 邻近余弦放大曲线：距离中心越近缩放越大，超出半径回落为 1。 */
export function computeDockScale(distancePx: number, maxScale = 1.45, radiusPx = 120): number {
  const d = Math.abs(distancePx);
  if (d >= radiusPx || radiusPx <= 0 || maxScale <= 1) return 1;
  const wave = 0.5 * (1 + Math.cos((Math.PI * d) / radiusPx));
  return Number((1 + (maxScale - 1) * wave).toFixed(4));
}
