/**
 * Pure-TypeScript RFC 9106 Argon2id + RFC 7693 BLAKE2b (zero external dependencies).
 *
 * Mirrors `internal/kdf/argon2id.go` byte-for-byte using flat `Uint32Array` 64-bit
 * word pairs `[lo, hi]` so 64 MiB derivations avoid `BigInt` allocation overhead and
 * work identically in browser Web Workers and Bun/Node runtimes.
 */

const ARGON2_VERSION = 0x13;
const ARGON2_MODE_ID = 2;
const ARGON2_SYNC_PTS = 4;
const ARGON2_BLOCK_LEN = 1024;
const ARGON2_BLOCK_U32S = 256; // 128 uint64 words = 256 uint32 halves [lo, hi]

/** Options for RFC 9106 Argon2id key derivation. */
export interface Argon2idOptions {
  /** Number of passes (t >= 1). */
  timeCost: number;
  /** Memory size in KiB (m >= 8 * parallelism). */
  memoryKiB: number;
  /** Degree of parallelism / lanes (1 <= p <= 255). */
  parallelism: number;
  /** Desired output length in bytes (keyLen >= 1). */
  keyLen: number;
  /** Optional secret value K (RFC 9106 §3.1). */
  secret?: Uint8Array;
  /** Optional associated data X (RFC 9106 §3.1). */
  aad?: Uint8Array;
}

/** Overwrites sensitive byte buffers in place. */
export function zeroBytes(buf: Uint8Array | Uint32Array): void {
  buf.fill(0);
}

// ---- Pure-TypeScript RFC 7693 BLAKE2b (unkeyed, digest length 1..64 bytes) ----

// 8 x 64-bit IV words stored as little-endian uint32 pairs [lo, hi].
const BLAKE2B_IV = new Uint32Array([
  0xf3bcc908, 0x6a09e667,
  0x84caa73b, 0xbb67ae85,
  0xfe94f82b, 0x3c6ef372,
  0x5f1d36f1, 0xa54ff53a,
  0xade682d1, 0x510e527f,
  0x2b3e6c1f, 0x9b05688c,
  0xfb41bd6b, 0x1f83d9ab,
  0x137e2179, 0x5be0cd19,
]);

const BLAKE2B_SIGMA = new Uint8Array([
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
  14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3,
  11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4,
  7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8,
  9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13,
  2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9,
  12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11,
  13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10,
  6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5,
  10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0,
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
  14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3,
]);

function blake2bMix(
  v: Uint32Array,
  m: Uint32Array,
  a: number,
  b: number,
  c: number,
  d: number,
  x: number,
  y: number,
): void {
  const ai = a << 1;
  const bi = b << 1;
  const ci = c << 1;
  const di = d << 1;
  const xi = x << 1;
  const yi = y << 1;

  let aLo = v[ai]!;
  let aHi = v[ai + 1]!;
  let bLo = v[bi]!;
  let bHi = v[bi + 1]!;
  let cLo = v[ci]!;
  let cHi = v[ci + 1]!;
  let dLo = v[di]!;
  let dHi = v[di + 1]!;

  // v[a] = v[a] + v[b] + m[x]
  let lo = (aLo + bLo) >>> 0;
  let hi = (aHi + bHi + (lo < aLo ? 1 : 0)) >>> 0;
  let lo2 = (lo + m[xi]!) >>> 0;
  aHi = (hi + m[xi + 1]! + (lo2 < lo ? 1 : 0)) >>> 0;
  aLo = lo2;

  // v[d] = rotr64(v[d] ^ v[a], 32)
  let xLo = (dLo ^ aLo) >>> 0;
  let xHi = (dHi ^ aHi) >>> 0;
  dLo = xHi;
  dHi = xLo;

  // v[c] = v[c] + v[d]
  lo = (cLo + dLo) >>> 0;
  cHi = (cHi + dHi + (lo < cLo ? 1 : 0)) >>> 0;
  cLo = lo;

  // v[b] = rotr64(v[b] ^ v[c], 24)
  xLo = (bLo ^ cLo) >>> 0;
  xHi = (bHi ^ cHi) >>> 0;
  bLo = ((xLo >>> 24) | (xHi << 8)) >>> 0;
  bHi = ((xHi >>> 24) | (xLo << 8)) >>> 0;

  // v[a] = v[a] + v[b] + m[y]
  lo = (aLo + bLo) >>> 0;
  hi = (aHi + bHi + (lo < aLo ? 1 : 0)) >>> 0;
  lo2 = (lo + m[yi]!) >>> 0;
  aHi = (hi + m[yi + 1]! + (lo2 < lo ? 1 : 0)) >>> 0;
  aLo = lo2;

  // v[d] = rotr64(v[d] ^ v[a], 16)
  xLo = (dLo ^ aLo) >>> 0;
  xHi = (dHi ^ aHi) >>> 0;
  dLo = ((xLo >>> 16) | (xHi << 16)) >>> 0;
  dHi = ((xHi >>> 16) | (xLo << 16)) >>> 0;

  // v[c] = v[c] + v[d]
  lo = (cLo + dLo) >>> 0;
  cHi = (cHi + dHi + (lo < cLo ? 1 : 0)) >>> 0;
  cLo = lo;

  // v[b] = rotr64(v[b] ^ v[c], 63) == rotl64(..., 1)
  xLo = (bLo ^ cLo) >>> 0;
  xHi = (bHi ^ cHi) >>> 0;
  bLo = ((xLo << 1) | (xHi >>> 31)) >>> 0;
  bHi = ((xHi << 1) | (xLo >>> 31)) >>> 0;

  v[ai] = aLo;
  v[ai + 1] = aHi;
  v[bi] = bLo;
  v[bi + 1] = bHi;
  v[ci] = cLo;
  v[ci + 1] = cHi;
  v[di] = dLo;
  v[di + 1] = dHi;
}

class Blake2bState {
  private readonly h = new Uint32Array(16);
  private readonly m = new Uint32Array(32);
  private readonly v = new Uint32Array(32);
  private readonly buf = new Uint8Array(128);
  private readonly digest = new Uint8Array(64);
  private t0Lo = 0;
  private t0Hi = 0;
  private t1Lo = 0;
  private t1Hi = 0;
  private bufLen = 0;
  private size = 64;

  init(outLen: number): void {
    if (!Number.isInteger(outLen) || outLen < 1 || outLen > 64) {
      throw new RangeError(`blake2b: outLen must be 1..64, got ${outLen}`);
    }
    this.h.set(BLAKE2B_IV);
    this.h[0] = (this.h[0]! ^ 0x01010000 ^ outLen) >>> 0;
    this.t0Lo = 0;
    this.t0Hi = 0;
    this.t1Lo = 0;
    this.t1Hi = 0;
    this.bufLen = 0;
    this.size = outLen;
  }

  write(data: Uint8Array): void {
    let offset = 0;
    const len = data.length;
    while (offset < len) {
      if (this.bufLen === 128) {
        this.addCounter(128);
        this.compress(false);
        this.bufLen = 0;
      }
      const take = Math.min(128 - this.bufLen, len - offset);
      this.buf.set(data.subarray(offset, offset + take), this.bufLen);
      this.bufLen += take;
      offset += take;
    }
  }

  sum(out: Uint8Array, outOffset = 0): void {
    this.addCounter(this.bufLen);
    this.buf.fill(0, this.bufLen, 128);
    this.compress(true);

    const h = this.h;
    const d = this.digest;
    for (let i = 0; i < 16; i++) {
      const w = h[i]!;
      const o = i << 2;
      d[o] = w & 0xff;
      d[o + 1] = (w >>> 8) & 0xff;
      d[o + 2] = (w >>> 16) & 0xff;
      d[o + 3] = (w >>> 24) & 0xff;
    }
    out.set(d.subarray(0, this.size), outOffset);
  }

  zero(): void {
    this.h.fill(0);
    this.m.fill(0);
    this.v.fill(0);
    this.buf.fill(0);
    this.digest.fill(0);
  }

  private addCounter(n: number): void {
    const nextLo = (this.t0Lo + n) >>> 0;
    if (nextLo < this.t0Lo) {
      const nextHi = (this.t0Hi + 1) >>> 0;
      this.t0Hi = nextHi;
      if (nextHi === 0) {
        const nextT1Lo = (this.t1Lo + 1) >>> 0;
        this.t1Lo = nextT1Lo;
        if (nextT1Lo === 0) {
          this.t1Hi = (this.t1Hi + 1) >>> 0;
        }
      }
    }
    this.t0Lo = nextLo;
  }

  private compress(final: boolean): void {
    const buf = this.buf;
    const m = this.m;
    const v = this.v;
    const h = this.h;

    for (let i = 0; i < 32; i++) {
      const o = i << 2;
      m[i] = (buf[o]! | (buf[o + 1]! << 8) | (buf[o + 2]! << 16) | (buf[o + 3]! << 24)) >>> 0;
    }

    v.set(h, 0);
    v.set(BLAKE2B_IV, 16);
    v[24] = (v[24]! ^ this.t0Lo) >>> 0;
    v[25] = (v[25]! ^ this.t0Hi) >>> 0;
    v[26] = (v[26]! ^ this.t1Lo) >>> 0;
    v[27] = (v[27]! ^ this.t1Hi) >>> 0;
    if (final) {
      v[28] = ~v[28]! >>> 0;
      v[29] = ~v[29]! >>> 0;
    }

    for (let r = 0; r < 12; r++) {
      const s = r << 4;
      blake2bMix(v, m, 0, 4, 8, 12, BLAKE2B_SIGMA[s]!, BLAKE2B_SIGMA[s + 1]!);
      blake2bMix(v, m, 1, 5, 9, 13, BLAKE2B_SIGMA[s + 2]!, BLAKE2B_SIGMA[s + 3]!);
      blake2bMix(v, m, 2, 6, 10, 14, BLAKE2B_SIGMA[s + 4]!, BLAKE2B_SIGMA[s + 5]!);
      blake2bMix(v, m, 3, 7, 11, 15, BLAKE2B_SIGMA[s + 6]!, BLAKE2B_SIGMA[s + 7]!);

      blake2bMix(v, m, 0, 5, 10, 15, BLAKE2B_SIGMA[s + 8]!, BLAKE2B_SIGMA[s + 9]!);
      blake2bMix(v, m, 1, 6, 11, 12, BLAKE2B_SIGMA[s + 10]!, BLAKE2B_SIGMA[s + 11]!);
      blake2bMix(v, m, 2, 7, 8, 13, BLAKE2B_SIGMA[s + 12]!, BLAKE2B_SIGMA[s + 13]!);
      blake2bMix(v, m, 3, 4, 9, 14, BLAKE2B_SIGMA[s + 14]!, BLAKE2B_SIGMA[s + 15]!);
    }

    for (let i = 0; i < 16; i++) {
      h[i] = (h[i]! ^ v[i]! ^ v[i + 16]!) >>> 0;
    }
  }
}

/** Computes unkeyed RFC 7693 BLAKE2b digest (1..64 bytes). */
export function blake2b(input: Uint8Array, outLen = 64): Uint8Array {
  const st = new Blake2bState();
  const out = new Uint8Array(outLen);
  try {
    st.init(outLen);
    st.write(input);
    st.sum(out);
    return out;
  } finally {
    st.zero();
  }
}

function writeU32LE(dst: Uint8Array, offset: number, value: number): void {
  dst[offset] = value & 0xff;
  dst[offset + 1] = (value >>> 8) & 0xff;
  dst[offset + 2] = (value >>> 16) & 0xff;
  dst[offset + 3] = (value >>> 24) & 0xff;
}

/** Computes Argon2's H'(out.length, input) variable-length BLAKE2b hash. */
function blake2bVariableHash(st: Blake2bState, out: Uint8Array, input: Uint8Array): void {
  const lenBuf = new Uint8Array(4);
  writeU32LE(lenBuf, 0, out.length);

  if (out.length <= 64) {
    st.init(out.length);
    st.write(lenBuf);
    st.write(input);
    st.sum(out);
    return;
  }

  const v = new Uint8Array(64);
  st.init(64);
  st.write(lenBuf);
  st.write(input);
  st.sum(v);

  out.set(v.subarray(0, 32), 0);
  let pos = 32;

  while (out.length - pos > 64) {
    st.init(64);
    st.write(v);
    st.sum(v);
    out.set(v.subarray(0, 32), pos);
    pos += 32;
  }

  st.init(out.length - pos);
  st.write(v);
  st.sum(out, pos);
  v.fill(0);
}

// ---- RFC 9106 Argon2id Core ----

function mul32Hi(x: number, y: number): number {
  const a0 = x & 0xffff;
  const a1 = x >>> 16;
  const b0 = y & 0xffff;
  const b1 = y >>> 16;
  const p00 = a0 * b0;
  const p01 = a0 * b1;
  const p10 = a1 * b0;
  const p11 = a1 * b1;
  const mid = (p00 >>> 16) + (p01 & 0xffff) + (p10 & 0xffff);
  return (p11 + (p01 >>> 16) + (p10 >>> 16) + (mid >>> 16)) >>> 0;
}

function blamkaG(z: Uint32Array, a: number, b: number, c: number, d: number): void {
  const ai = a << 1;
  const bi = b << 1;
  const ci = c << 1;
  const di = d << 1;

  let aLo = z[ai]!;
  let aHi = z[ai + 1]!;
  let bLo = z[bi]!;
  let bHi = z[bi + 1]!;
  let cLo = z[ci]!;
  let cHi = z[ci + 1]!;
  let dLo = z[di]!;
  let dHi = z[di + 1]!;

  // Step 1: a = a + b + 2 * uint32(a) * uint32(b); d = rotr(d ^ a, 32)
  {
    const x0 = aLo & 0xffff;
    const x1 = aLo >>> 16;
    const y0 = bLo & 0xffff;
    const y1 = bLo >>> 16;
    const p00 = x0 * y0;
    const p01 = x0 * y1;
    const p10 = x1 * y0;
    const p11 = x1 * y1;
    const mid = (p00 >>> 16) + (p01 & 0xffff) + (p10 & 0xffff);
    const pLo = ((p00 & 0xffff) | (mid << 16)) >>> 0;
    const pHi = (p11 + (p01 >>> 16) + (p10 >>> 16) + (mid >>> 16)) >>> 0;
    const mLo = (pLo << 1) >>> 0;
    const mHi = ((pHi << 1) | (pLo >>> 31)) >>> 0;

    const sLo = (aLo + bLo) >>> 0;
    const sHi = (aHi + bHi + (sLo < aLo ? 1 : 0)) >>> 0;
    aLo = (sLo + mLo) >>> 0;
    aHi = (sHi + mHi + (aLo < sLo ? 1 : 0)) >>> 0;

    const tLo = (dLo ^ aLo) >>> 0;
    const tHi = (dHi ^ aHi) >>> 0;
    dLo = tHi;
    dHi = tLo;
  }

  // Step 2: c = c + d + 2 * uint32(c) * uint32(d); b = rotr(b ^ c, 24)
  {
    const x0 = cLo & 0xffff;
    const x1 = cLo >>> 16;
    const y0 = dLo & 0xffff;
    const y1 = dLo >>> 16;
    const p00 = x0 * y0;
    const p01 = x0 * y1;
    const p10 = x1 * y0;
    const p11 = x1 * y1;
    const mid = (p00 >>> 16) + (p01 & 0xffff) + (p10 & 0xffff);
    const pLo = ((p00 & 0xffff) | (mid << 16)) >>> 0;
    const pHi = (p11 + (p01 >>> 16) + (p10 >>> 16) + (mid >>> 16)) >>> 0;
    const mLo = (pLo << 1) >>> 0;
    const mHi = ((pHi << 1) | (pLo >>> 31)) >>> 0;

    const sLo = (cLo + dLo) >>> 0;
    const sHi = (cHi + dHi + (sLo < cLo ? 1 : 0)) >>> 0;
    cLo = (sLo + mLo) >>> 0;
    cHi = (sHi + mHi + (cLo < sLo ? 1 : 0)) >>> 0;

    const tLo = (bLo ^ cLo) >>> 0;
    const tHi = (bHi ^ cHi) >>> 0;
    bLo = ((tLo >>> 24) | (tHi << 8)) >>> 0;
    bHi = ((tHi >>> 24) | (tLo << 8)) >>> 0;
  }

  // Step 3: a = a + b + 2 * uint32(a) * uint32(b); d = rotr(d ^ a, 16)
  {
    const x0 = aLo & 0xffff;
    const x1 = aLo >>> 16;
    const y0 = bLo & 0xffff;
    const y1 = bLo >>> 16;
    const p00 = x0 * y0;
    const p01 = x0 * y1;
    const p10 = x1 * y0;
    const p11 = x1 * y1;
    const mid = (p00 >>> 16) + (p01 & 0xffff) + (p10 & 0xffff);
    const pLo = ((p00 & 0xffff) | (mid << 16)) >>> 0;
    const pHi = (p11 + (p01 >>> 16) + (p10 >>> 16) + (mid >>> 16)) >>> 0;
    const mLo = (pLo << 1) >>> 0;
    const mHi = ((pHi << 1) | (pLo >>> 31)) >>> 0;

    const sLo = (aLo + bLo) >>> 0;
    const sHi = (aHi + bHi + (sLo < aLo ? 1 : 0)) >>> 0;
    aLo = (sLo + mLo) >>> 0;
    aHi = (sHi + mHi + (aLo < sLo ? 1 : 0)) >>> 0;

    const tLo = (dLo ^ aLo) >>> 0;
    const tHi = (dHi ^ aHi) >>> 0;
    dLo = ((tLo >>> 16) | (tHi << 16)) >>> 0;
    dHi = ((tHi >>> 16) | (tLo << 16)) >>> 0;
  }

  // Step 4: c = c + d + 2 * uint32(c) * uint32(d); b = rotr(b ^ c, 63)
  {
    const x0 = cLo & 0xffff;
    const x1 = cLo >>> 16;
    const y0 = dLo & 0xffff;
    const y1 = dLo >>> 16;
    const p00 = x0 * y0;
    const p01 = x0 * y1;
    const p10 = x1 * y0;
    const p11 = x1 * y1;
    const mid = (p00 >>> 16) + (p01 & 0xffff) + (p10 & 0xffff);
    const pLo = ((p00 & 0xffff) | (mid << 16)) >>> 0;
    const pHi = (p11 + (p01 >>> 16) + (p10 >>> 16) + (mid >>> 16)) >>> 0;
    const mLo = (pLo << 1) >>> 0;
    const mHi = ((pHi << 1) | (pLo >>> 31)) >>> 0;

    const sLo = (cLo + dLo) >>> 0;
    const sHi = (cHi + dHi + (sLo < cLo ? 1 : 0)) >>> 0;
    cLo = (sLo + mLo) >>> 0;
    cHi = (sHi + mHi + (cLo < sLo ? 1 : 0)) >>> 0;

    const tLo = (bLo ^ cLo) >>> 0;
    const tHi = (bHi ^ cHi) >>> 0;
    bLo = ((tLo << 1) | (tHi >>> 31)) >>> 0;
    bHi = ((tHi << 1) | (tLo >>> 31)) >>> 0;
  }

  z[ai] = aLo;
  z[ai + 1] = aHi;
  z[bi] = bLo;
  z[bi + 1] = bHi;
  z[ci] = cLo;
  z[ci + 1] = cHi;
  z[di] = dLo;
  z[di + 1] = dHi;
}

function blamkaRound(
  z: Uint32Array,
  v0: number, v1: number, v2: number, v3: number,
  v4: number, v5: number, v6: number, v7: number,
  v8: number, v9: number, v10: number, v11: number,
  v12: number, v13: number, v14: number, v15: number,
): void {
  blamkaG(z, v0, v4, v8, v12);
  blamkaG(z, v1, v5, v9, v13);
  blamkaG(z, v2, v6, v10, v14);
  blamkaG(z, v3, v7, v11, v15);

  blamkaG(z, v0, v5, v10, v15);
  blamkaG(z, v1, v6, v11, v12);
  blamkaG(z, v2, v7, v8, v13);
  blamkaG(z, v3, v4, v9, v14);
}

function processBlock(
  out: Uint32Array,
  outOff: number,
  in1: Uint32Array,
  in1Off: number,
  in2: Uint32Array,
  in2Off: number,
  xor: boolean,
  scratchR: Uint32Array,
  scratchZ: Uint32Array,
): void {
  for (let i = 0; i < ARGON2_BLOCK_U32S; i++) {
    const val = (in1[in1Off + i]! ^ in2[in2Off + i]!) >>> 0;
    scratchR[i] = val;
    scratchZ[i] = val;
  }

  // Row-wise BLAKE2b permutation (8 groups of 16 uint64s).
  for (let i = 0; i < 128; i += 16) {
    blamkaRound(
      scratchZ,
      i, i + 1, i + 2, i + 3,
      i + 4, i + 5, i + 6, i + 7,
      i + 8, i + 9, i + 10, i + 11,
      i + 12, i + 13, i + 14, i + 15,
    );
  }

  // Column-wise BLAKE2b permutation (8 groups of 2-word columns).
  for (let i = 0; i < 16; i += 2) {
    blamkaRound(
      scratchZ,
      i, i + 1, i + 16, i + 17,
      i + 32, i + 33, i + 48, i + 49,
      i + 64, i + 65, i + 80, i + 81,
      i + 96, i + 97, i + 112, i + 113,
    );
  }

  if (xor) {
    for (let i = 0; i < ARGON2_BLOCK_U32S; i++) {
      out[outOff + i] = (out[outOff + i]! ^ scratchR[i]! ^ scratchZ[i]!) >>> 0;
    }
  } else {
    for (let i = 0; i < ARGON2_BLOCK_U32S; i++) {
      out[outOff + i] = (scratchR[i]! ^ scratchZ[i]!) >>> 0;
    }
  }
}

function decodeBlock(dst: Uint32Array, dstOff: number, src: Uint8Array): void {
  for (let i = 0; i < ARGON2_BLOCK_U32S; i++) {
    const o = i << 2;
    dst[dstOff + i] = (src[o]! | (src[o + 1]! << 8) | (src[o + 2]! << 16) | (src[o + 3]! << 24)) >>> 0;
  }
}

function encodeBlock(dst: Uint8Array, src: Uint32Array, srcOff: number): void {
  for (let i = 0; i < ARGON2_BLOCK_U32S; i++) {
    const w = src[srcOff + i]!;
    const o = i << 2;
    dst[o] = w & 0xff;
    dst[o + 1] = (w >>> 8) & 0xff;
    dst[o + 2] = (w >>> 16) & 0xff;
    dst[o + 3] = (w >>> 24) & 0xff;
  }
}

function argon2InitialHash(
  st: Blake2bState,
  password: Uint8Array,
  salt: Uint8Array,
  secret: Uint8Array | undefined,
  aad: Uint8Array | undefined,
  timeCost: number,
  memoryKiB: number,
  threads: number,
  keyLen: number,
): Uint8Array {
  st.init(64);
  const tmp = new Uint8Array(4);
  const writeU32 = (v: number) => {
    writeU32LE(tmp, 0, v);
    st.write(tmp);
  };
  const writeBytes = (data: Uint8Array | undefined) => {
    const len = data ? data.length : 0;
    writeU32(len);
    if (data && len > 0) {
      st.write(data);
    }
  };

  writeU32(threads);
  writeU32(keyLen);
  writeU32(memoryKiB);
  writeU32(timeCost);
  writeU32(ARGON2_VERSION);
  writeU32(ARGON2_MODE_ID);
  writeBytes(password);
  writeBytes(salt);
  writeBytes(secret);
  writeBytes(aad);

  const out = new Uint8Array(64);
  st.sum(out);
  return out;
}

function indexAlpha(
  pass: number,
  slice: number,
  index: number,
  segLen: number,
  laneLen: number,
  pseudoRandLo: number,
  sameLane: boolean,
): number {
  let refAreaSize: number;
  if (pass === 0) {
    if (slice === 0) {
      refAreaSize = index - 1;
    } else if (sameLane) {
      refAreaSize = slice * segLen + index - 1;
    } else {
      refAreaSize = slice * segLen;
      if (index === 0) {
        refAreaSize -= 1;
      }
    }
  } else {
    if (sameLane) {
      refAreaSize = laneLen - segLen + index - 1;
    } else {
      refAreaSize = laneLen - segLen;
      if (index === 0) {
        refAreaSize -= 1;
      }
    }
  }

  let relPos = mul32Hi(pseudoRandLo, pseudoRandLo);
  relPos = (refAreaSize - 1 - mul32Hi(refAreaSize, relPos)) >>> 0;

  const startPos = pass !== 0 && slice !== ARGON2_SYNC_PTS - 1 ? (slice + 1) * segLen : 0;
  return (startPos + relPos) % laneLen;
}

function fillSegment(
  mem: Uint32Array,
  pass: number,
  lane: number,
  slice: number,
  segLen: number,
  laneLen: number,
  totalBlocks: number,
  timeCost: number,
  lanes: number,
  zeroBlock: Uint32Array,
  inputBlock: Uint32Array,
  addrBlock: Uint32Array,
  scratchR: Uint32Array,
  scratchZ: Uint32Array,
): void {
  // Argon2id uses data-independent addressing (Argon2i) for the first half of pass 0,
  // and data-dependent addressing (Argon2d) for all subsequent slices and passes.
  const dataIndependent = pass === 0 && slice < ARGON2_SYNC_PTS / 2;

  if (dataIndependent) {
    inputBlock.fill(0);
    inputBlock[0] = pass >>> 0;
    inputBlock[2] = lane >>> 0;
    inputBlock[4] = slice >>> 0;
    inputBlock[6] = totalBlocks >>> 0;
    inputBlock[8] = timeCost >>> 0;
    inputBlock[10] = ARGON2_MODE_ID >>> 0;
  }

  let startIdx = 0;
  if (pass === 0 && slice === 0) {
    startIdx = 2;
    if (dataIndependent) {
      const nextLo = (inputBlock[12]! + 1) >>> 0;
      inputBlock[12] = nextLo;
      if (nextLo === 0) inputBlock[13] = (inputBlock[13]! + 1) >>> 0;
      processBlock(addrBlock, 0, zeroBlock, 0, inputBlock, 0, false, scratchR, scratchZ);
      processBlock(addrBlock, 0, zeroBlock, 0, addrBlock, 0, false, scratchR, scratchZ);
    }
  }

  const laneOffset = lane * laneLen;
  let currIdx = slice * segLen + startIdx;
  let prevIdx = currIdx === 0 ? laneLen - 1 : currIdx - 1;

  for (let i = startIdx; i < segLen; i++) {
    let pseudoRandLo: number;
    let pseudoRandHi: number;

    if (dataIndependent) {
      const addrSlot = i & 127;
      if (addrSlot === 0) {
        const nextLo = (inputBlock[12]! + 1) >>> 0;
        inputBlock[12] = nextLo;
        if (nextLo === 0) inputBlock[13] = (inputBlock[13]! + 1) >>> 0;
        processBlock(addrBlock, 0, zeroBlock, 0, inputBlock, 0, false, scratchR, scratchZ);
        processBlock(addrBlock, 0, zeroBlock, 0, addrBlock, 0, false, scratchR, scratchZ);
      }
      const off = addrSlot << 1;
      pseudoRandLo = addrBlock[off]!;
      pseudoRandHi = addrBlock[off + 1]!;
    } else {
      const prevOff = (laneOffset + prevIdx) << 8;
      pseudoRandLo = mem[prevOff]!;
      pseudoRandHi = mem[prevOff + 1]!;
    }

    const refLane = pass === 0 && slice === 0 ? lane : pseudoRandHi % lanes;
    const refIdx = indexAlpha(pass, slice, i, segLen, laneLen, pseudoRandLo, refLane === lane);

    const dstOff = (laneOffset + currIdx) << 8;
    const prevOff = (laneOffset + prevIdx) << 8;
    const refOff = (refLane * laneLen + refIdx) << 8;

    processBlock(mem, dstOff, mem, prevOff, mem, refOff, pass > 0, scratchR, scratchZ);

    prevIdx = currIdx;
    currIdx += 1;
  }
}

/**
 * Derives a key using RFC 9106 Argon2id (with optional secret and associated data).
 * Matches `internal/kdf/argon2id.go:argon2idDerive` byte-for-byte.
 */
export function argon2idDerive(
  password: Uint8Array,
  salt: Uint8Array,
  options: Argon2idOptions,
): Uint8Array {
  const { timeCost, parallelism, keyLen, secret, aad } = options;
  if (!Number.isInteger(timeCost) || timeCost < 1) {
    throw new RangeError("argon2id: timeCost must be an integer >= 1");
  }
  if (!Number.isInteger(parallelism) || parallelism < 1 || parallelism > 255) {
    throw new RangeError("argon2id: parallelism must be an integer in 1..255");
  }
  if (!Number.isInteger(keyLen) || keyLen < 1) {
    throw new RangeError("argon2id: keyLen must be an integer >= 1");
  }
  if (!Number.isInteger(options.memoryKiB) || options.memoryKiB < 0) {
    throw new RangeError("argon2id: memoryKiB must be a non-negative integer");
  }

  const p = parallelism >>> 0;
  let memoryKiB = options.memoryKiB >>> 0;
  const minMemory = 2 * ARGON2_SYNC_PTS * p;
  if (memoryKiB < minMemory) {
    memoryKiB = minMemory;
  }

  const st = new Blake2bState();
  const h0 = argon2InitialHash(st, password, salt, secret, aad, timeCost, memoryKiB, p, keyLen);

  const segLen = Math.floor(memoryKiB / (p * ARGON2_SYNC_PTS));
  const laneLen = segLen * ARGON2_SYNC_PTS;
  const totalBlocks = laneLen * p;

  const mem = new Uint32Array(totalBlocks * ARGON2_BLOCK_U32S);
  const blockBuf = new Uint8Array(ARGON2_BLOCK_LEN);
  const h0Input = new Uint8Array(72);
  const zeroBlock = new Uint32Array(ARGON2_BLOCK_U32S);
  const inputBlock = new Uint32Array(ARGON2_BLOCK_U32S);
  const addrBlock = new Uint32Array(ARGON2_BLOCK_U32S);
  const scratchR = new Uint32Array(ARGON2_BLOCK_U32S);
  const scratchZ = new Uint32Array(ARGON2_BLOCK_U32S);
  const finalBlock = new Uint32Array(ARGON2_BLOCK_U32S);

  try {
    h0Input.set(h0, 0);

    for (let lane = 0; lane < p; lane++) {
      writeU32LE(h0Input, 64, 0);
      writeU32LE(h0Input, 68, lane);
      blake2bVariableHash(st, blockBuf, h0Input);
      decodeBlock(mem, (lane * laneLen) << 8, blockBuf);

      writeU32LE(h0Input, 64, 1);
      blake2bVariableHash(st, blockBuf, h0Input);
      decodeBlock(mem, (lane * laneLen + 1) << 8, blockBuf);
    }

    for (let pass = 0; pass < timeCost; pass++) {
      for (let slice = 0; slice < ARGON2_SYNC_PTS; slice++) {
        for (let lane = 0; lane < p; lane++) {
          fillSegment(
            mem,
            pass,
            lane,
            slice,
            segLen,
            laneLen,
            totalBlocks,
            timeCost,
            p,
            zeroBlock,
            inputBlock,
            addrBlock,
            scratchR,
            scratchZ,
          );
        }
      }
    }

    // Final block = XOR of the last block in each lane.
    const firstLastOff = (laneLen - 1) << 8;
    finalBlock.set(mem.subarray(firstLastOff, firstLastOff + ARGON2_BLOCK_U32S));
    for (let lane = 1; lane < p; lane++) {
      const lastOff = (lane * laneLen + laneLen - 1) << 8;
      for (let i = 0; i < ARGON2_BLOCK_U32S; i++) {
        finalBlock[i] = (finalBlock[i]! ^ mem[lastOff + i]!) >>> 0;
      }
    }

    encodeBlock(blockBuf, finalBlock, 0);
    const out = new Uint8Array(keyLen);
    blake2bVariableHash(st, out, blockBuf);
    return out;
  } finally {
    st.zero();
    mem.fill(0);
    blockBuf.fill(0);
    h0.fill(0);
    h0Input.fill(0);
    zeroBlock.fill(0);
    inputBlock.fill(0);
    addrBlock.fill(0);
    scratchR.fill(0);
    scratchZ.fill(0);
    finalBlock.fill(0);
  }
}

/**
 * Standard RFC 9106 Argon2id key derivation (without secret or AAD).
 * Matches `internal/kdf/argon2id.go:Argon2idKey` byte-for-byte.
 */
export function argon2idKey(
  password: Uint8Array,
  salt: Uint8Array,
  timeCost: number,
  memoryKiB: number,
  parallelism: number,
  keyLen: number,
): Uint8Array {
  return argon2idDerive(password, salt, { timeCost, memoryKiB, parallelism, keyLen });
}
