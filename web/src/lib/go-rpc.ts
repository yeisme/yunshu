/**
 * Real Browser HTTP RPC transport for Yunshu (Desktop Dev / Preview / Authenticated PWA).
 *
 * Inside native MyGo WebView (Desktop / iOS / Android), `globalThis.mygo` is injected directly by
 * Go and this module leaves it untouched. Outside native WebView, `installHttpRpcRuntime()` bridges
 * generated `@/mygo` calls to `POST /api/rpc/{Service}/{Method}` with optional memory-only Bearer
 * tokens, HttpOnly cookie + CSRF header support, single-flight 401 refresh, and SSE live sync.
 */

export const EVENT_PWA_AUTH_REQUIRED = "yunshu:pwa-auth-required";
export const EVENT_PWA_AUTH_READY = "yunshu:pwa-auth-ready";
export const EVENT_PWA_SESSION_CLEARED = "yunshu:pwa-session-cleared";
export const EVENT_RPC_SUCCESS = "yunshu:rpc-success";
export const EVENT_DEVICE_LOGIN_REQUESTED = "yunshu:device-login-requested";
export const EVENT_APPROVAL_REQUESTED = "yunshu:approval-requested";
export const EVENT_APPROVAL_DECIDED = "yunshu:approval-decided";
export const EVENT_APPROVAL_UPDATED = "yunshu:approval-updated";
export const EVENT_AGENT_HEARTBEAT = "yunshu:agent-heartbeat";
export const EVENT_ROUTINE_RUN_UPDATED = "yunshu:routine-run-updated";
export const EVENT_SECURITY_ALERT = "yunshu:security-alert";

export interface DeviceLoginRequestedEventPayload {
  request_id: string;
  user_code: string;
  device_name: string;
  platform: string;
  client_ip?: string;
  network_zone?: string;
  requested_scope?: string;
  user_agent?: string;
  created_at?: string;
  expires_at: string;
  require_passkey?: boolean;
}

export interface ApprovalUpdatedEventPayload {
  kind: "requested" | "decided";
  approval_id?: string;
  state?: string;
  pending_count?: number;
  raw?: Record<string, unknown>;
}

export interface HttpRpcCallError extends Error {
  name: "CallError";
  code?: string;
  status?: number;
  retryAfterMs?: number;
}

export interface HttpRpcOptions {
  /** Base origin for `/api/*` requests (default `""`, same-origin or Vite `/api` proxy). */
  baseUrl?: string;
  /** Ordered failover hub origins tried on network error (LAN -> Tailscale -> Public). */
  candidateUrls?: readonly string[];
  /** Injectable `fetch` implementation for unit tests. */
  fetchImpl?: typeof fetch;
  /** Optional dynamic access token reader (defaults to private memory token closure). */
  getAccessToken?: () => string | null;
  /** Optional access token writer after 401 refresh. */
  setAccessToken?: (token: string | null) => void;
}

export interface HttpRpcRuntime {
  transport: "http-rpc";
  preview: false;
  locale: string;
  dir: "ltr" | "rtl";
  windowActive: boolean;
  preferences: Record<string, unknown>;
  call: (method: string, ...args: unknown[]) => Promise<unknown>;
  callWith: (method: string, args?: unknown[], options?: { signal?: AbortSignal }) => Promise<unknown>;
  on: (_name: string, _listener: (...args: unknown[]) => void) => () => void;
  once: (_name: string, _listener: (...args: unknown[]) => void) => () => void;
  channel: (_onmessage: (value: unknown) => void) => { id: string; close: () => void };
  window: {
    minimize: () => Promise<void>;
    maximize: () => Promise<void>;
    unmaximize: () => Promise<void>;
    toggleMaximize: () => Promise<void>;
    isMaximized: () => Promise<boolean>;
    toggleFullScreen: () => Promise<void>;
    close: () => Promise<void>;
    setTitle: (title: string) => Promise<void>;
  };
}

interface RpcEnvelope {
  result?: unknown;
  error?: string;
  code?: string;
}

// 私有内存态：绝不写入 localStorage / sessionStorage / window。
let rpcMemoryAccessToken: string | null = null;
let rpcBaseUrlOverride = "";
let rpcCandidateUrls: string[] = [];
let pwaAuthRequiredSticky = false;
let pwaAuthRequiredDetail: { code?: string; status?: number } | null = null;

export function setRpcAccessToken(token: string | null): void {
  rpcMemoryAccessToken = token && token.trim() ? token.trim() : null;
  if (rpcMemoryAccessToken) {
    pwaAuthRequiredSticky = false;
    pwaAuthRequiredDetail = null;
  }
}

export function getRpcAccessToken(): string | null {
  return rpcMemoryAccessToken;
}

export function isPwaAuthRequired(): boolean {
  return pwaAuthRequiredSticky;
}

export function getPwaAuthRequiredDetail(): { code?: string; status?: number } | null {
  return pwaAuthRequiredDetail;
}

export function clearPwaAuthRequired(): void {
  pwaAuthRequiredSticky = false;
  pwaAuthRequiredDetail = null;
}

/** 解析 HTTP Retry-After 响应头（秒数或 HTTP-date），返回毫秒数。 */
export function parseRetryAfterMs(header: string | null, nowMs = Date.now()): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;
  if (/^\d+$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isFinite(secs) && secs >= 0 ? secs * 1000 : undefined;
  }
  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return Math.max(0, parsedDate - nowMs);
  }
  return undefined;
}

export function setRpcBaseUrl(baseUrl: string): void {
  const clean = normalizeBaseUrl(baseUrl);
  rpcBaseUrlOverride = clean;
  if (clean) {
    rpcCandidateUrls = [clean, ...rpcCandidateUrls.filter((u) => u !== clean)];
  }
}

export function getRpcBaseUrl(): string {
  return rpcBaseUrlOverride;
}

/**
 * Configures ordered multi-candidate Hub URLs (e.g. LAN -> Tailscale -> Public)
 * for automatic network-failure failover without breaking single-flight 401 refresh.
 */
export function setRpcCandidateUrls(urls: readonly string[]): void {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const item of urls) {
    const clean = normalizeBaseUrl(item);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    normalized.push(clean);
  }
  rpcCandidateUrls = normalized;
  if (normalized.length > 0 && (!rpcBaseUrlOverride || !seen.has(rpcBaseUrlOverride))) {
    rpcBaseUrlOverride = normalized[0]!;
  }
}

export function getRpcCandidateUrls(): readonly string[] {
  return [...rpcCandidateUrls];
}

function normalizeBaseUrl(baseUrl?: string): string {
  const raw = (baseUrl ?? "").trim();
  return raw ? raw.replace(/\/+$/, "") : "";
}

function makeCallError(
  message: string,
  code?: string,
  status?: number,
  retryAfterMs?: number,
): HttpRpcCallError {
  const cleanCode = code?.trim() || undefined;
  const cleanMsg = message?.trim() || "RPC request failed";
  const fullMessage =
    cleanCode && !cleanMsg.includes(cleanCode) ? `${cleanCode}: ${cleanMsg}` : cleanMsg;
  const err = new Error(fullMessage) as HttpRpcCallError;
  err.name = "CallError";
  if (cleanCode) err.code = cleanCode;
  if (status !== undefined) err.status = status;
  if (retryAfterMs !== undefined) err.retryAfterMs = retryAfterMs;
  return err;
}

function splitMethodName(method: string): [string, string] {
  const dot = method.indexOf(".");
  if (dot <= 0 || dot === method.length - 1) {
    throw makeCallError(`Invalid RPC method name "${method}" (expected Service.Method)`, "YUNSHU_INVALID_ARGUMENT");
  }
  const service = method.slice(0, dot).trim();
  const fn = method.slice(dot + 1).trim();
  if (!service || !fn || fn.includes(".")) {
    throw makeCallError(`Invalid RPC method name "${method}" (expected Service.Method)`, "YUNSHU_INVALID_ARGUMENT");
  }
  return [service, fn];
}

function dispatchAuthRequired(code?: string, status?: number): void {
  pwaAuthRequiredSticky = true;
  pwaAuthRequiredDetail = { code, status };
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(EVENT_PWA_AUTH_REQUIRED, { detail: { code, status } }));
  }
}

function dispatchSessionCleared(reason: "logout" | "revoked"): void {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(EVENT_PWA_SESSION_CLEARED, { detail: { reason } }));
  }
}

function dispatchRpcSuccess(): void {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(EVENT_RPC_SUCCESS));
  }
}

/** 退出当前 PWA 会话：吊销服务端会话 Cookie、清空内存令牌、粉碎本地离线队列并唤起解锁门。 */
export async function logoutPwaSession(
  options: { baseUrl?: string; fetchImpl?: typeof fetch } = {},
): Promise<void> {
  const origin = options.baseUrl !== undefined ? normalizeBaseUrl(options.baseUrl) : rpcBaseUrlOverride;
  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Yunshu-CSRF": "1",
  };
  const token = getRpcAccessToken();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  try {
    await fetchFn(`${origin}/v1/vault/logout`, {
      method: "POST",
      credentials: "include",
      headers,
      body: "{}",
    });
  } catch {
    // 即使网络离线，也必须立即清理本地会话与离线队列，确保安全退出。
  }
  setRpcAccessToken(null);
  dispatchSessionCleared("logout");
  dispatchAuthRequired("YUNSHU_LOGGED_OUT", 401);
}

export function createHttpRpcRuntime(options: HttpRpcOptions = {}): HttpRpcRuntime {
  const staticBaseUrl = options.baseUrl !== undefined ? normalizeBaseUrl(options.baseUrl) : null;
  const staticCandidates =
    options.candidateUrls && options.candidateUrls.length > 0
      ? Array.from(
          new Set(
            [
              ...(staticBaseUrl ? [staticBaseUrl] : []),
              ...options.candidateUrls.map((u) => normalizeBaseUrl(u)).filter(Boolean),
            ],
          ),
        )
      : null;
  let activeStaticOrigin = staticCandidates?.[0] ?? staticBaseUrl;
  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const readToken = options.getAccessToken ?? getRpcAccessToken;
  const writeToken = options.setAccessToken ?? setRpcAccessToken;
  let channelSeq = 0;
  let inflightRefresh: Promise<boolean> | null = null;

  const resolveOrigin = () =>
    activeStaticOrigin !== null ? activeStaticOrigin : rpcBaseUrlOverride;

  const resolveCandidates = (): string[] => {
    if (staticCandidates && staticCandidates.length > 0) {
      const current = activeStaticOrigin ?? staticCandidates[0]!;
      return [current, ...staticCandidates.filter((u) => u !== current)];
    }
    if (staticBaseUrl !== null) {
      return [staticBaseUrl];
    }
    if (rpcCandidateUrls.length > 0) {
      const current = rpcBaseUrlOverride || rpcCandidateUrls[0]!;
      return [current, ...rpcCandidateUrls.filter((u) => u !== current)];
    }
    return [rpcBaseUrlOverride];
  };

  const promoteOrigin = (origin: string) => {
    if (staticCandidates && staticCandidates.length > 0) {
      activeStaticOrigin = origin;
    } else if (staticBaseUrl === null && origin !== rpcBaseUrlOverride) {
      rpcBaseUrlOverride = origin;
      if (origin) {
        rpcCandidateUrls = [origin, ...rpcCandidateUrls.filter((u) => u !== origin)];
      }
    }
  };

  const isAbortFailure = (err: unknown, signal?: AbortSignal): boolean => {
    if (signal?.aborted) return true;
    if (err && typeof err === "object" && "name" in err && (err as { name?: string }).name === "AbortError") {
      return true;
    }
    return false;
  };

  const attemptRefresh = async (originOverride?: string): Promise<boolean> => {
    if (inflightRefresh) return inflightRefresh;
    const refreshOrigin = originOverride ?? resolveOrigin();
    inflightRefresh = (async () => {
      try {
        const res = await fetchFn(`${refreshOrigin}/v1/vault/refresh`, {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            "X-Yunshu-CSRF": "1",
          },
          body: "{}",
        });
        if (!res.ok) {
          writeToken(null);
          return false;
        }
        const data = (await res.json().catch(() => null)) as { access_token?: string } | null;
        if (data?.access_token && typeof data.access_token === "string") {
          writeToken(data.access_token);
        }
        return true;
      } catch {
        return false;
      } finally {
        inflightRefresh = null;
      }
    })();
    return inflightRefresh;
  };

  const executeRpc = async (
    url: string,
    args: unknown[],
    signal?: AbortSignal,
  ): Promise<Response> => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-Yunshu-CSRF": "1",
    };
    const token = readToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return fetchFn(url, {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify(Array.isArray(args) ? args : []),
      signal,
    });
  };

  const executeWithFailover = async (
    path: string,
    args: unknown[],
    signal?: AbortSignal,
  ): Promise<{ response: Response; origin: string }> => {
    const candidates = resolveCandidates();
    let lastError: unknown;
    for (let idx = 0; idx < candidates.length; idx += 1) {
      const origin = candidates[idx]!;
      try {
        const response = await executeRpc(`${origin}${path}`, args, signal);
        if (idx > 0) {
          promoteOrigin(origin);
        }
        return { response, origin };
      } catch (err) {
        if (isAbortFailure(err, signal) || idx === candidates.length - 1) {
          throw err;
        }
        lastError = err;
      }
    }
    throw lastError ?? makeCallError("所有中枢候选地址均不可达", "YUNSHU_NETWORK_ERROR");
  };

  const callWith = async (
    method: string,
    args: unknown[] = [],
    callOptions?: { signal?: AbortSignal },
  ): Promise<unknown> => {
    const [service, fn] = splitMethodName(method);
    const rpcPath = `/api/rpc/${encodeURIComponent(service)}/${encodeURIComponent(fn)}`;
    const firstAttempt = await executeWithFailover(rpcPath, args, callOptions?.signal);
    let response = firstAttempt.response;
    const activeOrigin = firstAttempt.origin;

    if (response.status === 401) {
      const refreshed = await attemptRefresh(activeOrigin);
      if (refreshed) {
        response = await executeRpc(`${activeOrigin}${rpcPath}`, args, callOptions?.signal);
      }
    }

    const retryAfterMs = parseRetryAfterMs(response.headers?.get?.("Retry-After") ?? null);
    const text = await response.text();
    let payload: RpcEnvelope | null = null;
    if (text.trim()) {
      try {
        payload = JSON.parse(text) as RpcEnvelope;
      } catch {
        if (!response.ok) {
          if (response.status === 401) {
            dispatchAuthRequired(undefined, response.status);
          }
          throw makeCallError(
            `${method} failed with HTTP ${response.status}: ${text.slice(0, 200)}`,
            undefined,
            response.status,
            retryAfterMs,
          );
        }
        throw makeCallError(`${method} returned non-JSON response`, "YUNSHU_INTERNAL", response.status);
      }
    }

    if (response.status === 401) {
      dispatchAuthRequired(payload?.code, response.status);
    }

    if (!response.ok || (payload && typeof payload.error === "string" && payload.error.length > 0)) {
      throw makeCallError(
        payload?.error || `${method} failed with HTTP ${response.status}`,
        payload?.code,
        response.status,
        retryAfterMs,
      );
    }

    pwaAuthRequiredSticky = false;
    pwaAuthRequiredDetail = null;
    dispatchRpcSuccess();
    return payload?.result;
  };

  return {
    transport: "http-rpc",
    preview: false,
    locale: typeof navigator !== "undefined" && navigator.language ? navigator.language : "zh-CN",
    dir: "ltr",
    windowActive: true,
    preferences: {},
    call: (method: string, ...args: unknown[]) => callWith(method, args),
    callWith,
    on: () => () => {},
    once: () => () => {},
    channel: () => ({ id: `http-chan-${++channelSeq}`, close: () => {} }),
    window: {
      minimize: async () => {},
      maximize: async () => {},
      unmaximize: async () => {},
      toggleMaximize: async () => {},
      isMaximized: async () => false,
      toggleFullScreen: async () => {},
      close: async () => {},
      setTitle: async (title: string) => {
        if (typeof document !== "undefined") document.title = title;
      },
    },
  };
}

export interface WorkspaceEventCallbacks {
  baseUrl?: string;
  onDeviceLoginRequested?: (payload: DeviceLoginRequestedEventPayload) => void;
  onApprovalRequested?: (payload: Record<string, unknown>) => void;
  onApprovalDecided?: (payload: Record<string, unknown>) => void;
  onAgentHeartbeat?: (payload: Record<string, unknown>) => void;
  onRoutineRunUpdated?: (payload: Record<string, unknown>) => void;
  onSecurityAlert?: (payload: Record<string, unknown>) => void;
}

function parseSseData<T = Record<string, unknown>>(ev: Event): T | null {
  const raw = (ev as MessageEvent<string>).data;
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as T) : null;
  } catch {
    return null;
  }
}

function dispatchWindowEvent(name: string, detail?: unknown): void {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(name, { detail }));
  }
}

/**
 * 订阅鉴权服务端 SSE 变更通知（`/api/events`），用于 PWA 多设备实时同步刷新、
 * 设备登录审批弹窗（`device_login_requested`）、远程 C 级落印审批（`approval_*`）与安全哨兵告警。
 */
export function subscribeWorkspaceEvents(
  onChanged: () => void,
  options: WorkspaceEventCallbacks = {},
): () => void {
  if (typeof EventSource === "undefined") return () => {};
  const resolveStreamOrigin = () =>
    options.baseUrl !== undefined ? normalizeBaseUrl(options.baseUrl) : rpcBaseUrlOverride;
  let closed = false;
  let es: EventSource | null = null;
  let retryTimer: number | null = null;
  let retryMs = 1500;

  const connect = () => {
    if (closed) return;
    try {
      const origin = resolveStreamOrigin();
      es = new EventSource(`${origin}/api/events`, { withCredentials: true });
      const handle = () => {
        retryMs = 1500;
        onChanged();
      };
      es.addEventListener("workspace_changed", handle);
      es.addEventListener("sync_head", handle);
      es.addEventListener("device_login_requested", (ev) => {
        retryMs = 1500;
        const payload = parseSseData<DeviceLoginRequestedEventPayload>(ev);
        if (!payload || !payload.request_id) return;
        options.onDeviceLoginRequested?.(payload);
        dispatchWindowEvent(EVENT_DEVICE_LOGIN_REQUESTED, payload);
      });
      es.addEventListener("approval_requested", (ev) => {
        retryMs = 1500;
        const payload = parseSseData<Record<string, unknown>>(ev) ?? {};
        options.onApprovalRequested?.(payload);
        dispatchWindowEvent(EVENT_APPROVAL_REQUESTED, payload);
        dispatchWindowEvent(EVENT_APPROVAL_UPDATED, {
          kind: "requested",
          approval_id: typeof payload.approval_id === "string" ? payload.approval_id : undefined,
          state: "pending",
          raw: payload,
        } satisfies ApprovalUpdatedEventPayload);
      });
      es.addEventListener("approval_decided", (ev) => {
        retryMs = 1500;
        const payload = parseSseData<Record<string, unknown>>(ev) ?? {};
        options.onApprovalDecided?.(payload);
        dispatchWindowEvent(EVENT_APPROVAL_DECIDED, payload);
        dispatchWindowEvent(EVENT_APPROVAL_UPDATED, {
          kind: "decided",
          approval_id: typeof payload.approval_id === "string" ? payload.approval_id : undefined,
          state: typeof payload.state === "string" ? payload.state : undefined,
          raw: payload,
        } satisfies ApprovalUpdatedEventPayload);
      });
      es.addEventListener("agent_heartbeat", (ev) => {
        retryMs = 1500;
        const payload = parseSseData<Record<string, unknown>>(ev) ?? {};
        options.onAgentHeartbeat?.(payload);
        dispatchWindowEvent(EVENT_AGENT_HEARTBEAT, payload);
      });
      es.addEventListener("routine_run_updated", (ev) => {
        retryMs = 1500;
        const payload = parseSseData<Record<string, unknown>>(ev) ?? {};
        options.onRoutineRunUpdated?.(payload);
        dispatchWindowEvent(EVENT_ROUTINE_RUN_UPDATED, payload);
      });
      es.addEventListener("security_alert", (ev) => {
        retryMs = 1500;
        const payload = parseSseData<Record<string, unknown>>(ev) ?? {};
        options.onSecurityAlert?.(payload);
        dispatchWindowEvent(EVENT_SECURITY_ALERT, payload);
      });
      es.addEventListener("device_revoked", () => {
        setRpcAccessToken(null);
        dispatchSessionCleared("revoked");
        dispatchAuthRequired("YUNSHU_DEVICE_REVOKED", 401);
        es?.close();
      });
      es.onerror = () => {
        es?.close();
        es = null;
        if (!closed && typeof window !== "undefined") {
          retryTimer = window.setTimeout(connect, retryMs);
          retryMs = Math.min(30000, retryMs * 2);
        }
      };
    } catch {
      // EventSource unavailable in non-browser environment
    }
  };

  connect();
  return () => {
    closed = true;
    if (retryTimer != null && typeof window !== "undefined") {
      window.clearTimeout(retryTimer);
    }
    es?.close();
  };
}

/**
 * 订阅原生 Agent 实时流式事件（`/api/events` 中的 `agent_run_event`）。
 * 在浏览器 / Preview / PWA 模式下提供低延迟推送，并与 `AgentRuntime.pollRunEvents` 互补。
 */
export function subscribeAgentRunEvents(
  runId: string,
  onEvent: (ev: { event_id: number; run_id: string; event_type: string; payload_json: string; created_at: string }) => void,
  options: { baseUrl?: string } = {},
): () => void {
  if (typeof EventSource === "undefined" || isNativeMyGo()) return () => {};
  const origin = options.baseUrl !== undefined ? normalizeBaseUrl(options.baseUrl) : rpcBaseUrlOverride;
  let closed = false;
  let es: EventSource | null = null;
  try {
    es = new EventSource(`${origin}/api/events`, { withCredentials: true });
    es.addEventListener("agent_run_event", (raw) => {
      if (closed) return;
      try {
        const parsed = JSON.parse((raw as MessageEvent).data) as {
          event_id: number;
          run_id: string;
          event_type: string;
          payload_json: string;
          created_at: string;
        };
        if (parsed && (!runId || parsed.run_id === runId)) {
          onEvent(parsed);
        }
      } catch {
        // ignore malformed chunk
      }
    });
  } catch {
    // EventSource unavailable
  }
  return () => {
    closed = true;
    es?.close();
  };
}

/**
 * Installs the browser HTTP RPC transport when not running inside a native MyGo desktop WebView.
 * Returns `true` when installed, or `false` when native `globalThis.mygo` was already present.
 */
export function installHttpRpcRuntime(options: HttpRpcOptions = {}): boolean {
  const g = globalThis as { mygo?: unknown };
  if (g.mygo !== undefined) return false;
  g.mygo = createHttpRpcRuntime(options);
  return true;
}

/** Returns true when `globalThis.mygo` is backed by the browser HTTP RPC bridge. */
export function isHttpRpcRuntime(): boolean {
  return (globalThis as { mygo?: { transport?: unknown } }).mygo?.transport === "http-rpc";
}

/** Returns true when running inside the native MyGo WebView (Go injected `globalThis.mygo`). */
export function isNativeMyGo(): boolean {
  const rt = (globalThis as { mygo?: { transport?: unknown } }).mygo;
  return rt !== undefined && rt.transport !== "http-rpc";
}

/**
 * Legacy fake-preview flag. Always `false` in both native MyGo WebView and real Go HTTP RPC
 * runtimes; only true when a unit test explicitly injects `{ preview: true }`.
 */
export function isPreview(): boolean {
  return (globalThis as { mygo?: { preview?: boolean } }).mygo?.preview === true;
}

/** Only the standalone preview gateway confirms isolation. A missing token
 * alone proves nothing: a same-origin Hub can use an HttpOnly session. */
export async function probeIsolatedGateway(fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const health = await fetchImpl("/api/health", { cache: "no-store", signal: AbortSignal.timeout(2500) });
    if (!health.ok) return false;
    const info: unknown = await health.json();
    return typeof info === "object" && info !== null && "ok" in info && info.ok === true &&
      "isolated_db" in info && info.isolated_db === true;
  } catch {
    return false;
  }
}

/**
 * Resets the isolated Go preview SQLite database via `POST /api/reset`.
 */
export async function resetPreviewStore(
  options: HttpRpcOptions & { dataset?: "real"; seed?: boolean } = {},
): Promise<unknown> {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const body: Record<string, unknown> = {};
  if (options.dataset !== undefined) body.dataset = options.dataset;
  if (options.seed !== undefined) body.seed = options.seed;
  const response = await fetchFn(`${baseUrl}/api/reset`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = (await response.json().catch(() => ({}))) as RpcEnvelope;
  if (!response.ok || payload.error) {
    throw makeCallError(payload.error || `Reset failed with HTTP ${response.status}`, payload.code, response.status);
  }
  return payload.result;
}
