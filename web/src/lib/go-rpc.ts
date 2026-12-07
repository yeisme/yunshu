/**
 * Real Browser HTTP RPC transport for Yunshu v2.2.
 *
 * Inside the native MyGo desktop WebView, `globalThis.mygo` is injected directly by Go and this
 * module leaves it completely untouched. Outside native WebView (Vite dev server, `web/cmd/preview`,
 * and CDP audits), `installHttpRpcRuntime()` installs a thin `globalThis.mygo` bridge that forwards
 * every generated `@/mygo` call directly to `POST /api/rpc/{Service}/{Method}` on the real Go
 * SQLite engine (`web/cmd/preview`).
 */

export interface HttpRpcCallError extends Error {
  name: "CallError";
  code?: string;
  status?: number;
}

export interface HttpRpcOptions {
  /** Base origin for `/api/*` requests (default `""`, same-origin or Vite `/api` proxy). */
  baseUrl?: string;
  /** Injectable `fetch` implementation for unit tests. */
  fetchImpl?: typeof fetch;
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

function normalizeBaseUrl(baseUrl?: string): string {
  const raw = (baseUrl ?? "").trim();
  return raw ? raw.replace(/\/+$/, "") : "";
}

function makeCallError(message: string, code?: string, status?: number): HttpRpcCallError {
  const cleanCode = code?.trim() || undefined;
  const cleanMsg = message?.trim() || "RPC request failed";
  const fullMessage =
    cleanCode && !cleanMsg.includes(cleanCode) ? `${cleanCode}: ${cleanMsg}` : cleanMsg;
  const err = new Error(fullMessage) as HttpRpcCallError;
  err.name = "CallError";
  if (cleanCode) err.code = cleanCode;
  if (status !== undefined) err.status = status;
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

export function createHttpRpcRuntime(options: HttpRpcOptions = {}): HttpRpcRuntime {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  let channelSeq = 0;

  const callWith = async (
    method: string,
    args: unknown[] = [],
    callOptions?: { signal?: AbortSignal },
  ): Promise<unknown> => {
    const [service, fn] = splitMethodName(method);
    const url = `${baseUrl}/api/rpc/${encodeURIComponent(service)}/${encodeURIComponent(fn)}`;
    const response = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Array.isArray(args) ? args : []),
      signal: callOptions?.signal,
    });

    const text = await response.text();
    let payload: RpcEnvelope | null = null;
    if (text.trim()) {
      try {
        payload = JSON.parse(text) as RpcEnvelope;
      } catch {
        if (!response.ok) {
          throw makeCallError(
            `${method} failed with HTTP ${response.status}: ${text.slice(0, 200)}`,
            undefined,
            response.status,
          );
        }
        throw makeCallError(`${method} returned non-JSON response`, "YUNSHU_INTERNAL", response.status);
      }
    }

    if (!response.ok || (payload && typeof payload.error === "string" && payload.error.length > 0)) {
      throw makeCallError(
        payload?.error || `${method} failed with HTTP ${response.status}`,
        payload?.code,
        response.status,
      );
    }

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

/** Returns true when `globalThis.mygo` is backed by the browser HTTP RPC bridge (`web/cmd/preview`). */
export function isHttpRpcRuntime(): boolean {
  return (globalThis as { mygo?: { transport?: unknown } }).mygo?.transport === "http-rpc";
}

/** Returns true when running inside the native MyGo desktop WebView (Go injected `globalThis.mygo`). */
export function isNativeMyGo(): boolean {
  const rt = (globalThis as { mygo?: { transport?: unknown } }).mygo;
  return rt !== undefined && rt.transport !== "http-rpc";
}

/**
 * Legacy fake-preview flag. Always `false` in both native MyGo WebView and real Go HTTP RPC
 * (`web/cmd/preview`) runtimes; only true when a unit test explicitly injects `{ preview: true }`.
 */
export function isPreview(): boolean {
  return (globalThis as { mygo?: { preview?: boolean } }).mygo?.preview === true;
}

/**
 * Resets the isolated Go preview SQLite database via `POST /api/reset`.
 */
export async function resetPreviewStore(
  options: HttpRpcOptions & { dataset?: "demo" | "real"; seed?: boolean } = {},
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
