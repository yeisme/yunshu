/* 云枢 v8 kit-ui.js —— 外壳（侧栏/顶栏/视图页签）、浮层、提示、Toast + 撤销、⌘K 命令面板、记录详情抽屉。 */
(function () {
'use strict';
const Y = window.Y, $ = Y.$, $$ = Y.$$, esc = Y.esc, I = Y.icon;

/* ---------------- 视图页签：所有账本视图共用；每个页签是一个视图，记住自己的配置 */
Y.VIEWS = [
  { id: 'table', type: 'table', icon: 'table', name: '全部流水', href: 'ledger-table.html' },
  { id: 'board', type: 'board', icon: 'kanban', name: '核对看板', href: 'ledger-board.html' },
  { id: 'calendar', type: 'calendar', icon: 'calendar-days', name: '本月日历', href: 'ledger-calendar.html' },
  { id: 'gantt', type: 'gantt', icon: 'gantt', name: '周期 · 订阅与摊销', href: 'ledger-gantt.html' }
];
Y.shell = opt => {
  Y.injectSprite();
  const nav = (id, ic, label, href, extra) => '<a href="' + href + '" class="' + (opt.nav === id ? 'on' : '') + '">' + I(ic) + '<span class="ell">' + label + '</span>' + (extra || '') + '</a>';
  const sub = (id, label, href) => '<a href="' + href + '" class="sub ' + (opt.page === id ? 'on' : '') + '"><span class="ell">' + label + '</span></a>';
  const app = Y.html(`<div class="app" id="app">
  <aside class="sb" aria-label="导航">
    <div class="sb-top"><div class="lights"><i></i><i></i><i></i></div></div>
    <div class="sb-brand"><span class="logo">${I('wallet', 'i14')}</span>云枢<span class="badge badge-outline ml" style="height:20px">v8</span></div>
    <nav class="sb-nav">
      ${nav('today', 'sun', '今日', '../visual-v5/today.html')}
      ${nav('ledger', 'receipt-text', '账本', 'ledger-table.html', '<span class="ml tnum">' + Y.db.all.filter(r => r.status === 'pending').length + ' 待确认</span>')}
      ${opt.nav === 'ledger' ? sub('table', '表格 · 全部流水', 'ledger-table.html') + sub('board', '看板 · 核对', 'ledger-board.html') + sub('calendar', '日历 · 本月', 'ledger-calendar.html') + sub('gantt', '甘特 · 周期', 'ledger-gantt.html') + sub('views', '视图管理', 'view-switcher.html') : ''}
      ${nav('review', 'chart-column', '回顾', '3d-spend.html')}
      ${opt.nav === 'review' ? sub('3d-spend', '3D · 支出地形', '3d-spend.html') : ''}
      ${nav('holdings', 'briefcase', '持仓（只读）', '3d-portfolio.html')}
      ${nav('subs', 'repeat', '订阅', '../visual-v5/subs.html')}
    </nav>
    <div class="sb-foot">
      <div class="sb-note"><b>${I('scale', 'i12')}口径</b>只算已确认 · 未来不进合计<br>缺数据不补，画缺口 · 北京时间<br>截至 ${Y.NOW}</div>
      <nav class="sb-nav" style="margin-top:6px">${nav('settings', 'settings-2', '设置', '../visual-v5/settings.html')}</nav>
    </div>
  </aside>
  <main class="inset">
    <header class="hdr">
      <button class="btn btn-ghost btn-icon" data-act="sb" data-tip="收起/展开侧栏|⌘B" aria-label="收起侧栏">${I('panel-left')}</button>
      <div class="vsep"></div>
      <div class="crumb">${(opt.crumbs || []).map((c, i, a) => i === a.length - 1 ? '<b>' + esc(c) + '</b>' : esc(c) + '<span class="sep">/</span>').join('')}</div>
      <span class="demo-note" data-tip="演示数据|整套账本是为展示视图与交互构造的，不是真实流水；口径照常执行">${I('info', 'i12')}演示数据 · 非真实</span>
      <div class="ml row" style="gap:4px">
        ${opt.hdrRight || ''}
        <button class="btn btn-outline" data-act="cmdk" style="width:220px;justify-content:flex-start;color:var(--muted-foreground)">${I('search', 'i14')}<span>搜索或执行命令</span><kbd class="ml">⌘K</kbd></button>
        <button class="btn btn-ghost btn-icon" data-act="keys" data-tip="快捷键|?" aria-label="快捷键">${I('keyboard')}</button>
        <button class="btn btn-ghost btn-icon" data-act="theme" data-tip="切换深浅色" aria-label="切换深浅色">${I('sun', 'i-light')}${I('moon', 'i-dark')}</button>
      </div>
    </header>
    ${opt.tabs ? '<div class="vtabs" role="tablist" aria-label="视图"></div>' : ''}
    <div class="tbar" id="tbar"${opt.toolbar === false ? ' hidden' : ''}></div>
    <div class="main grow" id="main" style="position:relative;display:flex;flex-direction:column;min-height:0"></div>
  </main>
</div>`);
  document.body.appendChild(app);
  document.head.insertAdjacentHTML('beforeend', '<style>html:not(.dark) .i-dark,html.dark .i-light{display:none}.main{overflow:hidden}</style>');
  if (opt.tabs) Y.renderTabs(opt.page);
  app.addEventListener('click', e => {
    const a = e.target.closest('[data-act]'); if (!a) return;
    const act = a.dataset.act;
    if (act === 'sb') Y.toggleSidebar();
    if (act === 'cmdk') Y.cmdk.open();
    if (act === 'theme') Y.toggleTheme();
    if (act === 'keys') Y.showKeys();
  });
  if (Y.store.get('sb-off', false)) app.classList.add('sb-off');
  Y.mountLayers();
  return { app, main: $('#main'), tbar: $('#tbar') };
};
Y.toggleSidebar = () => { const a = $('#app'); a.classList.toggle('sb-off'); Y.store.set('sb-off', a.classList.contains('sb-off')); setTimeout(() => Y.emit('resize'), 220); };
Y.renderTabs = active => {
  const el = $('.vtabs'); if (!el) return;
  el.innerHTML = Y.VIEWS.map(v => '<a role="tab" href="' + v.href + '" class="vtab' + (v.id === active ? ' on' : '') + '" aria-selected="' + (v.id === active) + '" data-view="' + v.id + '">' + I(v.icon, 'i14') + esc(v.name) + (Y.views.dirty(v.id) ? '<span class="dirty" data-tip="此视图的筛选/分组/列宽已被你改过|配置只存在本机，不影响数据"></span>' : '') + '</a>').join('') +
    '<a href="view-switcher.html" class="btn btn-ghost btn-xs vtab-add' + (active === 'views' ? ' on' : '') + '" data-tip="视图管理|新建、复制、改配置">' + I('plus', 'i14') + '视图</a>';
};
Y.on('viewsaved', () => { const on = $('.vtab.on'); Y.renderTabs(on ? on.dataset.view : 'views'); });

/* ---------------- 浮层层级：⌘K > popover > hovercard > 抽屉；Esc 由上往下关 */
Y.mountLayers = () => {
  if ($('#y-tip')) return;
  document.body.insertAdjacentHTML('beforeend', '<div class="tip" id="y-tip" role="tooltip"></div><div class="hcard" id="y-hcard"></div><div class="pop" id="y-pop"></div><div class="toasts" id="y-toasts" aria-live="polite"></div><div class="scrim" id="y-scrim"></div><aside class="drawer" id="y-drawer" aria-label="记录详情"></aside><div class="cmdk" id="y-cmdk" role="dialog" aria-label="命令面板"></div><div class="sr" id="y-live" aria-live="assertive"></div>');
  initTip(); initCmdk(); initDrawer();
  document.addEventListener('keydown', globalKeys, true);
};
Y.say = msg => { const l = $('#y-live'); l.textContent = ''; setTimeout(() => (l.textContent = msg), 30); };

/* tooltip：data-tip="标题|说明"，鼠标与键盘焦点都触发 */
let tipT = 0, tipAttr = false; /* tipAttr：当前提示来自 data-tip（离开时自动收）；图表自己调 Y.tip.show 的提示不被它收掉 */
function initTip() {
  const show = el => { const [a, b] = el.dataset.tip.split('|'); Y.tip.show('<b>' + esc(a) + '</b>' + (b ? '<span class="t2">' + esc(b) + '</span>' : ''), el.getBoundingClientRect()); tipAttr = true; };
  document.addEventListener('pointerover', e => { const el = e.target.closest('[data-tip]'); clearTimeout(tipT); if (!el) { if (tipAttr) Y.tip.hide(); return; } tipT = setTimeout(() => show(el), 280); });
  document.addEventListener('focusin', e => { const el = e.target.closest('[data-tip]'); if (el && el.matches(':focus-visible')) show(el); });
  document.addEventListener('focusout', () => Y.tip.hide());
  document.addEventListener('pointerdown', () => { clearTimeout(tipT); Y.tip.hide(); });
}
Y.tip = {
  show(htmlStr, at) {
    tipAttr = false; const t = $('#y-tip'); t.innerHTML = htmlStr; t.classList.add('on');
    const w = t.offsetWidth, hgt = t.offsetHeight;
    let x, y;
    if (at.width != null) { x = at.left + at.width / 2 - w / 2; y = at.top - hgt - 8; if (y < 8) y = at.bottom + 8; }
    else { x = at.x + 14; y = at.y + 14; if (x + w > innerWidth - 8) x = at.x - w - 14; if (y + hgt > innerHeight - 8) y = at.y - hgt - 14; }
    t.style.left = Y.clamp(x, 8, innerWidth - w - 8) + 'px'; t.style.top = Y.clamp(y, 8, innerHeight - hgt - 8) + 'px';
  },
  hide() { tipAttr = false; const t = $('#y-tip'); if (t) t.classList.remove('on'); }
};

/* popover：同一时间只开一个；点外面 / Esc 关闭；焦点回到触发按钮 */
let popAnchor = null, popClose = null;
Y.pop = {
  open(anchor, content, o = {}) {
    if (popAnchor === anchor) return Y.pop.close();
    Y.pop.close();
    const p = $('#y-pop'); p.innerHTML = ''; p.style.width = o.w ? o.w + 'px' : '';
    if (typeof content === 'string') p.innerHTML = content; else p.appendChild(content);
    popAnchor = anchor; popClose = o.onClose || null; anchor.setAttribute('aria-expanded', 'true');
    Y.pop.place();
    requestAnimationFrame(() => p.classList.add('open'));
    const f = p.querySelector('input,button,[tabindex]'); if (f && o.focus !== false) setTimeout(() => f.focus(), 30);
    return p;
  },
  place() {
    if (!popAnchor) return; const p = $('#y-pop'); const r = popAnchor.getBoundingClientRect();
    let x = r.left, y = r.bottom + 6; const w = p.offsetWidth, hh = p.offsetHeight;
    if (x + w > innerWidth - 8) x = r.right - w;
    if (y + hh > innerHeight - 8) y = Math.max(8, r.top - hh - 6);
    p.style.left = Math.max(8, x) + 'px'; p.style.top = y + 'px';
  },
  close(refocus) {
    const p = $('#y-pop'); if (!p || !popAnchor) return;
    p.classList.remove('open'); popAnchor.setAttribute('aria-expanded', 'false');
    const a = popAnchor; popAnchor = null; if (popClose) popClose(); popClose = null;
    if (refocus) a.focus();
  },
  isOpen: () => !!popAnchor,
  anchor: () => popAnchor
};
document.addEventListener('pointerdown', e => { if (popAnchor && !e.target.closest('#y-pop') && !popAnchor.contains(e.target)) Y.pop.close(); });

/* hovercard：悬停 450ms 出摘要；移入卡片不消失 */
let hcT = 0, hcFor = null;
Y.hover = (root, sel, render) => {
  root.addEventListener('pointerover', e => {
    const el = e.target.closest(sel); if (!el || el === hcFor) return;
    clearTimeout(hcT); hcT = setTimeout(() => { const c = render(el); if (!c) return; hcFor = el; const hc = $('#y-hcard'); hc.innerHTML = c; const r = el.getBoundingClientRect(); let x = r.left, y = r.bottom + 6; if (y + hc.offsetHeight > innerHeight - 8) y = r.top - hc.offsetHeight - 6; hc.style.left = Y.clamp(x, 8, innerWidth - 310) + 'px'; hc.style.top = y + 'px'; hc.classList.add('on'); }, 450);
  });
  root.addEventListener('pointerout', e => { const to = e.relatedTarget; if (to && (to.closest('#y-hcard') || (hcFor && hcFor.contains(to)))) return; clearTimeout(hcT); Y.hideHover(); });
};
Y.hideHover = () => { hcFor = null; const hc = $('#y-hcard'); if (hc) hc.classList.remove('on'); };
document.addEventListener('pointerout', e => { if (e.target.closest && e.target.closest('#y-hcard') && !(e.relatedTarget && e.relatedTarget.closest('#y-hcard'))) Y.hideHover(); });

/* ---------------- toast + 撤销栈（每个批量/编辑动作都能撤） */
const undoStack = [];
Y.undo = {
  push(label, fn) { const u = { label, fn }; undoStack.push(u); return u; },
  pop() { const u = undoStack.pop(); if (!u) return Y.toast('没有可撤销的操作'); u.fn(); Y.toast('已撤销：' + u.label, { icon: 'undo' }); }
};
Y.toast = (msg, o = {}) => {
  const box = $('#y-toasts'); const t = document.createElement('div'); t.className = 'toast' + (o.tone ? ' ' + o.tone : '');
  t.innerHTML = (o.icon ? I(o.icon) : '') + '<span>' + esc(msg) + '</span>' + (o.undo ? '<button class="btn btn-xs">' + I('undo', 'i12') + '撤销 <kbd style="background:transparent;border:0;color:inherit;opacity:.7">⌘Z</kbd></button>' : '');
  if (o.undo) t.querySelector('button').onclick = () => { const i = undoStack.indexOf(o.undoRef); if (i >= 0) undoStack.splice(i, 1); o.undo(); kill(); Y.toast('已撤销', { icon: 'undo' }); };
  box.appendChild(t); while (box.children.length > 3) box.firstElementChild.remove();
  const kill = () => { t.classList.add('out'); setTimeout(() => t.remove(), 200); };
  setTimeout(kill, o.ms || (o.undo ? 5200 : 2600));
  return t;
};
/* 一步带撤销的修改：改数据 → toast → ⌘Z */
Y.edit = (ids, patchFn, label) => {
  const befores = [];
  ids.forEach(id => { const r = Y.db.get(id); const p = patchFn(r); if (p) befores.push([id, Y.db.update(id, p)]); });
  if (!befores.length) return 0;
  const ref = { label, fn: () => befores.slice().reverse().forEach(([id, b]) => Y.db.update(id, b)) };
  undoStack.push(ref);
  Y.toast(label, { undo: ref.fn, undoRef: ref, icon: 'check' });
  return befores.length;
};

/* ---------------- 快捷键 */
Y.KEYS = [['⌘K', '命令面板'], ['⌘Z', '撤销上一步'], ['Esc', '关闭浮层 / 取消编辑'], ['?', '显示快捷键']];
Y.showKeys = () => {
  const el = Y.html('<div style="padding:4px 4px 8px;width:300px"><div class="pop-h">' + I('keyboard', 'i14') + '快捷键</div>' + Y.KEYS.map(k => '<div class="mi" style="cursor:default"><span>' + esc(k[1]) + '</span><span class="ml row" style="gap:3px">' + k[0].split(' ').map(x => '<kbd>' + esc(x) + '</kbd>').join('') + '</span></div>').join('') + '</div>');
  Y.pop.open($('[data-act=keys]'), el, { focus: false });
};
Y.layerOpen = () => $('#y-cmdk').classList.contains('on') || Y.pop.isOpen() || $('#y-drawer').classList.contains('on');
function globalKeys(e) {
  const mod = e.metaKey || e.ctrlKey;
  const typing = e.target.closest && e.target.closest('input,textarea,select,[contenteditable]');
  if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); e.stopPropagation(); Y.cmdk.toggle(); return; }
  if (mod && e.key.toLowerCase() === 'b') { e.preventDefault(); Y.toggleSidebar(); return; }
  if (mod && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); e.stopPropagation(); Y.undo.pop(); return; }
  if (e.key === 'Escape') {
    if ($('#y-cmdk').classList.contains('on')) { e.preventDefault(); e.stopPropagation(); return Y.cmdk.close(); }
    if (Y.pop.isOpen()) { e.preventDefault(); e.stopPropagation(); return Y.pop.close(true); }
    if ($('#y-hcard').classList.contains('on')) { Y.hideHover(); }
    if ($('#y-drawer').classList.contains('on') && !typing) { e.preventDefault(); e.stopPropagation(); return Y.drawer.close(); }
  }
  if (e.key === '?' && !typing && !mod) { e.preventDefault(); Y.showKeys(); }
}

/* ---------------- ⌘K 命令面板：子序列模糊匹配 + 记录搜索 */
const cmds = [];
Y.cmdk = {
  add(list) { cmds.push(...list); },
  open() { const c = $('#y-cmdk'); Y.pop.close(); c.classList.add('on'); $('#y-scrim').classList.add('on'); const i = c.querySelector('input'); i.value = ''; render(''); setTimeout(() => i.focus(), 20); },
  close() { $('#y-cmdk').classList.remove('on'); if (!$('#y-drawer').classList.contains('on')) $('#y-scrim').classList.remove('on'); },
  toggle() { $('#y-cmdk').classList.contains('on') ? Y.cmdk.close() : Y.cmdk.open(); }
};
let cmdSel = 0, cmdItems = [];
const fuzzy = (q, s) => { if (!q) return { score: 1, hit: [] }; let i = 0, score = 0, last = -2; const hit = []; for (let j = 0; j < s.length && i < q.length; j++) { if (s[j].toLowerCase() === q[i].toLowerCase()) { hit.push(j); score += j === last + 1 ? 3 : 1; last = j; i++; } } return i === q.length ? { score, hit } : null; };
const mark = (s, hit) => s.split('').map((c, i) => hit.includes(i) ? '<mark>' + esc(c) + '</mark>' : esc(c)).join('');
function render(q) {
  const list = $('#y-cmdk .cmdk-list');
  const found = [];
  cmds.forEach(c => { const m = fuzzy(q, c.label + ' ' + (c.kw || '')); if (m) found.push(Object.assign({}, c, { score: m.score, hit: m.hit.filter(i => i < c.label.length) })); });
  if (q && Y.openRecord) Y.db.all.filter(r => (r.merchant + Y.yuan(r.amount)).toLowerCase().includes(q.toLowerCase())).slice(0, 6).forEach(r => found.push({ group: '记录', label: r.merchant + ' · ' + Y.yuan(r.amount, true) + ' · ' + Y.md(r.date), icon: Y.ST[r.status].icon, run: () => Y.openRecord(r.id), score: 0, hit: [] }));
  found.sort((a, b) => (a.group === '记录') - (b.group === '记录') || b.score - a.score);
  cmdItems = found; cmdSel = 0;
  let g = null, h = '';
  found.forEach((c, i) => { if (c.group !== g) { g = c.group; h += '<div class="cmdk-g">' + esc(g) + '</div>'; } h += '<button class="mi' + (i === 0 ? ' act' : '') + '" data-i="' + i + '" role="option">' + I(c.icon || 'chevron-right') + '<span class="ell">' + mark(c.label, c.hit) + '</span>' + (c.kbd ? '<span class="ml">' + c.kbd.split(' ').map(k => '<kbd>' + k + '</kbd>').join(' ') + '</span>' : '') + '</button>'; });
  list.innerHTML = h || '<div class="empty" style="padding:28px">' + I('search', 'i20') + '<p>没有匹配「' + esc(q) + '」的命令或记录</p></div>';
}
function initCmdk() {
  const c = $('#y-cmdk');
  c.innerHTML = '<div class="cmdk-in">' + I('search') + '<input placeholder="输入命令或商户名…" aria-label="命令"><kbd>Esc</kbd></div><div class="cmdk-list" role="listbox"></div><div class="cmdk-f"><span><kbd>↑</kbd> <kbd>↓</kbd> 选择</span><span><kbd>↵</kbd> 执行</span><span class="ml">支持拼写不连续：「qrdk」→「确认待处理」</span></div>';
  const inp = c.querySelector('input');
  inp.addEventListener('input', () => render(inp.value.trim()));
  inp.addEventListener('keydown', e => {
    const n = cmdItems.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!n) return; cmdSel = (cmdSel + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; $$('.cmdk-list .mi', c).forEach((b, i) => b.classList.toggle('act', i === cmdSel)); const a = c.querySelector('.mi.act'); if (a) a.scrollIntoView({ block: 'nearest' }); }
    if (e.key === 'Enter') { e.preventDefault(); run(cmdSel); }
  });
  c.addEventListener('click', e => { const b = e.target.closest('.mi'); if (b) run(+b.dataset.i); });
  c.addEventListener('pointermove', e => { const b = e.target.closest('.mi'); if (b) { cmdSel = +b.dataset.i; $$('.cmdk-list .mi', c).forEach((x, i) => x.classList.toggle('act', i === cmdSel)); } });
  $('#y-scrim').addEventListener('click', () => { Y.cmdk.close(); Y.drawer.close(); });
  const run = i => { const it = cmdItems[i]; if (!it) return; Y.cmdk.close(); setTimeout(it.run, 10); };
  Y.cmdk.add(Y.VIEWS.map(v => ({ group: '切换视图', label: '打开视图：' + v.name, icon: v.icon, kw: v.type, run: () => (location.href = v.href) })));
  Y.cmdk.add([
    { group: '切换视图', label: '视图管理（筛选/分组/排序/字段）', icon: 'settings-2', kw: 'views config', run: () => (location.href = 'view-switcher.html') },
    { group: '切换视图', label: '3D · 支出地形', icon: 'box', kw: '3d spend', run: () => (location.href = '3d-spend.html') },
    { group: '切换视图', label: '3D · 持仓风险空间', icon: 'box', kw: '3d portfolio', run: () => (location.href = '3d-portfolio.html') },
    { group: '通用', label: '切换深色 / 浅色', icon: 'moon', kbd: '', kw: 'theme dark light', run: Y.toggleTheme },
    { group: '通用', label: '收起 / 展开侧栏', icon: 'panel-left', kbd: '⌘ B', run: Y.toggleSidebar },
    { group: '通用', label: '撤销上一步', icon: 'undo', kbd: '⌘ Z', run: () => Y.undo.pop() },
    { group: '通用', label: '重置演示数据与全部视图配置', icon: 'rotate-ccw', kw: 'reset', run: () => { Y.store.clearAll(); location.reload(); } },
    { group: '通用', label: '显示快捷键', icon: 'keyboard', kbd: '?', run: () => Y.showKeys() }
  ]);
}

/* ---------------- 记录详情抽屉：全部字段 + 关联 + 留痕；↑↓ 换上一条/下一条 */
let dr = { id: null, list: null };
function initDrawer() {
  const d = $('#y-drawer');
  d.addEventListener('click', e => {
    const a = e.target.closest('[data-dr]'); if (!a) return;
    const act = a.dataset.dr, r = Y.db.get(dr.id);
    if (act === 'close') Y.drawer.close();
    if (act === 'prev' || act === 'next') Y.drawer.step(act === 'next' ? 1 : -1);
    if (act === 'confirm') { const why = Y.canConfirm(r); if (why) return Y.toast(why, { icon: 'clock', tone: 'warn' }); Y.edit([r.id], () => ({ status: 'confirmed' }), '已确认 ' + r.merchant + ' ' + Y.yuan(r.amount, true) + '，计入合计'); }
    if (act === 'exclude') Y.edit([r.id], () => ({ status: 'excluded' }), '已标为不计入：' + r.merchant);
    if (act === 'cat') { const box = Y.html('<div style="width:200px"></div>'); Y.CATS.forEach(c => { const b = Y.html('<button class="mi">' + (r.cat === c ? I('check', 'i14') : '<span class="chk"></span>') + esc(c) + '</button>'); b.onclick = () => { Y.pop.close(); Y.edit([r.id], () => ({ cat: c }), '分类改为「' + c + '」'); }; box.appendChild(b); }); Y.pop.open(a, box); }
  });
  d.addEventListener('keydown', e => { if (e.target.closest('input,textarea')) return; if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); Y.drawer.step(1); } if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); Y.drawer.step(-1); } });
  d.addEventListener('change', e => { if (e.target.dataset.note != null) Y.edit([dr.id], () => ({ note: e.target.value }), '备注已保存'); });
  Y.on('change', ({ id }) => { if (dr.id === id && d.classList.contains('on')) Y.drawer.render(); });
}
Y.drawer = {
  open(id, list) { dr = { id, list: list || dr.list }; Y.drawer.render(); const d = $('#y-drawer'); d.classList.add('on'); $('#y-scrim').classList.add('on'); setTimeout(() => d.querySelector('[data-dr=close]').focus(), 60); Y.emit('drawer', id); },
  close() { $('#y-drawer').classList.remove('on'); $('#y-scrim').classList.remove('on'); Y.emit('drawer', null); },
  step(k) { if (!dr.list) return; const i = dr.list.indexOf(dr.id); const n = dr.list[i + k]; if (n) { dr.id = n; Y.drawer.render(); Y.emit('drawer', n); } },
  current: () => dr.id,
  render() {
    const r = Y.db.get(dr.id); if (!r) return;
    const st = Y.ST[r.status], i = dr.list ? dr.list.indexOf(r.id) : -1;
    const fieldRow = f => {
      const v = Y.val(r, f.k), lock = Y.lockOf(r, f.k);
      let cell = Y.cellHTML ? Y.cellHTML(r, f) : esc(Y.text(r, f.k));
      if (f.k === 'cat') cell = '<button class="btn btn-ghost btn-xs" data-dr="cat" style="margin-left:-8px">' + (r.cat ? '<span class="chip">' + esc(r.cat) + '</span>' : '<span class="chip warn">' + I('circle-help', 'i12') + '未归类</span>') + I('chevron-down', 'i12') + '</button>';
      if (f.k === 'note') cell = '<input class="input" data-note style="width:100%" value="' + esc(r.note) + '" placeholder="加备注，回车保存">';
      return '<div class="k">' + I(f.icon, 'i14') + esc(f.label) + '</div><div class="v">' + cell + (lock ? '<span class="mf" data-tip="不可编辑|' + esc(lock) + '">' + I('lock', 'i12') + '</span>' : f.ro ? '<span class="mf" data-tip="' + esc(Y.TYPE_LABEL[f.type]) + '|' + esc(f.ro) + '">' + I('info', 'i12') + '</span>' : '') + '</div>';
    };
    const same = Y.db.all.filter(x => x.merchant === r.merchant && x.date <= Y.TODAY).slice(-8);
    const mx = Math.max(...same.map(x => x.amount), 1);
    const sub = r.sub && Y.subById(r.sub), plan = r.plan && Y.planById(r.plan);
    const why = r.status === 'confirmed' ? (r.date <= Y.TODAY ? '计入合计' : '') : r.status === 'pending' ? '待确认，不计入合计' : r.status === 'planned' ? '未到，不计入合计' : '不计入：' + (r.dup ? '疑似重复导入' : '你标的');
    $('#y-drawer').innerHTML = `
      <div class="drawer-h"><span class="badge ${st.badge}">${I(st.icon)}${st.label}</span><b class="ell fm" style="font-size:14px">${esc(r.merchant)}</b>
        <span class="ml row" style="gap:2px"><span class="xs mf tnum" style="margin-right:4px">${i >= 0 ? (i + 1) + ' / ' + dr.list.length : ''}</span>
        <button class="btn btn-ghost btn-icon btn-xs" data-dr="prev" data-tip="上一条|↑ 或 K" aria-label="上一条">${I('chevron-up')}</button>
        <button class="btn btn-ghost btn-icon btn-xs" data-dr="next" data-tip="下一条|↓ 或 J" aria-label="下一条">${I('chevron-down')}</button>
        <button class="btn btn-ghost btn-icon btn-xs" data-dr="close" data-tip="关闭|Esc" aria-label="关闭">${I('x')}</button></span></div>
      <div class="drawer-b" tabindex="-1">
        <div class="row" style="align-items:baseline;gap:10px"><span class="tnum fs" style="font-size:30px;letter-spacing:-.02em${r.status === 'excluded' ? ';text-decoration:line-through;color:var(--muted-foreground)' : ''}">${Y.yuan(r.amount, true)}</span><span class="xs mf">${esc(why)}</span></div>
        <div class="xs mf" style="margin-top:2px">${Y.mdz(r.date)} 周${Y.WD[Y.wd(r.date)]} ${esc(r.time)} · ${esc(r.account)} · ${esc(Y.SOURCES[r.source].name)}</div>
        <div class="row" style="margin-top:12px;gap:6px">
          ${r.status !== 'confirmed' && r.status !== 'excluded' ? '<button class="btn btn-primary btn-xs" data-dr="confirm">' + I('circle-check', 'i14') + '确认这笔</button>' : ''}
          ${r.status !== 'excluded' ? '<button class="btn btn-outline btn-xs" data-dr="exclude">' + I('ban', 'i14') + '不计入</button>' : ''}
        </div>
        <div class="sec"><div class="sec-t">全部字段 · ${Y.FIELDS.length} 个</div><div class="kv">${Y.FIELDS.filter(f => f.k !== 'status').map(fieldRow).join('')}</div></div>
        ${sub ? `<div class="sec"><div class="sec-t">${I('link', 'i12')}关联订阅</div><div class="card" style="padding:12px;border:1px solid var(--border);border-radius:8px"><div class="row"><b class="fm">${esc(sub.name)}</b><span class="chip ml">${Y.CYCLE[sub.cycle]} ${Y.yuan(sub.amount, true)}</span></div><div class="xs mf" style="margin-top:4px">${sub.endNote ? esc(sub.endNote) : '自 ' + sub.since + ' 起'} · 年化 ${Y.yuan(sub.cycle === 'year' ? sub.amount : sub.amount * 12, true)}</div></div></div>` : ''}
        ${plan ? `<div class="sec"><div class="sec-t">${I('gauge', 'i12')}${plan.kind === 'install' ? '分期' : '摊销'} · ${esc(plan.name)}</div><div class="row"><div class="prog"><i style="width:${Math.round(Y.amortProgress(r) * 100)}%"></i></div><span class="xs tnum">${Math.round(Y.amortProgress(r) * 100)}%</span></div><div class="xs mf" style="margin-top:4px">${plan.start} → ${Y.planEnd(plan)} · 日均 ${Y.yuan(Y.dailyCost(r), true)}</div></div>` : ''}
        <div class="sec"><div class="sec-t">${I('history', 'i12')}同商户最近 ${same.length} 笔</div>
          <div style="display:flex;align-items:flex-end;gap:4px;height:48px">${same.map(x => '<span data-tip="' + Y.yuan(x.amount, true) + '|' + Y.md(x.date) + ' · ' + Y.ST[x.status].label + '" style="flex:1;max-width:28px;height:' + Math.max(3, Math.round(x.amount / mx * 46)) + 'px;border-radius:3px 3px 0 0;' + (Y.countable(x) ? 'background:var(--c1)' : 'border:1px dashed var(--ring);border-bottom:0') + (x.id === r.id ? ';outline:2px solid var(--c4);outline-offset:1px' : '') + '"></span>').join('')}</div>
          <div class="xs mf" style="margin-top:6px">实心 = 已确认；虚框 = 未计入；蓝框 = 当前这笔</div></div>
        <div class="sec"><div class="sec-t">${I('history', 'i12')}留痕</div><div class="tl">
          <div class="tl-i">${r.source === 'manual' ? '你手动记了这笔' : '从「' + esc(Y.SOURCES[r.source].name) + '」导入'} · ${Y.md(r.date)}</div>
          ${r.cat ? '<div class="tl-i">归类规则「' + esc(r.merchant) + ' → ' + esc(r.cat) + '」命中</div>' : '<div class="tl-i">没有命中归类规则 → 未归类</div>'}
          ${r.status === 'confirmed' ? '<div class="tl-i pos">已确认，计入合计</div>' : ''}
        </div></div>
      </div>`;
  }
};
})();
