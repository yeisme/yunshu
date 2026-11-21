// 真 CDP 截图 + 交互断言 + 测速。headless Chrome 走真 GPU（ANGLE/Metal），WebGL 是真渲染。
// 用法：node tools/shoot.mjs              → 全部截图到 shots/
//       node tools/shoot.mjs 3d-terrain   → 只拍名字以此开头的
//       node tools/shoot.mjs --smoke 3d-terrain.html → 亮/暗各开一次，只报错误，图存 /tmp
//       node tools/shoot.mjs --perf       → 三页各测 3 秒连续旋转帧率 + 不封顶吞吐，写 shots/perf.json
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './cdp.mjs';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const S = (name, page, o = {}) => ({ name, page, theme: 'light', w: 1440, h: 900, q: '', steps: [], ...o });
/* 在页面里算某个 3D 物体的屏幕坐标（窗口坐标），给真实鼠标事件用 */
const barAt = (c, m, k = 0.6) => `(()=>{const G=__t.G();const b=G.bars.find(x=>x.userData.cell.c===${JSON.stringify(c)}&&x.userData.cell.m===${JSON.stringify(m)});const p=b.position.clone();p.y=b.userData.h*${k};const s=G.st.toScreen(p);const r=G.st.host.getBoundingClientRect();return {x:r.left+s.x,y:r.top+s.y}})()`;
const objAt = expr => `(()=>{const G=__t.G();const p=(${expr});const s=G.st.toScreen(p);const r=G.st.host.getBoundingClientRect();return {x:r.left+s.x,y:r.top+s.y}})()`;
export const SHOTS = [
  S('index', 'index.html'), S('index-dark', 'index.html', { theme: 'dark' }),
  S('3d-terrain', '3d-terrain.html'),
  S('3d-terrain-dark', '3d-terrain.html', { theme: 'dark' }),
  /* 证明真能转：真实鼠标拖动（左键按下 → 18 步移动 → 松开），断言方位角真的变了 */
  S('3d-terrain-rotated', '3d-terrain.html', { steps: [
    { eval: '__t.G().st.st.az', save: 'az0' },
    { drag: [[760, 520], [1010, 410]] }, { wait: 900 },
    { expect: 'Math.abs(__t.G().st.st.az - (-34)) > 40', label: '拖动后方位角变化 > 40°' }] }),
  S('state-terrain-hover-drill', '3d-terrain.html', { steps: [
    { clickAt: barAt('交通', '2026-09') }, { wait: 300 },
    { expect: "__t.S0.sel === '交通' && __t.S0.selM === '2026-09'", label: '点柱子 → 选中交通 · 9 月' },
    { hoverAt: barAt('健康', '2026-07', 0.5) }, { wait: 400 },
    { expect: "document.querySelector('#y-tip').classList.contains('on')", label: '悬停出提示' }] }),
  S('state-terrain-ratio-water', '3d-terrain.html', { q: 'hmode=ratio&water=2.5', steps: [{ wait: 300 }, { expect: '__t.G().water.visible === true', label: '水位面可见' }] }),
  S('state-terrain-top', '3d-terrain.html', { q: 'view=top' }),
  S('3d-terrain-1100', '3d-terrain.html', { w: 1100, h: 760 }),
  S('state-terrain-fallback-2d', '3d-terrain.html', { q: 'three=none', steps: [{ expect: "!!document.querySelector('.fallback .hm')", label: '降级后出现 2D 热力图' }] }),
  S('3d-wealth', '3d-wealth.html'), S('3d-wealth-dark', '3d-wealth.html', { theme: 'dark' }),
  S('state-wealth-front', '3d-wealth.html', { q: 'view=front' }),
  S('state-wealth-below', '3d-wealth.html', { steps: [{ drag: [[700, 420], [640, 250]] }, { wait: 900 }, { expect: '__t.G().st.st.el < 0', label: '能从玻璃地板下面看负债' }] }),
  S('3d-wealth-1100', '3d-wealth.html', { w: 1100, h: 760 }),
  S('3d-goals', '3d-goals.html'), S('3d-goals-dark', '3d-goals.html', { theme: 'dark' }),
  S('state-goals-hover', '3d-goals.html', { steps: [{ hoverAt: objAt("__t.G().planets.find(p=>p.userData.g.id==='down').position") }, { wait: 450 }, { expect: "document.querySelector('#y-tip').classList.contains('on')", label: '悬停出目标卡' }] }),
  S('state-goals-detail', '3d-goals.html', { steps: [{ clickAt: objAt("__t.G().planets.find(p=>p.userData.g.id==='car').position") }, { wait: 1100 }, { expect: "__t.S0.sel === 'car'", label: '点击进入目标详情' }] }),
  S('state-goals-delay', '3d-goals.html', { q: 'delay=12' }),
  S('3d-goals-1100', '3d-goals.html', { w: 1100, h: 760 }),
];
const args = process.argv.slice(2);
const b = await launch();
let failed = 0;
async function run(s, outDir) {
  const p = await b.open('file://' + join(root, s.page) + '?reset=1&theme=' + s.theme + (s.q ? '&' + s.q : ''), { width: s.w, height: s.h, theme: s.theme });
  const fails = [];
  if (!(await p.waitReady())) fails.push('8s 内没有 __ready');
  await sleep(500);
  for (const st of s.steps) {
    try {
      if (st.wait) await sleep(st.wait);
      if (st.eval) await p.ev(st.eval);
      if (st.expect) { const ok = await p.ev(st.expect); if (!ok) fails.push('断言失败：' + (st.label || st.expect)); else console.log('   ✓ ' + (st.label || st.expect)); }
      if (st.drag) { const [[x0, y0], [x1, y1]] = st.drag; await p.mouse('mouseMoved', x0, y0); await p.mouse('mousePressed', x0, y0, { buttons: 1 }); for (let k = 1; k <= 18; k++) { await p.mouse('mouseMoved', x0 + (x1 - x0) * k / 18, y0 + (y1 - y0) * k / 18, { button: 'left', buttons: 1 }); await sleep(16); } await p.mouse('mouseReleased', x1, y1); }
      if (st.clickAt) { const q = await p.ev(st.clickAt); await p.mouse('mouseMoved', q.x, q.y); await sleep(60); await p.mouse('mousePressed', q.x, q.y, { buttons: 1 }); await p.mouse('mouseReleased', q.x, q.y); await sleep(200); }
      if (st.hoverAt) { const q = await p.ev(st.hoverAt); for (let k = 0; k < 4; k++) { await p.mouse('mouseMoved', q.x - 12 + k * 4, q.y); await sleep(40); } }
      if (st.wheel) { const [x, y, dy] = st.wheel; await p.cmd('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy }); }
    } catch (e) { fails.push('step 出错 ' + JSON.stringify(st).slice(0, 80) + ' ' + e.message); }
  }
  await sleep(s.settle ?? 700);
  writeFileSync(join(outDir, s.name + '.png'), await p.shot());
  const via = await p.ev('JSON.stringify(window.__three||null)').catch(() => 'null');
  const errs = p.errors.filter(e => !/GPU stall|GL Driver Message/.test(e));
  if (errs.length) fails.push(...errs);
  console.log((fails.length ? '✗ ' : '✓ ') + s.name + '  ' + via + (fails.length ? '\n   ' + fails.join('\n   ') : ''));
  if (fails.length) failed++;
  await p.close();
}
if (args[0] === '--smoke') {
  mkdirSync('/tmp/yunshu-v10-3d-smoke', { recursive: true });
  for (const theme of ['light', 'dark']) await run(S('smoke-' + args[1].replace('.html', '') + '-' + theme, args[1], { theme, q: args[2] || '' }), '/tmp/yunshu-v10-3d-smoke');
} else if (args[0] === '--perf') {
  const out = {};
  for (const page of ['3d-terrain.html', '3d-wealth.html', '3d-goals.html']) {
    for (const [w, h] of [[1440, 900], [1100, 760]]) {
      const p = await b.open('file://' + join(root, page) + '?reset=1', { width: w, height: h, dpr: 2 });
      await p.waitReady(); await sleep(600);
      const r = await p.ev('__perf(3000)');
      out[page + ' @' + w + '×' + h + ' DPR2'] = r; console.log(page, w + '×' + h, JSON.stringify(r));
      await p.close();
    }
  }
  const gpu = await (async () => { const p = await b.open('about:blank'); const g = await p.ev("(()=>{const c=document.createElement('canvas').getContext('webgl2');const d=c.getExtension('WEBGL_debug_renderer_info');return c.getParameter(d.UNMASKED_RENDERER_WEBGL)})()"); await p.close(); return g; })();
  writeFileSync(join(root, 'shots', 'perf.json'), JSON.stringify({ measuredAt: new Date().toISOString(), gpu, note: 'headless Chrome（--headless=new，ANGLE Metal），rAF 帧率受 60Hz 封顶；throughput = 连续渲染 120 帧后 readPixels 同步，测的是不封顶的渲染吞吐', results: out }, null, 2));
} else {
  const list = args.length ? SHOTS.filter(s => args.some(a => s.name.startsWith(a))) : SHOTS;
  mkdirSync(join(root, 'shots'), { recursive: true });
  for (const s of list) await run(s, join(root, 'shots'));
}
b.quit();
console.log(failed ? failed + ' 个场景有问题' : '全部通过');
process.exit(failed ? 1 : 0);
