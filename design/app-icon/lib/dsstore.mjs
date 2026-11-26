// .DS_Store 写入器：mygo（cmd/mygo/dsstore.go）的移植，布局与 Python 的 ds_store 包（dmgbuild 所用）逐字节一致。
// 只实现 DMG 窗口需要的子集：单页叶子节点；记录类型 long / blob / type；二进制 plist 支持 bool/int/float/string/data。
// 保证方式：用 mygo 默认记录重建一份，与 mygo 真实构建出的 DMG 里的 .DS_Store 逐字节比对（见 style-dmg.mjs --self-test）。

const be32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
};
const utf16be = (s) => {
  const b = Buffer.from(s, "utf16le");
  b.swap16();
  return b;
};

export const long = (name, code, v) => ({ name, code, kind: "long", value: be32(v) });
export const blob = (name, code, b) => ({ name, code, kind: "blob", value: Buffer.from(b) });
export const type = (name, code, four) => ({ name, code, kind: "type", value: Buffer.from(four, "latin1") });
/** 图标中心位置，单位点，原点在窗口内容区左上角。 */
export function iconLocation(name, x, y) {
  return blob(name, "Iloc", Buffer.concat([be32(x), be32(y), Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0, 0])]));
}

function encodeRecord(r) {
  const nameUnits = utf16be(r.name);
  const parts = [be32(nameUnits.length / 2), nameUnits, Buffer.from(r.code, "latin1"), Buffer.from(r.kind, "latin1")];
  if (r.kind === "blob") parts.push(be32(r.value.length));
  parts.push(r.value);
  return Buffer.concat(parts);
}

/** 记录 → .DS_Store 文件字节。 */
export function dsStore(records) {
  const sorted = [...records].sort((a, b) => {
    const x = a.name.toLowerCase();
    const y = b.name.toLowerCase();
    if (x !== y) return x < y ? -1 : 1;
    return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
  });
  const node = Buffer.concat([be32(0), be32(sorted.length), ...sorted.map(encodeRecord)]);
  const pageSize = 0x1000;
  if (node.length > pageSize) throw new Error(`.DS_Store 记录需要 ${node.length} 字节，超过一页`);

  const DSDB = 0x20;
  const ROOT = 0x800;
  const NODE = 0x2000;
  const file = Buffer.alloc(4 + 0x4000);
  file[3] = 1;
  const mem = file.subarray(4);
  mem.write("Bud1", 0, "latin1");
  mem.writeUInt32BE(ROOT, 4);
  mem.writeUInt32BE(0x800, 8);
  mem.writeUInt32BE(ROOT, 12);
  Buffer.from([0, 0, 0x10, 0x0c, 0, 0, 0, 0x87, 0, 0, 0x20, 0x0b, 0, 0, 0, 0]).copy(mem, 16);

  mem.writeUInt32BE(2, DSDB);
  mem.writeUInt32BE(0, DSDB + 4);
  mem.writeUInt32BE(sorted.length, DSDB + 8);
  mem.writeUInt32BE(1, DSDB + 12);
  mem.writeUInt32BE(pageSize, DSDB + 16);

  const root = mem.subarray(ROOT);
  root.writeUInt32BE(3, 0);
  [ROOT | 11, DSDB | 5, NODE | 13].forEach((addr, i) => root.writeUInt32BE(addr, 8 + 4 * i));
  let p = 8 + 256 * 4;
  root.writeUInt32BE(1, p);
  root[p + 4] = 4;
  root.write("DSDB", p + 5, "latin1");
  root.writeUInt32BE(1, p + 9);
  p += 13;
  for (let width = 0; width < 32; width++) {
    if (width < 6 || width === 11 || width === 13 || width === 31) {
      p += 4;
      continue;
    }
    root.writeUInt32BE(1, p);
    root.writeUInt32BE(2 ** width, p + 4);
    p += 8;
  }
  node.copy(mem, NODE);
  return file;
}

// ---- 二进制 plist（与 Python plistlib / mygo 的 binaryPlist 同一布局：键排序、相等标量共享对象）-------------------
/** 显式标注数字类型：JS 只有 number，而 plist 里 1 与 1.0 是不同对象。 */
export const F = (v) => ({ t: "f", v });
export const I = (v) => ({ t: "i", v });

export function binaryPlist(dict) {
  const keys = Object.keys(dict).sort();
  const objs = [dict];
  const refs = new Map();
  const ref = (v) => {
    const tag = Buffer.isBuffer(v) ? "d" : typeof v === "object" ? v.t : typeof v === "boolean" ? "b" : "s";
    const raw = Buffer.isBuffer(v) ? v.toString("hex") : typeof v === "object" ? v.v : v;
    const k = `${tag}:${raw}`;
    if (refs.has(k)) return refs.get(k);
    refs.set(k, objs.length);
    objs.push(v);
    return objs.length - 1;
  };
  const keyRefs = keys.map((k) => ref(k));
  const valRefs = keys.map((k) => ref(dict[k]));

  const sizeOf = (n) => (n < 2 ** 8 ? 1 : n < 2 ** 16 ? 2 : n < 2 ** 32 ? 4 : 8);
  const putUint = (v, size) => {
    const b = Buffer.alloc(size);
    let x = BigInt(v);
    for (let i = size - 1; i >= 0; i--) {
      b[i] = Number(x & 0xffn);
      x >>= 8n;
    }
    return b;
  };
  const refSize = sizeOf(objs.length);
  const intObj = (v) => {
    if (v < 0) return Buffer.concat([Buffer.from([0x13]), putUint(BigInt.asUintN(64, BigInt(v)), 8)]);
    if (v < 2 ** 8) return Buffer.from([0x10, v]);
    if (v < 2 ** 16) return Buffer.concat([Buffer.from([0x11]), putUint(v, 2)]);
    if (v < 2 ** 32) return Buffer.concat([Buffer.from([0x12]), putUint(v, 4)]);
    return Buffer.concat([Buffer.from([0x13]), putUint(v, 8)]);
  };
  const sized = (marker, n) => (n < 15 ? Buffer.from([marker | n]) : Buffer.concat([Buffer.from([marker | 0xf]), intObj(n)]));

  const out = [Buffer.from("bplist00", "latin1")];
  const offsets = [];
  let pos = 8;
  for (const o of objs) {
    offsets.push(pos);
    let b;
    if (o === dict) {
      b = Buffer.concat([sized(0xd0, keys.length), ...keyRefs.map((r) => putUint(r, refSize)), ...valRefs.map((r) => putUint(r, refSize))]);
    } else if (typeof o === "boolean") b = Buffer.from([o ? 0x09 : 0x08]);
    else if (Buffer.isBuffer(o)) b = Buffer.concat([sized(0x40, o.length), o]);
    else if (typeof o === "string") {
      if (/^[\x00-\x7f]*$/.test(o)) b = Buffer.concat([sized(0x50, o.length), Buffer.from(o, "latin1")]);
      else {
        const u = utf16be(o);
        b = Buffer.concat([sized(0x60, u.length / 2), u]);
      }
    } else if (o.t === "i") b = intObj(o.v);
    else if (o.t === "f") {
      b = Buffer.alloc(9);
      b[0] = 0x23;
      b.writeDoubleBE(o.v, 1);
    } else throw new Error("binaryPlist: 不支持的类型");
    out.push(b);
    pos += b.length;
  }
  const tableOffset = pos;
  const offsetSize = sizeOf(tableOffset);
  out.push(...offsets.map((o) => putUint(o, offsetSize)));
  out.push(Buffer.from([0, 0, 0, 0, 0, 0, offsetSize, refSize]), putUint(objs.length, 8), putUint(0, 8), putUint(tableOffset, 8));
  return Buffer.concat(out);
}

// ---- DMG 窗口版式 ---------------------------------------------------------------------------------------------
/**
 * 版式沿用 mygo（窗口 660×400，图标 128，app 在左 Applications 在右），
 * bg 缺省时与 mygo 的默认输出逐字节一致；给了 bg 就换成图片背景。
 * @param {{window:{width:number,height:number}, "icon-size":number, app:{x:number,y:number}, applications:{x:number,y:number}}} dmg
 * @param {string} appName 例如 "云枢.app"
 * @param {{alias:Buffer, bookmark?:Buffer}|null} bg
 */
export function dmgRecords(dmg, appName, bg = null) {
  const bwsp = {
    ShowStatusBar: false,
    WindowBounds: `{{200, 400}, {${dmg.window.width}, ${dmg.window.height}}}`,
    ContainerShowSidebar: false,
    PreviewPaneVisibility: false,
    SidebarWidth: I(180),
    ShowTabView: false,
    ShowToolbar: false,
    ShowPathbar: false,
    ShowSidebar: false,
  };
  const icvp = {
    viewOptionsVersion: I(1),
    backgroundType: I(bg ? 2 : 0),
    backgroundColorRed: F(1),
    backgroundColorGreen: F(1),
    backgroundColorBlue: F(1),
    gridOffsetX: F(0),
    gridOffsetY: F(0),
    gridSpacing: F(100),
    arrangeBy: "none",
    showIconPreview: false,
    showItemInfo: false,
    labelOnBottom: true,
    textSize: F(16),
    iconSize: F(dmg["icon-size"]),
    scrollPositionX: F(0),
    scrollPositionY: F(0),
  };
  if (bg) icvp.backgroundImageAlias = bg.alias;
  const records = [
    long(".", "vSrn", 1),
    blob(".", "bwsp", binaryPlist(bwsp)),
    blob(".", "icvp", binaryPlist(icvp)),
    type(".", "icvl", "icnv"),
    iconLocation(appName, dmg.app.x, dmg.app.y),
    iconLocation("Applications", dmg.applications.x, dmg.applications.y),
  ];
  if (bg?.bookmark) records.push(blob(".", "pBBk", bg.bookmark));
  return records;
}

// ---- 读取（校验用）：解析本写入器产出的单页 .DS_Store 与其中的二进制 plist ----------------------------------------
export function parseDSStore(buf) {
  if (buf.toString("latin1", 4, 8) !== "Bud1") throw new Error("不是 .DS_Store（缺 Bud1 魔数）");
  const mem = buf.subarray(4);
  const nodeBlock = mem.readUInt32BE(0x20 + 0); // DSDB 头里的根节点块号
  const addr = mem.readUInt32BE(0x800 + 8 + 4 * nodeBlock);
  const nodeOff = addr & ~0x1f;
  let p = nodeOff;
  if (mem.readUInt32BE(p) !== 0) throw new Error("只支持单页叶子节点");
  const count = mem.readUInt32BE(p + 4);
  p += 8;
  const records = [];
  for (let i = 0; i < count; i++) {
    const units = mem.readUInt32BE(p);
    const nameBuf = Buffer.from(mem.subarray(p + 4, p + 4 + 2 * units));
    nameBuf.swap16();
    const name = nameBuf.toString("utf16le");
    p += 4 + 2 * units;
    const code = mem.toString("latin1", p, p + 4);
    const kind = mem.toString("latin1", p + 4, p + 8);
    p += 8;
    let value;
    if (kind === "blob") {
      const len = mem.readUInt32BE(p);
      value = Buffer.from(mem.subarray(p + 4, p + 4 + len));
      p += 4 + len;
    } else {
      value = Buffer.from(mem.subarray(p, p + 4));
      p += 4;
    }
    records.push({ name, code, kind, value });
  }
  return records;
}

export function parseBinaryPlist(buf) {
  if (buf.toString("latin1", 0, 8) !== "bplist00") throw new Error("不是 bplist00");
  const t = buf.subarray(buf.length - 32);
  const offsetSize = t[6];
  const refSize = t[7];
  const numObjects = Number(t.readBigUInt64BE(8));
  const top = Number(t.readBigUInt64BE(16));
  const tableOffset = Number(t.readBigUInt64BE(24));
  const readUint = (o, n) => Number(BigInt("0x" + buf.subarray(o, o + n).toString("hex")));
  const offsets = Array.from({ length: numObjects }, (_, i) => readUint(tableOffset + i * offsetSize, offsetSize));
  const lenOf = (o, low) => {
    if (low !== 0xf) return { len: low, off: o + 1 };
    const sz = 1 << (buf[o + 1] & 0xf);
    return { len: readUint(o + 2, sz), off: o + 2 + sz };
  };
  const obj = (i) => {
    const o = offsets[i];
    const m = buf[o];
    const hi = m & 0xf0;
    const low = m & 0x0f;
    if (m === 0x08) return false;
    if (m === 0x09) return true;
    if (hi === 0x10) return readUint(o + 1, 1 << low);
    if (hi === 0x20) return low === 3 ? buf.readDoubleBE(o + 1) : buf.readFloatBE(o + 1);
    if (hi === 0x40) {
      const { len, off } = lenOf(o, low);
      return Buffer.from(buf.subarray(off, off + len));
    }
    if (hi === 0x50) {
      const { len, off } = lenOf(o, low);
      return buf.toString("latin1", off, off + len);
    }
    if (hi === 0x60) {
      const { len, off } = lenOf(o, low);
      const b = Buffer.from(buf.subarray(off, off + 2 * len));
      b.swap16();
      return b.toString("utf16le");
    }
    if (hi === 0xd0) {
      const { len, off } = lenOf(o, low);
      const out = {};
      for (let k = 0; k < len; k++) out[obj(readUint(off + k * refSize, refSize))] = obj(readUint(off + (len + k) * refSize, refSize));
      return out;
    }
    throw new Error(`bplist 不支持的对象 0x${m.toString(16)}`);
  };
  return obj(top);
}
