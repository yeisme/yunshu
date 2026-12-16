import { resetCategoryCatalogue, syncCategoriesFromBackend } from "@/lib/categories";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Profiles, Workspace, type WorkspaceInfo } from "@/mygo";
import {
  EVENT_PWA_AUTH_READY,
  EVENT_PWA_AUTH_REQUIRED,
  isHttpRpcRuntime,
  subscribeWorkspaceEvents,
} from "@/lib/go-rpc";
import { primeHubId } from "@/lib/offline-queue";
import { logger } from "@/lib/logger";
import {
  buildQueryKey,
  defaultQueryCache,
  invalidateQueryCache,
  syncQueryCacheVersion,
  useVersionedQuery,
} from "@/lib/query-cache";

export {
  defaultQueryCache,
  invalidateQueryCache,
  syncQueryCacheVersion,
  useVersionedQuery,
};

export interface GoState<T> {
  data: T | null;
  error: Error | null;
  loading: boolean;
  reload: () => void;
}

export interface UseGoOptions {
  /** 显式 SWR 缓存命名空间（缺省时按调用签名与依赖自动推导，按 workspace scopeKey/version 自动失效）。 */
  cacheKey?: string;
  /** 为 false 时绕过内存 SWR 缓存，直接发 RPC。默认 true。 */
  cache?: boolean;
  /** 同版本 SWR 命中后是否在后台静默 revalidate，默认 true（保障 0.1ms 首帧渲染与跨页写后新鲜度）。 */
  revalidateOnMount?: boolean;
}

type ReadState<T> = Omit<GoState<T>, "reload">;

interface ScopedLoadOptions {
  cacheKey?: string | null;
  force?: boolean;
  revalidate?: boolean;
}

const boundFnIds = new WeakMap<Function, number>();
let nextBoundFnId = 1;

function deriveCallSignature(call: () => Promise<unknown>): string {
  // mygo-runtime bind() 返回的对象带有 .with 且是模块级单例，使用 WeakMap 避免共用函数体碰撞。
  if (typeof (call as { with?: unknown }).with === "function") {
    let id = boundFnIds.get(call);
    if (id === undefined) {
      id = nextBoundFnId++;
      boundFnIds.set(call, id);
    }
    return `bound#${id}`;
  }
  return `fn:${Function.prototype.toString.call(call).replace(/\s+/g, " ").trim().slice(0, 240)}`;
}

function normalizeDepForKey(value: unknown, depth = 0): unknown {
  if (depth > 3) return "[depth]";
  if (value === null || value === undefined) return value;
  const kind = typeof value;
  if (kind === "string" || kind === "number" || kind === "boolean") return value;
  if (Array.isArray(value)) {
    return value.slice(0, 32).map((item) => normalizeDepForKey(item, depth + 1));
  }
  if (kind === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).slice(0, 32).sort()) {
      out[key] = normalizeDepForKey((value as Record<string, unknown>)[key], depth + 1);
    }
    return out;
  }
  return `[${kind}]`;
}

// A mounted hook can outlive several workspaces. Mask its snapshot during render, before effect cleanup.
export function createScopedRead<T>() {
  const empty: ReadState<T> = { data: null, error: null, loading: true };
  let state = empty;
  let owner: string | null = null;
  let ownerCacheKey: string | null = null;
  let generation = 0;
  let cachedSnapSig: string | null = null;
  let cachedSnapData: T | undefined;
  let cachedSnap: ReadState<T> | null = null;
  const listeners = new Set<() => void>();
  function publish(next: ReadState<T>) {
    state = next;
    for (const listener of listeners) listener();
  }
  return {
    snapshot: (scope: string | null, cacheKey?: string | null): ReadState<T> => {
      if (scope !== null && cacheKey && (owner !== scope || ownerCacheKey !== cacheKey)) {
        const peek = defaultQueryCache.peekSnapshot<T>(cacheKey, scope);
        if (peek.isFresh && peek.data !== undefined) {
          const sig = `${scope}\u0000${cacheKey}`;
          if (cachedSnap && cachedSnapSig === sig && Object.is(cachedSnapData, peek.data)) {
            return cachedSnap;
          }
          cachedSnapSig = sig;
          cachedSnapData = peek.data;
          cachedSnap = { data: peek.data, error: null, loading: false };
          return cachedSnap;
        }
      }
      return owner === scope ? state : empty;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    cancel() { generation++; },
    async load(scope: string, call: () => Promise<T>, options?: ScopedLoadOptions) {
      const cacheKey = options?.cacheKey ?? null;
      const force = Boolean(options?.force);
      const revalidate = options?.revalidate ?? true;

      if (owner !== scope) state = empty;
      owner = scope;
      ownerCacheKey = cacheKey;
      const request = ++generation;

      if (cacheKey && scope !== "standalone") {
        defaultQueryCache.syncVersion(scope);
      }

      if (cacheKey && !force && defaultQueryCache.has(cacheKey, scope)) {
        const cached = defaultQueryCache.get<T>(cacheKey, scope);
        if (cached !== undefined) {
          publish({ data: cached, error: null, loading: false });
          if (!revalidate) return;
          const started = performance.now();
          try {
            const fresh = await defaultQueryCache.fetch(cacheKey, scope, call, { force: true });
            if (request !== generation) return;
            const duration = Math.round(performance.now() - started);
            if (duration > 500) logger.warn("rpc", "slow_rpc", "Go 数据读取耗时 " + duration + " ms", { duration_ms: duration });
            publish({ data: fresh, error: null, loading: false });
          } catch (reason) {
            if (request !== generation) return;
            const error = reason instanceof Error ? reason : new Error(String(reason));
            logger.error("rpc", "rpc_failed", error.message || "Go 接口调用失败", {
              duration_ms: Math.round(performance.now() - started), error_code: error.name || "RPC_ERROR",
            });
          }
          return;
        }
      }

      const started = performance.now();
      publish({ ...state, loading: true, error: null });
      try {
        const data = cacheKey
          ? await defaultQueryCache.fetch(cacheKey, scope, call, { force })
          : await call();
        if (request !== generation) return;
        const duration = Math.round(performance.now() - started);
        if (duration > 500) logger.warn("rpc", "slow_rpc", "Go 数据读取耗时 " + duration + " ms", { duration_ms: duration });
        publish({ data, error: null, loading: false });
      } catch (reason) {
        if (request !== generation) return;
        const error = reason instanceof Error ? reason : new Error(String(reason));
        logger.error("rpc", "rpc_failed", error.message || "Go 接口调用失败", {
          duration_ms: Math.round(performance.now() - started), error_code: error.name || "RPC_ERROR",
        });
        publish({ data: null, error, loading: false });
      }
    },
  };
}

export const EVENT_WORKSPACE_DATA_CHANGED = "yunshu:workspace-data-changed";

export function useGo<T>(call: () => Promise<T>, deps: unknown[], options?: UseGoOptions): GoState<T> {
  const workspace = useContext(WorkspaceContext);
  const scope = workspace ? workspace.scopeKey : "standalone";
  const syncRevision = workspace?.syncRevision ?? 0;
  const cacheEnabled = options?.cache !== false && (workspace !== null || Boolean(options?.cacheKey));
  const cacheNamespace = options?.cacheKey ?? (cacheEnabled ? deriveCallSignature(call) : null);
  const resolvedCacheKey = cacheEnabled && cacheNamespace
    ? buildQueryKey(cacheNamespace, normalizeDepForKey(deps))
    : null;
  const revalidateOnMount = options?.revalidateOnMount ?? true;

  const [read] = useState(createScopedRead<T>);
  const snapshot = useCallback(() => read.snapshot(scope, resolvedCacheKey), [read, scope, resolvedCacheKey]);
  const state = useSyncExternalStore(read.subscribe, snapshot, snapshot);
  const [tick, setTick] = useState(0);
  const handledTickRef = useRef(0);
  const handledSyncRevRef = useRef(syncRevision);
  const cacheKeyRef = useRef<string | null>(resolvedCacheKey);
  cacheKeyRef.current = resolvedCacheKey;

  useEffect(() => {
    if (scope === null) return;
    const syncBumped = syncRevision !== handledSyncRevRef.current;
    handledSyncRevRef.current = syncRevision;
    const force = tick !== handledTickRef.current || syncBumped;
    handledTickRef.current = tick;
    void read.load(scope, call, {
      cacheKey: resolvedCacheKey,
      force,
      revalidate: revalidateOnMount,
    });
    return read.cancel;
    // The caller supplies the dependencies of its RPC.
  }, [read, scope, syncRevision, resolvedCacheKey, revalidateOnMount, ...deps, tick]);

  const reload = useCallback(() => {
    if (cacheKeyRef.current) {
      invalidateQueryCache(cacheKeyRef.current);
    }
    setTick(t => t + 1);
  }, []);
  return { ...state, reload };
}

interface WorkspaceState {
  info: WorkspaceInfo | null;
  scopeKey: string | null;
  profileId: string | null;
  version: number;
  syncRevision: number;
  loading: boolean;
  error: string | null;

  refresh: () => Promise<void>;
  notifyDataChanged: () => void;
}

const WorkspaceContext = createContext<WorkspaceState | null>(null);

export function workspaceScopeKey(profileId: string, dataset: string, visit: number) {
  return JSON.stringify([profileId, dataset, visit]);
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<
    Pick<WorkspaceState, "info" | "scopeKey" | "version" | "profileId" | "syncRevision" | "loading" | "error">
  >({
    info: null,
    scopeKey: null,
    version: 0,
    profileId: null,
    syncRevision: 0,
    loading: true,
    error: null,
  });
  const generation = useRef(0);
  const hasInfoRef = useRef(false);
  hasInfoRef.current = state.info !== null;

  const update = useCallback(async () => {
    const visit = ++generation.current;
    invalidateQueryCache();
    resetCategoryCatalogue();
    setState(last => ({ ...last, info: null, scopeKey: null, profileId: null, loading: true, error: null }));
    try {
      const [info, profiles] = await Promise.all([Workspace.info(), Profiles.listProfiles().catch(() => null)]);
      if (visit !== generation.current) return;
      const profileId = profiles?.active_profile_id ?? null;
      const scopeKey = workspaceScopeKey(profileId ?? "", info.dataset, visit);
      syncQueryCacheVersion(scopeKey);
      setState(last => ({
        ...last,
        info,
        profileId,
        version: visit,
        scopeKey,
        loading: false,
        error: null,
      }));
      void syncCategoriesFromBackend();
      if (isHttpRpcRuntime()) {
        void primeHubId().catch(() => undefined);
      }
    } catch (err) {
      if (visit !== generation.current) return;
      const message = err instanceof Error ? err.message : String(err || "无法连接到云枢服务");
      setState(last => ({ ...last, loading: false, error: message }));
    }
  }, []);

  // 静默刷新：收到 SSE 变更或离线队列回传后仅失效查询缓存并递增 syncRevision，
  // 绝不清空 info/scopeKey，从而避免卸载页面、闪烁骨架屏或打断用户当前弹窗。
  const notifyDataChanged = useCallback(() => {
    invalidateQueryCache();
    setState(last => ({ ...last, syncRevision: last.syncRevision + 1 }));
    void syncCategoriesFromBackend();
    if (!hasInfoRef.current) {
      void update();
    }
  }, [update]);

  useEffect(() => {
    if (state.scopeKey) {
      syncQueryCacheVersion(state.scopeKey);
    }
  }, [state.scopeKey, state.version]);

  useEffect(() => {
    void update();
    return () => { generation.current++; };
  }, [update]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onDataChanged = () => notifyDataChanged();
    window.addEventListener(EVENT_WORKSPACE_DATA_CHANGED, onDataChanged);
    return () => {
      window.removeEventListener(EVENT_WORKSPACE_DATA_CHANGED, onDataChanged);
    };
  }, [notifyDataChanged]);

  useEffect(() => {
    if (!isHttpRpcRuntime() || typeof window === "undefined") return;
    let unsubscribe: (() => void) | null = null;
    let debounceTimer: number | null = null;
    const scheduleQuietRefresh = () => {
      if (debounceTimer !== null) return;
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        notifyDataChanged();
      }, 120);
    };
    const startStream = () => {
      if (unsubscribe) return;
      unsubscribe = subscribeWorkspaceEvents(scheduleQuietRefresh);
    };
    const stopStream = () => {
      if (debounceTimer !== null) {
        window.clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
    };
    // 无论内存 Bearer Token 还是 HttpOnly Cookie 刷新后免密恢复，只要 Workspace.info() 已就绪即自动连接 SSE。
    if (state.info) {
      startStream();
    }
    window.addEventListener(EVENT_PWA_AUTH_READY, startStream);
    window.addEventListener(EVENT_PWA_AUTH_REQUIRED, stopStream);
    return () => {
      window.removeEventListener(EVENT_PWA_AUTH_READY, startStream);
      window.removeEventListener(EVENT_PWA_AUTH_REQUIRED, stopStream);
      stopStream();
    };
  }, [state.info, notifyDataChanged]);

  const refresh = useCallback(() => update().catch(() => {}), [update]);
  const value = useMemo(
    () => ({ ...state, refresh, notifyDataChanged }),
    [state, refresh, notifyDataChanged],
  );
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceState {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace outside WorkspaceProvider");
  return ctx;
}
