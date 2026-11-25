/**
 * 端到端加密密钥封装与凭证校验（严格对齐 server/internal/auth/auth.go 与 weakpasswords.go）：
 * - 密码长度 >= 10 字符（按 Unicode 码点），<= 72 UTF-8 字节（bcrypt 上限）
 * - 拒绝全相同字符、连续 ASCII 序列、包含邮箱或邮箱用户名
 * - 注册时在本机派生 KEK（PBKDF2-SHA256）并用 AES-256-GCM 封装随机 256-bit DEK，
 *   服务端仅存储密文 wrapped_data_key 与 kdf_params，无法解密账本数据。
 */

export const MIN_PASSWORD_CHARS = 10;
export const MAX_PASSWORD_UTF8_BYTES = 72;
export const MAX_EMAIL_LENGTH = 254;
export const MAX_DEVICE_NAME_LENGTH = 64;

const PBKDF2_ITERATIONS = 210_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const DEK_BYTES = 32;

const textEncoder = new TextEncoder();

export interface PasswordRuleCheck {
  id: "min_length" | "max_bytes" | "not_repeated" | "not_sequential" | "not_contains_email";
  label: string;
  passed: boolean;
}

export interface WrappedKeyBundle {
  wrappedDataKey: string;
  kdfParams: {
    alg: "pbkdf2-sha256";
    iterations: number;
    salt: string;
    key_len: number;
    wrap: "aes-256-gcm";
  };
}

/** Unicode 码点长度（对齐 Go utf8.RuneCountInString） */
export function charLength(value: string): number {
  return Array.from(value).length;
}

/** UTF-8 字节长度（对齐 Go len(password) <= 72） */
export function utf8ByteLength(value: string): number {
  return textEncoder.encode(value).byteLength;
}

/** 归一化邮箱（去首尾空白 + 转小写） */
export function normalizeEmailInput(raw: string): string {
  return raw.trim().toLowerCase();
}

/** 邮箱格式校验（对齐 server/internal/auth/auth.go::NormalizeEmail），返回具体中文错误或 null */
export function validateEmail(raw: string): string | null {
  const trimmed = normalizeEmailInput(raw);
  if (!trimmed) {
    return "请输入邮箱地址";
  }
  if (trimmed.length > MAX_EMAIL_LENGTH) {
    return `邮箱地址长度不能超过 ${MAX_EMAIL_LENGTH} 个字符`;
  }
  if (/[\s\r\n\t]/.test(trimmed)) {
    return "邮箱地址不能包含空格或换行符";
  }
  const at = trimmed.lastIndexOf("@");
  if (at <= 0 || at >= trimmed.length - 1 || trimmed.indexOf("@") !== at) {
    return "请输入有效的邮箱格式，例如 name@example.com";
  }
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) {
    return "邮箱用户名格式不正确，不能以句点开头、结尾或连续出现";
  }
  if (
    !domain.includes(".") ||
    domain.startsWith(".") ||
    domain.endsWith(".") ||
    domain.includes("..")
  ) {
    return "邮箱域名格式不正确，需包含有效域名后缀（如 .com / .app）";
  }
  if (!/^[a-z0-9._%+-]+$/.test(local) || !/^[a-z0-9.-]+$/.test(domain)) {
    return "邮箱包含不支持的字符，请检查是否误输入了中文标点";
  }
  return null;
}

function isAllSameChar(lower: string): boolean {
  const chars = Array.from(lower);
  if (chars.length === 0) return false;
  return chars.every((c) => c === chars[0]);
}

function isSequentialAscii(lower: string): boolean {
  if (lower.length < 4) return false;
  let asc = true;
  let desc = true;
  for (let i = 1; i < lower.length; i++) {
    const prev = lower.charCodeAt(i - 1);
    const curr = lower.charCodeAt(i);
    if (prev > 127 || curr > 127) return false;
    const isDigitWrapAsc = prev === 57 && curr === 48; // '9' -> '0' (e.g. 1234567890)
    const isDigitWrapDesc = prev === 48 && curr === 57; // '0' -> '9' (e.g. 0987654321)
    if (curr !== prev + 1 && !isDigitWrapAsc) asc = false;
    if (curr !== prev - 1 && !isDigitWrapDesc) desc = false;
  }
  return asc || desc;
}

function containsEmailPart(lowerPassword: string, normalizedEmail: string): {
  containsFull: boolean;
  containsLocal: boolean;
} {
  if (!normalizedEmail) {
    return { containsFull: false, containsLocal: false };
  }
  if (lowerPassword.includes(normalizedEmail)) {
    return { containsFull: true, containsLocal: true };
  }
  const at = normalizedEmail.indexOf("@");
  if (at >= 4) {
    const local = normalizedEmail.slice(0, at);
    if (lowerPassword.includes(local)) {
      return { containsFull: false, containsLocal: true };
    }
  }
  return { containsFull: false, containsLocal: false };
}

/** 注册密码实时规则清单（供表单内联提示） */
export function evaluatePasswordRules(password: string, email: string): PasswordRuleCheck[] {
  const chars = charLength(password);
  const bytes = utf8ByteLength(password);
  const lower = password.trim().toLowerCase();
  const normalizedEmail = normalizeEmailInput(email);
  const emailHit = lower.length > 0 ? containsEmailPart(lower, normalizedEmail) : { containsFull: false, containsLocal: false };

  return [
    {
      id: "min_length",
      label: `至少 ${MIN_PASSWORD_CHARS} 个字符（当前 ${chars}）`,
      passed: chars >= MIN_PASSWORD_CHARS,
    },
    {
      id: "max_bytes",
      label: `不超过 ${MAX_PASSWORD_UTF8_BYTES} 字节 UTF-8（当前 ${bytes}）`,
      passed: bytes > 0 && bytes <= MAX_PASSWORD_UTF8_BYTES,
    },
    {
      id: "not_repeated",
      label: "非单一重复字符",
      passed: lower.length > 0 && !isAllSameChar(lower),
    },
    {
      id: "not_sequential",
      label: "非连续递增/递减序列",
      passed: lower.length > 0 && !isSequentialAscii(lower),
    },
    {
      id: "not_contains_email",
      label: "不包含邮箱地址或前缀",
      passed: lower.length > 0 && !emailHit.containsFull && !emailHit.containsLocal,
    },
  ];
}

/** 注册密码校验（对齐 server/internal/auth/weakpasswords.go::ValidatePassword） */
export function validateRegisterPassword(password: string, email: string): string | null {
  if (!password) {
    return "请设置主密码";
  }
  const chars = charLength(password);
  if (chars < MIN_PASSWORD_CHARS) {
    return `主密码至少需要 ${MIN_PASSWORD_CHARS} 个字符（当前仅 ${chars} 个字符）`;
  }
  const bytes = utf8ByteLength(password);
  if (bytes > MAX_PASSWORD_UTF8_BYTES) {
    return `主密码 UTF-8 长度超出 ${MAX_PASSWORD_UTF8_BYTES} 字节上限（当前 ${bytes} 字节），请适当缩短`;
  }
  const lower = password.trim().toLowerCase();
  if (isAllSameChar(lower)) {
    return "主密码不能由单一重复字符组成";
  }
  if (isSequentialAscii(lower)) {
    return "主密码不能使用连续递增或递减字符序列（如 1234567890 / abcdefghij）";
  }
  const normalizedEmail = normalizeEmailInput(email);
  const emailHit = containsEmailPart(lower, normalizedEmail);
  if (emailHit.containsFull) {
    return "主密码不能包含你的邮箱地址";
  }
  if (emailHit.containsLocal) {
    return "主密码不能包含你的邮箱用户名";
  }
  return null;
}

/** 登录密码校验 */
export function validateLoginPassword(password: string): string | null {
  if (!password) {
    return "请输入登录密码";
  }
  if (utf8ByteLength(password) > MAX_PASSWORD_UTF8_BYTES) {
    return `密码超出 ${MAX_PASSWORD_UTF8_BYTES} 字节上限，请检查是否误粘贴了多余内容`;
  }
  return null;
}

/** 设备名校验（可选；为空时由客户端自动填充默认设备名） */
export function validateDeviceName(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length > MAX_DEVICE_NAME_LENGTH) {
    return `设备名称不能超过 ${MAX_DEVICE_NAME_LENGTH} 个字符`;
  }
  return null;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function deriveAesKeyFromPassword(
  password: string,
  salt: Uint8Array,
  iterations: number,
  usages: KeyUsage[],
): Promise<CryptoKey> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("当前运行环境不支持 WebCrypto（需要安全上下文 localhost/HTTPS 或桌面端绑定）");
  }
  const baseKey = await subtle.importKey(
    "raw",
    toArrayBuffer(textEncoder.encode(password)),
    { name: "PBKDF2" },
    false,
    ["deriveKey"],
  );
  return subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: toArrayBuffer(salt),
      iterations,
      hash: "SHA-256",
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    usages,
  );
}

/**
 * 为新注册账号生成本机随机 256-bit 数据密钥，并用主密码派生的 KEK 通过 AES-256-GCM 封装。
 * 封装完毕立即覆写明文 DEK 字节，服务端只接收密文 wrapped_data_key。
 */
export async function wrapNewDataKey(password: string): Promise<WrappedKeyBundle> {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi?.subtle || !cryptoApi.getRandomValues) {
    throw new Error("当前运行环境缺少 WebCrypto 加密支持，无法安全生成端到端密钥");
  }
  const salt = new Uint8Array(SALT_BYTES);
  const iv = new Uint8Array(IV_BYTES);
  const dek = new Uint8Array(DEK_BYTES);
  cryptoApi.getRandomValues(salt);
  cryptoApi.getRandomValues(iv);
  cryptoApi.getRandomValues(dek);

  try {
    const kek = await deriveAesKeyFromPassword(password, salt, PBKDF2_ITERATIONS, ["encrypt"]);
    const cipherBuf = await cryptoApi.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      kek,
      toArrayBuffer(dek),
    );
    const cipherBytes = new Uint8Array(cipherBuf);
    const combined = new Uint8Array(iv.length + cipherBytes.length);
    combined.set(iv, 0);
    combined.set(cipherBytes, iv.length);

    return {
      wrappedDataKey: `v1:aes256gcm:${bytesToBase64(combined)}`,
      kdfParams: {
        alg: "pbkdf2-sha256",
        iterations: PBKDF2_ITERATIONS,
        salt: bytesToBase64(salt),
        key_len: DEK_BYTES,
        wrap: "aes-256-gcm",
      },
    };
  } finally {
    dek.fill(0);
  }
}

/** 校验解包能力（用于测试端到端封装的可解性与错密码拒绝） */
export async function unwrapDataKey(
  password: string,
  wrappedDataKey: string,
  kdfParams: { iterations: number; salt: string },
): Promise<Uint8Array> {
  const prefix = "v1:aes256gcm:";
  if (!wrappedDataKey.startsWith(prefix)) {
    throw new Error("不支持的 wrapped_data_key 格式");
  }
  const combined = base64ToBytes(wrappedDataKey.slice(prefix.length));
  if (combined.length <= IV_BYTES) {
    throw new Error("wrapped_data_key 密文长度不足");
  }
  const iv = combined.slice(0, IV_BYTES);
  const ciphertext = combined.slice(IV_BYTES);
  const salt = base64ToBytes(kdfParams.salt);
  const kek = await deriveAesKeyFromPassword(password, salt, kdfParams.iterations, ["decrypt"]);
  const plainBuf = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv) },
    kek,
    toArrayBuffer(ciphertext),
  );
  return new Uint8Array(plainBuf);
}
