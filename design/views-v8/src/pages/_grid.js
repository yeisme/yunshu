/* _grid.js —— 多维表格网格组件。表格页与视图管理页的实时预览共用。
   能力：字段类型渲染、条件着色、行内编辑（↵ 保存 / Esc 取消 / Tab 下一格）、方向键导航、多选（含 Shift 区间）、
   列宽拖拽、表头菜单、分组折叠、筛选/排序的行高 + FLIP 动画、悬停摘要、骨架、空态。 */
(function () {
'use strict';
const Y = window.Y, I = Y.icon, esc = Y.esc, $$ = Y.$$;
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* 单元格渲染（抽屉也用这一份） */
Y.cellHTML = (r, f, cfg) => {
  const v = Y.val(r, f.k), colors = (cfg && cfg.colors) || { pending: true, planned: true, uncat: true, big: true };
  const dash = '<span class="mf">—</span>';
  switch (f.k) {
    case 'date': return '<span class="tnum">' + Y.md(v) + '</span><span class="xs mf">周' + Y.WD[Y.wd(v)] + '</span>';
    case 'merchant': return '<span class="ell grow">' + esc(v) + '</span>';
    case 'amount': {
      const tag = r.status === 'planned' ? '<span class="mini info">未到</span>' : r.status === 'excluded' ? '<span class="mini">不计入</span>' : '';
      return tag + '<span class="tnum amt">' + Y.yuan(v) + '</span>';
    }
    case 'cat': return v ? '<span class="chip">' + esc(v) + '</span>' : '<span class="chip' + (colors.uncat ? ' warn' : ' out') + '">' + (colors.uncat ? I('circle-help', 'i12') : '') + '未归类</span>';
    case 'status': { const s = Y.ST[v]; return '<span class="badge ' + s.badge + '" style="height:20px">' + I(s.icon) + s.label + '</span>'; }
    case 'account': return '<span class="ell">' + esc(v) + '</span>';
    case 'tags': return v.length ? v.map(t => '<span class="chip out">' + esc(t) + '</span>').join('') : dash;
    case 'attach': return v ? '<span class="row mf" style="gap:3px">' + I('paperclip', 'i14') + '<span class="tnum">' + v + '</span></span>' : dash;
    case 'sub': { const s = r.sub ? Y.subById(r.sub) : null, p = r.plan ? Y.planById(r.plan) : null; return s || p ? '<span class="chip out link">' + I('link', 'i12') + '<span class="ell">' + esc((s || p).name) + '</span></span>' : dash; }
    case 'cycle': return v ? '<span class="row" style="gap:4px">' + I('arrow-up-right', 'i12') + esc(v) + '</span>' : dash;
    case 'daily': return v == null ? dash : '<span class="tnum">' + Y.yuan(v) + '</span><span class="xs mf">/天</span>';
    case 'amort': return v == null ? dash : '<div class="prog" style="max-width:72px"><i style="width:' + Math.round(v * 100) + '%"></i></div><span class="xs tnum mf">' + (v === 0 ? '未开始' : Math.round(v * 100) + '%') + '</span>';
    case 'source': return '<span class="ell mf">' + esc(Y.SOURCES[v].name) + '</span>';
    case 'note': return v ? '<span class="ell mf">' + esc(v) + '</span>' : dash;
  }
  return esc(Y.text(r, f.k));
};

Y.Grid = function (root, opt) {
  const G = { cfg: opt.cfg, sel: new Set(), act: null, editing: null, rows: [], groups: [], anchor: null, t: 0 };
  root.classList.add('grid-wrap');
  root.innerHTML = '<div class="grid" role="grid" tabindex="0" aria-label="' + esc(opt.label || '流水表格') + '" aria-multiselectable="true"><div class="thead" role="rowgroup"></div><div class="tbody" role="rowgroup"></div><div class="tfoot" role="rowgroup"></div></div><div class="grid-empty hide"></div><div class="refetch"></div>';
  const grid = root.querySelector('.grid'), thead = root.querySelector('.thead'), tbody = root.querySelector('.tbody'), tfoot = root.querySelector('.tfoot'), emptyEl = root.querySelector('.grid-empty');
  const save = () => opt.onCfg && opt.onCfg(G.cfg);
  const fields = () => { const order = G.cfg.order && G.cfg.order.length === Y.FIELDS.length ? G.cfg.order : Y.FIELDS.map(f => f.k); return order.filter(k => !G.cfg.hidden.includes(k)).map(Y.field); };
  const W = f => G.cfg.widths[f.k] || f.w;
  const applyCols = () => {
    const fs = fields(); let left = 40;
    grid.style.setProperty('--cols', '40px ' + fs.map(f => W(f) + 'px').join(' ') + ' minmax(24px,1fr)');
    grid.style.setProperty('--rh', G.cfg.density === 'compact' ? '32px' : '40px');
    G.frozen = fs.slice(0, 2).map(f => { const o = { k: f.k, left }; left += W(f); return o; });
    G.frozenRight = left;
    let css = '.grid .c0{left:0}';
    G.frozen.forEach(f => (css += '.grid [data-k="' + f.k + '"]{position:sticky;left:' + f.left + 'px;z-index:2}'));
    css += '.grid [data-k="' + G.frozen[G.frozen.length - 1].k + '"]{box-shadow:inset -1px 0 0 var(--border)}';
    (G.styleEl || (G.styleEl = document.head.appendChild(document.createElement('style')))).textContent = css;
  };
  const compute = () => {
    const list = Y.applyView(opt.list ? opt.list() : Y.db.all, G.cfg);
    const groups = Y.groupList(list, G.cfg.group, G.cfg.sorts[0] && G.cfg.sorts[0].k === 'date' ? G.cfg.sorts[0].dir : 'desc');
    const rows = []; groups.forEach(g => { if (!G.cfg.collapsed.includes(g.key)) rows.push(...g.items); });
    return { list, groups, rows };
  };

  /* ---------- 渲染 */
  const renderHead = () => {
    const fs = fields(), s0 = G.cfg.sorts[0];
    const all = G.rows.length && G.rows.every(r => G.sel.has(r.id)), some = G.rows.some(r => G.sel.has(r.id));
    thead.innerHTML = '<div class="tr th-row" role="row"><div class="th c0" role="columnheader"><input type="checkbox" class="cbx" data-all aria-label="全选当前视图"' + (all ? ' checked' : '') + '></div>' +
      fs.map(f => '<div class="th" role="columnheader" data-k="' + f.k + '" aria-sort="' + (s0 && s0.k === f.k ? (s0.dir === 'asc' ? 'ascending' : 'descending') : 'none') + '"><button class="th-b' + (f.right ? ' r' : '') + '" data-hk="' + f.k + '">' + I(f.icon, 'i14') + '<span class="ell">' + esc(f.label) + '</span>' + (s0 && s0.k === f.k ? I(s0.dir === 'asc' ? 'arrow-up' : 'arrow-down', 'i12') : '') + ({ formula: '<span class="ro">公式</span>', lookup: '<span class="ro">引用</span>', progress: '<span class="ro">自动</span>' }[f.type] || '') + '</button><span class="rz" data-rz="' + f.k + '" title="拖动调整列宽，双击还原"></span></div>').join('') + '<div class="th"></div></div>';
    const cb = thead.querySelector('[data-all]'); cb.indeterminate = some && !all;
  };
  const rowHTML = r => {
    const c = G.cfg.colors, cls = ['tr'];
    if (c.pending && r.status === 'pending') cls.push('c-pending');
    if (c.planned && r.status === 'planned') cls.push('c-planned');
    if (r.status === 'excluded') cls.push('c-excluded');
    if (G.sel.has(r.id)) cls.push('sel');
    return '<div class="' + cls.join(' ') + '" role="row" data-id="' + r.id + '" aria-selected="' + G.sel.has(r.id) + '"><div class="td c0" role="gridcell"><span class="mark"></span><input type="checkbox" class="cbx" data-sel tabindex="-1" aria-label="选中 ' + esc(r.merchant) + '"' + (G.sel.has(r.id) ? ' checked' : '') + '></div>' +
      fields().map(f => '<div class="td' + (f.right ? ' r' : '') + (f.k === 'amount' && c.big && r.amount >= 50000 ? ' big' : '') + (G.act && G.act.id === r.id && G.act.k === f.k ? ' act' : '') + '" role="gridcell" data-k="' + f.k + '" id="c-' + r.id + '-' + f.k + '">' + Y.cellHTML(r, f, G.cfg) + (f.primary ? '<button class="open" data-open tabindex="-1" aria-label="展开记录" data-tip="展开记录|⇧↵">' + I('expand', 'i14') + '</button>' : '') + '</div>').join('') + '<div class="td"></div></div>';
  };
  const groupHTML = g => {
    const t = Y.tally(g.items), col = G.cfg.collapsed.includes(g.key);
    return '<div class="tr gh' + (col ? ' col' : '') + '" role="row" data-g="' + esc(g.key) + '"><button class="gh-b" data-gk="' + esc(g.key) + '" aria-expanded="' + !col + '">' + I('chevron-down', 'i14 chev') + '<b>' + esc(g.name) + '</b><span class="xs mf tnum">' + g.items.length + ' 笔</span>' +
      '<span class="xs tnum gh-sum" data-tip="小计只算已确认|待确认、未到、不计入都不在这里">已确认 ' + Y.yuan(t.counted, true) + '</span>' + (t.pending.n ? '<span class="xs t-warn row" style="gap:3px">' + I('circle-help', 'i12') + t.pending.n + ' 笔待确认</span>' : '') + (t.planned.n ? '<span class="xs t-info row" style="gap:3px">' + I('clock', 'i12') + t.planned.n + ' 笔未到 ' + Y.yuan(t.planned.sum, true) + ' 不计入</span>' : '') + '</button></div>';
  };
  const renderBody = () => {
    let h = '';
    const grouped = G.cfg.group && G.cfg.group !== 'none';
    G.groups.forEach(g => { if (grouped) h += groupHTML(g); if (!G.cfg.collapsed.includes(g.key)) g.items.forEach(r => (h += rowHTML(r))); });
    tbody.innerHTML = h;
    const gaps = Y.GAPS.filter(gp => G.rows.some(r => r.date >= Y.addDays(gp.from, -3) && r.date <= Y.addDays(gp.to, 3)));
    emptyEl.classList.toggle('hide', G.rows.length > 0 || G.groups.length > 0);
    if (!G.groups.length) emptyEl.innerHTML = opt.empty ? opt.empty(G.cfg) : '';
    G.gaps = gaps;
  };
  const renderFoot = () => {
    const t = Y.tally(G.list), fs = fields();
    tfoot.innerHTML = '<div class="tr tf" role="row"><div class="td c0"></div>' + fs.map((f, i) => {
      if (i === 0) return '<div class="td" data-k="' + f.k + '"><span class="xs mf tnum">' + t.all.n + ' 条</span></div>';
      if (i === 1) return '<div class="td" data-k="' + f.k + '"><span class="xs mf ell">' + [t.pending.n ? t.pending.n + ' 待确认' : '', t.planned.n ? t.planned.n + ' 未到' : '', t.excluded.n ? t.excluded.n + ' 不计入' : ''].filter(Boolean).join(' · ') + '</span></div>';
      if (f.k === 'amount') return '<div class="td r" data-k="amount" data-tip="只算已确认|待确认 ' + Y.yuan(t.pending.sum, true) + ' · 未到 ' + Y.yuan(t.planned.sum, true) + ' · 不计入 ' + Y.yuan(t.excluded.sum, true) + ' 都没算进来"><span class="xs mf">已确认</span><b class="tnum fm" data-sum>' + Y.yuan(t.counted, true) + '</b></div>';
      return '<div class="td"></div>';
    }).join('') + '<div class="td"></div></div>';
    const s = tfoot.querySelector('[data-sum]'); if (s) { s.dataset.v = G.lastSum != null ? G.lastSum : t.counted; Y.tween(s, t.counted); G.lastSum = t.counted; }
    opt.onTally && opt.onTally(t, G);
  };
  G.render = () => { const n = compute(); Object.assign(G, n); applyCols(); renderHead(); renderBody(); renderFoot(); };
  /* 筛选/排序/分组变化：先让离开的行收起高度，再重排，留下的行做 FLIP 位移，新来的行展开 */
  G.update = (anim = true) => {
    const n = compute();
    if (!anim || REDUCED || !tbody.children.length) { Object.assign(G, n); applyCols(); renderHead(); renderBody(); renderFoot(); return; }
    const ids = new Set(n.rows.map(r => r.id)), gks = new Set(n.groups.map(g => g.key));
    const leaving = $$('.tr[data-id]', tbody).filter(tr => !ids.has(tr.dataset.id)).concat($$('.tr.gh', tbody).filter(tr => !gks.has(tr.dataset.g)));
    leaving.forEach(tr => tr.classList.add('leave'));
    clearTimeout(G.t);
    G.t = setTimeout(() => {
      const before = new Map(); $$('.tr[data-id],.tr.gh', tbody).forEach(tr => before.set(tr.dataset.id || 'g:' + tr.dataset.g, tr.getBoundingClientRect().top));
      Object.assign(G, compute()); applyCols(); renderHead(); renderBody(); renderFoot();
      const vh = innerHeight;
      $$('.tr[data-id],.tr.gh', tbody).forEach(tr => {
        const b = before.get(tr.dataset.id || 'g:' + tr.dataset.g), now = tr.getBoundingClientRect().top;
        if (now > vh + 40) return;
        if (b == null) tr.classList.add('enter');
        else if (Math.abs(b - now) > 1) tr.animate([{ transform: 'translateY(' + (b - now) + 'px)' }, { transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
      });
    }, leaving.length ? 170 : 0);
  };
  G.refreshRow = id => {
    const tr = tbody.querySelector('.tr[data-id="' + id + '"]'); const r = Y.db.get(id); if (!tr || !r) return;
    const nt = Y.html(rowHTML(r)); if (!Y.applyView([r], G.cfg).length) { nt.classList.add('stale'); nt.title = '这条已不符合当前筛选，下次调整视图时会移出'; }
    tr.replaceWith(nt); G.list = compute().list; renderFoot();
  };
  G.skeleton = n => {
    applyCols(); renderHead(); tfoot.innerHTML = '';
    tbody.innerHTML = Array.from({ length: n }, (_, i) => '<div class="tr sk-row" aria-hidden="true"><div class="td c0"><span class="sk" style="width:14px;height:14px"></span></div>' + fields().map((f, j) => '<div class="td' + (f.right ? ' r' : '') + '" data-k="' + f.k + '"><span class="sk" style="width:' + Math.round(W(f) * (.35 + ((i * 7 + j * 13) % 10) / 22)) + 'px"></span></div>').join('') + '<div class="td"></div></div>').join('');
  };

  /* ---------- 选择 */
  const syncSel = () => {
    $$('.tr[data-id]', tbody).forEach(tr => { const on = G.sel.has(tr.dataset.id); tr.classList.toggle('sel', on); tr.setAttribute('aria-selected', on); const cb = tr.querySelector('[data-sel]'); if (cb) cb.checked = on; });
    renderHead(); opt.onSel && opt.onSel(G.sel, G);
  };
  G.select = (ids, on) => { ids.forEach(id => (on ? G.sel.add(id) : G.sel.delete(id))); syncSel(); };
  G.clearSel = () => { G.sel.clear(); syncSel(); };

  /* ---------- 活动单元格与键盘导航 */
  const cellEl = (id, k) => document.getElementById('c-' + id + '-' + k);
  G.setAct = (id, k, scroll = true) => {
    const old = G.act && cellEl(G.act.id, G.act.k); if (old) old.classList.remove('act');
    G.act = { id, k }; const c = cellEl(id, k); if (!c) return;
    c.classList.add('act'); grid.setAttribute('aria-activedescendant', c.id);
    if (scroll) {
      const gr = grid.getBoundingClientRect(), cr = c.getBoundingClientRect();
      const head = 36, foot = 36;
      if (cr.top < gr.top + head) grid.scrollTop -= gr.top + head - cr.top; else if (cr.bottom > gr.bottom - foot) grid.scrollTop += cr.bottom - (gr.bottom - foot);
      if (!G.frozen.some(f => f.k === k)) { if (cr.left < gr.left + G.frozenRight) grid.scrollLeft -= gr.left + G.frozenRight - cr.left; else if (cr.right > gr.right) grid.scrollLeft += cr.right - gr.right + 8; }
    }
    opt.onAct && opt.onAct(G.act);
  };
  const move = (dx, dy, wrap) => {
    const fs = fields().map(f => f.k), ids = G.rows.map(r => r.id);
    if (!ids.length) return;
    if (!G.act || !ids.includes(G.act.id)) return G.setAct(ids[0], fs[0]);
    let ci = fs.indexOf(G.act.k), ri = ids.indexOf(G.act.id);
    ci += dx; ri += dy;
    if (wrap && ci >= fs.length) { ci = 0; ri++; } if (wrap && ci < 0) { ci = fs.length - 1; ri--; }
    G.setAct(ids[Y.clamp(ri, 0, ids.length - 1)], fs[Y.clamp(ci, 0, fs.length - 1)]);
  };
  grid.addEventListener('keydown', e => {
    if (G.editing || e.target.closest('input:not([data-sel]):not([data-all])')) return;
    if (Y.layerOpen()) return;
    const mod = e.metaKey || e.ctrlKey; let ok = true;
    if (e.key === 'ArrowDown') move(0, 1); else if (e.key === 'ArrowUp') move(0, -1);
    else if (e.key === 'ArrowRight') move(1, 0); else if (e.key === 'ArrowLeft') move(-1, 0);
    else if (e.key === 'Tab') { if (!G.act) { ok = false; } else move(e.shiftKey ? -1 : 1, 0, true); }
    else if (e.key === 'Home') move(-99, 0); else if (e.key === 'End') move(99, 0);
    else if (e.key === 'Enter' && e.shiftKey && G.act) opt.onOpen && opt.onOpen(G.act.id);
    else if ((e.key === 'Enter' || e.key === 'F2') && G.act) G.edit(G.act.id, G.act.k);
    else if (e.key === ' ' && G.act) { G.select([G.act.id], !G.sel.has(G.act.id)); G.anchor = G.act.id; }
    else if (mod && e.key.toLowerCase() === 'a') G.select(G.rows.map(r => r.id), true);
    else if (e.key === 'Escape' && G.sel.size) G.clearSel();
    else if (!mod && e.key.length === 1 && G.act && ['text', 'money'].includes(Y.field(G.act.k).type)) G.edit(G.act.id, G.act.k, e.key);
    else ok = false;
    if (ok) e.preventDefault();
  });

  /* ---------- 行内编辑：文本/金额/日期 = 原位输入框；单选/多选/状态 = 锚定在单元格的列表 */
  G.edit = (id, k, seed) => {
    const r = Y.db.get(id), f = Y.field(k), c = cellEl(id, k); if (!r || !c) return;
    const lock = Y.lockOf(r, k);
    if (lock) { Y.toast(lock, { icon: 'lock', tone: 'warn', ms: 3600 }); c.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-3px)' }, { transform: 'translateX(3px)' }, { transform: 'none' }], { duration: 220 }); return; }
    if (f.ro) { Y.toast(Y.TYPE_LABEL[f.type] + '字段不能直接改：' + f.ro, { icon: 'info', ms: 3600 }); return; }
    if (['text', 'money', 'date'].includes(f.type)) return inlineInput(r, f, c, seed);
    if (['select', 'status', 'multi'].includes(f.type)) return listEditor(r, f, c);
    if (f.k === 'sub' || f.k === 'attach') return opt.onOpen && opt.onOpen(id);
  };
  const commit = (r, k, val, label) => {
    const before = r[k]; if (JSON.stringify(before) === JSON.stringify(val)) return false;
    Y.edit([r.id], () => ({ [k]: val }), label);
    const c = cellEl(r.id, k); if (c) Y.flash(c);
    return true;
  };
  function inlineInput(r, f, c, seed) {
    const old = f.type === 'money' ? (r.amount / 100).toFixed(2) : r[f.k] || '';
    G.editing = { id: r.id, k: f.k }; c.classList.add('editing');
    c.innerHTML = '<input class="cell-in' + (f.right ? ' r' : '') + '" type="' + (f.type === 'date' ? 'date' : 'text') + '" value="' + esc(seed != null ? seed : old) + '" aria-label="编辑' + esc(f.label) + '">' + (f.type === 'money' ? '<span class="cell-hint">↵ 保存 · Esc 取消</span>' : '');
    const inp = c.querySelector('input'); inp.focus(); if (seed == null) inp.select(); else inp.setSelectionRange(inp.value.length, inp.value.length);
    let done = false;
    const finish = (save, then) => {
      if (done) return; let val = inp.value.trim();
      if (save && f.type === 'money') { const v = Y.parseYuan(val); if (v == null || v === 0) { c.classList.add('bad'); Y.tip.show('<b>金额格式不对</b><span class="t2">最多两位小数且大于 0，例如 32.50</span>', c.getBoundingClientRect()); inp.animate([{ transform: 'translateX(-3px)' }, { transform: 'translateX(3px)' }, { transform: 'none' }], { duration: 180 }); return; } val = v; }
      if (save && f.type === 'text' && f.k === 'merchant' && !val) { Y.toast('商户不能为空', { icon: 'circle-alert', tone: 'warn' }); return; }
      done = true; G.editing = null; Y.tip.hide();
      const changed = save && commit(r, f.k, val, f.label + '已改为「' + (f.type === 'money' ? Y.yuan(val, true) : val || '空') + '」');
      if (!changed) G.refreshRow(r.id);
      G.setAct(r.id, f.k, false); grid.focus({ preventScroll: true });
      if (then) then();
    };
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
      else if (e.key === 'Tab') { e.preventDefault(); finish(true, () => move(e.shiftKey ? -1 : 1, 0, true)); }
      e.stopPropagation();
    });
    inp.addEventListener('blur', () => setTimeout(() => finish(true), 0));
  }
  function listEditor(r, f, c) {
    const multi = f.type === 'multi';
    const opts = f.k === 'status' ? ['confirmed', 'pending', 'excluded'] : f.options;
    let cur = multi ? r.tags.slice() : r[f.k], hi = Math.max(0, opts.indexOf(multi ? opts[0] : cur));
    const box = Y.html('<div class="le" role="listbox" tabindex="0" aria-label="' + esc(f.label) + '" style="width:220px"></div>');
    const draw = () => {
      box.innerHTML = '<div class="pop-h">' + I(f.icon, 'i14') + esc(f.label) + '<span class="ml xs">' + (multi ? '空格勾选 · ↵ 完成' : '↵ 选择') + '</span></div>' + opts.map((o, i) => {
        const on = multi ? cur.includes(o) : cur === o;
        const why = f.k === 'status' && o === 'confirmed' ? Y.canConfirm(r) : null;
        const lbl = f.k === 'status' ? '<span class="badge ' + Y.ST[o].badge + '" style="height:20px">' + I(Y.ST[o].icon) + Y.ST[o].label + '</span>' : multi ? '<span class="chip out">' + esc(o) + '</span>' : '<span class="chip">' + esc(o) + '</span>';
        return '<button class="mi' + (i === hi ? ' act' : '') + '" role="option" aria-selected="' + on + '" data-o="' + i + '"' + (why ? ' aria-disabled="true" title="' + esc(why) + '"' : '') + '><span class="chk">' + (multi ? '<input type="checkbox" class="cbx" tabindex="-1"' + (on ? ' checked' : '') + '>' : on ? I('check', 'i14') : '') + '</span>' + lbl + (why ? '<span class="ml xs">未到</span>' : '') + '</button>';
      }).join('') + (f.k === 'cat' ? '<div class="pop-sep"></div><div class="xs mf" style="padding:6px 8px">固定 10 类，不能新增（口径要求分类稳定）</div>' : '');
    };
    const pick = i => {
      const o = opts[i];
      if (multi) { const j = cur.indexOf(o); j >= 0 ? cur.splice(j, 1) : cur.push(o); draw(); return; }
      if (f.k === 'status' && o === 'confirmed') { const why = Y.canConfirm(r); if (why) return Y.toast(why, { icon: 'clock', tone: 'warn' }); }
      Y.pop.close(); G.editing = null;
      commit(r, f.k, o, f.label + '改为「' + (f.k === 'status' ? Y.ST[o].label : o) + '」' + (f.k === 'status' && o === 'confirmed' ? '，计入合计' : ''));
      G.setAct(r.id, f.k, false); grid.focus({ preventScroll: true });
    };
    draw();
    box.addEventListener('click', e => { const b = e.target.closest('[data-o]'); if (b) pick(+b.dataset.o); });
    box.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); hi = (hi + (e.key === 'ArrowDown' ? 1 : opts.length - 1)) % opts.length; draw(); }
      else if (e.key === 'Enter') { e.preventDefault(); if (multi) { Y.pop.close(); } else pick(hi); }
      else if (e.key === ' ' && multi) { e.preventDefault(); pick(hi); }
      else if (e.key === 'Tab') { e.preventDefault(); Y.pop.close(); setTimeout(() => move(e.shiftKey ? -1 : 1, 0, true), 0); }
    });
    G.editing = { id: r.id, k: f.k };
    Y.pop.open(c, box, { onClose: () => { G.editing = null; if (multi) { commit(r, 'tags', cur.slice(), '标签已更新'); } setTimeout(() => grid.focus({ preventScroll: true }), 0); } });
    setTimeout(() => box.focus(), 30);
  }

  /* ---------- 指针：选格、勾选（Shift 区间）、展开、分组折叠、表头菜单、列宽拖拽 */
  grid.addEventListener('click', e => {
    const t = e.target;
    if (t.matches('[data-all]')) { G.select(G.rows.map(r => r.id), t.checked); return; }
    if (t.matches('[data-sel]')) {
      const id = t.closest('.tr').dataset.id;
      if (e.shiftKey && G.anchor) { const ids = G.rows.map(r => r.id); const a = ids.indexOf(G.anchor), b = ids.indexOf(id); G.select(ids.slice(Math.min(a, b), Math.max(a, b) + 1), true); }
      else G.select([id], t.checked);
      G.anchor = id; return;
    }
    const op = t.closest('[data-open]'); if (op) { opt.onOpen && opt.onOpen(op.closest('.tr').dataset.id); return; }
    const gk = t.closest('[data-gk]'); if (gk) { const k = gk.dataset.gk, i = G.cfg.collapsed.indexOf(k); i >= 0 ? G.cfg.collapsed.splice(i, 1) : G.cfg.collapsed.push(k); save(); G.update(); return; }
    const hk = t.closest('[data-hk]'); if (hk) return headMenu(hk);
    const td = t.closest('.td[data-k]'); if (td && td.closest('.tbody')) { const id = td.closest('.tr').dataset.id; if (G.act && G.act.id === id && G.act.k === td.dataset.k && !G.editing && e.detail === 1 && ['select', 'status', 'multi'].includes(Y.field(td.dataset.k).type)) G.edit(id, td.dataset.k); else G.setAct(id, td.dataset.k, false); }
  });
  grid.addEventListener('dblclick', e => { const td = e.target.closest('.tbody .td[data-k]'); if (td && !e.target.closest('[data-open]')) G.edit(td.closest('.tr').dataset.id, td.dataset.k); });
  function headMenu(btn) {
    const k = btn.dataset.hk, f = Y.field(k), cfg = G.cfg;
    const groupable = { status: 'status', cat: 'cat', account: 'account', source: 'source', date: 'week' }[k];
    const box = Y.html('<div style="width:236px"><div class="pop-h">' + I(f.icon, 'i14') + esc(f.label) + '<span class="ml">' + esc(Y.TYPE_LABEL[f.type]) + '</span></div>' + (f.ro ? '<div class="xs mf" style="padding:0 8px 6px">' + esc(f.ro) + '</div>' : '') +
      (['attach', 'tags', 'sub'].includes(k) ? '' : '<button class="mi" data-s="asc">' + I('arrow-up', 'i14') + '升序</button><button class="mi" data-s="desc">' + I('arrow-down', 'i14') + '降序</button>') +
      (groupable ? '<button class="mi" data-g="' + groupable + '">' + I('group', 'i14') + '按此分组' + (k === 'date' ? '（按周）' : '') + '</button>' : '') +
      (f.primary ? '' : '<div class="pop-sep"></div><button class="mi" data-h>' + I('eye-off', 'i14') + '隐藏此列</button>') + '</div>');
    box.addEventListener('click', e => {
      const b = e.target.closest('.mi'); if (!b) return; Y.pop.close();
      if (b.dataset.s) cfg.sorts = [{ k, dir: b.dataset.s }];
      if (b.dataset.g) { cfg.group = b.dataset.g; cfg.collapsed = []; }
      if (b.dataset.h != null) cfg.hidden.push(k);
      save(); G.update();
    });
    Y.pop.open(btn, box);
  }
  thead.addEventListener('pointerdown', e => {
    const h = e.target.closest('[data-rz]'); if (!h) return;
    e.preventDefault(); const k = h.dataset.rz, f = Y.field(k), x0 = e.clientX, w0 = W(f);
    h.setPointerCapture(e.pointerId); grid.classList.add('resizing');
    const mv = ev => { G.cfg.widths[k] = Y.clamp(Math.round(w0 + ev.clientX - x0), 64, 520); applyCols(); Y.tip.show('<b>' + G.cfg.widths[k] + 'px</b><span class="t2">' + esc(f.label) + ' · 松开保存到本视图</span>', { x: ev.clientX, y: ev.clientY }); };
    const up = () => { h.removeEventListener('pointermove', mv); h.removeEventListener('pointerup', up); grid.classList.remove('resizing'); Y.tip.hide(); save(); };
    h.addEventListener('pointermove', mv); h.addEventListener('pointerup', up);
  });
  thead.addEventListener('dblclick', e => { const h = e.target.closest('[data-rz]'); if (!h) return; delete G.cfg.widths[h.dataset.rz]; applyCols(); save(); });
  emptyEl.addEventListener('click', e => { const b = e.target.closest('[data-empty]'); if (!b) return; if (b.dataset.empty === 'clear') { G.cfg.filters = []; G.cfg.q = ''; } else G.cfg.filters.pop(); save(); opt.onExternalCfg && opt.onExternalCfg(); G.update(); });

  /* 悬停摘要：商户格停 450ms */
  Y.hover(tbody, '.td[data-k="merchant"]', el => {
    if (G.editing || grid.classList.contains('resizing')) return null;
    const r = Y.db.get(el.closest('.tr').dataset.id); if (!r) return null;
    const hist = Y.db.all.filter(x => x.merchant === r.merchant && Y.countable(x) && Y.diffDays(x.date, Y.TODAY) < 90);
    const avg = hist.length ? Math.round(hist.reduce((s, x) => s + x.amount, 0) / hist.length) : null;
    const s = Y.ST[r.status];
    return '<div class="row"><b class="fm ell grow" style="font-size:14px">' + esc(r.merchant) + '</b><span class="badge ' + s.badge + '" style="height:20px">' + I(s.icon) + s.label + '</span></div>' +
      '<div class="tnum fs" style="font-size:22px;margin-top:4px' + (r.status === 'excluded' ? ';text-decoration:line-through' : '') + '">' + Y.yuan(r.amount, true) + '</div>' +
      '<div class="xs mf">' + Y.mdz(r.date) + ' ' + esc(r.time) + ' · ' + esc(r.account) + ' · ' + (r.cat ? esc(r.cat) : '未归类') + '</div>' +
      (r.note ? '<div class="sm" style="margin-top:8px">' + esc(r.note) + '</div>' : '') +
      '<div class="xs mf" style="margin-top:8px;padding-top:8px;border-top:1px solid var(--border)">' + (avg != null ? '近 90 天同商户已确认 ' + hist.length + ' 笔，平均 ' + Y.yuan(avg, true) : '近 90 天同商户没有已确认的账') + '</div>' +
      '<div class="xs mf" style="margin-top:4px">' + I('expand', 'i12') + ' 点行尾或按 ⇧↵ 展开全部字段</div>';
  });
  Y.on('change', ({ id }) => G.refreshRow(id));
  G.grid = grid; G.fields = fields; G.applyCols = applyCols; G.compute = compute;
  return G;
};
})();
