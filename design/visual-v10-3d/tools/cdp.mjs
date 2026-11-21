// 极简 CDP 客户端：起 headless Chrome（真 GPU/ANGLE 渲染 WebGL），开页、执行脚本、发真实输入事件、截图。无第三方依赖（Node 22+ 自带 WebSocket）。
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function launch(extraArgs = []) {
  const port = 9300 + Math.floor(Math.random() * 600);
  const prof = '/tmp/yunshu-v10-3d-chrome-' + port;
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=' + port, '--user-data-dir=' + prof, '--no-first-run', '--no-default-browser-check',
    '--hide-scrollbars', '--force-color-profile=srgb', '--allow-file-access-from-files', '--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=metal',
    '--enable-unsafe-swiftshader', ...extraArgs, 'about:blank'], { stdio: 'ignore' });
  let wsUrl;
  for (let i = 0; i < 80 && !wsUrl; i++) { try { wsUrl = (await (await fetch('http://127.0.0.1:' + port + '/json/version')).json()).webSocketDebuggerUrl; } catch { await sleep(150); } }
  if (!wsUrl) { chrome.kill(); throw new Error('Chrome 没起来'); }
  const ws = new WebSocket(wsUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));
  let seq = 0; const pend = new Map(); const listeners = [];
  ws.addEventListener('message', ev => { const m = JSON.parse(ev.data); if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); } else listeners.forEach(f => f(m)); });
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; pend.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  async function open(url, { width = 1440, height = 900, dpr = 2, theme = 'light', offline = false } = {}) {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    const cmd = (m, p) => send(m, p, sessionId);
    const errors = [], logs = [];
    const onMsg = m => {
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
      if (m.method === 'Runtime.consoleAPICalled') { const t = m.params.args.map(a => a.value ?? a.description).join(' '); (m.params.type === 'error' ? errors : logs).push((m.params.type === 'error' ? 'console.error: ' : '') + t); }
    };
    listeners.push(onMsg);
    await cmd('Runtime.enable'); await cmd('Page.enable');
    if (offline) { await cmd('Network.enable'); await cmd('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }); }
    await cmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: dpr, mobile: false });
    await cmd('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
    await cmd('Page.navigate', { url });
    const ev = async expr => { const r = await cmd('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
    const mouse = (type, x, y, o = {}) => cmd('Input.dispatchMouseEvent', { type, x, y, button: o.button ?? (type === 'mouseMoved' && !o.buttons ? 'none' : 'left'), buttons: o.buttons ?? 0, clickCount: o.clickCount ?? 1, deltaX: o.deltaX, deltaY: o.deltaY });
    const key = (k, code, text) => cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: k, windowsVirtualKeyCode: code, text }).then(() => cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: k, windowsVirtualKeyCode: code }));
    const shot = async () => Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).data, 'base64');
    const close = async () => { listeners.splice(listeners.indexOf(onMsg), 1); await send('Target.closeTarget', { targetId }); };
    const waitReady = async (expr = 'window.__ready === true', ms = 8000) => { for (let t = 0; t < ms; t += 100) { await sleep(100); if (await ev(expr).catch(() => false)) return true; } return false; };
    return { cmd, ev, mouse, key, shot, close, errors, logs, waitReady };
  }
  const quit = () => { ws.close(); chrome.kill(); try { rmSync(prof, { recursive: true, force: true }); } catch {} };
  return { open, quit };
}
