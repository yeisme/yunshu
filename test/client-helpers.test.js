import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
function loadClient(fetch = async () => { throw new Error('offline'); }) {
  let definition;
  const React = { createElement: (type, props, ...children) => ({ type, props: props || {}, children }), useCallback: (fn) => fn, useEffect: () => {}, useRef: () => ({ current: null }), useState: (value) => [typeof value === 'function' ? value() : value, () => {}] };
  vm.runInNewContext(source, { window: { __ModuleLoader__: { load(value) { definition = value; } } }, fetch, console }, { filename: 'client.js' });
  return definition.factory(() => React);
}
const client = loadClient();
const brief = (amount, extra = {}) => ({ numbers: { spendMonthlyConfirmed: amount, pendingConfirmCount: 0 }, sections: { freshness: [{ connector: 'csv_import', state: 'ok' }], pending: [], risk: [], today: [], proposals: [] }, coverage: { complete: true }, degraded: [], dataAsOf: '2026-11-19T04:00:00Z', ...extra });
function text(node) {
  if (node == null || node === false) return '';
  if (Array.isArray(node)) return node.map(text).join('');
  if (typeof node !== 'object') return String(node);
  if (typeof node.type === 'function') return text(node.type(node.props));
  return node.children.map(text).join('');
}

test('yuan converts integer cents: negative, zero, null and invalid values', () => {
  assert.equal(client.yuan(119750), '¥1,197.50');
  assert.equal(client.yuan(-3250), '−¥32.50');
  assert.equal(client.yuan(0), '¥0.00');
  for (const value of [null, undefined, NaN, Infinity, '100']) assert.equal(client.yuan(value), null);
});
test('full previous month is not mislabeled as comparable month-to-date', () => {
  assert.equal(client.comparisonText({ spendMonthlyConfirmed: 119750, spendMonthlyPrev: null }), '暂无对比');
  assert.equal(client.comparisonText({ spendMonthlyConfirmed: 119750, spendMonthlyPrev: 104510, spendMonthlyDeltaPct: 14.58 }), '暂无对比');
});
test('empty, confirmed zero, degraded, network failure and permission are distinct', () => {
  assert.equal(client.emptyKind({ ok: true, brief: brief(0, { sections: {}, coverage: { complete: true } }) }), 'no_data');
  assert.equal(client.emptyKind({ ok: true, brief: brief(0) }), 'zero');
  assert.equal(client.emptyKind({ ok: true, brief: brief(null, { degraded: [{ connector: 'imap' }] }) }), 'stale');
  assert.equal(client.emptyKind({ ok: false }), 'sync_failed');
  assert.equal(client.emptyKind({ ok: false, status: 401 }), 'permission');
  assert.notEqual(client.EMPTY.no_data.action, client.EMPTY.zero.action);
  assert.notEqual(client.EMPTY.stale.action, client.EMPTY.sync_failed.action);
});
test('amounts use tabular numbers; primary is larger than transaction', () => {
  // 不锁具体像素值与对齐方式——那些是实现细节，一改样式就误报（本文件因此红过一次）。
  // 只锁语义：主金额字号 > 交易金额字号、用等宽数字、选择器都带 html 前缀。
  // 兼容两种写法：`font-size:15px` 与简写 `font:600 15px ...`
  // 用纯字符串切片而不是正则——正则里的转义在模板字符串里嵌套两层极易出错（这里已经错过一次）。
  const px = (sel) => {
    const at = String(client.CSS || '').indexOf(sel + ' {');
    if (at < 0) return null;
    const block = String(client.CSS).slice(at, String(client.CSS).indexOf('}', at));
    const m = block.match(/font-size:\s*(\d+)px/) || block.match(/font:\s*\d+\s+(\d+)px/);
    return m ? Number(m[1]) : null;
  };
  const primary = px('ysn-amount');
  const tx = px('ysn-money');
  assert.ok(primary !== null, '必须定义 .ysn-amount 字号');
  assert.ok(tx !== null, '必须定义 .ysn-money 字号');
  assert.ok(primary > tx, `主金额(${primary}px)必须大于交易金额(${tx}px)`);
  assert.match(client.CSS, /font-variant-numeric:tabular-nums/);
  assert.match(client.CSS, /ysn-nav/);
  // 先剥掉 /* */ 注释——注释块会被 [^{}]+ 当成选择器，误报「不以 html 开头」（本文件因此红过一次）
  const cssNoComments = String(client.CSS).replace(/\/\*[\s\S]*?\*\//g, '');
  for (const selector of cssNoComments.matchAll(/([^{}]+)\{/g)) {
    const rule = selector[1].trim();
    if (!rule.startsWith('@')) for (const part of rule.split(',')) assert.ok(part.trim().startsWith('html '), part);
  }
});
test('hub input paths converge at center; output square and four linear subicons', () => {
  assert.equal(client.HUB_PATH, 'M3 4h1.5L8 8M3 12h1.5L8 8M8 8h4.5');
  assert.deepEqual(Object.keys(client.ICON_PATHS), ['today', 'ledger', 'atlas', 'wiring']);
  assert.match(source, /strokeWidth: 1\.5/);
  assert.match(source, /viewBox: '0 0 16 16'/);
  assert.doesNotMatch(source, /1\.6 14\.4 8 8|cdn\.|unpkg|jsdelivr|from .https?:\/\//);
});
test('real brief wrapper is unwrapped without inventing transaction fields', async () => {
  const response = brief(119750);
  const replay = loadClient(async (url) => {
    assert.equal(url, '/plugin/yunshu/brief');
    return { ok: true, status: 200, json: async () => ({ ok: true, data: { brief: response } }) };
  });
  const state = await replay.fetchBrief();
  assert.equal(state.brief.numbers.spendMonthlyConfirmed, 119750);
  assert.equal(state.brief.dataAsOf, response.dataAsOf);
});
test('scheduled candidates never appear as recently booked transactions', () => {
  const output = text(client.Recent({ state: { brief: brief(100, { sections: { today: [{ title: 'not a booked charge', amount_minor: 99999 }] } }) }, act() {} }));
  assert.doesNotMatch(output, /not a booked charge|999\.99/);
  assert.match(output, /逐笔流水|inbox/);   // 文案可改，但必须说明「没有流水」并给出下一步
});
// 行形状照抄 lib/brief.js compileRecent 的契约（见 test/brief-recent.test.js）
const recentRow = (extra = {}) => ({ ref: 'evt_1', occurredAt: '2026-11-01T03:12:44+08:00', merchant: '腾讯云', label: null, amountMinor: 108800, currency: 'CNY', direction: 'out', status: 'confirmed', confidence: 'verified', category: null, ...extra });
test('recent rows show merchant, Beijing MM-DD and direction-signed yuan', () => {
  const rows = client.recentRows(brief(108800, { sections: { recent: [
    recentRow(),
    // 退款：契约里是负分 + direction in——正负号只听 direction；UTC 10-31 19:12 是北京 11-01
    recentRow({ ref: 'evt_2', occurredAt: '2026-10-31T19:12:44Z', merchant: '  ', label: 'Annual', amountMinor: -129, direction: 'in', category: 'refund' }),
    recentRow({ ref: 'evt_3', amountMinor: 1299, currency: 'USD' }),   // 外币不能被印成 ¥
    recentRow({ ref: 'evt_4', amountMinor: 7, direction: 'in' }),       // 契约原样：显式 IN + 正分，符号不能从分的正负推
  ] } }));
  assert.deepEqual(rows.map(({ amount }) => amount), ['−¥1,088.00', '+¥1.29', '−USD 12.99', '+¥0.07']);
  assert.deepEqual(rows.map(({ merchant }) => merchant), ['腾讯云', '未知商户', '腾讯云', '腾讯云']);
  assert.deepEqual(rows.map(({ meta }) => meta), ['11-01', '11-01 · Annual · refund', '11-01', '11-01']);
  const output = text(client.Recent({ state: { ok: true, brief: brief(108800, { sections: { recent: [recentRow()] } }) }, act() {} }));
  assert.match(output, /腾讯云11-01−¥1,088\.00/);   // 商户 → 日期 → 金额
  assert.doesNotMatch(output, /逐笔流水/);           // 有数据就不能再印空态
});
test('recent never renders null or empty shells, and a failed query is not shown as no transactions', () => {
  // 无日期、label null、category 空串：一个可选字段都没有，meta 必须是 null 而不是 '' 或 ' · '
  const bare = recentRow({ occurredAt: null, category: '' });
  const state = { ok: true, brief: brief(108800, { sections: { recent: [bare, recentRow({ ref: 'evt_x', status: 'disputed' })] } }) };
  const rows = client.recentRows(state.brief);
  assert.equal(rows.length, 1, '非 confirmed 不进最近入账');
  assert.equal(rows[0].meta, null);
  const tree = client.Recent({ state, act() {} });
  const metas = [];
  (function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    if (typeof node.type === 'function') return walk(node.type(node.props));
    if (node.props.className === 'ysn-meta') metas.push(text(node));
    node.children.forEach(walk);
  })(tree);
  assert.ok(metas.every((value) => value.trim()), '不能渲染空的 ysn-meta 壳');
  assert.doesNotMatch(text(tree), /null|undefined|[(（]\s*[)）]/);
  // 查询失败(recent:null)与从未加载成功(brief:null)都是「未知」，不能说成「还没有流水」
  for (const failed of [{ ok: true, brief: brief(108800, { sections: { recent: null } }) }, { ok: false, status: 0, brief: null }]) {
    const output = text(client.Recent({ state: failed, act() {} }));
    assert.match(output, new RegExp(client.EMPTY.sync_failed.title));
    assert.doesNotMatch(output, /逐笔流水/);
  }
  assert.match(text(client.Recent({ state: { ok: true, brief: brief(0, { sections: { recent: [] } }) }, act() {} })), /逐笔流水/);
});
test('unknown zero stays a dash, pending cents never enter confirmed amount', () => {
  const state = { ok: true, brief: brief(0, { sections: {} }) };
  assert.match(text(client.Spending({ state })), /—/);
  const confirmed = text(client.Spending({ state: { ok: true, brief: brief(119750, { numbers: { spendMonthlyConfirmed: 119750, pendingConfirmCount: 2, upcoming45dMinor: 999999 } }) } }));
  assert.match(confirmed, /¥1,197\.50/);
  assert.match(confirmed, /待确认2 笔 · 未并入总额/);
  assert.doesNotMatch(confirmed, /9,999\.99/);
});
test('action button opens evidence rather than a no-op or unregistered route', () => {
  let inspected;
  const item = { ref: 'cfl_test', ask: '核对同笔扣款' };
  const tree = client.ActionBlock({ state: { ok: true, brief: brief(100, { sections: { pending: [item] } }) }, act() {}, inspect: (value) => { inspected = value; } });
  const button = tree.children.find((node) => node?.type === 'button');
  button.props.onClick();
  assert.equal(inspected.ref, 'cfl_test');
});
test('freshness shows Beijing clock and explicit elapsed time', () => {
  const result = client.freshness(brief(100), Date.parse('2026-11-19T12:00:00Z'));
  assert.equal(result.stale, true);
  assert.equal(result.text, '截至 12:00 · 8 小时前');
});

// —— v2 双列（design/PLAN-v2.md §1–§4）：锁结构语义——容器查询分档、两列 minmax 比例、主数逐档递减、空态三分——不锁其余像素
const cssOf = () => String(client.CSS).replace(/\/\*[\s\S]*?\*\//g, '');
function containerBlock(query) {
  const css = cssOf();
  const at = css.indexOf(`@container ysn (${query})`);
  if (at < 0) return '';
  let depth = 0;
  for (let i = css.indexOf('{', at); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}' && (depth -= 1) === 0) return css.slice(at, i + 1);
  }
  return '';
}
const amountPx = (css) => Number((/html \.ysn-amount \{[^}]*?font-size:\s*(\d+)px/.exec(css) || [])[1]);
test('v2 layout is container-query driven: ≥900 two minmax columns at 1.55:1, one DOM reflows below', () => {
  const css = cssOf();
  const wide = containerBlock('min-width:900px');
  const mid = containerBlock('min-width:600px');
  assert.match(css, /container-type:\s*inline-size/);
  assert.doesNotMatch(css, /@media[^{]*(min|max)-width/, '分档看组件自身宽度，不看视口');
  assert.match(wide, /grid-template-columns:\s*minmax\(0,\s*1\.55fr\)\s+minmax\(0,\s*1fr\)/);   // 936 = 549 + 32 + 355
  assert.match(wide, /column-gap:\s*32px/);
  assert.match(wide, /88px minmax\(0,\s*1fr\) 128px 130px/);                                    // 账本：日期 / 商户弹性 / 凭据 / 金额
  assert.match(mid, /"act act"\s*"spend spend"\s*"alerts recent"\s*"sources sources"/);         // 600–899：两段，来源横跨
  const pad = (text) => Number((/html \.ysn-pad \{\s*padding-inline:\s*(\d+)px/.exec(text) || [])[1]);
  assert.deepEqual([pad(css), pad(mid), pad(wide)], [16, 24, 32]);
  // 同一份 DOM：左列 行动、金额 | 右列 注意、最近、来源——<600 单列就按这个顺序读
  const tree = client.Today({ state: { ok: true, brief: brief(119750) }, act() {}, inspect() {} });
  assert.deepEqual(tree.children.flatMap((col) => col.children.map((slot) => slot.props.className)), ['ysn-slot-act', 'ysn-slot-spend', 'ysn-slot-alerts', 'ysn-slot-recent', 'ysn-slot-sources']);
});
test('main amount steps down with container width (wide > mid > narrow ≤ 40px) and stays one tabular line', () => {
  const [narrow, mid, wide] = [amountPx(cssOf()), amountPx(containerBlock('min-width:600px')), amountPx(containerBlock('min-width:900px'))];
  assert.ok(wide > mid && mid > narrow && narrow <= 40, `主数应逐档递减：${wide} / ${mid} / ${narrow}`);
  assert.match(containerBlock('max-width:399px'), /\.ysn-amount \{[^}]*cqi/);   // 399 以下按可用行长封顶
  const rule = /html \.ysn-amount \{([^}]*)\}/.exec(cssOf())[1];
  assert.match(rule, /white-space:\s*nowrap/);
  assert.match(rule, /tabular-nums/);
  assert.match(text(client.Spending({ state: { ok: true, brief: brief(123456789) } })), /¥1,234,567\.89/);   // 百万级：元符号缩小但读数完整
});
test('today keeps null / [] / 0 distinct, and an unrecorded prior month is not a comparison', () => {
  const today = (b) => text(client.Today({ state: { ok: true, brief: b }, act() {}, inspect() {} }));
  const withRecent = (recent, amount = 119750, extra = {}) => brief(amount, { sections: { ...brief(0).sections, recent }, ...extra });
  const failed = today(withRecent(null));
  assert.match(failed, new RegExp(client.EMPTY.sync_failed.title));   // null：查询失败，不是「没有流水」
  assert.doesNotMatch(failed, /逐笔流水/);
  assert.match(today(withRecent([])), /逐笔流水/);                     // []：确实没有
  assert.match(today(withRecent([], 0)), /¥0\.00/);                   // 0：来源完整才是真 0
  assert.doesNotMatch(today(withRecent([], 0, { coverage: { complete: false } })), /¥0\.00/);
  // 同期：上月同期 0 = 库里没有上月记录、null = 降级，都不可比——不写「持平」也不写「多 ¥」
  for (const prev of [0, null]) assert.equal(client.comparisonText({ spendMonthToDate: 119750, spendPrevMonthToDate: prev }), '暂无对比');
  assert.equal(client.comparisonText({ spendMonthToDate: 119750, spendPrevMonthToDate: 104510 }), '比上月同期多 ¥152.40（+14.6%）');
  const numbers = { spendMonthlyConfirmed: 119750, pendingConfirmCount: 0, spendMonthToDate: 119750, spendPrevMonthToDate: 0 };
  assert.match(today(withRecent([], 119750, { numbers })), /月同期¥1,197\.50\d+ 月同期—/);   // 上月同期不可比那一行是「—」，不画柱
});
