/**
 * Yunshu Remote Auth v3 & Remote Agent / Approval / Routines / Sentinel / GuestPass API Client.
 *
 * Security invariants:
 * - Zero-plaintext password login: derives Argon2id (in Web Worker) -> HKDF-SHA256
 *   ("yunshu-vault-auth-v2") -> HMAC-SHA256("yunshu-pair-v3|" + hubId + "|" + nonce)
 *   entirely inside the browser, zeroing all intermediate key material.
 * - Matches `internal/kdf/argon2id.go` and `internal/synchub/crypto.go` byte-for-byte.
 * - Attaches `X-Yunshu-CSRF: 1` on all mutating HTTP requests and never persists
 *   plaintext tokens to localStorage/sessionStorage.
 */

import { zeroBytes } from "./argon2id";
import { deriveArgon2idInWorker, type Argon2idWorkerExecOptions } from "./argon2id.worker";

export { zeroBytes };

// ---- Canonical Crypto & Protocol Constants ----

export const HKDF_INFO_VAULT_AUTH = "yunshu-vault-auth-v2";
export const HKDF_INFO_E2EE_KEK = "yunshu-e2ee-kek-v2";
export const PAIR_V3_HMAC_PREFIX = "yunshu-pair-v3|";
export const CSRF_HEADER_NAME = "X-Yunshu-CSRF";
export const POLL_SECRET_HEADER_NAME = "X-Yunshu-Poll-Secret";

export interface KDFParams {
  memory_kib: number;
  iterations: number;
  parallelism: number;
  key_len: number;
}

export const DEFAULT_KDF_PARAMS: Readonly<KDFParams> = {
  memory_kib: 65536,
  iterations: 3,
  parallelism: 4,
  key_len: 32,
};

export type PrincipalKind = "device_session" | "agent_key" | "ingress_token" | "guest_pass";
export type NetworkZone = "loopback" | "lan" | "tailscale" | "public";
export type AuthMethod = "proof" | "device_approve" | "passkey" | "legacy";

export interface RemoteClientOptions {
  /** Base URL of the Yunshu Hub (e.g. "https://hub.example.com" or "" for same-origin). */
  baseUrl?: string;
  /** Optional Bearer token (omit when authenticating via HttpOnly session cookie). */
  accessToken?: string | null;
  /** Injectable fetch implementation for deterministic unit tests. */
  fetchImpl?: typeof fetch;
  /** Request timeout in milliseconds (default 15_000). */
  timeoutMs?: number;
  /** Optional AbortSignal for request cancellation. */
  signal?: AbortSignal;
  /** Fetch credentials mode (default "include" for HttpOnly cookie sessions). */
  credentials?: RequestCredentials;
}

// ---- Error Model & Server Envelope Mapping ----

export interface RawServerErrorEnvelope {
  code?: string;
  error?:
    | string
    | {
        code?: string;
        message?: string;
        retryable?: boolean;
      };
  message?: string;
  retryable?: boolean;
  locked_until?: string;
  retry_after_seconds?: number;
  approval_id?: string;
  expires_at?: string;
  poll_url?: string;
  details?: Record<string, unknown>;
}

export class RemoteAuthError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryable: boolean;
  readonly isNetworkError: boolean;
  readonly rawMessage?: string;
  readonly lockedUntil?: string;
  readonly retryAfterSeconds?: number;
  readonly approvalId?: string;
  readonly expiresAt?: string;
  readonly pollUrl?: string;
  readonly details?: Record<string, unknown>;

  constructor(opts: {
    code: string;
    message: string;
    status?: number;
    retryable?: boolean;
    isNetworkError?: boolean;
    rawMessage?: string;
    lockedUntil?: string;
    retryAfterSeconds?: number;
    approvalId?: string;
    expiresAt?: string;
    pollUrl?: string;
    details?: Record<string, unknown>;
  }) {
    super(opts.message);
    this.name = "RemoteAuthError";
    this.code = opts.code;
    this.status = opts.status ?? 0;
    this.retryable = opts.retryable ?? false;
    this.isNetworkError = opts.isNetworkError ?? false;
    this.rawMessage = opts.rawMessage;
    this.lockedUntil = opts.lockedUntil;
    this.retryAfterSeconds = opts.retryAfterSeconds;
    this.approvalId = opts.approvalId;
    this.expiresAt = opts.expiresAt;
    this.pollUrl = opts.pollUrl;
    this.details = opts.details;
  }
}

export function isRemoteAuthError(err: unknown): err is RemoteAuthError {
  return err instanceof RemoteAuthError;
}

export function parseServerErrorEnvelope(raw: unknown): {
  code?: string;
  rawMessage?: string;
  retryable?: boolean;
  lockedUntil?: string;
  retryAfterSeconds?: number;
  approvalId?: string;
  expiresAt?: string;
  pollUrl?: string;
  details?: Record<string, unknown>;
} {
  if (!raw || typeof raw !== "object") return {};
  const obj = raw as RawServerErrorEnvelope;
  let code = typeof obj.code === "string" && obj.code.trim() ? obj.code.trim() : undefined;
  let rawMessage = typeof obj.message === "string" ? obj.message : undefined;
  let retryable = typeof obj.retryable === "boolean" ? obj.retryable : undefined;

  if (typeof obj.error === "string") {
    rawMessage = rawMessage || obj.error;
  } else if (obj.error && typeof obj.error === "object") {
    if (!code && typeof obj.error.code === "string" && obj.error.code.trim()) {
      code = obj.error.code.trim();
    }
    if (!rawMessage && typeof obj.error.message === "string") {
      rawMessage = obj.error.message;
    }
    if (retryable === undefined && typeof obj.error.retryable === "boolean") {
      retryable = obj.error.retryable;
    }
  }

  return {
    code,
    rawMessage,
    retryable,
    lockedUntil: typeof obj.locked_until === "string" ? obj.locked_until : undefined,
    retryAfterSeconds:
      typeof obj.retry_after_seconds === "number" && Number.isFinite(obj.retry_after_seconds)
        ? obj.retry_after_seconds
        : undefined,
    approvalId: typeof obj.approval_id === "string" ? obj.approval_id : undefined,
    expiresAt: typeof obj.expires_at === "string" ? obj.expires_at : undefined,
    pollUrl: typeof obj.poll_url === "string" ? obj.poll_url : undefined,
    details: obj.details && typeof obj.details === "object" ? obj.details : undefined,
  };
}

function formatUnlockHint(iso: string | undefined, retryAfterSeconds?: number): string {
  if (iso) {
    const dt = new Date(iso);
    if (!Number.isNaN(dt.getTime())) {
      const hh = String(dt.getHours()).padStart(2, "0");
      const mm = String(dt.getMinutes()).padStart(2, "0");
      return `${hh}:${mm}`;
    }
  }
  if (retryAfterSeconds && retryAfterSeconds > 0) {
    if (retryAfterSeconds < 60) return `${retryAfterSeconds} 秒后`;
    const mins = Math.max(1, Math.ceil(retryAfterSeconds / 60));
    return `约 ${mins} 分钟后`;
  }
  return "稍后";
}

/**
 * Maps any Hub HTTP error status and JSON error envelope to a structured,
 * user-actionable `RemoteAuthError` (never exposing raw backend stack traces).
 */
export function mapRemoteAuthError(
  status: number,
  body: unknown,
  retryAfterHeader: string | null = null,
): RemoteAuthError {
  const parsed = parseServerErrorEnvelope(body);
  const code = parsed.code ?? `HTTP_${status}`;
  const headerSec = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) : Number.NaN;
  const retryAfterSeconds =
    Number.isFinite(headerSec) && headerSec > 0 ? headerSec : parsed.retryAfterSeconds;

  const base = {
    code,
    status,
    rawMessage: parsed.rawMessage,
    lockedUntil: parsed.lockedUntil,
    retryAfterSeconds,
    approvalId: parsed.approvalId,
    expiresAt: parsed.expiresAt,
    pollUrl: parsed.pollUrl,
    details: parsed.details,
  };

  switch (code) {
    case "YUNSHU_AUTH_LOCKED": {
      const hint = formatUnlockHint(parsed.lockedUntil, retryAfterSeconds);
      return new RemoteAuthError({
        ...base,
        retryable: true,
        message: `认证失败次数过多，当前来源已临时锁定，请于 ${hint}重试`,
      });
    }
    case "YUNSHU_AUTH_INVALID":
    case "YUNSHU_AUTH_INVALID_CREDENTIALS":
      return new RemoteAuthError({
        ...base,
        retryable: false,
        message: "凭据验证未通过，请核对口令、验证码或重新发起授权",
      });
    case "YUNSHU_AUTH_INVALID_TOKEN":
      return new RemoteAuthError({
        ...base,
        retryable: false,
        message: "当前会话已过期或已失效，请重新完成设备授权",
      });
    case "YUNSHU_DEVICE_REVOKED":
      return new RemoteAuthError({
        ...base,
        retryable: false,
        message: "该设备授权已被吊销，请重新发起配对并批准",
      });
    case "YUNSHU_PASSKEY_REQUIRED":
      return new RemoteAuthError({
        ...base,
        retryable: true,
        message: "此敏感操作需要完成 Passkey 生物识别或安全密钥二次确认",
      });
    case "YUNSHU_APPROVAL_PENDING":
      return new RemoteAuthError({
        ...base,
        retryable: true,
        message: "该高风险操作已进入异步审批队列，等待已信任设备落印批准",
      });
    case "YUNSHU_APPROVAL_REJECTED":
      return new RemoteAuthError({
        ...base,
        retryable: false,
        message: "审批请求已被已信任设备驳回，操作未执行",
      });
    case "YUNSHU_CONFIRMATION_REQUIRED":
      return new RemoteAuthError({
        ...base,
        retryable: false,
        message: "此操作为 C 级确认动作，必须由本机或已信任设备落印确认",
      });
    case "YUNSHU_QUOTA_EXCEEDED":
      return new RemoteAuthError({
        ...base,
        retryable: true,
        message: "已触发安全哨兵每日调用配额上限，请调整配额或次日重试",
      });
    case "YUNSHU_NETWORK_POLICY_DENIED":
      return new RemoteAuthError({
        ...base,
        retryable: false,
        message: "当前来源网段不在允许访问边界内，请求已被安全哨兵拦截",
      });
    case "YUNSHU_GUEST_EXPIRED":
      return new RemoteAuthError({
        ...base,
        retryable: false,
        message: "该限时访客通行证已过期、超次或被吊销，请联系账本主人重新签发",
      });
    case "YUNSHU_HOST_LEDGER_REQUIRED":
      return new RemoteAuthError({
        ...base,
        retryable: false,
        message: "当前中枢运行在纯盲同步模式，未挂载宿主账本，无法执行此远程能力",
      });
    case "YUNSHU_CSRF_REQUIRED":
      return new RemoteAuthError({
        ...base,
        retryable: false,
        message: "缺少安全校验请求头，请刷新页面后重试",
      });
    case "YUNSHU_WEB_DISABLED":
      return new RemoteAuthError({
        ...base,
        retryable: false,
        message: "当前中枢未开启 Web 接入模式，请在服务端启用后再试",
      });
    case "YUNSHU_RATE_LIMITED": {
      const wait = retryAfterSeconds ? `${retryAfterSeconds} 秒后` : "稍后";
      return new RemoteAuthError({
        ...base,
        retryable: true,
        message: `请求过于频繁，请 ${wait}重试`,
      });
    }
    case "YUNSHU_SCOPE_DENIED":
      return new RemoteAuthError({
        ...base,
        retryable: false,
        message: "当前凭据权限范围不足，无法访问该能力",
      });
    case "YUNSHU_PAYLOAD_TOO_LARGE":
      return new RemoteAuthError({
        ...base,
        retryable: false,
        message: "提交内容超出服务端大小限制，请精简后重试",
      });
    case "YUNSHU_STORAGE_UNAVAILABLE":
      return new RemoteAuthError({
        ...base,
        retryable: true,
        message: "中枢存储暂时不可用，请稍后重试",
      });
    case "YUNSHU_NOT_FOUND":
      return new RemoteAuthError({
        ...base,
        retryable: false,
        message: "目标记录不存在或已过期",
      });
    case "YUNSHU_CONFLICT":
      return new RemoteAuthError({
        ...base,
        retryable: false,
        message: "操作状态已变更或存在版本冲突，请刷新后重试",
      });
    case "YUNSHU_INVALID_ARGUMENT":
      return new RemoteAuthError({
        ...base,
        retryable: false,
        message: "提交的参数格式未通过校验，请检查输入项后重试",
      });
    default:
      return new RemoteAuthError({
        ...base,
        retryable: parsed.retryable ?? status >= 500,
        message:
          status >= 500
            ? "云枢中枢暂时出现内部异常，请稍后重试"
            : "请求未能完成，请核对中枢地址与授权状态后重试",
      });
  }
}

// ---- Encoding & Normalization Utilities ----

const textEncoder = new TextEncoder();

function toArrayBufferView(input: Uint8Array | ArrayBuffer): Uint8Array<ArrayBuffer> {
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input);
  }
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  return copy;
}

/** Encodes bytes to unpadded RFC 4648 §5 base64url (matches Go `base64.RawURLEncoding`). */
export function encodeBase64Url(input: Uint8Array | ArrayBuffer): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length === 0) return "";
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/** Decodes RFC 4648 §5 base64url (unpadded or padded) to `Uint8Array<ArrayBuffer>`. */
export function decodeBase64Url(encoded: string): Uint8Array<ArrayBuffer> {
  const clean = encoded.trim();
  if (!clean) return new Uint8Array(0);
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(clean) || clean.replace(/=+$/, "").length % 4 === 1) {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: "base64url 编码格式无效",
    });
  }
  const std = clean.replace(/-/g, "+").replace(/_/g, "/");
  const pad = std.length % 4 === 0 ? "" : "=".repeat(4 - (std.length % 4));
  let binary: string;
  try {
    binary = atob(std + pad);
  } catch {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: "base64url 解码失败",
    });
  }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/** Formats bytes as lowercase hexadecimal. */
export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

/** Parses lowercase/uppercase hexadecimal into `Uint8Array<ArrayBuffer>`. */
export function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const clean = hex.trim();
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: "十六进制字节串格式无效",
    });
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function sanitizeBaseUrl(raw?: string): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  return trimmed.replace(/\/+$/, "");
}

export function formatNetworkZoneLabel(zone: NetworkZone | string): string {
  switch (zone) {
    case "loopback":
      return "本机";
    case "lan":
      return "局域网";
    case "tailscale":
      return "Tailscale";
    case "public":
      return "公网";
    default:
      return "未知网段";
  }
}

export function formatUserCode(raw: string): string {
  const digits = raw.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
  if (digits.length === 6) {
    return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  }
  return raw.trim();
}

export function detectCurrentDevice(): { deviceName: string; platform: string } {
  const mygo = (globalThis as { mygo?: { platform?: string; preview?: boolean } }).mygo;
  const mygoPlatform = mygo?.platform ?? "";
  const isBrowserPreview = mygo?.preview === true;
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";

  let platform = "web";
  if (/iphone|ipad|ipod|ios/i.test(mygoPlatform) || /iPhone|iPad|iPod/i.test(ua)) {
    platform = mygo && !isBrowserPreview ? "ios" : "ios-pwa";
  } else if (/android/i.test(mygoPlatform) || /Android/i.test(ua)) {
    platform = mygo && !isBrowserPreview ? "android" : "android-pwa";
  } else if (/darwin|mac/i.test(mygoPlatform) || /Macintosh|Mac OS X/i.test(ua)) {
    platform = mygo && !isBrowserPreview ? "macos" : "web";
  } else if (/win/i.test(mygoPlatform) || /Windows/i.test(ua)) {
    platform = mygo && !isBrowserPreview ? "windows" : "web";
  } else if (/linux/i.test(mygoPlatform) || /Linux/i.test(ua)) {
    platform = mygo && !isBrowserPreview ? "linux" : "web";
  }

  let deviceName = "浏览器 · 云枢 Web";
  if (platform === "macos") deviceName = "MacBook · 云枢";
  else if (platform === "windows") deviceName = "Windows · 云枢";
  else if (platform === "linux") deviceName = "Linux · 云枢";
  else if (platform === "ios" || platform === "ios-pwa") deviceName = "iPhone / iPad · 云枢";
  else if (platform === "android" || platform === "android-pwa") deviceName = "Android · 云枢";
  else if (/Macintosh|Mac OS X/i.test(ua)) deviceName = "Mac（浏览器）· 云枢";
  else if (/Windows/i.test(ua)) deviceName = "Windows（浏览器）· 云枢";

  return { deviceName, platform };
}

// ---- Zero-Plaintext Password Derivation (Argon2id -> HKDF-SHA256 -> HMAC-SHA256) ----

export interface DeriveCryptoOptions extends Argon2idWorkerExecOptions {
  /** Injectable WebCrypto SubtleCrypto for test environments. */
  subtle?: SubtleCrypto;
}

export interface VaultAuthProofResult {
  /** Base64url-encoded 32-byte HKDF authKey (`auth_proof`), required by the server's one-way Argon2id verifier. */
  authProof: string;
  /** Base64url-encoded 32-byte HMAC-SHA256(authKey, "yunshu-pair-v3|" + hubId + "|" + nonce). */
  authProofHmac: string;
  /** Lowercase hex encoding of the 32-byte proof. */
  authProofHmacHex: string;
  /** Raw 32-byte proof digest. */
  authProofHmacBytes: Uint8Array;
}

export interface VaultSubkeys {
  authKey: Uint8Array;
  kek: Uint8Array;
}

function getSubtle(override?: SubtleCrypto): SubtleCrypto {
  const s = override ?? globalThis.crypto?.subtle;
  if (!s) {
    throw new RemoteAuthError({
      code: "YUNSHU_CRYPTO_UNAVAILABLE",
      message: "当前运行环境不支持 WebCrypto（请在 HTTPS 或本机回环地址下打开）",
    });
  }
  return s;
}

/** Validates Argon2id parameters against `internal/synchub/types.go:KDFParams.Validate`. */
export function validateKdfParams(params: KDFParams): void {
  if (!params || typeof params !== "object") {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: "缺少有效的 KDF 派生参数",
    });
  }
  const { parallelism, iterations, memory_kib: memoryKiB, key_len: keyLen } = params;
  if (!Number.isInteger(parallelism) || parallelism < 1 || parallelism > 32) {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: `非法并行度参数：${String(parallelism)}`,
    });
  }
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 64) {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: `非法迭代次数参数：${String(iterations)}`,
    });
  }
  if (!Number.isInteger(memoryKiB) || memoryKiB < 8 * parallelism || memoryKiB > 1024 * 1024) {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: `非法内存开销参数：${String(memoryKiB)}`,
    });
  }
  if (keyLen !== 32) {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: `KDF 输出密钥长度必须为 32 字节（收到 ${String(keyLen)}）`,
    });
  }
}

async function hkdfSha256(
  subtle: SubtleCrypto,
  masterKey: Uint8Array,
  salt: Uint8Array,
  info: string,
  lengthBytes = 32,
): Promise<Uint8Array> {
  const keyBuf = toArrayBufferView(masterKey);
  const saltBuf = toArrayBufferView(salt);
  const infoBuf = toArrayBufferView(textEncoder.encode(info));
  try {
    const baseKey = await subtle.importKey("raw", keyBuf, "HKDF", false, ["deriveBits"]);
    const derived = await subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: saltBuf,
        info: infoBuf,
      },
      baseKey,
      lengthBytes * 8,
    );
    return new Uint8Array(derived);
  } finally {
    zeroBytes(keyBuf);
    zeroBytes(saltBuf);
    zeroBytes(infoBuf);
  }
}

/**
 * Computes `HMAC-SHA256(authKey, "yunshu-pair-v3|" + hubId + "|" + nonce)`.
 */
export async function computePairV3Hmac(
  authKey: Uint8Array,
  hubId: string,
  nonce: string,
  subtleOverride?: SubtleCrypto,
): Promise<Uint8Array> {
  if (authKey.length !== 32) {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: "authKey 必须为 32 字节",
    });
  }
  if (!hubId.trim() || !nonce.trim()) {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: "挑战响应缺少 hubId 或 nonce",
    });
  }
  const subtle = getSubtle(subtleOverride);
  const keyBuf = toArrayBufferView(authKey);
  const msgBuf = toArrayBufferView(textEncoder.encode(`${PAIR_V3_HMAC_PREFIX}${hubId}|${nonce}`));
  try {
    const hmacKey = await subtle.importKey(
      "raw",
      keyBuf,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sig = await subtle.sign("HMAC", hmacKey, msgBuf);
    return new Uint8Array(sig);
  } finally {
    zeroBytes(keyBuf);
    zeroBytes(msgBuf);
  }
}

/**
 * Derives domain-separated `{ authKey, kek }` (32 bytes each) from a master password.
 * Matches `internal/synchub/crypto.go:DeriveFromPassword` byte-for-byte.
 * Caller is responsible for calling `zeroBytes` on returned subkeys once no longer needed.
 */
export async function deriveVaultSubkeys(
  password: string,
  kdfSaltB64Url: string,
  kdfParams: KDFParams,
  options: DeriveCryptoOptions = {},
): Promise<VaultSubkeys> {
  if (!password) {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: "请输入连接口令",
    });
  }
  validateKdfParams(kdfParams);
  const saltBytes = decodeBase64Url(kdfSaltB64Url);
  if (saltBytes.length === 0) {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: "KDF 盐值不能为空",
    });
  }

  const subtle = getSubtle(options.subtle);
  const passwordBytes = textEncoder.encode(password);
  let masterKey: Uint8Array | null = null;
  let authKey: Uint8Array | null = null;
  try {
    masterKey = await deriveArgon2idInWorker(
      passwordBytes,
      saltBytes,
      {
        timeCost: kdfParams.iterations,
        memoryKiB: kdfParams.memory_kib,
        parallelism: kdfParams.parallelism,
        keyLen: kdfParams.key_len,
      },
      options,
    );
    authKey = await hkdfSha256(subtle, masterKey, saltBytes, HKDF_INFO_VAULT_AUTH, 32);
    const kek = await hkdfSha256(subtle, masterKey, saltBytes, HKDF_INFO_E2EE_KEK, 32);
    const result: VaultSubkeys = { authKey, kek };
    authKey = null; // Ownership transferred to caller.
    return result;
  } catch (err) {
    if (authKey) zeroBytes(authKey);
    throw err;
  } finally {
    zeroBytes(passwordBytes);
    zeroBytes(saltBytes);
    if (masterKey) zeroBytes(masterKey);
  }
}

/**
 * Zero-plaintext challenge-response password proof derivation:
 * 1. Argon2id(password, salt, kdfParams) -> masterKey (in Web Worker)
 * 2. HKDF-SHA256(masterKey, salt, info="yunshu-vault-auth-v2") -> authKey
 * 3. HMAC-SHA256(authKey, "yunshu-pair-v3|" + hubId + "|" + nonce) -> proof
 * Zeroes all intermediate Uint8Arrays (password, salt, masterKey, authKey) in `finally`.
 */
export async function deriveVaultAuthProof(
  password: string,
  kdfSaltB64Url: string,
  kdfParams: KDFParams,
  hubId: string,
  nonce: string,
  options: DeriveCryptoOptions = {},
): Promise<VaultAuthProofResult> {
  if (!password) {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: "请输入连接口令",
    });
  }
  if (!hubId.trim() || !nonce.trim()) {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: "缺少挑战参数 hubId 或 nonce",
    });
  }
  validateKdfParams(kdfParams);
  const saltBytes = decodeBase64Url(kdfSaltB64Url);
  if (saltBytes.length === 0) {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: "KDF 盐值不能为空",
    });
  }

  const subtle = getSubtle(options.subtle);
  const passwordBytes = textEncoder.encode(password);
  let masterKey: Uint8Array | null = null;
  let authKey: Uint8Array | null = null;
  try {
    masterKey = await deriveArgon2idInWorker(
      passwordBytes,
      saltBytes,
      {
        timeCost: kdfParams.iterations,
        memoryKiB: kdfParams.memory_kib,
        parallelism: kdfParams.parallelism,
        keyLen: kdfParams.key_len,
      },
      options,
    );
    authKey = await hkdfSha256(subtle, masterKey, saltBytes, HKDF_INFO_VAULT_AUTH, 32);
    const proofBytes = await computePairV3Hmac(authKey, hubId, nonce, subtle);
    return {
      authProof: encodeBase64Url(authKey),
      authProofHmac: encodeBase64Url(proofBytes),
      authProofHmacHex: bytesToHex(proofBytes),
      authProofHmacBytes: proofBytes,
    };
  } finally {
    zeroBytes(passwordBytes);
    zeroBytes(saltBytes);
    if (masterKey) zeroBytes(masterKey);
    if (authKey) zeroBytes(authKey);
  }
}

/**
 * Derives an independent 32-byte E2EE KEK from a separate passphrase and `e2ee_kdf_salt`.
 * Uses HKDF-SHA256 with `info = "yunshu-e2ee-kek-v2"` matching `internal/synchub/crypto.go:DeriveSeparateKEK`.
 * Zeroes all intermediate Uint8Arrays (passphrase, salt, masterKey).
 */
export async function deriveSeparateE2eeKek(
  passphrase: string,
  e2eeSaltB64Url: string,
  kdfParams: KDFParams,
  options: DeriveCryptoOptions = {},
): Promise<Uint8Array> {
  if (!passphrase) {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: "请输入独立端到端加密口令",
    });
  }
  validateKdfParams(kdfParams);
  const saltBytes = decodeBase64Url(e2eeSaltB64Url);
  if (saltBytes.length === 0) {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: "E2EE 盐值不能为空",
    });
  }

  const subtle = getSubtle(options.subtle);
  const passphraseBytes = textEncoder.encode(passphrase);
  let masterKey: Uint8Array | null = null;
  try {
    masterKey = await deriveArgon2idInWorker(
      passphraseBytes,
      saltBytes,
      {
        timeCost: kdfParams.iterations,
        memoryKiB: kdfParams.memory_kib,
        parallelism: kdfParams.parallelism,
        keyLen: kdfParams.key_len,
      },
      options,
    );
    return await hkdfSha256(subtle, masterKey, saltBytes, HKDF_INFO_E2EE_KEK, 32);
  } finally {
    zeroBytes(passphraseBytes);
    zeroBytes(saltBytes);
    if (masterKey) zeroBytes(masterKey);
  }
}

// ---- Internal HTTP Transport ----

const DEFAULT_HTTP_TIMEOUT_MS = 15_000;

function assertSafePathSegment(id: string, label: string): string {
  const clean = id.trim();
  if (!clean || clean === "." || clean === ".." || clean.includes("/") || clean.includes("\\") || clean.includes("..")) {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: `非法的 ${label} 标识`,
    });
  }
  return encodeURIComponent(clean);
}

async function requestHubJson<T>(
  options: RemoteClientOptions,
  path: string,
  init: {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    body?: Record<string, unknown>;
    extraHeaders?: Record<string, string>;
  },
): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.onLine === false && !options.fetchImpl) {
    throw new RemoteAuthError({
      code: "YUNSHU_NETWORK_OFFLINE",
      isNetworkError: true,
      retryable: true,
      message: "当前处于断网状态，无法连接云枢中枢",
    });
  }

  const baseUrl = sanitizeBaseUrl(options.baseUrl);
  const endpoint = `${baseUrl}${path}`;
  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;

  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(init.extraHeaders ?? {}),
  };

  if (init.method !== "GET") {
    headers[CSRF_HEADER_NAME] = "1";
  }

  const bodyString = init.body !== undefined ? JSON.stringify(init.body) : undefined;
  if (bodyString !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  if (options.accessToken && options.accessToken.trim()) {
    headers.Authorization = `Bearer ${options.accessToken.trim()}`;
  }

  const controller = new AbortController();
  let timedOut = false;
  let timerId: ReturnType<typeof setTimeout> | null = null;

  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort();
    } else {
      options.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }
  if (timeoutMs > 0) {
    timerId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  let response: Response;
  try {
    response = await fetchFn(endpoint, {
      method: init.method,
      headers,
      body: bodyString,
      credentials: options.credentials ?? "include",
      cache: "no-store",
      signal: controller.signal,
    });
  } catch (err) {
    if (options.signal?.aborted) {
      throw new RemoteAuthError({
        code: "YUNSHU_REQUEST_ABORTED",
        isNetworkError: true,
        retryable: false,
        message: "请求已取消",
      });
    }
    const isTimeout = timedOut || (err instanceof Error && err.name === "AbortError");
    throw new RemoteAuthError({
      code: isTimeout ? "YUNSHU_NETWORK_TIMEOUT" : "YUNSHU_NETWORK_UNREACHABLE",
      isNetworkError: true,
      retryable: true,
      message: isTimeout
        ? "连接云枢中枢超时，请确认服务在线后重试"
        : "无法连接云枢中枢，请检查服务地址与网络连通性",
    });
  } finally {
    if (timerId !== null) clearTimeout(timerId);
    options.signal?.removeEventListener("abort", onExternalAbort);
  }

  const contentType = response.headers.get("content-type") ?? "";
  const isJson = contentType.toLowerCase().includes("application/json");
  let parsed: unknown = null;
  if (response.status !== 204) {
    const text = await response.text().catch(() => "");
    if (text.trim()) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
  }

  if (!response.ok) {
    throw mapRemoteAuthError(response.status, parsed, response.headers.get("retry-after"));
  }

  if (response.status !== 204 && !isJson && parsed === null) {
    throw new RemoteAuthError({
      code: "YUNSHU_ENDPOINT_NOT_API",
      status: response.status,
      isNetworkError: true,
      retryable: true,
      message: "目标地址未返回合法的云枢 JSON 响应，请核对中枢服务地址",
    });
  }

  return parsed as T;
}

// ---- Remote Login v3 Types & HTTP Client ----

export interface HubHealthzResponse {
  ok: boolean;
  service: string;
  version: string;
  hub_id: string;
  hub_name: string;
  initialized: boolean;
  web_enabled: boolean;
  separate_e2ee: boolean;
  kdf_salt: string;
  e2ee_kdf_salt?: string;
  kdf_params: KDFParams;
  has_wrapped_data_key: boolean;
  cert_fp?: string;
  capabilities: string[];
}

export interface AuthChallengeRequest {
  client_device_id?: string;
}

export interface AuthChallengeResponse {
  challenge_id: string;
  nonce: string;
  hub_id: string;
  kdf_salt: string;
  e2ee_kdf_salt?: string;
  kdf_params: KDFParams;
  separate_e2ee: boolean;
  allow_passkey: boolean;
  allow_device_login: boolean;
  expires_at?: string;
  cert_fp?: string;
}

/**
 * Zero-plaintext pairing request (`POST /v1/vault/pair`).
 * Intentionally omits any `password` field.
 */
export interface PairWithProofRequest {
  /** Base64url HMAC-SHA256(authKey, "yunshu-pair-v3|" + hubId + "|" + nonce). */
  auth_proof_hmac?: string;
  /** Challenge ID issued by `/v1/auth/challenge`. */
  challenge_id?: string;
  /** Single-use nonce issued by `/v1/auth/challenge`. */
  nonce?: string;
  /** Optional v2 native raw authKey proof (base64url) for direct pairing compatibility. */
  auth_proof?: string;
  device_name: string;
  platform: string;
  client_device_id?: string;
  pair_code?: string;
  wrapped_data_key?: string;
  wrapped_key_nonce?: string;
  set_cookie?: boolean;
}

export interface PairResponse {
  hub_id: string;
  device_id: string;
  session_id: string;
  access_token: string;
  access_expires_at: string;
  refresh_token: string;
  refresh_expires_at: string;
  wrapped_data_key: string;
  wrapped_key_nonce: string;
  head_seq: number;
  auth_method?: AuthMethod;
  network_zone?: NetworkZone;
  passkey_used?: boolean;
}

export interface DeviceLoginStartRequest {
  device_name: string;
  platform: string;
  requested_scope?: string;
  client_device_id?: string;
  set_cookie?: boolean;
}

export interface DeviceLoginStartResponse {
  request_id: string;
  challenge_id?: string;
  user_code: string;
  poll_secret: string;
  qr_uri?: string;
  expires_at: string;
  expires_in: number;
  poll_interval_sec?: number;
}

export type DeviceLoginState = "pending" | "approved" | "rejected" | "expired" | "consumed";

export interface DeviceLoginPollRequest {
  request_id: string;
  poll_secret: string;
  wait_seconds?: number;
  set_cookie?: boolean;
}

export interface DeviceLoginPollResponse {
  request_id?: string;
  /** Canonical status field per `spec/remote-auth-agent-v3.md` §6.1. */
  status?: DeviceLoginState;
  /** Alias compatibility field. */
  state?: DeviceLoginState;
  expires_at?: string;
  poll_interval_sec?: number;
  session?: PairResponse;
  // Flattened PairResponse compatibility if server embeds fields at top level:
  hub_id?: string;
  device_id?: string;
  session_id?: string;
  access_token?: string;
  access_expires_at?: string;
  refresh_token?: string;
  refresh_expires_at?: string;
  wrapped_data_key?: string;
  wrapped_key_nonce?: string;
  head_seq?: number;
}

export interface PendingDeviceLoginRequest {
  request_id: string;
  device_name: string;
  platform: string;
  requested_scope?: string;
  network_zone: NetworkZone;
  client_ip: string;
  user_agent?: string;
  created_at: string;
  expires_at: string;
  state: DeviceLoginState;
}

export interface PendingDeviceLoginsResponse {
  requests: PendingDeviceLoginRequest[];
}

export interface DecideDeviceLoginRequest {
  request_id: string;
  decision: "approve" | "reject";
  user_code?: string;
  step_up_token?: string;
  challenge_id?: string;
  passkey_assertion?: PasskeyAssertionPayload;
}

export interface DecideDeviceLoginResponse {
  ok: boolean;
  request_id: string;
  state: "approved" | "rejected";
  device_id?: string;
  session_id?: string;
}

export interface SessionRecord {
  session_id: string;
  device_id: string;
  device_name: string;
  platform: string;
  auth_method: AuthMethod | string;
  network_zone: NetworkZone | string;
  client_ip: string;
  user_agent?: string;
  passkey_used?: boolean;
  created_at: string;
  last_used_at?: string;
  last_seen_at?: string;
  access_expires_at?: string;
  refresh_expires_at?: string;
  expires_at?: string;
  status?: string;
  current: boolean;
}

export interface ListSessionsResponse {
  sessions: SessionRecord[];
}

export interface RevokeSessionResponse {
  ok: boolean;
  session_id: string;
  status: string;
}

export interface RevokeOtherSessionsResponse {
  ok: boolean;
  revoked_count: number;
}

export async function fetchHubHealthz(options: RemoteClientOptions = {}): Promise<HubHealthzResponse> {
  return requestHubJson<HubHealthzResponse>(options, "/v1/healthz", { method: "GET" });
}

export async function fetchAuthChallenge(
  options: RemoteClientOptions = {},
  req?: AuthChallengeRequest,
): Promise<AuthChallengeResponse> {
  const body: Record<string, unknown> = {};
  if (req?.client_device_id?.trim()) {
    body.client_device_id = req.client_device_id.trim();
  }
  return requestHubJson<AuthChallengeResponse>(options, "/v1/auth/challenge", {
    method: "POST",
    body,
  });
}

export async function pairWithProof(
  options: RemoteClientOptions,
  req: PairWithProofRequest,
): Promise<PairResponse> {
  const hasHmacProof = Boolean(req.auth_proof_hmac?.trim() && req.nonce?.trim());
  const hasRawProof = Boolean(req.auth_proof?.trim());
  if (!hasHmacProof && !hasRawProof) {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: "缺少有效的零明文认证证明（auth_proof_hmac + nonce 或 auth_proof）",
    });
  }

  // Strictly whitelist allowed zero-plaintext fields; plaintext password is never forwarded.
  const body: Record<string, unknown> = {
    device_name: req.device_name.trim(),
    platform: req.platform.trim(),
  };
  if (req.auth_proof_hmac?.trim()) body.auth_proof_hmac = req.auth_proof_hmac.trim();
  if (req.challenge_id?.trim()) body.challenge_id = req.challenge_id.trim();
  if (req.nonce?.trim()) body.nonce = req.nonce.trim();
  if (req.auth_proof?.trim()) body.auth_proof = req.auth_proof.trim();
  if (req.client_device_id?.trim()) body.client_device_id = req.client_device_id.trim();
  if (req.pair_code?.trim()) body.pair_code = req.pair_code.trim();
  if (req.wrapped_data_key?.trim()) body.wrapped_data_key = req.wrapped_data_key.trim();
  if (req.wrapped_key_nonce?.trim()) body.wrapped_key_nonce = req.wrapped_key_nonce.trim();
  if (req.set_cookie !== undefined) body.set_cookie = req.set_cookie;

  return requestHubJson<PairResponse>(options, "/v1/vault/pair", {
    method: "POST",
    body,
  });
}

/**
 * High-level zero-plaintext password login flow:
 * 1. `POST /v1/auth/challenge`
 * 2. Local Worker Argon2id + HKDF + HMAC-SHA256 proof derivation
 * 3. `POST /v1/vault/pair` with `auth_proof` + `auth_proof_hmac` + `challenge_id` + `nonce`
 *    (plaintext password never leaves the client)
 */
export async function loginWithPasswordZeroPlaintext(
  options: RemoteClientOptions,
  params: {
    password: string;
    deviceName?: string;
    platform?: string;
    clientDeviceId?: string;
    pairCode?: string;
    setCookie?: boolean;
    cryptoOptions?: DeriveCryptoOptions;
  },
): Promise<{ pair: PairResponse; challenge: AuthChallengeResponse }> {
  const detected = detectCurrentDevice();
  const challenge = await fetchAuthChallenge(options, {
    client_device_id: params.clientDeviceId,
  });
  const proof = await deriveVaultAuthProof(
    params.password,
    challenge.kdf_salt,
    challenge.kdf_params,
    challenge.hub_id,
    challenge.nonce,
    { signal: options.signal, ...params.cryptoOptions },
  );
  try {
    const pair = await pairWithProof(options, {
      auth_proof: proof.authProof,
      auth_proof_hmac: proof.authProofHmac,
      challenge_id: challenge.challenge_id,
      nonce: challenge.nonce,
      device_name: params.deviceName?.trim() || detected.deviceName,
      platform: params.platform?.trim() || detected.platform,
      client_device_id: params.clientDeviceId,
      pair_code: params.pairCode,
      set_cookie: params.setCookie,
    });
    return { pair, challenge };
  } finally {
    zeroBytes(proof.authProofHmacBytes);
  }
}

export async function startDeviceLogin(
  options: RemoteClientOptions,
  req: DeviceLoginStartRequest,
): Promise<DeviceLoginStartResponse> {
  const body: Record<string, unknown> = {
    device_name: req.device_name.trim(),
    platform: req.platform.trim(),
  };
  if (req.requested_scope?.trim()) body.requested_scope = req.requested_scope.trim();
  if (req.client_device_id?.trim()) body.client_device_id = req.client_device_id.trim();
  if (req.set_cookie !== undefined) body.set_cookie = req.set_cookie;

  return requestHubJson<DeviceLoginStartResponse>(options, "/v1/auth/device-login/start", {
    method: "POST",
    body,
  });
}

export async function pollDeviceLogin(
  options: RemoteClientOptions,
  req: DeviceLoginPollRequest,
): Promise<DeviceLoginPollResponse> {
  const id = assertSafePathSegment(req.request_id, "request_id");
  const secret = req.poll_secret.trim();
  if (!secret) {
    throw new RemoteAuthError({
      code: "YUNSHU_INVALID_ARGUMENT",
      message: "轮询缺少一次性 poll_secret",
    });
  }
  const qs = new URLSearchParams();
  if (req.wait_seconds !== undefined && req.wait_seconds > 0) {
    qs.set("wait", `${Math.floor(req.wait_seconds)}s`);
  }
  if (req.set_cookie) {
    qs.set("set_cookie", "1");
  }
  const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
  return requestHubJson<DeviceLoginPollResponse>(
    options,
    `/v1/auth/device-login/${id}/poll${suffix}`,
    {
      method: "GET",
      extraHeaders: {
        [POLL_SECRET_HEADER_NAME]: secret,
      },
    },
  );
}

export function extractDeviceLoginSession(res: DeviceLoginPollResponse): PairResponse | null {
  if (res.session && res.session.access_token) {
    return res.session;
  }
  if (res.access_token && res.session_id && res.device_id && res.hub_id) {
    return {
      hub_id: res.hub_id,
      device_id: res.device_id,
      session_id: res.session_id,
      access_token: res.access_token,
      access_expires_at: res.access_expires_at ?? "",
      refresh_token: res.refresh_token ?? "",
      refresh_expires_at: res.refresh_expires_at ?? "",
      wrapped_data_key: res.wrapped_data_key ?? "",
      wrapped_key_nonce: res.wrapped_key_nonce ?? "",
      head_seq: res.head_seq ?? 0,
      auth_method: "device_approve",
    };
  }
  return null;
}

export type DeviceLoginWaitResult =
  | { state: "approved"; session: PairResponse; polls: number }
  | { state: "rejected"; polls: number }
  | { state: "expired"; polls: number }
  | { state: "cancelled"; polls: number };

export interface WaitForDeviceLoginOptions {
  requestId: string;
  pollSecret: string;
  /** ISO-8601 expiry timestamp; poller stops with `expired` once passed. */
  expiresAt?: string;
  /** Default polling interval in ms when server does not dictate one (default 2000). */
  intervalMs?: number;
  /** Optional long-poll server wait hint in seconds. */
  waitSeconds?: number;
  /** Pass `set_cookie=1` when exchanging approved poll for a browser cookie session. */
  setCookie?: boolean;
  /** Maximum consecutive transient network/5xx errors before failing (default 5). */
  maxTransientErrors?: number;
  /** State observer invoked on every transition/poll. */
  onStateChange?: (state: DeviceLoginState | "cancelled", polls: number) => void;
  /** Injectable sleep implementation for unit tests. */
  sleepImpl?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Injectable clock for deterministic expiry tests. */
  nowImpl?: () => number;
}

function defaultAbortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted || ms <= 0) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Deterministic polling state machine for Device Login (`pending` -> `approved` | `rejected` | `expired` | `cancelled`).
 * Tolerates bounded transient network errors with exponential backoff and stops cleanly on AbortSignal.
 */
export async function waitForDeviceLoginApproval(
  options: RemoteClientOptions,
  waitOpts: WaitForDeviceLoginOptions,
): Promise<DeviceLoginWaitResult> {
  const sleep = waitOpts.sleepImpl ?? defaultAbortableSleep;
  const now = waitOpts.nowImpl ?? Date.now;
  const baseIntervalMs = Math.max(50, waitOpts.intervalMs ?? 2000);
  const maxTransientErrors = Math.max(0, waitOpts.maxTransientErrors ?? 5);
  const deadlineMs = waitOpts.expiresAt ? Date.parse(waitOpts.expiresAt) : Number.NaN;

  let polls = 0;
  let consecutiveErrors = 0;

  while (true) {
    if (options.signal?.aborted) {
      waitOpts.onStateChange?.("cancelled", polls);
      return { state: "cancelled", polls };
    }
    if (Number.isFinite(deadlineMs) && now() >= deadlineMs) {
      waitOpts.onStateChange?.("expired", polls);
      return { state: "expired", polls };
    }

    polls += 1;
    let res: DeviceLoginPollResponse;
    try {
      res = await pollDeviceLogin(options, {
        request_id: waitOpts.requestId,
        poll_secret: waitOpts.pollSecret,
        wait_seconds: waitOpts.waitSeconds,
        set_cookie: waitOpts.setCookie,
      });
      consecutiveErrors = 0;
    } catch (err) {
      if (options.signal?.aborted || (isRemoteAuthError(err) && err.code === "YUNSHU_REQUEST_ABORTED")) {
        waitOpts.onStateChange?.("cancelled", polls);
        return { state: "cancelled", polls };
      }
      const retryable = isRemoteAuthError(err) && err.retryable;
      if (!retryable || consecutiveErrors >= maxTransientErrors) {
        throw err;
      }
      consecutiveErrors += 1;
      const backoffMs = Math.min(15_000, baseIntervalMs * 2 ** (consecutiveErrors - 1));
      await sleep(backoffMs, options.signal);
      continue;
    }

    const pollState = res.state ?? res.status;
    const maybeSession = extractDeviceLoginSession(res);
    if (pollState === "approved" || (pollState === "consumed" && maybeSession) || (!pollState && maybeSession)) {
      if (!maybeSession) {
        throw new RemoteAuthError({
          code: "YUNSHU_INTERNAL",
          message: "设备已获批准，但中枢未返回完整会话凭据",
        });
      }
      waitOpts.onStateChange?.("approved", polls);
      return { state: "approved", session: maybeSession, polls };
    }

    if (pollState === "rejected") {
      waitOpts.onStateChange?.("rejected", polls);
      return { state: "rejected", polls };
    }

    if (pollState === "expired") {
      waitOpts.onStateChange?.("expired", polls);
      return { state: "expired", polls };
    }

    waitOpts.onStateChange?.("pending", polls);
    const nextMs =
      res.poll_interval_sec && res.poll_interval_sec > 0
        ? res.poll_interval_sec * 1000
        : baseIntervalMs;
    await sleep(nextMs, options.signal);
  }
}

export async function listPendingDeviceLogins(
  options: RemoteClientOptions = {},
): Promise<PendingDeviceLoginsResponse> {
  return requestHubJson<PendingDeviceLoginsResponse>(options, "/v1/auth/device-login/pending", {
    method: "GET",
  });
}

export async function decideDeviceLogin(
  options: RemoteClientOptions,
  req: DecideDeviceLoginRequest,
): Promise<DecideDeviceLoginResponse> {
  const id = assertSafePathSegment(req.request_id, "request_id");
  const body: Record<string, unknown> = {
    decision: req.decision,
  };
  if (req.user_code !== undefined && req.user_code.trim()) {
    body.user_code = formatUserCode(req.user_code);
  }
  if (req.step_up_token?.trim()) {
    body.step_up_token = req.step_up_token.trim();
  } else if (req.passkey_assertion) {
    const finished = await finishPasskeyStepUp(options, {
      challenge_id: req.challenge_id,
      credential: req.passkey_assertion,
    });
    body.step_up_token = finished.step_up_token;
  }
  return requestHubJson<DecideDeviceLoginResponse>(
    options,
    `/v1/auth/device-login/${id}/decide`,
    {
      method: "POST",
      body,
    },
  );
}

export async function listSessions(options: RemoteClientOptions = {}): Promise<ListSessionsResponse> {
  return requestHubJson<ListSessionsResponse>(options, "/v1/sessions", { method: "GET" });
}

export async function revokeSession(
  options: RemoteClientOptions,
  sessionId: string,
): Promise<RevokeSessionResponse> {
  const id = assertSafePathSegment(sessionId, "session_id");
  return requestHubJson<RevokeSessionResponse>(options, `/v1/sessions/${id}/revoke`, {
    method: "POST",
    body: {},
  });
}

export async function revokeOtherSessions(
  options: RemoteClientOptions = {},
): Promise<RevokeOtherSessionsResponse> {
  return requestHubJson<RevokeOtherSessionsResponse>(options, "/v1/sessions/revoke-others", {
    method: "POST",
    body: {},
  });
}

export async function logoutRemoteSession(
  options: RemoteClientOptions = {},
): Promise<{ ok: boolean }> {
  return requestHubJson<{ ok: boolean }>(options, "/v1/vault/logout", {
    method: "POST",
    body: {},
  });
}

// ---- WebAuthn / Passkey Types, Browser Ceremony Helpers & HTTP Endpoints ----

export interface PublicKeyCredentialDescriptorJSON {
  type: PublicKeyCredentialType;
  id: string;
  transports?: AuthenticatorTransport[];
}

export interface PublicKeyCredentialCreationOptionsJSON {
  rp: PublicKeyCredentialRpEntity;
  user: {
    id: string;
    name: string;
    displayName: string;
  };
  challenge: string;
  pubKeyCredParams: PublicKeyCredentialParameters[];
  timeout?: number;
  excludeCredentials?: PublicKeyCredentialDescriptorJSON[];
  authenticatorSelection?: AuthenticatorSelectionCriteria;
  attestation?: AttestationConveyancePreference;
  extensions?: AuthenticationExtensionsClientInputs;
}

export interface PublicKeyCredentialRequestOptionsJSON {
  challenge: string;
  timeout?: number;
  rpId?: string;
  allowCredentials?: PublicKeyCredentialDescriptorJSON[];
  userVerification?: UserVerificationRequirement;
  extensions?: AuthenticationExtensionsClientInputs;
}

export interface PasskeyAttestationPayload {
  id: string;
  rawId: string;
  type: "public-key";
  authenticatorAttachment?: string;
  response: {
    clientDataJSON: string;
    attestationObject: string;
    transports?: string[];
    authenticatorData?: string;
    publicKey?: string;
    publicKeyAlgorithm?: number;
  };
}

export interface PasskeyAssertionPayload {
  id: string;
  rawId: string;
  type: "public-key";
  authenticatorAttachment?: string;
  response: {
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    userHandle?: string;
  };
}

export interface PasskeyRecord {
  credential_id: string;
  label: string;
  aaguid?: string;
  transports?: string[];
  sign_count?: number;
  created_at: string;
  last_used_at?: string;
}

export interface PasskeyRegisterBeginRequest {
  label?: string;
}

export interface PasskeyRegisterBeginResponse {
  challenge_id: string;
  publicKey: PublicKeyCredentialCreationOptionsJSON;
  expires_at?: string;
}

export interface PasskeyRegisterFinishRequest {
  challenge_id: string;
  label?: string;
  credential: PasskeyAttestationPayload;
}

export interface PasskeyLoginBeginRequest {
  /** Optional purpose hint, e.g. "login" or "step_up". */
  purpose?: "login" | "step_up";
}

export interface PasskeyLoginBeginResponse {
  challenge_id: string;
  publicKey: PublicKeyCredentialRequestOptionsJSON;
  expires_at?: string;
}

export interface PasskeyLoginFinishRequest {
  challenge_id: string;
  credential: PasskeyAssertionPayload;
  device_name?: string;
  platform?: string;
  client_device_id?: string;
  set_cookie?: boolean;
}

export interface PasskeyStepUpFinishRequest {
  challenge_id?: string;
  credential: PasskeyAssertionPayload;
}

export interface PasskeyStepUpFinishResponse {
  ok: boolean;
  step_up_token: string;
  credential_id: string;
  expires_in: number;
  expires_at: string;
}

export interface ListPasskeysResponse {
  passkeys: PasskeyRecord[];
}

export interface DeletePasskeyResponse {
  ok: boolean;
  credential_id: string;
}

/** Returns true when WebAuthn Passkey APIs are available in the current browser context. */
export function isPasskeySupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof PublicKeyCredential !== "undefined" &&
    typeof navigator.credentials?.create === "function" &&
    typeof navigator.credentials?.get === "function"
  );
}

export async function isPlatformAuthenticatorAvailable(): Promise<boolean> {
  if (!isPasskeySupported()) return false;
  if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable !== "function") {
    return false;
  }
  try {
    return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch {
    return false;
  }
}

export async function isConditionalPasskeyAvailable(): Promise<boolean> {
  if (!isPasskeySupported()) return false;
  const pkc = PublicKeyCredential as unknown as {
    isConditionalMediationAvailable?: () => Promise<boolean>;
  };
  if (typeof pkc.isConditionalMediationAvailable !== "function") return false;
  try {
    return await pkc.isConditionalMediationAvailable();
  } catch {
    return false;
  }
}

/** Converts JSON creation options (base64url fields) into native WebAuthn `PublicKeyCredentialCreationOptions`. */
export function decodeCreationOptions(
  json: PublicKeyCredentialCreationOptionsJSON,
): PublicKeyCredentialCreationOptions {
  return {
    rp: json.rp,
    user: {
      id: decodeBase64Url(json.user.id),
      name: json.user.name,
      displayName: json.user.displayName,
    },
    challenge: decodeBase64Url(json.challenge),
    pubKeyCredParams: json.pubKeyCredParams,
    timeout: json.timeout,
    excludeCredentials: json.excludeCredentials?.map((desc) => ({
      type: desc.type,
      id: decodeBase64Url(desc.id),
      transports: desc.transports,
    })),
    authenticatorSelection: json.authenticatorSelection,
    attestation: json.attestation,
    extensions: json.extensions,
  };
}

/** Converts JSON request options (base64url fields) into native WebAuthn `PublicKeyCredentialRequestOptions`. */
export function decodeRequestOptions(
  json: PublicKeyCredentialRequestOptionsJSON,
): PublicKeyCredentialRequestOptions {
  return {
    challenge: decodeBase64Url(json.challenge),
    timeout: json.timeout,
    rpId: json.rpId,
    allowCredentials: json.allowCredentials?.map((desc) => ({
      type: desc.type,
      id: decodeBase64Url(desc.id),
      transports: desc.transports,
    })),
    userVerification: json.userVerification,
    extensions: json.extensions,
  };
}

/** Serializes a native `PublicKeyCredential` attestation response to base64url JSON. */
export function serializeAttestationCredential(
  cred: Pick<PublicKeyCredential, "id" | "rawId" | "type" | "response"> & {
    authenticatorAttachment?: string | null;
  },
): PasskeyAttestationPayload {
  const resp = cred.response as AuthenticatorAttestationResponse & {
    getTransports?: () => string[];
    getAuthenticatorData?: () => ArrayBuffer;
    getPublicKey?: () => ArrayBuffer | null;
    getPublicKeyAlgorithm?: () => number;
  };
  const payload: PasskeyAttestationPayload = {
    id: cred.id,
    rawId: encodeBase64Url(cred.rawId),
    type: "public-key",
    ...(cred.authenticatorAttachment ? { authenticatorAttachment: cred.authenticatorAttachment } : {}),
    response: {
      clientDataJSON: encodeBase64Url(resp.clientDataJSON),
      attestationObject: encodeBase64Url(resp.attestationObject),
    },
  };
  if (typeof resp.getTransports === "function") {
    const transports = resp.getTransports();
    if (Array.isArray(transports) && transports.length > 0) {
      payload.response.transports = transports;
    }
  }
  if (typeof resp.getAuthenticatorData === "function") {
    const authData = resp.getAuthenticatorData();
    if (authData && authData.byteLength > 0) {
      payload.response.authenticatorData = encodeBase64Url(authData);
    }
  }
  if (typeof resp.getPublicKey === "function") {
    const pubKey = resp.getPublicKey();
    if (pubKey && pubKey.byteLength > 0) {
      payload.response.publicKey = encodeBase64Url(pubKey);
    }
  }
  if (typeof resp.getPublicKeyAlgorithm === "function") {
    const alg = resp.getPublicKeyAlgorithm();
    if (typeof alg === "number" && Number.isFinite(alg)) {
      payload.response.publicKeyAlgorithm = alg;
    }
  }
  return payload;
}

/** Serializes a native `PublicKeyCredential` assertion response to base64url JSON. */
export function serializeAssertionCredential(
  cred: Pick<PublicKeyCredential, "id" | "rawId" | "type" | "response"> & {
    authenticatorAttachment?: string | null;
  },
): PasskeyAssertionPayload {
  const resp = cred.response as AuthenticatorAssertionResponse;
  return {
    id: cred.id,
    rawId: encodeBase64Url(cred.rawId),
    type: "public-key",
    ...(cred.authenticatorAttachment ? { authenticatorAttachment: cred.authenticatorAttachment } : {}),
    response: {
      clientDataJSON: encodeBase64Url(resp.clientDataJSON),
      authenticatorData: encodeBase64Url(resp.authenticatorData),
      signature: encodeBase64Url(resp.signature),
      ...(resp.userHandle && resp.userHandle.byteLength > 0
        ? { userHandle: encodeBase64Url(resp.userHandle) }
        : {}),
    },
  };
}

function mapWebAuthnDomError(err: unknown, mode: "register" | "login"): RemoteAuthError {
  if (isRemoteAuthError(err)) return err;
  const name = err instanceof Error ? err.name : "";
  if (name === "NotAllowedError" || name === "AbortError") {
    return new RemoteAuthError({
      code: "YUNSHU_PASSKEY_CANCELLED",
      retryable: true,
      message: mode === "register" ? "已取消 Passkey 注册" : "已取消 Passkey 验证",
    });
  }
  if (name === "InvalidStateError") {
    return new RemoteAuthError({
      code: "YUNSHU_CONFLICT",
      retryable: false,
      message: "当前设备已绑定过相同的 Passkey 凭证",
    });
  }
  if (name === "SecurityError") {
    return new RemoteAuthError({
      code: "YUNSHU_PASSKEY_UNSUPPORTED",
      retryable: false,
      message: "当前域名或协议不满足 Passkey 安全上下文要求（需 HTTPS 或 localhost）",
    });
  }
  return new RemoteAuthError({
    code: "YUNSHU_PASSKEY_FAILED",
    retryable: true,
    rawMessage: err instanceof Error ? err.message : String(err),
    message: mode === "register" ? "Passkey 注册未能完成，请重试" : "Passkey 验证未能完成，请重试",
  });
}

/** Runs browser `navigator.credentials.create` ceremony and serializes to JSON payload. */
export async function createPasskeyCredential(
  optionsJson: PublicKeyCredentialCreationOptionsJSON,
  opts: {
    signal?: AbortSignal;
    credentialsContainer?: Pick<CredentialsContainer, "create">;
  } = {},
): Promise<PasskeyAttestationPayload> {
  const container = opts.credentialsContainer ?? (isPasskeySupported() ? navigator.credentials : null);
  if (!container || typeof container.create !== "function") {
    throw new RemoteAuthError({
      code: "YUNSHU_PASSKEY_UNSUPPORTED",
      message: "当前浏览器或环境不支持 Passkey（WebAuthn）",
    });
  }
  try {
    const publicKey = decodeCreationOptions(optionsJson);
    const cred = await container.create({ publicKey, signal: opts.signal });
    if (!cred || cred.type !== "public-key") {
      throw new RemoteAuthError({
        code: "YUNSHU_PASSKEY_CANCELLED",
        message: "未收到有效的 Passkey 创建凭证",
      });
    }
    return serializeAttestationCredential(cred as PublicKeyCredential);
  } catch (err) {
    throw mapWebAuthnDomError(err, "register");
  }
}

/** Runs browser `navigator.credentials.get` ceremony and serializes to JSON payload. */
export async function getPasskeyAssertion(
  optionsJson: PublicKeyCredentialRequestOptionsJSON,
  opts: {
    signal?: AbortSignal;
    mediation?: CredentialMediationRequirement;
    credentialsContainer?: Pick<CredentialsContainer, "get">;
  } = {},
): Promise<PasskeyAssertionPayload> {
  const container = opts.credentialsContainer ?? (isPasskeySupported() ? navigator.credentials : null);
  if (!container || typeof container.get !== "function") {
    throw new RemoteAuthError({
      code: "YUNSHU_PASSKEY_UNSUPPORTED",
      message: "当前浏览器或环境不支持 Passkey（WebAuthn）",
    });
  }
  try {
    const publicKey = decodeRequestOptions(optionsJson);
    const cred = await container.get({
      publicKey,
      signal: opts.signal,
      mediation: opts.mediation,
    });
    if (!cred || cred.type !== "public-key") {
      throw new RemoteAuthError({
        code: "YUNSHU_PASSKEY_CANCELLED",
        message: "未收到有效的 Passkey 认证断言",
      });
    }
    return serializeAssertionCredential(cred as PublicKeyCredential);
  } catch (err) {
    throw mapWebAuthnDomError(err, "login");
  }
}

export async function beginPasskeyRegister(
  options: RemoteClientOptions = {},
  req?: PasskeyRegisterBeginRequest,
): Promise<PasskeyRegisterBeginResponse> {
  const body: Record<string, unknown> = {};
  if (req?.label?.trim()) body.label = req.label.trim();
  return requestHubJson<PasskeyRegisterBeginResponse>(
    options,
    "/v1/auth/passkey/register/begin",
    { method: "POST", body },
  );
}

export async function finishPasskeyRegister(
  options: RemoteClientOptions,
  req: PasskeyRegisterFinishRequest,
): Promise<PasskeyRecord> {
  const body: Record<string, unknown> = {
    challenge_id: req.challenge_id,
    credential: req.credential,
  };
  if (req.label?.trim()) body.label = req.label.trim();
  return requestHubJson<PasskeyRecord>(options, "/v1/auth/passkey/register/finish", {
    method: "POST",
    body,
  });
}

export async function beginPasskeyLogin(
  options: RemoteClientOptions = {},
  req?: PasskeyLoginBeginRequest,
): Promise<PasskeyLoginBeginResponse> {
  const body: Record<string, unknown> = {};
  if (req?.purpose) body.purpose = req.purpose;
  return requestHubJson<PasskeyLoginBeginResponse>(options, "/v1/auth/passkey/login/begin", {
    method: "POST",
    body,
  });
}

export async function beginPasskeyStepUp(
  options: RemoteClientOptions = {},
): Promise<PasskeyLoginBeginResponse> {
  return requestHubJson<PasskeyLoginBeginResponse>(options, "/v1/auth/passkey/step-up/begin", {
    method: "POST",
    body: {},
  });
}

export async function finishPasskeyStepUp(
  options: RemoteClientOptions,
  req: PasskeyStepUpFinishRequest,
): Promise<PasskeyStepUpFinishResponse> {
  const body: Record<string, unknown> = {
    credential: req.credential,
  };
  if (req.challenge_id?.trim()) {
    body.challenge_id = req.challenge_id.trim();
  }
  return requestHubJson<PasskeyStepUpFinishResponse>(
    options,
    "/v1/auth/passkey/step-up/finish",
    {
      method: "POST",
      body,
    },
  );
}

export async function finishPasskeyLogin(
  options: RemoteClientOptions,
  req: PasskeyLoginFinishRequest,
): Promise<PairResponse> {
  const body: Record<string, unknown> = {
    challenge_id: req.challenge_id,
    credential: req.credential,
  };
  if (req.device_name?.trim()) body.device_name = req.device_name.trim();
  if (req.platform?.trim()) body.platform = req.platform.trim();
  if (req.client_device_id?.trim()) body.client_device_id = req.client_device_id.trim();
  if (req.set_cookie !== undefined) body.set_cookie = req.set_cookie;
  return requestHubJson<PairResponse>(options, "/v1/auth/passkey/login/finish", {
    method: "POST",
    body,
  });
}

export async function listPasskeys(
  options: RemoteClientOptions = {},
): Promise<ListPasskeysResponse> {
  return requestHubJson<ListPasskeysResponse>(options, "/v1/auth/passkeys", { method: "GET" });
}

export async function deletePasskey(
  options: RemoteClientOptions,
  credentialId: string,
): Promise<DeletePasskeyResponse> {
  const id = assertSafePathSegment(credentialId, "credential_id");
  return requestHubJson<DeletePasskeyResponse>(options, `/v1/auth/passkeys/${id}`, {
    method: "DELETE",
  });
}

// ---- Remote Approvals (`/v1/approvals/*`) ----

export type ApprovalState = "pending" | "approved" | "rejected" | "expired" | "executed" | "failed";

export interface ApprovalDiffField {
  field: string;
  label?: string;
  before?: string | number | null;
  after?: string | number | null;
}

export interface ApprovalSummary {
  title?: string;
  merchant?: string;
  amount_minor?: number;
  currency?: string;
  direction?: string;
  note?: string;
  diffs?: ApprovalDiffField[];
  [key: string]: unknown;
}

export interface RemoteApprovalRequest {
  approval_id: string;
  agent_key_id: string;
  agent_name: string;
  action: string;
  target_id?: string;
  expected_revision?: number;
  summary: ApprovalSummary;
  summary_hash: string;
  state: ApprovalState;
  client_ip?: string;
  network_zone?: NetworkZone | string;
  created_at: string;
  expires_at: string;
  decided_at?: string;
  decided_by_device_id?: string;
  audit_id?: string;
  receipt?: Record<string, unknown>;
  error?: string;
}

export interface ListApprovalsResponse {
  approvals: RemoteApprovalRequest[];
}

export interface DecideApprovalRequest {
  approval_id: string;
  decision: "approve" | "reject";
  reason?: string;
  summary_hash?: string;
  step_up_token?: string;
  step_up_challenge_id?: string;
  passkey_assertion?: PasskeyAssertionPayload;
}

export interface DecideApprovalResponse {
  ok: boolean;
  approval_id: string;
  state: ApprovalState;
  audit_id?: string;
  receipt?: Record<string, unknown>;
}

export async function listApprovals(
  options: RemoteClientOptions = {},
  query?: { state?: ApprovalState | "all"; limit?: number },
): Promise<ListApprovalsResponse> {
  const qs = new URLSearchParams();
  if (query?.state) qs.set("state", query.state);
  if (query?.limit && query.limit > 0) qs.set("limit", String(Math.floor(query.limit)));
  const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
  return requestHubJson<ListApprovalsResponse>(options, `/v1/approvals${suffix}`, {
    method: "GET",
  });
}

export async function getApproval(
  options: RemoteClientOptions,
  approvalId: string,
  query?: { waitSeconds?: number },
): Promise<RemoteApprovalRequest> {
  const id = assertSafePathSegment(approvalId, "approval_id");
  const qs = new URLSearchParams();
  if (query?.waitSeconds && query.waitSeconds > 0) {
    qs.set("wait", `${Math.floor(query.waitSeconds)}s`);
  }
  const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
  return requestHubJson<RemoteApprovalRequest>(options, `/v1/approvals/${id}${suffix}`, {
    method: "GET",
  });
}

export async function decideApproval(
  options: RemoteClientOptions,
  req: DecideApprovalRequest,
): Promise<DecideApprovalResponse> {
  const id = assertSafePathSegment(req.approval_id, "approval_id");
  const body: Record<string, unknown> = {
    decision: req.decision,
  };
  if (req.reason?.trim()) body.reason = req.reason.trim();
  if (req.summary_hash?.trim()) body.summary_hash = req.summary_hash.trim();
  if (req.step_up_token?.trim()) {
    body.step_up_token = req.step_up_token.trim();
  } else if (req.passkey_assertion) {
    const finished = await finishPasskeyStepUp(options, {
      challenge_id: req.step_up_challenge_id,
      credential: req.passkey_assertion,
    });
    body.step_up_token = finished.step_up_token;
  }
  return requestHubJson<DecideApprovalResponse>(options, `/v1/approvals/${id}/decide`, {
    method: "POST",
    body,
  });
}

// ---- Remote Agent Nodes (`/v1/agents/nodes`) ----

export type AgentNodeStatus = "online" | "busy" | "offline";

export interface AgentNode {
  node_id: string;
  agent_key_id: string;
  agent_name: string;
  hostname: string;
  version?: string;
  capabilities: string[];
  status: AgentNodeStatus;
  current_task?: string;
  client_ip?: string;
  network_zone?: NetworkZone | string;
  last_heartbeat_at: string;
  created_at?: string;
}

export interface ListAgentNodesResponse {
  nodes: AgentNode[];
}

export async function listAgentNodes(
  options: RemoteClientOptions = {},
): Promise<ListAgentNodesResponse> {
  return requestHubJson<ListAgentNodesResponse>(options, "/v1/agents/nodes", { method: "GET" });
}

// ---- Financial Routines (`/v1/routines/*`) ----

export type RoutineExecutor = "builtin" | "remote_agent";
export type RoutineTrigger = "cron" | "event" | "manual";
export type RoutineTemplateKey =
  | "daily_spend_brief"
  | "daily_brief"
  | "weekly_subscription_alert"
  | "anomaly_patrol"
  | "import_auto_draft_categorize"
  | "import_auto_classify"
  | "custom";
export type RoutineRunStatus = "queued" | "running" | "succeeded" | "failed" | "cancelled";

export interface AgentRoutine {
  routine_id: string;
  name: string;
  template: RoutineTemplateKey | string;
  trigger: RoutineTrigger;
  cron_expr?: string;
  event_type?: string;
  executor: RoutineExecutor;
  agent_key_id?: string;
  prompt?: string;
  enabled: boolean;
  last_run_at?: string;
  next_run_at?: string;
  last_status?: RoutineRunStatus;
  created_at: string;
  updated_at?: string;
}

export interface AgentRoutineRun {
  run_id: string;
  routine_id: string;
  routine_name?: string;
  executor: RoutineExecutor;
  agent_key_id?: string;
  node_id?: string;
  status: RoutineRunStatus;
  summary?: string;
  output?: Record<string, unknown>;
  audit_id?: string;
  error?: string;
  started_at: string;
  finished_at?: string;
  duration_ms?: number;
}

export interface ListRoutinesResponse {
  routines: AgentRoutine[];
}

export interface ListRoutineRunsResponse {
  runs: AgentRoutineRun[];
}

export interface CreateRoutineRequest {
  name: string;
  template: RoutineTemplateKey | string;
  trigger: RoutineTrigger;
  cron_expr?: string;
  event_type?: string;
  executor: RoutineExecutor;
  agent_key_id?: string;
  prompt?: string;
  enabled?: boolean;
}

export interface UpdateRoutineRequest {
  name?: string;
  trigger?: RoutineTrigger;
  cron_expr?: string;
  event_type?: string;
  executor?: RoutineExecutor;
  agent_key_id?: string;
  prompt?: string;
  enabled?: boolean;
}

export async function listRoutines(
  options: RemoteClientOptions = {},
): Promise<ListRoutinesResponse> {
  return requestHubJson<ListRoutinesResponse>(options, "/v1/routines", { method: "GET" });
}

export async function createRoutine(
  options: RemoteClientOptions,
  req: CreateRoutineRequest,
): Promise<AgentRoutine> {
  const body: Record<string, unknown> = {
    name: req.name.trim(),
    template: req.template,
    trigger: req.trigger,
    executor: req.executor,
  };
  if (req.cron_expr?.trim()) body.cron_expr = req.cron_expr.trim();
  if (req.event_type?.trim()) body.event_type = req.event_type.trim();
  if (req.agent_key_id?.trim()) body.agent_key_id = req.agent_key_id.trim();
  if (req.prompt?.trim()) body.prompt = req.prompt.trim();
  if (req.enabled !== undefined) body.enabled = req.enabled;
  return requestHubJson<AgentRoutine>(options, "/v1/routines", { method: "POST", body });
}

export async function updateRoutine(
  options: RemoteClientOptions,
  routineId: string,
  req: UpdateRoutineRequest,
): Promise<AgentRoutine> {
  const id = assertSafePathSegment(routineId, "routine_id");
  const body: Record<string, unknown> = {};
  if (req.name !== undefined) body.name = req.name.trim();
  if (req.trigger !== undefined) body.trigger = req.trigger;
  if (req.cron_expr !== undefined) body.cron_expr = req.cron_expr.trim();
  if (req.event_type !== undefined) body.event_type = req.event_type.trim();
  if (req.executor !== undefined) body.executor = req.executor;
  if (req.agent_key_id !== undefined) body.agent_key_id = req.agent_key_id.trim();
  if (req.prompt !== undefined) body.prompt = req.prompt.trim();
  if (req.enabled !== undefined) body.enabled = req.enabled;
  return requestHubJson<AgentRoutine>(options, `/v1/routines/${id}`, { method: "PATCH", body });
}

export async function deleteRoutine(
  options: RemoteClientOptions,
  routineId: string,
): Promise<{ ok: boolean; routine_id: string }> {
  const id = assertSafePathSegment(routineId, "routine_id");
  return requestHubJson<{ ok: boolean; routine_id: string }>(options, `/v1/routines/${id}`, {
    method: "DELETE",
  });
}

export async function triggerRoutineRun(
  options: RemoteClientOptions,
  routineId: string,
): Promise<AgentRoutineRun> {
  const id = assertSafePathSegment(routineId, "routine_id");
  return requestHubJson<AgentRoutineRun>(options, `/v1/routines/${id}/run`, {
    method: "POST",
    body: {},
  });
}

export async function pauseRoutine(
  options: RemoteClientOptions,
  routineId: string,
): Promise<AgentRoutine> {
  const id = assertSafePathSegment(routineId, "routine_id");
  return requestHubJson<AgentRoutine>(options, `/v1/routines/${id}/pause`, {
    method: "POST",
    body: {},
  });
}

export async function resumeRoutine(
  options: RemoteClientOptions,
  routineId: string,
): Promise<AgentRoutine> {
  const id = assertSafePathSegment(routineId, "routine_id");
  return requestHubJson<AgentRoutine>(options, `/v1/routines/${id}/resume`, {
    method: "POST",
    body: {},
  });
}

export async function listRoutineRuns(
  options: RemoteClientOptions = {},
  query?: { routine_id?: string; limit?: number },
): Promise<ListRoutineRunsResponse> {
  const qs = new URLSearchParams();
  if (query?.routine_id?.trim()) qs.set("routine_id", query.routine_id.trim());
  if (query?.limit && query.limit > 0) qs.set("limit", String(Math.floor(query.limit)));
  const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
  return requestHubJson<ListRoutineRunsResponse>(options, `/v1/routines/runs${suffix}`, {
    method: "GET",
  });
}

// ---- Unified Ingress Tokens (`/v1/ingress/tokens`) ----

export type IngressScope = "widgets:read" | "capture:pending" | "capture:confirm";
export type IngressSource = "ios_shortcut" | "feishu" | "telegram" | "webhook" | "browser_clip";

export interface IngressToken {
  token_id: string;
  label: string;
  scopes: IngressScope[];
  force_masked: boolean;
  allowed_zones?: NetworkZone[];
  source_hint?: IngressSource | string;
  status: string;
  created_by_device_id?: string;
  created_at: string;
  expires_at?: string;
  last_used_at?: string;
  last_ip?: string;
  revoked_at?: string;
}

export interface ListIngressTokensResponse {
  tokens: IngressToken[];
}

export interface CreateIngressTokenRequest {
  label: string;
  scopes?: IngressScope[];
  force_masked?: boolean;
  ttl_days?: number;
  allowed_zones?: NetworkZone[];
  source_hint?: IngressSource | string;
}

export interface CreateIngressTokenResponse extends IngressToken {
  /** One-time plaintext `yst_*` token; never returned again. */
  token: string;
}

export async function listIngressTokens(
  options: RemoteClientOptions = {},
): Promise<ListIngressTokensResponse> {
  return requestHubJson<ListIngressTokensResponse>(options, "/v1/ingress/tokens", {
    method: "GET",
  });
}

export async function createIngressToken(
  options: RemoteClientOptions,
  req: CreateIngressTokenRequest,
): Promise<CreateIngressTokenResponse> {
  const body: Record<string, unknown> = {
    label: req.label.trim(),
  };
  if (req.scopes) body.scopes = req.scopes;
  if (req.force_masked !== undefined) body.force_masked = req.force_masked;
  if (req.ttl_days !== undefined) body.ttl_days = req.ttl_days;
  if (req.allowed_zones) body.allowed_zones = req.allowed_zones;
  if (req.source_hint) body.source_hint = req.source_hint;
  return requestHubJson<CreateIngressTokenResponse>(options, "/v1/ingress/tokens", {
    method: "POST",
    body,
  });
}

export async function revokeIngressToken(
  options: RemoteClientOptions,
  tokenId: string,
): Promise<{ ok: boolean; token_id: string; status: string }> {
  const id = assertSafePathSegment(tokenId, "token_id");
  return requestHubJson<{ ok: boolean; token_id: string; status: string }>(
    options,
    `/v1/ingress/tokens/${id}/revoke`,
    { method: "POST", body: {} },
  );
}

// ---- Security Sentinel (`/v1/security/*`) ----

export interface SecurityPolicy {
  subject_id: string;
  subject_kind?: PrincipalKind;
  daily_quota: number;
  daily_used?: number;
  rpm_limit: number;
  allowed_zones: NetworkZone[];
  auto_trip_failures: number;
  require_passkey_for_c_level?: boolean;
  tripped?: boolean;
  updated_at?: string;
}

export type SecurityEventSeverity = "info" | "warning" | "critical";

export interface SecurityEvent {
  event_id: string;
  event_type: string;
  severity: SecurityEventSeverity;
  subject_id?: string;
  subject_kind?: PrincipalKind;
  actor_label?: string;
  network_zone?: NetworkZone | string;
  client_ip?: string;
  summary: string;
  created_at: string;
  metadata?: Record<string, unknown>;
}

export interface SecurityStatusResponse {
  kill_switch: boolean;
  require_passkey_for_c_level: boolean;
  active_sessions: number;
  online_agents: number;
  pending_approvals: number;
  active_guest_passes: number;
  tripped_keys: number;
  recent_alerts_24h: number;
}

export interface ListSecurityPoliciesResponse {
  policies: SecurityPolicy[];
}

export interface UpdateSecurityPolicyRequest {
  daily_quota?: number;
  rpm_limit?: number;
  allowed_zones?: NetworkZone[];
  auto_trip_failures?: number;
  require_passkey_for_c_level?: boolean;
  reset_trip?: boolean;
}

export interface ListSecurityEventsResponse {
  events: SecurityEvent[];
}

export interface EmergencyFreezeRequest {
  reason?: string;
  step_up_token?: string;
  step_up_challenge_id?: string;
  passkey_assertion?: PasskeyAssertionPayload;
  revoke_other_sessions?: boolean;
  pause_guest_passes?: boolean;
  pause_ingress_tokens?: boolean;
}

export interface EmergencyFreezeResponse {
  ok: boolean;
  kill_switch: boolean;
  revoked_sessions: number;
  paused_guest_passes: number;
  paused_ingress_tokens: number;
  frozen_at: string;
}

export async function getSecurityStatus(
  options: RemoteClientOptions = {},
): Promise<SecurityStatusResponse> {
  return requestHubJson<SecurityStatusResponse>(options, "/v1/security/status", {
    method: "GET",
  });
}

export async function listSecurityPolicies(
  options: RemoteClientOptions = {},
): Promise<ListSecurityPoliciesResponse> {
  return requestHubJson<ListSecurityPoliciesResponse>(options, "/v1/security/policies", {
    method: "GET",
  });
}

export async function updateSecurityPolicy(
  options: RemoteClientOptions,
  subjectId: string | undefined,
  req: UpdateSecurityPolicyRequest,
): Promise<SecurityPolicy> {
  const body: Record<string, unknown> = {};
  if (req.daily_quota !== undefined) body.daily_quota = req.daily_quota;
  if (req.rpm_limit !== undefined) body.rpm_limit = req.rpm_limit;
  if (req.allowed_zones !== undefined) body.allowed_zones = req.allowed_zones;
  if (req.auto_trip_failures !== undefined) body.auto_trip_failures = req.auto_trip_failures;
  if (req.require_passkey_for_c_level !== undefined) {
    body.require_passkey_for_c_level = req.require_passkey_for_c_level;
  }
  if (req.reset_trip !== undefined) body.reset_trip = req.reset_trip;
  const path =
    subjectId && subjectId.trim()
      ? `/v1/security/policies/${assertSafePathSegment(subjectId, "subject_id")}`
      : "/v1/security/policies";
  return requestHubJson<SecurityPolicy>(options, path, {
    method: "PUT",
    body,
  });
}

export async function listSecurityEvents(
  options: RemoteClientOptions = {},
  query?: { limit?: number; severity?: SecurityEventSeverity },
): Promise<ListSecurityEventsResponse> {
  const qs = new URLSearchParams();
  if (query?.limit && query.limit > 0) qs.set("limit", String(Math.floor(query.limit)));
  if (query?.severity) qs.set("severity", query.severity);
  const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
  return requestHubJson<ListSecurityEventsResponse>(options, `/v1/security/events${suffix}`, {
    method: "GET",
  });
}

export async function triggerEmergencyFreeze(
  options: RemoteClientOptions = {},
  req?: EmergencyFreezeRequest,
): Promise<EmergencyFreezeResponse> {
  const body: Record<string, unknown> = {};
  if (req?.reason?.trim()) body.reason = req.reason.trim();
  if (req?.step_up_token?.trim()) {
    body.step_up_token = req.step_up_token.trim();
  } else if (req?.passkey_assertion) {
    const finished = await finishPasskeyStepUp(options, {
      challenge_id: req.step_up_challenge_id,
      credential: req.passkey_assertion,
    });
    body.step_up_token = finished.step_up_token;
  }
  if (req?.revoke_other_sessions !== undefined) {
    body.revoke_other_sessions = req.revoke_other_sessions;
  }
  if (req?.pause_guest_passes !== undefined) body.pause_guest_passes = req.pause_guest_passes;
  if (req?.pause_ingress_tokens !== undefined) {
    body.pause_ingress_tokens = req.pause_ingress_tokens;
  }
  return requestHubJson<EmergencyFreezeResponse>(options, "/v1/security/emergency-freeze", {
    method: "POST",
    body,
  });
}

// ---- Scoped Guest Passes (`/v1/guest-passes/*`) ----

export type GuestPassStatus = "active" | "expired" | "exhausted" | "revoked" | "paused";

export interface GuestPassRedaction {
  mask_merchant?: boolean;
  mask_notes?: boolean;
  mask_card_digits?: boolean;
}

export interface GuestPass {
  pass_id: string;
  label: string;
  profile_id: string;
  account_ids: string[];
  redaction?: GuestPassRedaction;
  redact_merchants?: boolean;
  redact_notes?: boolean;
  redact_card_digits?: boolean;
  allowed_zones?: NetworkZone[];
  max_uses: number;
  used_count?: number;
  use_count?: number;
  status: GuestPassStatus;
  created_at: string;
  expires_at: string;
  last_used_at?: string;
  revoked_at?: string;
}

export interface ListGuestPassesResponse {
  passes: GuestPass[];
}

export interface CreateGuestPassRequest {
  label: string;
  profile_id?: string;
  account_ids?: string[];
  ttl_hours?: number;
  expires_at?: string;
  max_uses?: number;
  redaction?: GuestPassRedaction;
  redact_merchants?: boolean;
  redact_notes?: boolean;
  redact_card_digits?: boolean;
  allowed_zones?: NetworkZone[];
}

export interface CreateGuestPassResponse extends GuestPass {
  /** One-time plaintext `ysg_*` guest pass token; never returned again. */
  token: string;
  share_url?: string;
}

export async function listGuestPasses(
  options: RemoteClientOptions = {},
): Promise<ListGuestPassesResponse> {
  return requestHubJson<ListGuestPassesResponse>(options, "/v1/guest-passes", {
    method: "GET",
  });
}

export async function createGuestPass(
  options: RemoteClientOptions,
  req: CreateGuestPassRequest,
): Promise<CreateGuestPassResponse> {
  const body: Record<string, unknown> = {
    label: req.label.trim(),
  };
  if (req.ttl_hours !== undefined) body.ttl_hours = req.ttl_hours;
  if (req.expires_at?.trim()) body.expires_at = req.expires_at.trim();
  if (req.profile_id?.trim()) body.profile_id = req.profile_id.trim();
  if (req.account_ids) body.account_ids = req.account_ids;
  if (req.max_uses !== undefined) body.max_uses = req.max_uses;
  if (req.redaction) body.redaction = req.redaction;
  if (req.redact_merchants !== undefined) body.redact_merchants = req.redact_merchants;
  if (req.redact_notes !== undefined) body.redact_notes = req.redact_notes;
  if (req.redact_card_digits !== undefined) body.redact_card_digits = req.redact_card_digits;
  if (req.allowed_zones) body.allowed_zones = req.allowed_zones;
  return requestHubJson<CreateGuestPassResponse>(options, "/v1/guest-passes", {
    method: "POST",
    body,
  });
}

export async function revokeGuestPass(
  options: RemoteClientOptions,
  passId: string,
): Promise<{ ok: boolean; pass_id: string; status: string }> {
  const id = assertSafePathSegment(passId, "pass_id");
  return requestHubJson<{ ok: boolean; pass_id: string; status: string }>(
    options,
    `/v1/guest-passes/${id}/revoke`,
    { method: "POST", body: {} },
  );
}
