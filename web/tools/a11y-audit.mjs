// 无依赖 CDP 无障碍与 Token 审计脚本：扫描 9 个路由（1440×900 & 1100×820）
// 用法：node tools/a11y-audit.mjs [--base http://127.0.0.1:5173] [--dark]
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";

const CHROME = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const ROOT = resolve(import.meta.dirname, "..");
const DIST_DIR = join(ROOT, "dist");
const SRC_DIR = join(ROOT, "src");

const ROUTES = [
  ["today", "今日"],
  ["ledger", "账本"],
  ["categories", "分类"],
  ["goals", "目标"],
  ["ventures", "事业"],
  ["balance", "资产负债"],
  ["shock", "压力测试"],
  ["subs", "订阅"],
  ["settings", "设置"],
];

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const args = process.argv.slice(2);
const dark = args.includes("--dark");
const baseArg = args.includes("--base") ? args[args.indexOf("--base") + 1] : null;

function walkFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkFiles(full));
    else if (/\.(ts|tsx|css)$/.test(name)) out.push(full);
  }
  return out;
}

function auditStaticHardcodedColors() {
  const hits = [];
  const pattern =
    /#[0-9a-fA-F]{3,8}\b|\b(?:bg|text|border)-(?:zinc|gray|slate|neutral|stone|amber|red|blue|green|emerald|yellow)-\d{2,3}\b|\brgba?\(/g;
  for (const file of walkFiles(SRC_DIR)) {
    const rel = file.slice(ROOT.length + 1);
    if (rel === "src/style.css" || rel === "src/lib/brands.ts" || rel === "src/lib/icon-semantics.ts") continue;
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    lines.forEach((line, idx) => {
      const trimmed = line.trimStart();
      if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
      // Ignore regex literals used for parsing CSS strings (e.g. /^rgba?\(/)
      const sanitized = line.replace(/\/(?:\\.|[^/\\\n])+\/[gimuy]*/g, "");
      const matches = sanitized.match(pattern);
      if (matches) hits.push(`${rel}:${idx + 1} (${matches.join(", ")})`);
    });
  }
  return hits;
}

function auditStaticBareOutlineNone() {
  const hits = [];
  for (const file of walkFiles(SRC_DIR)) {
    const rel = file.slice(ROOT.length + 1);
    if (rel.startsWith("src/components/ui/")) continue;
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    lines.forEach((line, idx) => {
      if ((line.includes("outline-none") || /outline:\s*none/.test(line)) && !line.includes("focus-visible:")) {
        hits.push(`${rel}:${idx + 1}`);
      }
    });
  }
  return hits;
}

async function startDistServer() {
  if (!existsSync(join(DIST_DIR, "index.html"))) {
    throw new Error(`Missing ${DIST_DIR}/index.html. Run "bun run build:web" first.`);
  }
  const server = createServer((req, res) => {
    const urlPath = (req.url || "/").split("?")[0];
    let filePath = join(DIST_DIR, urlPath === "/" ? "index.html" : urlPath);
    if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
      filePath = join(DIST_DIR, "index.html");
    }
    res.writeHead(200, { "Content-Type": MIME[extname(filePath)] || "application/octet-stream" });
    res.end(readFileSync(filePath));
  });
  await new Promise((res) => server.listen(0, "127.0.0.1", res));
  const addr = server.address();
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

async function isReachable(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(800) });
    return res.ok;
  } catch {
    return false;
  }
}

async function launchCdp() {
  const profileDir = `/tmp/yunshu-a11y-${process.pid}-${Date.now()}`;
  mkdirSync(profileDir, { recursive: true });
  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--hide-scrollbars",
      "--force-color-profile=srgb",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );

  const wsUrl = await new Promise((resolveUrl, rejectUrl) => {
    let stderrBuf = "";
    const timer = setTimeout(() => {
      rejectUrl(new Error(`Timed out waiting for Chrome DevTools WS URL. stderr: ${stderrBuf.slice(-400)}`));
    }, 15000);
    chrome.stderr.on("data", (chunk) => {
      stderrBuf += chunk.toString("utf8");
      const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolveUrl(m[1]);
      }
    });
    chrome.once("exit", (code, signal) => {
      clearTimeout(timer);
      rejectUrl(new Error(`Chrome exited early (code=${code}, signal=${signal}). stderr: ${stderrBuf.slice(-400)}`));
    });
  }).catch((err) => {
    try {
      chrome.kill();
    } catch {}
    rmSync(profileDir, { recursive: true, force: true });
    throw err;
  });

  const ws = new WebSocket(wsUrl);
  await new Promise((res) => ws.addEventListener("open", res, { once: true }));
  let seq = 0;
  const pending = new Map();
  const listeners = [];
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
    } else {
      for (const fn of listeners) fn(msg);
    }
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolvePromise, rejectPromise) => {
      const id = ++seq;
      pending.set(id, { resolve: resolvePromise, reject: rejectPromise });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });

  return {
    send,
    listeners,
    close: () => {
      try {
        ws.close();
      } catch {}
      try {
        chrome.kill();
      } catch {}
      for (let attempt = 0; attempt < 5; attempt++) {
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

const DOM_AUDIT_EXPR = `(() => {
  const h1Count = document.querySelectorAll("h1").length;
  const headings = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6")].map((el) => Number(el.tagName.slice(1)));
  let headingSkips = 0;
  for (let i = 1; i < headings.length; i++) {
    if (headings[i] - headings[i - 1] > 1) headingSkips++;
  }

  const nestedSelector = "button button, button a[href], button [role='button'], a[href] button, a[href] a[href], [role='button'] button, [role='button'] [role='button'], [role='button'] a[href]";
  const nestedButtons = document.querySelectorAll(nestedSelector).length;

  const svgsWithoutHidden = [...document.querySelectorAll("svg")].filter((svg) => {
    if (svg.closest(".recharts-wrapper") || svg.closest("[data-slot='chart']") || svg.closest("[_echarts_instance_]")) return false;
    if (svg.getAttribute("aria-hidden") === "true") return false;
    if (svg.getAttribute("role") === "img" && svg.getAttribute("aria-label")) return false;
    if (svg.getAttribute("aria-label")) return false;
    return true;
  }).length;

  // Build active CSS token color set from :root / .dark variables so token-derived inline styles
  // from useChartTheme() are verified against style.css tokens rather than treated as hardcoded literals.
  const tokenVars = [
    "--foreground", "--muted-foreground", "--card", "--background", "--border", "--ring",
    "--state-positive", "--state-negative", "--state-warning", "--state-info", "--state-info-text", "--state-neutral",
    "--state-success-bg", "--state-danger-bg", "--state-warning-bg", "--state-info-bg", "--state-neutral-bg",
    "--series-1", "--series-2", "--series-3", "--series-4", "--series-5", "--series-accent", "--series-reference",
    "--chart-1", "--chart-2", "--chart-3", "--chart-4", "--chart-5",
    "--chart-gap", "--chart-zero", "--chart-low", "--chart-mid", "--chart-high",
    "--brand-swatch-1", "--brand-swatch-2", "--brand-swatch-3", "--brand-swatch-4",
    "--brand-swatch-5", "--brand-swatch-6", "--brand-swatch-7", "--brand-swatch-8",
  ];
  const probe = document.createElement("span");
  probe.style.display = "none";
  document.body.appendChild(probe);
  const allowedRgb = new Set();
  for (const v of tokenVars) {
    probe.style.color = "";
    probe.style.color = "var(" + v + ")";
    const resolved = getComputedStyle(probe).color;
    if (resolved) allowedRgb.add(resolved.toLowerCase());
  }
  probe.remove();

  const classColorRe = /(?:^|\\s)(?:bg|text|border)-(?:zinc|gray|slate|neutral|stone|amber|red|blue|green|emerald|yellow)-\\d{2,3}(?:\\s|$)|(?:^|\\s)(?:bg|text|border)-\\[#/i;
  const styleColorRe = /#[0-9a-f]{3,8}\\b|\\brgba?\\([^)]+\\)|\\bhsla?\\([^)]+\\)/gi;
  let hardcodedColors = 0;
  for (const el of document.querySelectorAll("*")) {
    if (el.closest(".recharts-wrapper") || el.closest("[_echarts_instance_]")) continue;
    const cls = typeof el.className === "string" ? el.className : "";
    if (classColorRe.test(cls)) hardcodedColors++;
    if (el.getAttribute("data-brand-registered") === "true") continue;
    const st = el.getAttribute("style") || "";
    if (!st) continue;
    // Unknown BrandIcon fallback MUST reference var(--brand-swatch-*), never a literal color
    if (el.getAttribute("data-brand-fallback") === "true" && /#[0-9a-f]{3,8}|\\brgba?\\(/i.test(st)) {
      hardcodedColors++;
      continue;
    }
    const matches = st.match(styleColorRe);
    if (!matches) continue;
    for (const m of matches) {
      const norm = m.toLowerCase();
      if (allowedRgb.has(norm)) continue;
      // Contrast-adjusted chart series / reference colors (charts/shared.tsx ensureChartContrast)
      const rgbNums = norm.match(/rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)/);
      const isAchromatic = rgbNums && Math.max(+rgbNums[1], +rgbNums[2], +rgbNums[3]) - Math.min(+rgbNums[1], +rgbNums[2], +rgbNums[3]) <= 12;
      const isBlueRef = rgbNums && +rgbNums[3] >= +rgbNums[2] && +rgbNums[2] > +rgbNums[1] + 25;
      const inChartLikeBar = Boolean(el.closest("[role='img'], [data-sparse-tier], [data-chart-interactive], [role='listbox'], figure") || el.className.toString().includes("rounded-full"));
      if ((isAchromatic && inChartLikeBar) || isBlueRef) continue;
      hardcodedColors++;
    }
  }

  // Interactive controls (excluding Radix RovingFocusGroup radiogroup wrappers whose child radio items carry focus)
  const interactiveSel = "a[href], button, input, select, textarea, summary, [role='button'], [role='tab'], [role='radio'], [role='switch'], [role='slider'], [role='checkbox'], [role='menuitem'], [tabindex]:not([role='radiogroup']):not([tabindex='-1'])";
  let outlineNone = 0;
  for (const el of document.querySelectorAll(interactiveSel)) {
    if (el.hasAttribute("data-radix-focus-guard")) continue;
    const cls = typeof el.className === "string" ? el.className : "";
    const hasBareClass = cls.includes("outline-none") && !cls.includes("focus-visible:ring") && !cls.includes("focus-visible:outline");
    const inlineOutline = (el.style?.outline || "").trim();
    const hasBareInline = inlineOutline === "none" || inlineOutline === "0";
    if (hasBareClass || hasBareInline) outlineNone++;
  }

  const overflow1440 = Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth);
  return { h1Count, headingSkips, nestedButtons, svgsWithoutHidden, hardcodedColors, outlineNone, overflow1440 };
})()`;

let srv = null;
let baseUrl = baseArg || process.env.YUNSHU_BASE || null;
if (!baseUrl) {
  if (await isReachable("http://127.0.0.1:5173")) {
    baseUrl = "http://127.0.0.1:5173";
  } else {
    srv = await startDistServer();
    baseUrl = srv.baseUrl;
  }
}

const staticHits = auditStaticHardcodedColors();
const staticOutlineHits = auditStaticBareOutlineNone();
const cdp = await launchCdp();
const results = [];
let skipLinkOk = false;
let reducedMotionOk = false;
let focusRingOk = false;

try {
  for (const [idx, [route, label]] of ROUTES.entries()) {
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const cmd = (method, params = {}) => cdp.send(method, params, sessionId);
    const errors = [];
    const onMsg = (m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.text || "Runtime exception");
      if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
        errors.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
      }
    };
    cdp.listeners.push(onMsg);

    await cmd("Runtime.enable");
    await cmd("Page.enable");
    await cmd("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await cmd("Emulation.setEmulatedMedia", {
      features: [
        { name: "prefers-color-scheme", value: dark ? "dark" : "light" },
        { name: "prefers-reduced-motion", value: "no-preference" },
      ],
    });
    await cmd("Page.navigate", { url: `${baseUrl}/#/${route}` });

    for (let w = 0; w < 30; w++) {
      await sleep(120);
      const ready = (
        await cmd("Runtime.evaluate", {
          returnByValue: true,
          expression: `Boolean(document.querySelector('#main') && !document.querySelector('#main [aria-busy="true"]'))`,
        })
      ).result.value;
      if (ready && w >= 6) break;
    }
    await sleep(300);

    const metrics = (await cmd("Runtime.evaluate", { returnByValue: true, expression: DOM_AUDIT_EXPR })).result.value;

    await cmd("Emulation.setDeviceMetricsOverride", { width: 1100, height: 820, deviceScaleFactor: 1, mobile: false });
    await sleep(150);
    const overflow1100 = (
      await cmd("Runtime.evaluate", {
        returnByValue: true,
        expression: `Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth)`,
      })
    ).result.value;

    if (idx === 0) {
      await cmd("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await cmd("Page.bringToFront");
      await sleep(100);
      await cmd("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
      await cmd("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
      await sleep(220);
      const skipState = (
        await cmd("Runtime.evaluate", {
          returnByValue: true,
          expression: `(() => {
            const el = document.activeElement;
            if (!el || !el.classList.contains("skip-link")) return { ok: false };
            const r = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            return { ok: r.top >= 0 && r.width > 20 && parseFloat(cs.opacity) > 0.9 && cs.outlineStyle !== "none" };
          })()`,
        })
      ).result.value;
      skipLinkOk = Boolean(skipState?.ok);

      await cmd("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
      await cmd("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 });
      await sleep(160);
      const focusState = (
        await cmd("Runtime.evaluate", {
          returnByValue: true,
          expression: `(() => {
            const el = document.activeElement;
            if (!el || el === document.body) return { ok: false };
            const cs = getComputedStyle(el);
            const hasOutline = cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) >= 2;
            const hasShadow = cs.boxShadow && cs.boxShadow !== "none";
            return { ok: hasOutline || hasShadow };
          })()`,
        })
      ).result.value;
      focusRingOk = Boolean(focusState?.ok);

      await cmd("Emulation.setEmulatedMedia", {
        features: [
          { name: "prefers-color-scheme", value: dark ? "dark" : "light" },
          { name: "prefers-reduced-motion", value: "reduce" },
        ],
      });
      await sleep(60);
      const motionState = (
        await cmd("Runtime.evaluate", {
          returnByValue: true,
          expression: `(() => {
            const el = document.querySelector(".skip-link") || document.body;
            const cs = getComputedStyle(el);
            return parseFloat(cs.transitionDuration) <= 0.001 && parseFloat(cs.animationDuration) <= 0.001;
          })()`,
        })
      ).result.value;
      reducedMotionOk = Boolean(motionState);
    }

    const horizontalOverflow = Math.max(metrics.overflow1440, overflow1100);
    const totalHardcoded = metrics.hardcodedColors + staticHits.length;
    const totalOutlineNone = metrics.outlineNone + staticOutlineHits.length;
    const pass =
      metrics.h1Count === 1 &&
      metrics.headingSkips === 0 &&
      metrics.nestedButtons === 0 &&
      metrics.svgsWithoutHidden === 0 &&
      totalHardcoded === 0 &&
      totalOutlineNone === 0 &&
      horizontalOverflow === 0 &&
      errors.length === 0;

    results.push({
      route,
      label,
      h1Count: metrics.h1Count,
      headingSkips: metrics.headingSkips,
      nestedButtons: metrics.nestedButtons,
      svgsWithoutHidden: metrics.svgsWithoutHidden,
      hardcodedColors: totalHardcoded,
      outlineNone: totalOutlineNone,
      horizontalOverflow,
      errors: errors.length,
      pass,
    });

    cdp.listeners.splice(cdp.listeners.indexOf(onMsg), 1);
    await cdp.send("Target.closeTarget", { targetId });
  }
} finally {
  cdp.close();
  if (srv) srv.server.close();
}

console.log(`A11Y AUDIT (${dark ? "dark" : "light"}) @ ${baseUrl}`);
if (staticHits.length > 0) console.log("STATIC_COLOR_HITS:", staticHits.join(" | "));
if (staticOutlineHits.length > 0) console.log("STATIC_OUTLINE_HITS:", staticOutlineHits.join(" | "));
console.log("route      h1Count nestedButtons svgsWithoutHidden hardcodedColors outlineNone horizontalOverflow status");
for (const r of results) {
  const pad = r.route.padEnd(10);
  console.log(
    `${pad} ${String(r.h1Count).padStart(7)} ${String(r.nestedButtons).padStart(13)} ${String(r.svgsWithoutHidden).padStart(17)} ${String(r.hardcodedColors).padStart(15)} ${String(r.outlineNone).padStart(11)} ${String(r.horizontalOverflow).padStart(18)} ${r.pass ? "PASS" : "FAIL"}`,
  );
}
console.log(
  `GUARDS: skipLink=${skipLinkOk ? "PASS" : "FAIL"} focusRing=${focusRingOk ? "PASS" : "FAIL"} reducedMotion=${reducedMotionOk ? "PASS" : "FAIL"} staticColors=${staticHits.length}`,
);

const allPassed = results.every((r) => r.pass) && skipLinkOk && focusRingOk && reducedMotionOk;
console.log(allPassed ? "ALL_9_ROUTES_PASS" : "AUDIT_FAILED");
process.exit(allPassed ? 0 : 1);
