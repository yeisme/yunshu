// 无依赖 CDP 截图：事业页 4 态（月报导出 / 归因编辑 / 未归因 / 空态）。
// 用法：node tools/shoot-venture.mjs [--out ../../docs/shots-v51a]
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";

const CHROME = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const ROOT = resolve(import.meta.dirname, "..");
const DIST = join(ROOT, "dist");
const args = process.argv.slice(2);
const OUT = args.includes("--out") ? resolve(args[args.indexOf("--out") + 1]) : resolve(ROOT, "../../docs/shots-v51a");
mkdirSync(OUT, { recursive: true });

const MIME = { ".html":"text/html; charset=utf-8", ".js":"text/javascript; charset=utf-8", ".mjs":"text/javascript; charset=utf-8", ".css":"text/css; charset=utf-8", ".json":"application/json; charset=utf-8", ".svg":"image/svg+xml", ".png":"image/png", ".ico":"image/x-icon", ".woff2":"font/woff2" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const srv = createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]);
  if (p === "/") p = "/index.html";
  const f = join(DIST, p);
  if (!existsSync(f)) { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(readFileSync(join(DIST, "index.html"))); }
  res.writeHead(200, { "content-type": MIME[extname(f)] || "application/octet-stream" });
  res.end(readFileSync(f));
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const PORT = srv.address().port;

const CDP = 9800 + Math.floor(Math.random() * 150);
const PROFILE = `/tmp/yunshu-shoot-venture-${CDP}`;
const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${CDP}`, `--user-data-dir=${PROFILE}`, "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "--force-color-profile=srgb", "about:blank"], { stdio: "ignore" });

let wsUrl;
for (let i = 0; i < 100 && !wsUrl; i++) {
  try { wsUrl = (await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json()).webSocketDebuggerUrl; } catch { await sleep(150); }
}
if (!wsUrl) { chrome.kill(); srv.close(); throw new Error("Chrome 起不来"); }
const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let seq = 0; const pend = new Map();
ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); } });
const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; pend.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params, sessionId })); });

const { targetId } = await send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
const cmd = (m, p) => send(m, p, sessionId);
await cmd("Page.enable"); await cmd("Runtime.enable");

const shots = [];
async function shot(name, { width = 1440, height = 900, dark = false, act = null } = {}) {
  await cmd("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
  await cmd("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }] });
  await cmd("Page.navigate", { url: `http://127.0.0.1:${PORT}/#/ventures` });
  await sleep(1800);
  if (act) { await cmd("Runtime.evaluate", { expression: act, awaitPromise: true }); await sleep(900); }
  const { data } = await cmd("Page.captureScreenshot", { format: "png" });
  const file = join(OUT, name);
  writeFileSync(file, Buffer.from(data, "base64"));
  shots.push(name);
  console.log(`SHOT ${name}`);
}

// 1. 月报导出按钮所在视图
await shot("venture-month-report-export.png");
// 2. 归因编辑（点第一张事业卡进详情）
await shot("venture-attribution-edit.png", {
  act: `(() => { const b=[...document.querySelectorAll("button")].find(x=>x.textContent&&x.textContent.includes("明细")); if(b) b.click(); return true; })()`,
});
// 3. 未归因提示（同详情页，滚到关联清单）
await shot("venture-unattributed.png", {
  act: `(() => { const b=[...document.querySelectorAll("button")].find(x=>x.textContent&&x.textContent.includes("明细")); if(b) b.click(); return true; })()`,
});
// 4. 空态
await shot("venture-empty.png", { act: `(() => { const b=[...document.querySelectorAll("button")].find(x=>x.textContent&&x.textContent.includes("演示数据")); if(b) b.click(); return true; })()` });

ws.close(); chrome.kill(); srv.close();
console.log(`TOTAL=${shots.length} OUT=${OUT}`);
