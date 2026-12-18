// 云枢 UI-SYSTEM-V3 壳层「光与节律」审计：真实 Go 预览服务器（种子数据）+ 无头 Chrome（CDP）。
// 用法（在 web/ 下，先 bun run build:web）：
//   node tools/shell-motion-audit.mjs                 # 亮色，1440 / 834 / 390
//   node tools/shell-motion-audit.mjs --dark          # 暗色
//   node tools/shell-motion-audit.mjs --shots /tmp/x  # 额外输出关键状态截图（指光、书签卡、对话框、骨架、移动端）
// 检查项：
//   指光：指针下面板描边点亮、相邻面板在 --light-reach 内一起亮、远处不亮、子元素不继承 --lx（@property inherits:false）
//   性能：60 次指针移动 → Layout 次数不增长、每次移动的样式重算 / 脚本耗时
//   空闲：无输入 3s 后只允许主角器物的空闲动画在跑（无骨架流光、无壳层入场残留）
//   涟漪：主按钮按下出现 ys-ripple 动画；导航切换书签卡落到新条目、标题换场
//   浮层：对话框入场 240ms / 退场 150ms，曲线来自令牌
//   减弱动态：prefers-reduced-motion 下无运行中的动画、指光不亮
//   触屏 / 平板 / 手机：无横向溢出；触摸不点亮指光；Dock 可见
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
const theme = args.includes("--dark") ? "dark" : "light";
const shotsDir = opt("shots", "");
if (shotsDir) mkdirSync(shotsDir, { recursive: true });

const CHROME =
  process.env.CHROME_BIN ||
  ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => existsSync(p));
if (!CHROME) throw new Error("找不到 Chrome，设置 CHROME_BIN");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = await startGoPreviewServer({ webDir: ROOT, distDir: join(ROOT, "dist"), seed: true });
const base = server.baseUrl ?? server.url ?? server.base;

const port = 9600 + Math.floor(Math.random() * 300);
const profile = join(tmpdir(), `yunshu-shell-audit-${port}`);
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

const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

async function openPage({ width, height, mobile = false, reduced = false, hash = "overview", delayChunk = "" }) {
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const cmd = (m, p) => send(m, p, sessionId);
  const errors = [];
  const onMsg = async (m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.text);
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error")
      errors.push(`console.error: ${m.params.args.map((a) => a.value ?? a.description).join(" ")}`);
    if (m.method === "Fetch.requestPaused") {
      await sleep(4000);
      cmd("Fetch.continueRequest", { requestId: m.params.requestId }).catch(() => {});
    }
  };
  listeners.push(onMsg);
  await cmd("Runtime.enable");
  await cmd("Page.enable");
  await cmd("Performance.enable");
  await cmd("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile });
  if (mobile) await cmd("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  const features = [{ name: "prefers-color-scheme", value: theme }];
  if (reduced) features.push({ name: "prefers-reduced-motion", value: "reduce" });
  await cmd("Emulation.setEmulatedMedia", { features });
  await cmd("Page.addScriptToEvaluateOnNewDocument", {
    source: `try { localStorage.setItem("yunshu.theme", ${JSON.stringify(theme)}); } catch {}`,
  });
  if (delayChunk) {
    // PWA 的 Service Worker 会从缓存直接给分包，绕过它才能让 Fetch 拦截生效。
    await cmd("Network.enable");
    await cmd("Network.setBypassServiceWorker", { bypass: true });
    await cmd("Fetch.enable", { patterns: [{ urlPattern: `*${delayChunk}*.js`, requestStage: "Response" }] });
  }
  await cmd("Page.navigate", { url: `${base}/#/${hash}` });
  const ev = async (expression) => {
    const r = await cmd("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const settle = async () => {
    for (let t = 0; t < 40; t++) {
      await sleep(200);
      const ready = await ev(`document.readyState === "complete" && !!document.querySelector("#main") && document.querySelectorAll('[aria-busy="true"]').length === 0`).catch(() => false);
      if (ready && t >= 5) break;
    }
    await sleep(1200);
  };
  const mouse = (type, x, y, extra = {}) => cmd("Input.dispatchMouseEvent", { type, x, y, button: "none", pointerType: "mouse", ...extra });
  const shot = async (name) => {
    if (!shotsDir) return;
    const r = await cmd("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(shotsDir, `${name}-${theme}.png`), Buffer.from(r.data, "base64"));
  };
  const metrics = async () => Object.fromEntries((await cmd("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
  const close = async () => {
    listeners.splice(listeners.indexOf(onMsg), 1);
    await send("Target.closeTarget", { targetId });
  };
  return { cmd, ev, settle, mouse, shot, metrics, close, errors };
}

const runningAnimations = `document.getAnimations().filter((a) => a.playState === "running").map((a) => a.animationName ?? a.constructor.name)`;

try {
  // ------------------------------------------------------------------ 桌面 1440：指光、性能、空闲、涟漪、导航、浮层
  {
    // 总览：today-split 也要被照亮
    {
      const o = await openPage({ width: 1440, height: 900, hash: "overview" });
      await o.settle();
      const pt = await o.ev(`(() => { const r = document.querySelector("#main .today-split")?.getBoundingClientRect(); return r ? [r.left + 40, Math.min(r.top + 60, innerHeight - 40)] : null; })()`);
      if (pt) {
        await o.mouse("mouseMoved", pt[0] - 30, pt[1]);
        await sleep(30);
        await o.mouse("mouseMoved", pt[0], pt[1]);
        await sleep(320);
      }
      const ov = await o.ev(`(() => { const s = document.querySelector("#main .today-split"); return s ? { light: s.dataset.light ?? null, pos: getComputedStyle(s).position, opacity: Number(getComputedStyle(s, "::after").opacity) } : null; })()`);
      check("指光：总览主面板（today-split）点亮", ov && ov.light === "on" && ov.pos === "relative" && ov.opacity > 0.9, JSON.stringify(ov));
      await o.shot("desk-light-overview");
      check("总览 1440：无控制台错误", o.errors.length === 0, o.errors.slice(0, 2).join(" | "));
      await o.close();
    }
    const p = await openPage({ width: 1440, height: 900, hash: "ledger" });
    await p.settle();
    const shellIn = await p.ev(`(() => { const a = document.querySelector(".ys-sidebar-capsule")?.getAnimations() ?? []; return a.every((x) => x.playState === "finished"); })()`);
    check("壳层开场：侧栏入场动画已结束", shellIn);

    // 选两张相邻（同一行、间距 < reach）的面板
    const pair = await p.ev(`(() => {
      const els = [...document.querySelectorAll("#main :is(.ys-spatial-card, .ys-kpi-strip, .today-split)")].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 120 && r.height > 60 && r.top > 64 && r.top < innerHeight - 160; });
      for (const a of els) for (const b of els) {
        if (a === b || a.contains(b) || b.contains(a)) continue;
        const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
        const gap = rb.left - ra.right;
        if (gap > 4 && gap < 60 && Math.abs(ra.top - rb.top) < 40) return { a: [ra.left, ra.top, ra.right, ra.bottom], b: [rb.left, rb.top, rb.right, rb.bottom], count: els.length };
      }
      const r = els[0]?.getBoundingClientRect();
      return r ? { a: [r.left, r.top, r.right, r.bottom], b: null, count: els.length } : null;
    })()`);
    check("找到可测面板", pair, pair ? `${pair.count} 张可见面板` : "无");
    if (pair) {
      const [al, at, ar, ab] = pair.a;
      // 指针移到 A 的右边缘附近（靠近 B）
      const x = ar - 12;
      const y = Math.min((at + ab) / 2, at + 120);
      await p.mouse("mouseMoved", x - 60, y);
      await sleep(40);
      await p.mouse("mouseMoved", x, y);
      await sleep(320);
      const lit = await p.ev(`(() => {
        const at = (x, y) => [...document.querySelectorAll("#main :is(.ys-spatial-card, .ys-kpi-strip)")].find((el) => { const r = el.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom && !el.querySelector(".ys-spatial-card"); });
        const a = document.elementFromPoint(${x}, ${y})?.closest(".ys-spatial-card, .ys-kpi-strip");
        const b = ${pair.b ? `at(${(pair.b[0] + pair.b[2]) / 2}, ${(pair.b[1] + pair.b[3]) / 2})` : "null"};
        const child = a?.querySelector("*");
        const after = a ? getComputedStyle(a, "::after") : null;
        const far = [...document.querySelectorAll(".ys-spatial-card, .ys-kpi-strip, .today-split")].filter((el) => { const r = el.getBoundingClientRect(); const dx = Math.max(r.left - ${x}, 0, ${x} - r.right), dy = Math.max(r.top - ${y}, 0, ${y} - r.bottom); return Math.hypot(dx, dy) > 260; });
        return {
          a: a?.dataset.light ?? null,
          aLx: a?.style.getPropertyValue("--lx") ?? null,
          afterOpacity: after ? Number(after.opacity) : null,
          afterContent: after?.content ?? null,
          b: b?.dataset.light ?? null,
          childLx: child ? getComputedStyle(child).getPropertyValue("--lx").trim() : null,
          farLit: far.filter((el) => el.dataset.light === "on").length,
          farCount: far.length,
        };
      })()`);
      check("指光：指针下的面板描边点亮", lit.a === "on" && lit.afterOpacity > 0.9, JSON.stringify({ a: lit.a, lx: lit.aLx, opacity: lit.afterOpacity }));
      if (pair.b) check("指光：相邻面板在光照半径内一起亮（联动）", lit.b === "on", `B=${lit.b}`);
      check("指光：远处面板不亮", lit.farLit === 0, `${lit.farLit}/${lit.farCount}`);
      check("指光：--lx 不向子元素继承（@property inherits:false）", lit.childLx === "0px" || lit.childLx === "", `child --lx=${JSON.stringify(lit.childLx)}`);
      await p.shot("desk-light");

      // 性能：60 次移动横扫面板
      const before = await p.metrics();
      for (let i = 0; i < 60; i++) {
        await p.mouse("mouseMoved", al + ((ar - al) * i) / 59, y + Math.sin(i / 6) * 20);
        await sleep(16);
      }
      await sleep(200);
      const after = await p.metrics();
      const d = (k) => (after[k] ?? 0) - (before[k] ?? 0);
      const perMoveStyleMs = (d("RecalcStyleDuration") * 1000) / 60;
      const perMoveScriptMs = (d("ScriptDuration") * 1000) / 60;
      check("性能：指光移动不触发布局", d("LayoutCount") <= 2, `LayoutCount +${d("LayoutCount")}`);
      check("性能：每次移动样式重算 < 1.5ms", perMoveStyleMs < 1.5, `${perMoveStyleMs.toFixed(3)}ms / move，RecalcStyleCount +${d("RecalcStyleCount")}`);
      check("性能：每次移动脚本 < 1.5ms", perMoveScriptMs < 1.5, `${perMoveScriptMs.toFixed(3)}ms / move`);

      // 指针离开窗口 → 熄灭
      await p.ev(`document.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: null, pointerType: "mouse" }))`);
      await sleep(120);
      const stillLit = await p.ev(`document.querySelectorAll('[data-light="on"]').length`);
      check("指光：指针离开窗口后熄灭", stillLit === 0, `${stillLit} 个仍亮`);
    }

    // 空闲：3s 无输入
    await p.mouse("mouseMoved", 5, 890);
    await sleep(3000);
    const idle = await p.ev(runningAnimations);
    const allowed = new Set(["ys-obj-idle-float", "ys-obj-idle-sheen", "ys-collector-float"]);
    const stray = idle.filter((n) => !allowed.has(n));
    check("空闲：只允许主角器物的空闲动画", stray.length === 0, `running=${JSON.stringify(idle)}`);

    // 涟漪：主按钮
    const cta = await p.ev(`(() => { const b = document.querySelector('[data-testid="topbar-primary-cta"]'); if (!b) return null; const r = b.getBoundingClientRect(); return [r.left + 8, r.top + r.height / 2]; })()`);
    if (cta) {
      await p.mouse("mouseMoved", cta[0], cta[1]);
      await p.mouse("mousePressed", cta[0], cta[1], { button: "left", buttons: 1, clickCount: 1 });
      await sleep(60);
      const rip = await p.ev(`(() => { const b = document.querySelector('[data-testid="topbar-primary-cta"]'); return { attr: b.dataset.ripple ?? null, anims: b.getAnimations({ subtree: true }).map((a) => a.animationName), scale: getComputedStyle(b).scale }; })()`);
      await p.mouse("mouseReleased", cta[0], cta[1], { button: "left", buttons: 0, clickCount: 1 });
      check("涟漪：主按钮按下从按下点扩散", rip.attr && rip.anims.some((n) => String(n).startsWith("ys-ripple")), JSON.stringify(rip));
      await sleep(500);
      // 关掉可能打开的录入弹窗
      await p.cmd("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await p.cmd("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
      await sleep(400);
    }

    // 导航：书签卡滑到新条目 + 标题换场
    const navTarget = await p.ev(`(() => { const b = document.querySelector('[data-testid="nav-investments"]'); const r = b.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
    await p.mouse("mouseMoved", navTarget[0], navTarget[1]);
    await p.mouse("mousePressed", navTarget[0], navTarget[1], { button: "left", buttons: 1, clickCount: 1 });
    await p.mouse("mouseReleased", navTarget[0], navTarget[1], { button: "left", buttons: 0, clickCount: 1 });
    await sleep(90);
    const mid = await p.ev(`(() => { const i = document.querySelector('[data-testid="sidebar-nav-indicator"]'); const h1 = document.querySelector(".yunshu-topbar h1"); return { moving: i.getAnimations().length > 0 || getComputedStyle(i).transitionProperty.includes("transform"), title: h1?.textContent, titleAnim: h1?.getAnimations().map((a) => a.animationName) }; })()`);
    await sleep(700);
    const nav = await p.ev(`(() => { const i = document.querySelector('[data-testid="sidebar-nav-indicator"]'); const a = document.querySelector('[data-testid="nav-investments"]'); const ri = i.getBoundingClientRect(), ra = a.getBoundingClientRect(); return { dy: Math.abs(ri.top - ra.top), dh: Math.abs(ri.height - ra.height), pillBg: getComputedStyle(a).backgroundColor, current: a.getAttribute("aria-current") }; })()`);
    check("导航：书签卡落到新条目", nav.current === "page" && nav.dy < 1.5 && nav.dh < 1.5, JSON.stringify(nav));
    check("导航：顶栏标题换场", (mid.titleAnim ?? []).includes("ys-title-in"), JSON.stringify(mid));
    await p.mouse("mouseMoved", navTarget[0] + 2, navTarget[1] + 60);
    await sleep(300);
    await p.shot("sidebar-bookmark");

    // 浮层：全局搜索对话框的入场 / 退场时长
    await p.ev(`document.querySelector('[data-testid="global-search-trigger"]')?.click()`);
    let dlgIn = null;
    for (let t = 0; t < 40 && !dlgIn; t++) {
      await sleep(50);
      dlgIn = await p.ev(`(() => { const d = document.querySelector('[data-slot="dialog-content"]'); if (!d) return null; const cs = getComputedStyle(d); return { dur: cs.animationDuration, ease: cs.animationTimingFunction, name: cs.animationName }; })()`);
    }
    await sleep(400);
    await p.shot("dialog-open");
    check("浮层：对话框入场 240ms + emphasized 曲线", dlgIn && dlgIn.dur === "0.24s" && dlgIn.ease.includes("0.22, 1, 0.36, 1"), JSON.stringify(dlgIn));
    await p.cmd("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await sleep(30);
    const dlgOut = await p.ev(`(() => { const d = document.querySelector('[data-slot="dialog-content"]'); if (!d) return "gone"; const cs = getComputedStyle(d); return { state: d.dataset.state, dur: cs.animationDuration, ease: cs.animationTimingFunction }; })()`);
    await p.cmd("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    check("浮层：对话框退场 150ms + 加速曲线", dlgOut === "gone" || (dlgOut.dur === "0.15s" && dlgOut.ease.includes("0.4, 0, 1, 1")), JSON.stringify(dlgOut));
    await sleep(300);
    check("桌面 1440：无控制台错误", p.errors.length === 0, p.errors.slice(0, 2).join(" | "));
    await p.close();
  }

  // ------------------------------------------------------------------ 表单状态：校验错误 → 忙碌 → 成功（记一笔「保存并继续」）
  {
    const p = await openPage({ width: 1440, height: 900, hash: "ledger" });
    await p.settle();
    await p.ev(`document.querySelector('[data-testid="topbar-primary-cta"]')?.click()`);
    let opened = false;
    for (let t = 0; t < 40 && !opened; t++) {
      await sleep(80);
      opened = await p.ev(`!!document.querySelector('[data-testid="entry-form-submit-continue"]')`);
    }
    check("表单：记一笔对话框打开", opened);
    if (opened) {
      await p.ev(`document.querySelector('[data-testid="entry-form-submit-continue"]').click()`);
      let invalid = null;
      for (let t = 0; t < 30 && !invalid; t++) {
        await sleep(40);
        invalid = await p.ev(`(() => { const el = document.querySelector('[data-slot="input"][aria-invalid="true"], [data-slot="textarea"][aria-invalid="true"], [data-slot="select-trigger"][aria-invalid="true"]'); return el ? { testid: el.dataset.testid ?? el.tagName, anim: getComputedStyle(el).animationName } : null; })()`);
      }
      check("错误：校验失败的输入框轻推一次", invalid && invalid.anim === "ys-field-nudge", JSON.stringify(invalid));
      await p.ev(`(() => { const el = document.querySelector('[data-testid="entry-amount-input"]'); el.focus(); el.select?.(); })()`);
      await p.cmd("Input.insertText", { text: "12.5" });
      await p.ev(`(() => { const el = document.querySelector('[data-testid="entry-merchant-input"]'); el.focus(); el.select?.(); })()`);
      await p.cmd("Input.insertText", { text: "壳层审计咖啡" });
      await sleep(120);
      await p.ev(`document.querySelector('[data-testid="entry-form-submit-continue"]').click()`);
      let busySeen = null;
      let success = null;
      for (let t = 0; t < 60 && !success; t++) {
        await sleep(25);
        const st = await p.ev(`(() => {
          const b = document.querySelector('[data-testid="entry-form-submit-continue"][aria-busy="true"]');
          const f = document.querySelector('[data-testid="entry-continue-feedback"]');
          return { busy: b ? getComputedStyle(b).animationName : null, feedback: f ? { anim: getComputedStyle(f).animationName, cls: f.className.includes("ys-feedback-success") } : null };
        })()`);
        if (st.busy && !busySeen) busySeen = st.busy;
        if (st.feedback) success = st.feedback;
      }
      check("成功：保存并继续后落定 + 描边环收拢", success && success.cls && success.anim.includes("ys-success-ring"), JSON.stringify({ success, busySeen }));
      await sleep(250);
      await p.shot("form-success");
      check("表单：无控制台错误", p.errors.length === 0, p.errors.slice(0, 2).join(" | "));
    }
    await p.close();
  }

  // ------------------------------------------------------------------ 加载骨架（延迟路由分包）
  {
    const p = await openPage({ width: 1440, height: 900, hash: "investments", delayChunk: "Investments" });
    let sk = null;
    for (let t = 0; t < 60 && !sk; t++) {
      await sleep(80);
      sk = await p.ev(`(() => { const s = document.querySelector('[data-testid="page-skeleton"]'); if (!s) return null; const blocks = s.querySelectorAll('[data-slot="skeleton"]'); const anim = blocks[0] ? getComputedStyle(blocks[0], "::after").animationName : null; return { blocks: blocks.length, anim, opacity: Number(getComputedStyle(s).opacity) }; })()`).catch(() => null);
    }
    await sleep(500);
    await p.shot("page-skeleton");
    check("加载：整页骨架 + 流光", sk && sk.blocks >= 6 && sk.anim === "ys-skeleton-sheen", JSON.stringify(sk));
    await p.close();
  }

  // ------------------------------------------------------------------ 减弱动态
  {
    const p = await openPage({ width: 1440, height: 900, hash: "overview", reduced: true });
    await p.settle();
    const card = await p.ev(`(() => { const el = document.querySelector("#main .ys-spatial-card"); const r = el?.getBoundingClientRect(); return r ? [r.left + 20, r.top + 20] : null; })()`);
    if (card) {
      await p.mouse("mouseMoved", card[0], card[1]);
      await sleep(200);
    }
    const res = await p.ev(`({ lit: document.querySelectorAll('[data-light="on"]').length, running: ${runningAnimations} })`);
    check("减弱动态：指光不亮", res.lit === 0, `lit=${res.lit}`);
    check("减弱动态：无运行中的动画", res.running.length === 0, JSON.stringify(res.running));
    await p.close();
  }

  // ------------------------------------------------------------------ 平板 834 / 手机 390（触屏）
  for (const [width, height, label] of [
    [834, 1112, "平板 834"],
    [390, 844, "手机 390"],
  ]) {
    for (const hash of ["overview", "ledger", "recurring"]) {
      const p = await openPage({ width, height, mobile: true, hash });
      await p.settle();
      const box = await p.ev(`(() => { const el = document.querySelector("#main .ys-spatial-card"); const r = el?.getBoundingClientRect(); return r ? [r.left + 30, r.top + 30] : [width / 2, 300]; })()`.replace("width / 2", String(width / 2)));
      await p.cmd("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box[0], y: box[1] }] });
      await sleep(60);
      await p.cmd("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await sleep(200);
      const res = await p.ev(`({ overflow: document.scrollingElement.scrollWidth - innerWidth, lit: document.querySelectorAll('[data-light="on"]').length, dock: !!document.querySelector(".ys-dock") && getComputedStyle(document.querySelector(".ys-dock")).display !== "none", sidebar: getComputedStyle(document.querySelector(".yunshu-sidebar")).display !== "none" })`);
      check(`${label} ${hash}：无横向溢出`, res.overflow <= 0, `overflow=${res.overflow}px`);
      check(`${label} ${hash}：触摸不点亮指光`, res.lit === 0, `lit=${res.lit}`);
      check(`${label} ${hash}：导航可达`, width < 768 ? res.dock : res.sidebar, JSON.stringify({ dock: res.dock, sidebar: res.sidebar }));
      check(`${label} ${hash}：无控制台错误`, p.errors.length === 0, p.errors.slice(0, 2).join(" | "));
      if (hash === "overview") await p.shot(`touch-${width}`);
      await p.close();
    }
  }
} catch (err) {
  check("审计脚本执行", false, String(err?.stack ?? err));
}

const failed = checks.filter((c) => !c.ok);
console.log(failed.length ? `SHELL_MOTION_AUDIT_FAIL (${failed.length}/${checks.length})` : `SHELL_MOTION_AUDIT_PASS (${checks.length}/${checks.length})`);
ws.close();
chrome.kill();
await server.close();
try {
  rmSync(profile, { recursive: true, force: true });
} catch {
  // ignore
}
process.exit(failed.length ? 1 : 0);
