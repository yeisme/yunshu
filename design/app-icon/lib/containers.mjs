// 容器格式：ICNS（全 PNG 层）、ICO、以及从 Windows exe 里读出图标组的 PE 资源解析。
// 写和读都在这里，--verify 靠“自己写、自己读、再让系统工具读一遍”交叉验证。
import { decodePNG, isPNG, pngSize } from "./png.mjs";

// ---------------------------------------------------------------------------------------
// ICNS
// ---------------------------------------------------------------------------------------
export const ICNS_PX = { ic04: 16, ic05: 32, ic11: 32, ic12: 64, ic07: 128, ic13: 256, ic08: 256, ic14: 512, ic09: 512, ic10: 1024, icp4: 16, icp5: 32, icp6: 64 };

/** layers: [{type, png:Buffer}]，全部是 PNG 载荷。 */
export function buildICNS(layers) {
  const parts = [];
  for (const l of layers) {
    const body = l.png;
    const head = Buffer.alloc(8);
    head.write(l.type, 0, "latin1");
    head.writeUInt32BE(body.length + 8, 4);
    parts.push(head, body);
  }
  const total = 8 + parts.reduce((s, b) => s + b.length, 0);
  const hdr = Buffer.alloc(8);
  hdr.write("icns", 0, "latin1");
  hdr.writeUInt32BE(total, 4);
  return Buffer.concat([hdr, ...parts]);
}

/** 解析 icns，把每个 PNG 层解码成 RGBA。 */
export function parseICNS(buf) {
  if (buf.toString("latin1", 0, 4) !== "icns") throw new Error("不是 icns 文件");
  const total = buf.readUInt32BE(4);
  if (total !== buf.length) throw new Error(`icns 头部长度 ${total} 与文件长度 ${buf.length} 不符`);
  const layers = [];
  let p = 8;
  while (p < total) {
    const type = buf.toString("latin1", p, p + 4);
    const len = buf.readUInt32BE(p + 4);
    if (len < 8 || p + len > total) throw new Error(`icns chunk ${type} 长度异常`);
    const body = buf.subarray(p + 8, p + len);
    const layer = { type, bytes: len, px: ICNS_PX[type] ?? null, codec: null, rgba: null };
    if (isPNG(body)) {
      layer.codec = "png";
      const sz = pngSize(body);
      layer.width = sz.width;
      layer.height = sz.height;
      layer.rgba = decodePNG(body);
    } else layer.codec = body.toString("latin1", 0, 4) === "ARGB" ? "argb" : "other"; // 本体系不写也不读 ARGB 层，只识别出来以便报错
    layers.push(layer);
    p += len;
  }
  return layers;
}

// ---------------------------------------------------------------------------------------
// ICO（全部 PNG 载荷，与 mygo 写 Windows 资源的方式一致）
// ---------------------------------------------------------------------------------------
export function buildICO(images) {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach((im, i) => {
    const o = 6 + 16 * i;
    const dim = im.size >= 256 ? 0 : im.size;
    head[o] = dim;
    head[o + 1] = dim;
    head.writeUInt16LE(1, o + 4); // 平面
    head.writeUInt16LE(32, o + 6); // 位深
    head.writeUInt32LE(im.png.length, o + 8);
    head.writeUInt32LE(offset, o + 12);
    offset += im.png.length;
  });
  return Buffer.concat([head, ...images.map((i) => i.png)]);
}

export function parseICO(buf) {
  if (buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) throw new Error("不是 ICO（图标）文件");
  const n = buf.readUInt16LE(4);
  const entries = [];
  for (let i = 0; i < n; i++) {
    const o = 6 + 16 * i;
    const e = {
      width: buf[o] || 256,
      height: buf[o + 1] || 256,
      planes: buf.readUInt16LE(o + 4),
      bitCount: buf.readUInt16LE(o + 6),
      bytes: buf.readUInt32LE(o + 8),
      offset: buf.readUInt32LE(o + 12),
    };
    if (e.offset + e.bytes > buf.length) throw new Error(`ICO 第 ${i} 项越界`);
    const body = buf.subarray(e.offset, e.offset + e.bytes);
    if (isPNG(body)) {
      e.format = "png";
      e.rgba = decodePNG(body);
      e.actual = { width: e.rgba.width, height: e.rgba.height };
    } else {
      e.format = "dib";
      e.actual = { width: body.readInt32LE(4), height: body.readInt32LE(8) / 2 };
    }
    entries.push(e);
  }
  return entries;
}

// ---------------------------------------------------------------------------------------
// PE 资源：读出 exe 里的 RT_GROUP_ICON / RT_ICON（验证 mygo 实际嵌进 Windows 程序的图标）
// ---------------------------------------------------------------------------------------
export function readPEIcons(buf) {
  if (buf.toString("latin1", 0, 2) !== "MZ") throw new Error("不是 PE 文件");
  const pe = buf.readUInt32LE(0x3c);
  if (buf.toString("latin1", pe, pe + 4) !== "PE\0\0") throw new Error("缺 PE 签名");
  const nSections = buf.readUInt16LE(pe + 6);
  const optSize = buf.readUInt16LE(pe + 20);
  const opt = pe + 24;
  const magic = buf.readUInt16LE(opt);
  const ddOffset = opt + (magic === 0x20b ? 112 : 96);
  const rsrcRva = buf.readUInt32LE(ddOffset + 2 * 8);
  if (!rsrcRva) throw new Error("exe 没有资源目录");
  const sections = [];
  for (let i = 0; i < nSections; i++) {
    const s = opt + optSize + 40 * i;
    sections.push({ va: buf.readUInt32LE(s + 12), vsize: buf.readUInt32LE(s + 8), raw: buf.readUInt32LE(s + 20), rawSize: buf.readUInt32LE(s + 16) });
  }
  const rva2off = (rva) => {
    const s = sections.find((x) => rva >= x.va && rva < x.va + Math.max(x.vsize, x.rawSize));
    if (!s) throw new Error(`RVA 0x${rva.toString(16)} 不在任何节里`);
    return s.raw + (rva - s.va);
  };
  const base = rva2off(rsrcRva);
  const readDir = (off) => {
    const named = buf.readUInt16LE(off + 12);
    const ids = buf.readUInt16LE(off + 14);
    const out = [];
    for (let i = 0; i < named + ids; i++) {
      const e = off + 16 + 8 * i;
      const name = buf.readUInt32LE(e);
      const target = buf.readUInt32LE(e + 4);
      out.push({ id: name & 0x80000000 ? null : name, isDir: !!(target & 0x80000000), off: base + (target & 0x7fffffff) });
    }
    return out;
  };
  const leafData = (entry) => {
    let e = entry;
    while (e.isDir) e = readDir(e.off)[0];
    const rva = buf.readUInt32LE(e.off);
    const size = buf.readUInt32LE(e.off + 4);
    return buf.subarray(rva2off(rva), rva2off(rva) + size);
  };
  const types = readDir(base);
  const byId = (list, id) => list.find((e) => e.id === id);
  const iconType = byId(types, 3);
  const groupType = byId(types, 14);
  if (!groupType || !iconType) throw new Error("exe 里没有 RT_GROUP_ICON / RT_ICON");
  const icons = new Map(readDir(iconType.off).map((e) => [e.id, leafData(e)]));
  const groups = readDir(groupType.off).map((g) => {
    const d = leafData(g);
    const n = d.readUInt16LE(4);
    const entries = [];
    for (let i = 0; i < n; i++) {
      const o = 6 + 14 * i;
      const e = { width: d[o] || 256, height: d[o + 1] || 256, bitCount: d.readUInt16LE(o + 6), bytes: d.readUInt32LE(o + 8), iconId: d.readUInt16LE(o + 12) };
      const data = icons.get(e.iconId);
      e.format = data && isPNG(data) ? "png" : "dib";
      e.actual = data && isPNG(data) ? pngSize(data) : null;
      e.rgba = data && isPNG(data) ? decodePNG(data) : null;
      entries.push(e);
    }
    return { id: g.id, entries };
  });
  return groups;
}
