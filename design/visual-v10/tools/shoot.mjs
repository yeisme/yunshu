// 真 CDP 截图 + 冒烟：headless Chrome，DPR 2，无第三方依赖（Node 22+ 自带 WebSocket）。
// 用法：node tools/shoot.mjs            → 按 SHOTS 全拍到 shots/
//       node tools/shoot.mjs goals      → 只拍名字以此开头的
//       node tools/shoot.mjs --tmp goals → 拍到 /tmp/yunshu-v10-smoke（自查用，不进仓库）
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const port = 9300 + Math.floor(Math.random() * 600);
const prof = '/tmp/yunshu-v10-chrome-' + port;
const S = (name, page, w, h, theme = 'light', steps = [], hash = '') => ({ name, page, w, h, theme, steps, hash });
// 滑块：真实鼠标拖动（按下 → 移动 → 松开），断言达成日文字变了
const drag = (frac) => ({ drag: { sel: '#pace', frac } });
export const SHOTS = [
  S('goals-1440x900', 'goals.html', 1440, 900),
  S('goals-dark', 'goals.html', 1440, 900, 'dark'),
  S('goals-real', 'goals.html', 1440, 900, 'light', [{ click: '.seg[data-seg=mode] [data-v=real]' }, { eval: "getComputedStyle(document.getElementById('realView')).display!=='none'", expect: true }]),
  S('goal-detail-1440x900', 'goal-detail.html', 1440, 900),
  S('goal-detail-dark', 'goal-detail.html', 1440, 900, 'dark'),
  S('goal-detail-1100x760', 'goal-detail.html', 1100, 760),
  S('goal-detail-slider', 'goal-detail.html', 1440, 900, 'light', [
    { eval: "window.__d0=document.getElementById('oDate').textContent;true", expect: true },
    { scroll: '#sliderCard' }, drag(0.86),
    { eval: "document.getElementById('oDate').textContent!==window.__d0", expect: true }]),
  S('goal-detail-car', 'goal-detail.html', 1440, 900, 'light', [], '#car'),
  S('goal-detail-trip-dark', 'goal-detail.html', 1440, 900, 'dark', [], '#trip'),
  S('assets-liabilities-1440x900', 'assets-liabilities.html', 1440, 900),
  S('assets-liabilities-dark', 'assets-liabilities.html', 1440, 900, 'dark'),
  S('investment-plan-1440x900', 'investment-plan.html', 1440, 900),
  S('investment-plan-dark', 'investment-plan.html', 1440, 900, 'dark'),
  S('timeline-1440x900', 'timeline.html', 1440, 900),
  S('timeline-dark', 'timeline.html', 1440, 900, 'dark'),
  S('timeline-carfirst', 'timeline.html', 1440, 900, 'light', [{ click: '.seg[data-seg=sc] [data-v=carFirst]' }, { eval: "document.body.dataset.sc==='carFirst'", expect: true }]),
];
const args = process.argv.slice(2);
let outDir = join(root, 'shots'), list = SHOTS;
if (args[0] === '--tmp') { outDir = '/tmp/yunshu-v10-smoke'; args.shift(); }
if (args.length) list = list.filter(s => args.some(a => s.name.startsWith(a)));
mkdirSync(outDir, { recursive: true });
const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + prof, '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--force-color-profile=srgb', '--allow-file-access-from-files', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 80 && !wsUrl; i++) { try { wsUrl = (await (await fetch('http://127.0.0.1:' + port + '/json/version')).json()).webSocketDebuggerUrl; } catch { await sleep(150); } }
if (!wsUrl) { chrome.kill(); throw new Error('Chrome 没起来'); }
const ws = new WebSocket(wsUrl);
await new Promise(r => ws.addEventListener('open', r, { once: true }));
let seq = 0; const pend = new Map(); const listeners = [];
ws.addEventListener('message', ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); } else listeners.forEach(f => f(m)); });
const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; pend.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
let failed = 0;
for (const s of list) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const cmd = (m, p) => send(m, p, sessionId);
  const errors = [];
  const onMsg = m => { if (m.sessionId !== sessionId) return; if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text); if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console.error: ' + m.params.args.map(a => a.value ?? a.description).join(' ')); };
  listeners.push(onMsg);
  await cmd('Runtime.enable'); await cmd('Page.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: s.w, height: s.h, deviceScaleFactor: 2, mobile: false });
  await cmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: s.theme }] });
  await cmd('Page.navigate', { url: 'file://' + join(root, s.page) + s.hash });
  const ev = async expr => (await cmd('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result.value;
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) { await sleep(80); ready = await ev('window.__ready === true').catch(() => false); }
  if (!ready) errors.push('页面 8s 内没有设置 window.__ready');
  const box = async sel => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;const r=e.getBoundingClientRect();return {x:r.left,y:r.top,w:r.width,h:r.height}})()`);
  for (const st of s.steps) {
    try {
      if (st.wait) await sleep(st.wait);
      if (st.scroll) { await ev(`document.querySelector(${JSON.stringify(st.scroll)}).scrollIntoView({block:'center'})`); await sleep(250); }
      if (st.click) { const b = await box(st.click); if (!b) { errors.push('找不到 ' + st.click); continue; } const x = b.x + b.w / 2, y = b.y + b.h / 2; for (const t of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cmd('Input.dispatchMouseEvent', { type: t, x, y, button: 'left', clickCount: 1 }); await sleep(st.after ?? 350); }
      if (st.drag) { // 从滑块当前位置拖到 frac 处：真实的 mousePressed → mouseMoved×N → mouseReleased
        const b = await box(st.drag.sel); if (!b) { errors.push('找不到 ' + st.drag.sel); continue; }
        const cur = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(st.drag.sel)});return (e.value-e.min)/(e.max-e.min)})()`);
        const pad = 11, X = f => b.x + pad + (b.w - 2 * pad) * f, y = b.y + b.h / 2;
        await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: X(cur), y });
        await cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: X(cur), y, button: 'left', buttons: 1, clickCount: 1 });
        for (let k = 1; k <= 14; k++) { await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: X(cur + (st.drag.frac - cur) * k / 14), y, button: 'left', buttons: 1 }); await sleep(25); }
        await cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: X(st.drag.frac), y, button: 'left', buttons: 0, clickCount: 1 }); await sleep(400);
      }
      if (st.eval) { const v = await ev(st.eval); if (st.expect !== undefined && v !== st.expect) errors.push('断言失败 ' + st.eval + ' → ' + JSON.stringify(v)); }
    } catch (e) { errors.push('step 出错 ' + JSON.stringify(st) + ' ' + e.message); }
  }
  await sleep(450);
  const shot = await cmd('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(outDir, s.name + '.png'), Buffer.from(shot.data, 'base64'));
  const ov = await ev(`(()=>{const o=[];document.querySelectorAll('.scroll,.flow,.card').forEach(e=>{if(e.scrollWidth>e.clientWidth+1&&getComputedStyle(e).overflowX!=='auto')o.push((e.className||e.tagName)+':'+e.scrollWidth+'>'+e.clientWidth)});if(document.documentElement.scrollWidth>innerWidth)o.push('document');return o.slice(0,4)})()`);
  if (ov && ov.length) errors.push('横向溢出 ' + ov.join(' , '));
  console.log((errors.length ? '✗ ' : '✓ ') + s.name + (errors.length ? '\n   ' + errors.join('\n   ') : ''));
  if (errors.length) failed++;
  listeners.splice(listeners.indexOf(onMsg), 1);
  await send('Target.closeTarget', { targetId });
}
ws.close(); chrome.kill();
try { rmSync(prof, { recursive: true, force: true }); } catch {}
console.log(failed ? failed + ' 个场景有问题' : '全部通过', '→', outDir);
process.exit(failed ? 1 : 0);
