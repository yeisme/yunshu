#!/usr/bin/env node
// 云枢图标体系的生成器与验证器。零依赖，Node ≥ 18 / Bun 均可运行。
//
//   node design/app-icon/make-icons.mjs                生成全部产物（写盘）
//   node design/app-icon/make-icons.mjs --check        不写盘：按 tokens 重新渲染，与磁盘产物逐像素比对，有漂移就退出 1
//   node design/app-icon/make-icons.mjs --verify       --check + 结构验证（icns/ico/模板图/透明角）+ macOS 上用 iconutil 交叉验证
//       [--app web/build/darwin-arm64/云枢.app]        再从构建出的 .app 里抽出 AppIcon.icns 验证层数与内容
//       [--exe path/to/云枢.exe]                       再从 Windows 程序的 PE 资源里读出图标组验证
//       [--svg]                                        用 macOS 的 sips 独立渲染 icon-source.svg，与主图 PNG 比对
//       [--system-render]                              （配合 --app）让 macOS 自己渲染该 app 的图标，与本体系的渲染比对；
//                                                      抓得出 1x 小图层造成的亮边。阈值按 macOS 26.6.2 实测标定，仅作回归哨兵
//
// 单一数据源是同目录的 tokens.json；产物一律不要手改。
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Canvas } from "./lib/raster.mjs";
import { decodePNG, encodePNG } from "./lib/png.mjs";
import { buildICNS, buildICO, parseICNS, parseICO, readPEIcons } from "./lib/containers.mjs";
import { renderIcon } from "./lib/render.mjs";
import { arrowGeometry, renderDmgBackground, renderDmgPreview } from "./lib/dmg-art.mjs";
import { buildSheet } from "./lib/sheet.mjs";
import { masterSVG } from "./lib/svg.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const tokens = JSON.parse(readFileSync(join(HERE, "tokens.json"), "utf8"));

// ---------------------------------------------------------------------------------------
// 产物表：路径 → { kind, data }。所有产物都在这里一次性算出来，generate / check 共用。
// ---------------------------------------------------------------------------------------
const rgbaCache = new Map();
function rgba(kind, px, opts = {}) {
  const key = `${kind}:${px}:${opts.dev ? "dev" : ""}`;
  if (!rgbaCache.has(key)) {
    const img = renderIcon(tokens, kind, px, opts).canvas.toRGBA8();
    rgbaCache.set(key, { rgba: img, png: encodePNG(img) });
  }
  return rgbaCache.get(key);
}

function buildArtifacts() {
  const out = new Map();
  const add = (path, kind, data) => out.set(path, { kind, data });

  const master = rgba("master", tokens.grid);
  add("design/app-icon/icon-source.svg", "svg", masterSVG(tokens));
  add("design/app-icon/icon-1024.png", "png", master.png);
  add("design/app-icon/icon-macos-1024.png", "png", rgba("macos", 1024).png);
  add("web/resources/icon.png", "png", master.png);
  add("web/resources/icon-dev.png", "png", rgba("macos", 1024, { dev: true }).png);

  add(
    "web/resources/icons/AppIcon.icns",
    "icns",
    buildICNS(tokens.icns.layers.map((l) => ({ ...l, ...rgba("macos", l.px) }))),
  );
  add(
    "web/resources/icons/icon.ico",
    "ico",
    buildICO(tokens.ico.sizes.map((size) => ({ size, png: rgba("master", size).png }))),
  );
  for (const s of tokens.menubar.sizes) {
    add(`web/resources/tray/trayTemplate${s === 36 ? "@2x" : ""}.png`, "png", rgba("glyph", s).png);
  }

  // DMG 底图：1x 与 2x（144dpi，Finder 按 660×400 点显示），外加评审用预览
  add("design/app-icon/dmg/background.png", "png", encodePNG(renderDmgBackground(tokens, 1).toRGBA8()));
  add("design/app-icon/dmg/background@2x.png", "png", encodePNG(renderDmgBackground(tokens, 2).toRGBA8(), { dpi: 144 }));
  add("design/app-icon/dmg/preview.png", "png", encodePNG(renderDmgPreview(tokens).toRGBA8()));

  const sheet = buildSheet(tokens);
  const cropped = new Canvas(sheet.canvas.w, sheet.height);
  cropped.px.set(sheet.canvas.px.subarray(0, cropped.w * cropped.h * 4));
  add("design/app-icon/icon-sizes.png", "png", encodePNG(cropped.toRGBA8()));
  return out;
}

// ---------------------------------------------------------------------------------------
// 比较：按“内容”而不是字节，避免不同版本 zlib 压出不同字节造成误报
// ---------------------------------------------------------------------------------------
const premul = (d, i) => [0, 1, 2].map((c) => (d[i + c] * d[i + 3]) / 255).concat(d[i + 3]);
function maxDelta(a, b) {
  if (a.width !== b.width || a.height !== b.height) return Infinity;
  let m = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const pa = premul(a.data, i);
    const pb = premul(b.data, i);
    for (let c = 0; c < 4; c++) m = Math.max(m, Math.abs(pa[c] - pb[c]));
  }
  return m;
}

function sameContent(kind, fresh, disk) {
  if (kind === "svg") return fresh === disk.toString("utf8") ? null : "SVG 文本与 tokens 生成的不一致";
  if (kind === "png") {
    const d = maxDelta(decodePNG(fresh), decodePNG(disk));
    return d <= 1 ? null : `像素漂移，最大差 ${d.toFixed(1)}`;
  }
  if (kind === "icns") {
    const a = parseICNS(fresh);
    const b = parseICNS(disk);
    if (a.map((l) => l.type).join() !== b.map((l) => l.type).join()) return `层结构不同：${b.map((l) => l.type).join(",")}`;
    for (let i = 0; i < a.length; i++) {
      const d = maxDelta(a[i].rgba, b[i].rgba);
      if (d > 1) return `${a[i].type} 层像素漂移，最大差 ${d.toFixed(1)}`;
    }
    return null;
  }
  if (kind === "ico") {
    const a = parseICO(fresh);
    const b = parseICO(disk);
    if (a.length !== b.length) return `ICO 项数 ${b.length}，应为 ${a.length}`;
    for (let i = 0; i < a.length; i++) {
      if (a[i].width !== b[i].width) return `ICO 第 ${i} 项尺寸 ${b[i].width}，应为 ${a[i].width}`;
      const d = maxDelta(a[i].rgba, b[i].rgba);
      if (d > 1) return `ICO ${a[i].width}px 层像素漂移，最大差 ${d.toFixed(1)}`;
    }
    return null;
  }
  throw new Error(`未知产物类型 ${kind}`);
}

// ---------------------------------------------------------------------------------------
// 命令行
// ---------------------------------------------------------------------------------------
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const results = [];
const record = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok === null ? "SKIP" : ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
};

function generate(artifacts) {
  for (const [rel, a] of artifacts) {
    const abs = join(ROOT, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, a.data);
    console.log(`wrote ${rel.padEnd(46)} ${String(Buffer.byteLength(a.data)).padStart(8)} bytes`);
  }
}

function check(artifacts) {
  for (const [rel, a] of artifacts) {
    const abs = join(ROOT, rel);
    if (!existsSync(abs)) {
      record(`sync ${rel}`, false, "文件不存在，先运行生成");
      continue;
    }
    try {
      const why = sameContent(a.kind, a.data, readFileSync(abs));
      record(`sync ${rel}`, why === null, why ?? "与 tokens 渲染结果一致");
    } catch (e) {
      record(`sync ${rel}`, false, e.message);
    }
  }
}

const alphaAt = (img, x, y) => img.data[(y * img.width + x) * 4 + 3];

function verifyStructure() {
  const read = (rel) => readFileSync(join(ROOT, rel));

  // 主图：1024，四角透明（上一轮的缺陷：四角是不透明白色），中心不透明
  const master = decodePNG(read("web/resources/icon.png"));
  record("icon.png 为 1024×1024", master.width === 1024 && master.height === 1024, `${master.width}×${master.height}`);
  record("icon.png 四角透明、中心不透明", alphaAt(master, 0, 0) === 0 && alphaAt(master, 1023, 1023) === 0 && alphaAt(master, 512, 512) === 255, `角 α=${alphaAt(master, 0, 0)}，中心 α=${alphaAt(master, 512, 512)}`);

  const mac = decodePNG(read("design/app-icon/icon-macos-1024.png"));
  const margin = Math.round(((1024 - tokens.macos.body) / 2));
  record("macOS 模板：外圈留白透明、本体不透明", alphaAt(mac, 0, 0) === 0 && alphaAt(mac, 512, margin + 8) === 255 && alphaAt(mac, 512, margin - 40) < 8, `留白 ${margin}px，本体 ${tokens.macos.body}px`);

  // icns：层数、类型、尺寸、编码
  const icnsBuf = read("web/resources/icons/AppIcon.icns");
  const layers = parseICNS(icnsBuf);
  const want = tokens.icns.layers;
  record(`AppIcon.icns 层数 = ${want.length}`, layers.length === want.length, `实际 ${layers.length}：${layers.map((l) => `${l.type}/${l.width}`).join(" ")}`);
  record("AppIcon.icns 每层类型与尺寸与 tokens 一致，且都是 PNG 载荷", want.every((w, i) => layers[i]?.type === w.type && layers[i]?.width === w.px && layers[i]?.codec === "png"));
  const forbidden = layers.filter((l) => tokens.icns["forbidden-types"].includes(l.type)).map((l) => l.type);
  record("AppIcon.icns 不含 16/32 像素 1x 层（ic04 ic05 icp4 icp5：macOS 26 会把它们画出一圈亮边）", forbidden.length === 0, forbidden.length ? `含 ${forbidden.join(" ")}` : "");
  record("AppIcon.icns 所有层四角透明", layers.every((l) => alphaAt(l.rgba, 0, 0) === 0));

  // ico：项数、尺寸、PNG 校验、256 的头部写 0
  const icoBuf = read("web/resources/icons/icon.ico");
  const ico = parseICO(icoBuf);
  record(`icon.ico 项数 = ${tokens.ico.sizes.length}`, ico.length === tokens.ico.sizes.length, ico.map((e) => e.width).join(" "));
  record("icon.ico 每项声明尺寸 = PNG 实际尺寸 = tokens", tokens.ico.sizes.every((s, i) => ico[i].width === s && ico[i].actual.width === s && ico[i].actual.height === s));
  record("icon.ico 含 Windows 必需的 16/24/32/48/256", [16, 24, 32, 48, 256].every((s) => ico.some((e) => e.width === s)));
  record("icon.ico 256 项头部尺寸字节为 0（规范）", icoBuf[6 + 16 * (ico.length - 1)] === 0);
  record("icon.ico 所有层四角透明", ico.every((e) => alphaAt(e.rgba, 0, 0) === 0));

  // DMG 底图：尺寸、背景色、箭头颜色、@2x 带 144dpi
  const d = tokens.dmg;
  const bg1 = decodePNG(read("design/app-icon/dmg/background.png"));
  const bg2Buf = read("design/app-icon/dmg/background@2x.png");
  const bg2 = decodePNG(bg2Buf);
  const at = (img, x, y) => Array.from(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 3));
  const hexRGB = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  record("DMG 底图尺寸 = 窗口点数 1x / 2x", bg1.width === d.window.width && bg1.height === d.window.height && bg2.width === d.window.width * 2 && bg2.height === d.window.height * 2, `${bg1.width}×${bg1.height} / ${bg2.width}×${bg2.height}`);
  const ag = arrowGeometry(d);
  record("DMG 底图：背景色与箭头颜色取自 tokens", at(bg1, 4, 4).join() === hexRGB(d.background).join() && at(bg1, Math.round(ag.cx), Math.round(ag.cy)).join() === hexRGB(d.arrow).join(), `背景 ${at(bg1, 4, 4)}，箭头 ${at(bg1, Math.round(ag.cx), Math.round(ag.cy))}`);
  const phys = bg2Buf.indexOf("pHYs");
  record("DMG @2x 底图带 144dpi（pHYs 5669 px/m）", phys > 0 && bg2Buf.readUInt32BE(phys + 4) === 5669, phys > 0 ? `${bg2Buf.readUInt32BE(phys + 4)} px/m` : "缺 pHYs");
  record("DMG 箭头落在两个图标槽位之间", ag.x0 > d.app.x + d["icon-size"] / 2 && ag.tip < d.applications.x - d["icon-size"] / 2, `箭头 x ${ag.x0.toFixed(0)}–${ag.tip.toFixed(0)}，图标边缘 ${d.app.x + d["icon-size"] / 2} / ${d.applications.x - d["icon-size"] / 2}`);

  // 菜单栏模板图：纯黑 + alpha，18 / 36
  for (const s of tokens.menubar.sizes) {
    const rel = `web/resources/tray/trayTemplate${s === 36 ? "@2x" : ""}.png`;
    const t = decodePNG(read(rel));
    let opaque = 0;
    let nonBlack = 0;
    let visible = 0;
    for (let i = 0; i < t.data.length; i += 4) {
      if (t.data[i + 3] > 0) {
        visible++;
        if (t.data[i] || t.data[i + 1] || t.data[i + 2]) nonBlack++;
      }
      if (t.data[i + 3] === 255) opaque++;
    }
    const cover = visible / (t.width * t.height);
    record(`${rel} 是 ${s}×${s} 的纯黑+alpha 模板图`, t.width === s && t.height === s && nonBlack === 0 && opaque > 0 && cover > 0.1 && cover < 0.5, `可见像素 ${(cover * 100).toFixed(0)}%，非黑 ${nonBlack}`);
  }
}

function iconutilExtract(icnsPath) {
  const dir = mkdtempSync(join(tmpdir(), "icns-x-"));
  try {
    execFileSync("iconutil", ["-c", "iconset", icnsPath, "-o", join(dir, "x.iconset")], { stdio: ["ignore", "pipe", "pipe"] });
    const files = readdirSync(join(dir, "x.iconset")).filter((f) => f.endsWith(".png")).sort();
    return { files, images: Object.fromEntries(files.map((f) => [f.replace(/\.png$/, ""), decodePNG(readFileSync(join(dir, "x.iconset", f)))])) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function verifyWithIconutil(icnsPath, label) {
  if (process.platform !== "darwin") return record(`${label} iconutil 抽层`, null, "非 macOS，跳过");
  const { files, images } = iconutilExtract(icnsPath);
  const want = tokens.icns.layers;
  record(`${label} iconutil 抽出 ${want.length} 层（验收脚本按此计数）`, files.length === want.length, `${files.length} 层：${files.join(" ")}`);
  record(`${label} 抽出的每层尺寸正确`, want.every((l) => images[l.name]?.width === l.px && images[l.name]?.height === l.px));
  let worst = 0;
  for (const l of want) if (images[l.name]) worst = Math.max(worst, maxDelta(rgba("macos", l.px).rgba, images[l.name]));
  record(`${label} 抽出的每层与 tokens 渲染逐像素一致`, worst <= 1, `最大差 ${worst.toFixed(2)}`);
  record(`${label} 抽出的 1024 层四角透明`, alphaAt(images["icon_512x512@2x"], 0, 0) === 0);
}

/** 让 iconutil 用同一批 PNG 自己打一个 icns，与我们手写的逐 chunk 对照：证明手写容器和 Apple 的写法兼容。 */
function verifyAppleWriterParity() {
  if (process.platform !== "darwin") return record("与 iconutil 自己打的 icns 逐 chunk 对照", null, "非 macOS，跳过");
  const dir = mkdtempSync(join(tmpdir(), "icns-w-"));
  try {
    mkdirSync(join(dir, "w.iconset"));
    for (const l of tokens.icns.layers) writeFileSync(join(dir, "w.iconset", `${l.name}.png`), rgba("macos", l.px).png);
    execFileSync("iconutil", ["-c", "icns", join(dir, "w.iconset"), "-o", join(dir, "w.icns")], { stdio: "ignore" });
    const chunksOf = (buf) => {
      const m = {};
      for (let p = 8; p < buf.length; ) {
        const n = buf.readUInt32BE(p + 4);
        m[buf.toString("latin1", p, p + 4)] = buf.subarray(p + 8, p + n);
        p += n;
      }
      return m;
    };
    const theirs = chunksOf(readFileSync(join(dir, "w.icns")));
    const ours = chunksOf(readFileSync(join(ROOT, "web/resources/icons/AppIcon.icns")));
    const types = Object.keys(ours).sort();
    record("我们与 iconutil 的层类型集合一致", types.join() === Object.keys(theirs).filter((t) => t !== "info").sort().join(), types.join(" "));
    const same = types.filter((t) => theirs[t] && maxDelta(decodePNG(theirs[t]), decodePNG(ours[t])) === 0);
    record("每个 PNG 层与 iconutil 打包的同类型 chunk 像素一致", same.length === types.length, `${same.length}/${types.length} 个一致`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function verifyApp(appPath) {
  const icns = join(appPath, "Contents/Resources/AppIcon.icns");
  if (!existsSync(icns)) return record("app 内 AppIcon.icns 存在", false, icns);
  record("app 内 AppIcon.icns 存在", true, relative(ROOT, icns));
  const inApp = readFileSync(icns);
  const ours = readFileSync(join(ROOT, "web/resources/icons/AppIcon.icns"));
  record("app 内 AppIcon.icns 与 web/resources/icons/AppIcon.icns 字节一致（mygo 原样拷入，未重采样）", inApp.equals(ours), `${inApp.length} / ${ours.length} bytes`);
  const layers = parseICNS(inApp);
  record("app 内 AppIcon.icns 与 tokens 的层类型一致、不含 1x 小图层", layers.map((l) => l.type).join() === tokens.icns.layers.map((l) => l.type).join(), layers.map((l) => `${l.type}/${l.width}`).join(" "));
  verifyWithIconutil(icns, "app 内");
  if (process.platform === "darwin") {
    const plist = join(appPath, "Contents/Info.plist");
    const out = execFileSync("plutil", ["-extract", "CFBundleIconFile", "raw", "-o", "-", plist]).toString().trim();
    record("Info.plist CFBundleIconFile 指向 AppIcon", /^AppIcon(\.icns)?$/.test(out), out);
  }
}

/**
 * 让 macOS 自己画这个 app 的图标（IconServices，即 Dock / Finder 走的路径），与本体系的渲染比对。
 * 标定（macOS 26.6.2，平均绝对差，预乘 0..255）：32px 干净 17.6，带 ic04/ic05 的亮边版 58.2；64px 5.5；128px 4.2。
 * 阈值留了余量，只是回归哨兵：它能抓出“又把 1x 小图层加回去了”，不替代肉眼看 Dock。
 */
function verifySystemRender(appPath) {
  if (process.platform !== "darwin") return record("macOS 系统渲染比对", null, "非 macOS，跳过");
  const dir = mkdtempSync(join(tmpdir(), "sysrender-"));
  try {
    execFileSync("swift", ["-suppress-warnings", join(HERE, "lib/system-render.swift"), resolve(appPath), join(dir, "s")], { stdio: ["ignore", "pipe", "pipe"] });
    const mad = (a, b) => {
      let sum = 0;
      for (let i = 0; i < a.data.length; i += 4) {
        const x = premul(a.data, i);
        const y = premul(b.data, i);
        for (let c = 0; c < 4; c++) sum += Math.abs(x[c] - y[c]);
      }
      return sum / a.data.length;
    };
    for (const [px, limit] of [[128, 10], [64, 12], [32, 30]]) {
      const sys = decodePNG(readFileSync(join(dir, `s-${px}.png`)));
      const d = mad(sys, rgba("macos", px).rgba);
      record(`系统渲染 ${px}px 与本体系渲染接近（平均差 ≤ ${limit}）`, d <= limit, `平均差 ${d.toFixed(2)}；四角 α=${alphaAt(sys, 0, 0)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function verifyExe(exePath) {
  const groups = readPEIcons(readFileSync(exePath));
  const sizes = groups.flatMap((g) => g.entries.map((e) => e.width)).sort((a, b) => a - b);
  record("exe 含图标组", groups.length > 0, `${groups.length} 组，尺寸 ${sizes.join(" ")}`);
  record("exe 图标含 16/32/48/256", [16, 32, 48, 256].every((s) => sizes.includes(s)));
  const all = groups.flatMap((g) => g.entries);
  record("exe 图标每层的 PNG 实际尺寸 = 声明尺寸", all.every((e) => e.format !== "png" || (e.actual.width === e.width && e.actual.height === e.height)));
  record("exe 图标每层四角透明（icon.png 不能带白角）", all.every((e) => !e.rgba || alphaAt(e.rgba, 0, 0) === 0));
}

function verifySvg() {
  if (process.platform !== "darwin") return record("icon-source.svg 与主图一致", null, "需要 macOS 的 sips，跳过");
  const dir = mkdtempSync(join(tmpdir(), "svg-x-"));
  try {
    const png = join(dir, "svg.png");
    execFileSync("sips", ["-s", "format", "png", join(HERE, "icon-source.svg"), "--out", png], { stdio: "ignore" });
    const a = decodePNG(readFileSync(png));
    const b = decodePNG(readFileSync(join(ROOT, "web/resources/icon.png")));
    let sum = 0;
    let worst = 0;
    let n = 0;
    for (let i = 0; i < a.data.length; i += 4) {
      const pa = premul(a.data, i);
      const pb = premul(b.data, i);
      for (let c = 0; c < 4; c++) {
        const d = Math.abs(pa[c] - pb[c]);
        sum += d;
        worst = Math.max(worst, d);
        n++;
      }
    }
    record("icon-source.svg（sips 独立渲染）与 icon.png 一致", sum / n < 0.5 && worst < 80, `平均差 ${(sum / n).toFixed(3)}，最大差 ${worst.toFixed(0)}（仅边缘抗锯齿）`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------------------
const t0 = performance.now();
const artifacts = buildArtifacts();
if (flag("--check") || flag("--verify")) {
  check(artifacts);
  if (flag("--verify")) {
    verifyStructure();
    verifyWithIconutil(join(ROOT, "web/resources/icons/AppIcon.icns"), "源 icns");
    verifyAppleWriterParity();
    if (opt("--app")) verifyApp(resolve(opt("--app")));
    if (opt("--app") && flag("--system-render")) verifySystemRender(opt("--app"));
    if (opt("--exe")) verifyExe(resolve(opt("--exe")));
    if (flag("--svg")) verifySvg();
  }
  const failed = results.filter((r) => r.ok === false);
  console.log(`\n${results.filter((r) => r.ok).length} 通过 / ${failed.length} 失败 / ${results.filter((r) => r.ok === null).length} 跳过  (${((performance.now() - t0) / 1000).toFixed(1)}s)`);
  console.log(failed.length ? "ICON_VERIFY_FAIL" : "ICON_VERIFY_OK");
  process.exit(failed.length ? 1 : 0);
} else {
  generate(artifacts);
  console.log(`\n生成 ${artifacts.size} 个产物 (${((performance.now() - t0) / 1000).toFixed(1)}s)。下一步：node design/app-icon/make-icons.mjs --verify`);
}
