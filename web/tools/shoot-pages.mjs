// 真 CDP 截图：把云枢 6 个页面各截一张（1440×900 DPR2），无第三方依赖（Node 自带 WebSocket）。
// 用法：node tools/shoot-pages.mjs [--dark] [--route today] [--out /tmp/pages]
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = process.env.YUNSHU_BASE || 'http://localhost:5173';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const args = process.argv.slice(2);
const dark = args.includes('--dark');
const only = args.includes('--route') ? args[args.indexOf('--route') + 1] : null;
const outDir = args.includes('--out') ? args[args.indexOf('--out') + 1] : '/tmp/pages';
const ROUTES = [['today','今日'],['ledger','账本'],['goals','目标'],['balance','资产负债'],['subs','订阅'],['settings','设置']];
const port = 9400 + Math.floor(Math.random() * 400);
const prof = '/tmp/yunshu-shot-' + port;
mkdirSync(outDir, { recursive: true });

const chrome = spawn(CHROME, ['--headless=new','--remote-debugging-port='+port,'--user-data-dir='+prof,'--no-first-run','--no-default-browser-check','--hide-scrollbars','--force-color-profile=srgb','about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 80 && !wsUrl; i++) { try { wsUrl = (await (await fetch('http://127.0.0.1:'+port+'/json/version')).json()).webSocketDebuggerUrl; } catch { await sleep(150); } }
if (!wsUrl) { chrome.kill(); throw new Error('Chrome 起不来'); }
const ws = new WebSocket(wsUrl);
await new Promise(r => ws.addEventListener('open', r, { once: true }));
let seq = 0; const pend = new Map(); const listeners = [];
ws.addEventListener('message', ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); } else listeners.forEach(f => f(m)); });
const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; pend.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params, sessionId })); });

const list = only ? ROUTES.filter(r => r[0] === only) : ROUTES;
let failed = 0;
for (const [route, label] of list) {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const cmd = (m, p) => send(m, p, sessionId);
  const errs = [];
  const onMsg = m => { if (m.sessionId !== sessionId) return; if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.text); if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errs.push('console.error: ' + m.params.args.map(a => a.value ?? a.description).join(' ')); };
  listeners.push(onMsg);
  await cmd('Runtime.enable'); await cmd('Page.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  await cmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
  await cmd('Page.navigate', { url: BASE + '/#/' + route });
  await sleep(2200);
  const ev = async expr => (await cmd('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result.value;
  const text = await ev('document.body.innerText.slice(0,200)').catch(() => '');
  const shot = await cmd('Page.captureScreenshot', { format: 'png' });
  const file = `${outDir}/${route}${dark ? '-dark' : ''}.png`;
  const { writeFileSync } = await import('node:fs');
  writeFileSync(file, Buffer.from(shot.data, 'base64'));
  console.log(`${errs.length ? 'ERR' : 'OK '} ${route}(${label}) -> ${file}`);
  if (errs.length) { console.log('   errors:', errs.slice(0,2).join(' | ')); failed++; }
  console.log('   text:', String(text).replace(/\n/g,' / ').slice(0,110));
  listeners.splice(listeners.indexOf(onMsg), 1);
}
console.log(failed ? `FAILED_ROUTES=${failed}` : 'ALL_ROUTES_OK');
ws.close(); chrome.kill();
