// 云枢 UI-SYSTEM-V3 截图：真实 Go 预览服务器（SQLite 种子 / 空库），亮暗 × 桌面/手机，整页截图。
// 用法（在 web/ 下，先 bun run build:web）：
//   node tools/shoot-v3.mjs --out ../docs/shots-v3-baseline            # 种子数据
//   node tools/shoot-v3.mjs --out ../docs/shots-v3-baseline --empty    # 空库（--seed=false）
//   可选：--themes light,dark  --widths 1440,390  --routes overview,recurring  --viewport（只截首屏）  --format webp
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startGoPreviewServer } from "./preview-server.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const flag = (name) => args.includes(`--${name}`);

const outDir = resolve(opt("out", "/tmp/yunshu-shots-v3"));
const empty = flag("empty");
const viewportOnly = flag("viewport");
const themes = opt("themes", "light,dark").split(",").filter(Boolean);
const widths = opt("widths", "1440,390").split(",").map(Number).filter(Boolean);
const format = opt("format", "png"); // png | webp（webp 用于入库的基线/对比图，体积约为 png 的 1/6）
const ext = format === "webp" ? "webp" : "png";

// 8 个规范路由 + 各 Hub 的页签，文件名用 slug。
const ALL_ROUTES = [
  ["overview", "overview", "总览"],
  ["ledger", "ledger", "流水"],
  ["accounts", "accounts", "账户与净值"],
  ["investments", "investments", "投资"],
  ["recurring", "recurring-subs", "周期·订阅"],
  ["recurring?tab=loans", "recurring-loans", "周期·分期"],
  ["recurring?tab=goals", "recurring-goals", "周期·目标"],
  ["planning", "planning-cashflow", "规划·现金流"],
  ["planning?tab=manage", "planning-budgets", "规划·分类与预算"],
  ["planning?tab=rules", "planning-rules", "规划·归类规则"],
  ["agents", "agents", "Agent"],
  ["agents?tab=keys", "agents-keys", "Agent·密钥"],
  ["settings", "settings", "设置"],
];
const only = opt("routes", "");
const routes = only
  ? ALL_ROUTES.filter(([hash, slug]) => only.split(",").some((r) => r === slug || r === hash || slug.startsWith(r)))
  : ALL_ROUTES;

const CHROME =
  process.env.CHROME_BIN ||
  ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => existsSync(p));
if (!CHROME) throw new Error("找不到 Chrome，设置 CHROME_BIN");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(outDir, { recursive: true });

const server = await startGoPreviewServer({ webDir: ROOT, distDir: join(ROOT, "dist"), seed: !empty });
const base = server.baseUrl ?? server.url ?? server.base;
console.log(`预览服务器：${base}（${empty ? "空库" : "种子数据"}）`);

const port = 9600 + Math.floor(Math.random() * 300);
const profile = join(tmpdir(), `yunshu-shoot-v3-${port}`);
const chrome = spawn(
  CHROME,
  ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "--force-color-profile=srgb", "about:blank"],
  { stdio: "ignore" },
);

let wsUrl;
for (let i = 0; i < 80 && !wsUrl; i++) {
  try {
    wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl;
  } catch {
    await sleep(150);
  }
}
if (!wsUrl) {
  chrome.kill();
  await server.close();
  throw new Error("Chrome 起不来");
}

const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let seq = 0;
const pending = new Map();
const listeners = [];
ws.addEventListener("message", (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) p.rej(new Error(JSON.stringify(m.error)));
    else p.res(m.result);
  } else listeners.forEach((f) => f(m));
});
const send = (method, params = {}, sessionId) =>
  new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });

let failed = 0;
const written = [];
for (const theme of themes) {
  for (const width of widths) {
    const mobile = width < 600;
    for (const [hash, slug, label] of routes) {
      const { targetId } = await send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      const cmd = (m, p) => send(m, p, sessionId);
      const errs = [];
      const onMsg = (m) => {
        if (m.sessionId !== sessionId) return;
        if (m.method === "Runtime.exceptionThrown") errs.push(m.params.exceptionDetails.text);
        if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error")
          errs.push(`console.error: ${m.params.args.map((a) => a.value ?? a.description).join(" ")}`);
      };
      listeners.push(onMsg);
      await cmd("Runtime.enable");
      await cmd("Page.enable");
      await cmd("Emulation.setDeviceMetricsOverride", { width, height: mobile ? 844 : 900, deviceScaleFactor: 2, mobile });
      if (mobile) await cmd("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
      await cmd("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] });
      await cmd("Page.addScriptToEvaluateOnNewDocument", {
        source: `try { localStorage.setItem("yunshu.theme", ${JSON.stringify(theme)}); } catch {}`,
      });
      await cmd("Page.navigate", { url: `${base}/#/${hash}` });
      const ev = async (expression) =>
        (await cmd("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result.value;
      // 等首屏数据落位：骨架消失或最多 7 秒，再给入场/发牌动效 1.6 秒收尾。
      for (let t = 0; t < 35; t++) {
        await sleep(200);
        const busy = await ev(`document.querySelectorAll('[aria-busy="true"]').length`).catch(() => 1);
        const ready = await ev(`document.readyState === "complete" && !!document.querySelector("#main")`).catch(() => false);
        if (ready && busy === 0 && t >= 6) break;
      }
      await sleep(1600);
      let clip;
      if (!viewportOnly) {
        const h = await ev(`Math.max(document.documentElement.scrollHeight, document.body.scrollHeight)`).catch(() => 0);
        const height = Math.min(Math.max(h || 0, mobile ? 844 : 900), 9000);
        clip = { x: 0, y: 0, width, height, scale: 1 };
      }
      const shotOpts = format === "webp" ? { format: "webp", quality: 82 } : { format: "png" };
      const shot = await cmd("Page.captureScreenshot", clip ? { ...shotOpts, clip, captureBeyondViewport: true } : shotOpts);
      const file = join(outDir, `${slug}-${theme}-${width}${empty ? "-empty" : ""}.${ext}`);
      writeFileSync(file, Buffer.from(shot.data, "base64"));
      written.push(file);
      console.log(`${errs.length ? "ERR" : "OK "} ${label} ${theme} ${width}${empty ? " 空库" : ""} -> ${file}`);
      if (errs.length) {
        console.log(`   errors: ${errs.slice(0, 2).join(" | ")}`);
        failed++;
      }
      listeners.splice(listeners.indexOf(onMsg), 1);
      await send("Target.closeTarget", { targetId });
    }
  }
}

console.log(failed ? `FAILED_SHOTS=${failed}` : `ALL_SHOTS_OK ${written.length}`);
ws.close();
chrome.kill();
await server.close();
try {
  rmSync(profile, { recursive: true, force: true });
} catch {
  // ignore
}
process.exit(failed ? 1 : 0);
