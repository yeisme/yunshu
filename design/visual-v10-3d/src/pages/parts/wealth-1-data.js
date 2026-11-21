/* ========= 3D 资产净值空间 · 数据（万元，年末；2026 = 截至 11-20）=========
   故事：2019 买房，首付几乎全靠亲友借款 + 装修贷 → 负债第一次超过资产；房价 2021 起回落；负债 2020 见顶后逐年还；2022 年资产重新超过负债。
   结论句全部由数据算出来，不手写。 */
const Y = window.Y, I = Y.icon, esc = Y.esc, $ = Y.$, $$ = Y.$$;
const { main, tbar } = Y.shell({ page: 'wealth', crumbs: ['资产', '3D · 资产净值空间'] });
const YEARS = [2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026];
const PART = 2026;
const A = { 现金: [1.2, 2.6, 4.8, 8.5, 2.2, 3.0, 4.1, 5.6, 7.9, 9.8, 12.4, 14.6], 投资: [0, 0.8, 2.6, 6.9, 1.0, 2.4, 4.6, 6.1, 9.8, 14.2, 19.6, 24.3], 房产: [0, 0, 0, 0, 380, 381, 362, 340, 326, 318, 312, 309], 车与设备: [0.6, 0.8, 1.1, 1.3, 6.0, 22.0, 19.5, 16.9, 14.6, 12.8, 11.2, 10.1] };
const L = { 房贷: [0, 0, 0, 0, 266, 259.5, 252.8, 245.9, 238.8, 231.5, 224.0, 216.4], 亲友借款: [0, 0, 0, 0, 114, 112, 108, 98, 84, 66, 46, 30], 车贷: [0, 0, 0, 0, 0, 12, 8.2, 4.2, 0, 0, 0, 0], 消费贷: [0.9, 0.6, 0.3, 0, 25, 31, 24, 16, 9, 4, 1.5, 0.6] };
const NOTE = { 2019: '买房：首付靠亲友借款 114 万 + 装修贷 25 万', 2020: '买车（车贷 12 万）+ 婚礼消费贷', 2021: '房价开始回落', 2023: '车贷还清', 2025: '消费贷基本还清' };
const r1 = x => Math.round(x * 10) / 10;
const sumAt = (o, i) => r1(Object.values(o).reduce((s, a) => s + a[i], 0));
const TA = YEARS.map((_, i) => sumAt(A, i)), TL = YEARS.map((_, i) => sumAt(L, i)), NW = YEARS.map((_, i) => r1(TA[i] - TL[i]));
/* 关键年份：由数据算 */
const peakI = TL.reduce((b, v, i) => (v > TL[b] ? i : b), 0);
const firstNeg = NW.findIndex(v => v < 0);
const crossI = NW.findIndex((v, i) => i > firstNeg && v >= 0 && NW[i - 1] < 0);
const crossT = crossI > 0 ? (0 - NW[crossI - 1]) / (NW[crossI] - NW[crossI - 1]) : 0;
const W2 = v => Y.wan(v * 10000, { d: 1 });
/* 车道：前 → 后。合计在最前（正视时它挡住后面的分项，正好就是 2D 合计图） */
const LANES = [
  { id: 'tot', name: '合计', up: [['资产合计', TA]], down: [['负债合计', TL]] },
  { id: 'fin', name: '金融', up: [['现金', A.现金], ['投资', A.投资]], down: [['消费贷', L.消费贷]] },
  { id: 'car', name: '车与设备', up: [['车与设备', A.车与设备]], down: [['车贷', L.车贷]] },
  { id: 'home', name: '住房', up: [['房产', A.房产]], down: [['房贷', L.房贷], ['亲友借款', L.亲友借款]] }
];
const S0 = { selI: Y.param('y') ? YEARS.indexOf(+Y.param('y')) : crossI, lanes: Y.param('lanes') !== '0', r: Y.param('r') === '2d' ? '2d' : '3d' };
if (S0.selI < 0) S0.selI = crossI;
main.innerHTML = `<div class="sp">
  <section class="vp" id="vp" aria-label="3D 资产净值空间：拖动旋转（可以转到玻璃地板下面看负债），滚轮缩放，双击复位，点柱子选年份">
    <div class="ov ov-tl" id="vptop"></div>
    <div class="ov ov-bl ov-card" id="legend"></div>
    <div class="ov ov-br" id="hint"><div>${I('move', 'i12')} 拖动旋转 · 往上拖可到地板下面 · 滚轮缩放 · 双击复位</div><div class="fps" id="fps">静止时不重绘</div></div>
  </section>
  <aside class="panel" id="panel" aria-label="2D 精确读数"></aside>
</div>`;
tbar.innerHTML = `
  <div class="seg" id="presets" role="group" aria-label="视角">
    <button data-v="iso" title="等轴：资产在玻璃地板上，负债挂在地板下（1）">${I('box', 'i14')}等轴</button>
    <button data-v="front" title="正视 = 2D 合计图：上柱资产、下柱负债、蓝线净值（2）">${I('chart-column', 'i14')}正视<span class="hide-narrow"> = 2D</span></button>
    <button data-v="below" title="仰视：从地板下面看负债一年年变浅（3）">${I('trending-down', 'i14')}仰视负债</button>
  </div>
  <button class="btn btn-ghost btn-icon" data-z="out" aria-label="缩小" title="缩小（−）">${I('zoom-out')}</button>
  <button class="btn btn-ghost btn-icon" data-z="in" aria-label="放大" title="放大（+）">${I('zoom-in')}</button>
  <button class="btn btn-ghost btn-icon" data-z="reset" aria-label="复位视角" title="复位（0 / 双击）">${I('rotate-ccw')}</button>
  <div class="vsep"></div>
  <label class="btn btn-ghost" style="gap:8px" title="关掉只看合计与净值线"><input type="checkbox" class="sw" id="lanes">分项车道</label>
  <div class="seg" id="rmode" role="group" aria-label="呈现"><button data-v="3d">${I('box', 'i14')}3D</button><button data-v="2d">${I('chart-column', 'i14')}2D</button></div>
  <span class="ml row xs mf hide-narrow" style="gap:6px">${I('info', 'i14')}2015–2026 · 年末口径 · 2026 截至 11-20</span>`;
$('#lanes').checked = S0.lanes; Y.seg($('#rmode'), S0.r);
const vp = $('#vp'), panel = $('#panel');
