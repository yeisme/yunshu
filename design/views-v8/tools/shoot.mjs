// 真 CDP 截图 + 交互冒烟：headless Chrome，1440×900，DPR 2。无第三方依赖（Node 22+ 自带 WebSocket）。
// 用法：node tools/shoot.mjs                 → 按 SHOTS 全拍到 shots/
//       node tools/shoot.mjs ledger-table     → 只拍名字以此开头的
//       node tools/shoot.mjs --smoke x.html   → 只测脚本错误（亮/暗各一次），图存 /tmp
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const port = 9300 + Math.floor(Math.random() * 600);
const prof = '/tmp/yunshu-v8-chrome-' + port;

// 每个场景：page、theme、可选 steps（真实输入事件或页面内脚本）
const S = (name, page, theme, steps = [], extra = '') => ({ name, page, theme, steps, extra });
export const SHOTS = [
  S('ledger-table', 'ledger-table.html', 'light'),
  S('ledger-table-dark', 'ledger-table.html', 'dark'),
  S('ledger-board', 'ledger-board.html', 'light'),
  S('ledger-board-dark', 'ledger-board.html', 'dark'),
  S('ledger-calendar', 'ledger-calendar.html', 'light'),
  S('ledger-calendar-dark', 'ledger-calendar.html', 'dark'),
  S('ledger-gantt', 'ledger-gantt.html', 'light'),
  S('ledger-gantt-dark', 'ledger-gantt.html', 'dark'),
  S('view-switcher', 'view-switcher.html', 'light'),
  S('view-switcher-dark', 'view-switcher.html', 'dark'),
  S('3d-spend', '3d-spend.html', 'light'),
  S('3d-spend-dark', '3d-spend.html', 'dark'),
  S('3d-portfolio', '3d-portfolio.html', 'light'),
  S('3d-portfolio-dark', '3d-portfolio.html', 'dark'),
];
let STATE_SHOTS = [];
try { STATE_SHOTS = (await import('./states.mjs')).STATES || []; } catch (e) { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; }

const args = process.argv.slice(2);
let list = [...SHOTS, ...STATE_SHOTS];
let outDir = join(root, 'shots');
if (args[0] === '--smoke') { list = ['light', 'dark'].map(t => S('smoke-' + args[1].replace('.html', '') + '-' + t, args[1], t)); outDir = '/tmp/yunshu-v8-smoke'; }
else if (args.length) list = list.filter(s => args.some(a => s.name.startsWith(a)));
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
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  await cmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: s.theme }] });
  const url = 'file://' + join(root, s.page) + '?reset=1&theme=' + s.theme + (s.extra ? '&' + s.extra : '');
  await cmd('Page.navigate', { url });
  const ev = async expr => (await cmd('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result.value;
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) { await sleep(100); ready = await ev('window.__ready === true').catch(() => false); }
  if (!ready) errors.push('页面 5s 内没有设置 window.__ready');
  // steps：{eval}、{key,mods}、{type}、{click:sel}、{mouse:[[type,x,y]...]}、{wait}
  const box = async sel => ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return null;const r=e.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2,w:r.width,h:r.height}})()`);
  for (const st of s.steps) {
    try {
      if (st.wait) await sleep(st.wait);
      if (st.eval) { const v = await ev(st.eval); if (st.expect !== undefined && v !== st.expect) errors.push('断言失败 ' + st.eval + ' → ' + JSON.stringify(v) + '，期望 ' + JSON.stringify(st.expect)); }
      if (st.click) { const b = await box(st.click); if (!b) { errors.push('找不到 ' + st.click); continue; } for (const t of ['mouseMoved', 'mousePressed', 'mouseReleased']) await cmd('Input.dispatchMouseEvent', { type: t, x: b.x + (st.dx || 0), y: b.y + (st.dy || 0), button: 'left', clickCount: st.count || 1 }); await sleep(st.after ?? 250); }
      if (st.hover) { const b = await box(st.hover); if (!b) { errors.push('找不到 ' + st.hover); continue; } for (let k = 0; k < 4; k++) { await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x - 30 + k * 10 + (st.dx || 0), y: b.y + (st.dy || 0) }); await sleep(40); } await sleep(st.after ?? 700); }
      if (st.mouse) for (const [type, x, y, after] of st.mouse) { await cmd('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 }); await sleep(after ?? 16); }
      if (st.drag) { const a = await box(st.drag.from); if (!a) { errors.push('找不到 ' + st.drag.from); continue; } const b = st.drag.to ? await box(st.drag.to) : { x: a.x + (st.drag.dx || 0), y: a.y + (st.drag.dy || 0) }; const ax = a.x + (st.drag.ox || 0), ay = a.y + (st.drag.oy || 0); await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: ax, y: ay }); await cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: ax, y: ay, button: 'left', buttons: 1, clickCount: 1 }); for (let k = 1; k <= 12; k++) { await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: ax + (b.x - a.x) * k / 12, y: ay + (b.y - a.y) * k / 12, button: 'left', buttons: 1 }); await sleep(20); } if (!st.drag.hold) await cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', buttons: 0, clickCount: 1 }); await sleep(st.after ?? 350); }
      if (st.dnd) { // HTML5 拖拽：拦截原生拖拽 → 用 Input.dispatchDragEvent 送 dragEnter/dragOver/drop（与 puppeteer 同法）
        const a = await box(st.dnd.from), b = await box(st.dnd.to); if (!a || !b) { errors.push('找不到 ' + JSON.stringify(st.dnd)); continue; }
        await cmd('Input.setInterceptDrags', { enabled: true });
        let data = null; const got = new Promise(res => { const f = m => { if (m.sessionId === sessionId && m.method === 'Input.dragIntercepted') { data = m.params.data; listeners.splice(listeners.indexOf(f), 1); res(); } }; listeners.push(f); setTimeout(res, 1500); });
        await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y });
        await cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', buttons: 1, clickCount: 1 });
        for (let k = 1; k <= 6; k++) await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x + (b.x - a.x) * k / 6, y: a.y + (b.y - a.y) * k / 6, button: 'left', buttons: 1 });
        await got; if (!data) { errors.push('没有拦截到拖拽（dragstart 未触发？）'); continue; }
        await cmd('Input.dispatchDragEvent', { type: 'dragEnter', x: b.x, y: b.y, data });
        for (let k = 0; k < 3; k++) { await cmd('Input.dispatchDragEvent', { type: 'dragOver', x: b.x, y: b.y + k, data }); await sleep(60); }
        if (st.dnd.hold) { await sleep(st.after ?? 300); continue; }
        await cmd('Input.dispatchDragEvent', { type: 'drop', x: b.x, y: b.y + 2, data });
        await cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', buttons: 0, clickCount: 1 });
        await cmd('Input.setInterceptDrags', { enabled: false });
        await sleep(st.after ?? 450);
      }
      if (st.type) { for (const ch of st.type) await cmd('Input.insertText', { text: ch }); await sleep(80); }
      if (st.key) { const K = { Enter: [13, '\r'], Escape: [27, ''], Tab: [9, ''], ArrowDown: [40, ''], ArrowUp: [38, ''], ArrowLeft: [37, ''], ArrowRight: [39, ''], ' ': [32, ' '], Backspace: [8, ''] }; const [code, text] = K[st.key] || [st.key.toUpperCase().charCodeAt(0), st.mods ? '' : st.key]; const modifiers = (st.mods || []).reduce((m, x) => m | ({ alt: 1, ctrl: 2, meta: 4, shift: 8 }[x]), 0); for (let n = 0; n < (st.times || 1); n++) { await cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: st.key, code: st.code, windowsVirtualKeyCode: code, text: text || undefined, unmodifiedText: text || undefined, modifiers }); await cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: st.key, windowsVirtualKeyCode: code, modifiers }); await sleep(st.gap ?? 60); } await sleep(st.after ?? 200); }
    } catch (e) { errors.push('step 出错 ' + JSON.stringify(st) + ' ' + e.message); }
  }
  await sleep(s.settle ?? 450);
  const shot = await cmd('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(outDir, s.name + '.png'), Buffer.from(shot.data, 'base64'));
  const overflow = await ev('document.documentElement.scrollWidth > innerWidth');
  if (overflow) errors.push('页面横向溢出');
  console.log((errors.length ? '✗ ' : '✓ ') + s.name + (errors.length ? '\n   ' + errors.join('\n   ') : ''));
  if (errors.length) failed++;
  listeners.splice(listeners.indexOf(onMsg), 1);
  await send('Target.closeTarget', { targetId });
}
ws.close(); chrome.kill();
try { rmSync(prof, { recursive: true, force: true }); } catch {}
console.log(failed ? failed + ' 个场景有问题' : '全部通过', '→', outDir);
process.exit(failed ? 1 : 0);
