/* == 云枢 v10 · 规划引擎（下）：公式 ==================================================== */

/* -- 估值：设备 = 摊销余额（按月直线、余数落在最后一期；不是二手价） -- */
function monthsSince(a, b) {
  var k = (+b.slice(0, 4) - +a.slice(0, 4)) * 12 + (+b.slice(5, 7) - +a.slice(5, 7));
  if (+b.slice(8, 10) < +a.slice(8, 10)) k--; return Math.max(0, k);
}
function val(a, at) {
  at = at || AS_OF;
  if (a.src === 'amort') { if (dn(at) < dn(a.bought)) return 0; var k = Math.min(a.life, monthsSince(a.bought, at)), q = Math.floor(a.price / a.life); return k >= a.life ? 0 : a.price - q * k; }
  return a.mv;
}
function staleDays(a) { return a.at ? T0 - dn(a.at) : null; }
function isStale(a) { return a.stale != null && !!a.at && staleDays(a) > a.stale; }

/* -- G7 月供（等额本息）、剩余本金、总利息；G8 分期实际年化（IRR） -- */
function pmt(P, ra, n) { var i = ra / 12; if (!i) return Math.ceil(P / n); return Math.round(P * i / (1 - Math.pow(1 + i, -n))); }
function loanBal(P, ra, n, k) { if (k >= n) return 0; var i = ra / 12, m = pmt(P, ra, n); if (!i) return Math.max(0, P - m * k); var f = Math.pow(1 + i, k); return Math.max(0, Math.round(P * f - m * (f - 1) / i)); }
function interest(P, ra, n) { return pmt(P, ra, n) * n - P; }
function epPmt1(P, ra, n) { return Math.round(P / n + P * ra / 12); } /* 等额本金首月 */
function instApr(fee, n) { var pay = 1 / n + fee, lo = 1e-9, hi = 1; for (var k = 0; k < 100; k++) { var i = (lo + hi) / 2, pv = pay * (1 - Math.pow(1 + i, -n)) / i; if (pv > 1) lo = i; else hi = i; } return (lo + hi) / 2 * 12; }
function paidCount(first, n, at) { var k = 0, s = first; while (k < n && dn(s) <= dn(at)) { k++; s = addM(s, 1); } return k; }

/* -- 负债在某时刻的状态 -- */
function liabAt(l, at) {
  at = at || AS_OF;
  var o = { id: l.id, name: l.name, type: l.type, note: l.note, linked: l.linked !== false, balance: 0, shortTerm: 0, pay: 0, left: 0, end: null, apr: null, src: l };
  if (!o.linked) { o.balance = null; o.shortTerm = null; return o; }
  if (l.type === 'card') { o.balance = l.billed + (l.unbilled || 0); o.shortTerm = o.balance; o.apr = 0; }
  if (l.type === 'bnpl') {
    o.balance = l.billed; o.apr = 0;
    if (l.inst) { var I = l.inst, k = paidCount(I.first, I.n, at); o.instLeft = I.n - k; o.instPrin = I.orig - Math.floor(I.orig * k / I.n); o.instFee = Math.round(I.orig * I.fee) * (I.n - k);
      o.instPay = Math.floor(I.orig / I.n) + Math.round(I.orig * I.fee); o.instApr = instApr(I.fee, I.n); o.end = addM(I.first, I.n - 1);
      if (o.instLeft > 0) { o.balance += o.instPrin; o.pay = o.instPay; o.left = o.instLeft; } }
    o.shortTerm = o.balance;
  }
  if (l.type === 'consumer') { var L = l.loan, kk = paidCount(L.first, L.n, at); o.balance = loanBal(L.P, L.ra, L.n, kk); o.pay = kk < L.n ? pmt(L.P, L.ra, L.n) : 0; o.left = L.n - kk; o.end = addM(L.first, L.n - 1); o.apr = L.ra; o.shortTerm = o.balance; }
  return o;
}
function liabNow() { return LIABS.map(function (l) { return liabAt(l); }); }
/* 某个月（存入日 d 所在月）要还的钱：现有负债 + 已买目标的贷款（购买次月起） */
function debtIn(d, buys) {
  var t = 0;
  LIABS.forEach(function (l) {
    var first = l.loan ? l.loan.first : l.inst ? l.inst.first : null, n = l.loan ? l.loan.n : l.inst ? l.inst.n : 0; if (!first) return;
    var end = addM(first, n - 1), next = addM(first, paidCount(first, n, AS_OF));
    if (ym(d) >= ym(next) && ym(d) <= ym(end)) t += l.loan ? pmt(l.loan.P, l.loan.ra, l.loan.n) : Math.floor(l.inst.orig / l.inst.n) + Math.round(l.inst.orig * l.inst.fee);
  });
  GOALS.forEach(function (g) { var b = buys && buys[g.id]; if (!b || !g.loans) return; var st = addM(b, 1);
    g.loans.forEach(function (L) { var en = addM(st, L.n - 1); if (ym(d) >= ym(st) && ym(d) <= ym(en)) t += pmt(L.P, L.ra, L.n); }); });
  return t;
}
function efNow() { var a = ASSETS.filter(function (x) { return x.cls === 'cash' && (!x.goal || x.goal === 'ef'); }); return { bal: sum(a.map(function (x) { return val(x); })), items: a }; }

/* -- G1 资金需求 · G2 进度 -- */
function gAssets(id) { return ASSETS.filter(function (a) { return a.goal === id; }); }
function saved(g) { return sum(gAssets(g.id).map(function (a) { return val(a); })); }
function autoIn(g) { return sum(gAssets(g.id).map(function (a) { return a.auto || 0; })); }
function paidAmt(g) { return sum((g.paid || []).map(function (p) { return p.amt; })); }
function downAmt(g) { return g.kind === 'financed' ? Math.round(g.price * g.down) : 0; }
function loanTotal(g) { return g.kind === 'financed' ? g.price - downAmt(g) : 0; }
function need(g) { return (g.kind === 'financed' ? downAmt(g) : g.target) + sum((g.extra || []).map(function (e) { return e.amt; })); }
function progress(g) { var s = saved(g), p = paidAmt(g), n = need(g); return { saved: s, paid: p, total: s + p, need: n, remain: Math.max(0, n - s - p), pct: Math.min(1, (s + p) / n), auto: autoIn(g) }; }

/* -- G4 每月需存（倒推）· G5 预计达成日 · G6 所需年化 -- */
function rm(ra) { return Math.pow(1 + ra, 1 / 12) - 1; }  /* 规划收益：年化 → 月（复利等价） */
function fv(S, c, n, ra) { var i = rm(ra); if (!i) return S + c * n; var f = Math.pow(1 + i, n); return S * f + c * (f - 1) / i; }
function reqM(g, ra) {
  ra = ra || 0; var n = nC(g.needBy), pr = progress(g), rest = pr.need - pr.paid;
  if (n === 0) return { n: 0, pmt: null, lump: Math.max(0, rest - pr.saved) };
  var i = rm(ra), f = i ? Math.pow(1 + i, n) : 1, ann = i ? (f - 1) / i : n, gap = rest - pr.saved * f - pr.auto * ann;
  return { n: n, pmt: gap > 0 ? Math.ceil(gap / ann / 100) * 100 : 0, gap: gap };
}
function proj(g, pace, ra) {
  var i = rm(ra || 0), pr = progress(g), bal = pr.saved, tgt = pr.need - pr.paid, c = pace + pr.auto;
  if (bal >= tgt) return { date: AS_OF, k: 0 };
  if (c <= 0 && !(i > 0 && bal > 0)) return { date: null, k: Infinity };
  for (var k = 1; k <= 720; k++) { bal = bal * (1 + i) + c; if (bal >= tgt) return { date: addM(C0, k - 1), k: k }; }
  return { date: null, k: Infinity };
}
function reqR(g, pace) {
  var n = nC(g.needBy), pr = progress(g), c = pace + pr.auto, tgt = pr.need - pr.paid;
  if (fv(pr.saved, c, n, 0) >= tgt) return 0; if (n === 0 || fv(pr.saved, c, n, 3) < tgt) return Infinity;
  var lo = 0, hi = 3; for (var k = 0; k < 64; k++) { var m = (lo + hi) / 2; if (fv(pr.saved, c, n, m) >= tgt) hi = m; else lo = m; } return hi;
}
function reqRSeries(g, series) {
  var pr = progress(g), tgt = pr.need - pr.paid, n = series.length;
  function f(ra) { var i = rm(ra), v = pr.saved; for (var k = 0; k < n; k++) v = v * (1 + i) + series[k] + pr.auto; return v; }
  if (f(0) >= tgt) return 0; if (n === 0 || f(3) < tgt) return Infinity;
  var lo = 0, hi = 3; for (var j = 0; j < 64; j++) { var m = (lo + hi) / 2; if (f(m) >= tgt) hi = m; else lo = m; } return hi;
}

/* -- G9 可支配结余 -- */
function surplusNow() { var debt = debtIn(C0, {}); return { income: P.income, expense: P.expense, debt: debt, v: P.income - P.expense - debt }; }

/* -- G10 容量计划：逐月瀑布。0) 应急金补到 6 个月 → 1) 按优先级给「每月需存」→ 2) 剩余补给落后的目标 → 3) 还剩就是未分配 -- */
function plan(order, opt) {
  opt = opt || {}; var K = opt.months || 66, gs = order.map(function (id) { return G[id]; }), st = {}, buys = {}, months = [];
  gs.forEach(function (g) { var pr = progress(g), rq = reqM(g); st[g.id] = { bal: pr.total, need: pr.need, req: rq.pmt || 0, auto: pr.auto, cum: 0, cumReq: 0, done: null, buy: null, alloc: [], hist: [], ratios: [] }; });
  var efBal = efNow().bal, freeCum = 0;
  for (var k = 0; k < K; k++) {
    var d = addM(C0, k), exp = P.expense;
    if (buys.house && ym(d) > ym(buys.house)) exp = exp - P.rent + P.housingAfter;
    var debt = debtIn(d, buys), sur = P.income - exp - debt, avail = sur, row = { d: d, sur: sur, debt: debt, exp: exp, ef: 0, alloc: {}, free: 0 };
    var efT = A.efMonths * (exp + debt), e = Math.max(0, Math.min(efT - efBal, avail)); efBal += e; avail -= e; row.ef = e; row.efBal = efBal; row.efT = efT;
    gs.forEach(function (g) { var s = st[g.id]; row.alloc[g.id] = 0; if (s.done) return;
      if (dn(d) <= dn(g.needBy)) { s.cumReq += s.req; if (s.req > 0) s.ratios.push(avail / s.req); }
      var room = Math.max(0, s.need - s.bal - s.auto), a = Math.max(0, Math.min(s.req, room, avail)); row.alloc[g.id] = a; avail -= a; s.cum += a; });
    gs.forEach(function (g) { var s = st[g.id]; if (s.done || avail <= 0) return;
      var room = Math.max(0, s.need - s.bal - s.auto - row.alloc[g.id]), behind = dn(d) > dn(g.needBy) ? room : Math.max(0, s.cumReq - s.cum), a = Math.min(room, behind, avail);
      if (a > 0) { row.alloc[g.id] += a; avail -= a; s.cum += a; } });
    gs.forEach(function (g) { var s = st[g.id]; if (s.done) { s.hist.push(null); return; } s.bal += row.alloc[g.id] + s.auto; s.alloc.push(row.alloc[g.id]); s.hist.push(s.bal);
      if (s.bal >= s.need) { s.done = d; s.buy = dn(d) > dn(g.needBy) ? d : g.needBy; buys[g.id] = s.buy; } });
    row.free = avail; freeCum += avail; row.freeCum = freeCum; months.push(row);
  }
  gs.forEach(function (g) { var s = st[g.id]; s.avgRatio = s.ratios.length ? sum(s.ratios) / s.ratios.length : Infinity; s.minRatio = s.ratios.length ? Math.min.apply(null, s.ratios) : Infinity; });
  return { order: order, months: months, st: st, buys: buys };
}
var PLANS = {};
function planOf(key) {
  var orders = { plan: ['trip', 'house', 'car'], carFirst: ['trip', 'car', 'house'], noCar: ['trip', 'house'] };
  return PLANS[key] || (PLANS[key] = plan(orders[key]));
}

/* -- H1–H5 健康指标 -- */
function tierLow(v, t) { return v < t.g ? 'g' : v < t.r ? 'y' : 'r'; }
function tierHigh(v, t) { return v >= t.g ? 'g' : v >= t.r ? 'y' : 'r'; }
function mk(x) {
  x.netWorth = x.assets - x.liab; x.debtRatio = x.assets > 0 ? x.liab / x.assets : null; x.dti = x.debt / x.income;
  x.emergency = x.liquid / x.outflow; x.liquidity = x.shortTerm > 0 ? x.liquid / x.shortTerm : Infinity;
  x.tier = { debtRatio: tierLow(x.debtRatio, A.th.debtRatio), dti: tierLow(x.dti, A.th.dti), emergency: tierHigh(x.emergency, A.th.emergency), liquidity: tierHigh(x.liquidity, A.th.liquidity) };
  var ts = [x.tier.debtRatio, x.tier.dti, x.tier.emergency, x.tier.liquidity]; x.worst = ts.indexOf('r') >= 0 ? 'r' : ts.indexOf('y') >= 0 ? 'y' : 'g'; return x;
}
function healthNow() {
  var L = liabNow(), debt = debtIn(C0, {});
  return mk({ d: AS_OF, assets: sum(ASSETS.map(function (a) { return val(a); })), liab: sum(L.map(function (o) { return o.balance || 0; })), debt: debt, income: P.income,
    outflow: P.expense + debt, liquid: efNow().bal, shortTerm: sum(L.map(function (o) { return o.shortTerm || 0; })) });
}
function carValue(g, buy, at) { var m = Math.max(0, monthsSince(buy, at)); return m <= 12 ? Math.round(g.price * (1 - g.dep.y1 * m / 12)) : Math.round(g.price * (1 - g.dep.y1) * Math.pow(1 - g.dep.after, (m - 12) / 12)); }
/* 估算 d（某个存入日）这一刻的指标：只算计划里会发生的购买、借款和储蓄；r=0，不含市值变动 */
function healthAt(d, PL) {
  var buys = {}; Object.keys(PL.buys).forEach(function (id) { if (dn(PL.buys[id]) < dn(d)) buys[id] = PL.buys[id]; });
  var exp = P.expense; if (buys.house) exp = exp - P.rent + P.housingAfter;
  var debt = debtIn(d, buys), idx = -1; PL.months.forEach(function (m, i) { if (dn(m.d) < dn(d)) idx = i; });
  var row = idx >= 0 ? PL.months[idx] : null, liquid = row ? row.efBal + row.freeCum : efNow().bal, assets = liquid, liab = 0, st = 0;
  GOALS.forEach(function (g) { var s = PL.st[g.id];
    if (!s) { assets += saved(g); return; }
    if (buys[g.id]) { if (g.cat === 'housing') assets += g.price; else if (g.cat === 'vehicle') assets += carValue(g, buys[g.id], d);
      (g.loans || []).forEach(function (L) { liab += loanBal(L.P, L.ra, L.n, paidCount(addM(buys[g.id], 1), L.n, d)); }); return; }
    var h = idx >= 0 ? s.hist[idx] : null; assets += (h == null ? progress(g).total : h) - paidAmt(g); });
  ASSETS.filter(function (a) { return a.cls === 'use'; }).forEach(function (a) { assets += val(a, d); });
  LIABS.forEach(function (l) { var o = liabAt(l, d); if (o.balance) { liab += o.balance; st += o.shortTerm; } });
  return mk({ d: d, assets: assets, liab: liab, debt: debt, income: P.income, outflow: exp + debt, liquid: liquid, shortTerm: st });
}
function nextC(after) { var s = C0; while (dn(s) <= dn(after)) s = addM(s, 1); return s; }
function healthAfter(id, PL) { PL = PL || planOf('plan'); var b = PL.buys[id]; return b ? healthAt(nextC(b), PL) : null; }

/* -- I1 分桶 · I2 权益上限 · I3 偏离 · I4 降档日 -- */
function monthsTo(g, at) { return monthsLate(g.needBy, at || AS_OF); }
function bucketOf(g, at) { var m = monthsTo(g, at); for (var i = 0; i < A.buckets.length; i++) if (m >= A.buckets[i].lo && m < A.buckets[i].hi) return A.buckets[i]; return A.buckets[0]; }
function mixNow(g) {
  var as = gAssets(g.id), tot = sum(as.map(function (a) { return val(a); })), by = { cash: 0, fixed: 0, equity: 0, locked: 0 };
  as.forEach(function (a) { by[a.cls] += val(a); });
  return { tot: tot, by: by, pct: { cash: by.cash / tot * 100, fixed: by.fixed / tot * 100, equity: by.equity / tot * 100, locked: by.locked / tot * 100 } };
}
function eqCap(g) {
  var b = bucketOf(g), pr = progress(g), rq = reqM(g).pmt || 0, budget = g.maxDelay * (rq + pr.auto), loss = pr.saved > 0 ? budget / (A.equityStress * pr.saved) * 100 : 0;
  return { bucket: b.equity[1], loss: loss, cap: Math.min(b.equity[1], Math.floor(loss)), budget: budget, binds: Math.floor(loss) < b.equity[1] ? 'loss' : 'bucket' };
}
function drift(g) {
  var m = mixNow(g), t = g.mix, out = [];
  ['cash', 'fixed', 'equity'].forEach(function (c) { var act = c === 'fixed' ? m.pct.fixed + m.pct.locked : m.pct[c], d = act - t[c];
    var trig = Math.abs(d) >= A.drift.abs || (t[c] > 0 && Math.abs(d) >= 1 && Math.abs(d) / t[c] >= A.drift.rel); out.push({ c: c, target: t[c], act: act, d: d, trig: trig }); });
  return out;
}
function rebalance(g) {
  var m = mixNow(g), t = g.mix.equity / 100, eq = m.by.equity, sell = Math.max(0, Math.round(eq - t * m.tot)), monthly = (reqM(g).pmt || 0) + autoIn(g);
  var newMoney = t > 0 ? Math.max(0, eq / t - m.tot) : Infinity; return { sell: sell, newMoney: newMoney, months: monthly > 0 ? Math.ceil(newMoney / monthly) : Infinity };
}
function glide(g) { return [60, 24, 6].map(function (m) { var d = addM(g.needBy, -m); return { m: m, d: d, to: m === 60 ? 'balanced' : m === 24 ? 'stable' : 'cash' }; }).filter(function (x) { return dn(x.d) > T0; }); }

/* -- G11 可行性三档（+ 数据不足）· G12 紧迫度 -- */
var TIER = { easy: '轻松达成', adjust: '需调整', unreal: '不现实', insufficient: '数据不足' };
var HN = { debtRatio: '负债率', dti: '月供收入比', emergency: '应急金', liquidity: '流动性比例' };
function fmtH(k, v) { return k === 'emergency' ? v.toFixed(1) + ' 个月' : k === 'liquidity' ? (v === Infinity ? '∞' : v.toFixed(1)) : (v * 100).toFixed(1) + '%'; }
function feas(g, PL) {
  PL = PL || planOf('plan'); var s = PL.st[g.id], b = bucketOf(g), ceil = Math.min(b.ceil, A.redLine), n = nC(g.needBy);
  var series = s.alloc.slice(0, n), rStar = reqRSeries(g, series), onTime = !!s.done && dn(s.done) <= dn(g.needBy), late = s.done ? monthsLate(s.done, g.needBy) : Infinity;
  var post = g.kind === 'financed' ? healthAfter(g.id, PL) : null, why = [], tier;
  var give = series.length ? Math.min.apply(null, series) : 0, avgGive = series.length ? sum(series) / series.length : 0;
  if (onTime) {
    if (s.avgRatio >= A.buffer) { tier = 'easy'; why.push('按优先级，每月能分给它的钱是需存的 ' + s.avgRatio.toFixed(1) + ' 倍'); }
    else { tier = 'adjust'; why.push('能按期，但余量只有 ' + Math.round((s.avgRatio - 1) * 100) + '%（轻松要求 ≥ ' + Math.round((A.buffer - 1) * 100) + '%）：收入少一点或多一笔开销就会晚'); }
  } else {
    var byDelay = late <= g.maxDelay, byRet = rStar <= ceil;
    tier = byDelay || byRet ? 'adjust' : 'unreal';
    why.push('按优先级每月只能分到约 ' + Math.round(avgGive / 100) + ' 元，需 ' + Math.round((s.req || 0) / 100) + ' 元');
    why.push(s.done ? '全靠储蓄最早 ' + s.done.slice(0, 7) + '，晚 ' + late.toFixed(1) + ' 个月（可接受 ' + g.maxDelay + ' 个月）' : '按现在的收支存不够');
    why.push('要按期得靠 ' + (rStar === Infinity ? '> 300%' : (rStar * 100).toFixed(1) + '%') + ' 年化，' + b.name + '桶最多假设 ' + (ceil * 100).toFixed(0) + '%');
  }
  if (post) { var bad = []; ['debtRatio', 'dti', 'emergency', 'liquidity'].forEach(function (k) { if (post.tier[k] !== 'g') bad.push(HN[k] + ' ' + fmtH(k, post[k])); });
    if (post.worst === 'r') { tier = 'unreal'; why.push('买后进红区：' + bad.join('、')); } else if (post.worst === 'y') { if (tier === 'easy') tier = 'adjust'; why.push('买后进黄区：' + bad.join('、')); } }
  return { tier: tier, label: TIER[tier], onTime: onTime, late: late, rStar: rStar, ceil: ceil, minRatio: s.minRatio, avgRatio: s.avgRatio, done: s.done, buy: s.buy, post: post, why: why, bucket: b, give: give, avgGive: avgGive, req: s.req };
}
function urgency(g) { var pr = proj(g, g.pace.v), rem = dn(g.needBy) - T0; if (!pr.date) return -Infinity; return (dn(g.needBy) - dn(pr.date)) / rem; }
/* 调整杠杆：每一条单独就能让目标回到按期（或说清代价），用户挑一条或组合；引擎只算，不替你选 */
function levers(g, PL) {
  PL = PL || planOf('plan'); var f = feas(g, PL), s = PL.st[g.id], n = nC(g.needBy), pr = progress(g), out = [], rq = s.req || 0;
  var afford = pr.total + sum(s.alloc.slice(0, n)) + pr.auto * n, extra = sum((g.extra || []).map(function (e) { return e.amt; }));
  if (f.tier === 'easy') return out;
  var pj = proj(g, g.pace.v), lateP = pj.date ? monthsLate(pj.date, g.needBy) : Infinity;
  if (g.pace.v < rq) out.push({ k: 'pace', t: '把速度提到需存', v: rq - g.pace.v, s: (g.pace.src === 'observed' ? '近 3 个月实际' : '你的计划') + ' ' + Math.round(g.pace.v / 100).toLocaleString('en-US') + ' 元/月，按这个速度' + (pj.date ? '晚 ' + lateP.toFixed(1) + ' 个月' : '达不成') + '；每月再多 ' + Math.round((rq - g.pace.v) / 100).toLocaleString('en-US') + ' 元就按期' });
  if (!f.onTime) {
    out.push({ k: 'more', t: '每月多存', v: Math.max(0, rq - Math.round(f.avgGive)), s: '需 ' + Math.round(rq / 100).toLocaleString('en-US') + ' 元/月，按现在的优先级平均只分到 ' + Math.round(f.avgGive / 100).toLocaleString('en-US') + ' 元' });
    if (s.done) out.push({ k: 'delay', t: '推迟', v: s.done, s: '全靠储蓄最早 ' + s.done.slice(0, 7) + (f.late > g.maxDelay ? '，比你能接受的晚 ' + (f.late - g.maxDelay).toFixed(1) + ' 个月' : '，在你能接受的范围内') });
  }
  if (g.kind === 'financed' && !f.onTime) {
    var dr = Math.floor((afford - extra) / g.price * 100) / 100, pr2 = Math.floor((afford - extra) / g.down / 1000000) * 1000000;
    if (dr > 0 && dr < g.down) { var newLoan = g.price - Math.round(g.price * dr), mp = sum(g.loans.map(function (L) { return pmt(Math.round(L.P * newLoan / loanTotal(g)), L.ra, L.n); }));
      out.push({ k: 'down', t: '降首付比例', v: dr, pay: mp, s: '首付 ' + Math.round(dr * 100) + '% 可按期；贷款 ' + (newLoan / 1e6).toFixed(1) + ' 万，月供约 ' + Math.round(mp / 100).toLocaleString('en-US') + ' 元（原 ' + Math.round(sum(g.loans.map(function (L) { return pmt(L.P, L.ra, L.n); })) / 100).toLocaleString('en-US') + ' 元）' }); }
    out.push({ k: 'price', t: '降预算', v: pr2, s: '首付比例不变，总价 ≤ ' + (pr2 / 1e6).toFixed(0) + ' 万可按期' });
  } else if (!f.onTime) out.push({ k: 'cut', t: '降目标', v: afford, s: '目标 ≤ ' + Math.floor(afford / 100).toLocaleString('en-US') + ' 元可按期' });
  var idx = PL.order.indexOf(g.id);
  if (!f.onTime && idx > 0) { var o2 = PL.order.slice(); o2.splice(idx, 1); o2.splice(idx - 1, 0, g.id); var Q = plan(o2), other = PL.order[idx - 1], qa = Q.st[g.id], qb = Q.st[other], ob = PL.st[other];
    out.push({ k: 'swap', t: '排到「' + G[other].short + '」前面', v: o2, s: '它' + (qa.done && dn(qa.done) <= dn(g.needBy) ? '按期' : '仍晚') + '；' + G[other].short + (qb.done ? (dn(qb.done) <= dn(G[other].needBy) ? '仍按期，余量 ' + Math.round((qb.avgRatio - 1) * 100) + '%（原 ' + Math.round((ob.avgRatio - 1) * 100) + '%）' : '推迟到 ' + qb.done.slice(0, 7)) : '达不成') }); }
  if (g.id === 'house' && PL.st.car) { var nc = planOf('noCar'), ha = healthAfter('house', nc), hb = f.post;
    if (ha && hb) out.push({ k: 'nocar', t: '不买车（或买房后再买）', v: ha.dti, s: '买房后月供收入比 ' + (hb.dti * 100).toFixed(1) + '% → ' + (ha.dti * 100).toFixed(1) + '%，余量 ' + Math.round((f.avgRatio - 1) * 100) + '% → ' + Math.round((nc.st.house.avgRatio - 1) * 100) + '%' }); }
  if (f.onTime && g.maxDelay > 0) { var g2 = Object.assign({}, g, { needBy: addM(g.needBy, g.maxDelay) }), r2 = reqM(g2).pmt;
    out.push({ k: 'soft', t: '用掉你允许的 ' + g.maxDelay + ' 个月', v: r2, s: '资金到位日放到 ' + g2.needBy + '，每月需存降到 ' + Math.round(r2 / 100).toLocaleString('en-US') + ' 元' }); }
  return out;
}

/* -- H1 净值历史（演示）：从今天的余额往回推 12 个月；每月拆成「存入 / 市值 / 折旧」 -- */
function history() {
  var ret = [0.018, -0.026, 0.031, -0.042, 0.009, 0.024, -0.011, 0.016, -0.007, 0.029, -0.019, -0.012];
  var save = [1050000, 980000, 1120000, 1010000, 1090000, 940000, 1060000, 1130000, 1020000, 1080000, 1110000, 860000];
  var cls = { cash: 0, fixed: 0, equity: 0, locked: 0 }; ASSETS.forEach(function (a) { if (cls[a.cls] != null) cls[a.cls] += val(a); });
  var pts = [], cur = { cash: cls.cash, fixed: cls.fixed, equity: cls.equity, locked: cls.locked };
  function snap(d, c, flags) { var use = sum(ASSETS.filter(function (a) { return a.cls === 'use'; }).map(function (a) { return val(a, d); }));
    var liab = sum(LIABS.map(function (l) { var o = liabAt(l, d); return o.balance || 0; }));
    var as = c.cash + c.fixed + c.equity + c.locked + use; return { d: d, cash: c.cash, fixed: c.fixed, equity: c.equity, locked: c.locked, use: use, assets: as, liab: liab, nw: as - liab, flags: flags || [] }; }
  pts.push(snap(AS_OF, cur, ['公积金沿用 09-30 对账单（已过期）']));
  var tot = { save: 0, mkt: 0, dep: 0 };
  for (var j = 0; j < 12; j++) {
    var d = ds(dn(addM('2026-11-01', -j)) - 1);  /* 2026-10-31, 09-30 … 2025-11-30 */
    var sv = save[j], ce = Math.round(sv * 0.25), cf = Math.round(sv * 0.55), cc = sv - ce - cf, r = ret[j];
    var eq0 = Math.round((cur.equity - ce) / (1 + r)), fx0 = Math.round((cur.fixed - cf) / 1.0016), lk0 = cur.locked - 240000, cs0 = cur.cash - cc;
    if (d === '2026-07-31') cs0 += 1499900; /* 8 月买电脑：现金换成设备 */
    var mkt = (cur.equity - ce - eq0) + (cur.fixed - cf - fx0) + 0;
    tot.save += sv; tot.mkt += mkt;
    cur = { cash: cs0, fixed: fx0, equity: eq0, locked: lk0 };
    var fl = []; if (d === '2026-02-28') fl.push('指数基金净值缺 4 个交易日（春节），沿用节前净值'); if (d === '2026-06-30') fl.push('公积金对账单未更新，沿用 05-31');
    pts.push(snap(d, cur, fl));
  }
  pts.reverse();
  var first = pts[0], last = pts[pts.length - 1];
  tot.dep = (first.use + 1499900) - last.use;  /* 期间设备账面减少（加回新买的电脑） */
  tot.delta = last.nw - first.nw; tot.flow = tot.delta - tot.mkt + tot.dep; /* 结余（含公积金缴存、还掉的本金）= 变化 − 市值 + 折旧 */
  return { pts: pts, tot: tot };
}

return {
  AS_OF: AS_OF, AS_OF_T: AS_OF_T, C0: C0, A: A, P: P, ASSETS: ASSETS, LIABS: LIABS, GOALS: GOALS, G: G, DONE: DONE, TIER: TIER,
  dn: dn, ds: ds, addM: addM, ym: ym, nC: nC, cdates: cdates, monthsLate: monthsLate, monthsTo: monthsTo, sum: sum,
  val: val, staleDays: staleDays, isStale: isStale, pmt: pmt, loanBal: loanBal, interest: interest, epPmt1: epPmt1, instApr: instApr,
  liabAt: liabAt, liabNow: liabNow, debtIn: debtIn, efNow: efNow, gAssets: gAssets, saved: saved, autoIn: autoIn, paidAmt: paidAmt,
  downAmt: downAmt, loanTotal: loanTotal, need: need, progress: progress, reqM: reqM, proj: proj, reqR: reqR, reqRSeries: reqRSeries, fv: fv,
  surplusNow: surplusNow, plan: plan, planOf: planOf, healthNow: healthNow, healthAt: healthAt, healthAfter: healthAfter, carValue: carValue,
  bucketOf: bucketOf, HN: HN, fmtH: fmtH, mixNow: mixNow, eqCap: eqCap, drift: drift, rebalance: rebalance, glide: glide, feas: feas, urgency: urgency, levers: levers, history: history
};
})();
