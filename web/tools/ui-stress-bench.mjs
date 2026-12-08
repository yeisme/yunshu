// Stress Suite 2. Run with node tools/ui-stress-bench.mjs against the local production build.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";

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

async function startDistServer() {
  if (!existsSync(join(DIST_DIR, "index.html"))) {
    throw new Error(`Missing ${DIST_DIR}/index.html. Run "bun run build:web" first.`);
  }
  const server = createServer((req, res) => {
    if (req.url === "/favicon.ico") { res.writeHead(204); res.end(); return; }
    let urlPath;
    try { urlPath = decodeURIComponent((req.url || "/").split("?")[0]); }
    catch { res.writeHead(400); res.end(); return; }
    const filePath = resolve(DIST_DIR, "." + (urlPath === "/" ? "/index.html" : urlPath));
    if (!filePath.startsWith(DIST_DIR + "/")) { res.writeHead(403); res.end(); return; }
    if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
      res.writeHead(404); res.end(); return;
    }
    res.writeHead(200, { "Content-Type": MIME[extname(filePath)] || "application/octet-stream" });
    res.end(readFileSync(filePath));
  });
  await new Promise((res) => server.listen(0, "127.0.0.1", res));
  const addr = server.address();
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

async function launchCdp(chromeBin) {
  const profileDir = `/tmp/yunshu-ui-stress-${process.pid}-${Date.now()}`;
  mkdirSync(profileDir, { recursive: true });
  const chrome = spawn(
    chromeBin,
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

async function openSession(cdp, baseUrl, dark) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const cmd = (method, params = {}, timeoutMs = 20000) => cdp.send(method, params, sessionId, timeoutMs);

  const errors = [];
  const onMsg = (m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === "Log.entryAdded" && m.params.entry.level === "error") errors.push(m.params.entry.text);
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

  await cmd("Log.enable");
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

  const goto = async (hashPath) => {
    const url = `${baseUrl}${hashPath}`;
    const nav = await cmd("Page.navigate", { url });
    if (nav?.errorText) {
      throw new Error(`Navigation failed (${nav.errorText}) for ${url}`);
    }
    const ready = await waitFor(
      `document.querySelector('#main') && document.querySelector('#main').children.length > 0 && !document.querySelector('#main [aria-busy="true"]')`,
      7000,
      80,
    );
    if (!ready) {
      throw new Error(`Target failed to render #main within timeout at ${url}`);
    }
    await sleep(200);
  };

  const close = async () => {
    const idx = cdp.listeners.indexOf(onMsg);
    if (idx >= 0) cdp.listeners.splice(idx, 1);
    await cdp.send("Target.closeTarget", { targetId });
  };

  return { cmd, evaluate, waitFor, goto, close, errors };
}

// These functions run inside the isolated CDP target. Conditions resolve on a painted frame.
function installHelpers() {
  const test = id => document.querySelector('[data-testid="' + id + '"]');
  const frame = () => new Promise(requestAnimationFrame);
  async function wait(check, description, timeout = 10000) {
    const start = performance.now();
    while (!check()) {
      if (performance.now() - start > timeout) throw Error('Timed out: ' + description + ' at ' + location.hash);
      await frame();
    }
  }
  function key(key, options = {}) {
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
  }
  function fill(el, value) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
  window.stress = { test, frame, wait, key, fill };
}

async function searchStress() {
  const { test, frame, wait, key, fill } = window.stress;
  const rt = window.mygo;
  const original = rt.callWith;
  const sample = await original.call(rt, 'Ledger.QueryEntriesPage', [{ page_size: 1 }]);
  const waiting = new Map();
  const times = [];
  let stale = 0;
  let expected = '';
  const results = () => [...document.querySelectorAll('[data-testid^="search-item-entry:stress_"]')];
  const check = () => { if (results().some(node => node.dataset.testid !== 'search-item-entry:stress_' + expected)) stale++; };
  const observer = new MutationObserver(check);
  observer.observe(document.body, { childList: true, subtree: true });
  let releaseCatalog;
  const catalogGate = new Promise(resolve => { releaseCatalog = resolve; });
  rt.callWith = async function (method, args, opts) {
    if (method === 'BalanceSheet.Snapshot') await catalogGate;
    const term = args[0]?.keyword;
    if (method !== 'Ledger.QueryEntriesPage' || !term?.startsWith('stress')) return original.call(rt, method, args, opts);
    if (term.startsWith('stressold')) await new Promise(resolve => waiting.set(term, resolve));
    const row = { ...sample.rows[0], entry_id: 'stress_' + term, merchant_name: term };
    return { ...sample, rows: [row], total: 1, next_cursor: null };
  };
  try {
    key('k', { metaKey: true });
    await wait(() => test('search-group-actions')?.querySelectorAll('[data-slot="command-item"]').length === 6 && test('search-group-pages'), 'static actions and pages before balance RPC');
    await wait(() => document.activeElement === test('global-search-input'), 'first-open search focus');
    releaseCatalog();
    for (let i = 0; i < 15; i++) {
      const old = 'stressold' + i, next = 'stressnew' + i;
      fill(test('global-search-input'), old);
      await wait(() => waiting.has(old), 'in-flight old query');
      fill(test('global-search-input'), '');
      test('search-scope-command').click();
      if (i % 3 === 0) {
        key('k', { metaKey: true });
        await wait(() => !test('global-search-dialog'), 'palette close');
        key('k', { metaKey: true });
        await wait(() => test('global-search-input'), 'palette reopen');
      }
      test('search-scope-entry').click();
      await frame();
      expected = next;
      const start = performance.now();
      fill(test('global-search-input'), next);
      await wait(() => results().length === 1 && !test('global-search-loading') && results()[0].dataset.testid.endsWith(next), 'latest result ' + next);
      times.push(performance.now() - start);
      waiting.get(old)();
      waiting.delete(old);
      await frame(); await frame();
      if (results().length !== 1 || !results()[0].dataset.testid.endsWith(next)) throw Error('Late response replaced ' + next);
    }
    if (stale) throw Error('Stale search results observed: ' + stale);
    times.sort((a,b) => a-b);
    return { iterations: times.length, lateResponses: 15, stale, p50Ms: times[7], p95Ms: times[14] };
  } finally {
    releaseCatalog();
    for (const release of waiting.values()) release();
    observer.disconnect();
    rt.callWith = original;
    if (test('global-search-input')) key('k', { metaKey: true });
  }
}

async function ledgerStress() {
  const { test, wait, fill, frame } = window.stress;
  const rows = () => [...document.querySelectorAll('tr[data-entry-id]')];
  const group = () => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '按分类分组');
  let peakRows = 0;
  const count = () => { peakRows = Math.max(peakRows, rows().length); };
  const changes = new MutationObserver(count);
  changes.observe(document.querySelector('#main'), { childList: true, subtree: true });
  const tasks = [];
  const observer = new PerformanceObserver(list => tasks.push(...list.getEntries().map(e => e.duration)));
  observer.observe({ type: 'longtask' });
  try {
    await wait(() => rows().length === 50, 'first 50 ledger rows'); count();
    fill(document.querySelector('input[aria-label="搜索流水"]'), '样本商户7');
    await wait(() => rows().length === 50 && rows().every(r => r.textContent.includes('样本商户7')), 'keyword filter');
    const amount = () => [...document.querySelectorAll('th button')].find(b => b.textContent.trim() === '金额')?.closest('th');
    amount().querySelector('button').click();
    await wait(() => amount()?.hasAttribute('aria-sort') && rows().length === 50, 'server-side amount sort');
    const sorted = () => rows().map(r => Number(r.dataset.entryId.slice(6)));
    await wait(() => { const ids = sorted(), desc = amount()?.ariaSort === 'descending';
      return ids.length === 50 && ids.every((id,i) => !i || (desc ? id < ids[i-1] : id > ids[i-1])); }, 'sorted page values');
    test('entry-load-more').click();
    await wait(() => rows().length === 100 && new Set(rows().map(r => r.dataset.entryId)).size === 100, 'second distinct page');
    group().click();
    await wait(() => document.querySelector('button[data-row][aria-expanded="false"]') && rows().length === 0, 'collapsed categories');
    document.querySelector('button[data-row][aria-expanded="false"]').click();
    await wait(() => rows().length > 0, 'expanded category page');
    group().click();
    await wait(() => rows().length === 50, 'ungrouped first page');
    test('ledger-account-charts-btn').click();
    await wait(() => test('account-analytics-charts'), 'account chart data');
    const close = test('ledger-account-charts-sheet').querySelector('[data-slot="sheet-close"],button[aria-label="关闭"]');
    if (!close) throw Error('Account sheet close button missing');
    close.click();
    await wait(() => !test('ledger-account-charts-sheet'), 'account drawer close');
    await frame();
    tasks.push(...observer.takeRecords().map(e => e.duration));
    if (peakRows !== 100) throw Error('Unexpected peak rendered rows: ' + peakRows);
    return { fixtureRows: window.ledgerBenchSeeded, peakRows, finalRows: rows().length, longestTaskMs: Math.max(0, ...tasks), longTasks: tasks.length };
  } finally { changes.disconnect(); observer.disconnect(); }
}

async function routeRpcAudit() {
  const { test, wait, frame } = window.stress;
  const rt = window.mygo;
  const original = rt.callWith;
  const routes = {};
  let stats;
  rt.callWith = async function (method, args, opts) {
    const observed = stats;
    observed.calls++;
    if (method === 'Ledger.Entries' && !args[0] && !args[1] && (!args[2] || args[2] === 'all') && !(args[3] > 0)) {
      observed.unbounded++;
    }
    const result = await original.call(this, method, args, opts);
    if (method === 'Ledger.QueryEntriesPage' || method === 'Ledger.Entries') {
      observed.entryRows += result.rows.length;
      observed.maxPageRows = Math.max(observed.maxPageRows, result.rows.length);
    }
    return result;
  };
  try {
    // Start on Ledger so that Today is a real navigation under the probe as well.
    for (const [name, ready] of [
      ['today', () => test('today-workbench')],
      ['settings', () => test('settings-sources-summary') && test('accounts-list')],
      ['categories', () => test('categories-panel-analytics')],
      ['ledger', () => document.querySelectorAll('tr[data-entry-id]').length === 50],
    ]) {
      stats = routes[name] = { calls: 0, unbounded: 0, entryRows: 0, maxPageRows: 0 };
      location.hash = '/' + name;
      await wait(ready, name + ' route loaded');
      await frame(); await frame();
      if (!stats.calls || stats.unbounded || stats.maxPageRows > 200 || (name === 'settings' && stats.entryRows)) {
        throw Error('Unexpected RPCs on ' + name + ': ' + JSON.stringify(stats));
      }
    }
    return routes;
  } finally { rt.callWith = original; }
}

async function installDatasetProbe() {
  const original = window.mygo.callWith;
  const sample = (await original.call(window.mygo, 'Ledger.QueryEntriesPage', [{page_size: 1}])).rows[0];
  const probe = { dataset: 'demo', stale: 0, switches: 0 };
  window.scopeProbe = probe;
  window.mygo.callWith = async function (method, args, opts) {
    const scope = probe.dataset;
    const value = await original.call(this, method, args, opts);
    if (method === 'Workspace.SetDataset') { probe.dataset = value.dataset; probe.switches++; }
    if (method === 'LedgerEnvelope.Today' && value.data) {
      value.state = 'complete';
      value.data.confirmed_count = 1;
      value.data.recent_entries = [{ ...sample, entry_id: 'scope-' + scope, merchant_name: 'scope-' + scope }];
      value.data.mtd.total_minor = scope === 'demo' ? 12345678 : 87654321;
    }
    return value;
  };
  new MutationObserver(() => {
    const other = probe.dataset === 'demo' ? 'real' : 'demo';
    const kpi = document.querySelector('[data-testid="today-kpi-strip"]')?.textContent.replaceAll(',', '');
    if (document.querySelector('#today-recent')?.textContent.includes('scope-' + other) || kpi?.includes(other === 'demo' ? '123456' : '876543')) probe.stale++;
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
}

async function roundTrip(i) {
  const { test, wait, key, frame } = window.stress;
  for (const [route,id] of [['ledger','ledger-page'],['subs','subs-page'],['balance','balance-page'],['goals','goals-page'],['ventures','ventures-page'],['today','today-workbench']]) {
    location.hash = '/' + route;
    await wait(() => test(id) && !test(id).closest('[aria-busy="true"]'), 'round ' + i + ' route ' + route);
    await frame();
  }
  const target = i % 2 ? 'real' : 'demo';
  document.activeElement.blur();
  key('d', { metaKey: true, shiftKey: true });
  await wait(() => window.scopeProbe.dataset === target && test('today-workbench') && test('today-recent')?.textContent.includes('scope-' + target) && test('today-kpi-strip')?.textContent.replaceAll(',', '').includes(target === 'demo' ? '123456' : '876543'), 'new workspace figures in round ' + i);
  if (window.scopeProbe.stale) throw Error('Cross-dataset rows observed in round ' + i);
}

const seedScript = readFileSync(join(ROOT, 'tools/ledger-render-bench.js'), 'utf8');
const srv = await startDistServer();
let cdp, session;
try {
  cdp = await launchCdp(resolveChromeBin());
  session = await openSession(cdp, srv.baseUrl, false);
  const run = (fn, ...args) => session.evaluate('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')', true);
  await session.goto('/?dataset=demo#/today');
  await run(installHelpers);
  const search = await run(searchStress);
  async function firstShortcut(key, id, modifiers) {
    await session.evaluate('document.activeElement.blur()');
    const vk = key === '?' ? 191 : 73;
    await session.cmd('Input.dispatchKeyEvent', { type: 'keyDown', key, modifiers, windowsVirtualKeyCode: vk });
    await session.cmd('Input.dispatchKeyEvent', { type: 'keyUp', key, modifiers, windowsVirtualKeyCode: vk });
    const modal = 'document.querySelector(' + JSON.stringify('[data-testid="' + id + '"]') + ')';
    if (!await session.waitFor(modal + '?.contains(document.activeElement)')) throw Error('First shortcut focus: ' + id);
    await session.cmd('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', windowsVirtualKeyCode: 27 });
    await session.cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', windowsVirtualKeyCode: 27 });
    if (!await session.waitFor('!' + modal)) throw Error('Escape failed: ' + id);
  }
  await firstShortcut('?', 'shortcut-help-dialog', 8);
  await firstShortcut('i', 'import-wizard-dialog', 4);
  await session.cmd('Page.addScriptToEvaluateOnNewDocument', { source: seedScript });
  await session.goto('/?bench50k=1&dataset=demo#/today');
  await run(installHelpers);
  const render = await session.evaluate(seedScript, true);
  const ledger = await run(ledgerStress);
  const routeRpc = await run(routeRpcAudit);
  await session.goto('/?dataset=demo#/today');
  await run(installHelpers);
  await run(installDatasetProbe);
  await session.cmd('Performance.enable');
  const heap = {};
  for (let i = 1; i <= 20; i++) {
    await run(roundTrip, i);
    if ([1,10,20].includes(i)) {
      await session.cmd('HeapProfiler.collectGarbage');
      heap[i] = (await session.cmd('Performance.getMetrics')).metrics.find(m => m.name === 'JSHeapUsedSize').value;
    }
  }
  // Rounds 10 and 20 end on demo with all chunks warm. Allow 20% or 4 MiB of variance.
  const limit = heap[10] + Math.max(heap[10] * 0.2, 4 * 1024 ** 2);
  if (heap[20] > limit) throw Error('Post-GC heap exceeded bound: ' + JSON.stringify(heap));
  const scope = await session.evaluate('window.scopeProbe');
  if (scope.switches !== 20 || scope.stale || session.errors.length) throw Error(JSON.stringify({ scope, errors: session.errors }));
  console.log(JSON.stringify({ search, render, ledger, routeRpc, routes: { rounds: 20, heapBytes: heap, heapLimitBytes: limit, ...scope }, consoleErrors: session.errors.length }, null, 2));
} finally {
  try { await session?.close(); } finally { cdp?.close(); srv.server.close(); }
}
