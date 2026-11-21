/* == 云枢 v10 · 公共界面脚本：格式化、悬停提示、分段控件、图表渲染循环（逐字共用） == */
var U = (function () {
'use strict';
function r1(v) { return Math.round(v * 10) / 10; }
function yuan(f) { if (f == null || isNaN(f)) return '—'; var n = Math.round(f / 100); return (n < 0 ? '−' : '') + '¥' + Math.abs(n).toLocaleString('en-US'); }      /* 规划数字：到元 */
function yuan2(f) { if (f == null) return '—'; return (f < 0 ? '−' : '') + '¥' + (Math.abs(f) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); } /* 账目：到分 */
function wan(f, d) { return (f / 1e6).toFixed(d == null ? 1 : d).replace(/\.0+$/, '') + ' 万'; }
function pct(v, d) { if (v == null || isNaN(v)) return '—'; if (v === Infinity) return '∞'; return (v * 100).toFixed(d == null ? 1 : d) + '%'; }
function ymd(s) { return s ? s : '—'; }
function ymz(s) { return s ? s.slice(0, 4) + ' 年 ' + (+s.slice(5, 7)) + ' 月' : '—'; }
function md(s) { return s.slice(5); }
function days(s) { return Y.dn(s) - Y.dn(Y.AS_OF); }
function span(s) { var d = days(s); if (d < 0) return '已过 ' + (-d) + ' 天'; if (d <= 90) return d + ' 天'; var m = Math.round(d / 30.4375); if (m < 24) return m + ' 个月'; var y = Math.floor(m / 12), mm = m % 12; return y + ' 年' + (mm ? ' ' + mm + ' 个月' : ''); }
function lateTxt(m, short) { if (m === Infinity || m == null) return '达不成'; var a = Math.abs(m); var t = a < 1 ? Math.round(a * 30.4375) + ' 天' : a.toFixed(1) + ' 个月'; return (m > 0 ? '晚 ' : '早 ') + t; }
function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }
function tip(t) { return ' data-tip="' + esc(t) + '"'; }
function ic(id, c) { return '<svg class="ic' + (c ? ' ' + c : '') + '"><use href="#i-' + id + '"/></svg>'; }
function svg(W, H, s) { return '<svg width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">' + s + '</svg>'; }
var TB = { easy: ['badge-positive', 'circle-check'], adjust: ['badge-warning', 'triangle-alert'], unreal: ['badge-destructive', 'octagon-alert'], insufficient: ['badge-dashed', 'circle-help'] };
function tierBadge(t, extra) { var b = TB[t]; return '<span class="badge ' + b[0] + '"' + (extra || '') + '>' + ic(b[1]) + Y.TIER[t] + '</span>'; }
var HT = { g: ['t-pos', '健康'], y: ['t-warn', '注意'], r: ['t-neg', '危险'] };
var HB = { g: 'badge-positive', y: 'badge-warning', r: 'badge-destructive' };
function hBadge(t) { return '<span class="badge ' + HB[t] + '">' + ic(t === 'g' ? 'circle-check' : t === 'y' ? 'triangle-alert' : 'octagon-alert') + HT[t][1] + '</span>'; }
var SRC = { statement: '对账单', nav: '基金净值', amort: '摊销余额', model: '折旧模型', self: '自估', broker: '中介报价', appraisal: '评估报告', plan: '计划值' };
function srcTag(a) { var st = Y.isStale(a), cls = a.src === 'self' ? ' self' : st ? ' stale' : ''; return '<span class="src' + cls + '"' + tip(SRC[a.src] + (a.at ? ' · ' + a.at : '') + '|' + (st ? '已 ' + Y.staleDays(a) + ' 天未更新，超过 ' + a.stale + ' 天视为过期；沿用最后一次的值，不替你补算' : a.src === 'amort' ? '按购入价 ÷ 使用月数直线摊销后的账面余额，不是二手价' : '在有效期内')) + '>' + (st ? ic('clock-alert', 'i12') : '') + SRC[a.src] + (a.at ? ' · ' + md(a.at) : '') + '</span>'; }
var KIND = { one_time: '一次性', financed: '首付 + 贷款', recurring: '周期性' };
var FLEX = { fixed: '死线不能动', soft: '可晚', flexible: '随时都行' };
function flexTxt(g) { return g.flex === 'soft' ? '最多晚 ' + g.maxDelay + ' 个月' : FLEX[g.flex]; }

/* 悬停提示：data-tip="标题|行2|行3" */
var pop = document.createElement('div'); pop.className = 'popover';
function place(x, y) { var r = pop.getBoundingClientRect(); pop.style.left = Math.max(8, Math.min(x + 14, innerWidth - r.width - 8)) + 'px'; pop.style.top = Math.min(y + 16, innerHeight - r.height - 8) + 'px'; }
document.addEventListener('mousemove', function (e) {
  var t = e.target, hit = t.closest && t.closest('[data-tip]');
  if (!hit) { pop.classList.remove('on'); return; }
  pop.innerHTML = hit.dataset.tip.split('|').map(function (l, i) { return i ? l : '<b>' + l + '</b>'; }).join('<br>');
  pop.classList.add('on'); place(e.clientX, e.clientY);
});
/* 分段控件：.seg[data-seg=name] → SEG[name](value) */
var SEG = {}, R = {};
document.addEventListener('click', function (e) {
  var b = e.target.closest && e.target.closest('.seg [data-v]'); if (!b) return; var g = b.closest('.seg');
  g.querySelectorAll('[data-v]').forEach(function (x) { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
  if (SEG[g.dataset.seg]) SEG[g.dataset.seg](b.dataset.v, g);
});
document.addEventListener('click', function (e) { var h = e.target.closest && e.target.closest('[data-href]'); if (h && !e.target.closest('a,button,input')) location.href = h.dataset.href; });
function setSeg(name, v) { var g = document.querySelector('.seg[data-seg="' + name + '"]'); if (!g) return; g.querySelectorAll('[data-v]').forEach(function (x) { x.classList.toggle('on', x.dataset.v === v); }); }
function render() { document.querySelectorAll('[data-chart]').forEach(function (el) { var o = JSON.parse(el.dataset.opt || '{}'); if (R[el.dataset.chart]) R[el.dataset.chart](el, o); }); }
function fill(K) { document.querySelectorAll('[data-k]').forEach(function (el) { var v = K[el.dataset.k]; if (v != null) el.innerHTML = v; }); }
function boot(page) {
  document.body.appendChild(pop);
  try { if (page) page(); render(); } catch (err) { console.error(err); throw err; }
  var w = 0; new ResizeObserver(function () { if (innerWidth !== w) { w = innerWidth; render(); } }).observe(document.body);
  window.__ready = true;
}
/* 进度环：已存（深）+ 已付（浅）；颜色永远中性，判定只看徽章 */
function ring(pr, size) {
  var r = 36, C = 2 * Math.PI * r, a = Math.min(1, pr.saved / pr.need), b = Math.min(1 - a, pr.paid / pr.need);
  return '<div class="ring"' + tip('进度 ' + Math.round(pr.pct * 100) + '%|已存 ' + yuan(pr.saved) + (pr.paid ? ' · 已付 ' + yuan(pr.paid) : '') + '|资金需求 ' + yuan(pr.need)) + '><svg viewBox="0 0 84 84"><circle class="rt" cx="42" cy="42" r="' + r + '"/>' +
    (b > 0 ? '<circle class="rpaid" cx="42" cy="42" r="' + r + '" stroke-dasharray="' + r1((a + b) * C) + ' ' + r1(C) + '"/>' : '') +
    '<circle class="rp" cx="42" cy="42" r="' + r + '" stroke-dasharray="' + r1(a * C) + ' ' + r1(C) + '"/></svg><b>' + Math.round(pr.pct * 100) + '%<small>已完成</small></b></div>';
}
return { r1: r1, yuan: yuan, yuan2: yuan2, wan: wan, pct: pct, ymd: ymd, ymz: ymz, md: md, days: days, span: span, lateTxt: lateTxt, esc: esc, tip: tip, ic: ic, svg: svg,
  tierBadge: tierBadge, hBadge: hBadge, HT: HT, SRC: SRC, srcTag: srcTag, KIND: KIND, flexTxt: flexTxt, SEG: SEG, R: R, setSeg: setSeg, render: render, fill: fill, boot: boot, ring: ring };
})();
