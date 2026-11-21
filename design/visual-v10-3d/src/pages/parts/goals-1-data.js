/* ========= 3D 目标宇宙 · 数据与口径 =========
   距离 = 剩余时间（对数：近处拉开、远处压缩，环上写着刻度）；方位 = 目标类别（6 个扇区）；大小 = 金额（按面积，最小有下限）；颜色 = 可行性。
   可行性（每个目标单独算，0% 收益，不预测收益）：每月需存 = (目标 − 已存) ÷ 剩余月数；
   绿 = 现在每月给它存的 ≥ 每月需存；黄 = 差额在现在月存额的 50% 以内（调一调能追上）；红 = 差得更多，或死线前已来不及。 */
const Y = window.Y, I = Y.icon, esc = Y.esc, $ = Y.$, $$ = Y.$$;
const { main, tbar } = Y.shell({ page: 'goals', crumbs: ['目标', '3D · 目标宇宙'] });
const TODAY = '2026-11-21', MONTHLY = 12000; /* 每月能存（月结余），已全部分配给下面 9 个目标 */
const SECTORS = [{ id: 'safe', name: '安全', icon: 'shield' }, { id: 'family', name: '家庭', icon: 'users' }, { id: 'home', name: '居住', icon: 'house' }, { id: 'retire', name: '退休', icon: 'hourglass' }, { id: 'move', name: '出行', icon: 'car' }, { id: 'grow', name: '成长与享受', icon: 'plane' }];
const GOALS = [
  { id: 'trip', name: '日本赏樱', sec: 'grow', A: 24000, S: 16400, due: '2027-03-25', c: 1900 },
  { id: 'emergency', name: '应急金 6 个月', sec: 'safe', A: 90000, S: 64000, due: '2027-06-30', c: 2600 },
  { id: 'laptop', name: '换电脑', sec: 'grow', A: 16000, S: 10000, due: '2027-09-30', c: 600 },
  { id: 'parents', name: '父母医疗备用金', sec: 'family', A: 80000, S: 52000, due: '2028-06-30', c: 1300 },
  { id: 'loan', name: '还清亲友借款', sec: 'family', A: 300000, S: 0, due: '2028-12-31', c: 2000, note: '资产页的 30 万亲友借款；借给你买房首付的那笔' },
  { id: 'car', name: '换车', sec: 'move', A: 150000, S: 80000, due: '2031-10-31', c: 900 },
  { id: 'edu', name: '孩子教育金', sec: 'family', A: 400000, S: 150000, due: '2044-09-01', c: 1200 },
  { id: 'down', name: '换房首付（改善）', sec: 'home', A: 1200000, S: 80000, due: '2033-06-30', c: 300 },
  { id: 'retire', name: '退休补充', sec: 'retire', A: 1000000, S: 320000, due: '2058-12-31', c: 1200 }
];
const monthsBetween = (a, b) => { const [y1, m1, d1] = a.split('-').map(Number), [y2, m2, d2] = b.split('-').map(Number); return (y2 - y1) * 12 + (m2 - m1) + (d2 - d1) / 30.44; };
GOALS.forEach(g => (g.m0 = monthsBetween(TODAY, g.due)));
const AMAX = Math.max(...GOALS.map(g => g.A));
/* 状态随「推迟 N 个月」变化：N 个月里一分不存、死线不动 */
function evalGoal(g, delay = 0) {
  const m = g.m0 - delay, need = g.A - g.S;
  if (m <= 0.5) return { m, r: Infinity, st: 'r', late: true };
  const r = need / m, k = g.c > 0 ? r / g.c : Infinity;
  return { m, r, k, st: r <= g.c ? 'g' : k <= 1.5 ? 'y' : 'r', late: false };
}
const ST = { g: { name: '轻松', cls: 'st-g', badge: 'badge-positive', icon: 'circle-check' }, y: { name: '需调整', cls: 'st-y', badge: 'badge-warning', icon: 'circle-alert' }, r: { name: '不现实', cls: 'st-r', badge: 'badge-danger', icon: 'triangle-alert' } };
const rad = m => Math.log2(1 + Math.max(0, m) / 6) * 1.02 + 0.5; /* 0 月 → 0.5（太阳边上），6 月 → 1.52，30 年 → 6.6 */
const RINGS = [[6, '6 个月'], [12, '1 年'], [36, '3 年'], [60, '5 年'], [120, '10 年'], [240, '20 年'], [384, '32 年']];
const RMAX = rad(384);
const fmtDue = d => d.slice(0, 4) + '-' + d.slice(5, 7);
const fmtM = m => (m < 12 ? Math.round(m) + ' 个月' : (m / 12).toFixed(m < 60 ? 1 : 0).replace(/\.0$/, '') + ' 年');
const perMonth = r => (r === Infinity ? '来不及' : Y.int(r) + '/月');
/* 每个目标的方位：扇区中心 ± 偏移（同扇区多目标时散开） */
GOALS.forEach(g => { const si = SECTORS.findIndex(s => s.id === g.sec), same = GOALS.filter(x => x.sec === g.sec), k = same.indexOf(g), n = same.length; g.th = (90 + si * 60 + (n > 1 ? (k - (n - 1) / 2) * (46 / (n - 1 || 1)) : 0)) * Math.PI / 180; g.size = 0.13 + 0.5 * Math.sqrt(g.A / AMAX); });
const S0 = { sel: Y.param('goal') || null, delay: +(Y.param('delay') || 0), r: Y.param('r') === '2d' ? '2d' : '3d' };
main.innerHTML = `<div class="sp">
  <section class="vp" id="vp" aria-label="3D 目标宇宙：中心是今天，离中心越远死线越远；拖动旋转，滚轮缩放，双击复位，点星球看详情">
    <div class="ov ov-tl" id="vptop"></div>
    <div class="ov ov-tr ov-card dl" id="delaybox">${I('hourglass', 'i14')}<span class="fm">如果推迟</span><input type="range" class="rng" id="delay" min="0" max="24" step="1" aria-label="推迟多少个月才开始存"><span class="v" id="delayv"></span></div>
    <div class="ov ov-bl ov-card" id="legend"></div>
    <div class="ov ov-br" id="hint"><div>${I('move', 'i12')} 拖动旋转 · 滚轮缩放 · 双击复位 · 点星球看详情 · Esc 返回</div><div class="fps" id="fps">静止时不重绘</div></div>
  </section>
  <aside class="panel" id="panel" aria-label="2D 精确读数"></aside>
</div>`;
tbar.innerHTML = `
  <div class="seg" id="presets" role="group" aria-label="视角">
    <button data-v="iso" title="斜视：宇宙总览（1）">${I('orbit', 'i14')}总览</button>
    <button data-v="top" title="俯视 = 时间罗盘：等于 2D 极坐标图（2）">${I('target', 'i14')}俯视<span class="hide-narrow"> = 罗盘</span></button>
    <button data-v="near" title="只看 3 年内：逼近的那几颗（3）">${I('crosshair', 'i14')}3 年内</button>
  </div>
  <button class="btn btn-ghost btn-icon" data-z="out" aria-label="缩小" title="缩小（−）">${I('zoom-out')}</button>
  <button class="btn btn-ghost btn-icon" data-z="in" aria-label="放大" title="放大（+）">${I('zoom-in')}</button>
  <button class="btn btn-ghost btn-icon" data-z="reset" aria-label="复位视角" title="复位（0 / 双击）">${I('rotate-ccw')}</button>
  <div class="vsep"></div>
  <div class="seg" id="rmode" role="group" aria-label="呈现"><button data-v="3d">${I('orbit', 'i14')}3D</button><button data-v="2d">${I('target', 'i14')}2D</button></div>
  <span class="ml row xs mf hide-narrow" style="gap:6px">${I('info', 'i14')}今天 ${TODAY} · 每月能存 ${Y.int(MONTHLY)} · 按 0% 收益算</span>`;
Y.seg($('#rmode'), S0.r);
const vp = $('#vp'), panel = $('#panel');
