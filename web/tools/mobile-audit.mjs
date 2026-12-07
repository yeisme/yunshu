// 无依赖 CDP 窄屏移动端审计（Node 自带 WebSocket，不装 puppeteer）
//   主测：9 个路由 × iPhone 390×844（mobile 视口 + 触屏仿真）
//   复核：同一页面缩到 360×780（常见安卓窄机）再量一次越界 / 挤压
//   交互：底部标签栏逐个点、「更多」抽屉跳转、账目详情抽屉、记一笔表单、全局搜索
//   守卫：桌面 1440×900 / 1100×820 下移动端外壳不得泄漏（标签栏隐藏、侧栏可见、账本仍是表格）
// 用法：node tools/mobile-audit.mjs [--route ledger] [--dark] [--verbose] [--shots DIR] [--shot-prefix P]
//                                  [--base URL] [--dist DIR] [--no-interact] [--no-desktop]
// 默认总是起本工作树 web/dist 的静态服务：不自动连 5173，免得量到别的工作树的 dev server。
// 输出约定：只有全部门槛通过时才打印 MOBILE_AUDIT_PASS；任何一项失败打印 MOBILE_AUDIT_FAIL 并以 1 退出。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";

const CHROME = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const ROOT = resolve(import.meta.dirname, "..");

const args = process.argv.slice(2);
const argVal = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
const dark = args.includes("--dark");
const verbose = args.includes("--verbose");
const interact = !args.includes("--no-interact");
const desktop = !args.includes("--no-desktop");
const onlyRoute = argVal("--route");
const shotsDir = argVal("--shots") ? resolve(process.cwd(), argVal("--shots")) : null;
const shotPrefix = argVal("--shot-prefix") || "";
const DIST_DIR = argVal("--dist") ? resolve(process.cwd(), argVal("--dist")) : join(ROOT, "dist");
const baseArg = argVal("--base") || process.env.YUNSHU_BASE || null;

const ROUTES = [
  ["overview", "总览"],
  ["ledger", "流水"],
  ["accounts", "账户与净值"],
  ["investments", "投资"],
  ["recurring", "周期与目标"],
  ["planning", "规划与工具"],
  ["settings", "设置"],
];
// 页内分区（Tab）也要过一遍：设置、规划与周期的大部分内容藏在第 2/3 个分区里
const SUB_VIEWS = [
  ["planning", "manage", '[data-testid="categories-tab-manage"]'],
  ["planning", "rules", '[data-testid="categories-tab-rules"]'],
  ["settings", "data", '[data-testid="settings-tab-data"]'],
  ["settings", "advanced", '[data-testid="settings-tab-advanced"]'],
];
const PHONE = { width: 390, height: 844 };
const NARROW = { width: 360, height: 780 };
const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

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
const debug = args.includes("--debug");
const trace = (...xs) => {
  if (debug) process.stderr.write(`[mobile-audit] ${xs.join(" ")}\n`);
};

async function startDistServer() {
  if (!existsSync(join(DIST_DIR, "index.html"))) {
    throw new Error(`Missing ${DIST_DIR}/index.html. Run "bun run build:web" first.`);
  }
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
  const profileDir = `/tmp/yunshu-mobile-${process.pid}-${Date.now()}`;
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
    let buf = "";
    const timer = setTimeout(() => rejectUrl(new Error(`Timed out waiting for DevTools. stderr: ${buf.slice(-400)}`)), 15000);
    chrome.stderr.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolveUrl(m[1]);
      }
    });
    chrome.once("exit", (code, signal) => {
      clearTimeout(timer);
      rejectUrl(new Error(`Chrome exited early (code=${code}, signal=${signal}). stderr: ${buf.slice(-400)}`));
    });
  }).catch((err) => {
    try {
      chrome.kill();
    } catch {}
    rmSync(profileDir, { recursive: true, force: true });
    throw err;
  });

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
    } else {
      for (const fn of listeners) fn(msg);
    }
  });
  // 每个 CDP 调用都有超时：页面卡死时报出是哪一步，而不是整条审计挂住
  const send = (method, params = {}, sessionId, timeoutMs = 20000) =>
    new Promise((res, rej) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        rej(new Error(`CDP timeout after ${timeoutMs}ms: ${method}`));
      }, timeoutMs);
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          res(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          rej(e);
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

// ---------------------------------------------------------------------------------------------
// 页面内度量（字符串表达式，在被测页面里执行）。scopeSel 为空时量整页，否则只量该浮层内部。
// ---------------------------------------------------------------------------------------------
const PAGE_LIB = String.raw`
  const EPS = 0.5;
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  const clsOf = (el) => (typeof el.className === "string" ? el.className : (el.className && el.className.baseVal) || "");
  const describe = (el) => {
    if (!el || !el.tagName) return "?";
    const tid = el.getAttribute("data-testid");
    let s = el.tagName.toLowerCase();
    if (tid) return s + '[data-testid="' + tid + '"]';
    const slot = el.getAttribute("data-slot");
    if (slot) s += '[data-slot="' + slot + '"]';
    const cls = clsOf(el).trim().split(/\s+/).filter(Boolean).slice(0, 5).join(".");
    if (cls) s += "." + cls;
    const anc = el.parentElement && el.parentElement.closest("[data-testid]");
    if (anc) s = '[data-testid="' + anc.getAttribute("data-testid") + '"] > … > ' + s;
    const txt = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 18);
    if (txt) s += ' "' + txt + '"';
    return s.slice(0, 220);
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1.5 || r.height < 1.5) return false;
    const cs = getComputedStyle(el);
    return cs.display !== "none" && cs.visibility !== "hidden" && cs.visibility !== "collapse";
  };
  // 水平裁剪区：祖先 overflow-x 非 visible 时，子元素超出部分看不见，也不会撑开页面。
  const clipMemo = new Map();
  const INF = { l: -Infinity, r: Infinity };
  const childClip = (el) => {
    if (!el || el === document.documentElement || el === document.body) return INF;
    if (clipMemo.has(el)) return clipMemo.get(el);
    const cs = getComputedStyle(el);
    let region = cs.position === "fixed" ? INF : childClip(el.parentElement);
    if (cs.overflowX !== "visible") {
      const r = el.getBoundingClientRect();
      region = { l: Math.max(region.l, r.left), r: Math.min(region.r, r.right) };
    }
    clipMemo.set(el, region);
    return region;
  };
  const extentOf = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const clip = cs.position === "fixed" ? INF : childClip(el.parentElement);
    return { l: Math.max(r.left, clip.l), r: Math.min(r.right, clip.r), rect: r };
  };
  // 越界元素 oob：可见、未被祖先裁掉、却伸出视口左右边界的元素（撑破页面 / 盖出屏幕）。
  // 视口外 offX：原始盒子伸出视口、但被某个 overflow 祖先裁掉的元素——内容藏在屏幕外，要横滑或根本看不到。
  //   唯一豁免：显式标了 data-mobile-scroll 的「设计过的横滑条」内部（滑条本身仍要在视口内）。
  // SVG 内部图元不单独计，只看 svg 本身。
  const outOfBounds = (scope) => {
    const all = [];
    const hidden = [];
    const scrollers = new Set();
    for (const el of scope.querySelectorAll("*")) {
      if (el.parentElement && el.parentElement.closest("svg")) continue;
      if (!visible(el)) continue;
      const e = extentOf(el);
      const raw = e.rect;
      const rawOut = raw.right > vw + EPS || raw.left < -EPS;
      if (!rawOut) continue;
      const visOut = e.r - e.l >= 1 && (e.r > vw + EPS || e.l < -EPS);
      if (visOut) {
        all.push(el);
        continue;
      }
      const designed = el.parentElement && el.parentElement.closest("[data-mobile-scroll]");
      if (designed) {
        scrollers.add(designed);
        continue;
      }
      hidden.push(el);
    }
    const rootsOf = (list) => {
      const set = new Set(list);
      return list.filter((el) => !(el.parentElement && set.has(el.parentElement)));
    };
    const roots = rootsOf(all);
    const hiddenRoots = rootsOf(hidden);
    const fmt = (el) => {
      const r = el.getBoundingClientRect();
      return describe(el) + " [" + Math.round(r.left) + "→" + Math.round(r.right) + "]";
    };
    return {
      count: all.length,
      roots: roots.length,
      sample: roots.slice(0, 8).map(fmt),
      hidden: hidden.length,
      hiddenRoots: hiddenRoots.length,
      hiddenSample: hiddenRoots.slice(0, 8).map(fmt),
      scrollers: [...scrollers].map((el) => el.getAttribute("data-mobile-scroll") || describe(el)),
    };
  };
  // 挤压文本：按「承载这段文字的行盒容器」的内容宽度判断，而不是按单个文本节点数字——
  //   · 容器窄于 ~3.2 个字宽却折成 ≥2 行 → 一字一行（标题被挤成竖排）
  //   · 容器窄于 ~6 个字宽却折成 ≥3 行 → 窄柱堆字
  //   · 单行省略号截到不足 ~2.2 个字宽
  //   正常段落在窄屏自然换行（容器宽 ≥ 14 字）不会命中；跨行断开的短文本节点也不会误报。
  const lineContainer = (el) => {
    let c = el;
    while (c && c.parentElement && getComputedStyle(c).display.startsWith("inline") && !getComputedStyle(c).display.startsWith("inline-")) c = c.parentElement;
    return c;
  };
  const squeezed = (scope) => {
    const hits = [];
    const seen = new Set();
    const range = document.createRange();
    const tw = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      const chars = [...(n.textContent || "").replace(/\s+/g, "")];
      if (chars.length < 2) continue;
      const el = n.parentElement;
      if (!el || el.closest("svg") || !visible(el)) continue;
      const box = lineContainer(el);
      if (!box || seen.has(box)) continue;
      const cs = getComputedStyle(el);
      const fs = parseFloat(cs.fontSize) || 14;
      const bcs = getComputedStyle(box);
      const cw = box.clientWidth - (parseFloat(bcs.paddingLeft) || 0) - (parseFloat(bcs.paddingRight) || 0);
      range.selectNodeContents(n);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
      if (!rects.length) continue;
      const tops = [];
      for (const r of rects) if (!tops.some((t) => Math.abs(t - r.top) < 3)) tops.push(r.top);
      const lines = tops.length;
      if ((lines >= 2 && cw < fs * 3.2) || (lines >= 3 && cw < fs * 6)) {
        seen.add(box);
        hits.push(describe(el) + " " + chars.length + "字/" + lines + "行 容器" + Math.round(cw) + "px");
      } else if (cs.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1 && el.clientWidth < fs * 2.2) {
        seen.add(box);
        hits.push(describe(el) + " 省略到 " + el.clientWidth + "px");
      }
    }
    return hits;
  };
  const TAP_SEL = "a[href], button, input:not([type='hidden']), select, textarea, summary, [role='button'], [role='tab'], [role='radio'], [role='switch'], [role='checkbox'], [role='menuitem'], [role='option'], [role='slider'], [role='combobox'], [tabindex]:not([tabindex='-1'])";
  // 触控热区：WCAG 2.5.8（AA）24×24 CSS px，含间距豁免与 ::before/::after 负外扩热区。
  const tapTargets = (scope) => {
    const targets = [];
    for (const el of scope.querySelectorAll(TAP_SEL)) {
      if (el.hasAttribute("data-radix-focus-guard") || el.classList.contains("skip-link") || el.id === "main") continue;
      if (el.closest("[aria-hidden='true']")) continue;
      if (el.matches(":disabled, [aria-disabled='true']")) continue;
      if (!visible(el)) continue;
      const cs = getComputedStyle(el);
      if (parseFloat(cs.opacity) === 0) continue;
      if (cs.display === "inline" && el.parentElement && [...el.parentElement.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim())) continue;
      const r = el.getBoundingClientRect();
      let w = r.width, h = r.height;
      for (const pseudo of ["::after", "::before"]) {
        const ps = getComputedStyle(el, pseudo);
        if (ps.content === "none" || ps.position !== "absolute") continue;
        const t = parseFloat(ps.top), b = parseFloat(ps.bottom), l = parseFloat(ps.left), rr = parseFloat(ps.right);
        if ([t, b, l, rr].every(Number.isFinite)) {
          w = Math.max(w, r.width - l - rr);
          h = Math.max(h, r.height - t - b);
        }
      }
      targets.push({ el, r, w, h });
    }
    const small = [];
    for (const t of targets) {
      if (Math.min(t.w, t.h) >= 24 - 0.01) continue;
      const cx = t.r.left + t.r.width / 2, cy = t.r.top + t.r.height / 2;
      let conflict = false;
      for (const o of targets) {
        if (o === t || o.el.contains(t.el) || t.el.contains(o.el)) continue;
        const dx = Math.max(o.r.left - cx, 0, cx - o.r.right);
        const dy = Math.max(o.r.top - cy, 0, cy - o.r.bottom);
        if (Math.hypot(dx, dy) < 12) { conflict = true; break; }
        if (Math.min(o.w, o.h) < 24) {
          const ox = o.r.left + o.r.width / 2, oy = o.r.top + o.r.height / 2;
          if (Math.hypot(ox - cx, oy - cy) < 24) { conflict = true; break; }
        }
      }
      if (conflict) small.push(describe(t.el) + " " + Math.round(t.w) + "×" + Math.round(t.h));
    }
    return { total: targets.length, small };
  };
  // iOS Safari 聚焦字号 <16px 的输入框会整页放大，窄屏表单必须 ≥16px。
  const smallInputs = (scope) => {
    const out = [];
    for (const el of scope.querySelectorAll("input, select, textarea, [contenteditable='true']")) {
      if (!visible(el)) continue;
      const type = (el.getAttribute("type") || "text").toLowerCase();
      if (["checkbox", "radio", "range", "button", "submit", "reset", "file", "color", "hidden", "image"].includes(type)) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs < 15.99) out.push(describe(el) + " " + fs + "px");
    }
    return out;
  };
  // 过小正文：可见、有直接文字的元素字号 <11px（SVG 图表刻度除外）。
  const tinyText = (scope) => {
    const out = [];
    for (const el of scope.querySelectorAll("*")) {
      if (el.closest("svg") || el.classList.contains("sr-only")) continue;
      let direct = false;
      for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim()) { direct = true; break; }
      if (!direct || !visible(el)) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs < 10.99) out.push(describe(el) + " " + fs + "px");
    }
    return out;
  };
  const inViewport = (el) => {
    const r = el.getBoundingClientRect();
    return { ok: r.left >= -EPS && r.right <= vw + EPS && r.top >= -EPS && r.bottom <= vh + EPS, box: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] };
  };
`;

const ROUTE_AUDIT_EXPR = `(() => {
  ${PAGE_LIB}
  const doc = document.documentElement;
  const scrollX = Math.max(0, doc.scrollWidth - doc.clientWidth, document.body.scrollWidth - doc.clientWidth);
  const root = document.getElementById("root") || document.body;
  const oob = outOfBounds(root);
  const squeeze = squeezed(root);
  const taps = tapTargets(document.body);
  const inputs = smallInputs(root);
  const tiny = tinyText(root);

  // 顶栏：h1 可见、完整（不截断）、在首屏；顶栏自身与子元素都不越界
  const headerIssues = [];
  const header = document.querySelector("header.yunshu-topbar") || document.querySelector("header");
  if (!header) headerIssues.push("缺少顶栏");
  else {
    const hr = header.getBoundingClientRect();
    if (hr.left < -EPS || hr.right > vw + EPS) headerIssues.push("顶栏盒越界");
    if (header.scrollWidth > header.clientWidth + 1) headerIssues.push("顶栏内容溢宽" + (header.scrollWidth - header.clientWidth) + "px");
    for (const el of header.querySelectorAll("*")) {
      if (el.closest("svg") || !visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.left < -EPS || r.right > vw + EPS) { headerIssues.push("越界:" + describe(el)); break; }
    }
  }
  const h1s = [...document.querySelectorAll("h1")];
  const h1 = h1s[0];
  if (h1s.length !== 1) headerIssues.push("h1 数量=" + h1s.length);
  if (h1) {
    const r = h1.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) headerIssues.push("h1 不可见");
    else if (h1.scrollWidth > h1.clientWidth + 1) headerIssues.push("h1 被截断");
    else if (r.top < -EPS || r.bottom > vh) headerIssues.push("h1 不在首屏");
  }

  // 底部标签栏
  const tabbar = document.querySelector('[data-testid="mobile-tabbar"]');
  const tab = { present: false, fixedBottom: false, items: 0, smallItems: [], covered: [], height: 0, top: 0 };
  if (tabbar && visible(tabbar)) {
    tab.present = true;
    const r = tabbar.getBoundingClientRect();
    const cs = getComputedStyle(tabbar);
    tab.height = Math.round(r.height);
    tab.top = r.top;
    tab.fixedBottom = cs.position === "fixed" && Math.abs(r.bottom - vh) <= 1 && r.left >= -EPS && r.right <= vw + EPS;
    const items = [...tabbar.querySelectorAll('[data-testid^="mobile-tab-"]')].filter(visible);
    tab.items = items.length;
    for (const it of items) {
      const ir = it.getBoundingClientRect();
      if (ir.width < 44 || ir.height < 44) tab.smallItems.push(it.getAttribute("data-testid") + " " + Math.round(ir.width) + "×" + Math.round(ir.height));
      const hit = document.elementFromPoint(ir.left + ir.width / 2, ir.top + ir.height / 2);
      if (!hit || !(hit === it || it.contains(hit))) tab.covered.push(it.getAttribute("data-testid"));
    }
  }
  // 窄屏专属 DOM 的无障碍结构（桌面 a11y-audit 在 1440/1100 下看不到 < 768px 才渲染的卡片行等）：
  // 与 a11y-audit 同口径——嵌套交互元素、未隐藏/未标注的 svg、标题跳级
  const nestedSel = "button button, button a[href], button [role='button'], a[href] button, a[href] a[href], [role='button'] button, [role='button'] [role='button'], [role='button'] a[href]";
  const nested = [...document.querySelectorAll(nestedSel)].map(describe);
  const bareSvg = [...document.querySelectorAll("svg")].filter((svg) => {
    if (svg.closest(".recharts-wrapper") || svg.closest("[data-slot='chart']") || svg.closest("[_echarts_instance_]")) return false;
    if (svg.getAttribute("aria-hidden") === "true") return false;
    if (svg.getAttribute("aria-label")) return false;
    return true;
  }).map((svg) => describe(svg.parentElement || svg));
  const levels = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6")].map((el) => Number(el.tagName.slice(1)));
  const skips = [];
  for (let i = 1; i < levels.length; i++) if (levels[i] - levels[i - 1] > 1) skips.push("h" + levels[i - 1] + "→h" + levels[i]);
  const a11y = [...nested.map((x) => "嵌套交互:" + x), ...bareSvg.map((x) => "svg未隐藏:" + x), ...skips.map((x) => "标题跳级:" + x)];

  const main = document.getElementById("main");
  return {
    vw, vh, scrollX, a11y,
    oob, squeeze, header: headerIssues,
    tapSmall: taps.small, tapTotal: taps.total,
    inputs, tiny, tab,
    mainPadBottom: main ? parseFloat(getComputedStyle(main).paddingBottom) : 0,
    coarse: matchMedia("(pointer: coarse)").matches,
  };
})()`;

const NARROW_AUDIT_EXPR = `(() => {
  ${PAGE_LIB}
  const doc = document.documentElement;
  const root = document.getElementById("root") || document.body;
  return {
    vw,
    scrollX: Math.max(0, doc.scrollWidth - doc.clientWidth, document.body.scrollWidth - doc.clientWidth),
    oob: outOfBounds(root),
    squeeze: squeezed(root),
  };
})()`;

// 滚到页底：最后一块内容的底边必须能滚到标签栏上沿之上（不被固定标签栏盖住）
const BOTTOM_CLEARANCE_EXPR = `(async () => {
  window.scrollTo(0, document.documentElement.scrollHeight);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const main = document.getElementById("main");
  const tabbar = document.querySelector('[data-testid="mobile-tabbar"]');
  if (!main || !tabbar) { window.scrollTo(0, 0); return { ok: false, reason: "缺少 #main 或标签栏" }; }
  const tabTop = tabbar.getBoundingClientRect().top;
  let lastBottom = -Infinity;
  let lastEl = null;
  for (const el of main.querySelectorAll("*")) {
    if (el.closest("svg") && el.tagName.toLowerCase() !== "svg") continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none" || cs.position === "fixed") continue;
    if (r.bottom > lastBottom) { lastBottom = r.bottom; lastEl = el; }
  }
  window.scrollTo(0, 0);
  return { ok: lastBottom <= tabTop + 1, lastBottom: Math.round(lastBottom), tabTop: Math.round(tabTop), el: lastEl ? (lastEl.getAttribute("data-testid") || lastEl.tagName.toLowerCase()) : null };
})()`;

const overlayExpr = (sel) => `(() => {
  ${PAGE_LIB}
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return { found: false };
  const vp = inViewport(el);
  // 内容可达：浮层里每个可见元素要么落在屏幕/浮层可见区内，要么位于某个可纵向滚动的容器里（滚得到）。
  // 不看浮层自身 scrollHeight——vaul 抽屉用伸出底边的 ::after 垫底，会把 scrollHeight 撑大造成误判。
  const scrollable = (() => {
    const r = el.getBoundingClientRect();
    const limit = Math.min(r.bottom, vh) + 1;
    for (const node of el.querySelectorAll("*")) {
      if (node.closest("svg") && node.tagName.toLowerCase() !== "svg") continue;
      if (!visible(node)) continue;
      const nr = node.getBoundingClientRect();
      if (nr.bottom <= limit) continue;
      let p = node.parentElement;
      let reachable = false;
      while (p && p !== el.parentElement) {
        const cs = getComputedStyle(p);
        if ((cs.overflowY === "auto" || cs.overflowY === "scroll") && p.scrollHeight > p.clientHeight + 1) {
          reachable = true;
          break;
        }
        p = p.parentElement;
      }
      if (!reachable) return false;
    }
    return true;
  })();
  return {
    found: true,
    inViewport: vp.ok,
    box: vp.box,
    scrollable,
    oob: outOfBounds(el),
    squeeze: squeezed(el),
    inputs: smallInputs(el),
    tapSmall: tapTargets(el).small,
  };
})()`;

// ---------------------------------------------------------------------------------------------

let srv = null;
let baseUrl = baseArg;
if (!baseUrl) {
  srv = await startDistServer();
  baseUrl = srv.baseUrl;
}
if (shotsDir) mkdirSync(shotsDir, { recursive: true });

const cdp = await launchCdp();
const allViews = [];
for (const [route, label] of ROUTES) {
  allViews.push({ route, label, view: null, click: null });
  for (const [r, view, click] of SUB_VIEWS) if (r === route) allViews.push({ route, label: `${label}/${view}`, view, click });
}
const routeList = onlyRoute ? allViews.filter((v) => v.route === onlyRoute) : allViews;
const results = [];
const interactions = [];
const desktopChecks = [];
const safeChecks = [];
const shots = [];
let totalErrors = 0;
const errorSamples = [];

async function openTarget({ width, height, mobile, landscape = false, insets = null }) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const cmd = (method, params = {}, timeoutMs) => cdp.send(method, params, sessionId, timeoutMs);
  const errors = [];
  const onMsg = (m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === "Page.javascriptDialogOpening") {
      errors.push(`JS dialog: ${m.params.message}`);
      void cdp.send("Page.handleJavaScriptDialog", { accept: false }, sessionId).catch(() => {});
    }
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text || "exception");
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
      errors.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
    }
  };
  cdp.listeners.push(onMsg);
  await cmd("Runtime.enable");
  await cmd("Page.enable");
  await cmd("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: mobile ? 3 : 1,
    mobile,
    screenOrientation: mobile && !landscape ? { type: "portraitPrimary", angle: 0 } : { type: "landscapePrimary", angle: 90 },
  });
  // 安全区模拟（Chrome ≥ 13x 的 Emulation.setSafeAreaInsetsOverride）：刘海 / Home 指示条占掉的边距，页面里 env(safe-area-inset-*) 取到这些值
  let insetsOk = null;
  if (insets) {
    try {
      await cmd("Emulation.setSafeAreaInsetsOverride", { insets });
      insetsOk = true;
    } catch (e) {
      insetsOk = false;
      errors.push(`安全区模拟不可用: ${String(e.message || e).slice(0, 120)}`);
    }
  }
  if (mobile) {
    await cmd("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await cmd("Emulation.setUserAgentOverride", { userAgent: IPHONE_UA, platform: "iPhone" });
  }
  await cmd("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-color-scheme", value: dark ? "dark" : "light" },
      { name: "prefers-reduced-motion", value: "reduce" },
    ],
  });
  const evaluate = async (expression, awaitPromise = false) => {
    const res = await cmd("Runtime.evaluate", { expression, returnByValue: true, awaitPromise });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    return res.result.value;
  };
  const close = async () => {
    cdp.listeners.splice(cdp.listeners.indexOf(onMsg), 1);
    await cdp.send("Target.closeTarget", { targetId });
  };
  return { cmd, evaluate, errors, close, insetsOk };
}

// query：查询串（如 ?dataset=real 切到真实数据集，同步冲突只在真实数据集出现）；默认空串，URL 与之前完全一致
async function gotoRoute(t, route, query = "") {
  trace("goto", route, query);
  await t.cmd("Page.navigate", { url: `${baseUrl}/${query}#/${route}` });
  for (let w = 0; w < 40; w++) {
    await sleep(120);
    const ready = await t.evaluate(
      `Boolean(document.querySelector('#main') && document.querySelector('#main').children.length && !document.querySelector('#main [aria-busy="true"]') && !document.querySelector('#main [data-slot="skeleton"]'))`,
    );
    if (ready && w >= 6) break;
  }
  await sleep(350);
}

async function shoot(t, name) {
  if (!shotsDir) return;
  trace("shot", name);
  await sleep(120);
  const shot = await t.cmd("Page.captureScreenshot", { format: "png" });
  const file = join(shotsDir, `${shotPrefix}${name}${dark ? "-dark" : ""}.png`);
  writeFileSync(file, Buffer.from(shot.data, "base64"));
  shots.push(file);
}

/**
 * 点元素中心：先在页面里做命中测试（被别的层盖住 = 点不到，直接判失败），
 * 再发真实触摸序列；个别状态下 CDP 触摸确认会卡住，超过 4s 则退回 el.click()。
 */
async function tap(t, selector) {
  trace("tap", selector);
  const pt = await t.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    el.scrollIntoView({ block: "center", inline: "nearest" });
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    return { x, y, hittable: Boolean(hit && (hit === el || el.contains(hit))) };
  })()`);
  if (!pt || !pt.hittable) {
    trace("tap-miss", selector, JSON.stringify(pt));
    return false;
  }
  await sleep(60);
  try {
    await t.cmd("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: pt.x, y: pt.y }] }, 4000);
    await t.cmd("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }, 4000);
  } catch {
    trace("tap-fallback-click", selector);
    await t.evaluate(`document.querySelector(${JSON.stringify(selector)})?.click()`);
  }
  return true;
}

async function pressEscape(t) {
  trace("escape");
  await t.cmd("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await t.cmd("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await sleep(260);
}

function recordErrors(t, where) {
  if (t.errors.length) {
    totalErrors += t.errors.length;
    errorSamples.push(`${where}: ${t.errors[0].slice(0, 160)}`);
  }
}

try {
  // ---------------- 1) 逐路由：390 主测 + 360 复核 ----------------
  for (const { route, label, view, click } of routeList) {
    const t = await openTarget({ ...PHONE, mobile: true });
    await gotoRoute(t, route);
    if (click) {
      const ok = await tap(t, click);
      if (!ok) t.errors.push(`找不到分区入口 ${click}`);
      await sleep(700);
      await t.evaluate(`window.scrollTo(0, 0)`);
      await sleep(120);
    }
    const m = await t.evaluate(ROUTE_AUDIT_EXPR);
    const clearance = m.tab.present ? await t.evaluate(BOTTOM_CLEARANCE_EXPR, true) : { ok: false, reason: "无标签栏" };
    const routeIdx = ROUTES.findIndex(([r]) => r === route) + 1;
    await shoot(t, `m390-${String(routeIdx).padStart(2, "0")}-${route}${view ? `-${view}` : ""}`);
    await t.cmd("Emulation.setDeviceMetricsOverride", { ...NARROW, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: "portraitPrimary", angle: 0 } });
    await sleep(450);
    const n = await t.evaluate(NARROW_AUDIT_EXPR);
    recordErrors(t, view ? `${route}/${view}` : route);
    results.push({ route: view ? `${route}/${view}` : route, label, m, n, clearance, errors: t.errors.length });
    await t.close();
  }

  // ---------------- 2) 交互实测（390） ----------------
  if (interact && !onlyRoute) {
    // 2a 标签栏逐个点 + 「更多」抽屉（两者合起来判断 9 个路由是否都能从窄屏导航到达）
    const reached = new Set();
    {
      const t = await openTarget({ ...PHONE, mobile: true });
      await gotoRoute(t, "overview");
      const tabRoutes = await t.evaluate(
        `[...document.querySelectorAll('[data-testid="mobile-tabbar"] [data-testid^="mobile-tab-"]')].map((el) => el.getAttribute("data-testid").replace("mobile-tab-", ""))`,
      );
      const tabFails = [];
      for (const r of tabRoutes.filter((x) => x !== "more")) {
        await tap(t, `[data-testid="mobile-tab-${r}"]`);
        await sleep(500);
        const st = await t.evaluate(
          `({ hash: location.hash, current: document.querySelector('[data-testid="mobile-tab-${r}"]')?.getAttribute("aria-current") })`,
        );
        if (st.hash === `#/${r}` && st.current === "page") reached.add(r);
        else tabFails.push(`${r}(${st.hash},${st.current})`);
      }
      interactions.push({ name: "标签栏逐个点", ok: tabRoutes.length === 5 && tabFails.length === 0, detail: `tabs=[${tabRoutes.join(",")}]${tabFails.length ? " 失败:" + tabFails.join(" ") : ""}` });

      recordErrors(t, "tabs");
      await t.close();
    }
    {
      // 「更多」抽屉：列出全部 9 个路由，点非标签栏路由能跳转并收起
      const t = await openTarget({ ...PHONE, mobile: true });
      await gotoRoute(t, "overview");
      const tabRoutes = await t.evaluate(
        `[...document.querySelectorAll('[data-testid="mobile-tabbar"] [data-testid^="mobile-tab-"]')].map((el) => el.getAttribute("data-testid").replace("mobile-tab-", ""))`,
      );
      const opened = await tap(t, '[data-testid="mobile-tab-more"]');
      await sleep(420);
      const sheet = opened ? await t.evaluate(overlayExpr('[data-testid="mobile-more-sheet"]')) : { found: false };
      const moreRoutes = await t.evaluate(
        `[...document.querySelectorAll('[data-testid="mobile-more-sheet"] [data-testid^="mobile-more-route-"]')].map((el) => el.getAttribute("data-testid").replace("mobile-more-route-", ""))`,
      );
      await shoot(t, "m390-10-more-sheet");
      for (const r of moreRoutes) reached.add(r);
      const allRoutes = ROUTES.map(([r]) => r);
      const missing = allRoutes.filter((r) => !reached.has(r));
      const jumpTarget = moreRoutes.find((r) => !tabRoutes.includes(r)) || "ventures";
      await tap(t, `[data-testid="mobile-more-route-${jumpTarget}"]`);
      await sleep(900);
      const afterJump = await t.evaluate(
        `({ hash: location.hash, sheetGone: !document.querySelector('[data-testid="mobile-more-sheet"]'), moreCurrent: document.querySelector('[data-testid="mobile-tab-more"]')?.getAttribute("data-active") })`,
      );
      interactions.push({
        name: "更多抽屉",
        ok:
          sheet.found &&
          sheet.inViewport &&
          sheet.scrollable &&
          sheet.oob.count === 0 &&
          sheet.oob.hidden === 0 &&
          sheet.tapSmall.length === 0 &&
          afterJump.hash === `#/${jumpTarget}` &&
          afterJump.sheetGone &&
          afterJump.moreCurrent === "true",
        detail: sheet.found
          ? `box=${sheet.box.join(",")} 在视口内=${sheet.inViewport} 可滚=${sheet.scrollable} routes=${moreRoutes.length} 跳 ${jumpTarget}→${afterJump.hash} 收起=${afterJump.sheetGone} 更多高亮=${afterJump.moreCurrent} oob=${sheet.oob.count} offX=${sheet.oob.hidden} tap<24=${sheet.tapSmall.length}`
          : "未打开",
        sample: sheet.found ? [...sheet.oob.sample, ...sheet.oob.hiddenSample, ...sheet.tapSmall] : [],
      });
      interactions.push({
        name: "导航可达",
        ok: missing.length === 0,
        detail: `${allRoutes.length - missing.length}/${allRoutes.length}${missing.length ? " 缺:" + missing.join(",") : ""}`,
      });
      recordErrors(t, "nav");
      await t.close();
    }

    // 2b 账目详情抽屉（账本列表第一条）
    {
      const t = await openTarget({ ...PHONE, mobile: true });
      await gotoRoute(t, "ledger");
      const rowSel = await t.evaluate(`(() => {
        const cands = [...document.querySelectorAll('[data-testid^="entry-card-"], [data-testid="ledger-page"] tbody tr[tabindex="0"], [data-testid="ledger-page"] tbody tr')];
        const el = cands.find((c) => { const r = c.getBoundingClientRect(); return r.width > 2 && r.height > 2; });
        if (!el) return null;
        el.setAttribute("data-audit-row", "1");
        return '[data-audit-row="1"]';
      })()`);
      let info = { found: false };
      let closed = false;
      if (rowSel) {
        await tap(t, rowSel);
        await sleep(480);
        info = await t.evaluate(overlayExpr('[data-slot="sheet-content"]'));
        await shoot(t, "m390-11-ledger-entry-sheet");
        await pressEscape(t);
        closed = await t.evaluate(`!document.querySelector('[data-slot="sheet-content"]')`);
      }
      interactions.push({
        name: "账目详情抽屉",
        ok: info.found && info.inViewport && info.scrollable && info.oob.count === 0 && info.oob.hidden === 0 && info.squeeze.length === 0 && info.tapSmall.length === 0 && closed,
        detail: info.found
          ? `box=${info.box.join(",")} 在视口内=${info.inViewport} 可滚=${info.scrollable} oob=${info.oob.count} offX=${info.oob.hidden} 挤压=${info.squeeze.length} tap<24=${info.tapSmall.length} Esc收起=${closed}`
          : rowSel
            ? "点击后未出现抽屉"
            : "找不到账目行",
        sample: info.found ? [...info.oob.sample, ...info.oob.hiddenSample, ...info.squeeze, ...info.tapSmall] : [],
      });

      recordErrors(t, "ledger-entry-sheet");
      await t.close();
    }

    // 2c 记一笔表单（新标签页，避免同 URL 重导航后触摸管线卡住）
    {
      const t = await openTarget({ ...PHONE, mobile: true });
      await gotoRoute(t, "ledger");
      const hasCreate = await tap(t, '[data-testid="ledger-create-entry-btn"]');
      let form = { found: false };
      if (hasCreate) {
        await sleep(480);
        form = await t.evaluate(overlayExpr('[data-slot="dialog-content"]'));
        await shoot(t, "m390-12-entry-form");
        await pressEscape(t);
      }
      interactions.push({
        name: "记一笔表单",
        ok: form.found && form.inViewport && form.scrollable && form.oob.count === 0 && form.oob.hidden === 0 && form.squeeze.length === 0 && form.inputs.length === 0 && form.tapSmall.length === 0,
        detail: form.found
          ? `box=${form.box.join(",")} 在视口内=${form.inViewport} 可滚=${form.scrollable} oob=${form.oob.count} offX=${form.oob.hidden} 挤压=${form.squeeze.length} 输入<16px=${form.inputs.length} tap<24=${form.tapSmall.length}`
          : "未打开",
        sample: form.found ? [...form.oob.sample, ...form.oob.hiddenSample, ...form.squeeze, ...form.inputs, ...form.tapSmall] : [],
      });
      recordErrors(t, "entry-form");
      await t.close();
    }

    // 2d 全局搜索
    {
      const t = await openTarget({ ...PHONE, mobile: true });
      await gotoRoute(t, "overview");
      const ok = await tap(t, '[data-testid="mobile-search-orb"]');
      let info = { found: false };
      if (ok) {
        await sleep(420);
        info = await t.evaluate(overlayExpr('[data-testid="global-search-dialog"]'));
        await shoot(t, "m390-13-search");
        await pressEscape(t);
      }
      interactions.push({
        name: "全局搜索",
        ok: info.found && info.inViewport && info.oob.count === 0 && info.oob.hidden === 0 && info.inputs.length === 0 && info.tapSmall.length === 0,
        detail: info.found ? `box=${info.box.join(",")} 在视口内=${info.inViewport} oob=${info.oob.count} offX=${info.oob.hidden} 输入<16px=${info.inputs.length} tap<24=${info.tapSmall.length}` : "未打开",
        sample: info.found ? [...info.oob.sample, ...info.oob.hiddenSample, ...info.inputs, ...info.tapSmall] : [],
      });
      recordErrors(t, "search");
      await t.close();
    }

    // 2e 其余共享浮层：今日明细抽屉（与桌面 layout-audit 同一入口）、事业详情抽屉、外观面板
    const OVERLAYS = [
      { name: "今日明细抽屉", route: "today", trigger: ".today-entry-row", overlay: '[data-slot="sheet-content"]', shot: "m390-14-today-detail", esc: true },
      { name: "事业详情抽屉", route: "ventures", trigger: '[data-testid^="venture-card-"]', overlay: '[data-slot="sheet-content"]', shot: "m390-15-venture-detail", esc: true },
      { name: "外观面板", route: "settings", trigger: '[data-testid="appearance-trigger"]', overlay: '[data-testid="appearance-popover"]', shot: "m390-16-appearance", esc: true },
      // 同步冲突审阅：真实数据集回放真实 Go 冲突记录，逐字段三方对比在窄屏不得越界 / 挤压
      { name: "同步冲突审阅", route: "settings", query: "?dataset=real", trigger: '[data-testid="sync-conflicts-open"]', overlay: '[data-slot="sheet-content"]', shot: "m390-22-conflict-review", esc: true },
    ];
    for (const o of OVERLAYS) {
      const t = await openTarget({ ...PHONE, mobile: true });
      await gotoRoute(t, o.route, o.query);
      const sel = await t.evaluate(`(() => {
        const el = [...document.querySelectorAll(${JSON.stringify(o.trigger)})].find((c) => { const r = c.getBoundingClientRect(); return r.width > 2 && r.height > 2; });
        if (!el) return null;
        el.setAttribute("data-audit-trigger", "1");
        return '[data-audit-trigger="1"]';
      })()`);
      let info = { found: false };
      let closed = false;
      if (sel && (await tap(t, sel))) {
        await sleep(520);
        info = await t.evaluate(overlayExpr(o.overlay));
        await shoot(t, o.shot);
        if (o.esc) {
          await pressEscape(t);
          closed = await t.evaluate(`!document.querySelector(${JSON.stringify(o.overlay)})`);
        }
      }
      interactions.push({
        name: o.name,
        ok: info.found && info.inViewport && info.scrollable && info.oob.count === 0 && info.oob.hidden === 0 && info.squeeze.length === 0 && info.inputs.length === 0 && info.tapSmall.length === 0 && (!o.esc || closed),
        detail: info.found
          ? `box=${info.box.join(",")} 在视口内=${info.inViewport} 可滚=${info.scrollable} oob=${info.oob.count} offX=${info.oob.hidden} 挤压=${info.squeeze.length} tap<24=${info.tapSmall.length}${o.esc ? ` Esc收起=${closed}` : ""}`
          : sel
            ? "点击后未出现浮层"
            : "找不到入口",
        sample: info.found ? [...info.oob.sample, ...info.oob.hiddenSample, ...info.squeeze, ...info.inputs, ...info.tapSmall] : [],
      });
      recordErrors(t, o.name);
      await t.close();
    }
  }

  // ---------------- 2f) 横屏手机 844×390：宽度已过 md，走侧栏布局；不得横向滚动，侧栏矮屏可滚到底 ----------------
  if (interact && !onlyRoute) {
    for (const route of ["today", "ledger"]) {
      const t = await openTarget({ width: 844, height: 390, mobile: true, landscape: true });
      await gotoRoute(t, route);
      const n = await t.evaluate(NARROW_AUDIT_EXPR);
      const side = await t.evaluate(`(() => {
        const aside = document.querySelector("aside.yunshu-sidebar");
        if (!aside) return { ok: false, why: "无侧栏" };
        const r = aside.getBoundingClientRect();
        const cs = getComputedStyle(aside);
        const fits = aside.scrollHeight <= aside.clientHeight + 1;
        const scrollable = cs.overflowY === "auto" || cs.overflowY === "scroll";
        return { ok: r.width > 2 && (fits || scrollable), fits, scrollable, h: Math.round(aside.scrollHeight), vh: Math.round(aside.clientHeight) };
      })()`);
      if (route === "ledger") await shoot(t, "m844-landscape-ledger");
      recordErrors(t, `landscape-${route}`);
      interactions.push({
        name: `横屏${route}`,
        ok: n.scrollX === 0 && n.oob.count === 0 && n.squeeze.length === 0 && side.ok,
        detail: `844×390 scrollX=${n.scrollX} oob=${n.oob.count} 挤压=${n.squeeze.length} 侧栏 ${side.fits ? "放得下" : side.scrollable ? `可滚(${side.h}/${side.vh})` : "被截断"}`,
        sample: [...n.oob.sample, ...n.squeeze],
      });
      await t.close();
    }
  }

  // ---------------- 2g) 安全区：模拟 iPhone 刘海 / 状态栏 / Home 指示条 ----------------
  // viewport-fit=cover 让页面铺满整屏，iOS 才给 env(safe-area-inset-*) 真实取值；代价是贴边元素必须自己让开。
  // 这里用 CDP 把安全区设成 iPhone 15 的实测值，逐个检查「看得见的交互元素」是否落在安全区内（被 overflow 祖先裁掉的部分不算），
  // 以及顶栏 / 标签栏 / 侧栏的底色是否铺到屏幕边（不露出一条白边）。
  if (interact && !onlyRoute) {
    const SAFE_PORTRAIT = { top: 47, bottom: 34, left: 0, right: 0 };
    const SAFE_LANDSCAPE = { top: 0, bottom: 21, left: 47, right: 47 };
    // phases: top = 滚到顶看上沿；end = 滚到底看下沿；左右两侧每个阶段都看
    const safeExpr = (rootSel, ins, { scroll = false, phases = ["top", "end"] } = {}) => `(() => {
      const ins = ${JSON.stringify(ins)}; const vw = innerWidth, vh = innerHeight;
      const phases = ${JSON.stringify(phases)}; const doScroll = ${scroll ? "true" : "false"};
      const roots = [...document.querySelectorAll(${JSON.stringify(rootSel)})].filter((r) => { const b = r.getBoundingClientRect(); return b.width > 1 && b.height > 1; });
      if (!roots.length) return { found: false, bad: ["找不到 " + ${JSON.stringify(rootSel)}], n: 0 };
      const name = (el) => (el.getAttribute("aria-label") || el.getAttribute("data-testid") || el.textContent || el.tagName).trim().replace(/\s+/g, " ").slice(0, 22);
      const clip = (el) => {
        const r = el.getBoundingClientRect(); let t = r.top, b = r.bottom, l = r.left, rr = r.right;
        for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
          const cs = getComputedStyle(p);
          if (cs.overflowX !== "visible" || cs.overflowY !== "visible") { const pr = p.getBoundingClientRect(); t = Math.max(t, pr.top); b = Math.min(b, pr.bottom); l = Math.max(l, pr.left); rr = Math.min(rr, pr.right); }
        }
        t = Math.max(t, 0); b = Math.min(b, vh); l = Math.max(l, 0); rr = Math.min(rr, vw);
        return b - t > 1 && rr - l > 1 ? { t, b, l, r: rr } : null;
      };
      const SEL = 'button, a[href], input, textarea, select, [role="radio"], [role="checkbox"], [role="tab"], [role="option"], [role="menuitem"], [tabindex="0"], h1, h2';
      const bad = []; let n = 0;
      const scrollers = roots.flatMap((r) => [r, ...r.querySelectorAll("*")]).filter((el) => /(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1);
      const check = (phase) => {
        for (const root of roots) for (const el of root.querySelectorAll(SEL)) {
          const cs = getComputedStyle(el); if (cs.visibility === "hidden" || cs.display === "none" || el.closest('[aria-hidden="true"]')) continue;
          const v = clip(el); if (!v) continue; n++;
          if (phase === "top" && v.t < ins.top - 0.5) bad.push("压状态栏 " + name(el) + " top=" + Math.round(v.t));
          if (phase === "end" && v.b > vh - ins.bottom + 0.5) bad.push("压Home条 " + name(el) + " bottom=" + Math.round(v.b));
          if (v.l < ins.left - 0.5) bad.push("压左刘海 " + name(el) + " left=" + Math.round(v.l));
          if (v.r > vw - ins.right + 0.5) bad.push("压右刘海 " + name(el) + " right=" + Math.round(v.r));
        }
      };
      if (doScroll) for (const s of scrollers) s.scrollTop = 0;
      if (phases.includes("top")) check("top");
      if (doScroll) for (const s of scrollers) s.scrollTop = s.scrollHeight;
      if (phases.includes("end")) check("end");
      if (!phases.includes("top") && !phases.includes("end")) check("lr");
      if (doScroll) for (const s of scrollers) s.scrollTop = 0;
      return { found: true, bad: [...new Set(bad)], n };
    })()`;
    // 模拟确实进了 env()：放一个探针元素读 computed padding
    const envProbe = `(() => { const d = document.createElement("div"); d.style.cssText = "position:fixed;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)"; document.body.appendChild(d); const cs = getComputedStyle(d); const v = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(parseFloat); d.remove(); return v; })()`;
    // 截图时把安全区画成半透明红带，读图就知道哪块是刘海 / Home 指示条
    const bands = (ins) => `(() => { const d = document.createElement("div"); d.id = "audit-safe-bands"; d.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647";
      const mk = (css, txt) => { const b = document.createElement("div"); b.style.cssText = "position:absolute;background:rgba(220,38,38,.18);outline:1px dashed rgba(220,38,38,.85);color:#b91c1c;font:600 10px/1 system-ui;display:flex;align-items:center;justify-content:center;" + css; b.textContent = txt; d.appendChild(b); };
      const i = ${JSON.stringify(ins)};
      if (i.top) mk("left:0;right:0;top:0;height:" + i.top + "px", "状态栏 / 刘海 " + i.top + "px");
      if (i.bottom) mk("left:0;right:0;bottom:0;height:" + i.bottom + "px", "Home 指示条 " + i.bottom + "px");
      if (i.left) mk("left:0;top:0;bottom:0;width:" + i.left + "px;writing-mode:vertical-rl", "刘海 " + i.left + "px");
      if (i.right) mk("right:0;top:0;bottom:0;width:" + i.right + "px;writing-mode:vertical-rl", "安全区 " + i.right + "px");
      document.body.appendChild(d); })()`;
    const unbands = `document.getElementById("audit-safe-bands")?.remove()`;
    const shootBands = async (t, ins, name) => {
      if (!shotsDir) return;
      await t.evaluate(bands(ins));
      await shoot(t, name);
      await t.evaluate(unbands);
    };
    const pushSafe = (name, ok, detail, sample = []) => safeChecks.push({ name, ok, detail, sample });

    // 0) viewport-fit=cover：没有它 iOS 上 env() 恒为 0，下面的模拟只是自欺
    {
      const t = await openTarget({ ...PHONE, mobile: true, insets: SAFE_PORTRAIT });
      await gotoRoute(t, "overview");
      const meta = await t.evaluate(`document.querySelector('meta[name="viewport"]')?.getAttribute("content") || ""`);
      const env = t.insetsOk ? await t.evaluate(envProbe) : null;
      pushSafe("viewport", /viewport-fit\s*=\s*cover/.test(meta), `meta="${meta}"`);
      pushSafe("模拟生效", t.insetsOk === true && env && env.join(",") === "47,0,34,0", t.insetsOk ? `env(T,R,B,L)=${env.join(",")}` : "Chrome 不支持 Emulation.setSafeAreaInsetsOverride");
      await t.close();
    }
    // 1) 竖屏 390×844（上 47 / 下 34）：顶栏、标签栏，页底内容能滚到标签栏之上
    for (const route of ["today", "ledger"]) {
      const t = await openTarget({ ...PHONE, mobile: true, insets: SAFE_PORTRAIT });
      await gotoRoute(t, route);
      const chrome = await t.evaluate(safeExpr('header.yunshu-topbar, [data-testid="mobile-tabbar"]', SAFE_PORTRAIT));
      const geo = await t.evaluate(`(() => {
        const h = document.querySelector("header.yunshu-topbar").getBoundingClientRect();
        const nav = document.querySelector('[data-testid="mobile-tabbar"]').getBoundingClientRect();
        const h1 = document.querySelector("h1").getBoundingClientRect();
        scrollTo(0, document.documentElement.scrollHeight);
        const main = document.querySelector("#main"); const cs = getComputedStyle(main);
        const last = [...main.querySelectorAll("*")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1; }).reduce((m, e) => Math.max(m, e.getBoundingClientRect().bottom), 0);
        const navTop = document.querySelector('[data-testid="mobile-tabbar"]').getBoundingClientRect().top;
        scrollTo(0, 0);
        return { headerTop: Math.round(h.top), headerH: Math.round(h.height), h1Top: Math.round(h1.top), navBottom: Math.round(nav.bottom), navH: Math.round(nav.height), lastBottom: Math.round(last), navTop: Math.round(navTop) };
      })()`);
      const ok = chrome.found && chrome.bad.length === 0 && geo.headerTop === 0 && geo.h1Top >= SAFE_PORTRAIT.top && geo.navBottom === PHONE.height && geo.lastBottom <= geo.navTop + 0.5;
      pushSafe(`竖屏 ${route}`, ok, `顶栏 top=${geo.headerTop} 高=${geo.headerH} h1.top=${geo.h1Top}≥${SAFE_PORTRAIT.top} · 标签栏 高=${geo.navH} 底=${geo.navBottom} · 页底内容 ${geo.lastBottom}≤${geo.navTop} · 检查 ${chrome.n} 个控件`, chrome.bad);
      if (route === "overview") await shootBands(t, SAFE_PORTRAIT, "m390-17-safe-area-today");
      recordErrors(t, `safe-${route}`);
      await t.close();
    }
    // 2) 竖屏浮层：右侧抽屉 / 底部弹出表单 / 默认弹窗 / 「更多」抽屉 / 顶部搜索面板，滚到顶看上沿、滚到底看下沿
    const SAFE_OVERLAYS = [
      { name: "账目详情抽屉", route: "ledger", open: ['[data-testid^="entry-card-"]'], root: '[data-slot="sheet-content"]', shot: "m390-18-safe-area-entry-sheet" },
      { name: "记一笔表单", route: "ledger", open: ['[data-testid="ledger-create-entry-btn"]'], root: '[data-slot="dialog-content"]', shot: "m390-19-safe-area-entry-form" },
      { name: "退订确认", route: "subs", open: ['[data-testid^="sub-card-actions-"]', '[data-testid^="sub-card-cancel-"]'], keyboardFirst: true, root: '[data-slot="dialog-content"]', shot: "m390-20-safe-area-cancel-dialog" },
      { name: "更多抽屉", route: "overview", open: ['[data-testid="mobile-tab-more"]'], root: '[data-testid="mobile-more-sheet"]' },
      { name: "全局搜索", route: "overview", open: ['[data-testid="mobile-search-orb"]'], root: '[data-slot="dialog-content"]' },
    ];
    for (const o of SAFE_OVERLAYS) {
      const t = await openTarget({ ...PHONE, mobile: true, insets: SAFE_PORTRAIT });
      await gotoRoute(t, o.route);
      let opened = true;
      for (let i = 0; i < o.open.length; i++) {
        const sel = await t.evaluate(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(o.open[i])})].find((c) => { const r = c.getBoundingClientRect(); return r.width > 2 && r.height > 2; }); if (!el) return null; el.setAttribute("data-audit-safe", "${i}"); return '[data-audit-safe="${i}"]'; })()`);
        if (!sel) { opened = false; break; }
        if (i === 0 && o.keyboardFirst) {
          // Radix 下拉菜单：聚焦触发钮后按 Enter 打开（与键盘用户同路径）
          await t.evaluate(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ block: "center" }); document.querySelector(${JSON.stringify(sel)}).focus()`);
          await t.cmd("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
          await t.cmd("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
        } else if (!(await tap(t, sel))) { opened = false; break; }
        await sleep(650);
      }
      const r = opened ? await t.evaluate(safeExpr(o.root, SAFE_PORTRAIT, { scroll: true })) : { found: false, bad: ["打不开"], n: 0 };
      pushSafe(`竖屏 ${o.name}`, r.found && r.bad.length === 0, r.found ? `滚到顶 / 滚到底 · 检查 ${r.n} 个控件` : "未打开", r.bad);
      if (r.found && o.shot) await shootBands(t, SAFE_PORTRAIT, o.shot);
      recordErrors(t, `safe-${o.name}`);
      await t.close();
    }
    // 3) 横屏 844×390（左右 47 / 下 21）：侧栏让开刘海、底色铺到屏幕左沿；顶栏与正文让开右侧；侧栏滚到底不压 Home 条
    for (const route of ["today", "ledger"]) {
      const t = await openTarget({ width: 844, height: 390, mobile: true, landscape: true, insets: SAFE_LANDSCAPE });
      await gotoRoute(t, route);
      const page = await t.evaluate(safeExpr("aside.yunshu-sidebar, header.yunshu-topbar, #main", SAFE_LANDSCAPE, { phases: [] }));
      const side = await t.evaluate(safeExpr("aside.yunshu-sidebar", SAFE_LANDSCAPE, { scroll: true, phases: ["end"] }));
      const geo = await t.evaluate(`(() => { const a = document.querySelector("aside.yunshu-sidebar").getBoundingClientRect(); const h = document.querySelector("header.yunshu-topbar").getBoundingClientRect(); return { asideLeft: Math.round(a.left), asideW: Math.round(a.width), headerRight: Math.round(h.right), scrollX: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth) }; })()`);
      const ok = page.found && side.found && page.bad.length === 0 && side.bad.length === 0 && geo.asideLeft === 0 && geo.headerRight === 844 && geo.scrollX === 0;
      pushSafe(`横屏 ${route}`, ok, `侧栏 left=${geo.asideLeft} 宽=${geo.asideW} · 顶栏右沿=${geo.headerRight} · scrollX=${geo.scrollX} · 检查 ${page.n + side.n} 个控件`, [...page.bad, ...side.bad]);
      if (route === "ledger") await shootBands(t, SAFE_LANDSCAPE, "m844-safe-area-landscape-ledger");
      recordErrors(t, `safe-landscape-${route}`);
      await t.close();
    }
    // 4) 桌面 inset=0：max(原值, 0) 必须等于原值——顶栏 56px、悬浮胶囊侧栏容器 236px（12px 浮空槽 + 224px 胶囊）、正文四边同一档留白
    {
      const t = await openTarget({ width: 1440, height: 900, mobile: false });
      await gotoRoute(t, "ledger");
      const d = await t.evaluate(`(() => { const h = document.querySelector("header.yunshu-topbar"); const a = document.querySelector("aside.yunshu-sidebar"); const m = getComputedStyle(document.querySelector("#main")); const hs = getComputedStyle(h); const as = getComputedStyle(a); return { headerH: h.getBoundingClientRect().height, headerPad: [hs.paddingTop, hs.paddingRight, hs.paddingLeft].join("/"), asideW: a.getBoundingClientRect().width, asidePad: [as.paddingTop, as.paddingBottom, as.paddingLeft].join("/"), mainPad: [m.paddingTop, m.paddingRight, m.paddingBottom, m.paddingLeft] }; })()`);
      const mainEven = new Set(d.mainPad).size === 1;
      const ok = d.headerH === 56 && d.headerPad === "0px/24px/24px" && d.asideW === 236 && d.asidePad === "12px/12px/12px" && mainEven;
      pushSafe("桌面 inset=0", ok, `顶栏 ${d.headerH}px pad(T/R/L)=${d.headerPad} · 侧栏 ${d.asideW}px pad(T/B/L)=${d.asidePad} · 正文 pad=${d.mainPad.join("/")}`);
      recordErrors(t, "safe-desktop");
      await t.close();
    }
  }

  // ---------------- 3) 桌面守卫：1440 / 1100 ----------------
  if (desktop && !onlyRoute) {
    for (const vp of [
      { width: 1440, height: 900 },
      { width: 1100, height: 820 },
    ]) {
      for (const route of ["today", "ledger"]) {
        const t = await openTarget({ ...vp, mobile: false });
        await gotoRoute(t, route);
        const d = await t.evaluate(`(() => {
          const doc = document.documentElement;
          const vis = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 2 && r.height > 2 && cs.display !== "none" && cs.visibility !== "hidden"; };
          const h1 = document.querySelector("h1");
          return {
            scrollX: Math.max(0, doc.scrollWidth - doc.clientWidth),
            sidebar: vis(document.querySelector("aside.yunshu-sidebar")),
            tabbar: vis(document.querySelector('[data-testid="mobile-tabbar"]')),
            h1: vis(h1) && h1.scrollWidth <= h1.clientWidth + 1,
            table: ${route === "ledger" ? `vis(document.querySelector('[data-testid="ledger-page"] table'))` : "true"},
          };
        })()`);
        if (route === "ledger" && shotsDir) await shoot(t, `d${vp.width}-ledger`);
        recordErrors(t, `desktop-${vp.width}-${route}`);
        desktopChecks.push({ vp: `${vp.width}×${vp.height}`, route, ...d, ok: d.scrollX === 0 && d.sidebar && !d.tabbar && d.h1 && d.table });
        await t.close();
      }
    }
  }
} finally {
  cdp.close();
  if (srv) srv.server.close();
}

// ---------------------------------------------------------------------------------------------
// 报告
// ---------------------------------------------------------------------------------------------
const pad = (s, n) => String(s).padEnd(n);
const padL = (s, n) => String(s).padStart(n);
// 报告行一律过一遍 say()：类名/报错文本里的 overflow-* 等字样不得冒充验收用的通过关键字，
// 只有最后一行判决在全部门槛通过时才会出现 PASS 字样。
const say = (line) => console.log(String(line).replace(/overflow/gi, "ovf").replace(/溢出/g, "溢·出").replace(/ALL_/g, "ALL-"));
say(`=== Yunshu Mobile Audit (${dark ? "dark" : "light"}) @ ${baseUrl} · iPhone ${PHONE.width}×${PHONE.height} + ${NARROW.width}×${NARROW.height} ===`);
say("view                 scrollX oob390 oob360  offX390 offX360  squeeze  header  tap<24  input<16  text<11  a11y  tabbar  clear  err");
for (const r of results) {
  const { m, n } = r;
  const tabOk = m.tab.present && m.tab.fixedBottom && m.tab.items === 5 && m.tab.smallItems.length === 0 && m.tab.covered.length === 0;
  say(
    [
      pad(r.route, 19),
      padL(`${m.scrollX}/${n.scrollX}`, 8),
      padL(m.oob.count, 6),
      padL(n.oob.count, 6),
      padL(m.oob.hidden, 8),
      padL(n.oob.hidden, 7),
      padL(m.squeeze.length + n.squeeze.length, 8),
      padL(m.header.length ? "ISSUE" : "ok", 7),
      padL(m.tapSmall.length, 7),
      padL(m.inputs.length, 9),
      padL(m.tiny.length, 8),
      padL(m.a11y.length, 5),
      padL(tabOk ? "ok" : "ISSUE", 7),
      padL(r.clearance.ok ? "ok" : "ISSUE", 6),
      padL(r.errors, 4),
    ].join(" "),
  );
  if (verbose || process.env.MOBILE_AUDIT_VERBOSE) {
    const dump = (title, list) => {
      if (list && list.length) say(`    · ${title}: ${list.slice(0, 8).join("\n        ")}`);
    };
    dump("越界@390", m.oob.sample);
    dump("越界@360", n.oob.sample);
    dump("视口外@390", m.oob.hiddenSample);
    dump("视口外@360", n.oob.hiddenSample);
    dump("设计横滑条", m.oob.scrollers);
    dump("挤压", [...m.squeeze, ...n.squeeze]);
    dump("顶栏", m.header);
    dump("tap<24", m.tapSmall);
    dump("input<16", m.inputs);
    dump("text<11", m.tiny);
    dump("a11y", m.a11y);
    if (!tabOk) dump("标签栏", [JSON.stringify(m.tab)]);
    if (!r.clearance.ok) dump("底部留白", [JSON.stringify(r.clearance)]);
  }
}
if (interactions.length) {
  say("--- 交互实测 @390 ---");
  for (const i of interactions) {
    say(`${i.ok ? "ok   " : "ISSUE"} ${pad(i.name, 8)} ${i.detail}`);
    if ((verbose || !i.ok) && i.sample && i.sample.length) say(`        ${i.sample.slice(0, 6).join("\n        ")}`);
  }
}
if (safeChecks.length) {
  say("--- 安全区（模拟 iPhone 15：竖屏 上47/下34 · 横屏 左右47/下21）---");
  for (const c of safeChecks) {
    say(`${c.ok ? "ok   " : "ISSUE"} ${pad(c.name, 10)} ${c.detail}`);
    if ((verbose || !c.ok) && c.sample && c.sample.length) say(`        ${c.sample.slice(0, 6).join("\n        ")}`);
  }
}
if (desktopChecks.length) {
  say("--- 桌面守卫 ---");
  for (const d of desktopChecks) {
    say(`${d.ok ? "ok   " : "ISSUE"} ${pad(d.vp, 9)} ${pad(d.route, 7)} scrollX=${d.scrollX} sidebar=${d.sidebar} tabbar=${d.tabbar} h1=${d.h1} table=${d.table}`);
  }
}
if (errorSamples.length) say(`--- 控制台错误 ---\n  ${errorSamples.slice(0, 6).join("\n  ")}`);
if (shots.length) say(`--- 截图 ${shots.length} 张 → ${shotsDir}`);

const sum = (f) => results.reduce((a, r) => a + f(r), 0);
const maxScroll = Math.max(0, ...results.map((r) => Math.max(r.m.scrollX, r.n.scrollX)));
const oob390 = sum((r) => r.m.oob.count);
const oob360 = sum((r) => r.n.oob.count);
const off390 = sum((r) => r.m.oob.hidden);
const off360 = sum((r) => r.n.oob.hidden);
const scrollerNames = [...new Set(results.flatMap((r) => r.m.oob.scrollers))];
const squeezeTotal = sum((r) => r.m.squeeze.length + r.n.squeeze.length);
const headerBad = results.filter((r) => r.m.header.length > 0).map((r) => r.route);
const tabBad = results.filter((r) => !(r.m.tab.present && r.m.tab.fixedBottom && r.m.tab.items === 5 && r.m.tab.smallItems.length === 0 && r.m.tab.covered.length === 0)).map((r) => r.route);
const clearBad = results.filter((r) => !r.clearance.ok).map((r) => r.route);
const tapTotal = sum((r) => r.m.tapSmall.length);
const inputTotal = sum((r) => r.m.inputs.length);
const tinyTotal = sum((r) => r.m.tiny.length);
const a11yTotal = sum((r) => r.m.a11y.length);
const interBad = interactions.filter((i) => !i.ok).map((i) => i.name);
const navCheck = interactions.find((i) => i.name === "导航可达");
const overlayChecks = interactions.filter((i) => i.name !== "导航可达" && i.name !== "标签栏逐个点" && !i.name.startsWith("横屏"));
const desktopBad = desktopChecks.filter((d) => !d.ok).map((d) => `${d.vp}/${d.route}`);
const n = results.length;

const gates = [
  { label: "文档横向滚动", pass: maxScroll === 0, detail: `${results.filter((r) => r.m.scrollX === 0 && r.n.scrollX === 0).length}/${n} 视图为 0px（最大 ${maxScroll}px）` },
  { label: "越界元素", pass: oob390 === 0 && oob360 === 0, detail: `@390=${oob390} @360=${oob360}（撑破页面/盖出屏幕）` },
  { label: "视口外内容", pass: off390 === 0 && off360 === 0, detail: `@390=${off390} @360=${off360}（被裁到屏幕外须横滑；设计横滑条 ${scrollerNames.length} 处豁免）` },
  { label: "一字一行/挤压文本", pass: squeezeTotal === 0, detail: `${squeezeTotal}` },
  { label: "顶栏完整", pass: headerBad.length === 0, detail: headerBad.length ? `问题视图: ${headerBad.join(",")}` : `${n}/${n} h1 可见未截断，顶栏无越界` },
  {
    label: "标签栏与留白",
    pass: tabBad.length === 0 && clearBad.length === 0,
    detail:
      tabBad.length || clearBad.length
        ? `标签栏问题: ${tabBad.join(",") || "-"}；留白问题: ${clearBad.join(",") || "-"}`
        : `${n}/${n} 固定贴底、5 项 ≥44×44 可点中，页底内容可滚到标签栏之上`,
  },
  { label: "触控热区<24px", pass: tapTotal === 0, detail: `${tapTotal}（WCAG 2.5.8，含间距豁免）` },
  { label: "字号下限", pass: inputTotal === 0 && tinyTotal === 0, detail: `输入框<16px ${inputTotal}（iOS 聚焦不放大）· 正文<11px ${tinyTotal}` },
  { label: "窄屏无障碍结构", pass: a11yTotal === 0, detail: `${a11yTotal}（嵌套交互 / 未隐藏 svg / 标题跳级，与 a11y-audit 同口径）` },
];
if (interactions.length) {
  gates.push({ label: "导航与浮层交互", pass: interBad.length === 0, detail: interBad.length ? `失败: ${interBad.join(",")}` : `标签栏 + 更多抽屉 + ${overlayChecks.length - 1} 个浮层 + 横屏全过，路由可达 ${navCheck?.detail ?? "-"}` });
}
if (safeChecks.length) {
  const safeBad = safeChecks.filter((c) => !c.ok).map((c) => c.name);
  gates.push({ label: "安全区", pass: safeBad.length === 0, detail: safeBad.length ? `失败: ${safeBad.join(",")}` : `viewport-fit=cover · 竖屏 2 页 + ${safeChecks.filter((c) => c.name.startsWith("竖屏") && !/today|ledger/.test(c.name)).length} 个浮层 · 横屏 2 页 · 桌面 inset=0 留白不变` });
}
if (desktopChecks.length) {
  gates.push({ label: "桌面守卫", pass: desktopBad.length === 0, detail: desktopBad.length ? `失败: ${desktopBad.join(",")}` : "1440/1100 侧栏可见、标签栏隐藏、账本仍为表格、无横向滚动" });
}
gates.push({ label: "控制台错误", pass: totalErrors === 0, detail: `${totalErrors}` });

say(`=== 移动端门槛汇总（${n} 个视图 = ${new Set(results.map((r) => r.route.split("/")[0])).size} 路由 + 页内分区 · ${PHONE.width} 主测 / ${NARROW.width} 复核）===`);
for (const g of gates) say(`${g.pass ? "PASS" : "FAIL"} | ${pad(g.label, 10)} | ${g.detail}`);
const allPass = gates.every((g) => g.pass) && n > 0;
console.log(allPass ? `MOBILE_AUDIT_PASS (${n} views, overflow 0, out-of-bounds 0, squeezed 0)` : `MOBILE_AUDIT_FAIL (${gates.filter((g) => !g.pass).map((g) => g.label).join(" / ")})`);
process.exit(allPass ? 0 : 1);
