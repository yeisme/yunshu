/* == 云枢 v10 · 规划引擎（上）：时间、假设、演示数据 ==================================
   演示数据·非真实。五页共用同一份数据、同一套公式：页面上的每个数字都从这里算，没有手写合计。
   公式编号 G1–G12 / H1–H5 / I1–I4 与 design/plan-v10-goals.md 一一对应。
   金额一律整数分（minor）。演示里利率乘除用 JS 双精度、结果按规则取整到分；
   后端必须用定点十进制（plan §4.0），并用 plan §11 的验收向量对账。 */
var Y = (function () {
'use strict';
var AS_OF = '2026-11-21', AS_OF_T = '2026-11-21 15:00', CDAY = 10;

/* -- 日期：UTC 日序号，避免时区漂移；业务切日仍按北京时间（plan §4.0） -- */
function p2(n) { return (n < 10 ? '0' : '') + n; }
function dn(s) { return Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 864e5; }
function ds(n) { return new Date(n * 864e5).toISOString().slice(0, 10); }
function ym(s) { return s.slice(0, 7); }
function addM(s, k) {
  var y = +s.slice(0, 4), m = +s.slice(5, 7) - 1 + k, d = +s.slice(8, 10);
  y += Math.floor(m / 12); m = ((m % 12) + 12) % 12;
  var last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return y + '-' + p2(m + 1) + '-' + p2(Math.min(d, last));
}
var T0 = dn(AS_OF);
/* G3 存入日序列：as_of 之后第一个「每月 10 日」起，每月一次 */
var C0 = (function () { var s = AS_OF.slice(0, 8) + p2(CDAY); return dn(s) > T0 ? s : addM(s, 1); })();
function cdates(until) { var r = [], s = C0; while (dn(s) <= dn(until)) { r.push(s); s = addM(s, 1); } return r; }
function nC(until) { return cdates(until).length; }
function monthsLate(a, b) { return (dn(a) - dn(b)) / 30.4375; } /* a 比 b 晚几个月；负 = 早 */
function sum(a) { return a.reduce(function (t, x) { return t + (x || 0); }, 0); }

/* -- 规划假设（都不是预测；界面上一律标「假设」） -- */
var A = {
  efMonths: 6,                  /* 应急金目标月数 */
  buffer: 1.2,                  /* 「轻松」要求：可分配给它的钱 ≥ 每月需存 × 1.2 */
  redLine: 0.08,                /* 所需年化 > 8%：不现实，不论期限 */
  equityStress: 0.40,           /* 权益压力回撤假设：A 股宽基历史上多次 ≥ 40% */
  drift: { abs: 5, rel: 0.25 }, /* 5/25 再平衡规则 */
  /* I1 期限分桶：按距「资金到位日」的月数；区间是上下限，不是产品推荐 */
  buckets: [
    { id: 'cash', name: '现金', range: '6 个月内', lo: 0, hi: 6, cash: [80, 100], fixed: [0, 20], equity: [0, 0], loss: 0, ceil: 0, liq: 'T+0 / T+1',
      why: '半年内要用的钱，任何回撤都来不及补；连短债的小幅波动也不该承担。只放活期、货币基金这类随取、几乎不波动的现金类。' },
    { id: 'stable', name: '稳健', range: '6 个月–2 年', lo: 6, hi: 24, cash: [10, 40], fixed: [60, 90], equity: [0, 10], loss: 4, ceil: 0.02, liq: '≤ T+3',
      why: '一两年内要用。固收类的回撤通常几个月能修复；权益最多 10%，按 40% 压力回撤算，整体最多亏约 4%，靠推迟一两个月能补回。' },
    { id: 'balanced', name: '平衡', range: '2–5 年', lo: 24, hi: 60, cash: [5, 20], fixed: [50, 90], equity: [0, 30], loss: 12, ceil: 0.04, liq: '≤ T+7',
      why: '有时间等一轮修复，但不够等一轮大熊市。权益上限 30% → 压力情形整体约亏 12%；下限是 0：存得够就不必冒险。' },
    { id: 'growth', name: '成长', range: '5 年以上', lo: 60, hi: 1e9, cash: [0, 10], fixed: [20, 60], equity: [30, 70], loss: 28, ceil: 0.06, liq: '可锁定',
      why: '五年以上，现金会被通胀慢慢吃掉，权益的长期回报才有机会兑现；上限 70% 对应压力情形约亏 28%，前提是你真的能五年不动它。' }
  ],
  /* H2–H5 红黄绿阈值（依据见 plan §6） */
  th: {
    debtRatio: { g: 0.50, r: 0.70 },  /* < 50% 绿 · 50–70% 黄 · ≥ 70% 红 */
    dti:       { g: 0.30, r: 0.50 },  /* < 30% 绿 · 30–50% 黄 · ≥ 50% 红（税后到手收入） */
    emergency: { g: 6, r: 3 },        /* ≥ 6 月绿 · 3–6 黄 · < 3 红 */
    liquidity: { g: 2, r: 1 }         /* ≥ 2 绿 · 1–2 黄 · < 1 红 */
  }
};

/* -- 收支画像（演示）：口径见 plan §4 G9 -- */
var P = {
  income: 2400000,        /* 月均税后到手收入：近 6 个完整月工资入账 */
  incomeBasis: '近 6 个完整月工资入账均值',
  expense: 960000,        /* 月均已确认支出（不含还本金、不含目标划拨），含房租 */
  rent: 380000,           /* 房租：买房后的下一个月起从支出里去掉 */
  housingAfter: 45000,    /* 买房后的物业与维修预留 */
  expenseBasis: '近 6 个完整月已确认支出均值'
};

/* -- 资产（演示）：每一项都带估值来源与时间（H1 诚实底线） --
   cls: cash 现金类 / fixed 固收类 / equity 权益类 / locked 锁定（公积金）/ use 自用（设备、车、房）
   src: statement 对账单 · nav 基金净值 · amort 摊销余额 · model 折旧模型 · self 自估 · broker 中介 · appraisal 评估 */
var ASSETS = [
  { id: 'a1', name: '招行 · 活期', cls: 'cash', liq: 'T+0', mv: 2130000, src: 'statement', at: '2026-11-20', stale: 7, goal: null },
  { id: 'a2', name: '货币基金 · 应急', cls: 'cash', liq: 'T+1', mv: 4500000, src: 'statement', at: '2026-11-20', stale: 7, goal: 'ef' },
  { id: 'a3', name: '货币基金 · 旅行', cls: 'cash', liq: 'T+1', mv: 860000, src: 'statement', at: '2026-11-20', stale: 7, goal: 'trip' },
  { id: 'a4', name: '定期存款 · 1 年', cls: 'fixed', liq: '2027-06-18 到期 · 提前支取损失利息', mv: 10000000, cost: 10000000, src: 'statement', at: '2026-11-01', stale: 45, goal: 'house' },
  { id: 'a5', name: '短债基金 · 房', cls: 'fixed', liq: 'T+1', mv: 6000000, cost: 5920000, src: 'nav', at: '2026-11-20', stale: 3, goal: 'house' },
  { id: 'a6', name: '宽基指数基金', cls: 'equity', liq: 'T+1', mv: 11640000, cost: 12000000, src: 'nav', at: '2026-11-20', stale: 3, goal: 'house' },
  { id: 'a7', name: '住房公积金', cls: 'locked', liq: '仅购房 / 租房可提取', mv: 8800000, src: 'statement', at: '2026-09-30', stale: 45, goal: 'house', auto: 240000 },
  { id: 'a8', name: '货币基金 · 车', cls: 'cash', liq: 'T+1', mv: 600000, src: 'statement', at: '2026-11-20', stale: 7, goal: 'car' },
  { id: 'a9', name: '短债基金 · 车', cls: 'fixed', liq: 'T+1', mv: 2200000, cost: 2170000, src: 'nav', at: '2026-11-20', stale: 3, goal: 'car' },
  { id: 'a10', name: 'MacBook Pro', cls: 'use', liq: '自用', price: 1499900, bought: '2026-08-15', life: 36, src: 'amort', goal: null, from: 'mac' },
  { id: 'a11', name: '手机', cls: 'use', liq: '自用', price: 699900, bought: '2025-10-20', life: 24, src: 'amort', goal: null }
];
/* -- 负债（演示）：信用卡标「是否含未出账」；未接入的写「未接入」，不当 0 -- */
var LIABS = [
  { id: 'l1', name: '招行信用卡', type: 'card', billed: 432000, unbilled: 218000, unbilledKnown: true, due: '2026-12-08', note: '每月全额还款 · 免息' },
  { id: 'l2', name: '花呗', type: 'bnpl', billed: 124000, unbilled: null, unbilledKnown: false, due: '2026-12-10', note: '本期账单；未出账未接入',
    inst: { what: '耳机分期', orig: 180000, n: 12, fee: 0.006, first: '2026-05-10' } },
  { id: 'l3', name: '京东白条', type: 'bnpl', linked: false, note: '未接入：不知道 ≠ 0' },
  { id: 'l4', name: '消费贷 · 某银行', type: 'consumer', loan: { P: 2600000, ra: 0.058, n: 24, first: '2025-11-15' }, note: '等额本息 · 每月 15 日' }
];

/* -- 目标（演示）：字段定义见 plan §3.1 --
   kind: one_time 一次性 · financed 首付+贷款 · recurring 周期性
   flex: fixed 死线不能动 · soft 可晚 maxDelay 个月 · flexible 随时
   pace: 当前速度；src=observed 近 3 个完整月实际划拨均值 / planned 你填的计划值（不足 3 个月时） */
var GOALS = [
  { id: 'trip', name: '春节前出游 · 2 人 7 天', short: '旅行', icon: 'plane', kind: 'one_time', cat: 'travel',
    target: 1600000, extra: [], date: '2027-01-23', needBy: '2027-01-15', needWhy: '尾款与酒店在出发前一周付清',
    flex: 'fixed', maxDelay: 0, rank: 1, risk: 'cash', cancellable: true, refundFee: 120000,
    paid: [{ d: '2026-11-08', amt: 486000, what: '机票 2 张（已确认账目）' }],
    pace: { v: 200000, src: 'planned' }, created: '2026-10-28', mix: { cash: 100, fixed: 0, equity: 0 } },
  { id: 'house', name: '首套房 · 首付与税费', short: '买房', icon: 'house', kind: 'financed', cat: 'housing',
    price: 220000000, down: 0.30, extra: [{ label: '契税与交易税费（估）', amt: 3000000 }, { label: '装修与家具预留', amt: 12000000 }],
    loans: [{ name: '公积金贷款', P: 60000000, ra: 0.026, n: 360 }, { name: '商业贷款', P: 94000000, ra: 0.0305, n: 360 }],
    date: '2029-11-30', needBy: '2029-10-31', needWhy: '网签前一个月首付与税费到位',
    flex: 'soft', maxDelay: 6, rank: 2, risk: 'balanced', pace: { v: 900000, src: 'observed' }, created: '2025-12-01',
    mix: { cash: 10, fixed: 65, equity: 25 }, family: { amt: 20000000, note: '父母口头说可以支持，未到账' } },
  { id: 'car', name: '通勤用车 · 新能源', short: '买车', icon: 'car', kind: 'financed', cat: 'vehicle',
    price: 15000000, down: 0.40, extra: [{ label: '购置税（新能源减半，估）', amt: 660000 }, { label: '首年保险与上牌', amt: 600000 }],
    loans: [{ name: '车贷', P: 9000000, ra: 0.04, n: 36 }],
    date: '2027-11-30', needBy: '2027-11-23', needWhy: '提车前一周付首付与税费',
    flex: 'soft', maxDelay: 1, rank: 3, risk: 'stable', pace: { v: 150000, src: 'observed' }, created: '2026-06-01',
    mix: { cash: 20, fixed: 80, equity: 0 }, dep: { y1: 0.20, after: 0.12 } }
];
var DONE = [{ id: 'mac', name: '换电脑', amt: 1499900, achieved: '2026-08-15', became: 'a10', note: '达成后转成「设备」资产，按 36 个月直线摊销' }];
var G = {}; GOALS.forEach(function (g) { G[g.id] = g; });
