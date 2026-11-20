/* 云枢 v8 kit-data.js —— 演示账本（全部为构造数据，界面上标注）+ 口径 + 字段表 + 视图配置引擎。
   口径（docs/03 §3）：只算已确认；未来日期不进合计；缺数据不补，显示缺口；金额整数分。 */
(function () {
'use strict';
const Y = window.Y;
const R = Y.rng(20261120);
const pick = a => a[Math.floor(R() * a.length)];
const between = (a, b) => a + R() * (b - a);
/* 金额取整到常见的分位：x.00 / x.50 / x.90 / 任意 */
const cents = (lo, hi) => { const v = between(lo, hi); const k = R(); const base = Math.floor(v); const f = k < .45 ? 0 : k < .7 ? 50 : k < .85 ? 90 : Math.floor(R() * 100); return base * 100 + f; };

Y.CATS = ['居住', '餐饮', '交通', '订阅', '云服务', '软件', '购物', '健康', '家庭', '其他']; /* docs/03 §5 固定 10 类，不可自定义 */
Y.ACCOUNTS = ['招商信用卡', '招商储蓄卡', '支付宝', '微信支付', '现金'];
Y.TAGS = ['报销', '出差', '家庭共担', '年度', '可退款', '一次性'];
Y.SOURCES = {
  cmb: { name: '招商银行账单', kind: 'import', last: '11-20 09:12' },
  alipay: { name: '支付宝导出', kind: 'import', last: '11-19 22:40' },
  wechat: { name: '微信账单', kind: 'import', last: '11-18 08:05' },
  manual: { name: '手动记一笔', kind: 'manual', last: '—' }
};
/* 数据缺口：这段时间的来源文件里没有记录 → 不补，界面画缺口 */
Y.GAPS = [{ src: 'alipay', from: '2026-11-07', to: '2026-11-09', why: '支付宝导出文件缺 11-07～11-09 三天' }];
Y.inGap = (d, src) => Y.GAPS.some(g => (!src || g.src === src) && d >= g.from && d <= g.to);
Y.gapOf = d => Y.GAPS.find(g => d >= g.from && d <= g.to) || null;
const srcOf = acct => acct.startsWith('招商') ? 'cmb' : acct === '支付宝' ? 'alipay' : acct === '微信支付' ? 'wechat' : 'manual';

/* 订阅（金额与 v5 演示一致） */
Y.SUBS = [
  { id: 's1', name: 'iCloud+', amount: 2100, cycle: 'month', day: 5, cat: '订阅', acct: '招商信用卡', since: '2025-03-05' },
  { id: 's2', name: '网易云音乐', amount: 1500, cycle: 'month', day: 12, cat: '订阅', acct: '支付宝', since: '2025-08-12' },
  { id: 's3', name: '百度网盘', amount: 3000, cycle: 'month', day: 18, cat: '订阅', acct: '支付宝', since: '2026-01-18' },
  { id: 's4', name: '爱奇艺', amount: 2500, cycle: 'month', day: 22, cat: '订阅', acct: '微信支付', since: '2026-06-22', endAt: '2026-12-21', endNote: '已取消 · 用到 12-21' },
  { id: 's5', name: 'Adobe 摄影计划', amount: 6800, cycle: 'month', day: 9, cat: '软件', acct: '招商信用卡', since: '2025-11-09' },
  { id: 's6', name: 'WPS 会员', amount: 6800, cycle: 'year', day: 15, month: 9, cat: '软件', acct: '支付宝', since: '2025-09-15' },
  { id: 's7', name: '腾讯云 · 轻量服务器', amount: 8800, cycle: 'month', day: 3, cat: '云服务', acct: '招商信用卡', since: '2026-02-03' }
];
Y.subById = id => Y.SUBS.find(s => s.id === id);
Y.CYCLE = { month: '每月', year: '每年' };
/* 摊销 / 分期：一笔钱，作用一段时间 */
Y.PLANS = [
  { id: 'p1', kind: 'amort', name: '车险续保 · 平安', amount: 386000, start: '2026-10-01', months: 12, cat: '交通', rec: '2026-09-26' },
  { id: 'p2', kind: 'amort', name: '年度体检 · 美年', amount: 68000, start: '2026-10-12', months: 12, cat: '健康', rec: '2026-10-12' },
  { id: 'p3', kind: 'amort', name: '雪季卡 · 万龙', amount: 128000, start: '2026-12-01', months: 4, cat: '其他', rec: '2026-11-02' },
  { id: 'p4', kind: 'amort', name: '健身年卡', amount: 240000, start: '2026-07-15', months: 12, cat: '健康', rec: '2026-07-15' },
  { id: 'p5', kind: 'install', name: 'MacBook Air 分期', amount: 999900, start: '2026-06-10', months: 12, cat: '购物', per: 83325 }
];
Y.planById = id => Y.PLANS.find(p => p.id === id);
Y.planEnd = p => Y.addDays(Y.addMonths(p.start, p.months), -1);

const MER = [
  /* 名称, 分类, 元下限, 元上限, 账户, 权重 */
  ['瑞幸咖啡', '餐饮', 9.9, 29, '微信支付', 9], ['楼下面馆', '餐饮', 18, 36, '微信支付', 8], ['麦当劳', '餐饮', 22, 56, '支付宝', 4],
  ['美团外卖', '餐饮', 26, 72, '微信支付', 8], ['盒马鲜生', '餐饮', 48, 218, '支付宝', 4], ['便利蜂', '餐饮', 6, 28, '微信支付', 4],
  ['海底捞', '餐饮', 168, 468, '招商信用卡', 1], ['地铁', '交通', 3, 7, '支付宝', 9], ['滴滴出行', '交通', 13, 68, '支付宝', 5],
  ['中国石化', '交通', 260, 420, '招商信用卡', 1], ['12306 铁路', '交通', 156, 553, '招商信用卡', 1], ['京东', '购物', 39, 899, '招商信用卡', 3],
  ['淘宝', '购物', 19, 329, '支付宝', 3], ['山姆会员店', '购物', 189, 689, '招商信用卡', 1.5], ['优衣库', '购物', 99, 499, '微信支付', .8],
  ['叮当快药', '健康', 19, 96, '支付宝', 1], ['社区医院', '健康', 30, 180, '招商储蓄卡', .6], ['理发', '其他', 45, 88, '现金', .6],
  ['快递', '其他', 12, 30, '微信支付', 1], ['App Store', '软件', 6, 68, '招商信用卡', .8],
  ['扫码付款 · 个体商户', null, 8, 60, '微信支付', 2.2], ['PAYPAL *STEAMGAMES', null, 68, 198, '招商信用卡', .5], ['转账 · 张*', null, 50, 500, '支付宝', .5]
];
const WSUM = MER.reduce((s, m) => s + m[5], 0);
const pickMer = () => { let x = R() * WSUM; for (const m of MER) { x -= m[5]; if (x <= 0) return m; } return MER[0]; };
const NOTES = { '海底捞': '和小林吃饭', '12306 铁路': '杭州出差', '山姆会员店': '家里囤货', '京东': '', '社区医院': '感冒', '盒马鲜生': '周末买菜' };

function build() {
  const out = [];
  const add = r => out.push(Object.assign({ tags: [], attach: 0, note: '', time: '12:00' }, r));
  const START = '2026-09-01', END = '2026-12-31';
  for (let d = START; d <= END; d = Y.addDays(d, 1)) {
    const future = d > Y.TODAY, dom = +d.slice(8), wd = Y.wd(d);
    /* 固定支出 */
    if (dom === 1) add({ date: d, time: '09:00', merchant: '房东王先生', cat: '居住', amount: 420000, account: '招商储蓄卡', note: '房租' });
    if (dom === 10) add({ date: d, time: '08:30', merchant: 'MacBook Air 分期', cat: '购物', amount: 83325, account: '招商信用卡', plan: 'p5', note: '分期 ' + (Y.diffDays('2026-06-10', d) > 0 ? Math.round(Y.diffDays('2026-06-10', d) / 30.4) + 1 : 1) + '/12' });
    if (!future && dom === 16) add({ date: d, time: '10:20', merchant: '国家电网', cat: '家庭', amount: cents(120, 260), account: '支付宝' });
    if (!future && dom === 20) add({ date: d, time: '10:40', merchant: '燃气费', cat: '家庭', amount: cents(38, 96), account: '支付宝' });
    if (!future && dom === 8) add({ date: d, time: '07:10', merchant: '中国移动 · 话费', cat: '家庭', amount: 5800, account: '微信支付' });
    for (const s of Y.SUBS) {
      const hit = s.cycle === 'month' ? dom === s.day : (dom === s.day && +d.slice(5, 7) === s.month);
      if (hit && d >= s.since && (!s.endAt || d <= s.endAt)) add({ date: d, time: '06:00', merchant: s.name, cat: s.cat, amount: s.amount, account: s.acct, sub: s.id });
    }
    for (const p of Y.PLANS) if (p.kind === 'amort' && p.rec === d) add({ date: d, time: '11:00', merchant: p.name, cat: p.cat, amount: p.amount, account: '招商信用卡', plan: p.id, tags: ['年度'], attach: 1 });
    if (future) continue;
    /* 日常消费：周末多一点 */
    const n = Math.floor(between(0, wd >= 5 ? 4.6 : 3.2));
    for (let i = 0; i < n; i++) {
      const m = pickMer();
      const r = { date: d, time: String(8 + Math.floor(R() * 14)).padStart(2, '0') + ':' + String(Math.floor(R() * 60)).padStart(2, '0'), merchant: m[0], cat: m[1], amount: cents(m[2], m[3]), account: m[4], note: NOTES[m[0]] || '' };
      if (m[0] === '12306 铁路' || (m[0] === '海底捞' && R() < .5)) { r.tags = ['出差', '报销']; r.attach = 1 + (R() < .4 ? 1 : 0); }
      if (m[0] === '山姆会员店') r.tags = ['家庭共担'];
      if (m[0] === '京东' && R() < .3) r.tags = ['可退款'];
      if (srcOf(r.account) === 'alipay' && Y.inGap(d, 'alipay')) continue; /* 缺口：这几天支付宝的账根本没进来 */
      add(r);
    }
  }
  out.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  /* 疑似重复导入：保留但不计入 */
  const dupSrc = out.filter(r => r.merchant === '京东' && r.date < '2026-11-01').slice(0, 2);
  dupSrc.forEach(r => out.push(Object.assign({}, r, { time: r.time.slice(0, 3) + String((+r.time.slice(3) + 1) % 60).padStart(2, '0'), dup: true, tags: [], note: '与同日同额记录重复，疑似重复导入' })));
  out.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  out.forEach((r, i) => {
    r.id = 'R' + String(1001 + i);
    r.source = srcOf(r.account);
    const age = Y.diffDays(r.date, Y.TODAY);
    if (r.date > Y.TODAY) r.status = 'planned';
    else if (r.dup) r.status = 'excluded';
    else if (r.source === 'manual') r.status = 'confirmed';
    else if (r.cat == null) r.status = R() < .75 ? 'pending' : 'confirmed';
    else if (age <= 9) r.status = R() < .32 ? 'pending' : 'confirmed';
    else r.status = R() < .03 ? 'pending' : 'confirmed';
    if (!r.attach && R() < .05) r.attach = 1;
  });
  return out;
}

/* ---------------- 数据库：内存 + 本机补丁（同一批数据跨页面一致；?reset 清空） */
const base = build();
const patches = Y.store.get('patches', {});
base.forEach(r => { if (patches[r.id]) Object.assign(r, patches[r.id]); });
Y.store.get('added', []).forEach(r => base.push(r)); /* 「记一笔」新增的手动账 */
Y.db = {
  all: base,
  get: id => base.find(r => r.id === id),
  update(id, patch) {
    const r = Y.db.get(id); if (!r) return;
    const before = {}; Object.keys(patch).forEach(k => (before[k] = Array.isArray(r[k]) ? r[k].slice() : r[k]));
    Object.assign(r, patch);
    const p = Y.store.get('patches', {}); p[id] = Object.assign(p[id] || {}, patch); Y.store.set('patches', p);
    Y.emit('change', { id, patch, before });
    return before;
  },
  add(r) { r.id = 'M' + String(Date.now()).slice(-6); r.source = 'manual'; r.status = r.date > Y.TODAY ? 'planned' : 'confirmed'; r.tags = r.tags || []; r.attach = 0; r.time = r.time || '12:00'; base.push(r); Y.store.set('added', Y.store.get('added', []).concat([r])); Y.emit('added', r); return r; },
  remove(id) { const i = base.findIndex(r => r.id === id); if (i >= 0) base.splice(i, 1); Y.store.set('added', Y.store.get('added', []).filter(r => r.id !== id)); Y.emit('removed', id); },
  reset() { Y.store.del('patches'); Y.store.del('added'); location.reload(); }
};

/* ---------------- 口径：唯一算法（docs/03 第 5 条：一个指标只有一个算法） */
Y.ST = {
  confirmed: { label: '已确认', icon: 'circle-check', tone: 'positive', badge: 'badge-positive' },
  pending: { label: '待确认', icon: 'circle-help', tone: 'warning', badge: 'badge-warning' },
  planned: { label: '未到', icon: 'clock', tone: 'info', badge: 'badge-info' },
  excluded: { label: '不计入', icon: 'ban', tone: 'neutral', badge: 'badge-dashed' }
};
Y.countable = r => r.status === 'confirmed' && r.date <= Y.TODAY;
Y.tally = list => {
  const t = { all: { n: list.length, sum: 0 } };
  for (const k in Y.ST) t[k] = { n: 0, sum: 0 };
  for (const r of list) { t[r.status].n++; t[r.status].sum += r.amount; }
  t.counted = t.confirmed.sum; /* 只算已确认 */
  return t;
};
Y.canConfirm = r => r.date <= Y.TODAY ? null : '未来日期的账不能确认——到 ' + Y.mdz(r.date) + ' 扣款后才会进合计';
Y.lockOf = (r, k) => {
  if (r.source !== 'manual' && (k === 'amount' || k === 'date' || k === 'merchant')) return '导入的账以「' + Y.SOURCES[r.source].name + '」原始行为准，金额/日期/商户不可改；有出入请记一笔调整';
  if (r.status === 'planned' && k === 'amount') return '未到的账是按订阅/分期推算的，金额不可改';
  return null;
};
/* 公式与引用（只读） */
Y.dailyCost = r => {
  if (r.plan) { const p = Y.planById(r.plan); const days = Y.diffDays(p.start, Y.addMonths(p.start, p.months)); return p.kind === 'install' ? Math.round(p.amount / days) : Math.round(r.amount / days); }
  if (r.sub) { const s = Y.subById(r.sub); return Math.round(s.amount / (s.cycle === 'year' ? 365 : Y.monthDays(Y.ym(r.date)))); }
  return null;
};
Y.amortProgress = r => {
  if (!r.plan) return null;
  const p = Y.planById(r.plan); const total = Y.diffDays(p.start, Y.addMonths(p.start, p.months));
  return Y.clamp(Y.diffDays(p.start, Y.TODAY) / total, 0, 1);
};

/* ---------------- 字段表：类型决定图标、编辑器、筛选运算符 */
Y.FIELDS = [
  { k: 'date', label: '日期', type: 'date', icon: 'calendar', w: 92 },
  { k: 'merchant', label: '商户', type: 'text', icon: 'type', w: 196, primary: true },
  { k: 'amount', label: '金额', type: 'money', icon: 'hash', w: 144, right: true },
  { k: 'cat', label: '分类', type: 'select', icon: 'circle-chevron-down', w: 104, options: Y.CATS, empty: '未归类' },
  { k: 'status', label: '状态', type: 'status', icon: 'circle-check', w: 100, options: ['confirmed', 'pending', 'excluded', 'planned'] },
  { k: 'account', label: '账户', type: 'select', icon: 'wallet', w: 108, options: Y.ACCOUNTS },
  { k: 'tags', label: '标签', type: 'multi', icon: 'list-checks', w: 150, options: Y.TAGS },
  { k: 'attach', label: '附件', type: 'attach', icon: 'paperclip', w: 72 },
  { k: 'sub', label: '关联订阅', type: 'link', icon: 'link', w: 136 },
  { k: 'cycle', label: '订阅周期', type: 'lookup', icon: 'arrow-up-right', w: 120, ro: '引用字段：从「关联订阅」带出，改订阅本身才会变' },
  { k: 'daily', label: '日均成本', type: 'formula', icon: 'sigma', w: 128, right: true, ro: '公式：金额 ÷ 作用天数（订阅按周期、摊销按月数）' },
  { k: 'amort', label: '摊销进度', type: 'progress', icon: 'gauge', w: 150, ro: '进度：已过天数 ÷ 摊销总天数，随日期自动走' },
  { k: 'source', label: '来源', type: 'source', icon: 'file-text', w: 120, ro: '来源由导入决定' },
  { k: 'note', label: '备注', type: 'text', icon: 'pencil', w: 200 }
];
Y.field = k => Y.FIELDS.find(f => f.k === k);
Y.TYPE_LABEL = { date: '日期', text: '文本', money: '金额', select: '单选', status: '单选 · 状态', multi: '多选', attach: '附件', link: '关联', lookup: '查找引用', formula: '公式', progress: '进度', source: '单选 · 来源' };
Y.val = (r, k) => {
  if (k === 'cycle') return r.sub ? Y.CYCLE[Y.subById(r.sub).cycle] : null;
  if (k === 'daily') return Y.dailyCost(r);
  if (k === 'amort') return Y.amortProgress(r);
  return r[k];
};
/* 文本化（排序、搜索、导出共用） */
Y.text = (r, k) => {
  const v = Y.val(r, k);
  if (k === 'amount' || k === 'daily') return v == null ? '' : Y.yuan(v);
  if (k === 'status') return Y.ST[v].label;
  if (k === 'source') return Y.SOURCES[v].name;
  if (k === 'sub') return v ? Y.subById(v).name : (r.plan ? Y.planById(r.plan).name : '');
  if (k === 'tags') return v.join(' ');
  if (k === 'amort') return v == null ? '' : Math.round(v * 100) + '%';
  if (k === 'cat') return v || '未归类';
  return v == null ? '' : String(v);
};

/* ---------------- 视图配置：筛选 / 分组 / 排序 / 字段 / 列宽 / 着色，每个视图各自记住 */
Y.OPS = {
  text: [['has', '包含'], ['nhas', '不包含'], ['empty', '为空']],
  money: [['gte', '≥'], ['lte', '≤']],
  select: [['in', '是'], ['nin', '不是'], ['empty', '为空']],
  status: [['in', '是'], ['nin', '不是']],
  source: [['in', '是'], ['nin', '不是']],
  multi: [['any', '包含任一'], ['none', '不含']],
  date: [['month', '本月'], ['last7', '最近 7 天'], ['past', '今天及以前'], ['future', '未来']]
};
Y.match = (r, f) => {
  const fd = Y.field(f.k); const v = Y.val(r, f.k);
  switch (f.op) {
    case 'has': return Y.text(r, f.k).toLowerCase().includes(String(f.v || '').toLowerCase());
    case 'nhas': return !Y.text(r, f.k).toLowerCase().includes(String(f.v || '').toLowerCase());
    case 'empty': return v == null || v === '' || (Array.isArray(v) && !v.length);
    case 'gte': return f.v == null || v >= f.v;
    case 'lte': return f.v == null || v <= f.v;
    case 'in': return !f.v || !f.v.length || f.v.includes(v == null ? '__none' : v);
    case 'nin': return !f.v || !f.v.includes(v == null ? '__none' : v);
    case 'any': return !f.v || !f.v.length || f.v.some(t => v.includes(t));
    case 'none': return !f.v || !f.v.some(t => v.includes(t));
    case 'month': return Y.ym(r.date) === Y.ym(Y.TODAY);
    case 'last7': return r.date <= Y.TODAY && Y.diffDays(r.date, Y.TODAY) < 7;
    case 'past': return r.date <= Y.TODAY;
    case 'future': return r.date > Y.TODAY;
  }
  return fd ? true : true;
};
Y.applyView = (list, cfg) => {
  let out = list;
  const fs = (cfg.filters || []).filter(f => f.on !== false);
  if (fs.length) out = out.filter(r => cfg.conj === 'or' ? fs.some(f => Y.match(r, f)) : fs.every(f => Y.match(r, f)));
  if (cfg.q) { const q = cfg.q.toLowerCase(); out = out.filter(r => (r.merchant + ' ' + r.note + ' ' + (r.cat || '未归类') + ' ' + Y.yuan(r.amount)).toLowerCase().includes(q)); }
  const sorts = cfg.sorts && cfg.sorts.length ? cfg.sorts : [{ k: 'date', dir: 'desc' }];
  out = out.slice().sort((a, b) => {
    for (const s of sorts) {
      const va = Y.val(a, s.k), vb = Y.val(b, s.k);
      let c = 0;
      if (typeof va === 'number' || typeof vb === 'number') c = (va == null ? -Infinity : va) - (vb == null ? -Infinity : vb);
      else c = Y.text(a, s.k).localeCompare(Y.text(b, s.k), 'zh-CN');
      if (s.k === 'date' && c === 0) c = a.time.localeCompare(b.time);
      if (c) return s.dir === 'desc' ? -c : c;
    }
    return 0;
  });
  return out;
};
Y.GROUPS = {
  none: { label: '不分组' },
  status: { label: '状态', key: r => r.status, name: k => Y.ST[k].label, order: ['pending', 'confirmed', 'planned', 'excluded'] },
  cat: { label: '分类', key: r => r.cat || '__none', name: k => k === '__none' ? '未归类' : k, order: ['__none'].concat(Y.CATS) },
  week: { label: '周', key: r => r.date > Y.TODAY ? '__future' : Y.weekStart(r.date), name: k => k === '__future' ? '未到 · 未来日期（不计入合计）' : Y.md(k) + ' 周' + (k === Y.weekStart(Y.TODAY) ? ' · 本周 · 进行中' : ''), order: null },
  account: { label: '账户', key: r => r.account, name: k => k, order: Y.ACCOUNTS },
  source: { label: '来源', key: r => r.source, name: k => Y.SOURCES[k].name, order: Object.keys(Y.SOURCES) }
};
Y.groupList = (list, g, dir) => {
  const G = Y.GROUPS[g]; if (!G || !G.key) return [{ key: '__all', name: '', items: list }];
  const map = new Map();
  list.forEach(r => { const k = G.key(r); if (!map.has(k)) map.set(k, []); map.get(k).push(r); });
  let keys = Array.from(map.keys());
  if (G.order) keys.sort((a, b) => G.order.indexOf(a) - G.order.indexOf(b));
  else keys.sort((a, b) => dir === 'asc' ? a.localeCompare(b) : b.localeCompare(a));
  return keys.map(k => ({ key: k, name: G.name(k), items: map.get(k) }));
};
/* 条件着色：只开放预设的语义规则，不开放任意颜色（会和语义色打架） */
Y.COLOR_RULES = [
  { id: 'pending', label: '待确认的行', desc: '左侧琥珀标记 + 状态徽章', test: r => r.status === 'pending' },
  { id: 'planned', label: '未到的行', desc: '整行降为辅助色，金额加「不计入」', test: r => r.status === 'planned' },
  { id: 'uncat', label: '未归类', desc: '分类格显示琥珀「未归类」', test: r => !r.cat },
  { id: 'big', label: '大额 ≥ ¥500', desc: '金额格加灰底，只用明度不用色相', test: r => r.amount >= 50000 }
];
const DEF = { filters: [], conj: 'and', sorts: [{ k: 'date', dir: 'desc' }], group: 'none', hidden: [], widths: {}, order: null, colors: { pending: true, planned: true, uncat: true, big: true }, density: 'normal', collapsed: [] };
Y.views = {
  defaults: id => JSON.parse(JSON.stringify(Object.assign({}, DEF, (Y.VIEW_DEFAULTS || {})[id] || {}))),
  load(id) { const d = Y.views.defaults(id); const s = Y.store.get('view.' + id, null); return s ? Object.assign(d, s) : d; },
  save(id, cfg) { Y.store.set('view.' + id, cfg); Y.emit('viewsaved', id); },
  reset(id) { Y.store.del('view.' + id); },
  dirty(id) { const s = Y.store.get('view.' + id, null); if (!s) return false; return JSON.stringify(Object.assign(Y.views.defaults(id), s)) !== JSON.stringify(Y.views.defaults(id)); }
};
Y.VIEW_DEFAULTS = {
  table: { group: 'week', hidden: ['cycle', 'source', 'note'], collapsed: ['__future'] },
  board: { group: 'status', filters: [{ k: 'date', op: 'past', on: true }] },
  calendar: {},
  gantt: {},
  pending: { filters: [{ k: 'status', op: 'in', v: ['pending'] }], sorts: [{ k: 'amount', dir: 'desc' }] },
  big: { filters: [{ k: 'amount', op: 'gte', v: 50000 }], sorts: [{ k: 'amount', dir: 'desc' }], group: 'cat' }
};
})();
