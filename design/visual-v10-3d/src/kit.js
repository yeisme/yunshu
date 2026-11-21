/* 云枢 v10-3d kit.js —— 工具 / 主题 / 图标 / 外壳 / 提示 / Three.js 三级加载 / 3D 舞台（相机、光照、阴影、轨道、标签、拾取、测速）。
   约定：支出金额用整数「分」；资产与目标用「元」。北京时间，今天 = 2026-11-21（演示数据）。 */
(function () {
'use strict';
const Y = (window.Y = {});
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
Y.$ = $; Y.$$ = $$; Y.esc = esc;
Y.clamp = (v, a, b) => Math.max(a, Math.min(b, v));
Y.lerp = (a, b, k) => a + (b - a) * k;
const NS = 'yunshu.v10-3d.';
Y.store = {
  get(k, d) { try { const v = localStorage.getItem(NS + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(NS + k, JSON.stringify(v)); } catch (e) {} }
};
const P = new URLSearchParams(location.search);
Y.param = k => P.get(k);
if (P.has('reset')) { try { Object.keys(localStorage).filter(k => k.startsWith(NS)).forEach(k => localStorage.removeItem(k)); } catch (e) {} }
const bus = {};
Y.on = (e, f) => (bus[e] = bus[e] || []).push(f);
Y.emit = (e, d) => (bus[e] || []).forEach(f => f(d));
Y.setTheme = (t, save = true) => { document.documentElement.classList.toggle('dark', t === 'dark'); if (save) Y.store.set('theme', t); Y.emit('theme', t); };
Y.isDark = () => document.documentElement.classList.contains('dark');
Y.toggleTheme = () => Y.setTheme(Y.isDark() ? 'light' : 'dark');
Y.setTheme(P.get('theme') || Y.store.get('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'), false);
Y.css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
Y.reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
Y.TODAY = '2026-11-21';

/* 金额 */
const group = n => String(n).replace(/\B(?=(\d{3})+$)/g, ',');
Y.group = group;
Y.yuan = (fen, sym) => { if (fen == null || isNaN(fen)) return '—'; const neg = fen < 0; fen = Math.abs(Math.round(fen)); return (neg ? '−' : '') + (sym ? '¥' : '') + group(Math.floor(fen / 100)) + '.' + String(fen % 100).padStart(2, '0'); };
Y.yuanShort = fen => { const v = fen / 100; if (v >= 10000) return (v / 10000).toFixed(v >= 100000 ? 0 : 1).replace(/\.0$/, '') + '万'; return group(Math.round(v)); };
/* 元 → 「¥12.3万」「¥8,600」；sign=true 带正负号 */
Y.wan = (y, o = {}) => {
  if (y == null || isNaN(y)) return '—';
  const neg = y < 0, a = Math.abs(y), s = neg ? '−' : (o.sign && y > 0 ? '+' : '');
  if (a >= 10000) { const d = o.d ?? (a >= 1e6 ? 0 : 1); return s + '¥' + (a / 10000).toFixed(a >= 1e6 && o.d == null ? 1 : d).replace(/\.0$/, '') + '万'; }
  return s + '¥' + group(Math.round(a));
};
Y.int = (y, sym = true) => (y < 0 ? '−' : '') + (sym ? '¥' : '') + group(Math.round(Math.abs(y)));

/* 图标：Lucide 同名 path，1.5 描边 */
const IC = {
  wallet: '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  'chart-column': '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
  'chart-line': '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="m19 9-5 5-4-4-3 3"/>',
  mountain: '<path d="m8 3 4 8 5-5 5 15H2L8 3z"/>',
  landmark: '<path d="M3 22h18"/><path d="M6 18v-7"/><path d="M10 18v-7"/><path d="M14 18v-7"/><path d="M18 18v-7"/><path d="M12 2 20 7H4z"/>',
  orbit: '<circle cx="12" cy="12" r="3"/><circle cx="19" cy="5" r="2"/><circle cx="5" cy="19" r="2"/><path d="M10.4 21.9a10 10 0 0 0 9.941-15.416"/><path d="M13.5 2.1a10 10 0 0 0-9.841 15.416"/>',
  'panel-left': '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  table: '<path d="M12 3v18"/><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/>',
  grid: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/><path d="M9 3v18"/><path d="M15 3v18"/>',
  layers: '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
  'rotate-ccw': '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  'zoom-in': '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/><path d="M11 8v6"/><path d="M8 11h6"/>',
  'zoom-out': '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/><path d="M8 11h6"/>',
  move: '<path d="m5 9-3 3 3 3"/><path d="m9 5 3-3 3 3"/><path d="m15 19-3 3-3-3"/><path d="m19 9 3 3-3 3"/><path d="M2 12h20"/><path d="M12 2v20"/>',
  keyboard: '<path d="M10 8h.01"/><path d="M12 12h.01"/><path d="M14 8h.01"/><path d="M16 12h.01"/><path d="M18 8h.01"/><path d="M6 8h.01"/><path d="M7 16h10"/><path d="M8 12h.01"/><rect width="20" height="16" x="2" y="4" rx="2"/>',
  scale: '<path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="M7 21h10"/><path d="M12 3v18"/><path d="M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2"/>',
  'triangle-alert': '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  'circle-check': '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  'circle-alert': '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
  calendar: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  waves: '<path d="M2 6c.6.5 1.2 1 2.5 1C7 7 7 5 9.5 5c2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/><path d="M2 12c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/><path d="M2 18c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 2.6 0 2.4 2 5 2 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/>',
  gauge: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
  target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
  house: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  car: '<path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><path d="M9 17h6"/><circle cx="17" cy="17" r="2"/>',
  'graduation-cap': '<path d="M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z"/><path d="M22 10v6"/><path d="M6 12.5V16a6 3 0 0 0 12 0v-3.5"/>',
  plane: '<path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"/>',
  'heart-pulse': '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/><path d="M3.22 12H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.27"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  hourglass: '<path d="M5 22h14"/><path d="M5 2h14"/><path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22"/><path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2"/>',
  'trending-up': '<path d="m22 7-8.5 8.5-5-5L2 17"/><path d="M16 7h6v6"/>',
  'trending-down': '<path d="m22 17-8.5-8.5-5 5L2 7"/><path d="M16 17h6v-6"/>',
  crosshair: '<circle cx="12" cy="12" r="10"/><path d="M22 12h-4"/><path d="M6 12H2"/><path d="M12 6V2"/><path d="M12 22v-4"/>',
  'arrow-right': '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  'chevron-left': '<path d="m15 18-6-6 6-6"/>',
  laptop: '<path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16"/>',
  eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
  cpu: '<rect width="16" height="16" x="4" y="4" rx="2"/><rect width="6" height="6" x="9" y="9" rx="1"/><path d="M15 2v2"/><path d="M15 20v2"/><path d="M2 15h2"/><path d="M2 9h2"/><path d="M20 15h2"/><path d="M20 9h2"/><path d="M9 2v2"/><path d="M9 20v2"/>'
};
Y.icon = (n, cls) => '<svg class="ic' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" aria-hidden="true">' + (IC[n] || '') + '</svg>';
const I = Y.icon;

/* 外壳：和 v8 同一家族（inset 侧栏 + 顶栏 + 工具条），导航换成本轮三张 3D 图 */
Y.shell = opt => {
  const nav = (id, ic, label, href, extra) => '<a href="' + href + '" class="' + (opt.page === id ? 'on' : '') + '" title="' + esc(label) + '">' + I(ic) + '<span class="t ell">' + label + '</span>' + (extra || '') + '</a>';
  document.body.insertAdjacentHTML('afterbegin', `<div class="app" id="app">
  <aside class="sb" aria-label="导航">
    <div class="sb-top"><div class="lights"><i></i><i></i><i></i></div></div>
    <div class="sb-brand"><span class="logo">${I('wallet', 'i14')}</span><span class="t">云枢</span><span class="t badge badge-outline ml" style="height:20px">v10 · 3D</span></div>
    <div class="sb-label">3D 图表 · Three.js</div>
    <nav class="sb-nav">
      ${nav('index', 'layers', '入口 · 新旧对比', 'index.html')}
      ${nav('terrain', 'mountain', '支出地形', '3d-terrain.html', '<span class="ml">回顾</span>')}
      ${nav('wealth', 'landmark', '资产净值空间', '3d-wealth.html', '<span class="ml">资产</span>')}
      ${nav('goals', 'orbit', '目标宇宙', '3d-goals.html', '<span class="ml">目标</span>')}
    </nav>
    <div class="sb-label">上一版 · CSS 伪 3D</div>
    <nav class="sb-nav">
      ${nav('v8s', 'box', 'v8 支出地形', '../views-v8/3d-spend.html')}
      ${nav('v8p', 'box', 'v8 持仓风险空间', '../views-v8/3d-portfolio.html')}
    </nav>
    <div class="sb-foot"><div class="sb-note"><b>${I('scale', 'i12')}3D 的分工</b>3D 只负责「找」：峰值、拐点、逼近。<br>读数一律看右侧 2D，数值精确到分。</div></div>
  </aside>
  <main class="inset">
    <header class="hdr">
      <div class="crumb">${(opt.crumbs || []).map((c, i, a) => i === a.length - 1 ? '<b>' + esc(c) + '</b>' : esc(c) + '<span class="sep">/</span>').join('')}</div>
      <span class="demo-note" title="为展示 3D 构造的演示数据；口径照常执行">${I('info', 'i12')}演示数据 · 非真实</span>
      <div class="ml row" style="gap:4px">
        ${opt.hdrRight || ''}
        <span class="badge badge-outline" id="engine" title="渲染引擎与加载来源">${I('cpu')}<span>加载中…</span></span>
        <button class="btn btn-ghost btn-icon" data-act="theme" aria-label="切换深浅色" title="切换深浅色">${I('sun', 'i-light')}${I('moon', 'i-dark')}</button>
      </div>
    </header>
    <div class="tbar" id="tbar"></div>
    <div class="main" id="main"></div>
  </main>
</div><div class="tip" id="y-tip" role="tooltip"></div><div class="toasts" id="y-toasts" aria-live="polite"></div><div class="sr" id="y-live" aria-live="assertive"></div>`);
  $('#app').addEventListener('click', e => { const a = e.target.closest('[data-act]'); if (a && a.dataset.act === 'theme') Y.toggleTheme(); });
  return { main: $('#main'), tbar: $('#tbar') };
};
Y.engine = (txt, tone) => { const e = $('#engine'); if (!e) return; e.querySelector('span').textContent = txt; e.className = 'badge ' + (tone || 'badge-outline'); };
Y.say = msg => { const l = $('#y-live'); if (!l) return; l.textContent = ''; setTimeout(() => (l.textContent = msg), 30); };
Y.tip = {
  show(h, at) {
    const t = $('#y-tip'); t.innerHTML = h; t.classList.add('on');
    const w = t.offsetWidth, hh = t.offsetHeight;
    let x = at.x + 16, y = at.y + 16;
    if (x + w > innerWidth - 8) x = at.x - w - 16;
    if (y + hh > innerHeight - 8) y = at.y - hh - 16;
    t.style.left = Y.clamp(x, 8, innerWidth - w - 8) + 'px'; t.style.top = Y.clamp(y, 8, innerHeight - hh - 8) + 'px';
  },
  hide() { const t = $('#y-tip'); if (t) t.classList.remove('on'); }
};
Y.toast = (msg, icon) => {
  const box = $('#y-toasts'); const t = document.createElement('div'); t.className = 'toast';
  t.innerHTML = (icon ? I(icon) : '') + '<span>' + esc(msg) + '</span>'; box.appendChild(t);
  while (box.children.length > 2) box.firstElementChild.remove();
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 200); }, 2400);
};
Y.seg = (el, val) => $$('[data-v]', el).forEach(b => b.classList.toggle('on', b.dataset.v === String(val)));
Y.rangeFill = r => r.style.setProperty('--p', ((r.value - r.min) / (r.max - r.min) * 100) + '%');

/* ── Three.js 三级加载：① 本地 vendor（经典脚本，file:// 双击可用）→ ② jsDelivr CDN（import map 里带 SRI，字节被改就拒绝）→ ③ 页面自己的 2D 等价图
   ?three=local|cdn|none 可强制走某一级（测降级用）；?webgl=0 模拟显卡/WebGL 不可用。 */
const CDN = 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.min.js';
const loadScript = src => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('加载失败 ' + src)); document.head.appendChild(s); });
Y.loadThree = async () => {
  const want = P.get('three') || 'auto';
  if (want === 'none') return { THREE: null, via: 'none', why: '已用 ?three=none 强制使用 2D' };
  if (want !== 'cdn') {
    try { await loadScript('vendor/three.r160.min.js'); if (window.THREE && window.THREE.WebGLRenderer) return { THREE: window.THREE, via: 'local' }; } catch (e) { console.warn('本地 three 不可用', e.message); }
  }
  if (want !== 'local') {
    try { const m = await Promise.race([import(CDN), new Promise((_, rej) => setTimeout(() => rej(new Error('CDN 超时 6s')), 6000))]); if (m && m.WebGLRenderer) return { THREE: m, via: 'cdn' }; } catch (e) { console.warn('CDN three 不可用', e.message); }
  }
  return { THREE: null, via: 'none', why: '离线，且本地 vendor/three.r160.min.js 不在（或被拦截）' };
};
/* 页面启动：3D 建不起来就整页换成 2D 等价图（数据、交互、右侧读数不变） */
Y.boot = async ({ build3D, build2D }) => {
  const { THREE, via, why } = await Y.loadThree();
  let stage = null, reason = why;
  if (THREE) { try { stage = build3D(THREE, via); } catch (e) { reason = 'WebGL 不可用（' + e.message + '）'; stage = null; console.warn(e); } }
  if (stage) Y.engine('Three.js r' + THREE.REVISION + ' · ' + (via === 'local' ? '本地' : 'CDN') + ' · WebGL' + (stage.renderer.capabilities.isWebGL2 ? '2' : '1'));
  else { Y.engine('2D 降级', 'badge-warning'); build2D(reason); }
  window.__three = { via: stage ? via : 'none', reason: stage ? null : reason };
  return stage;
};

/* ── 3D 舞台 ── 世界 Y 轴朝上；相机用 {方位角 az, 仰角 el, 缩放 zoom, 视场 fov, 注视点 t} 描述，距离由「场景包围球 ÷ sin(半视场)」自动算，所以换窗口宽高不会出框 */
Y.stage = (THREE, host, o) => {
  if (P.get('webgl') === '0') throw new Error('已用 ?webgl=0 模拟');
  const D2R = Math.PI / 180;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping; /* 不做色调映射：图表色要和 2D 令牌对得上，不能被 ACES 压暗 */
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap; /* PCF + radius 才有可调的柔边；PCFSoft 会忽略 radius */
  host.prepend(renderer.domElement);
  renderer.domElement.setAttribute('aria-hidden', 'true');
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 500);
  const R = o.radius, T0 = new THREE.Vector3().fromArray(o.target || [0, 0, 0]);
  /* 灯光：天空/地面半球光（柔和环境）+ 很弱的环境光（暗部不死黑）+ 一盏投影的方向光（主光，左上前方）。灯固定在世界里，转视角时影子不跟着跑 */
  const hemi = new THREE.HemisphereLight(0xffffff, 0xd4d4d8, 1.2);
  const amb = new THREE.AmbientLight(0xffffff, 0.3);
  const key = new THREE.DirectionalLight(0xffffff, 2.0);
  const L = new THREE.Vector3().fromArray(o.light || [-0.5, 1, 0.65]).normalize(), UP = new THREE.Vector3(0, 1, 0);
  key.position.copy(L).multiplyScalar(R * 3).add(T0); key.target.position.copy(T0);
  key.castShadow = true; key.shadow.mapSize.set(2048, 2048); key.shadow.radius = 3.5; key.shadow.bias = -0.0006; key.shadow.normalBias = 0.025;
  Object.assign(key.shadow.camera, { left: -R * 1.1, right: R * 1.1, top: R * 1.1, bottom: -R * 1.1, near: R * 0.5, far: R * 6 });
  key.shadow.camera.updateProjectionMatrix();
  scene.add(hemi, amb, key, key.target);
  const S = { THREE, renderer, scene, camera, host, hemi, amb, key, pickables: [], R };
  const st = Object.assign({ az: 0, el: 30, zoom: 1, fov: 30, tx: T0.x, ty: T0.y, tz: T0.z }, o.presets[o.home]);
  if (o.presets[o.home].t) { [st.tx, st.ty, st.tz] = o.presets[o.home].t; }
  S.st = st;
  const lim = Object.assign({ elMin: 4, elMax: 89.4, azMin: -180, azMax: 180, zMin: 0.45, zMax: 2.2 }, o.limits);
  let W = 1, H = 1;
  const applyCam = () => {
    const vf = st.fov * D2R, aspect = W / H, hf = 2 * Math.atan(Math.tan(vf / 2) * aspect);
    const d = (o.fitR || R) / Math.sin(Math.min(vf, hf) / 2) * st.zoom;
    const a = st.az * D2R, e = st.el * D2R;
    camera.position.set(st.tx + d * Math.cos(e) * Math.sin(a), st.ty + d * Math.sin(e), st.tz + d * Math.cos(e) * Math.cos(a));
    camera.fov = st.fov; camera.aspect = aspect; camera.near = Math.max(0.05, d - R * 2.5); camera.far = d + R * 3;
    camera.updateProjectionMatrix(); camera.lookAt(st.tx, st.ty, st.tz);
    S.dist = d;
  };
  const clampSt = () => {
    st.el = Y.clamp(st.el, lim.elMin, lim.elMax); st.zoom = Y.clamp(st.zoom, lim.zMin, lim.zMax);
    if (lim.azMin > -180 || lim.azMax < 180) st.az = Y.clamp(st.az, lim.azMin, lim.azMax);
    else st.az = ((st.az + 540) % 360) - 180;
    if (o.panBox) { const b = o.panBox; st.tx = Y.clamp(st.tx, b[0], b[1]); st.ty = Y.clamp(st.ty, b[2], b[3]); st.tz = Y.clamp(st.tz, b[4], b[5]); }
  };
  /* 标签：HTML 浮层，每帧把 3D 锚点投影到屏幕（字是真字：清晰、可选中样式、深浅色跟 CSS 走） */
  const layer = document.createElement('div'); layer.className = 'lbls'; host.appendChild(layer);
  const labels = []; const pv = new THREE.Vector3();
  S.label = (html, pos, cls = '', opt = {}) => {
    const el = document.createElement('div'); el.className = 'lb ' + cls; el.innerHTML = html; layer.appendChild(el);
    const l = { el, p: new THREE.Vector3().fromArray(pos), ax: opt.ax ?? -50, ay: opt.ay ?? -50, dx: opt.dx || 0, dy: opt.dy || 0, show: true, vis: true, g: opt.g || '' };
    labels.push(l); return l;
  };
  S.clearLabels = g => { for (let i = labels.length - 1; i >= 0; i--) if (!g || labels[i].g === g) { labels[i].el.remove(); labels.splice(i, 1); } };
  S.toScreen = (p, out = {}) => { pv.copy(p).project(camera); out.x = (pv.x + 1) / 2 * W; out.y = (1 - pv.y) / 2 * H; out.z = pv.z; return out; };
  const placeLabels = () => {
    for (const l of labels) {
      if (!l.show) { if (l.vis) { l.el.style.display = 'none'; l.vis = false; } continue; }
      pv.copy(l.p).project(camera);
      if (pv.z > 1) { if (l.vis) { l.el.style.display = 'none'; l.vis = false; } continue; }
      if (!l.vis) { l.el.style.display = ''; l.vis = true; }
      l.el.style.transform = 'translate(' + ((pv.x + 1) / 2 * W + l.dx).toFixed(1) + 'px,' + ((1 - pv.y) / 2 * H + l.dy).toFixed(1) + 'px) translate(' + l.ax + '%,' + l.ay + '%)';
    }
  };
  /* 渲染：按需重绘（静止时 0 帧，不耗电）；动画 / 惯性 / 测速期间连续重绘 */
  let raf = 0, anim = null, inertia = false; const vel = { az: 0, el: 0 };
  const fr = []; let lastT = 0; S.cpu = [];
  S.render = () => { if (!raf) raf = requestAnimationFrame(frame); };
  const ease = k => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
  function frame(t) {
    raf = 0; let again = false;
    if (anim) {
      const k = Math.min(1, (t - anim.t0) / anim.ms), e = ease(k);
      for (const kk in anim.to) st[kk] = anim.from[kk] + (anim.to[kk] - anim.from[kk]) * e;
      if (k < 1) again = true; else { const cb = anim.done; anim = null; cb && cb(); }
    }
    if (inertia) { st.az += vel.az; st.el += vel.el; vel.az *= 0.9; vel.el *= 0.9; clampSt(); if (Math.abs(vel.az) + Math.abs(vel.el) < 0.03) inertia = false; else again = true; }
    if (S.benchOn) { st.az += 0.4; st.el = 28 + Math.sin(t / 700) * 10; again = true; }
    if (o.onFrame && o.onFrame(t)) again = true;
    applyCam();
    if (o.lightTop) { const k = Y.clamp((st.el - 58) / 26, 0, 1), s = k * k * (3 - 2 * k); key.position.copy(L).lerp(UP, s).normalize().multiplyScalar(R * 3).add(T0); }
    o.beforeRender && o.beforeRender(camera, st);
    const c0 = performance.now(); renderer.render(scene, camera); S.cpu.push(performance.now() - c0); if (S.cpu.length > 240) S.cpu.shift();
    placeLabels();
    if (lastT) { fr.push(t - lastT); if (fr.length > 60) fr.shift(); }
    lastT = again ? t : 0;
    if (o.onFps && fr.length > 8 && again) o.onFps(1000 / (fr.reduce((a, b) => a + b, 0) / fr.length));
    if (again) S.render(); else if (o.onIdle) o.onIdle();
  }
  S.animate = (to, ms = 700, done) => {
    if (to.az != null) { let d = to.az - st.az; d = ((d + 540) % 360) - 180; to.az = st.az + d; }
    if (Y.reduced()) { Object.assign(st, to); clampSt(); S.render(); done && done(); return; }
    const from = {}; for (const k in to) from[k] = st[k];
    anim = { from, to, t0: performance.now(), ms, done }; inertia = false; S.render();
  };
  S.preset = (name, ms) => { const p = o.presets[name]; const to = { az: p.az, el: p.el, zoom: p.zoom ?? 1, fov: p.fov ?? 30 }; const t = p.t || [T0.x, T0.y, T0.z]; to.tx = t[0]; to.ty = t[1]; to.tz = t[2]; S.animate(to, ms ?? 750); S.curPreset = name; };
  S.isPreset = name => { const p = o.presets[name]; return Math.abs(((p.az - st.az + 540) % 360) - 180) < 1.5 && Math.abs(p.el - st.el) < 1.5 && Math.abs((p.fov ?? 30) - st.fov) < 1; };
  /* 拾取：每帧最多一次射线检测 */
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  S.pick = (cx, cy) => {
    const r = host.getBoundingClientRect(); ndc.set((cx - r.left) / r.width * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hits = ray.intersectObjects(S.pickables.filter(m => m.visible), false);
    return hits.length ? { obj: hits[0].object, point: hits[0].point, data: hits[0].object.userData } : null;
  };
  let hov = null, hovQ = null, hovRaf = 0;
  const doHover = () => { hovRaf = 0; const e = hovQ; if (!e) return; const h = S.pick(e.clientX, e.clientY); const same = (h && h.obj) === (hov && hov.obj); hov = h; host.classList.toggle('pointing', !!h); if (!same && o.onHover) o.onHover(h); if (o.onHoverMove) o.onHoverMove(h, e); };
  S.clearHover = () => { if (hov && o.onHover) o.onHover(null); hov = null; host.classList.remove('pointing'); Y.tip.hide(); };
  /* 手势：左键拖 = 旋转（超过 4px 才算拖，否则算点击）；右键 / Shift+拖 = 平移；滚轮 = 缩放；双击 = 复位；方向键 / + − / 0 */
  let drag = null;
  host.addEventListener('contextmenu', e => e.preventDefault());
  host.addEventListener('pointerdown', e => {
    if (e.target.closest('.ov,.fallback')) return;
    drag = { x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, moved: false, id: e.pointerId, pan: e.button === 2 || e.shiftKey };
    anim = null; inertia = false; host.focus({ preventScroll: true });
  });
  host.addEventListener('pointermove', e => {
    if (drag) {
      const dx = e.clientX - drag.lx, dy = e.clientY - drag.ly;
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) { drag.moved = true; try { host.setPointerCapture(drag.id); } catch (er) {} host.classList.add(drag.pan ? 'panning' : 'dragging'); S.clearHover(); }
      if (drag.moved) {
        if (drag.pan) {
          const k = S.dist * Math.tan(st.fov * D2R / 2) * 2 / H, a = st.az * D2R;
          st.tx += (-dx * Math.cos(a) - dy * Math.sin(a) * (o.panY ? 0 : 1)) * k; st.tz += (dx * Math.sin(a) - dy * Math.cos(a) * (o.panY ? 0 : 1)) * k;
          if (o.panY) st.ty += dy * k;
        } else { vel.az = -dx * 0.3; vel.el = dy * 0.25; st.az += vel.az; st.el += vel.el; }
        clampSt(); drag.lx = e.clientX; drag.ly = e.clientY; S.curPreset = null; S.render(); o.onUser && o.onUser();
      }
      return;
    }
    if (e.target.closest('.ov,.fallback')) { if (hov) S.clearHover(); return; }
    hovQ = e; if (!hovRaf) hovRaf = requestAnimationFrame(doHover);
  });
  const up = e => {
    if (!drag) return; const d = drag; drag = null; host.classList.remove('dragging', 'panning');
    if (d.moved) { try { host.releasePointerCapture(d.id); } catch (er) {} if (!d.pan && !Y.reduced() && Math.abs(vel.az) + Math.abs(vel.el) > 0.4) { inertia = true; S.render(); } return; }
    if (e.type === 'pointerup' && e.button === 0 && o.onClick) o.onClick(S.pick(e.clientX, e.clientY), e);
  };
  host.addEventListener('pointerup', up); host.addEventListener('pointercancel', up);
  host.addEventListener('pointerleave', () => { if (!drag) S.clearHover(); });
  host.addEventListener('wheel', e => { e.preventDefault(); anim = null; st.zoom *= Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0012)); clampSt(); S.curPreset = null; S.render(); o.onUser && o.onUser(); }, { passive: false });
  host.addEventListener('dblclick', e => { if (e.target.closest('.ov')) return; S.preset(o.home); Y.say('视角已复位'); o.onReset && o.onReset(); });
  host.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key, m = { ArrowLeft: [-6, 0], ArrowRight: [6, 0], ArrowUp: [0, 5], ArrowDown: [0, -5] };
    if (m[k]) { e.preventDefault(); S.animate({ az: st.az + m[k][0], el: Y.clamp(st.el + m[k][1], lim.elMin, lim.elMax) }, 160); }
    else if (k === '+' || k === '=') { e.preventDefault(); S.zoomBy(1 / 1.15); }
    else if (k === '-' || k === '_') { e.preventDefault(); S.zoomBy(1.15); }
    else if (k === '0') { e.preventDefault(); S.preset(o.home); }
    else if (o.keys && o.keys[k]) { e.preventDefault(); o.keys[k](); }
  });
  host.tabIndex = 0;
  S.zoomBy = f => S.animate({ zoom: Y.clamp(st.zoom * f, lim.zMin, lim.zMax) }, 220);
  /* 尺寸：跟着容器走（1440×900 / 1100×760 / 拖窗口都对） */
  const fit = () => { W = Math.max(1, host.clientWidth); H = Math.max(1, host.clientHeight); renderer.setSize(W, H, false); S.W = W; S.H = H; S.render(); };
  new ResizeObserver(fit).observe(host); fit();
  /* 深浅色：页面在 onTheme 里换材质色；这里换灯 */
  S.applyTheme = () => {
    const dark = Y.isDark();
    hemi.color.set(dark ? 0xdbe4ff : 0xffffff); hemi.groundColor.set(dark ? 0x1c1c20 : 0xcfcfd4); hemi.intensity = dark ? 1.0 : 1.2;
    amb.intensity = dark ? 0.3 : 0.3; key.intensity = dark ? 1.8 : 2.0;
    o.onTheme && o.onTheme(dark); S.render();
  };
  Y.on('theme', () => S.applyTheme());
  /* 测速：① 持续旋转 N 毫秒，按 rAF 间隔算帧率（受显示器 60Hz 封顶）；② 不封顶吞吐：连续渲染 n 帧后 readPixels 强制等 GPU 做完 */
  S.bench = (ms = 3000) => new Promise(res => {
    const times = [], cpu0 = S.cpu.length; let prev = 0; const t0 = performance.now(); S.benchOn = true; S.cpu.length = 0; S.render();
    const tick = t => { if (prev) times.push(t - prev); prev = t; if (t - t0 < ms) requestAnimationFrame(tick); else { S.benchOn = false; const s = times.slice().sort((a, b) => a - b), avg = times.reduce((a, b) => a + b, 0) / times.length; const c = S.cpu.slice().sort((a, b) => a - b); res({ frames: times.length, fps: +(1000 / avg).toFixed(1), p95FrameMs: +s[Math.floor(s.length * 0.95)].toFixed(2), worstFrameMs: +s[s.length - 1].toFixed(2), renderCallMs: +(c.reduce((a, b) => a + b, 0) / c.length).toFixed(2), ...S.stats() }); } };
    requestAnimationFrame(tick); void cpu0;
  });
  S.throughput = (n = 120) => {
    const gl = renderer.getContext(), px = new Uint8Array(4); const az0 = st.az;
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const t0 = performance.now();
    for (let i = 0; i < n; i++) { st.az = az0 + i * 0.5; applyCam(); renderer.render(scene, camera); }
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const ms = (performance.now() - t0) / n; st.az = az0; S.render();
    return { msPerFrame: +ms.toFixed(2), uncappedFps: Math.round(1000 / ms) };
  };
  S.stats = () => { applyCam(); renderer.render(scene, camera); const i = renderer.info; let meshes = 0, tris = 0; scene.traverse(m => { if (m.isMesh && m.visible) { meshes++; const g = m.geometry; tris += (g.index ? g.index.count : g.attributes.position.count) / 3; } }); return { drawCalls: i.render.calls, trianglesPerFrame: i.render.triangles, sceneMeshes: meshes, sceneTriangles: Math.round(tris), geometries: i.memory.geometries, textures: i.memory.textures, programs: i.programs.length, pixelRatio: renderer.getPixelRatio(), canvas: W + '×' + H }; };
  S.applyTheme(); clampSt();
  return S;
};

/* 圆角盒：BoxGeometry 的分段重排到边缘带，再把每个顶点推到「内盒 + 半径 r」的球面上 —— 棱上有高光，不再是塑料方块。底面贴地 y=0。 */
Y.roundedBox = (THREE, w, h, d, r, s = 2) => {
  r = Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4, d / 2 - 1e-4);
  const n = 2 * s + 1, g = new THREE.BoxGeometry(w, h, d, n, n, n);
  const pos = g.attributes.position, nor = g.attributes.normal, half = [w / 2, h / 2, d / 2], v = [0, 0, 0];
  for (let i = 0; i < pos.count; i++) {
    v[0] = pos.getX(i); v[1] = pos.getY(i); v[2] = pos.getZ(i);
    for (let a = 0; a < 3; a++) { const L = half[a] * 2, gi = Math.round((v[a] + half[a]) / L * n); v[a] = gi <= s ? -half[a] + r * (gi / s) : half[a] - r * ((n - gi) / s); }
    const q = v.map((c, a) => Y.clamp(c, -half[a] + r, half[a] - r)), dv = v.map((c, a) => c - q[a]), len = Math.hypot(...dv);
    if (len > 1e-6) { const nn = dv.map(c => c / len); pos.setXYZ(i, q[0] + nn[0] * r, q[1] + nn[1] * r + h / 2, q[2] + nn[2] * r); nor.setXYZ(i, nn[0], nn[1], nn[2]); }
    else pos.setXYZ(i, v[0], v[1] + h / 2, v[2]);
  }
  pos.needsUpdate = true; nor.needsUpdate = true; return g;
};
/* 斜线纹理（缺口 / 不完整用）：canvas 画，深浅色各一张 */
Y.hatch = (THREE, color, bg, size = 64, gap = 10) => {
  const c = document.createElement('canvas'); c.width = c.height = size; const x = c.getContext('2d');
  x.fillStyle = bg; x.fillRect(0, 0, size, size); x.strokeStyle = color; x.lineWidth = 2.2;
  for (let i = -size; i < size * 2; i += gap) { x.beginPath(); x.moveTo(i, size); x.lineTo(i + size, 0); x.stroke(); }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
};
})();
