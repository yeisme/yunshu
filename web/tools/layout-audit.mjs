// 无依赖 CDP 布局与交互统一审计脚本：扫描 9 个路由（1440×900）+ 抽屉交互实测
// 用法：node tools/layout-audit.mjs [--base http://127.0.0.1:5173] [--dark]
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

const ALLOWED_OVERLAY_SIZES = new Set(["sm", "md", "lg"]);
const ALLOWED_OVERLAY_WIDTHS = new Set([384, 448, 640]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForSelector(cmd, selector, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = (
      await cmd("Runtime.evaluate", {
        returnByValue: true,
        expression: `Boolean(document.querySelector(${JSON.stringify(selector)}))`,
      })
    ).result.value;
    if (found) return true;
    await sleep(40);
  }
  return false;
}

async function waitForOverlayOpen(cmd, selector, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = (
      await cmd("Runtime.evaluate", {
        returnByValue: true,
        expression: `(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el || el.getAttribute("data-state") !== "open") return false;
          const active = document.activeElement;
          if (!active || !el.contains(active)) return false;
          const anims = typeof el.getAnimations === "function" ? el.getAnimations() : [];
          return anims.every((a) => a.playState === "finished" || a.playState === "idle");
        })()`,
      })
    ).result.value;
    if (ready) return true;
    await sleep(40);
  }
  return false;
}

async function waitForOverlayClosed(cmd, selector, triggerAttr, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  let last = { closed: false, focusReturned: false };
  while (Date.now() < deadline) {
    last = (
      await cmd("Runtime.evaluate", {
        returnByValue: true,
        expression: `(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          const closed = !el;
          const focusReturned = document.activeElement?.getAttribute("data-audit-trigger") === ${JSON.stringify(triggerAttr)};
          return { closed, focusReturned };
        })()`,
      })
    ).result.value;
    if (last.closed && last.focusReturned) return last;
    await sleep(40);
  }
  return last;
}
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

/** 静态扫描：抽屉/弹窗宽度档位与转圈加载器 */
function auditStaticLayout() {
  const overlaySizes = new Set();
  const rawOverlayWidthHits = [];
  const spinnerHits = [];

  for (const file of walkFiles(SRC_DIR)) {
    const rel = file.slice(ROOT.length + 1);
    const text = readFileSync(file, "utf8");
    const lines = text.split(/\r?\n/);

    if (!rel.startsWith("src/components/ui/")) {
      lines.forEach((line, idx) => {
        const trimmed = line.trimStart();
        if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
        if (/\banimate-spin\b|\bLoader2\b/.test(line)) {
          spinnerHits.push(`${rel}:${idx + 1}`);
        }
      });

      // Match DialogContent / SheetContent / ChartDetailSheet JSX opening tags
      const tagRe = /<(DialogContent|SheetContent|ChartDetailSheet)\b([^>]*)>/gs;
      let match;
      while ((match = tagRe.exec(text)) !== null) {
        const tag = match[1];
        const attrs = match[2] || "";
        const sizeM = attrs.match(/\bsize\s*=\s*(?:"([^"]+)"|\{'([^']+)'\}|\{"([^"]+)"\})/);
        const rawMaxW = attrs.match(/\b(?:sm:|md:|lg:)?max-w-[^\s"'}]+/g);
        if (rawMaxW) {
          const lineNo = text.slice(0, match.index).split(/\r?\n/).length;
          rawOverlayWidthHits.push(`${rel}:${lineNo} <${tag}> (${rawMaxW.join(", ")})`);
        }
        const resolvedSize = sizeM ? (sizeM[1] || sizeM[2] || sizeM[3]) : "md";
        overlaySizes.add(resolvedSize);
      }
    }
  }

  return {
    overlaySizes: [...overlaySizes].sort(),
    rawOverlayWidthHits,
    spinnerHits,
  };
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
  const profileDir = `/tmp/yunshu-layout-${process.pid}-${Date.now()}`;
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
    try {
      rmSync(profileDir, { recursive: true, force: true });
    } catch {}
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
      for (let attempt = 0; attempt < 6; attempt++) {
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

const ROUTE_AUDIT_EXPR = `(() => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const cs = getComputedStyle(el);
    return cs.display !== "none" && cs.visibility !== "hidden" && parseFloat(cs.opacity) > 0;
  };
  const isOpaqueCard = (el) => {
    if (!isVisible(el)) return false;
    const cs = getComputedStyle(el);
    // Settings FLAT_SECTION_CLS flattens legacy Section cards into borderless hairline panels
    if (cs.backgroundColor === "rgba(0, 0, 0, 0)" || cs.backgroundColor === "transparent") return false;
    return true;
  };

  const main = document.querySelector("#main");
  if (!main) return { error: "Missing #main" };

  // 1. Card paddings (measured on visible opaque [data-slot="card"])
  const cards = [...main.querySelectorAll('[data-slot="card"]')].filter(isOpaqueCard);
  const cardPaddings = [];
  let nestedCards = 0;
  for (const c of cards) {
    const cs = getComputedStyle(c);
    const pt = Math.round(parseFloat(cs.paddingTop));
    let px = Math.round(parseFloat(cs.paddingLeft));
    if (px === 0) {
      // Standard Card applies horizontal padding on inner CardHeader / CardContent
      const inner = c.querySelector(':scope > [data-slot="card-content"], :scope > [data-slot="card-header"]');
      if (inner) px = Math.round(parseFloat(getComputedStyle(inner).paddingLeft));
    }
    cardPaddings.push(pt === px ? pt + "px" : pt + "/" + px + "px");

    let p = c.parentElement;
    while (p && p !== main) {
      if (p.getAttribute("data-slot") === "card" && isOpaqueCard(p)) {
        nestedCards++;
        break;
      }
      p = p.parentElement;
    }
  }

  // 2. Consecutive / sibling card wall groups (>= 3 sibling visible opaque cards sharing same parent)
  const parentCardMap = new Map();
  for (const c of cards) {
    const p = c.parentElement;
    if (!p) continue;
    parentCardMap.set(p, (parentCardMap.get(p) || 0) + 1);
  }
  const cardWallGroups = [];
  for (const [parent, count] of parentCardMap.entries()) {
    if (count >= 3) {
      cardWallGroups.push({
        parent: parent.getAttribute("data-testid") || parent.className.toString().slice(0, 48),
        count,
      });
    }
  }

  // 3. Section gaps (page root + primary grid/flex section containers inside #main)
  const sectionGaps = [];
  const pageRoot = main.firstElementChild;
  const checkGapContainer = (el) => {
    if (!el || !isVisible(el)) return;
    const cs = getComputedStyle(el);
    if (cs.display !== "grid" && cs.display !== "flex") return;
    const kids = [...el.children].filter(isVisible);
    if (kids.length < 2) return;
    const rg = Math.round(parseFloat(cs.rowGap) || 0);
    const cg = Math.round(parseFloat(cs.columnGap) || 0);
    if (rg > 0) sectionGaps.push(rg);
    if (cg > 0 && cg !== rg) sectionGaps.push(cg);
  };
  if (pageRoot) {
    checkGapContainer(pageRoot);
    for (const child of pageRoot.children) {
      // Only direct layout grid/flex wrappers grouping peer blocks (not inline toolbars/text rows)
      const cs = getComputedStyle(child);
      const hasSectionChild = child.querySelector(':scope > [data-slot="card"], :scope > [data-slot="kpi-strip"], :scope > section, :scope > div > [data-slot="card"]');
      if ((cs.display === "grid" || cs.display === "flex") && hasSectionChild) {
        checkGapContainer(child);
      }
    }
  }

  // 4. Font sizes across #main (excluding SVG chart internals & sr-only)
  const fontSizes = new Set();
  for (const el of main.querySelectorAll("*")) {
    if (el.closest("svg") || el.classList.contains("sr-only")) continue;
    if (!isVisible(el)) continue;
    let hasDirectText = false;
    for (const n of el.childNodes) {
      if (n.nodeType === 3 && n.textContent && n.textContent.trim().length > 0) {
        hasDirectText = true;
        break;
      }
    }
    if (!hasDirectText) continue;
    const fs = Math.round(parseFloat(getComputedStyle(el).fontSize));
    if (fs > 0) fontSizes.add(fs);
  }

  // 5. Button sizes across visible [data-slot="button"]
  const buttonHeights = new Set();
  let undersizedButtons = 0;
  for (const btn of document.querySelectorAll('[data-slot="button"]')) {
    if (!isVisible(btn)) continue;
    const r = btn.getBoundingClientRect();
    const h = Math.round(r.height);
    buttonHeights.add(h);
    const dataSize = btn.getAttribute("data-size") || "";
    const hasExpandedHit = dataSize === "xs" || dataSize === "icon-xs";
    if (h < 32 && !hasExpandedHit) undersizedButtons++;
  }

  // 6. Runtime spinning elements
  const spinners = [...document.querySelectorAll(".animate-spin")].filter(isVisible).length;

  return {
    cardCount: cards.length,
    cardPaddings: [...new Set(cardPaddings)].sort(),
    sectionGaps: [...new Set(sectionGaps)].sort((a, b) => a - b),
    fontSizes: [...fontSizes].sort((a, b) => a - b),
    buttonHeights: [...buttonHeights].sort((a, b) => a - b),
    undersizedButtons,
    nestedCards,
    cardWallGroups,
    spinners,
  };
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

const staticAudit = auditStaticLayout();
const cdp = await launchCdp();

const routeResults = [];
const allCardPaddings = new Set();
const allSectionGaps = new Set();
const allFontSizes = new Set();
const allButtonHeights = new Set();
const runtimeDrawerWidths = new Set();
const drawerChecks = [];
let totalNestedCards = 0;
let totalCardWalls = 0;
let totalSpinners = staticAudit.spinnerHits.length;
let totalUndersizedButtons = 0;

try {
  for (const [route, label] of ROUTES) {
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    const cmd = (method, params = {}) => cdp.send(method, params, sessionId);

    await cmd("Runtime.enable");
    await cmd("Page.enable");
    await cmd("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await cmd("Emulation.setEmulatedMedia", {
      features: [
        { name: "prefers-color-scheme", value: dark ? "dark" : "light" },
        { name: "prefers-reduced-motion", value: "reduce" },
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
    await sleep(250);

    const m = (await cmd("Runtime.evaluate", { returnByValue: true, expression: ROUTE_AUDIT_EXPR })).result.value;
    for (const p of m.cardPaddings) allCardPaddings.add(p);
    for (const g of m.sectionGaps) allSectionGaps.add(g);
    for (const f of m.fontSizes) allFontSizes.add(f);
    for (const b of m.buttonHeights) allButtonHeights.add(b);
    totalNestedCards += m.nestedCards;
    totalCardWalls += m.cardWallGroups.length;
    totalSpinners += m.spinners;
    totalUndersizedButtons += m.undersizedButtons;

    routeResults.push({ route, label, ...m });

    // Runtime drawer / dialog width + Esc close + focus return + keyboard row verification
    if (route === "today") {
      const opened = (
        await cmd("Runtime.evaluate", {
          returnByValue: true,
          expression: `(() => {
            const row = document.querySelector(".today-entry-row");
            if (!row) return false;
            row.setAttribute("data-audit-trigger", "today-row");
            row.focus();
            row.click();
            return true;
          })()`,
        })
      ).result.value;
      if (opened) {
        await waitForOverlayOpen(cmd, '[data-slot="sheet-content"]');
        const info = (
          await cmd("Runtime.evaluate", {
            returnByValue: true,
            expression: `(() => {
              const el = document.querySelector('[data-slot="sheet-content"]');
              if (!el) return null;
              const r = el.getBoundingClientRect();
              return { width: Math.round(r.width), size: el.getAttribute("data-overlay-size"), rightEdge: Math.round(window.innerWidth - r.right) };
            })()`,
          })
        ).result.value;
        await cmd("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
        await cmd("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
        const after = await waitForOverlayClosed(cmd, '[data-slot="sheet-content"]', "today-row");
        if (info?.width) runtimeDrawerWidths.add(info.width);
        drawerChecks.push({ name: "Today ChartDetailSheet (md)", ...info, escCloses: after.closed, focusReturned: after.focusReturned });
      }
    }

    if (route === "balance") {
      const focused = (
        await cmd("Runtime.evaluate", {
          returnByValue: true,
          expression: `(() => {
            const row = document.querySelector("tbody tr[tabindex='0']");
            if (!row) return false;
            row.setAttribute("data-audit-trigger", "balance-row");
            row.focus();
            return true;
          })()`,
        })
      ).result.value;
      if (focused) {
        await cmd("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
        await cmd("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
        await waitForOverlayOpen(cmd, '[data-slot="sheet-content"]');
        const info = (
          await cmd("Runtime.evaluate", {
            returnByValue: true,
            expression: `(() => {
              const el = document.querySelector('[data-slot="sheet-content"]');
              if (!el) return null;
              const r = el.getBoundingClientRect();
              return { width: Math.round(r.width), size: el.getAttribute("data-overlay-size"), rightEdge: Math.round(window.innerWidth - r.right) };
            })()`,
          })
        ).result.value;
        await cmd("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
        await cmd("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
        const after = await waitForOverlayClosed(cmd, '[data-slot="sheet-content"]', "balance-row");
        if (info?.width) runtimeDrawerWidths.add(info.width);
        drawerChecks.push({ name: "Balance TableRow Enter -> Detail (md)", ...info, escCloses: after.closed, focusReturned: after.focusReturned });
      }
    }

    if (route === "ventures") {
      const opened = (
        await cmd("Runtime.evaluate", {
          returnByValue: true,
          expression: `(() => {
            const card = document.querySelector('[data-testid^="venture-card-"]');
            if (!card) return false;
            card.setAttribute("data-audit-trigger", "venture-card");
            card.focus();
            card.click();
            return true;
          })()`,
        })
      ).result.value;
      if (opened) {
        await waitForOverlayOpen(cmd, '[data-slot="sheet-content"]');
        const info = (
          await cmd("Runtime.evaluate", {
            returnByValue: true,
            expression: `(() => {
              const el = document.querySelector('[data-slot="sheet-content"]');
              if (!el) return null;
              const r = el.getBoundingClientRect();
              return { width: Math.round(r.width), size: el.getAttribute("data-overlay-size"), rightEdge: Math.round(window.innerWidth - r.right) };
            })()`,
          })
        ).result.value;
        await cmd("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
        await cmd("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
        const after = await waitForOverlayClosed(cmd, '[data-slot="sheet-content"]', "venture-card");
        if (info?.width) runtimeDrawerWidths.add(info.width);
        drawerChecks.push({ name: "VentureDetailSheet (lg)", ...info, escCloses: after.closed, focusReturned: after.focusReturned });
      }
    }

    if (route === "settings") {
      const openedConfirm = (
        await cmd("Runtime.evaluate", {
          returnByValue: true,
          expression: `(() => {
            const dataTab = document.querySelector('[data-testid="settings-tab-data"]');
            if (!dataTab) return false;
            dataTab.click();
            return true;
          })()`,
        })
      ).result.value;
      if (openedConfirm) {
        await waitForSelector(cmd, '[data-testid^="restore-backup-"]');
        const triggered = (
          await cmd("Runtime.evaluate", {
            returnByValue: true,
            expression: `(() => {
              const btn = document.querySelector('[data-testid^="restore-backup-"]');
              if (!btn) return false;
              btn.setAttribute("data-audit-trigger", "restore-backup");
              btn.focus();
              btn.click();
              return true;
            })()`,
          })
        ).result.value;
        if (triggered) {
          await waitForOverlayOpen(cmd, '[data-slot="dialog-content"]');
          const info = (
            await cmd("Runtime.evaluate", {
              returnByValue: true,
              expression: `(() => {
                const el = document.querySelector('[data-slot="dialog-content"]');
                if (!el) return null;
                const r = el.getBoundingClientRect();
                return { width: Math.round(r.width), size: el.getAttribute("data-overlay-size"), rightEdge: 0 };
              })()`,
            })
          ).result.value;
          // Click outside at (12, 12): confirmation dialog MUST NOT close (preventOutsideClose)
          await cmd("Input.dispatchMouseEvent", { type: "mousePressed", x: 12, y: 12, button: "left", clickCount: 1 });
          await cmd("Input.dispatchMouseEvent", { type: "mouseReleased", x: 12, y: 12, button: "left", clickCount: 1 });
          await sleep(160);
          const stayedOpenOnBackdrop = (
            await cmd("Runtime.evaluate", {
              returnByValue: true,
              expression: `Boolean(document.querySelector('[data-slot="dialog-content"]'))`,
            })
          ).result.value;
          await cmd("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
          await cmd("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
          const after = await waitForOverlayClosed(cmd, '[data-slot="dialog-content"]', "restore-backup");
          if (info?.width) runtimeDrawerWidths.add(info.width);
          drawerChecks.push({ name: "Settings Restore Confirm (sm)", ...info, escCloses: after.closed && stayedOpenOnBackdrop, focusReturned: after.focusReturned, outsideBlocked: stayedOpenOnBackdrop });
        }
      }
    }

    await cdp.send("Target.closeTarget", { targetId });
  }
} finally {
  cdp.close();
  if (srv) srv.server.close();
}

// Evaluate thresholds
const overlaySizeValid = staticAudit.overlaySizes.every((s) => ALLOWED_OVERLAY_SIZES.has(s));
const runtimeDrawerValid = [...runtimeDrawerWidths].every((w) => ALLOWED_OVERLAY_WIDTHS.has(w));
const drawerEscOk = drawerChecks.every((d) => d.escCloses && d.rightEdge === 0);

const checks = [
  {
    name: "drawerWidths",
    label: "抽屉/浮层宽度种类",
    actual: staticAudit.overlaySizes.length,
    limit: "≤ 3",
    detail: `static=[${staticAudit.overlaySizes.join(",")}] runtime=[${[...runtimeDrawerWidths].sort((a, b) => a - b).join(",")}px] rawOverrides=${staticAudit.rawOverlayWidthHits.length}`,
    pass: staticAudit.overlaySizes.length <= 3 && overlaySizeValid && staticAudit.rawOverlayWidthHits.length === 0 && runtimeDrawerValid && drawerEscOk,
  },
  {
    name: "cardPaddings",
    label: "卡片内边距种类",
    actual: allCardPaddings.size,
    limit: "≤ 2",
    detail: `[${[...allCardPaddings].sort().join(", ")}]`,
    pass: allCardPaddings.size <= 2,
  },
  {
    name: "sectionGaps",
    label: "区块间距种类",
    actual: allSectionGaps.size,
    limit: "≤ 3",
    detail: `[${[...allSectionGaps].sort((a, b) => a - b).map((g) => `${g}px`).join(", ")}]`,
    pass: allSectionGaps.size <= 3,
  },
  {
    name: "fontSizes",
    label: "字号种类",
    actual: allFontSizes.size,
    limit: "≤ 6",
    detail: `[${[...allFontSizes].sort((a, b) => a - b).map((f) => `${f}px`).join(", ")}]`,
    pass: allFontSizes.size <= 6,
  },
  {
    name: "buttonSizes",
    label: "按钮尺寸种类",
    actual: allButtonHeights.size,
    limit: "≤ 4",
    detail: `[${[...allButtonHeights].sort((a, b) => a - b).map((b) => `${b}px`).join(", ")}] undersized=${totalUndersizedButtons}`,
    pass: allButtonHeights.size <= 4 && totalUndersizedButtons === 0,
  },
  {
    name: "nestedCards",
    label: "嵌套卡片数",
    actual: totalNestedCards,
    limit: "= 0",
    detail: `${totalNestedCards}`,
    pass: totalNestedCards === 0,
  },
  {
    name: "cardWalls",
    label: "连续同级卡片≥3组数",
    actual: totalCardWalls,
    limit: "= 0",
    detail: `${totalCardWalls}`,
    pass: totalCardWalls === 0,
  },
  {
    name: "spinners",
    label: "转圈加载器数量",
    actual: totalSpinners,
    limit: "= 0",
    detail: `static=${staticAudit.spinnerHits.length}`,
    pass: totalSpinners === 0,
  },
];

console.log(`=== Yunshu Layout Audit (${dark ? "dark" : "light"}) @ ${baseUrl} ===`);
console.log("route      | cards | cardPads       | secGaps     | fontSizes           | btnH       | nest | walls");
console.log("-----------+-------+----------------+-------------+---------------------+------------+------+------");
for (const r of routeResults) {
  console.log(
    [
      r.route.padEnd(10),
      String(r.cardCount).padStart(5),
      r.cardPaddings.join(",").padEnd(14),
      r.sectionGaps.map((g) => `${g}`).join(",").padEnd(11),
      r.fontSizes.join(",").padEnd(19),
      r.buttonHeights.join(",").padEnd(10),
      String(r.nestedCards).padStart(4),
      String(r.cardWallGroups.length).padStart(5),
    ].join(" | "),
  );
  if (r.cardWallGroups.length > 0) {
    console.log(`   -> cardWalls on ${r.route}:`, JSON.stringify(r.cardWallGroups));
  }
}

console.log("\n=== Interactive Drawer & Dialog Checks ===");
for (const d of drawerChecks) {
  const extra = [
    d.focusReturned !== undefined ? `focusReturned=${d.focusReturned}` : null,
    d.outsideBlocked !== undefined ? `outsideBlocked=${d.outsideBlocked}` : null,
  ]
    .filter(Boolean)
    .join(" ");
  console.log(`- ${d.name}: width=${d.width}px size=${d.size} rightEdge=${d.rightEdge}px escCloses=${d.escCloses}${extra ? ` ${extra}` : ""}`);
}

if (staticAudit.rawOverlayWidthHits.length > 0) {
  console.log("\n[FAIL] Raw overlay width overrides found:");
  for (const h of staticAudit.rawOverlayWidthHits) console.log(`  - ${h}`);
}
if (staticAudit.spinnerHits.length > 0) {
  console.log("\n[FAIL] Spinner occurrences found:");
  for (const h of staticAudit.spinnerHits) console.log(`  - ${h}`);
}

console.log("\n=== Threshold Summary ===");
for (const c of checks) {
  console.log(`${c.pass ? "PASS" : "FAIL"} | ${c.label.padEnd(16)} | ${String(c.actual).padStart(2)} (${c.limit}) | ${c.detail}`);
}

const allPass = checks.every((c) => c.pass);
console.log(allPass ? "LAYOUT_AUDIT_PASS" : "LAYOUT_AUDIT_FAIL");
process.exit(allPass ? 0 : 1);
