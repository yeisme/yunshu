#!/usr/bin/env node
// 给 mygo 构建出的 DMG 换上设计过的窗口：浅色底图 + 蓝色箭头，其余版式（窗口 660×400、图标 128、app 左 / Applications 右）沿用 mygo。
// 只在 macOS 上可用（hdiutil / swift）。mygo 0.10 的 DMG 只有 dmgTitle 一个配置项，没有底图钩子，所以做成构建之后的一步。
//
//   node design/app-icon/style-dmg.mjs <in.dmg> [--out <out.dmg>] [--sign "<identity>"]
//                                                                   换底图；不给 --out 就原地替换（先写临时文件，成功后才覆盖）。
//                                                                   输入 DMG 若已签名，必须给 --sign 重新签名（换底图会使原签名失效，公证票据也随之作废，需重新公证）
//   node design/app-icon/style-dmg.mjs --inspect <dmg>              只读检查：版式 / 底图 / alias 能否被系统解析 / app 签名
//
// 它做的事：UDZO/ULMO → UDRW → 挂载 → 写 .background/background.png 与 .DS_Store（含 icvp.backgroundImageAlias 和 pBBk）
//          → 卸载 → 压缩回 ULMO。.app 的字节不动，签名不受影响。
// 诚实的边界：alias 与 bookmark 用 macOS 自己的 Alias Manager 校验过（含“换挂载点后仍能解析”），
//          但 Finder 窗口真正画出来的样子没有在本机验证（无图形会话）。底图失效时窗口退回 mygo 默认的白底，不会更糟。
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildAlias } from "./lib/alias.mjs";
import { dmgRecords, dsStore, parseBinaryPlist, parseDSStore } from "./lib/dsstore.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const tokens = JSON.parse(readFileSync(join(HERE, "tokens.json"), "utf8"));
const BG_REL = ".background/background.png";

if (process.platform !== "darwin") {
  console.error("style-dmg 只能在 macOS 上运行（需要 hdiutil / swift）");
  process.exit(2);
}

const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts });
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** hdiutil attach → { device, mount }。 */
function attach(image, { readonly = true, mountpoint = null } = {}) {
  const args = ["attach", image, "-noverify", "-noautoopen", "-nobrowse", readonly ? "-readonly" : "-readwrite"];
  if (mountpoint) args.push("-mountpoint", mountpoint);
  const out = run("hdiutil", args);
  const device = out.match(/^(\/dev\/disk\d+)/m)?.[1];
  const mount = out
    .split("\n")
    .map((l) => l.split("\t").map((x) => x.trim()))
    .map((c) => c[c.length - 1])
    .filter((x) => x?.startsWith("/"))
    .pop();
  if (!device || !mount) throw new Error(`无法解析 hdiutil attach 输出：\n${out}`);
  // 后面会在挂载点下删文件，先确认它确实是刚挂上的那个卷，而不是解析错成了别的路径
  const sane = mountpoint ? realpathSync(mount) === realpathSync(mountpoint) : mount.startsWith("/Volumes/") && mount.length > "/Volumes/".length;
  if (!sane) {
    detach(device);
    throw new Error(`挂载点异常：${mount}`);
  }
  return { device, mount };
}

function detach(device) {
  let last;
  for (let i = 0; i < 5; i++) {
    try {
      run("hdiutil", ["detach", device]);
      return;
    } catch (e) {
      last = e;
      sleep(2000 * 2 ** i > 8000 ? 8000 : 2000 * 2 ** i); // Spotlight 等服务占用时 hdiutil 会报 busy，等一等再试
    }
  }
  run("hdiutil", ["detach", "-force", device]);
  if (last) console.warn("hdiutil detach 重试后用 -force 卸载");
}

/** 与 mygo 相同：新系统的 hdiutil convert 可能失败，改用 diskutil image create from。 */
function convertToULMO(rw, out) {
  const hasDiskutilImage = spawnOk("diskutil", ["image", "create", "from", "-h"]);
  if (hasDiskutilImage) run("diskutil", ["image", "create", "from", "--format", "ULMO", rw, out]);
  else run("hdiutil", ["convert", rw, "-format", "ULMO", "-ov", "-o", out]);
}
function spawnOk(cmd, args) {
  try {
    run(cmd, args);
    return true;
  } catch {
    return false;
  }
}

/** 编译一次 Swift 助手，之后直接调用二进制。 */
function buildHelper(workDir) {
  const bin = join(workDir, "finder-bits");
  run("swiftc", ["-suppress-warnings", "-O", join(HERE, "lib/finder-bits.swift"), "-o", bin]);
  return (...args) => run(bin, args, { encoding: null }).toString("utf8").trim();
}

const stat = (path, fmt) => Number(run("stat", ["-f", fmt, path]).trim());
const results = [];
const record = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
};

function findApp(mount) {
  const apps = readdirSync(mount).filter((n) => n.endsWith(".app"));
  if (apps.length !== 1) throw new Error(`DMG 里应恰有一个 .app，实际 ${apps.length} 个：${apps.join(", ")}`);
  return apps[0];
}

// ---------------------------------------------------------------------------------------------------------------
// 只读检查
// ---------------------------------------------------------------------------------------------------------------
function inspect(dmg, { helper, label }) {
  const work = mkdtempSync(join(tmpdir(), "dmg-inspect-"));
  const mp = join(work, "mnt");
  mkdirSync(mp);
  const { device, mount } = attach(dmg, { readonly: true, mountpoint: mp });
  try {
    const appName = findApp(mount);
    const ds = readFileSync(join(mount, ".DS_Store"));
    const recs = parseDSStore(ds);
    const bwsp = parseBinaryPlist(recs.find((r) => r.code === "bwsp").value);
    const icvp = parseBinaryPlist(recs.find((r) => r.code === "icvp").value);
    const d = tokens.dmg;
    const styled = icvp.backgroundType === 2;

    record(`${label} 窗口 ${d.window.width}×${d.window.height}、图标 ${d["icon-size"]}`, bwsp.WindowBounds === `{{200, 400}, {${d.window.width}, ${d.window.height}}}` && icvp.iconSize === d["icon-size"], `${bwsp.WindowBounds}，iconSize=${icvp.iconSize}`);
    const iloc = (n) => {
      const v = recs.find((r) => r.name === n && r.code === "Iloc")?.value;
      return v ? [v.readUInt32BE(0), v.readUInt32BE(4)] : null;
    };
    record(`${label} 图标位置：app (${d.app.x},${d.app.y})，Applications (${d.applications.x},${d.applications.y})`, iloc(appName)?.join() === [d.app.x, d.app.y].join() && iloc("Applications")?.join() === [d.applications.x, d.applications.y].join(), `${appName}=${iloc(appName)} Applications=${iloc("Applications")}`);
    record(`${label} Applications 链接保留，卷图标 .VolumeIcon.icns 与 app 的 AppIcon.icns 字节一致`, existsSync(join(mount, "Applications")) && existsSync(join(mount, ".VolumeIcon.icns")) && readFileSync(join(mount, ".VolumeIcon.icns")).equals(readFileSync(join(mount, appName, "Contents/Resources/AppIcon.icns"))));

    // 无底图的 DMG：.DS_Store 必须与 mygo 默认输出逐字节一致（证明写入器移植无误）
    if (!styled) record(`${label} 未换底图时 .DS_Store 与 mygo 默认输出逐字节一致`, ds.equals(dsStore(dmgRecords(d, appName))), `${ds.length} bytes`);
    else {
      const bg = join(mount, BG_REL);
      record(`${label} 底图文件在 .background/ 下且与 design/app-icon/dmg/background@2x.png 一致`, existsSync(bg) && readFileSync(bg).equals(readFileSync(join(HERE, "dmg/background@2x.png"))));
      const aliasFile = join(work, "alias.bin");
      writeFileSync(aliasFile, icvp.backgroundImageAlias);
      const viaAlias = helper("resolve-alias", aliasFile);
      record(`${label} 系统 Alias Manager 解析 icvp.backgroundImageAlias → 底图（挂载点 ${basename(mount) === "mnt" ? "非默认路径" : mount}）`, viaAlias === join(mount, BG_REL) || viaAlias.endsWith(`/${BG_REL}`), viaAlias);
      const bm = recs.find((r) => r.code === "pBBk")?.value;
      if (bm) {
        const bmFile = join(work, "bm.bin");
        writeFileSync(bmFile, bm);
        const viaBm = helper("resolve-bookmark", bmFile);
        record(`${label} 系统解析 pBBk bookmark → 底图`, viaBm.endsWith(`/${BG_REL}`), viaBm);
      } else record(`${label} 含 pBBk bookmark`, false, "缺失");
    }
    // 签名不受影响
    const sig = spawnOk("codesign", ["--verify", "--deep", "--strict", join(mount, appName)]);
    record(`${label} DMG 内 ${appName} 的签名校验通过（--deep --strict）`, sig);
    return { styled, appName };
  } finally {
    detach(device);
    rmSync(work, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// 换底图
// ---------------------------------------------------------------------------------------------------------------
function style(inPath, outPath, signIdentity) {
  const wasSigned = spawnOk("codesign", ["--verify", inPath]);
  if (wasSigned && !signIdentity) {
    throw new Error("输入 DMG 带签名；换底图会使签名失效（公证票据也随之作废）。请在签名/公证之前换底图，或加 --sign \"<identity>\" 重新签名");
  }
  const work = mkdtempSync(join(tmpdir(), "dmg-style-"));
  let device = null;
  try {
    console.log("编译 Swift 助手 …");
    const helper = buildHelper(work);

    console.log("检查输入 DMG（应为 mygo 的默认版式）…");
    const before = inspect(inPath, { helper, label: "输入" });
    if (before.styled) throw new Error("输入 DMG 已经换过底图；请对 mygo 刚构建出的 DMG 运行");

    const rw = join(work, "rw.dmg");
    run("hdiutil", ["convert", inPath, "-format", "UDRW", "-o", rw]);
    const att = attach(rw, { readonly: false });
    device = att.device;
    const mount = att.mount;
    const appName = findApp(mount);

    // 1) 底图：单张 1320×800、144dpi 的 PNG，AppKit 读作 660×400 点的 Retina 图（tiffutil 拼多图会丢 dpi，故不用）
    mkdirSync(join(mount, ".background"));
    copyFileSync(join(HERE, "dmg/background@2x.png"), join(mount, BG_REL));

    // 2) alias（旧式，icvp 用）与 bookmark（pBBk 用），按已挂载卷的真实信息生成
    const info = Object.fromEntries(helper("volume-info", mount).split("\n").map((l) => l.split(/=(.*)/s).slice(0, 2)));
    const fsPersonality = run("diskutil", ["info", mount]).match(/File System Personality:\s*(.+)/)?.[1]?.trim();
    const fsSignature = fsPersonality?.startsWith("APFS") ? "BD" : fsPersonality?.startsWith("HFS") ? "H+" : null;
    if (!fsSignature) throw new Error(`不支持的文件系统：${fsPersonality}`);
    const bgPath = join(mount, BG_REL);
    const bgDir = join(mount, ".background");
    const alias = buildAlias({
      volumeName: info.name,
      volumeDate: Number(info.date),
      fsSignature,
      parentCnid: stat(bgDir, "%i"),
      dirIds: [stat(bgDir, "%i"), 2],
      parentName: ".background",
      fileName: "background.png",
      fileCnid: stat(bgPath, "%i"),
      fileDate: stat(bgPath, "%B"),
      posixPath: `/${BG_REL}`,
      mountPoint: mount,
    });
    const bookmark = Buffer.from(execFileSync(join(work, "finder-bits"), ["bookmark", bgPath]));

    // 3) 写盘前先让系统验一遍
    writeFileSync(join(work, "pre.alias"), alias);
    writeFileSync(join(work, "pre.bookmark"), bookmark);
    if (helper("resolve-alias", join(work, "pre.alias")) !== bgPath) throw new Error("系统无法把生成的 alias 解析回底图，已中止（DMG 未改动）");
    if (helper("resolve-bookmark", join(work, "pre.bookmark")) !== bgPath) throw new Error("系统无法解析生成的 bookmark，已中止（DMG 未改动）");

    writeFileSync(join(mount, ".DS_Store"), dsStore(dmgRecords(tokens.dmg, appName, { alias, bookmark })));
    for (const junk of [".fseventsd", ".Trashes", ".Spotlight-V100", ".TemporaryItems", ".DocumentRevisions-V100"]) rmSync(join(mount, junk), { recursive: true, force: true });

    detach(device);
    device = null;
    const out = join(work, "out.dmg");
    convertToULMO(rw, out);
    // ad-hoc 身份（-）不能带 --timestamp；与 mygo 一致，真实身份才带时间戳
    if (signIdentity) run("codesign", ["--force", ...(signIdentity === "-" ? [] : ["--timestamp"]), "--sign", signIdentity, out]);
    // 临时目录与目标可能不在同一个卷上（rename 会 EXDEV）：先拷到目标旁边，再在同目录内原子替换
    copyFileSync(out, outPath + ".tmp");
    renameSync(outPath + ".tmp", outPath);
    console.log(`\n已写出 ${outPath}（${(readFileSync(outPath).length / 1048576).toFixed(1)} MB）\n`);

    console.log("检查输出 DMG（换挂载点重新挂载，模拟用户机器）…");
    inspect(outPath, { helper, label: "输出" });
  } finally {
    if (device) detach(device);
    rmSync(work, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------------------------------------------
const args = process.argv.slice(2);
const optOut = args.indexOf("--out") >= 0 ? args[args.indexOf("--out") + 1] : null;
const optSign = args.indexOf("--sign") >= 0 ? args[args.indexOf("--sign") + 1] : null;
try {
  if (args[0] === "--inspect") {
    const dmg = resolve(args[1]);
    const work = mkdtempSync(join(tmpdir(), "dmg-helper-"));
    try {
      inspect(dmg, { helper: buildHelper(work), label: "DMG" });
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  } else if (args[0] && !args[0].startsWith("--")) {
    const input = resolve(args[0]);
    style(input, optOut ? resolve(optOut) : input, optSign);
  } else {
    console.error('用法：node style-dmg.mjs <in.dmg> [--out <out.dmg>] [--sign "<identity>"]   |   node style-dmg.mjs --inspect <dmg>');
    process.exit(2);
  }
} catch (e) {
  console.error(`\n失败：${e.message}`);
  process.exit(1);
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} 通过 / ${failed.length} 失败`);
console.log(failed.length ? "DMG_STYLE_FAIL" : "DMG_STYLE_OK");
process.exit(failed.length ? 1 : 0);
