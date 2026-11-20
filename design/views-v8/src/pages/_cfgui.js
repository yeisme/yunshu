/* _cfgui.js —— 视图配置面板（筛选 / 分组 / 排序 / 字段 / 着色）。表格页放在 popover 里，视图管理页放在侧栏里，同一份代码。
   每个面板：传入 cfg（就地修改）与 onChange（立即生效 + 持久化由调用方做）。 */
(function () {
'use strict';
const Y = window.Y, I = Y.icon, esc = Y.esc, el = Y.html;
const C = (Y.cfgUI = {});
const fieldOpts = (sel, filterFn) => Y.FIELDS.filter(filterFn || (() => true)).map(f => '<option value="' + f.k + '"' + (f.k === sel ? ' selected' : '') + '>' + esc(f.label) + '</option>').join('');
const optLabel = (k, o) => k === 'status' ? Y.ST[o].label : k === 'source' ? Y.SOURCES[o].name : o === '__none' ? '未归类' : o;
const optList = k => k === 'status' ? Y.field('status').options : k === 'source' ? Object.keys(Y.SOURCES) : k === 'cat' ? ['__none'].concat(Y.CATS) : (Y.field(k).options || []);
C.PRESETS = [
  ['只看待确认', { k: 'status', op: 'in', v: ['pending'] }],
  ['未归类', { k: 'cat', op: 'empty' }],
  ['大额 ≥ ¥500', { k: 'amount', op: 'gte', v: 50000 }],
  ['本月', { k: 'date', op: 'month' }],
  ['带「报销」', { k: 'tags', op: 'any', v: ['报销'] }]
];
const same = (a, b) => a.k === b.k && a.op === b.op && JSON.stringify(a.v) === JSON.stringify(b.v);

C.filterPanel = (cfg, onChange) => {
  const box = el('<div class="cfg"></div>');
  const render = () => {
    const fs = cfg.filters;
    box.innerHTML = '<div class="cfg-h">' + I('filter', 'i14') + '筛选<span class="xs mf">改动立即生效</span>' +
      (fs.length > 1 ? '<span class="seg ml" style="height:26px"><button data-conj="and" class="' + (cfg.conj !== 'or' ? 'on' : '') + '" style="height:22px">全部满足</button><button data-conj="or" class="' + (cfg.conj === 'or' ? 'on' : '') + '" style="height:22px">任一满足</button></span>' : '') + '</div>' +
      '<div class="cfg-presets">' + C.PRESETS.map((p, i) => '<button class="chip out' + (fs.some(f => same(f, p[1])) ? ' on' : '') + '" data-preset="' + i + '">' + esc(p[0]) + '</button>').join('') + '</div>' +
      '<div class="cfg-list">' + (fs.length ? fs.map((f, i) => rowHTML(f, i)).join('') : '<div class="xs mf" style="padding:6px 8px 10px">还没有条件。点上面的快捷条件，或添加一条。</div>') + '</div>' +
      '<div class="row" style="padding:2px 4px 4px"><button class="btn btn-ghost btn-xs" data-add>' + I('plus', 'i12') + '添加条件</button>' + (fs.length ? '<button class="btn btn-ghost btn-xs ml" data-clear>清除全部</button>' : '') + '</div>';
  };
  const rowHTML = (f, i) => {
    const fd = Y.field(f.k), ops = Y.OPS[fd.type] || Y.OPS.text;
    let val = '';
    if (['select', 'status', 'source'].includes(fd.type) && f.op !== 'empty') val = '<div class="cfg-opts">' + optList(f.k).map(o => '<button class="chip out' + ((f.v || []).includes(o) ? ' on' : '') + '" data-opt="' + esc(o) + '">' + esc(optLabel(f.k, o)) + '</button>').join('') + '</div>';
    else if (fd.type === 'multi') val = '<div class="cfg-opts">' + fd.options.map(o => '<button class="chip out' + ((f.v || []).includes(o) ? ' on' : '') + '" data-opt="' + esc(o) + '">' + esc(o) + '</button>').join('') + '</div>';
    else if (fd.type === 'money') val = '<div class="row" style="gap:4px"><span class="mf">¥</span><input class="input" data-val type="text" inputmode="decimal" value="' + (f.v != null ? f.v / 100 : '') + '" style="width:110px"></div>';
    else if (fd.type === 'text' && f.op !== 'empty') val = '<input class="input" data-val value="' + esc(f.v || '') + '" placeholder="输入文字" style="width:150px">';
    return '<div class="cfg-row" data-i="' + i + '"><span class="xs mf cfg-w">' + (i === 0 ? '当' : cfg.conj === 'or' ? '或' : '且') + '</span>' +
      '<select class="input sel" data-fk>' + fieldOpts(f.k, x => Y.OPS[x.type]) + '</select>' +
      '<select class="input sel" data-op>' + ops.map(o => '<option value="' + o[0] + '"' + (o[0] === f.op ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select>' +
      '<button class="btn btn-ghost btn-icon btn-xs ml" data-del aria-label="删除条件">' + I('x', 'i14') + '</button>' + (val ? '<div class="cfg-val">' + val + '</div>' : '') + '</div>';
  };
  const fire = (structural) => { onChange(); if (structural) render(); };
  box.addEventListener('click', e => {
    const t = e.target.closest('button'); if (!t) return;
    const row = t.closest('.cfg-row'), f = row && cfg.filters[+row.dataset.i];
    if (t.dataset.preset != null) { const p = C.PRESETS[+t.dataset.preset][1]; const i = cfg.filters.findIndex(f => same(f, p)); if (i >= 0) cfg.filters.splice(i, 1); else cfg.filters.push(JSON.parse(JSON.stringify(p))); return fire(true); }
    if (t.dataset.add != null) { cfg.filters.push({ k: 'status', op: 'in', v: [] }); return fire(true); }
    if (t.dataset.clear != null) { cfg.filters.length = 0; return fire(true); }
    if (t.dataset.conj) { cfg.conj = t.dataset.conj; return fire(true); }
    if (t.dataset.del != null) { cfg.filters.splice(+row.dataset.i, 1); return fire(true); }
    if (t.dataset.opt != null) { const o = t.dataset.opt; f.v = f.v || []; const j = f.v.indexOf(o); j >= 0 ? f.v.splice(j, 1) : f.v.push(o); t.classList.toggle('on'); return fire(false); }
  });
  box.addEventListener('change', e => {
    const row = e.target.closest('.cfg-row'); if (!row) return; const f = cfg.filters[+row.dataset.i];
    if (e.target.dataset.fk != null) { const fd = Y.field(e.target.value); f.k = fd.k; f.op = (Y.OPS[fd.type] || Y.OPS.text)[0][0]; f.v = fd.type === 'money' ? null : (['select', 'status', 'source', 'multi'].includes(fd.type) ? [] : ''); return fire(true); }
    if (e.target.dataset.op != null) { f.op = e.target.value; return fire(true); }
  });
  box.addEventListener('input', e => {
    if (e.target.dataset.val == null) return; const f = cfg.filters[+e.target.closest('.cfg-row').dataset.i];
    if (Y.field(f.k).type === 'money') { const c = e.target.value.trim() === '' ? null : Y.parseYuan(e.target.value); e.target.classList.toggle('bad', c === null && e.target.value.trim() !== ''); if (c === null && e.target.value.trim() !== '') return; f.v = c; }
    else f.v = e.target.value;
    fire(false);
  });
  render();
  return box;
};

C.groupPanel = (cfg, onChange) => {
  const box = el('<div class="cfg"></div>');
  const render = () => { box.innerHTML = '<div class="cfg-h">' + I('group', 'i14') + '分组<span class="xs mf">每组显示已确认小计</span></div>' + Object.keys(Y.GROUPS).map(k => '<button class="mi" data-g="' + k + '" role="menuitemradio" aria-checked="' + (cfg.group === k) + '"><span class="chk">' + (cfg.group === k ? I('check', 'i14') : '') + '</span>' + esc(Y.GROUPS[k].label) + (k !== 'none' ? '<span class="ml">' + (k === 'week' ? '周一至周日' : '') + '</span>' : '') + '</button>').join(''); };
  box.addEventListener('click', e => { const b = e.target.closest('[data-g]'); if (!b) return; cfg.group = b.dataset.g; cfg.collapsed = []; onChange(); render(); });
  render(); return box;
};

C.sortPanel = (cfg, onChange) => {
  const box = el('<div class="cfg"></div>');
  const render = () => {
    box.innerHTML = '<div class="cfg-h">' + I('sort', 'i14') + '排序<span class="xs mf">拖动调整优先级</span></div>' +
      cfg.sorts.map((s, i) => '<div class="cfg-row sort" draggable="true" data-i="' + i + '"><span class="grip" aria-hidden="true">' + I('grip', 'i14') + '</span><span class="xs mf cfg-w">' + (i ? '再按' : '先按') + '</span><select class="input sel" data-sk>' + fieldOpts(s.k, f => !['attach', 'tags', 'sub'].includes(f.k)) + '</select><span class="seg" style="height:28px"><button data-dir="asc" class="' + (s.dir === 'asc' ? 'on' : '') + '" style="height:24px">' + I('arrow-up', 'i12') + '升序</button><button data-dir="desc" class="' + (s.dir === 'desc' ? 'on' : '') + '" style="height:24px">' + I('arrow-down', 'i12') + '降序</button></span>' + (cfg.sorts.length > 1 ? '<button class="btn btn-ghost btn-icon btn-xs" data-del aria-label="删除">' + I('x', 'i14') + '</button>' : '') + '</div>').join('') +
      (cfg.sorts.length < 3 ? '<div style="padding:2px 4px 4px"><button class="btn btn-ghost btn-xs" data-add>' + I('plus', 'i12') + '添加排序</button></div>' : '');
  };
  box.addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; const row = b.closest('.cfg-row'); if (b.dataset.dir) { cfg.sorts[+row.dataset.i].dir = b.dataset.dir; } else if (b.dataset.del != null) cfg.sorts.splice(+row.dataset.i, 1); else if (b.dataset.add != null) cfg.sorts.push({ k: 'amount', dir: 'desc' }); else return; onChange(); render(); });
  box.addEventListener('change', e => { if (e.target.dataset.sk == null) return; cfg.sorts[+e.target.closest('.cfg-row').dataset.i].k = e.target.value; onChange(); });
  dragList(box, '.cfg-row.sort', (from, to) => { const [m] = cfg.sorts.splice(from, 1); cfg.sorts.splice(to, 0, m); onChange(); render(); });
  render(); return box;
};

C.fieldsPanel = (cfg, onChange) => {
  const box = el('<div class="cfg"></div>');
  const order = () => (cfg.order && cfg.order.length === Y.FIELDS.length ? cfg.order : Y.FIELDS.map(f => f.k));
  const render = () => {
    const hid = new Set(cfg.hidden);
    box.innerHTML = '<div class="cfg-h">' + I('columns', 'i14') + '字段<span class="xs mf">显示 ' + (Y.FIELDS.length - hid.size) + ' / ' + Y.FIELDS.length + ' · 拖动排序</span></div>' +
      order().map((k, i) => { const f = Y.field(k); return '<div class="cfg-row fld" draggable="true" data-i="' + i + '" data-k="' + k + '"><span class="grip" aria-hidden="true">' + I('grip', 'i14') + '</span>' + I(f.icon, 'i14') + '<span class="grow ell' + (hid.has(k) ? ' mf' : '') + '">' + esc(f.label) + '</span><span class="xs mf">' + esc(Y.TYPE_LABEL[f.type]) + '</span>' + (f.primary ? '<span class="mf" data-tip="主字段|商户是每行的标题，不能隐藏">' + I('lock', 'i14') + '</span>' : '<button class="btn btn-ghost btn-icon btn-xs" data-eye aria-label="' + (hid.has(k) ? '显示' : '隐藏') + f.label + '">' + I(hid.has(k) ? 'eye-off' : 'eye', 'i14') + '</button>') + '</div>'; }).join('') +
      '<div class="row" style="padding:4px"><button class="btn btn-ghost btn-xs" data-all>全部显示</button><button class="btn btn-ghost btn-xs" data-min>只留核心 5 列</button></div>';
  };
  box.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.eye != null) { const k = b.closest('.cfg-row').dataset.k; const i = cfg.hidden.indexOf(k); i >= 0 ? cfg.hidden.splice(i, 1) : cfg.hidden.push(k); }
    else if (b.dataset.all != null) cfg.hidden = [];
    else if (b.dataset.min != null) cfg.hidden = Y.FIELDS.map(f => f.k).filter(k => !['date', 'merchant', 'amount', 'cat', 'status'].includes(k));
    else return;
    onChange(); render();
  });
  dragList(box, '.cfg-row.fld', (from, to) => { const o = order().slice(); const [m] = o.splice(from, 1); o.splice(to, 0, m); cfg.order = o; onChange(); render(); });
  render(); return box;
};

C.colorsPanel = (cfg, onChange) => {
  const box = el('<div class="cfg"></div>');
  box.innerHTML = '<div class="cfg-h">' + I('palette', 'i14') + '条件着色<span class="xs mf">只有预设语义规则</span></div>' + Y.COLOR_RULES.map(r => '<label class="cfg-row" style="cursor:pointer"><input type="checkbox" class="sw" data-c="' + r.id + '"' + (cfg.colors[r.id] ? ' checked' : '') + '><span class="grow"><span class="fm" style="font-size:13px">' + esc(r.label) + '</span><br><span class="xs mf">' + esc(r.desc) + '</span></span></label>').join('') + '<div class="xs mf" style="padding:6px 8px 4px;line-height:17px">不开放任意颜色规则：红/绿/琥珀/蓝已经有固定语义，自定义颜色会和它们打架。</div>';
  box.addEventListener('change', e => { if (e.target.dataset.c) { cfg.colors[e.target.dataset.c] = e.target.checked; onChange(); } });
  return box;
};

C.summary = cfg => {
  const p = [];
  const fs = cfg.filters.filter(f => f.on !== false);
  if (fs.length) p.push('筛选 ' + fs.length);
  if (cfg.group && cfg.group !== 'none') p.push('按' + Y.GROUPS[cfg.group].label + '分组');
  if (cfg.sorts.length) p.push(cfg.sorts.map(s => Y.field(s.k).label + (s.dir === 'asc' ? '↑' : '↓')).join(' '));
  if (cfg.hidden.length) p.push('隐藏 ' + cfg.hidden.length + ' 列');
  return p.join(' · ');
};

/* 列表内拖拽排序（HTML5 DnD）：拖动时显示插入线 */
function dragList(box, sel, onMove) {
  let from = -1;
  box.addEventListener('dragstart', e => { const r = e.target.closest(sel); if (!r) return; from = +r.dataset.i; r.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(from)); });
  box.addEventListener('dragover', e => { const r = e.target.closest(sel); if (!r || from < 0) return; e.preventDefault(); box.querySelectorAll(sel).forEach(x => x.classList.remove('drop-before', 'drop-after')); const b = r.getBoundingClientRect(); r.classList.add(e.clientY < b.top + b.height / 2 ? 'drop-before' : 'drop-after'); });
  box.addEventListener('drop', e => { const r = e.target.closest(sel); if (!r || from < 0) return; e.preventDefault(); let to = +r.dataset.i; if (r.classList.contains('drop-after')) to++; if (to > from) to--; const f = from; from = -1; if (to !== f) onMove(f, to); });
  box.addEventListener('dragend', () => { from = -1; box.querySelectorAll(sel).forEach(x => x.classList.remove('dragging', 'drop-before', 'drop-after')); });
}
C.dragList = dragList;
})();
