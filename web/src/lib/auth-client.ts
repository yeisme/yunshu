/**
 * 云枢认证与同步状态客户端，直接对接 server/ 已实现的 /v1/auth/* 与 /v1/sync/state 端点：
 * - POST /v1/auth/register
 * - POST /v1/auth/login
 * - POST /v1/auth/refresh
 * - POST /v1/auth/logout
 * - POST /v1/auth/email-tokens/consume
 * - GET  /v1/sync/state
 *
 * 严格遵循服务端 DecodeJSON 的 DisallowUnknownFields() 契约，且零明文令牌落 localStorage。
 */

import { isMyGo } from "mygo-runtime";
import { SyncProxy, type RelayResponse } from "@/mygo";

export interface HubDevice {
  device_id: string;
  device_name: string;
  platform: string;
  status: string;
  created_at: string;
  last_seen_at?: string;
  revoked_at?: string;
  current: boolean;
}

export interface HubSession {
  session_id: string;
  device_id: string;
  device_name?: string;
  status: string;
  created_at: string;
  expires_at: string;
  revoked_at?: string;
  current: boolean;
}
import { normalizeEmailInput, wrapNewDataKey } from "./auth-crypto";
import {
  clearSessionTokens,
  readMemoryAccessToken,
  resolveRefreshTokenByRef,
  storeSessionTokens,
  type RefreshCustodyMode,
} from "./auth-vault";

export type AuthFieldKey = "email" | "password" | "confirmPassword" | "deviceName" | "token" | "ackNoRecovery";

export class AuthClientError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryable: boolean;
  readonly isNetworkError: boolean;
  readonly field?: AuthFieldKey;
  readonly lockedUntil?: string;
  readonly retryAfterSeconds?: number;

  constructor(opts: {
    code: string;
    message: string;
    status?: number;
    retryable?: boolean;
    isNetworkError?: boolean;
    field?: AuthFieldKey;
    lockedUntil?: string;
    retryAfterSeconds?: number;
  }) {
    super(opts.message);
    this.name = "AuthClientError";
    this.code = opts.code;
    this.status = opts.status ?? 0;
    this.retryable = opts.retryable ?? false;
    this.isNetworkError = opts.isNetworkError ?? false;
    this.field = opts.field;
    this.lockedUntil = opts.lockedUntil;
    this.retryAfterSeconds = opts.retryAfterSeconds;
  }
}

export interface ServerRegisterResponse {
  user_id: string;
  email: string;
  wrapped_data_key: string;
  kdf_params: Record<string, unknown>;
  status: string;
  created_at: string;
}

interface ServerLoginResponse {
  user_id: string;
  device_id: string;
  session_id: string;
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  access_expires_at: string;
  refresh_expires_at: string;
  wrapped_data_key: string;
  kdf_params: Record<string, unknown>;
}

export interface ServerSyncStateResponse {
  user_id: string;
  server_seq: number;
  total_entities: number;
  active_entities: number;
  voided_entities: number;
  entity_counts: Record<string, number>;
  last_pushed_at: string | null;
  device_count: number;
}

export interface AuthenticatedSessionReceipt {
  userId: string;
  email: string;
  deviceId: string;
  deviceName: string;
  devicePlatform: string;
  sessionId: string;
  refreshRef: string;
  refreshCustody: RefreshCustodyMode;
  accessExpiresAt: string;
  lastSyncedAt: string | null;
  serverSeq: number | null;
  activeEntities: number | null;
  deviceCount: number | null;
}

interface ServerErrorEnvelope {
  request_id?: string;
  locked_until?: string;
  error?: {
    code?: string;
    message?: string;
    retryable?: boolean;
  };
}

export const DEFAULT_LOOPBACK_SERVER_URL = "http://127.0.0.1:8787";
const SERVER_ENDPOINT_PREF_KEY = "yunshu.sync.serverBaseUrl";
const REQUEST_TIMEOUT_MS = 12_000;

/**
 * 读取同步服务地址偏好（仅存非敏感回环 URL，不含任何令牌）。
 * 支持通过 URL 查询参数 ?authBase=... 覆盖（用于本地代理联调与 CDP 验收）。
 */
export function loadSyncServerBaseUrl(): string {
  if (typeof window !== "undefined") {
    try {
      const fromQuery = new URLSearchParams(window.location.search).get("authBase");
      if (fromQuery !== null) {
        return sanitizeBaseUrl(fromQuery);
      }
      const saved = window.localStorage.getItem(SERVER_ENDPOINT_PREF_KEY);
      if (saved !== null) {
        return sanitizeBaseUrl(saved);
      }
    } catch {
      // 忽略隐私模式或受限环境下的存储读取失败
    }
  }
  // 默认使用同源相对路径（适配桌面端/本地反向代理，无跨源预检问题）
  return "";
}

export function saveSyncServerBaseUrl(rawUrl: string): string {
  const cleaned = sanitizeBaseUrl(rawUrl);
  if (typeof window !== "undefined") {
    try {
      if (!cleaned) {
        window.localStorage.removeItem(SERVER_ENDPOINT_PREF_KEY);
      } else {
        window.localStorage.setItem(SERVER_ENDPOINT_PREF_KEY, cleaned);
      }
    } catch {
      // 忽略存储写入异常
    }
  }
  return cleaned;
}

export function sanitizeBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return trimmed.replace(/\/+$/, "");
}

export function validateServerBaseUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null; // 允许留空走同源代理 /v1/*
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "请输入有效的服务地址，例如 http://127.0.0.1:8787（或留空使用同源代理）";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "同步服务地址仅支持 http:// 或 https:// 协议";
  }
  return null;
}

/** 识别当前设备默认名称与服务端支持的 platform 枚举 */
export function detectCurrentDevice(): { deviceName: string; devicePlatform: string } {
  const mygoPlatform = (globalThis as { mygo?: { platform?: string; preview?: boolean } }).mygo?.platform ?? "";
  const isBrowserPreview = (globalThis as { mygo?: { preview?: boolean } }).mygo?.preview === true;
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";

  let devicePlatform = "macos";
  if (/darwin|mac/i.test(mygoPlatform) || /Macintosh|Mac OS X/i.test(ua)) {
    devicePlatform = "macos";
  } else if (/iphone|ipad|ios/i.test(mygoPlatform) || /iPhone|iPad/i.test(ua)) {
    devicePlatform = "ios";
  } else if (/android/i.test(mygoPlatform) || /Android/i.test(ua)) {
    devicePlatform = "android";
  } else if (/win/i.test(mygoPlatform) || /Windows/i.test(ua)) {
    devicePlatform = "windows";
  } else if (/linux/i.test(mygoPlatform) || /Linux/i.test(ua)) {
    devicePlatform = "linux";
  } else {
    devicePlatform = "other";
  }

  let deviceName = "Mac 桌面端";
  if (devicePlatform === "macos") {
    deviceName = isBrowserPreview ? "Mac（浏览器）" : "MacBook · 云枢";
  } else if (devicePlatform === "windows") {
    deviceName = isBrowserPreview ? "Windows（浏览器）" : "Windows · 云枢";
  } else if (devicePlatform === "linux") {
    deviceName = isBrowserPreview ? "Linux（浏览器）" : "Linux · 云枢";
  } else if (devicePlatform === "ios") {
    deviceName = "iPhone / iPad";
  } else if (devicePlatform === "android") {
    deviceName = "Android 设备";
  } else {
    deviceName = "云枢设备";
  }

  return { deviceName, devicePlatform };
}

function formatLockTime(iso: string | undefined, retryAfterSec?: number): string {
  if (iso) {
    const dt = new Date(iso);
    if (!Number.isNaN(dt.getTime())) {
      const hh = String(dt.getHours()).padStart(2, "0");
      const mm = String(dt.getMinutes()).padStart(2, "0");
      return `${hh}:${mm}`;
    }
  }
  if (retryAfterSec && retryAfterSec > 0) {
    const mins = Math.max(1, Math.ceil(retryAfterSec / 60));
    return `约 ${mins} 分钟后`;
  }
  return "15 分钟后";
}

/** 将服务端错误码与原始消息映射为具体、可操作的中文提示（绝不裸露底层英文堆栈） */
export function mapAuthServerError(
  status: number,
  body: ServerErrorEnvelope | null,
  retryAfterHeader: string | null,
  context: "register" | "login" | "refresh" | "logout" | "sync_state" | "reset_token" | "devices" | "sessions",
): AuthClientError {
  const code = body?.error?.code ?? `HTTP_${status}`;
  const rawMsg = (body?.error?.message ?? "").toLowerCase();
  const retryable = Boolean(body?.error?.retryable);
  const retryAfterNum = retryAfterHeader ? Number.parseInt(retryAfterHeader, 10) : NaN;
  const retryAfterSeconds = Number.isFinite(retryAfterNum) && retryAfterNum > 0 ? retryAfterNum : undefined;

  switch (code) {
    case "YUNSHU_EMAIL_EXISTS":
      return new AuthClientError({
        code,
        status,
        field: "email",
        message: "该邮箱已注册账号，请直接切换到「登录」或更换其他邮箱",
      });

    case "YUNSHU_WEAK_PASSWORD": {
      let detail = "主密码强度不足，请使用至少 10 个字符且包含不常见词组的长短语";
      if (rawMsg.includes("dictionary") || rawMsg.includes("common")) {
        detail = "该密码命中服务端 10,000 条常见弱密码库，请更换为更独特的长短语";
      } else if (rawMsg.includes("at least 10")) {
        detail = "主密码至少需要 10 个字符";
      } else if (rawMsg.includes("repeated")) {
        detail = "主密码不能由单一重复字符组成";
      } else if (rawMsg.includes("sequential")) {
        detail = "主密码不能使用连续递增或递减字符序列";
      } else if (rawMsg.includes("email")) {
        detail = "主密码不能包含你的邮箱地址或邮箱前缀";
      }
      return new AuthClientError({ code, status, field: "password", message: detail });
    }

    case "YUNSHU_PASSWORD_TOO_LONG":
      return new AuthClientError({
        code,
        status,
        field: "password",
        message: "主密码超出 72 字节 UTF-8 安全上限，请缩短后重试",
      });

    case "YUNSHU_AUTH_INVALID_CREDENTIALS":
      return new AuthClientError({
        code,
        status,
        message: "邮箱或密码不正确；请核对后重试（连续失败 5 次将临时锁定 15 分钟）",
      });

    case "YUNSHU_AUTH_LOCKED": {
      const unlockHint = formatLockTime(body?.locked_until, retryAfterSeconds);
      return new AuthClientError({
        code,
        status,
        retryable: true,
        lockedUntil: body?.locked_until,
        retryAfterSeconds,
        message: `登录失败次数过多，当前 IP 已临时锁定至 ${unlockHint}，请稍后再试`,
      });
    }

    case "YUNSHU_AUTH_INVALID_TOKEN": {
      if (context === "reset_token") {
        let msg = "重置令牌无效，请核对后重试";
        if (rawMsg.includes("expired")) msg = "该一次性重置令牌已过期，请重新获取有效令牌";
        else if (rawMsg.includes("consumed")) msg = "该一次性重置令牌已被使用，无法重复核验";
        else if (rawMsg.includes("mismatch")) msg = "令牌用途与重置密码不匹配，请检查令牌来源";
        return new AuthClientError({ code, status, field: "token", message: msg });
      }
      return new AuthClientError({
        code,
        status,
        message: "登录会话已过期或已被撤销，请重新登录以恢复云端同步",
      });
    }

    case "YUNSHU_RATE_LIMITED": {
      const wait = retryAfterSeconds ? `${retryAfterSeconds} 秒后` : "稍后";
      return new AuthClientError({
        code,
        status,
        retryable: true,
        retryAfterSeconds,
        message: `操作过于频繁（服务端上限 60 次/分钟），请 ${wait}重试`,
      });
    }

    case "YUNSHU_PAYLOAD_TOO_LARGE":
      return new AuthClientError({
        code,
        status,
        message: "提交内容超出服务端 1 MiB 上限，请精简后重试",
      });

    case "YUNSHU_STORAGE_UNAVAILABLE":
      return new AuthClientError({
        code,
        status,
        retryable: true,
        message: "同步服务端存储暂时不可用，请稍后重试；本地 SQLite 记账不受影响",
      });

    case "YUNSHU_INVALID_ARGUMENT": {
      if (rawMsg.includes("email")) {
        return new AuthClientError({
          code,
          status,
          field: "email",
          message: "邮箱格式未通过服务端校验，请检查拼写后重试",
        });
      }
      if (rawMsg.includes("wrapped_data_key")) {
        return new AuthClientError({
          code,
          status,
          message: "本机端到端密钥封装参数无效，请刷新页面后重试",
        });
      }
      if (rawMsg.includes("device")) {
        return new AuthClientError({
          code,
          status,
          field: "deviceName",
          message: "设备信息参数无效，请检查设备名称后重试",
        });
      }
      return new AuthClientError({
        code,
        status,
        message: "提交的参数未通过服务端校验，请核对输入项后重试",
      });
    }

    default:
      return new AuthClientError({
        code,
        status,
        retryable: retryable || status >= 500,
        message:
          status >= 500
            ? "同步服务端暂时发生内部异常，请稍后重试；本地账本仍可正常使用"
            : "请求未能完成，请核对同步服务地址与输入信息后重试",
      });
  }
}

function isAllowedDeviceRevokePath(pathname: string): boolean {
  if (!pathname.startsWith("/v1/devices/") || !pathname.endsWith("/revoke")) return false;
  const id = pathname.slice("/v1/devices/".length, -"/revoke".length);
  return Boolean(id) && id !== "." && id !== ".." && !id.includes("/") && !id.includes("\\") && !id.includes("..");
}

function isRelayableEndpoint(endpoint: string): boolean {
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return (
      parsed.pathname.startsWith("/v1/auth/") ||
      parsed.pathname === "/v1/sync/state" ||
      parsed.pathname === "/v1/devices" ||
      isAllowedDeviceRevokePath(parsed.pathname)
    );
  } catch {
    return false;
  }
}

async function shouldUseNativeProxyRelay(endpoint: string, proxyProfileId?: string): Promise<boolean> {
  if (!isMyGo()) return false;
  if (!isRelayableEndpoint(endpoint)) return false;
  if (proxyProfileId && proxyProfileId.trim()) return true;
  try {
    const cfg = await SyncProxy.config();
    return Boolean(cfg?.enabled);
  } catch {
    return false;
  }
}

function handleJsonProtocolResponse<T>(params: {
  status: number;
  ok: boolean;
  contentType: string;
  retryAfterHeader: string | null;
  rawText: string | null;
  parsedJson?: unknown;
  baseUrl: string;
  context: "register" | "login" | "refresh" | "logout" | "sync_state" | "reset_token" | "devices" | "sessions";
}): T {
  let parsed: unknown = params.parsedJson ?? null;
  const isJson = params.contentType.toLowerCase().includes("application/json");
  if (isJson) {
    if (params.parsedJson === undefined && params.rawText !== null) {
      try {
        parsed = JSON.parse(params.rawText);
      } catch {
        parsed = null;
      }
    }
  } else if (params.ok) {
    throw new AuthClientError({
      code: "YUNSHU_ENDPOINT_NOT_API",
      status: params.status,
      isNetworkError: true,
      retryable: true,
      message: `当前地址（${params.baseUrl || "同源路径"}）未挂载云枢同步 API，请启动 yunshud 并配置正确地址；本地记账不受影响`,
    });
  }

  if (!params.ok) {
    throw mapAuthServerError(
      params.status,
      (parsed as ServerErrorEnvelope | null) ?? null,
      params.retryAfterHeader,
      params.context,
    );
  }

  return parsed as T;
}

async function requestJson<T>(
  baseUrl: string,
  path: string,
  init: {
    method: "GET" | "POST";
    body?: Record<string, unknown>;
    bearerToken?: string;
    proxyProfileId?: string;
    context: "register" | "login" | "refresh" | "logout" | "sync_state" | "reset_token" | "devices" | "sessions";
  },
): Promise<T> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw new AuthClientError({
      code: "YUNSHU_NETWORK_OFFLINE",
      isNetworkError: true,
      retryable: true,
      message: "当前处于断网状态，无法连接云端同步服务；本地 SQLite 记账不受阻塞",
    });
  }

  const endpoint = `${sanitizeBaseUrl(baseUrl)}${path}`;
  const bodyString = init.body !== undefined ? JSON.stringify(init.body) : undefined;
  const targetHint = baseUrl ? baseUrl : "同源 /v1/auth";

  if (await shouldUseNativeProxyRelay(endpoint, init.proxyProfileId)) {
    let relayRes: RelayResponse;
    try {
      relayRes = await SyncProxy.relayAuthRequest({
        method: init.method,
        url: endpoint,
        ...(bodyString !== undefined ? { body: bodyString } : {}),
        ...(init.bearerToken ? { bearer_token: init.bearerToken } : {}),
      });
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err ?? "");
      if (/exceeds 64 KiB|too large|PAYLOAD_TOO_LARGE/i.test(rawMsg)) {
        throw new AuthClientError({
          code: "YUNSHU_PAYLOAD_TOO_LARGE",
          status: 413,
          message: "提交内容超出服务端 1 MiB 上限，请精简后重试",
        });
      }
      const isTimeout = /timeout|deadline exceeded/i.test(rawMsg);
      throw new AuthClientError({
        code: isTimeout ? "YUNSHU_NETWORK_TIMEOUT" : "YUNSHU_NETWORK_UNREACHABLE",
        isNetworkError: true,
        retryable: true,
        message: isTimeout
          ? `连接同步服务超时（${targetHint}）；本地记账仍可正常使用，请确认服务在线后重试`
          : `无法连接同步服务（${targetHint}）；请确认 yunshud 已启动或网络已恢复，本地记账不受阻塞`,
      });
    }

    const status = relayRes.status_code;
    return handleJsonProtocolResponse<T>({
      status,
      ok: status >= 200 && status < 300,
      contentType: relayRes.content_type ?? "",
      retryAfterHeader: relayRes.retry_after?.trim() ? relayRes.retry_after.trim() : null,
      rawText: relayRes.body ?? "",
      baseUrl,
      context: init.context,
    });
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (bodyString !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (init.bearerToken) {
    headers.Authorization = `Bearer ${init.bearerToken}`;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: init.method,
      headers,
      body: bodyString,
      cache: "no-store",
      signal: controller.signal,
    });
  } catch (err) {
    const isAbort = err instanceof Error && err.name === "AbortError";
    throw new AuthClientError({
      code: isAbort ? "YUNSHU_NETWORK_TIMEOUT" : "YUNSHU_NETWORK_UNREACHABLE",
      isNetworkError: true,
      retryable: true,
      message: isAbort
        ? `连接同步服务超时（${targetHint}）；本地记账仍可正常使用，请确认服务在线后重试`
        : `无法连接同步服务（${targetHint}）；请确认 yunshud 已启动或网络已恢复，本地记账不受阻塞`,
    });
  } finally {
    clearTimeout(timeoutId);
  }

  const contentType = response.headers.get("content-type") ?? "";
  let parsed: unknown = null;
  if (contentType.toLowerCase().includes("application/json")) {
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }
  }

  return handleJsonProtocolResponse<T>({
    status: response.status,
    ok: response.ok,
    contentType,
    retryAfterHeader: response.headers.get("retry-after"),
    rawText: null,
    parsedJson: parsed,
    baseUrl,
    context: init.context,
  });
}

/** 登录：POST /v1/auth/login -> 令牌入内存与 Keychain 绑定 -> 拉取 /v1/sync/state */
export async function loginWithPassword(params: {
  baseUrl: string;
  email: string;
  password: string;
  deviceName?: string;
  deviceId?: string;
}): Promise<AuthenticatedSessionReceipt> {
  const email = normalizeEmailInput(params.email);
  const detected = detectCurrentDevice();
  const deviceName = params.deviceName?.trim() || detected.deviceName;
  const devicePlatform = detected.devicePlatform;

  const payload: Record<string, unknown> = {
    email,
    password: params.password,
    device_name: deviceName,
    device_platform: devicePlatform,
  };
  if (params.deviceId?.trim()) {
    payload.device_id = params.deviceId.trim();
  }

  const loginRes = await requestJson<ServerLoginResponse>(params.baseUrl, "/v1/auth/login", {
    method: "POST",
    body: payload,
    context: "login",
  });

  const receipt = await storeSessionTokens({
    userId: loginRes.user_id,
    deviceId: loginRes.device_id,
    sessionId: loginRes.session_id,
    accessToken: loginRes.access_token,
    accessExpiresAt: loginRes.access_expires_at,
    refreshToken: loginRes.refresh_token,
    refreshExpiresAt: loginRes.refresh_expires_at,
  });

  // 最佳努力拉取同步状态（last_pushed_at / server_seq）；失败不阻塞登录
  let syncState: ServerSyncStateResponse | null = null;
  try {
    syncState = await fetchSyncStateWithToken(params.baseUrl, receipt.refreshRef);
  } catch {
    syncState = null;
  }

  return {
    userId: loginRes.user_id,
    email,
    deviceId: loginRes.device_id,
    deviceName,
    devicePlatform,
    sessionId: loginRes.session_id,
    refreshRef: receipt.refreshRef,
    refreshCustody: receipt.custody,
    accessExpiresAt: loginRes.access_expires_at,
    lastSyncedAt: syncState?.last_pushed_at ?? null,
    serverSeq: syncState?.server_seq ?? null,
    activeEntities: syncState?.active_entities ?? null,
    deviceCount: syncState?.device_count ?? null,
  };
}

/**
 * 注册并自动登录：
 * 1) 本机 WebCrypto 生成 DEK 并以主密码封装为 wrapped_data_key
 * 2) POST /v1/auth/register
 * 3) POST /v1/auth/login（签发内存 access + Keychain refresh 引用）
 */
export async function registerAndLogin(params: {
  baseUrl: string;
  email: string;
  password: string;
  deviceName?: string;
}): Promise<{
  registered: ServerRegisterResponse;
  session: AuthenticatedSessionReceipt | null;
  autoLoginError?: string;
}> {
  const email = normalizeEmailInput(params.email);
  const wrapped = await wrapNewDataKey(params.password);

  const registered = await requestJson<ServerRegisterResponse>(params.baseUrl, "/v1/auth/register", {
    method: "POST",
    body: {
      email,
      password: params.password,
      wrapped_data_key: wrapped.wrappedDataKey,
      kdf_params: wrapped.kdfParams,
    },
    context: "register",
  });

  try {
    const session = await loginWithPassword({
      baseUrl: params.baseUrl,
      email,
      password: params.password,
      deviceName: params.deviceName,
    });
    return { registered, session };
  } catch (err) {
    const msg =
      err instanceof AuthClientError
        ? err.message
        : "账号已注册成功，但自动登录未完成，请直接输入密码登录";
    return { registered, session: null, autoLoginError: msg };
  }
}

/** 轮换 refresh_token 并更新内存 access_token 与 Keychain 引用 */
export async function rotateSessionTokens(
  baseUrl: string,
  refreshRef: string | null,
): Promise<{
  refreshRef: string;
  refreshCustody: RefreshCustodyMode;
  sessionId: string;
  accessExpiresAt: string;
}> {
  const rawRefresh = await resolveRefreshTokenByRef(refreshRef);
  if (!rawRefresh) {
    throw new AuthClientError({
      code: "YUNSHU_AUTH_INVALID_TOKEN",
      status: 401,
      message: "本地未持有可用的刷新凭据，请重新登录",
    });
  }

  const res = await requestJson<ServerLoginResponse>(baseUrl, "/v1/auth/refresh", {
    method: "POST",
    body: { refresh_token: rawRefresh },
    context: "refresh",
  });

  const receipt = await storeSessionTokens({
    userId: res.user_id,
    deviceId: res.device_id,
    sessionId: res.session_id,
    accessToken: res.access_token,
    accessExpiresAt: res.access_expires_at,
    refreshToken: res.refresh_token,
    refreshExpiresAt: res.refresh_expires_at,
  });

  return {
    refreshRef: receipt.refreshRef,
    refreshCustody: receipt.custody,
    sessionId: res.session_id,
    accessExpiresAt: res.access_expires_at,
  };
}

/** 读取云端同步状态 GET /v1/sync/state；access 过期时自动经 refreshRef 轮换一次 */
export async function fetchSyncStateWithToken(
  baseUrl: string,
  refreshRef: string | null,
  onRotated?: (next: {
    refreshRef: string;
    refreshCustody: RefreshCustodyMode;
    sessionId: string;
    accessExpiresAt: string;
  }) => void,
): Promise<ServerSyncStateResponse> {
  let mem = readMemoryAccessToken();
  let activeRef = refreshRef;

  if (!mem.token || mem.expired) {
    const rotated = await rotateSessionTokens(baseUrl, activeRef);
    activeRef = rotated.refreshRef;
    onRotated?.(rotated);
    mem = readMemoryAccessToken();
  }

  if (!mem.token) {
    throw new AuthClientError({
      code: "YUNSHU_AUTH_INVALID_TOKEN",
      status: 401,
      message: "内存访问令牌已失效，请重新登录",
    });
  }

  try {
    return await requestJson<ServerSyncStateResponse>(baseUrl, "/v1/sync/state", {
      method: "GET",
      bearerToken: mem.token,
      context: "sync_state",
    });
  } catch (err) {
    if (err instanceof AuthClientError && err.status === 401 && activeRef) {
      const rotated = await rotateSessionTokens(baseUrl, activeRef);
      onRotated?.(rotated);
      const retryMem = readMemoryAccessToken();
      if (!retryMem.token) throw err;
      return requestJson<ServerSyncStateResponse>(baseUrl, "/v1/sync/state", {
        method: "GET",
        bearerToken: retryMem.token,
        context: "sync_state",
      });
    }
    throw err;
  }
}

/** 登出：先尝试撤销服务端会话，再无条件清空内存 access 与 Keychain refresh 引用 */
export async function logoutSession(
  baseUrl: string,
  refreshRef: string | null,
): Promise<{ serverRevoked: boolean }> {
  const { token } = readMemoryAccessToken();
  let serverRevoked = false;

  if (token) {
    try {
      await requestJson<{ ok: boolean; session_id: string; status: string }>(
        baseUrl,
        "/v1/auth/logout",
        {
          method: "POST",
          bearerToken: token,
          context: "logout",
        },
      );
      serverRevoked = true;
    } catch {
      // 断网或服务端不可达时仍必须清理本地凭据，不把用户困在已登录态
      serverRevoked = false;
    }
  }

  await clearSessionTokens(refreshRef);
  return { serverRevoked };
}

/** 忘记密码：核验一次性重置令牌 POST /v1/auth/email-tokens/consume */
export async function consumeResetPasswordToken(
  baseUrl: string,
  plainToken: string,
): Promise<{ ok: boolean; user_id: string }> {
  return requestJson<{ ok: boolean; user_id: string }>(
    baseUrl,
    "/v1/auth/email-tokens/consume",
    {
      method: "POST",
      body: {
        token: plainToken.trim(),
        purpose: "reset_password",
      },
      context: "reset_token",
    },
  );
}

interface RawHubDevice {
  device_id?: string;
  device_name?: string;
  platform?: string;
  device_platform?: string;
  status?: string;
  created_at?: string;
  last_seen_at?: string;
  revoked_at?: string;
  current?: boolean;
}

interface RawHubSession {
  session_id?: string;
  device_id?: string;
  device_name?: string;
  status?: string;
  created_at?: string;
  expires_at?: string;
  refresh_expires_at?: string;
  access_expires_at?: string;
  revoked_at?: string;
  current?: boolean;
}

function requireAccessToken(accessToken: string): string {
  const trimmed = accessToken.trim();
  if (!trimmed) {
    throw new AuthClientError({
      code: "YUNSHU_AUTH_INVALID_TOKEN",
      status: 401,
      message: "缺少访问令牌，请重新登录后再试",
    });
  }
  return trimmed;
}

/** 列出当前账号在 Sync Hub 注册的所有设备（GET /v1/devices） */
export async function listHubDevices(
  serverUrl: string,
  accessToken: string,
  proxyProfileId?: string,
): Promise<HubDevice[]> {
  const token = requireAccessToken(accessToken);
  const res = await requestJson<{ devices?: RawHubDevice[] }>(serverUrl, "/v1/devices", {
    method: "GET",
    bearerToken: token,
    proxyProfileId,
    context: "devices",
  });
  const rows = Array.isArray(res?.devices) ? res.devices : [];
  return rows.map((d) => ({
    device_id: String(d.device_id ?? ""),
    device_name: String(d.device_name ?? ""),
    platform: String(d.platform ?? d.device_platform ?? "").trim(),
    status: String(d.status ?? ""),
    created_at: String(d.created_at ?? ""),
    ...(d.last_seen_at ? { last_seen_at: d.last_seen_at } : {}),
    ...(d.revoked_at ? { revoked_at: d.revoked_at } : {}),
    current: Boolean(d.current),
  }));
}

/** 撤销指定设备（POST /v1/devices/<id>/revoke） */
export async function revokeHubDevice(
  serverUrl: string,
  accessToken: string,
  deviceId: string,
  proxyProfileId?: string,
): Promise<void> {
  const token = requireAccessToken(accessToken);
  const id = deviceId.trim();
  if (!id || id === "." || id === ".." || id.includes("/") || id.includes("\\") || id.includes("..")) {
    throw new AuthClientError({
      code: "YUNSHU_INVALID_ARGUMENT",
      status: 400,
      message: "设备编号无效，无法执行撤销操作",
    });
  }
  await requestJson<{ ok?: boolean }>(
    serverUrl,
    `/v1/devices/${encodeURIComponent(id)}/revoke`,
    {
      method: "POST",
      body: {},
      bearerToken: token,
      proxyProfileId,
      context: "devices",
    },
  );
}

/** 列出当前账号的会话（GET /v1/auth/sessions） */
export async function listHubSessions(
  serverUrl: string,
  accessToken: string,
  proxyProfileId?: string,
): Promise<HubSession[]> {
  const token = requireAccessToken(accessToken);
  const res = await requestJson<{ sessions?: RawHubSession[] }>(serverUrl, "/v1/auth/sessions", {
    method: "GET",
    bearerToken: token,
    proxyProfileId,
    context: "sessions",
  });
  const rows = Array.isArray(res?.sessions) ? res.sessions : [];
  return rows.map((s) => ({
    session_id: String(s.session_id ?? ""),
    device_id: String(s.device_id ?? ""),
    ...(s.device_name ? { device_name: s.device_name } : {}),
    status: String(s.status ?? ""),
    created_at: String(s.created_at ?? ""),
    expires_at: String(s.expires_at ?? s.refresh_expires_at ?? s.access_expires_at ?? "").trim(),
    ...(s.revoked_at ? { revoked_at: s.revoked_at } : {}),
    current: Boolean(s.current),
  }));
}

/** 撤销指定会话（POST /v1/auth/sessions/revoke） */
export async function revokeHubSession(
  serverUrl: string,
  accessToken: string,
  sessionId: string,
  proxyProfileId?: string,
): Promise<void> {
  const token = requireAccessToken(accessToken);
  const id = sessionId.trim();
  if (!id) {
    throw new AuthClientError({
      code: "YUNSHU_INVALID_ARGUMENT",
      status: 400,
      message: "会话编号不能为空",
    });
  }
  await requestJson<{ ok?: boolean }>(serverUrl, "/v1/auth/sessions/revoke", {
    method: "POST",
    body: { session_id: id },
    bearerToken: token,
    proxyProfileId,
    context: "sessions",
  });
}

async function runWithSessionAccessToken<T>(
  baseUrl: string,
  refreshRef: string | null,
  fn: (accessToken: string) => Promise<T>,
  onRotated?: (next: {
    refreshRef: string;
    refreshCustody: RefreshCustodyMode;
    sessionId: string;
    accessExpiresAt: string;
  }) => void,
): Promise<T> {
  let mem = readMemoryAccessToken();
  let activeRef = refreshRef;

  if (!mem.token || mem.expired) {
    const rotated = await rotateSessionTokens(baseUrl, activeRef);
    activeRef = rotated.refreshRef;
    onRotated?.(rotated);
    mem = readMemoryAccessToken();
  }

  if (!mem.token) {
    throw new AuthClientError({
      code: "YUNSHU_AUTH_INVALID_TOKEN",
      status: 401,
      message: "内存访问令牌已失效，请重新登录",
    });
  }

  try {
    return await fn(mem.token);
  } catch (err) {
    if (err instanceof AuthClientError && err.status === 401 && activeRef) {
      const rotated = await rotateSessionTokens(baseUrl, activeRef);
      onRotated?.(rotated);
      const retryMem = readMemoryAccessToken();
      if (!retryMem.token) throw err;
      return fn(retryMem.token);
    }
    throw err;
  }
}

export async function listHubDevicesWithSession(
  baseUrl: string,
  refreshRef: string | null,
  proxyProfileId?: string,
): Promise<HubDevice[]> {
  return runWithSessionAccessToken(baseUrl, refreshRef, (token) =>
    listHubDevices(baseUrl, token, proxyProfileId),
  );
}

export async function revokeHubDeviceWithSession(
  baseUrl: string,
  refreshRef: string | null,
  deviceId: string,
  proxyProfileId?: string,
): Promise<void> {
  return runWithSessionAccessToken(baseUrl, refreshRef, (token) =>
    revokeHubDevice(baseUrl, token, deviceId, proxyProfileId),
  );
}

export async function listHubSessionsWithSession(
  baseUrl: string,
  refreshRef: string | null,
  proxyProfileId?: string,
): Promise<HubSession[]> {
  return runWithSessionAccessToken(baseUrl, refreshRef, (token) =>
    listHubSessions(baseUrl, token, proxyProfileId),
  );
}

export async function revokeHubSessionWithSession(
  baseUrl: string,
  refreshRef: string | null,
  sessionId: string,
  proxyProfileId?: string,
): Promise<void> {
  return runWithSessionAccessToken(baseUrl, refreshRef, (token) =>
    revokeHubSession(baseUrl, token, sessionId, proxyProfileId),
  );
}
