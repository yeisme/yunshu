// 同步冲突审阅界面专项审计 + 截图（无依赖 CDP，与 a11y / layout / mobile 审计同一套起服务方式）
//   数据：浏览器预览在 ?dataset=real 回放真实 Go 两设备往返跑出的 5 条冲突（src/lib/sync-conflicts-preview.json）
//   桌面 1440：设置行未读数 / 侧栏角标 → 打开抽屉（640px）→ 逐字段三方对比 → 接受现状 → 刷新后仍在（持久化）
//             → 标为未读 → 全部接受 → 角标消失；Esc 关闭焦点回到入口；抽屉内无障碍结构与横向溢出
//   窄屏 390 / 360：「更多」角标 → 抽屉直达 → 窄屏布局（表头隐藏、每格自带标签）→ 越界 / 挤压 / 触控热区 / 横滑
//   演示数据集：与 Go 一致不参与同步，无角标
// 用法：node tools/conflict-audit.mjs [--shots DIR] [--base URL] [--verbose]
// 只有全部检查通过才打印 CONFLICT_AUDIT_PASS；任何一项失败打印 CONFLICT_AUDIT_FAIL 并以 1 退出。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";

const CHROME = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const ROOT = resolve(import.meta.dirname, "..");
const DIST_DIR = join(ROOT, "dist");
const args = process.argv.slice(2);
const argVal = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
const shotsDir = argVal("--shots") ? resolve(process.cwd(), argVal("--shots")) : null;
const verbose = args.includes("--verbose");
const ACK_KEY = "yunshu.sync.conflictAcks.v1";
const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startDistServer() {
  if (!existsSync(join(DIST_DIR, "index.html"))) throw new Error(`Missing ${DIST_DIR}/index.html. Run "bun run build:web" first.`);
  const server = createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
    let filePath = join(DIST_DIR, urlPath === "/" ? "index.html" : urlPath);
    if (!existsSync(filePath) || statSync(filePath).isDirectory()) filePath = join(DIST_DIR, "index.html");
    res.writeHead(200, { "Content-Type": MIME[extname(filePath)] || "application/octet-stream" });
    res.end(readFileSync(filePath));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

async function launchCdp() {
  let profileDir = null;
  let chrome = null;
  let wsUrl = process.env.YUNSHU_CHROME_WS || null;
  if (!wsUrl) {
    profileDir = `/tmp/yunshu-conflict-${process.pid}-${Date.now()}`;
    mkdirSync(profileDir, { recursive: true });
    chrome = spawn(
      CHROME,
      [
        "--headless=new",
        "--remote-debugging-port=0",
        `--user-data-dir=${profileDir}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--hide-scrollbars",
        "--force-color-profile=srgb",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
        "--disable-backgrounding-occluded-windows",
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    wsUrl = await new Promise((ok, fail) => {
      let buf = "";
      const timer = setTimeout(() => fail(new Error(`Timed out waiting for DevTools. ${buf.slice(-300)}`)), 15000);
      chrome.stderr.on("data", (c) => {
        buf += c.toString("utf8");
        const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) {
          clearTimeout(timer);
          ok(m[1]);
        }
      });
      chrome.once("exit", (code) => {
        clearTimeout(timer);
        fail(new Error(`Chrome exited early (code=${code}). ${buf.slice(-300)}`));
      });
    });
  }
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let seq = 0;
  const pending = new Map();
  const listeners = [];
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
    } else for (const fn of listeners) fn(msg);
  });
  const send = (method, params = {}, sessionId, timeoutMs = 45000) =>
    new Promise((res, rej) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        rej(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve: (v) => (clearTimeout(timer), res(v)), reject: (e) => (clearTimeout(timer), rej(e)) });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  return {
    send,
    listeners,
    close() {
      try {
        ws.close();
      } catch {}
      if (!chrome) return;
      try {
        chrome.kill();
      } catch {}
      for (let i = 0; i < 6; i++) {
        try {
          rmSync(profileDir, { recursive: true, force: true });
          break;
        } catch {
          const until = Date.now() + 150;
          while (Date.now() < until) {}
        }
      }
    },
  };
}

// ---- 页面内度量 ----
const PAGE_LIB = String.raw`
  const EPS = 0.5;
  const vw = document.documentElement.clientWidth;
  const visible = (el) => { const r = el.getBoundingClientRect(); if (r.width < 1.5 || r.height < 1.5) return false; const cs = getComputedStyle(el); return cs.display !== "none" && cs.visibility !== "hidden"; };
  const describe = (el) => { const tid = el.getAttribute("data-testid"); const t = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 20); return el.tagName.toLowerCase() + (tid ? '[' + tid + ']' : '') + (t ? ' "' + t + '"' : ''); };
  const lineContainer = (el) => { let c = el; while (c && c.parentElement && getComputedStyle(c).display.startsWith("inline") && !getComputedStyle(c).display.startsWith("inline-")) c = c.parentElement; return c; };
  // 与 mobile-audit 同口径的挤压文本：一字一行 / 窄柱堆字 / 省略到不足 2 个字
  const squeezed = (scope) => {
    const hits = []; const seen = new Set(); const range = document.createRange();
    const tw = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      const chars = [...(n.textContent || "").replace(/\s+/g, "")];
      if (chars.length < 2) continue;
      const el = n.parentElement;
      if (!el || el.closest("svg") || !visible(el) || el.closest(".sr-only")) continue;
      const box = lineContainer(el);
      if (!box || seen.has(box)) continue;
      const cs = getComputedStyle(el); const fs = parseFloat(cs.fontSize) || 14; const bcs = getComputedStyle(box);
      const cw = box.clientWidth - (parseFloat(bcs.paddingLeft) || 0) - (parseFloat(bcs.paddingRight) || 0);
      range.selectNodeContents(n);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
      if (!rects.length) continue;
      const tops = []; for (const r of rects) if (!tops.some((t) => Math.abs(t - r.top) < 3)) tops.push(r.top);
      if ((tops.length >= 2 && cw < fs * 3.2) || (tops.length >= 3 && cw < fs * 6)) { seen.add(box); hits.push(describe(el) + " " + tops.length + "行/容器" + Math.round(cw) + "px"); }
      else if (cs.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1 && el.clientWidth < fs * 2.2) { seen.add(box); hits.push(describe(el) + " 省略到" + el.clientWidth + "px"); }
    }
    return hits;
  };
  const TAP_SEL = "a[href], button, input:not([type='hidden']), select, textarea, summary, [role='button'], [role='tab'], [role='radio'], [role='checkbox'], [tabindex]:not([tabindex='-1'])";
  const smallTaps = (scope) => [...scope.querySelectorAll(TAP_SEL)].filter((el) => visible(el) && !el.closest("[aria-hidden='true']")).filter((el) => { const r = el.getBoundingClientRect(); return Math.min(r.width, r.height) < 24 - 0.01; }).map((el) => { const r = el.getBoundingClientRect(); return describe(el) + " " + Math.round(r.width) + "×" + Math.round(r.height); });
  const overflowIn = (scope) => {
    const out = []; const sr = scope.getBoundingClientRect();
    for (const el of scope.querySelectorAll("*")) {
      if (el.parentElement && el.parentElement.closest("svg")) continue;
      if (!visible(el) || el.closest(".sr-only")) continue;
      const r = el.getBoundingClientRect();
      if (r.right > Math.min(vw, sr.right) + EPS || r.left < Math.max(0, sr.left) - EPS) out.push(describe(el) + " [" + Math.round(r.left) + "→" + Math.round(r.right) + "]");
    }
    const hscroll = [scope, ...scope.querySelectorAll("*")].filter((el) => visible(el) && el.scrollWidth > el.clientWidth + 1 && /(auto|scroll|hidden)/.test(getComputedStyle(el).overflowX)).map(describe);
    return { out, hscroll };
  };
`;

const SHEET_EXPR = `(() => {
  ${PAGE_LIB}
  const review = document.querySelector('[data-testid="conflict-review"]');
  if (!review) return { found: false };
  const sheet = review.closest('[data-slot="sheet-content"]');
  const sr = sheet.getBoundingClientRect();
  const cards = [...review.querySelectorAll('[data-testid^="conflict-card-conf"]')];
  const expanded = cards.filter((c) => c.getAttribute("data-expanded") === "true");
  const rows = expanded.flatMap((c) => [...c.querySelectorAll('[data-testid^="conflict-field-"][role="row"]')]);
  const rowChecks = rows.map((row) => {
    const cells = [...row.querySelectorAll('[role="cell"]')];
    const sides = cells.map((c) => c.getAttribute("data-side"));
    const outcomes = cells.map((c) => c.getAttribute("data-outcome"));
    const kept = outcomes.filter((o) => o === "kept").length;
    const over = outcomes.filter((o) => o === "overwritten").length;
    const texts = cells.map((c) => c.querySelector("span[title], span:last-child > span")?.textContent?.trim() || c.textContent.trim());
    return { field: row.getAttribute("data-testid").replace("conflict-field-", ""), ok: cells.length === 3 && sides[0] === "base" && sides.includes("local") && sides.includes("remote") && kept === 1 && over === 1, texts };
  });
  const header = expanded[0]?.querySelector('[role="table"] > [role="row"]:first-child');
  const headerShown = header ? getComputedStyle(header).display !== "none" : false;
  const cellLabelShown = expanded[0] ? [...expanded[0].querySelectorAll('[role="cell"] > span:first-child')].some((s) => getComputedStyle(s).display !== "none") : false;
  const firstDeviceHeader = header ? (header.children[2]?.textContent || "").trim() : "";
  const levels = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6")].map((el) => Number(el.tagName.slice(1)));
  let skips = 0; for (let i = 1; i < levels.length; i++) if (levels[i] - levels[i - 1] > 1) skips++;
  const nested = sheet.querySelectorAll("button button, button a[href], a[href] button, [role='button'] button").length;
  const bareSvg = [...sheet.querySelectorAll("svg")].filter((s) => s.getAttribute("aria-hidden") !== "true" && !s.getAttribute("aria-label")).length;
  const ov = overflowIn(sheet);
  const filter = review.querySelector('[data-testid="conflict-filter"]');
  return {
    found: true,
    box: [Math.round(sr.left), Math.round(sr.top), Math.round(sr.width), Math.round(sr.height)],
    rightEdge: Math.round(window.innerWidth - sr.right),
    size: sheet.getAttribute("data-overlay-size"),
    title: sheet.querySelector('[data-slot="sheet-title"]')?.textContent?.trim() || "",
    subtitle: sheet.querySelector('[data-slot="sheet-description"]')?.textContent?.trim() || "",
    cards: cards.length,
    cardIds: cards.map((c) => c.getAttribute("data-testid").replace("conflict-card-", "")),
    states: cards.map((c) => c.getAttribute("data-state")),
    expanded: expanded.length,
    expandedId: expanded[0]?.getAttribute("data-testid")?.replace("conflict-card-", "") || null,
    expandedText: expanded[0]?.textContent?.replace(/\s+/g, " ").trim().slice(0, 400) || "",
    sentence: expanded[0]?.querySelector('[data-testid="conflict-overwrite-sentence"]')?.textContent?.trim() || "",
    rowChecks,
    headerShown,
    cellLabelShown,
    firstDeviceHeader,
    filterText: filter ? filter.textContent.replace(/\s+/g, " ").trim() : "",
    persistNote: sheet.querySelector('[data-testid="conflict-persist-note"]')?.textContent?.trim() || "",
    a11y: { headingSkips: skips, nested, bareSvg, h1: document.querySelectorAll("h1").length },
    overflow: ov.out,
    hscroll: ov.hscroll,
    squeeze: squeezed(sheet),
    smallTaps: smallTaps(sheet),
    docScrollX: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
  };
})()`;

const ROW_EXPR = `(() => {
  const row = document.querySelector('[data-testid="sync-conflicts-row"]');
  const q = (s) => document.querySelector(s);
  const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 1 && r.height > 1 && cs.display !== "none" && cs.visibility !== "hidden"; };
  return {
    phase: row?.getAttribute("data-phase") || null,
    status: q('[data-testid="sync-conflicts-status"]')?.textContent?.replace(/\s+/g, " ").trim() || "",
    unread: q('[data-testid="sync-conflicts-unread"]')?.textContent?.trim() || "",
    openBtn: Boolean(q('[data-testid="sync-conflicts-open"]')),
    sidebarBadge: vis(q('[data-testid="sidebar-settings-conflict-badge"]')) ? q('[data-testid="sidebar-settings-conflict-badge"]').textContent.trim() : null,
    sidebarCue: vis(q('[data-testid="sidebar-conflict-cue"]')) ? q('[data-testid="sidebar-conflict-cue"]').textContent.trim() : null,
    moreBadge: vis(q('[data-testid="mobile-tab-more-badge"]')) ? q('[data-testid="mobile-tab-more-badge"]').textContent.trim() : null,
    acks: (() => { try { return Object.keys(JSON.parse(localStorage.getItem(${JSON.stringify(ACK_KEY)}) || "{}").accepted || {}); } catch { return ["<bad json>"]; } })(),
    active: document.activeElement?.getAttribute("data-testid") || document.activeElement?.tagName?.toLowerCase() || null,
    scrollX: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
  };
})()`;

// ---------------------------------------------------------------------------------------------
let srv = null;
let baseUrl = argVal("--base") || process.env.YUNSHU_BASE || null;
if (!baseUrl) {
  srv = await startDistServer();
  baseUrl = srv.baseUrl;
}
if (shotsDir) mkdirSync(shotsDir, { recursive: true });
const cdp = await launchCdp();
const checks = [];
const shots = [];
const errorSamples = [];
let totalErrors = 0;

let createLock = Promise.resolve();
async function openTarget({ width, height, mobile = false, dark = false }) {
  let releaseLock;
  const prevLock = createLock;
  createLock = new Promise((r) => { releaseLock = r; });
  await prevLock;
  let browserContextId;
  let targetId;
  let sessionId;
  try {
    ({ browserContextId } = await cdp.send("Target.createBrowserContext", { disposeOnDetach: true }));
    ({ targetId } = await cdp.send("Target.createTarget", { url: "about:blank", browserContextId, newWindow: true }));
    ({ sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true }));
  } finally {
    releaseLock();
  }
  const cmd = (method, params = {}, t) => cdp.send(method, params, sessionId, t);
  const errors = [];
  const onMsg = (m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || "exception");
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") errors.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
  };
  cdp.listeners.push(onMsg);
  await cmd("Runtime.enable");
  await cmd("Page.enable");
  const metrics = { width, height, deviceScaleFactor: mobile ? 3 : 1, mobile, screenOrientation: { type: mobile ? "portraitPrimary" : "landscapePrimary", angle: mobile ? 0 : 90 } };
  await cmd("Emulation.setDeviceMetricsOverride", metrics);
  if (mobile) {
    await cmd("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await cmd("Emulation.setUserAgentOverride", { userAgent: IPHONE_UA, platform: "iPhone" });
  }
  await cmd("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }, { name: "prefers-reduced-motion", value: "reduce" }] });
  const evaluate = async (expression, awaitPromise = false) => {
    const res = await cmd("Runtime.evaluate", { expression, returnByValue: true, awaitPromise });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    return res.result.value;
  };
  const waitFrames = (n = 2) =>
    evaluate(`(async () => { for (let i = 0; i < ${n}; i++) await new Promise((r) => requestAnimationFrame(r)); })()`, true);
  const waitFor = async (expression, timeoutMs = 6000, pollMs = 30) => {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (await evaluate(`Boolean(${expression})`)) return true;
      await sleep(pollMs);
    }
    return false;
  };
  const goto = async (path) => {
    await cmd("Page.navigate", { url: `${baseUrl}${path}` });
    await waitFor(`document.querySelector('#main') && document.querySelector('#main').children.length && !document.querySelector('#main [aria-busy="true"]')`, 8000, 30);
    await waitFrames(2);
  };
  // 真刷新：Page.navigate 到完全相同的 URL（含 #hash）是同文档导航，不会重新读 localStorage，验不了持久化
  const reload = async () => {
    const before = await evaluate("performance.timeOrigin");
    await cmd("Page.reload", { ignoreCache: false });
    await waitFor(`performance.timeOrigin !== ${before} && document.querySelector("#main") && document.querySelector("#main").children.length`, 8000, 30);
    await waitFrames(2);
  };
  /** 点击 = 先做命中测试（被遮罩盖住就判失败），再发真实指针 / 触摸事件 */
  const press = async (selector) => {
    const pt = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: "center", inline: "nearest" }); const r = el.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; const hit = document.elementFromPoint(x, y); return { x, y, hittable: Boolean(hit && (hit === el || el.contains(hit))) }; })()`);
    if (!pt || !pt.hittable) return false;
    await waitFrames(1);
    if (mobile) {
      try {
        await cmd("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: pt.x, y: pt.y }] }, 4000);
        await cmd("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }, 4000);
      } catch {
        await evaluate(`document.querySelector(${JSON.stringify(selector)})?.click()`);
      }
    } else {
      await cmd("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y });
      await cmd("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
      await cmd("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
    }
    return true;
  };
  const key = async (k, code, vk) => {
    await cmd("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await cmd("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  };
  const shoot = async (name) => {
    if (!shotsDir) return;
    await waitFrames(2);
    const shot = await cmd("Page.captureScreenshot", { format: "png" });
    const file = join(shotsDir, `${name}.png`);
    writeFileSync(file, Buffer.from(shot.data, "base64"));
    shots.push(file);
  };
  const close = async () => {
    if (errors.length) {
      totalErrors += errors.length;
      errorSamples.push(errors[0].slice(0, 200));
    }
    const idx = cdp.listeners.indexOf(onMsg);
    if (idx >= 0) cdp.listeners.splice(idx, 1);
    await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
    await cdp.send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
  };
  return { cmd, evaluate, waitFrames, waitFor, goto, reload, press, key, shoot, close, errors };
}

const REAL = "/?dataset=real#/settings";
const READY = `document.querySelector('[data-testid="sync-conflicts-row"][data-phase="ready"]')`;
const SHEET_OPEN = `document.querySelector('[data-testid="conflict-review"] [data-testid^="conflict-card-conf"]')`;
const LEDGER_ID = "conf_req_4954753fccf3"; // 星巴克：对方 iPhone 解决并胜出，覆盖本机的金额 + 备注
const NEWEST_ID = "conf_req_5c2237bc8ea9"; // 账户改名：本机解决并胜出（created 01:22Z = 北京 09:22）

try {
  // Run sections in 3 bounded parallel lanes (avoids WindowServer burst under heavy multi-audit load)
  async function runPool(tasks, concurrency = 3) {
    const out = new Array(tasks.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
        while (true) {
          const i = next++;
          if (i >= tasks.length) break;
          out[i] = await tasks[i]();
        }
      }),
    );
    return out;
  }

  const [checksA, checksB, checksC1, checksC2, checksD] = await runPool([
    // ---------------- A) 桌面 1440 浅色：完整流程 ----------------
    async () => {
      const local = [];
      const check = (name, ok, detail = "", sample = []) => local.push({ name, ok: Boolean(ok), detail, sample });
      const t = await openTarget({ width: 1440, height: 900 });
      try {
        await t.goto(REAL);
        const ready = await t.waitFor(READY);
        let row = await t.evaluate(ROW_EXPR);
        check("桌面·设置行未读数", ready && row.unread === "5 条未读" && row.openBtn, `phase=${row.phase} 「${row.status}」`);
        check("桌面·侧栏角标与直达", row.sidebarBadge === "5 条同步冲突未读" && row.sidebarCue === "5 条同步冲突待审阅", `badge=${row.sidebarBadge} cue=${row.sidebarCue}`);
        await t.evaluate(`document.getElementById("settings-sync-conflicts")?.scrollIntoView({ block: "center" })`);
        await t.shoot("d1440-01-settings-conflict-row");

        await t.press('[data-testid="sync-conflicts-open"]');
        await t.waitFor(SHEET_OPEN);
        await t.waitFrames(2);
        let s = await t.evaluate(SHEET_EXPR);
        check(
          "桌面·抽屉 640px 贴右",
          s.found && s.box[2] === 640 && (s.rightEdge === 0 || s.rightEdge === 12) && s.size === "lg" && s.title === "同步冲突审阅",
          s.found ? `box=${s.box.join(",")} rightEdge=${s.rightEdge} size=${s.size} 副标题「${s.subtitle}」` : "未打开",
        );
        check(
          "桌面·列表与默认展开",
          s.cards === 5 && s.expanded === 1 && s.expandedId === NEWEST_ID && s.filterText === "未读 5已接受 0全部 5" && /11-26 09:22/.test(s.expandedText),
          `cards=${s.cards} expanded=${s.expandedId} filter「${s.filterText}」 时间按北京时间=${/11-26 09:22/.test(s.expandedText)}`,
        );
        check(
          "桌面·三方逐字段（宽布局）",
          s.rowChecks.length === 1 && s.rowChecks.every((r) => r.ok) && s.headerShown && !s.cellLabelShown,
          `rows=${s.rowChecks.map((r) => `${r.field}:${r.texts.join("|")}`).join(" ; ")} 表头=${s.headerShown}`,
        );
        await t.shoot("d1440-02-review-sheet");

        await t.press(`[data-testid="conflict-card-${LEDGER_ID}"] [data-testid="conflict-card-toggle"]`);
        await t.waitFor(`document.querySelector('[data-testid="conflict-card-${LEDGER_ID}"][data-expanded="true"]')`);
        await t.waitFrames(2);
        s = await t.evaluate(SHEET_EXPR);
        check(
          "桌面·谁在哪个字段覆盖了谁",
          s.expanded === 1 && s.expandedId === LEDGER_ID && s.sentence === "按「后写入者胜」保留了设备 67c8…7576的修改，本机改的「金额」「备注」被覆盖" && s.firstDeviceHeader.startsWith("本机"),
          `「${s.sentence}」 首个设备列=${s.firstDeviceHeader}`,
        );
        check(
          "桌面·金额与备注三方值",
          s.rowChecks.length === 2 && s.rowChecks.every((r) => r.ok) && s.rowChecks[0].texts.join("|") === "¥38.00|¥42.00|¥45.00",
          s.rowChecks.map((r) => `${r.field}:${r.texts.join("|")}`).join(" ; "),
        );
        await t.shoot("d1440-03-ledger-three-way");

        const acceptSel = `[data-testid="conflict-card-${LEDGER_ID}"] [data-testid="conflict-accept-toggle"]`;
        await t.press(acceptSel);
        await t.waitFor(`document.querySelector('[data-testid="sync-conflicts-unread"]')?.textContent?.trim() === "4 条未读"`);
        await t.waitFrames(2);
        s = await t.evaluate(SHEET_EXPR);
        row = await t.evaluate(ROW_EXPR);
        const btnText = await t.evaluate(`document.querySelector(${JSON.stringify(acceptSel)})?.textContent?.trim()`);
        check(
          "桌面·接受现状",
          row.unread === "4 条未读" && row.sidebarBadge === "4 条同步冲突未读" && /4 条未读/.test(s.subtitle) && btnText === "标为未读" && row.active === "conflict-accept-toggle" && row.acks.join() === LEDGER_ID,
          `行「${row.unread}」 角标=${row.sidebarBadge} 按钮=${btnText} 焦点=${row.active} localStorage=${row.acks.join()}`,
        );
        await t.shoot("d1440-04-accepted");

        await t.key("Escape", "Escape", 27);
        await t.waitFor(`!document.querySelector('[data-testid="conflict-review"]') && document.activeElement?.getAttribute("data-testid") === "sync-conflicts-open"`, 2000, 25);
        row = await t.evaluate(ROW_EXPR);
        const closed = await t.evaluate(`!document.querySelector('[data-testid="conflict-review"]')`);
        check("桌面·Esc 关闭焦点回入口", closed && row.active === "sync-conflicts-open", `closed=${closed} 焦点=${row.active}`);

        // 刷新页面：接受状态仍在（localStorage 持久化）
        await t.reload();
        await t.waitFor(READY);
        row = await t.evaluate(ROW_EXPR);
        check("桌面·刷新后仍是 4 条未读", row.unread === "4 条未读" && row.sidebarBadge === "4 条同步冲突未读", `行「${row.unread}」 角标=${row.sidebarBadge}`);
        await t.evaluate(`document.getElementById("settings-sync-conflicts")?.scrollIntoView({ block: "center" })`);
        await t.shoot("d1440-05-after-reload-persisted");

        await t.press('[data-testid="sidebar-conflict-cue"]');
        await t.waitFor(SHEET_OPEN);
        await t.waitFrames(2);
        s = await t.evaluate(SHEET_EXPR);
        const unreadView = s.cards;
        await t.press('[data-testid="conflict-filter-accepted"]');
        await t.waitFor(`document.querySelectorAll('[data-testid="conflict-review"] [data-testid^="conflict-card-conf"]').length === 1`);
        s = await t.evaluate(SHEET_EXPR);
        const acceptedView = `${s.cards}:${s.states.join()}`;
        await t.press(`[data-testid="conflict-card-${LEDGER_ID}"] [data-testid="conflict-accept-toggle"]`);
        await t.waitFor(`document.querySelector('[data-testid="sync-conflicts-unread"]')?.textContent?.trim() === "5 条未读"`);
        // Let the preview RPC (80ms simulated latency) finish Sync.ReopenConflicts before clicking accept-all,
        // otherwise the delayed reopen handler deletes LEDGER_ID from localStorage right after accept-all writes it.
        await sleep(140);
        row = await t.evaluate(ROW_EXPR);
        check("桌面·侧栏直达 / 筛选 / 标为未读", unreadView === 4 && acceptedView === "1:accepted" && row.unread === "5 条未读", `未读视图=${unreadView} 已接受视图=${acceptedView} 撤销后「${row.unread}」`);
        await t.press('[data-testid="conflict-accept-all"]');
        await t.waitFor(
          `document.querySelector('[data-testid="sync-conflicts-unread"]')?.textContent?.trim() === "全部已接受现状" && Object.keys(JSON.parse(localStorage.getItem(${JSON.stringify(ACK_KEY)}) || "{}").accepted || {}).length === 5 && document.activeElement?.getAttribute("data-testid") === "conflict-list"`,
          4000,
          25,
        );
        await t.waitFrames(2);
        row = await t.evaluate(ROW_EXPR);
        s = await t.evaluate(SHEET_EXPR);
        check(
          "桌面·全部接受现状",
          row.unread === "全部已接受现状" && row.sidebarBadge === null && row.sidebarCue === null && row.acks.length === 5 && s.states.every((x) => x === "accepted") && row.active === "conflict-list",
          `行「${row.unread}」 角标=${row.sidebarBadge} 已接受=${row.acks.length} 焦点=${row.active}`,
        );
        check(
          "桌面·抽屉无障碍结构 / 溢出",
          s.a11y.headingSkips === 0 && s.a11y.nested === 0 && s.a11y.bareSvg === 0 && s.a11y.h1 === 1 && s.overflow.length === 0 && s.docScrollX === 0,
          `跳级=${s.a11y.headingSkips} 嵌套=${s.a11y.nested} svg=${s.a11y.bareSvg} h1=${s.a11y.h1} 越界=${s.overflow.length}`,
          s.overflow,
        );
        await t.shoot("d1440-06-all-accepted");
      } finally {
        await t.close();
      }
      return local;
    },

    // ---------------- B) 桌面深色 ----------------
    async () => {
      const local = [];
      const check = (name, ok, detail = "", sample = []) => local.push({ name, ok: Boolean(ok), detail, sample });
      const t = await openTarget({ width: 1440, height: 900, dark: true });
      try {
        await t.goto(REAL);
        await t.waitFor(READY);
        await t.press('[data-testid="sync-conflicts-open"]');
        await t.waitFor(SHEET_OPEN);
        await t.press(`[data-testid="conflict-card-${LEDGER_ID}"] [data-testid="conflict-card-toggle"]`);
        await t.waitFor(`document.querySelector('[data-testid="conflict-card-${LEDGER_ID}"][data-expanded="true"]')`);
        await t.waitFrames(2);
        const s = await t.evaluate(SHEET_EXPR);
        check("深色·抽屉", s.found && s.expandedId === LEDGER_ID && s.overflow.length === 0, `expanded=${s.expandedId} 越界=${s.overflow.length}`);
        await t.shoot("d1440-07-review-sheet-dark");
      } finally {
        await t.close();
      }
      return local;
    },

    // ---------------- C) 窄屏 390 / 360 ----------------
    async () => {
      const local = [];
      const check = (name, ok, detail = "", sample = []) => local.push({ name, ok: Boolean(ok), detail, sample });
      const t = await openTarget({ width: 390, height: 844, mobile: true });
      try {
        await t.goto(REAL);
        await t.waitFor(READY);
        let row = await t.evaluate(ROW_EXPR);
        check("窄屏·「更多」角标", row.moreBadge === "5" && row.scrollX === 0, `badge=${row.moreBadge} scrollX=${row.scrollX}`);
        await t.evaluate(`document.getElementById("settings-sync-conflicts")?.scrollIntoView({ block: "center" })`);
        await t.shoot("m390-08-settings-conflict-row");

        await t.press('[data-testid="mobile-tab-more"]');
        await t.waitFor(`document.querySelector('[data-testid="mobile-more-conflict-cue"]')`);
        await t.waitFrames(2);
        const more = await t.evaluate(`(() => { const b = document.querySelector('[data-testid="mobile-more-badge-settings"]'); const cue = document.querySelector('[data-testid="mobile-more-conflict-cue"]'); const r = cue?.getBoundingClientRect(); return { badge: b?.textContent?.trim() || null, cue: cue?.textContent?.trim() || null, cueH: r ? Math.round(r.height) : 0, cueInView: r ? r.left >= 0 && r.right <= innerWidth + 0.5 : false }; })()`);
        check("窄屏·更多抽屉角标与直达", more.badge === "5" && more.cue && more.cueH >= 44 && more.cueInView, `设置格=${more.badge} 直达「${more.cue}」 高=${more.cueH}`);
        await t.shoot("m390-09-more-sheet-badge");

        await t.press('[data-testid="mobile-more-conflict-cue"]');
        await t.waitFor(`${SHEET_OPEN} && !document.querySelector('[data-testid="mobile-more-sheet"]')`, 4000, 30);
        await t.waitFrames(2);
        let s = await t.evaluate(SHEET_EXPR);
        const moreGone = await t.evaluate(`!document.querySelector('[data-testid="mobile-more-sheet"]')`);
        check(
          "窄屏·抽屉直达且满宽",
          s.found && moreGone && s.box[0] === 0 && s.box[2] === 390 && s.expanded === 1,
          s.found ? `box=${s.box.join(",")} 更多已收起=${moreGone}` : "未打开",
        );
        check("窄屏·三方对比改为每格自带标签", !s.headerShown && s.cellLabelShown && s.rowChecks.every((r) => r.ok), `表头隐藏=${!s.headerShown} 格内标签=${s.cellLabelShown}`);
        const narrowOk = (x) => x.overflow.length === 0 && x.hscroll.length === 0 && x.squeeze.length === 0 && x.smallTaps.length === 0 && x.docScrollX === 0;
        check("窄屏 390·越界/横滑/挤压/热区", narrowOk(s), `越界=${s.overflow.length} 横滑=${s.hscroll.length} 挤压=${s.squeeze.length} tap<24=${s.smallTaps.length}`, [...s.overflow, ...s.hscroll, ...s.squeeze, ...s.smallTaps]);
        await t.shoot("m390-10-review-sheet");

        await t.press(`[data-testid="conflict-card-${LEDGER_ID}"] [data-testid="conflict-card-toggle"]`);
        await t.waitFor(`document.querySelector('[data-testid="conflict-card-${LEDGER_ID}"][data-expanded="true"]')`);
        await t.evaluate(`document.querySelector('[data-testid="conflict-card-${LEDGER_ID}"] [data-testid="conflict-field-table"]')?.scrollIntoView({ block: "center" })`);
        await t.waitFrames(2);
        s = await t.evaluate(SHEET_EXPR);
        check("窄屏·账目三方值", s.expandedId === LEDGER_ID && s.rowChecks.length === 2 && s.rowChecks.every((r) => r.ok) && narrowOk(s), s.rowChecks.map((r) => `${r.field}:${r.texts.join("|")}`).join(" ; "), [...s.overflow, ...s.squeeze, ...s.smallTaps]);
        await t.shoot("m390-11-three-way-fields");

        await t.press(`[data-testid="conflict-card-${LEDGER_ID}"] [data-testid="conflict-accept-toggle"]`);
        await t.waitFor(`document.querySelector('[data-testid="mobile-tab-more-badge"]')?.textContent?.trim() === "4"`);
        row = await t.evaluate(ROW_EXPR);
        check("窄屏·接受现状（触摸）", row.moreBadge === "4" && row.acks.join() === LEDGER_ID, `更多角标=${row.moreBadge} localStorage=${row.acks.join()}`);

        await t.cmd("Emulation.setDeviceMetricsOverride", { width: 360, height: 780, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: "portraitPrimary", angle: 0 } });
        await t.waitFor(`document.documentElement.clientWidth === 360`, 2000, 20);
        await t.waitFrames(2);
        s = await t.evaluate(SHEET_EXPR);
        check("窄屏 360·越界/横滑/挤压/热区", s.box[2] === 360 && narrowOk(s), `box=${s.box.join(",")} 越界=${s.overflow.length} 横滑=${s.hscroll.length} 挤压=${s.squeeze.length} tap<24=${s.smallTaps.length}`, [...s.overflow, ...s.hscroll, ...s.squeeze, ...s.smallTaps]);
        await t.shoot("m360-12-review-sheet");
      } finally {
        await t.close();
      }
      return local;
    },

    // ---------------- C2) 窄屏深色 ----------------
    async () => {
      const local = [];
      const check = (name, ok, detail = "", sample = []) => local.push({ name, ok: Boolean(ok), detail, sample });
      const t = await openTarget({ width: 390, height: 844, mobile: true, dark: true });
      try {
        await t.goto(REAL);
        await t.waitFor(READY);
        await t.press('[data-testid="sync-conflicts-open"]');
        await t.waitFor(SHEET_OPEN);
        await t.waitFrames(2);
        const s = await t.evaluate(SHEET_EXPR);
        check("窄屏深色·抽屉", s.found && s.overflow.length === 0 && s.squeeze.length === 0, `越界=${s.overflow.length} 挤压=${s.squeeze.length}`);
        await t.shoot("m390-13-review-sheet-dark");
      } finally {
        await t.close();
      }
      return local;
    },

    // ---------------- D) 演示数据集：与 Go 一致不参与同步 ----------------
    async () => {
      const local = [];
      const check = (name, ok, detail = "", sample = []) => local.push({ name, ok: Boolean(ok), detail, sample });
      const t = await openTarget({ width: 1440, height: 900 });
      try {
        await t.goto("/#/settings");
        await t.waitFor(`document.querySelector('[data-testid="sync-conflicts-row"][data-phase="demo"]')`);
        const row = await t.evaluate(ROW_EXPR);
        check("演示数据集·不参与同步", row.phase === "demo" && /演示数据集不参与同步/.test(row.status) && row.sidebarBadge === null && !row.openBtn, `phase=${row.phase} 「${row.status}」`);
        await t.evaluate(`document.getElementById("settings-sync-conflicts")?.scrollIntoView({ block: "center" })`);
        await t.shoot("d1440-14-demo-dataset");
      } finally {
        await t.close();
      }
      return local;
    },
  ], 3);
  checks.push(...checksA, ...checksB, ...checksC1, ...checksC2, ...checksD);
} finally {
  cdp.close();
  if (srv) srv.server.close();
}

checks.push({ name: "控制台错误", ok: totalErrors === 0, detail: `${totalErrors}`, sample: errorSamples });

console.log(`=== Yunshu Conflict Review Audit @ ${baseUrl} ===`);
for (const c of checks) {
  console.log(`${c.ok ? "PASS" : "FAIL"} | ${c.name} | ${c.detail}`);
  if ((verbose || !c.ok) && c.sample.length) console.log(`       ${c.sample.slice(0, 8).join("\n       ")}`);
}
if (shots.length) console.log(`--- 截图 ${shots.length} 张 → ${shotsDir}`);
const allPass = checks.length > 0 && checks.every((c) => c.ok);
console.log(allPass ? `CONFLICT_AUDIT_PASS (${checks.length} checks)` : `CONFLICT_AUDIT_FAIL (${checks.filter((c) => !c.ok).map((c) => c.name).join(" / ")})`);
process.exit(allPass ? 0 : 1);
