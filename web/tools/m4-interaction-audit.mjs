// 无依赖 CDP M4 交互端到端回归审计脚本
// 覆盖（8 项交互用例 + 1 项运行时控制台检查）：隐私遮罩、快捷键帮助窗、⌘K 命令面板与谓词、账本键盘分拣与 4 秒延时撤销、资产过期快速盘点、CSV 导入样本与模板流程、持久化归类规则工作台、设置页备份与恢复 UX
// 用法：node tools/m4-interaction-audit.mjs [--base http://127.0.0.1:5173] [--dark] [--verbose]
// 只有全部检查通过（且 0 console.error / 未捕获异常）才打印 M4_INTERACTION_AUDIT_PASS 并以 0 退出；否则打印 M4_INTERACTION_AUDIT_FAIL 并以 1 退出。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { startGoPreviewServer } from "./preview-server.mjs";

const MAC_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const LINUX_CHROME = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
const ROOT = resolve(import.meta.dirname, "..");
const DIST_DIR = join(ROOT, "dist");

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

function resolveChromeBin() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  if (existsSync(MAC_CHROME)) return MAC_CHROME;
  for (const candidate of LINUX_CHROME) {
    if (existsSync(candidate)) return candidate;
  }
  return MAC_CHROME;
}

function parseCliArgs(argv) {
  let dark = false;
  let verbose = false;
  let baseUrl = process.env.YUNSHU_BASE || null;
  let baseSpecified = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dark") {
      dark = true;
    } else if (a === "--verbose") {
      verbose = true;
    } else if (a === "--base") {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error("Missing URL value after --base");
      }
      baseUrl = next;
      baseSpecified = true;
      i++;
    } else if (a.startsWith("--base=")) {
      const val = a.slice("--base=".length);
      if (!val) {
        throw new Error("Missing URL value after --base=");
      }
      baseUrl = val;
      baseSpecified = true;
    }
  }

  if (baseUrl) {
    let parsed;
    try {
      parsed = new URL(baseUrl);
    } catch {
      throw new Error(`Invalid --base URL: ${baseUrl}`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`Unsupported --base URL protocol: ${parsed.protocol}`);
    }
    baseUrl = baseUrl.replace(/\/+$/, "");
  }

  return { dark, verbose, baseUrl, baseSpecified };
}

async function startDistServer() {
  return startGoPreviewServer({ webDir: ROOT, distDir: DIST_DIR });
}

async function launchCdp(chromeBin) {
  let profileDir = null;
  let chrome = null;
  let wsUrl = process.env.YUNSHU_CHROME_WS || null;
  if (!wsUrl) {
    profileDir = `/tmp/yunshu-m4-${process.pid}-${Date.now()}`;
    mkdirSync(profileDir, { recursive: true });
    chrome = spawn(
      chromeBin,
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

    wsUrl = await new Promise((resolveUrl, rejectUrl) => {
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
  }

  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res, { once: true });
    ws.addEventListener("error", (e) => rej(new Error(`CDP WebSocket error: ${e.message || "unknown"}`)), { once: true });
  });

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

  const send = (method, params = {}, sessionId, timeoutMs = 20000) =>
    new Promise((resolvePromise, rejectPromise) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectPromise(new Error(`CDP timeout: ${method}`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolvePromise(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          rejectPromise(e);
        },
      });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });

  return {
    send,
    listeners,
    close: () => {
      try {
        ws.close();
      } catch {}
      if (!chrome) return;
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

let createLock = Promise.resolve();
async function openSession(cdp, baseUrl, dark) {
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
  const cmd = (method, params = {}, timeoutMs = 45000) => cdp.send(method, params, sessionId, timeoutMs);

  const errors = [];
  const onMsg = (m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === "Runtime.exceptionThrown") {
      const details = m.params.exceptionDetails;
      errors.push(details?.exception?.description || details?.text || "Runtime exception");
    }
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
      const text = (m.params.args || []).map((a) => a.value ?? a.description ?? "").join(" ");
      errors.push(`console.error: ${text}`);
    }
  };
  cdp.listeners.push(onMsg);

  await cmd("Runtime.enable");
  await cmd("Page.enable");
  await cmd("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await cmd("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-color-scheme", value: dark ? "dark" : "light" },
      { name: "prefers-reduced-motion", value: "reduce" },
    ],
  });

  const evaluate = async (expression, awaitPromise = false) => {
    const res = await cmd("Runtime.evaluate", { expression, returnByValue: true, awaitPromise });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || "Evaluate exception");
    }
    return res.result?.value;
  };

  const waitFor = async (expression, timeoutMs = 6000, intervalMs = 60) => {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (await evaluate(`Boolean(${expression})`)) return true;
      await sleep(intervalMs);
    }
    return false;
  };

  const waitFrames = (n = 2) =>
    evaluate(`(async () => { for (let i = 0; i < ${n}; i++) await new Promise((r) => requestAnimationFrame(r)); })()`, true);

  let booted = false;
  const goto = async (hashPath) => {
    const hash = hashPath.startsWith("/#") ? hashPath.slice(1) : hashPath;
    if (!booted) {
      const url = `${baseUrl}${hashPath}`;
      const nav = await cmd("Page.navigate", { url });
      if (nav?.errorText) {
        throw new Error(`Navigation failed (${nav.errorText}) for ${url}`);
      }
      booted = true;
    } else {
      await evaluate(`location.hash = ${JSON.stringify(hash)}`);
    }
    const ready = await waitFor(
      `location.hash === ${JSON.stringify(hash)} && document.querySelector('#main') && document.querySelector('#main').children.length > 0 && !document.querySelector('#main [aria-busy="true"]')`,
      7000,
      35,
    );
    if (!ready) {
      throw new Error(`Target failed to render #main within timeout at ${baseUrl}${hashPath}`);
    }
    await waitFrames(2);
  };

  const press = async (selector) => {
    const locate = () =>
      evaluate(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        el.scrollIntoView({ block: "center", inline: "nearest" });
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return null;
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        const hit = document.elementFromPoint(x, y);
        return { x, y, hittable: Boolean(hit && (hit === el || el.contains(hit))) };
      })()`);
    let pt = await locate();
    if (!pt || !pt.hittable) return false;
    await sleep(60);
    // Re-measure right before clicking so async RPC layout settles don't shift coordinates mid-click.
    pt = (await locate()) ?? pt;
    if (!pt || !pt.hittable) return false;
    await cmd("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y });
    await cmd("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
    await cmd("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", clickCount: 1 });
    return true;
  };

  const dispatchKey = async ({ key, code, vk, modifiers = 0, text, unmodifiedText }) => {
    const downParams = {
      type: text ? "keyDown" : "rawKeyDown",
      key,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
      modifiers,
      ...(text ? { text, unmodifiedText: unmodifiedText ?? text } : {}),
    };
    await cmd("Input.dispatchKeyEvent", downParams);
    await cmd("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
      modifiers,
    });
  };

  const focusNonEditable = async () => {
    await evaluate(`(() => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      const main = document.getElementById("main");
      if (main) main.focus();
    })()`);
    await sleep(40);
  };

  const close = async () => {
    const idx = cdp.listeners.indexOf(onMsg);
    if (idx >= 0) cdp.listeners.splice(idx, 1);
    await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
    await cdp.send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
  };

  return { cmd, evaluate, waitFrames, waitFor, goto, press, dispatchKey, focusNonEditable, close, errors };
}

const checks = [];
const record = (name, ok, detail = "") => {
  checks.push({ name, ok: Boolean(ok), detail });
};

let parsedArgs;
try {
  parsedArgs = parseCliArgs(process.argv.slice(2));
} catch (err) {
  console.error(`FAIL | 参数校验 | ${err.message}`);
  console.log("M4_INTERACTION_AUDIT_FAIL (1)");
  process.exit(1);
}

const { dark, verbose, baseUrl: argBase, baseSpecified } = parsedArgs;
const chromeBin = resolveChromeBin();
if (!existsSync(chromeBin)) {
  console.error(`FAIL | 环境检查 | Chrome binary not found at ${chromeBin}`);
  console.log("M4_INTERACTION_AUDIT_FAIL (1)");
  process.exit(1);
}

let srv = null;
let baseUrl = argBase;
if (!baseUrl) {
  if (baseSpecified) {
    console.error("FAIL | 参数校验 | Empty --base URL");
    console.log("M4_INTERACTION_AUDIT_FAIL (1)");
    process.exit(1);
  }
  srv = await startDistServer();
  baseUrl = srv.baseUrl;
}

let cdp = null;
const allErrors = [];
const slotChecks = new Array(8).fill(null);
const recordAt = (idx, name, ok, detail = "") => {
  slotChecks[idx] = { name, ok: Boolean(ok), detail };
};

try {
  cdp = await launchCdp(chromeBin);

  // Run independent interaction journeys across 3 parallel isolated BrowserContexts
  await Promise.all([
    // Lane A: Cases 1, 2, 3 (all on /#/today)
    (async () => {
      const session = await openSession(cdp, baseUrl, dark);
      try {
        // 用例 1：隐私遮罩 (privacy-toggle-btn) — fresh isolated BrowserContext guarantees clean localStorage
        try {
          await session.goto("/#/today");
          const reloaded = await session.waitFor(
            `document.querySelector('[data-testid="today-workbench"]') && document.querySelector('[data-testid="privacy-toggle-btn"]')`,
            7000,
          );
          await session.waitFrames(2);

          const before = await session.evaluate(`(() => {
            const btn = document.querySelector('[data-testid="privacy-toggle-btn"]');
            const kpiText = document.querySelector('[data-testid="today-kpi-strip"]')?.textContent || "";
            const maskedNodes = document.querySelectorAll('[data-privacy-masked="true"]').length;
            return {
              pressed: btn?.getAttribute("aria-pressed"),
              maskedNodes,
              hasYen: /[¥￥]/.test(kpiText) || [...document.querySelectorAll('[data-testid="today-recent"] .num')].some((el) => /[¥￥]/.test(el.textContent || "")),
            };
          })()`);

          const clickedOn = await session.press('[data-testid="privacy-toggle-btn"]');
          await session.waitFor(`document.querySelector('[data-testid="privacy-toggle-btn"]')?.getAttribute("aria-pressed") === "true"`, 2000);
          await session.waitFrames(2);

          const maskedState = await session.evaluate(`(() => {
            const btn = document.querySelector('[data-testid="privacy-toggle-btn"]');
            const maskedEls = [...document.querySelectorAll('[data-privacy-masked="true"]')];
            const allBullets = maskedEls.length > 0 && maskedEls.every((el) => (el.textContent || "").trim() === "••••");
            const kpiText = document.querySelector('[data-testid="today-kpi-strip"]')?.textContent || "";
            return {
              pressed: btn?.getAttribute("aria-pressed"),
              maskedCount: maskedEls.length,
              allBullets,
              kpiHasBullets: kpiText.includes("••••"),
            };
          })()`);

          const clickedOff = await session.press('[data-testid="privacy-toggle-btn"]');
          await session.waitFor(`document.querySelector('[data-testid="privacy-toggle-btn"]')?.getAttribute("aria-pressed") === "false"`, 2000);
          await session.waitFrames(2);

          const restoredState = await session.evaluate(`(() => {
            const btn = document.querySelector('[data-testid="privacy-toggle-btn"]');
            const maskedCount = document.querySelectorAll('[data-privacy-masked="true"]').length;
            const kpiText = document.querySelector('[data-testid="today-kpi-strip"]')?.textContent || "";
            return {
              pressed: btn?.getAttribute("aria-pressed"),
              maskedCount,
              kpiHasYen: /[¥￥]/.test(kpiText),
              kpiStillBullets: kpiText.includes("••••"),
            };
          })()`);

          const ok =
            reloaded &&
            clickedOn &&
            clickedOff &&
            before.pressed === "false" &&
            before.maskedNodes === 0 &&
            before.hasYen &&
            maskedState.pressed === "true" &&
            maskedState.maskedCount > 0 &&
            maskedState.allBullets &&
            maskedState.kpiHasBullets &&
            restoredState.pressed === "false" &&
            restoredState.maskedCount === 0 &&
            restoredState.kpiHasYen &&
            !restoredState.kpiStillBullets;

          recordAt(
            0,
            "1. 隐私遮罩 (privacy-toggle-btn)",
            ok,
            `maskedCount=${maskedState.maskedCount} kpiBullets=${maskedState.kpiHasBullets} restoredYen=${restoredState.kpiHasYen}`,
          );
        } catch (err) {
          recordAt(0, "1. 隐私遮罩 (privacy-toggle-btn)", false, err.message);
        }

        // 用例 2：快捷键帮助窗 (?)
        try {
          await session.focusNonEditable();
          await session.dispatchKey({
            key: "?",
            code: "Slash",
            vk: 191,
            modifiers: 8,
            text: "?",
            unmodifiedText: "?",
          });
          const opened = await session.waitFor(`document.querySelector('[data-testid="shortcut-help-dialog"]')`, 2500);
          await session.waitFrames(2);
          const info = await session.evaluate(`(() => {
            const dlg = document.querySelector('[data-testid="shortcut-help-dialog"]');
            if (!dlg) return { found: false, kbdCount: 0, sections: 0 };
            return {
              found: true,
              kbdCount: dlg.querySelectorAll("kbd").length,
              sections: dlg.querySelectorAll("section").length,
            };
          })()`);

          await session.dispatchKey({ key: "Escape", code: "Escape", vk: 27 });
          const closed = await session.waitFor(`!document.querySelector('[data-testid="shortcut-help-dialog"]')`, 2500);

          const ok = opened && info.found && info.kbdCount >= 10 && info.sections >= 4 && closed;
          recordAt(
            1,
            "2. 快捷键帮助窗 (?)",
            ok,
            `opened=${opened} sections=${info.sections} kbd=${info.kbdCount} escClosed=${closed}`,
          );
        } catch (err) {
          recordAt(1, "2. 快捷键帮助窗 (?)", false, err.message);
        }

        // 用例 3：⌘K 命令面板与谓词/快捷操作
        try {
          await session.focusNonEditable();
          await session.dispatchKey({ key: "k", code: "KeyK", vk: 75, modifiers: 2 });
          const opened = await session.waitFor(`document.querySelector('[data-testid="global-search-dialog"]')`, 2500);
          const actionsLoaded = await session.waitFor(
            `document.querySelectorAll('[data-testid="search-group-actions"] [data-slot="command-item"]').length === 6`,
            4000,
          );

          const initialInfo = await session.evaluate(`(() => {
            const group = document.querySelector('[data-testid="search-group-actions"]');
            const items = group ? [...group.querySelectorAll('[data-slot="command-item"]')] : [];
            const ids = items.map((el) => el.getAttribute("data-testid"));
            return {
              actionCount: items.length,
              hasQuickEntry: ids.includes("search-item-action:quick-entry"),
              hasPasteQuickEntry: ids.includes("search-item-action:paste-quick-entry"),
              hasImportCsv: ids.includes("search-item-action:import-csv"),
              hasPrivacyMask: ids.includes("search-item-action:privacy-mask"),
            };
          })()`);

          await session.evaluate(`(() => {
            const input = document.querySelector('[data-testid="global-search-input"]');
            if (input) { input.focus(); input.select(); }
          })()`);
          await session.cmd("Input.insertText", { text: ">500" });
          await sleep(180);
          const gt500Ready = await session.waitFor(
            `!document.querySelector('[data-testid="global-search-loading"]') && document.querySelectorAll('[data-testid="search-group-entry"] [data-slot="command-item"]').length > 0`,
            3000,
          );
          const gt500Info = await session.evaluate(`(() => {
            const items = [...document.querySelectorAll('[data-testid="search-group-entry"] [data-slot="command-item"]')];
            const empty = Boolean(document.querySelector('[data-testid="search-empty-state"]'));
            return { count: items.length, empty };
          })()`);

          await session.evaluate(`(() => {
            const input = document.querySelector('[data-testid="global-search-input"]');
            if (input) { input.focus(); input.select(); }
          })()`);
          await session.cmd("Input.insertText", { text: "待确认" });
          await sleep(180);
          const pendingReady = await session.waitFor(
            `!document.querySelector('[data-testid="global-search-loading"]') && document.querySelectorAll('[data-testid="search-group-entry"] [data-slot="command-item"]').length > 0`,
            3000,
          );
          const pendingInfo = await session.evaluate(`(() => {
            const items = [...document.querySelectorAll('[data-testid="search-group-entry"] [data-slot="command-item"]')];
            const empty = Boolean(document.querySelector('[data-testid="search-empty-state"]'));
            const allPendingLabel = items.length > 0 && items.every((el) => (el.textContent || "").includes("待确认"));
            return { count: items.length, empty, allPendingLabel };
          })()`);

          await session.dispatchKey({ key: "Escape", code: "Escape", vk: 27 });
          const closed = await session.waitFor(`!document.querySelector('[data-testid="global-search-dialog"]')`, 2500);

          const ok =
            opened &&
            actionsLoaded &&
            initialInfo.actionCount === 6 &&
            initialInfo.hasQuickEntry &&
            initialInfo.hasPasteQuickEntry &&
            initialInfo.hasImportCsv &&
            initialInfo.hasPrivacyMask &&
            gt500Ready &&
            gt500Info.count > 0 &&
            !gt500Info.empty &&
            pendingReady &&
            pendingInfo.count > 0 &&
            !pendingInfo.empty &&
            pendingInfo.allPendingLabel &&
            closed;

          recordAt(
            2,
            "3. ⌘K 命令面板与谓词/快捷操作",
            ok,
            `actions=${initialInfo.actionCount} >500=${gt500Info.count} 待确认=${pendingInfo.count} escClosed=${closed}`,
          );
        } catch (err) {
          recordAt(2, "3. ⌘K 命令面板与谓词/快捷操作", false, err.message);
        }
      } finally {
        allErrors.push(...session.errors);
        await session.close();
      }
    })(),

    // Lane B: Cases 4 & 6 (both on /#/ledger)
    (async () => {
      const session = await openSession(cdp, baseUrl, dark);
      try {
        // 用例 4：账本待确认键盘分拣与 4 秒延时撤销
        try {
          await session.goto("/#/ledger");
          const ready = await session.waitFor(
            `document.querySelector('[data-testid="ledger-page"]') && document.querySelectorAll('[data-testid^="pending-row-"]').length > 0`,
            6000,
          );
          const before = await session.evaluate(`(() => {
            const rows = [...document.querySelectorAll('[data-testid^="pending-row-"]')];
            const sectionHeading = document.querySelector('#ledger-pending-section h2')?.textContent?.trim() || "";
            return { count: rows.length, ids: rows.map((r) => r.getAttribute("data-testid")), heading: sectionHeading };
          })()`);

          await session.focusNonEditable();
          await session.dispatchKey({ key: "j", code: "KeyJ", vk: 74, text: "j", unmodifiedText: "j" });
          const hasFocusRow = await session.waitFor(`Boolean(document.querySelector('[data-kbd-focused="true"]'))`, 2000);
          const focusedTestId = await session.evaluate(
            `document.querySelector('[data-kbd-focused="true"]')?.getAttribute("data-testid") || null`,
          );

          await session.dispatchKey({ key: "c", code: "KeyC", vk: 67, text: "c", unmodifiedText: "c" });
          const bannerShown = await session.waitFor(
            `Boolean(document.querySelector('[data-testid="ledger-deferred-triage-banner"]')) && Boolean(document.querySelector('[data-testid="ledger-deferred-undo-btn"]'))`,
            1500,
            40,
          );
          const during = await session.evaluate(`(() => {
            const banner = document.querySelector('[data-testid="ledger-deferred-triage-banner"]');
            const rowStillVisible = ${JSON.stringify(focusedTestId)} ? Boolean(document.querySelector('[data-testid="' + ${JSON.stringify(focusedTestId)} + '"]')) : true;
            return {
              bannerText: banner?.textContent?.replace(/\\s+/g, " ").trim() || "",
              rowTemporarilyHidden: !rowStillVisible,
            };
          })()`);

          const clickedUndo = await session.press('[data-testid="ledger-deferred-undo-btn"]');
          const bannerGone = await session.waitFor(`!document.querySelector('[data-testid="ledger-deferred-triage-banner"]')`, 2000, 40);
          await session.waitFor(
            `${JSON.stringify(focusedTestId)} ? Boolean(document.querySelector('[data-testid="' + ${JSON.stringify(focusedTestId)} + '"]')) : true`,
            2000,
            30,
          );

          const after = await session.evaluate(`(() => {
            const rowRestored = ${JSON.stringify(focusedTestId)} ? Boolean(document.querySelector('[data-testid="' + ${JSON.stringify(focusedTestId)} + '"]')) : false;
            const rows = [...document.querySelectorAll('[data-testid^="pending-row-"]')];
            const sectionHeading = document.querySelector('#ledger-pending-section h2')?.textContent?.trim() || "";
            return { rowRestored, count: rows.length, heading: sectionHeading };
          })()`);

          const ok =
            ready &&
            before.count > 0 &&
            hasFocusRow &&
            Boolean(focusedTestId) &&
            bannerShown &&
            during.bannerText.includes("4 秒") &&
            during.rowTemporarilyHidden &&
            clickedUndo &&
            bannerGone &&
            after.rowRestored &&
            after.count === before.count &&
            after.heading === before.heading;

          recordAt(
            3,
            "4. 账本键盘分拣与 4 秒延时撤销",
            ok,
            `focused=${focusedTestId} banner=${bannerShown} undone=${bannerGone} restored=${after.rowRestored} (${after.heading})`,
          );
        } catch (err) {
          recordAt(3, "4. 账本键盘分拣与 4 秒延时撤销", false, err.message);
        }

        // 用例 6：CSV 导入样本与模板流程（已在 /#/ledger 上）
        try {
          const ready = await session.waitFor(
            `document.querySelector('[data-testid="ledger-page"]') && document.querySelector('[data-testid="ledger-open-import-btn"]')`,
            6000,
          );
          const openedBtn = await session.press('[data-testid="ledger-open-import-btn"]');
          const step1 = await session.waitFor(
            `document.querySelector('[data-testid="import-wizard-dialog"]') && document.querySelector('[data-testid="import-file-input"]')`,
            3000,
          );
          const selectedFile = await session.evaluate(`(() => {
            const input = document.querySelector('[data-testid="import-file-input"]');
            if (!input) return false;
            const transfer = new DataTransfer();
            transfer.items.add(new File(["交易日期,金额,商户\\n2026-11-28,37.90,审计测试商户"], "audit.csv", { type: "text/csv" }));
            input.files = transfer.files;
            input.dispatchEvent(new Event("change", { bubbles: true }));
            return input.files.length === 1;
          })()`);
          const step2 = await session.waitFor(
            `document.querySelector('[data-testid="import-step-2"]') && document.querySelector('[data-testid="import-generate-preview-btn"]') && !document.querySelector('[data-testid="import-generate-preview-btn"]').disabled`,
            4000,
          );
          const step2Info = await session.evaluate(`(() => ({
            hasDate: Boolean(document.querySelector('[data-testid="mapping-select-date"]')),
            hasAmount: Boolean(document.querySelector('[data-testid="mapping-select-amount"]')),
            hasMerchant: Boolean(document.querySelector('[data-testid="mapping-select-merchant"]')),
            hasErr: Boolean(document.querySelector('[data-testid="import-mapping-error"]')),
          }))()`);

          const clickedPreview = await session.press('[data-testid="import-generate-preview-btn"]');
          const step3 = await session.waitFor(
            `document.querySelector('[data-testid="import-step-3"]') && document.querySelector('[data-testid="preview-count-importable"]')`,
            4000,
          );
          const step3Info = await session.evaluate(`(() => {
            const imp = document.querySelector('[data-testid="preview-count-importable"] .num')?.textContent || "";
            const fail = document.querySelector('[data-testid="preview-count-failures"]')?.textContent || "";
            const dup = document.querySelector('[data-testid="preview-count-duplicates"]')?.textContent || "";
            const notice = Boolean(document.querySelector('[data-testid="import-pending-notice"]'));
            return { imp, fail, dup, notice };
          })()`);

          await session.dispatchKey({ key: "Escape", code: "Escape", vk: 27 });
          const closed = await session.waitFor(`!document.querySelector('[data-testid="import-wizard-dialog"]')`, 2500);

          const ok =
            ready &&
            openedBtn &&
            step1 &&
            selectedFile &&
            step2 &&
            step2Info.hasDate &&
            step2Info.hasAmount &&
            step2Info.hasMerchant &&
            !step2Info.hasErr &&
            clickedPreview &&
            step3 &&
            Number.parseInt(step3Info.imp, 10) === 1 &&
            step3Info.notice &&
            closed;

          recordAt(
            5,
            "6. CSV 导入样本与模板流程",
            ok,
            `step2=${step2} step3=${step3} notice=${step3Info.notice} escClosed=${closed}`,
          );
        } catch (err) {
          recordAt(5, "6. CSV 导入样本与模板流程", false, err.message);
        }
      } finally {
        allErrors.push(...session.errors);
        await session.close();
      }
    })(),

    // Lane C: Cases 5, 7, 8 (/balance -> /categories -> /settings)
    (async () => {
      const session = await openSession(cdp, baseUrl, dark);
      try {
        // 用例 5：资产过期快速盘点弹窗
        try {
          await session.goto("/#/balance");
          const ready = await session.waitFor(
            `document.querySelector('[data-testid="balance-page"]') && document.querySelector('[data-testid="balance-checkin-btn"]')`,
            6000,
          );
          const clicked = await session.press('[data-testid="balance-checkin-btn"]');
          const opened = await session.waitFor(
            `document.querySelector('[data-testid="valuation-checkin-dialog"]') && document.querySelectorAll('[data-testid^="checkin-row-"]').length > 0`,
            3000,
          );
          const info = await session.evaluate(`(() => {
            const dlg = document.querySelector('[data-testid="valuation-checkin-dialog"]');
            if (!dlg) return { found: false, rows: 0, hasStale: false };
            const rows = dlg.querySelectorAll('[data-testid^="checkin-row-"]').length;
            const hasStale = (dlg.textContent || "").includes("过期");
            return { found: true, rows, hasStale };
          })()`);

          await session.dispatchKey({ key: "Escape", code: "Escape", vk: 27 });
          const closed = await session.waitFor(`!document.querySelector('[data-testid="valuation-checkin-dialog"]')`, 2500);

          const ok = ready && clicked && opened && info.found && info.rows > 0 && info.hasStale && closed;
          recordAt(
            4,
            "5. 资产过期快速盘点弹窗",
            ok,
            `rows=${info.rows} hasStale=${info.hasStale} escClosed=${closed}`,
          );
        } catch (err) {
          recordAt(4, "5. 资产过期快速盘点弹窗", false, err.message);
        }

        // 用例 7：持久化归类规则工作台
        try {
          await session.goto("/#/categories");
          const ready = await session.waitFor(
            `document.querySelector('[data-testid="categories-page"]') && document.querySelector('[data-testid="categories-tab-rules"]')`,
            6000,
          );
          const clickedTab = ready ? await session.press('[data-testid="categories-tab-rules"]') : false;
          const workbenchReady = clickedTab
            ? await session.waitFor(
                `document.querySelector('[data-testid="persisted-rules-workbench"]') && document.querySelector('[data-testid="rules-create-btn"]') && !document.querySelector('[data-testid="persisted-rules-workbench"] [aria-busy="true"]')`,
                6000,
              )
            : false;

          const clickedCreate = workbenchReady ? await session.press('[data-testid="rules-create-btn"]') : false;
          const dialogOpened = clickedCreate
            ? await session.waitFor(
                `document.querySelector('[data-testid="rule-create-dialog"]') && document.querySelector('[data-testid="rule-form-submit"]') && document.querySelector('[data-testid="rule-matcher-value-input"]')`,
                3000,
              )
            : false;

          const initialEmpty = dialogOpened
            ? await session.evaluate(`(document.querySelector('[data-testid="rule-matcher-value-input"]')?.value ?? null) === ""`)
            : false;
          const clickedSubmitEmpty = initialEmpty ? await session.press('[data-testid="rule-form-submit"]') : false;
          const validationShown = clickedSubmitEmpty
            ? await session.waitFor(
                `(document.querySelector('[data-testid="rule-matcher-value-error"]') || document.querySelector('[data-testid="rule-category-error"]')) && document.querySelector('[data-testid="rule-create-dialog"]')`,
                2500,
              )
            : false;
          const validationInfo = await session.evaluate(`(() => ({
            hasValErr: Boolean(document.querySelector('[data-testid="rule-matcher-value-error"]')),
            hasCatErr: Boolean(document.querySelector('[data-testid="rule-category-error"]')),
            dialogStillOpen: Boolean(document.querySelector('[data-testid="rule-create-dialog"]')),
          }))()`);

          const categorySelected = await session.evaluate(`(() => {
            const sel = document.querySelector('[data-testid="rule-category-select"]');
            const txt = (sel?.textContent || "").trim();
            return Boolean(txt && txt !== "请选择目标分类");
          })()`);

          await session.evaluate(`(() => {
            const input = document.querySelector('[data-testid="rule-matcher-value-input"]');
            if (input) { input.focus(); input.select(); }
          })()`);
          await session.cmd("Input.insertText", { text: "星巴克" });
          await session.waitFrames(2);

          const typedValue = await session.evaluate(
            `document.querySelector('[data-testid="rule-matcher-value-input"]')?.value ?? ""`,
          );
          const previewBtnReady = await session.waitFor(
            `document.querySelector('[data-testid="rule-preview-btn"]') && !document.querySelector('[data-testid="rule-preview-btn"]').disabled`,
            3000,
          );
          const clickedPreview = previewBtnReady ? await session.press('[data-testid="rule-preview-btn"]') : false;
          const previewReady = clickedPreview
            ? await session.waitFor(
                `document.querySelector('[data-testid="rule-preview-matched"]') && /\\d+\\s*笔/.test(document.querySelector('[data-testid="rule-preview-matched"]')?.textContent || "") && !document.querySelector('[data-testid="rule-preview-error"]')`,
                4000,
              )
            : false;
          const previewInfo = await session.evaluate(`(() => ({
            matchedText: (document.querySelector('[data-testid="rule-preview-matched"]')?.textContent || "").trim(),
            hasPreviewErr: Boolean(document.querySelector('[data-testid="rule-preview-error"]')),
          }))()`);

          await session.dispatchKey({ key: "Escape", code: "Escape", vk: 27 });
          const closed = await session.waitFor(`!document.querySelector('[data-testid="rule-create-dialog"]')`, 2500);

          const ok =
            ready &&
            clickedTab &&
            workbenchReady &&
            clickedCreate &&
            dialogOpened &&
            initialEmpty &&
            clickedSubmitEmpty &&
            validationShown &&
            validationInfo.dialogStillOpen &&
            categorySelected &&
            typedValue === "星巴克" &&
            previewBtnReady &&
            clickedPreview &&
            previewReady &&
            !previewInfo.hasPreviewErr &&
            closed;

          recordAt(
            6,
            "7. 持久化归类规则工作台",
            ok,
            `valErr=${validationInfo.hasValErr} matched=${previewInfo.matchedText || "none"} escClosed=${closed}`,
          );
        } catch (err) {
          recordAt(6, "7. 持久化归类规则工作台", false, err.message);
        }

        // 用例 8：设置页备份与恢复 UX (只读演示与校验)
        try {
          await session.goto("/#/settings");
          const tabReady = await session.waitFor(
            `document.querySelector('[data-testid="settings-tablist"]') && document.querySelector('[data-testid="settings-tab-data"]')`,
            6000,
          );
          const clickedDataTab = tabReady ? await session.press('[data-testid="settings-tab-data"]') : false;
          const backupReady = clickedDataTab
            ? await session.waitFor(
                `document.querySelector('[data-testid="settings-panel-data"]') && document.querySelector('[data-testid="backup-list"]') && document.querySelector('[data-testid="backup-backend-status"]') && document.querySelector('[data-testid="backup-now-btn"]') && document.querySelector('[data-testid="backup-integrity-btn"]') && document.querySelectorAll('[data-testid^="restore-backup-"]').length > 0 && !document.querySelector('[data-testid="settings-data-backup"] [aria-busy="true"]')`,
                6000,
              )
            : false;

          const statusInfo = backupReady
            ? await session.evaluate(`(() => {
                const status = document.querySelector('[data-testid="backup-backend-status"]');
                const nowBtn = document.querySelector('[data-testid="backup-now-btn"]');
                const statusText = (status?.textContent || "").replace(/\\s+/g, " ").trim();
                const listCount = document.querySelectorAll('[data-testid="backup-list"] > li').length;
                return {
                  mode: status?.getAttribute("data-mode") || "",
                  statusText,
                  noLegacyFallback: !statusText.includes("后端未接入"),
                  hasDemoReadOnly: statusText.includes("演示数据") && statusText.includes("只读"),
                  nowDisabled: Boolean(nowBtn?.disabled),
                  listCount,
                };
              })()`)
            : { mode: "", statusText: "", noLegacyFallback: false, hasDemoReadOnly: false, nowDisabled: false, listCount: 0 };

          const clickedVerify = backupReady ? await session.press('[data-testid="backup-integrity-btn"]') : false;
          const verifyReady = clickedVerify
            ? await session.waitFor(`Boolean(document.querySelector('[data-testid="backup-integrity-result"]'))`, 4000)
            : false;
          const verifyInfo = verifyReady
            ? await session.evaluate(`(() => {
                const panel = document.querySelector('[data-testid="backup-integrity-result"]');
                const panelText = (panel?.textContent || "").replace(/\\s+/g, " ").trim();
                const listText = document.querySelector('[data-testid="backup-list"]')?.textContent || "";
                return {
                  dataOk: panel?.getAttribute("data-ok") === "true",
                  hasIntegrity: panelText.includes("integrity_check"),
                  hasForeignKey: panelText.includes("foreign_key_check"),
                  hasVerifiedBadge: listText.includes("已校验"),
                };
              })()`)
            : { dataOk: false, hasIntegrity: false, hasForeignKey: false, hasVerifiedBadge: false };

          const clickedRestore = verifyReady ? await session.press('[data-testid^="restore-backup-"]') : false;
          const dialogReady = clickedRestore
            ? await session.waitFor(
                // Radix mounts the dialog before it releases pointer events to its controls.
                `(() => {
                  const dialog = document.querySelector('[data-testid="restore-confirm-dialog"]');
                  const ack = dialog?.querySelector('[data-testid="restore-ack-checkbox"]');
                  return ack && dialog.querySelector('[data-testid="restore-confirm-submit"]') &&
                    getComputedStyle(ack).pointerEvents !== "none";
                })()`,
                3000,
              )
            : false;
          const restoreInfo = dialogReady
            ? await session.evaluate(`(() => {
                const dlg = document.querySelector('[data-testid="restore-confirm-dialog"]');
                const submitBtn = document.querySelector('[data-testid="restore-confirm-submit"]');
                const ackBox = document.querySelector('[data-testid="restore-ack-checkbox"]');
                const rowCounts = document.querySelector('[data-testid="restore-row-counts"]');
                const dlgText = (dlg?.textContent || "").replace(/\\s+/g, " ").trim();
                const rowTables = rowCounts ? rowCounts.querySelectorAll("dt").length : 0;
                return {
                  hasFileMeta: dlgText.includes("快照文件") && /\\.db\\b/.test(dlgText),
                  hasSchemaSha: dlgText.includes("schema v") && dlgText.includes("SHA-256"),
                  hasRowCounts: dlgText.includes("快照内记录数") && rowTables > 0,
                  rowTables,
                  restoreDisabled: Boolean(submitBtn?.disabled),
                  ackDisabled: Boolean(ackBox?.disabled),
                };
              })()`)
            : { hasFileMeta: false, hasSchemaSha: false, hasRowCounts: false, rowTables: 0, restoreDisabled: false, ackDisabled: false };

          const acknowledged = dialogReady && await session.press('[data-testid="restore-ack-checkbox"]');
          const canRestore = acknowledged && await session.waitFor(
            `document.querySelector('[data-testid="restore-confirm-submit"]')?.disabled === false`, 2000,
          );
          await session.dispatchKey({ key: "Escape", code: "Escape", vk: 27 });
          const escClosed = await session.waitFor(`!document.querySelector('[data-testid="restore-confirm-dialog"]')`, 2500);

          const ok =
            tabReady &&
            clickedDataTab &&
            backupReady &&
            statusInfo.noLegacyFallback &&
            statusInfo.mode === "real" &&
            !statusInfo.hasDemoReadOnly &&
            !statusInfo.nowDisabled &&
            statusInfo.listCount > 0 &&
            clickedVerify &&
            verifyReady &&
            verifyInfo.dataOk &&
            verifyInfo.hasIntegrity &&
            verifyInfo.hasForeignKey &&
            verifyInfo.hasVerifiedBadge &&
            clickedRestore &&
            dialogReady &&
            restoreInfo.hasFileMeta &&
            restoreInfo.hasSchemaSha &&
            restoreInfo.hasRowCounts &&
            restoreInfo.restoreDisabled &&
            !restoreInfo.ackDisabled &&
            canRestore &&
            escClosed;

          recordAt(
            7,
            "8. 设置页备份与恢复 UX",
            ok,
            `mode=${statusInfo.mode || "none"} nowDisabled=${statusInfo.nowDisabled} verified=${verifyInfo.dataOk && verifyInfo.hasVerifiedBadge} rowTables=${restoreInfo.rowTables} restoreDisabled=${restoreInfo.restoreDisabled} escClosed=${escClosed}`,
          );
        } catch (err) {
          recordAt(7, "8. 设置页备份与恢复 UX", false, err.message);
        }
      } finally {
        allErrors.push(...session.errors);
        await session.close();
      }
    })(),
  ]);

  for (const c of slotChecks) if (c) checks.push(c);

  // 用例 9：运行时 0 console.error 与未捕获异常
  record(
    "9. 运行时控制台与异常检查",
    allErrors.length === 0,
    allErrors.length === 0 ? "0 errors" : `${allErrors.length} error(s): ${allErrors[0].slice(0, 160)}`,
  );
} catch (fatalErr) {
  record("0. 会话启动/执行", false, fatalErr.message);
} finally {
  if (cdp) cdp.close();
  if (srv) await srv.close();
}

console.log(`=== Yunshu M4 Interaction CDP Audit (${dark ? "dark" : "light"}) @ ${baseUrl} ===`);
console.log("status | case                              | detail");
console.log("-------+-----------------------------------+------------------------------------------------");
for (const c of checks) {
  console.log(`${c.ok ? "PASS" : "FAIL"}   | ${c.name.padEnd(33)} | ${c.detail}`);
}
if (verbose && allErrors.length) {
  console.log("\n=== Error Samples ===");
  for (const e of allErrors.slice(0, 10)) console.log(`- ${e}`);
}

const allPassed = checks.length === 9 && checks.every((c) => c.ok);
console.log(
  allPassed
    ? `M4_INTERACTION_AUDIT_PASS (${checks.length}/9)`
    : `M4_INTERACTION_AUDIT_FAIL (${checks.filter((c) => !c.ok).map((c) => c.name).join(", ")})`,
);
process.exit(allPassed ? 0 : 1);
