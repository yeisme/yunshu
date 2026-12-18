// 真 CDP 截图：把云枢 8 个规范路由各截一张（1440×900 DPR2），无第三方依赖（Node 自带 WebSocket）。
// 用法：node tools/shoot-pages.mjs [--dark] [--route overview] [--out /tmp/pages]
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// 默认数据源用 web/dist 的静态构建，而不是 Vite dev server。
// 2026-11-25：Vite 在依赖图大改后可能尚未预构建完，固定等待 2.2s 会截到空壳（同一脚本同一路由，
// Vite 出 76KB 空图，dist 出 489KB 完整图）。要拍 dev server 就显式传 YUNSHU_BASE。
const BASE = process.env.YUNSHU_BASE || null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const args = process.argv.slice(2);
const dark = args.includes('--dark');
const only = args.includes('--route') ? args[args.indexOf('--route') + 1] : null;
const outDir = args.includes('--out') ? args[args.indexOf('--out') + 1] : '/tmp/pages';
const DIST_DIR = join(resolve(import.meta.dirname, '..'), 'dist');
const ROUTES = [['overview','总览'],['ledger','流水'],['accounts','账户与净值'],['investments','投资'],['recurring','周期与目标'],['planning','规划与工具'],['agents','Agent'],['settings','设置']];
const port = 9400 + Math.floor(Math.random() * 400);
const prof = '/tmp/yunshu-shot-' + port;
mkdirSync(outDir, { recursive: true });

// 静态 dist 服务：仅当未指定 YUNSHU_BASE 时启用
let distSrv = null;
let base = BASE;
if (!base) {
  const { createServer } = await import('node:http');
  const { existsSync, readFileSync } = await import('node:fs');
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
  distSrv = createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
    const f = join(DIST_DIR, p);
    if (!existsSync(f)) { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(readFileSync(join(DIST_DIR, 'index.html'))); }
    res.writeHead(200, { 'content-type': MIME[f.slice(f.lastIndexOf('.'))] || 'application/octet-stream' });
    res.end(readFileSync(f));
  });
  await new Promise(r => distSrv.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + distSrv.address().port;
  console.log('数据源: web/dist 静态构建 ->', base, '（要拍 dev server 请传 YUNSHU_BASE）');
}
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
  await cmd('Page.navigate', { url: base + '/#/' + route });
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
if (distSrv) distSrv.close();
ws.close(); chrome.kill();
