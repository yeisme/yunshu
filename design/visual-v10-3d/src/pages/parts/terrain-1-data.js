/* ───────── 3D 支出地形 · 数据与外壳
   数据 = v8 同一份（用 CDP 从 views-v8/3d-spend.html 的数据表原样抄来），这样新旧两版能逐格对照。单位：分。null = 缺口（没进来，不补）；0 = 真实为 0。 */
const Y = window.Y, I = Y.icon, esc = Y.esc, $ = Y.$, $$ = Y.$$;
const { main, tbar } = Y.shell({ page: 'terrain', crumbs: ['回顾', '3D · 支出地形'] });
const MONTHS = ['2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];
const PARTIAL = '2026-11';
const RAW = {
  居住: [4200, 4200, 4200, 4200, 4200, 4200, 4200, 4200, 4200, 4200, 4200, 4200],
  购物: [2294.13, 1516.80, 1911.45, 1319.56, 1466.86, 1512.26, 4268.77, 2348.07, 2311.94, 3753.65, 2177.50, 1623.64],
  餐饮: [992.01, 917.97, 1512.84, 907.00, 831.09, 1000.82, 908.05, 978.26, 902.34, 1295.19, 425.52, 366.40],
  交通: [486.56, 457.75, 1784.32, 478.41, null, 802.02, 467.00, 694.91, 707.19, 4347.80, 1462.25, 25.49],
  家庭: [359.34, 524.19, 484.55, 357.26, 350.84, 363.71, 367.25, 396.65, 466.96, 111.00, 294.50, 146.90],
  健康: [143.36, 175.38, 154.02, 231.89, 106.79, 146.22, 154.32, 2526.53, 180.12, 97.90, 680.00, 0],
  其他: [52.29, 66.42, 272.78, 47.45, 50.41, 67.44, 49.14, 49.84, 45.68, 27.24, 0, 1355.50],
  未归类: [55.20, 47.24, 59.06, 46.36, 53.04, 67.34, 33.67, 32.90, 63.83, 330.90, 40.00, 0],
  软件: [68.25, 76.20, 92.63, 100.04, 75.56, 102.32, 103.62, 71.02, 88.99, 136.00, 68.00, 90.00],
  订阅: [36, 66, 66, 66, 66, 66, 91, 91, 91, 91, 91, 66],
  云服务: [0, 0, 88, 88, 88, 88, 88, 88, 88, 88, 88, 88]
};
const CATS_ALL = Object.keys(RAW); /* 后 → 前：大的放后面，不挡小的 */
const val = {}; CATS_ALL.forEach(c => { val[c] = {}; MONTHS.forEach((m, i) => (val[c][m] = RAW[c][i] == null ? null : Math.round(RAW[c][i] * 100))); });
const NOTE = {
  '交通|2026-04': '缺口：4 月 ETC / 加油卡账单没导入，不知道是多少，不补',
  '交通|2026-02': '春节往返车票', '交通|2026-09': '含车险续保（一次付清）',
  '购物|2026-06': '618 + MacBook 分期首期', '健康|2026-07': '健身年卡 ¥2,400.00 一次付清',
  '其他|2026-02': '春节人情', '云服务|2025-12': '真实为 0：腾讯云 2026-02 才开始扣费', '云服务|2026-01': '真实为 0：腾讯云 2026-02 才开始扣费'
};
const complete = m => m !== PARTIAL;
const median = a => { const s = a.slice().sort((x, y) => x - y), k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
const stats = {};
CATS_ALL.forEach(c => { const v = MONTHS.filter(complete).map(m => val[c][m]).filter(x => x != null); stats[c] = { mean: v.reduce((a, b) => a + b, 0) / v.length, med: median(v), n: v.length, sum: v.reduce((a, b) => a + b, 0) }; });
const ratioOf = (c, m) => { const v = val[c][m]; return v == null ? null : stats[c].med > 0 ? v / stats[c].med : 0; };
const monShort = m => (+m.slice(5)) + '月';
const monLabel = m => (m === '2025-12' || m === '2026-01' ? m.slice(2, 4) + '年' : '') + (+m.slice(5)) + '月';
const monLong = m => m.slice(0, 4) + ' 年 ' + (+m.slice(5)) + ' 月';
const niceStep = mx => { const raw = mx / 4, p = Math.pow(10, Math.floor(Math.log10(raw))), n = raw / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p; };

/* 状态（URL 参数可直接进到某个状态，截图与评审用）：?view=iso|top|front|side ?hmode=amt|ratio ?water=1500 ?sel=餐饮 ?m=2026-02 ?r=2d ?housing=1 */
const S0 = {
  housing: Y.param('housing') ? Y.param('housing') === '1' : Y.store.get('housing', false),
  hmode: Y.param('hmode') || Y.store.get('hmode', 'amt'),
  sel: Y.param('sel') || Y.store.get('sel', '餐饮'),
  selM: Y.param('m') || Y.store.get('selM', '2026-02'),
  water: Y.param('water') != null ? +Y.param('water') : 0,
  r: Y.param('r') === '2d' ? '2d' : '3d'
};
if (!CATS_ALL.includes(S0.sel) || (!S0.housing && S0.sel === '居住')) S0.sel = '餐饮';
if (!MONTHS.includes(S0.selM)) S0.selM = '2026-02';
const rowsOf = () => (S0.housing ? CATS_ALL : CATS_ALL.slice(1));
/* 高度口径：金额（分）或「相对该类中位数」的倍数；比例尺上限只看完整月（11 月不完整，不参与定标，超出就截顶并标注） */
const metric = (c, m) => (S0.hmode === 'ratio' ? ratioOf(c, m) : val[c][m]);
const maxMetric = () => Math.max(...rowsOf().flatMap(c => MONTHS.filter(complete).map(m => metric(c, m) || 0)));
const fmtMetric = (x, short) => (S0.hmode === 'ratio' ? (x >= 10 ? Math.round(x) : x.toFixed(1)) + '×' : short ? '¥' + Y.yuanShort(x) : Y.yuan(x, true));

main.innerHTML = `<div class="sp">
  <section class="vp" id="vp" aria-label="3D 支出地形：拖动旋转，右键平移，滚轮缩放，双击复位，点柱子看 2D 切片">
    <div class="ov ov-tl" id="vptop"></div>
    <div class="ov ov-bl ov-card" id="legend"></div>
    <div class="ov ov-tr ov-card wl" id="waterbox">${I('waves', 'i14')}<span class="fm">水位</span><input type="range" class="rng" id="water" min="0" max="1000" step="1" aria-label="水位：高于水面的格子是峰值"><span class="v" id="waterv"></span></div>
    <div class="ov ov-br" id="hint"><div>${I('move', 'i12')} 拖动旋转 · 右键平移 · 滚轮缩放 · 双击复位 · 1–4 切视角</div><div class="fps" id="fps">静止时不重绘</div></div>
  </section>
  <aside class="panel" id="panel" aria-label="2D 读数切片"></aside>
</div>`;
tbar.innerHTML = `
  <div class="seg" id="presets" role="group" aria-label="视角">
    <button data-v="iso" title="等轴 3D：总览，哪里有峰（1）">${I('box', 'i14')}等轴</button>
    <button data-v="top" title="俯视 = 热力图：只看顶面颜色（2）">${I('grid', 'i14')}俯视<span class="hide-narrow">=热力图</span></button>
    <button data-v="front" title="正视 = 按月：每个月最高的那类（3）">${I('chart-column', 'i14')}正视</button>
    <button data-v="side" title="侧视 = 按分类：每类全年的最高点（4）">${I('layers', 'i14')}侧视</button>
  </div>
  <button class="btn btn-ghost btn-icon" data-z="out" aria-label="缩小" title="缩小（−）">${I('zoom-out')}</button>
  <button class="btn btn-ghost btn-icon" data-z="in" aria-label="放大" title="放大（+）">${I('zoom-in')}</button>
  <button class="btn btn-ghost btn-icon" data-z="reset" aria-label="复位视角" title="复位（0 / 双击）">${I('rotate-ccw')}</button>
  <div class="vsep"></div>
  <div class="seg" id="hmode" role="group" aria-label="高度口径">
    <button data-v="amt" title="高度 = 当月已确认金额">高度 = 金额</button>
    <button data-v="ratio" title="高度 = 是该类完整月中位数的几倍：各类拉平到同一把尺，找异常">= 相对中位数</button>
  </div>
  <label class="btn btn-ghost" style="gap:8px" title="居住是每月固定 ¥4,200.00 的一堵墙，默认不放进地形"><input type="checkbox" class="sw" id="housing">含居住</label>
  <div class="seg" id="rmode" role="group" aria-label="呈现"><button data-v="3d">${I('box', 'i14')}3D</button><button data-v="2d">${I('grid', 'i14')}2D</button></div>
  <span class="ml row xs mf hide-narrow" style="gap:6px">${I('info', 'i14')}3D 只用来找峰；读数看右侧切片</span>`;
$('#housing').checked = S0.housing;
Y.seg($('#hmode'), S0.hmode); Y.seg($('#rmode'), S0.r);
const vp = $('#vp'), panel = $('#panel');
