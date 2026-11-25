// 桌面回归像素对比（无依赖：PNG 用 node:zlib 自己解）
//   同一份演示数据下，把「基线构建」与「当前构建」在 1440×900、1100×820 下逐视图整页截图，逐像素比对。
//   窄屏改动只允许影响 < 768px，桌面应当 0 像素差；有差异时可加 --out 输出红色标注的差异图。
//   ECharts 的 <canvas> 每次加载栅格化结果不稳定（基线对基线也会差），所以挖掉 canvas 内部像素、改为严格比对其位置与尺寸。
// 用法：node tools/desktop-diff.mjs --base-dist /tmp/base/dist [--dist web/dist] [--route ledger] [--out DIR] [--dark]
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import zlib from "node:zlib";

const CHROME = process.env.CHROME_BIN || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const ROOT = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const argVal = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : null);
const baseDist = argVal("--base-dist") ? resolve(process.cwd(), argVal("--base-dist")) : null;
const candDist = argVal("--dist") ? resolve(process.cwd(), argVal("--dist")) : join(ROOT, "dist");
const onlyRoute = argVal("--route");
const outDir = argVal("--out") ? resolve(process.cwd(), argVal("--out")) : null;
const dark = args.includes("--dark");
if (!baseDist) {
  console.error("需要 --base-dist <基线构建目录>（例如 git archive HEAD 后 vite build 的产物）");
  process.exit(2);
}

const VIEWS = [
  ["today", null],
  ["ledger", null],
  ["categories", null],
  ["categories", '[data-testid="categories-tab-manage"]'],
  ["categories", '[data-testid="categories-tab-rules"]'],
  ["goals", null],
  ["ventures", null],
  ["balance", null],
  ["shock", null],
  ["subs", null],
  ["settings", null],
  ["settings", '[data-testid="settings-tab-data"]'],
  ["settings", '[data-testid="settings-tab-advanced"]'],
];
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1100, height: 820 },
];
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

async function serve(dir) {
  if (!existsSync(join(dir, "index.html"))) throw new Error(`Missing ${dir}/index.html`);
  const server = createServer((req, res) => {
    const p = decodeURIComponent((req.url || "/").split("?")[0]);
    let f = join(dir, p === "/" ? "index.html" : p);
    if (!existsSync(f) || statSync(f).isDirectory()) f = join(dir, "index.html");
    res.writeHead(200, { "Content-Type": MIME[extname(f)] || "application/octet-stream" });
    res.end(readFileSync(f));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

async function launchCdp() {
  const profileDir = `/tmp/yunshu-ddiff-${process.pid}-${Date.now()}`;
  mkdirSync(profileDir, { recursive: true });
  const chrome = spawn(
    CHROME,
    ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profileDir}`, "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "--force-color-profile=srgb", "about:blank"],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const wsUrl = await new Promise((res, rej) => {
    let buf = "";
    const timer = setTimeout(() => rej(new Error("DevTools timeout")), 15000);
    chrome.stderr.on("data", (c) => {
      buf += c.toString("utf8");
      const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        res(m[1]);
      }
    });
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let seq = 0;
  const pending = new Map();
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? p.rej(new Error(JSON.stringify(msg.error))) : p.res(msg.result);
    }
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((res, rej) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        rej(new Error(`CDP timeout: ${method}`));
      }, 30000);
      pending.set(id, {
        res: (v) => {
          clearTimeout(timer);
          res(v);
        },
        rej: (e) => {
          clearTimeout(timer);
          rej(e);
        },
      });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  return {
    send,
    close() {
      try {
        ws.close();
      } catch {}
      try {
        chrome.kill();
      } catch {}
      try {
        rmSync(profileDir, { recursive: true, force: true });
      } catch {}
    },
  };
}

async function shoot(cdp, url, route, click, vp) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const cmd = (m, p = {}) => cdp.send(m, p, sessionId);
  const ev = async (expression) => (await cmd("Runtime.evaluate", { expression, returnByValue: true })).result.value;
  await cmd("Runtime.enable");
  await cmd("Page.enable");
  await cmd("Emulation.setDeviceMetricsOverride", { width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: false });
  await cmd("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-color-scheme", value: dark ? "dark" : "light" },
      { name: "prefers-reduced-motion", value: "reduce" },
    ],
  });
  await cmd("Page.navigate", { url: `${url}/#/${route}` });
  for (let w = 0; w < 40; w++) {
    await sleep(120);
    const ready = await ev(
      `Boolean(document.querySelector('#main') && document.querySelector('#main').children.length && !document.querySelector('#main [aria-busy="true"]') && !document.querySelector('#main [data-slot="skeleton"]'))`,
    );
    if (ready && w >= 6) break;
  }
  if (click) {
    await ev(`document.querySelector(${JSON.stringify(click)})?.click()`);
    await sleep(700);
  }
  await sleep(500);
  // 统一失焦，去掉点击分区按钮后残留的焦点环
  await ev(`document.activeElement && document.activeElement.blur && document.activeElement.blur(); window.scrollTo(0, 0);`);
  await sleep(150);
  // 整页截图不用 captureBeyondViewport：它截图时临时撑大视口，会触发 ECharts 的 ResizeObserver 重绘，
  // 截到半截动画（基线对基线都会差）。改为先把仿真视口拉到整页高度、等图表定格，再截视口。
  for (let pass = 0; pass < 2; pass++) {
    const { cssContentSize } = await cmd("Page.getLayoutMetrics");
    const fullH = Math.min(Math.ceil(cssContentSize.height), 12000);
    await cmd("Emulation.setDeviceMetricsOverride", { width: vp.width, height: fullH, deviceScaleFactor: 1, mobile: false });
    await sleep(900);
  }
  // 视觉稳定：Recharts / ECharts 的入场动画由 JS 驱动、不理会 prefers-reduced-motion，
  // 所以反复截图，直到连续两帧字节完全相同（最多 12 次）才算定格。
  let last = null;
  let data = null;
  for (let i = 0; i < 12; i++) {
    const shot = await cmd("Page.captureScreenshot", { format: "png" });
    data = shot.data;
    if (last !== null && last === data) break;
    last = data;
    await sleep(450);
  }
  // canvas（ECharts）每次加载的栅格化结果并不稳定：像素比对时挖掉 canvas 内部，改为严格比对 canvas 的位置与尺寸
  const canvases = await ev(
    `[...document.querySelectorAll("canvas")].map((c) => { const r = c.getBoundingClientRect(); return [Math.round(r.left + scrollX), Math.round(r.top + scrollY), Math.round(r.width), Math.round(r.height)]; }).filter((b) => b[2] > 0 && b[3] > 0)`,
  );
  await cdp.send("Target.closeTarget", { targetId });
  return { png: Buffer.from(data, "base64"), canvases };
}

function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a png");
  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error("interlaced png unsupported");
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    off += 12 + len;
  }
  if (bitDepth !== 8) throw new Error(`unsupported bit depth ${bitDepth}`);
  const bpp = { 6: 4, 2: 3, 0: 1, 4: 2 }[colorType];
  if (!bpp) throw new Error(`unsupported color type ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = out.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      if (ft === 1) v += a;
      else if (ft === 2) v += b;
      else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[x] = v & 0xff;
    }
    prev = cur;
  }
  return { width, height, bpp, data: out };
}

function encodePng(width, height, rgba) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const rows = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) rgba.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** 逐像素比对；任一通道差 > 2 记为差异像素。尺寸不同时，多出来的区域整块算差异。canvas 内部不比像素（见上）。 */
function compare(aShot, bShot) {
  const a = decodePng(aShot.png);
  const b = decodePng(bShot.png);
  const masks = [...aShot.canvases, ...bShot.canvases];
  const masked = (x, y) => masks.some(([mx, my, mw, mh]) => x >= mx && x < mx + mw && y >= my && y < my + mh);
  const canvasGeomSame = JSON.stringify(aShot.canvases) === JSON.stringify(bShot.canvases);
  const w = Math.max(a.width, b.width);
  const h = Math.max(a.height, b.height);
  const diffImg = Buffer.alloc(w * h * 4);
  let diff = 0;
  let firstY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const inA = x < a.width && y < a.height;
      const inB = x < b.width && y < b.height;
      let same = inA && inB;
      let gray = 255;
      if (same && masks.length && masked(x, y)) {
        diffImg[o] = 235;
        diffImg[o + 1] = 235;
        diffImg[o + 2] = 255;
        diffImg[o + 3] = 255;
        continue;
      }
      if (same) {
        const ia = (y * a.width + x) * a.bpp;
        const ib = (y * b.width + x) * b.bpp;
        for (let k = 0; k < Math.min(3, a.bpp); k++) if (Math.abs(a.data[ia + k] - b.data[ib + k]) > 2) same = false;
        gray = Math.round(a.data[ia] * 0.3 + a.data[ia + Math.min(1, a.bpp - 1)] * 0.59 + a.data[ia + Math.min(2, a.bpp - 1)] * 0.11);
      }
      if (same) {
        const g = 200 + Math.round(gray * 0.2);
        diffImg[o] = g;
        diffImg[o + 1] = g;
        diffImg[o + 2] = g;
      } else {
        diff++;
        if (firstY < 0) firstY = y;
        diffImg[o] = 230;
        diffImg[o + 1] = 0;
        diffImg[o + 2] = 0;
      }
      diffImg[o + 3] = 255;
    }
  }
  if (!canvasGeomSame) diff += 1;
  return { diff, total: w * h, sizeA: `${a.width}×${a.height}`, sizeB: `${b.width}×${b.height}`, firstY, diffImg, w, h, canvases: aShot.canvases.length, canvasGeomSame };
}

const baseSrv = await serve(baseDist);
const candSrv = await serve(candDist);
const cdp = await launchCdp();
const rows = [];
try {
  const list = onlyRoute ? VIEWS.filter(([r]) => r === onlyRoute) : VIEWS;
  for (const vp of VIEWPORTS) {
    for (const [route, click] of list) {
      const name = `${route}${click ? "-" + click.match(/tab-([a-z]+)/)[1] : ""}@${vp.width}`;
      const a = await shoot(cdp, baseSrv.url, route, click, vp);
      const b = await shoot(cdp, candSrv.url, route, click, vp);
      const c = compare(a, b);
      if (outDir && c.diff > 0) {
        mkdirSync(outDir, { recursive: true });
        writeFileSync(join(outDir, `${name}-base.png`), a.png);
        writeFileSync(join(outDir, `${name}-cand.png`), b.png);
        writeFileSync(join(outDir, `${name}-diff.png`), encodePng(c.w, c.h, c.diffImg));
      }
      rows.push({ name, ...c });
      console.log(`${c.diff === 0 ? "SAME" : "DIFF"} ${name.padEnd(24)} ${String(c.diff).padStart(8)} px / ${c.total} (${((c.diff / c.total) * 100).toFixed(3)}%) base=${c.sizeA} cand=${c.sizeB}${c.canvases ? ` canvas×${c.canvases} 几何${c.canvasGeomSame ? "一致" : "变化"}` : ""}${c.firstY >= 0 ? ` 首个差异 y=${c.firstY}` : ""}`);
    }
  }
} finally {
  cdp.close();
  baseSrv.server.close();
  candSrv.server.close();
}
const changed = rows.filter((r) => r.diff > 0);
console.log(changed.length === 0 ? `DESKTOP_PIXEL_IDENTICAL (${rows.length} shots @1440/1100)` : `DESKTOP_PIXEL_CHANGED ${changed.length}/${rows.length}: ${changed.map((r) => r.name).join(", ")}`);
process.exit(changed.length === 0 ? 0 : 1);
