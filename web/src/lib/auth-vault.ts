/**
 * 令牌托管模块（严禁写入 localStorage / sessionStorage）：
 * - access_token 仅驻留本模块私有内存闭包，不暴露给 React 状态、DOM 或 window。
 * - refresh_token 优先通过桌面端后端绑定（MyGo Keychain 服务）持久化，前端仅持有不透明引用 refreshRef。
 * - 若当前处于纯浏览器预览或桌面端尚未注册 Keychain 绑定，降级为「仅本次会话的私有内存 Map 托管」，
 *   同样返回不透明引用 mem_ref_*，刷新页面即失效，绝不回退到 Web Storage。
 */

export type RefreshCustodyMode = "keychain" | "memory_fallback";

export interface StoredSessionTokensInput {
  userId: string;
  deviceId: string;
  sessionId: string;
  accessToken: string;
  accessExpiresAt: string;
  refreshToken: string;
  refreshExpiresAt: string;
}

export interface StoredTokenReceipt {
  refreshRef: string;
  custody: RefreshCustodyMode;
}

interface MyGoKeychainRuntime {
  preview?: boolean;
  call?: (method: string, ...args: unknown[]) => Promise<unknown>;
}

// ---- 私有内存态：不挂 globalThis，不落磁盘，不暴露给 UI 组件 ----
let memoryAccessToken: string | null = null;
let memoryAccessExpiresAtMs = 0;
const volatileRefreshMap = new Map<string, string>();

const KEYCHAIN_STORE_METHODS = ["Auth.StoreRefreshToken", "Keychain.StoreRefreshToken"] as const;
const KEYCHAIN_LOAD_METHODS = ["Auth.LoadRefreshToken", "Keychain.LoadRefreshToken"] as const;
const KEYCHAIN_DELETE_METHODS = ["Auth.DeleteRefreshToken", "Keychain.DeleteRefreshToken"] as const;

function getNativeRuntime(): MyGoKeychainRuntime | null {
  const rt = (globalThis as { mygo?: MyGoKeychainRuntime }).mygo;
  if (!rt || rt.preview || typeof rt.call !== "function") {
    return null;
  }
  return rt;
}

function makeOpaqueHandle(prefix: string): string {
  const bytes = new Uint8Array(8);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}${hex}`;
}

function parseTimestampMs(iso: string): number {
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function tryNativeCall(
  methods: readonly string[],
  args: unknown[],
): Promise<{ ok: true; value: unknown } | { ok: false }> {
  const rt = getNativeRuntime();
  if (!rt?.call) return { ok: false };
  for (const method of methods) {
    try {
      const value = await rt.call(method, ...args);
      return { ok: true, value };
    } catch {
      // 绑定尚未注册或方法名不匹配时尝试下一个候选名；最终安全降级为内存托管
    }
  }
  return { ok: false };
}

/**
 * 保存新签发的 access_token 与 refresh_token，只向前端返回不透明引用 refreshRef。
 * 调用方在收到返回后应丢弃原始响应中的明文令牌。
 */
export async function storeSessionTokens(
  input: StoredSessionTokensInput,
): Promise<StoredTokenReceipt> {
  memoryAccessToken = input.accessToken;
  memoryAccessExpiresAtMs = parseTimestampMs(input.accessExpiresAt);

  const nativePayload = {
    user_id: input.userId,
    device_id: input.deviceId,
    session_id: input.sessionId,
    refresh_token: input.refreshToken,
    refresh_expires_at: input.refreshExpiresAt,
  };
  const nativeRes = await tryNativeCall(KEYCHAIN_STORE_METHODS, [nativePayload]);
  if (nativeRes.ok) {
    const raw = nativeRes.value;
    let ref = `kc_ref:yunshu.sync:${input.userId}:${input.deviceId}`;
    if (typeof raw === "string" && raw.trim()) {
      ref = raw.trim();
    } else if (
      raw &&
      typeof raw === "object" &&
      "ref" in raw &&
      typeof (raw as { ref?: unknown }).ref === "string" &&
      (raw as { ref: string }).ref.trim()
    ) {
      ref = (raw as { ref: string }).ref.trim();
    }
    // 清理可能遗留的会话内存托管条目
    volatileRefreshMap.clear();
    return { refreshRef: ref, custody: "keychain" };
  }

  // 未检测到桌面端 Keychain 绑定时，严格使用会话内私有内存托管（绝不落 localStorage）
  volatileRefreshMap.clear();
  const handle = makeOpaqueHandle("mem_ref_");
  volatileRefreshMap.set(handle, input.refreshToken);
  return { refreshRef: handle, custody: "memory_fallback" };
}

/** 仅供 auth-client 内部附带 Authorization: Bearer 头使用 */
export function readMemoryAccessToken(nowMs = Date.now()): {
  token: string | null;
  expired: boolean;
} {
  if (!memoryAccessToken) {
    return { token: null, expired: false };
  }
  // 预留 10 秒时钟偏斜提前触发刷新
  const expired = memoryAccessExpiresAtMs > 0 && nowMs >= memoryAccessExpiresAtMs - 10_000;
  return { token: memoryAccessToken, expired };
}

/** 仅供测试/状态探测使用（布尔值，绝不返回令牌文本） */
export function hasMemoryAccessToken(): boolean {
  return memoryAccessToken !== null;
}

/** 仅清空内存 access_token（例如断网降级为只读本地时冻结远端凭据） */
export function clearMemoryAccessToken(): void {
  memoryAccessToken = null;
  memoryAccessExpiresAtMs = 0;
}

/**
 * 仅供 auth-client 在 POST /v1/auth/refresh 时按引用取回 refresh_token。
 * 若桌面端后端提供了 Keychain 读取绑定，则通过该绑定解析；否则从私有内存 Map 解析。
 */
export async function resolveRefreshTokenByRef(refreshRef: string | null): Promise<string | null> {
  if (!refreshRef) return null;
  if (refreshRef.startsWith("mem_ref_")) {
    return volatileRefreshMap.get(refreshRef) ?? null;
  }
  const nativeRes = await tryNativeCall(KEYCHAIN_LOAD_METHODS, [refreshRef]);
  if (!nativeRes.ok) return null;
  if (typeof nativeRes.value === "string" && nativeRes.value.trim()) {
    return nativeRes.value.trim();
  }
  if (
    nativeRes.value &&
    typeof nativeRes.value === "object" &&
    "refresh_token" in nativeRes.value &&
    typeof (nativeRes.value as { refresh_token?: unknown }).refresh_token === "string"
  ) {
    return (nativeRes.value as { refresh_token: string }).refresh_token;
  }
  return null;
}

/** 彻底清除内存 access_token 与 Keychain / 内存中的 refresh_token */
export async function clearSessionTokens(refreshRef: string | null): Promise<void> {
  clearMemoryAccessToken();
  if (refreshRef && refreshRef.startsWith("mem_ref_")) {
    volatileRefreshMap.delete(refreshRef);
  }
  volatileRefreshMap.clear();
  if (refreshRef && !refreshRef.startsWith("mem_ref_")) {
    await tryNativeCall(KEYCHAIN_DELETE_METHODS, [refreshRef]);
  }
}

/** 供界面展示的安全脱敏引用标签 */
export function formatRefreshRefLabel(
  refreshRef: string | null,
  custody: RefreshCustodyMode | null,
): string {
  if (!refreshRef) return "—";
  if (custody === "keychain") {
    const tail = refreshRef.length > 26 ? `${refreshRef.slice(0, 22)}…` : refreshRef;
    return `Keychain 托管（${tail}）`;
  }
  return `仅本次会话内存托管（${refreshRef}）`;
}
