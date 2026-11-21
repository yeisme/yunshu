/* ========= 3D 场景：地台 + 网格 + 圆角柱 + 四面会自己隐身的墙 + 水位面 + HTML 标签 ========= */
const PX = 1, PZ = 1, BW = 0.62, BD = 0.62, HMAX = 4.2, BEV = 0.055, PAD = 0.36, D2R = Math.PI / 180;
let G = null, hot = null;
const hexRGB = h => { h = h.replace('#', ''); if (h.length === 3) h = h.split('').map(x => x + x).join(''); return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255); };
const mixS = (a, b, k) => a.map((x, i) => x + (b[i] - x) * k);
let PAL = {};
const readPal = () => { const g = n => hexRGB(Y.css(n)); PAL = { h1: g('--h1'), h4: g('--h4'), bg: g('--g-bg'), floor: g('--g-floor'), edge: g('--g-floor-edge'), line: g('--g-line'), soft: g('--g-line-soft'), sel: g('--g-sel'), warn: g('--state-warning'), c2: g('--c2'), c8: g('--c8') }; };
const rgbCss = a => 'rgb(' + a.map(x => Math.round(x * 255)).join(' ') + ')';
const tickList = () => { const mx = maxMetric(), step = niceStep(mx * 4 / 5); const t = []; for (let v = step; v <= mx * 1.04; v += step) t.push(v); if (S0.hmode === 'ratio' && !t.includes(1)) t.unshift(1); return t; };
