// 旧式 Alias Record（版本 2）构造器，供 .DS_Store 的 icvp.backgroundImageAlias 使用。
// 布局参照 mac_alias（dmgbuild 所用）。是否可被系统解析，由 style-dmg.mjs 调 CoreFoundation 的
// CFURLCreateBookmarkDataFromAliasRecord 再解析回路径来验证，不靠记忆。

const MAC_EPOCH_OFFSET = 2082844800; // 1904-01-01 到 1970-01-01 的秒数

/**
 * Alias 记录里的日期是 **本地时间** 的 1904 纪元秒数（沿用经典 Mac 的做法），不是 UTC。
 * 写成 UTC 会让系统把卷创建时间读偏一个时区，找不到卷。按该时刻的本地时区偏移补上。
 */
export const macDate = (unixSeconds) => {
  const t = Math.floor(unixSeconds);
  const localOffset = -new Date(t * 1000).getTimezoneOffset() * 60;
  return Math.max(0, t + localOffset + MAC_EPOCH_OFFSET);
};

const pascal = (s, size) => {
  const b = Buffer.alloc(size);
  const raw = Buffer.from(s, "utf8").subarray(0, size - 1);
  b[0] = raw.length;
  raw.copy(b, 1);
  return b;
};

const unicodeStr = (s) => {
  const u = Buffer.from(s, "utf16le");
  u.swap16();
  const head = Buffer.alloc(2);
  head.writeUInt16BE(u.length / 2);
  return Buffer.concat([head, u]);
};

/**
 * @param {object} f
 * @param {string} f.volumeName       卷名，如 "云枢"
 * @param {number} f.volumeDate       卷创建时间，Unix 秒
 * @param {"H+"|"BD"} f.fsSignature   HFS+ 为 "H+"，APFS 为 "BD"
 * @param {number} f.parentCnid       目标所在目录的 CNID（inode 号）
 * @param {number[]} f.dirIds         从父目录到根的 CNID 链（含根 2）
 * @param {string} f.parentName       父目录名，如 ".background"
 * @param {string} f.fileName         目标文件名
 * @param {number} f.fileCnid         目标文件的 CNID
 * @param {number} f.fileDate         目标文件创建时间，Unix 秒
 * @param {string} f.posixPath        相对卷根的路径，如 "/.background/background.tiff"
 * @param {string} f.mountPoint       卷挂载点，如 "/Volumes/云枢"
 */
export function buildAlias(f) {
  const head = Buffer.alloc(150);
  let o = 0;
  head.writeUInt32BE(0, o); o += 4; // appinfo
  o += 2; // 总长度，最后回填
  head.writeInt16BE(2, o); o += 2; // 版本
  head.writeInt16BE(0, o); o += 2; // 类型：文件
  pascal(f.volumeName, 28).copy(head, o); o += 28;
  head.writeUInt32BE(macDate(f.volumeDate), o); o += 4;
  head.write(f.fsSignature, o, "latin1"); o += 2;
  head.writeInt16BE(0, o); o += 2; // 磁盘类型：固定盘
  head.writeUInt32BE(f.parentCnid, o); o += 4;
  pascal(f.fileName, 64).copy(head, o); o += 64;
  head.writeUInt32BE(f.fileCnid, o); o += 4;
  head.writeUInt32BE(macDate(f.fileDate), o); o += 4;
  o += 8; // 文件类型 / 创建者：全 0
  head.writeInt16BE(-1, o); o += 2; // nlvlFrom
  head.writeInt16BE(-1, o); o += 2; // nlvlTo
  o += 4; // 卷属性
  head.write(f.fsSignature, o, "latin1"); o += 2; // 文件系统 id
  o += 10; // 保留
  if (o !== 150) throw new Error(`alias 头长度应为 150，实际 ${o}`);

  const extras = [];
  const tag = (id, data) => {
    const h = Buffer.alloc(4);
    h.writeInt16BE(id, 0);
    h.writeInt16BE(data.length, 2);
    extras.push(h, data, ...(data.length % 2 ? [Buffer.alloc(1)] : []));
  };
  tag(0, Buffer.from(f.parentName, "utf8"));
  const ids = Buffer.alloc(4 * f.dirIds.length);
  f.dirIds.forEach((id, i) => ids.writeUInt32BE(id, 4 * i));
  tag(1, ids);
  tag(2, Buffer.from(`${f.volumeName}:${f.parentName}:${f.fileName}`, "utf8"));
  tag(14, unicodeStr(f.fileName));
  tag(15, unicodeStr(f.volumeName));
  tag(18, Buffer.from(f.posixPath, "utf8"));
  tag(19, Buffer.from(f.mountPoint, "utf8"));
  const end = Buffer.alloc(4);
  end.writeInt16BE(-1, 0);
  const out = Buffer.concat([head, ...extras, end]);
  out.writeUInt16BE(out.length, 4);
  return out;
}
