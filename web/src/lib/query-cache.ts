import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

/**
 * DB-Version SWR Query Cache (v2.2):
 * - 以 workspace.version / scopeVersion 为版本键的内存级 SWR 查询缓存
 * - 同版本 O(1) 同步命中（零加载闪烁），版本变更自动失效旧条目
 * - 并发相同 key+version 请求自动合并（inflight deduplication），失败不写入缓存
 * - LRU 容量上限（默认 128 keys），显式 invalidateQueryCache() 立即清空并阻断旧回写
 */

export const DEFAULT_QUERY_CACHE_MAX_ENTRIES = 128;

export type QueryVersion = number | string;

export interface QueryCacheEntry<T = unknown> {
  readonly key: string;
  readonly version: QueryVersion;
  readonly data: T;
  readonly updatedAt: number;
}

export interface QueryCacheOptions {
  /** LRU 最大条目数，默认 128。 */
  maxEntries?: number;
}

export interface QueryCacheFetchOptions {
  /** 为 true 时忽略当前缓存强制重新拉取（仍合并同代并发请求）。 */
  force?: boolean;
}

export type QueryCacheInvalidationMatcher = string | RegExp | ((key: string) => boolean);

export interface QueryCacheStats {
  readonly size: number;
  readonly staleSize: number;
  readonly inflightCount: number;
  readonly maxEntries: number;
  readonly activeVersion: QueryVersion | null;
  readonly hits: number;
  readonly misses: number;
  readonly deduped: number;
  readonly evictions: number;
}

interface InflightRecord<T = unknown> {
  readonly version: QueryVersion;
  readonly epoch: number;
  readonly promise: Promise<T>;
}

/** 稳定序列化参数对象，确保属性顺序不同但语义相同的请求生成同一缓存键。 */
function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value instanceof Date) return value.toISOString();
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const v = (value as Record<string, unknown>)[key];
    if (v !== undefined) sorted[key] = canonicalize(v);
  }
  return sorted;
}

/** 构造规范化的查询缓存键，例如 buildQueryKey("ledger.page", { month: "2026-12", page: 1 })。 */
export function buildQueryKey(namespace: string, params?: unknown): string {
  if (params === undefined) return namespace;
  return `${namespace}:${JSON.stringify(canonicalize(params))}`;
}

function matchesKey(key: string, matcher?: QueryCacheInvalidationMatcher): boolean {
  if (matcher === undefined) return true;
  if (typeof matcher === "string") return key === matcher || key.startsWith(matcher);
  if (matcher instanceof RegExp) return matcher.test(key);
  return matcher(key);
}

export class VersionedQueryCache {
  private readonly maxEntries: number;
  private readonly entries = new Map<string, QueryCacheEntry>();
  private readonly staleEntries = new Map<string, QueryCacheEntry>();
  private readonly inflight = new Map<string, InflightRecord>();
  private readonly listeners = new Set<() => void>();
  private readonly keyEpochs = new Map<string, number>();

  private activeVersion: QueryVersion | null = null;
  private globalEpoch = 0;
  private hitCount = 0;
  private missCount = 0;
  private dedupeCount = 0;
  private evictionCount = 0;

  constructor(options: QueryCacheOptions = {}) {
    const cap = options.maxEntries ?? DEFAULT_QUERY_CACHE_MAX_ENTRIES;
    this.maxEntries = Number.isFinite(cap) && cap >= 1 ? Math.floor(cap) : DEFAULT_QUERY_CACHE_MAX_ENTRIES;
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private inflightMapKey(key: string, version: QueryVersion): string {
    return `${String(version)}\u0000${key}`;
  }

  private getKeyEpoch(key: string): number {
    return this.globalEpoch + (this.keyEpochs.get(key) ?? 0);
  }

  private touchLru<T>(map: Map<string, T>, key: string, value: T, trackEviction: boolean): void {
    if (map.has(key)) {
      map.delete(key);
    } else if (map.size >= this.maxEntries) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) {
        map.delete(oldestKey);
        if (trackEviction) this.evictionCount += 1;
      }
    }
    map.set(key, value);
  }

  /**
   * 同步当前 workspace.version。
   * 当版本变化时，自动将所有旧版本 fresh 缓存移出（降级为 SWR 过渡快照），
   * 并递增 epoch 以防止旧版本在途请求晚归污染新版本缓存。
   */
  syncVersion(version: QueryVersion): boolean {
    if (this.activeVersion === version) return false;
    const hadPrevious = this.activeVersion !== null;
    this.activeVersion = version;
    if (!hadPrevious) return false;

    this.globalEpoch += 1;
    if (this.entries.size > 0) {
      for (const [k, entry] of this.entries) {
        this.touchLru(this.staleEntries, k, entry, false);
      }
      this.entries.clear();
    }
    this.inflight.clear();
    this.notify();
    return true;
  }

  /**
   * 同步读取缓存：
   * - 版本未变且命中时立即返回数据并刷新 LRU 热度；
   * - 版本已变更时自动触发失效并返回 undefined。
   */
  get<T>(key: string, version: QueryVersion): T | undefined {
    this.syncVersion(version);
    const entry = this.entries.get(key);
    if (!entry || entry.version !== version) {
      this.missCount += 1;
      return undefined;
    }
    this.hitCount += 1;
    this.touchLru(this.entries, key, entry, false);
    return entry.data as T;
  }

  /** 不改变统计计数，检查同版本有效条目是否存在。 */
  has(key: string, version: QueryVersion): boolean {
    if (this.activeVersion !== null && this.activeVersion !== version) return false;
    const entry = this.entries.get(key);
    return entry !== undefined && entry.version === version;
  }

  /**
   * 无副作用快照读取（适用于 React useSyncExternalStore）：
   * 返回当前同版本有效缓存或 SWR 过期快照，不触发 syncVersion 副作用。
   */
  peekSnapshot<T>(key: string, version: QueryVersion): {
    readonly data: T | undefined;
    readonly isFresh: boolean;
    readonly isStale: boolean;
    readonly updatedAt: number | undefined;
  } {
    const fresh = this.entries.get(key);
    if (fresh && fresh.version === version) {
      return {
        data: fresh.data as T,
        isFresh: true,
        isStale: false,
        updatedAt: fresh.updatedAt,
      };
    }
    if (fresh && fresh.version !== version) {
      return {
        data: fresh.data as T,
        isFresh: false,
        isStale: true,
        updatedAt: fresh.updatedAt,
      };
    }
    const stale = this.staleEntries.get(key);
    if (stale) {
      return {
        data: stale.data as T,
        isFresh: false,
        isStale: true,
        updatedAt: stale.updatedAt,
      };
    }
    return {
      data: undefined,
      isFresh: false,
      isStale: false,
      updatedAt: undefined,
    };
  }

  /** 读取上一版本的 SWR 过期快照（在显式 invalidate 后返回 undefined）。 */
  peekStale<T>(key: string): T | undefined {
    const stale = this.staleEntries.get(key);
    if (stale) return stale.data as T;
    return undefined;
  }

  /** 手动写入某版本缓存（自动维护 LRU 128 上限）。 */
  set<T>(key: string, version: QueryVersion, data: T): QueryCacheEntry<T> {
    this.syncVersion(version);
    const entry: QueryCacheEntry<T> = {
      key,
      version,
      data,
      updatedAt: Date.now(),
    };
    this.touchLru(this.entries, key, entry, true);
    this.staleEntries.delete(key);
    this.notify();
    return entry;
  }

  /**
   * 版本感知的 SWR 拉取：
   * 1. 若同版本缓存命中且非 force，直接返回已解析数据；
   * 2. 若同 key+version 已有在途请求，直接复用同一 Promise（inflight deduplication）；
   * 3. 请求成功后仅当版本与失效 epoch 仍有效时才写入缓存，避免旧响应覆写新版本。
   */
  fetch<T>(
    key: string,
    version: QueryVersion,
    fetcher: () => Promise<T>,
    options: QueryCacheFetchOptions = {},
  ): Promise<T> {
    this.syncVersion(version);

    if (!options.force) {
      const cached = this.get<T>(key, version);
      if (cached !== undefined) {
        return Promise.resolve(cached);
      }
    }

    const reqKey = this.inflightMapKey(key, version);
    const existing = this.inflight.get(reqKey);
    if (existing && existing.epoch === this.getKeyEpoch(key)) {
      this.dedupeCount += 1;
      return existing.promise as Promise<T>;
    }

    const startEpoch = this.getKeyEpoch(key);
    let sourcePromise: Promise<T>;
    try {
      sourcePromise = Promise.resolve(fetcher());
    } catch (err) {
      return Promise.reject(err);
    }

    const run = sourcePromise
      .then((data) => {
        if (this.activeVersion === version && this.getKeyEpoch(key) === startEpoch) {
          const entry: QueryCacheEntry<T> = {
            key,
            version,
            data,
            updatedAt: Date.now(),
          };
          this.touchLru(this.entries, key, entry, true);
          this.staleEntries.delete(key);
          this.notify();
        }
        return data;
      })
      .finally(() => {
        const current = this.inflight.get(reqKey);
        if (current && current.promise === run) {
          this.inflight.delete(reqKey);
        }
      });

    this.inflight.set(reqKey, {
      version,
      epoch: startEpoch,
      promise: run,
    });
    return run;
  }

  /**
   * 显式失效缓存：
   * - 无参：清空全部 fresh、stale 与在途记录；
   * - 传入前缀字符串 / 正则 / 谓词：精准失效匹配键，且阻断这些键已发出的在途旧回写。
   */
  invalidate(matcher?: QueryCacheInvalidationMatcher): void {
    if (matcher === undefined) {
      this.globalEpoch += 1;
      this.entries.clear();
      this.staleEntries.clear();
      this.inflight.clear();
      this.keyEpochs.clear();
      this.notify();
      return;
    }

    let changed = false;
    for (const key of Array.from(this.entries.keys())) {
      if (matchesKey(key, matcher)) {
        this.entries.delete(key);
        this.keyEpochs.set(key, (this.keyEpochs.get(key) ?? 0) + 1);
        changed = true;
      }
    }
    for (const key of Array.from(this.staleEntries.keys())) {
      if (matchesKey(key, matcher)) {
        this.staleEntries.delete(key);
        this.keyEpochs.set(key, (this.keyEpochs.get(key) ?? 0) + 1);
        changed = true;
      }
    }
    for (const [reqKey] of Array.from(this.inflight.entries())) {
      const sep = reqKey.indexOf("\u0000");
      const rawKey = sep >= 0 ? reqKey.slice(sep + 1) : reqKey;
      if (matchesKey(rawKey, matcher)) {
        this.inflight.delete(reqKey);
        this.keyEpochs.set(rawKey, (this.keyEpochs.get(rawKey) ?? 0) + 1);
        changed = true;
      }
    }
    if (changed) {
      this.notify();
    }
  }

  /** 重置统计计数并清空全部状态（用于测试或工作区彻底重置）。 */
  reset(): void {
    this.invalidate();
    this.activeVersion = null;
    this.hitCount = 0;
    this.missCount = 0;
    this.dedupeCount = 0;
    this.evictionCount = 0;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  get size(): number {
    return this.entries.size;
  }

  getStats(): QueryCacheStats {
    return {
      size: this.entries.size,
      staleSize: this.staleEntries.size,
      inflightCount: this.inflight.size,
      maxEntries: this.maxEntries,
      activeVersion: this.activeVersion,
      hits: this.hitCount,
      misses: this.missCount,
      deduped: this.dedupeCount,
      evictions: this.evictionCount,
    };
  }
}

export function createQueryCache(options?: QueryCacheOptions): VersionedQueryCache {
  return new VersionedQueryCache(options);
}

/** 全局默认 DB-Version SWR 查询缓存单例（LRU 上限 128）。 */
export const defaultQueryCache = createQueryCache({
  maxEntries: DEFAULT_QUERY_CACHE_MAX_ENTRIES,
});

export function syncQueryCacheVersion(version: QueryVersion): boolean {
  return defaultQueryCache.syncVersion(version);
}

export function getQueryCache<T>(key: string, version: QueryVersion): T | undefined {
  return defaultQueryCache.get<T>(key, version);
}

export function setQueryCache<T>(key: string, version: QueryVersion, data: T): QueryCacheEntry<T> {
  return defaultQueryCache.set(key, version, data);
}

export function peekStaleQueryCache<T>(key: string): T | undefined {
  return defaultQueryCache.peekStale<T>(key);
}

export function fetchQueryCache<T>(
  key: string,
  version: QueryVersion,
  fetcher: () => Promise<T>,
  options?: QueryCacheFetchOptions,
): Promise<T> {
  return defaultQueryCache.fetch(key, version, fetcher, options);
}

export function invalidateQueryCache(matcher?: QueryCacheInvalidationMatcher): void {
  defaultQueryCache.invalidate(matcher);
}

export function getQueryCacheStats(): QueryCacheStats {
  return defaultQueryCache.getStats();
}

export interface UseVersionedQueryOptions {
  /** 为 false 时暂停自动拉取，默认 true。 */
  enabled?: boolean;
  /** 版本变更重拉期间是否展示上一版本 SWR 旧数据，默认 true。 */
  keepPreviousData?: boolean;
  /** 可选注入自定义缓存实例（默认使用全局 defaultQueryCache）。 */
  cache?: VersionedQueryCache;
}

export interface UseVersionedQueryState<T> {
  readonly data: T | null;
  readonly error: Error | null;
  /** 首次无可用数据且正在加载时为 true。 */
  readonly loading: boolean;
  /** 已有 SWR 旧数据但在后台刷新新版本时为 true。 */
  readonly revalidating: boolean;
  /** 当前展示数据是否为上一版本 SWR 快照。 */
  readonly isStale: boolean;
  readonly reload: () => void;
}

/**
 * React SWR Hook：
 * - 当 workspace.version 未变化且命中缓存时，首帧即可同步拿到 data 且 loading = false；
 * - 版本号递增时自动触发后台 revalidation，并在 keepPreviousData = true 时平滑展示上一版本数据。
 */
export function useVersionedQuery<T>(
  key: string | null,
  version: QueryVersion | null,
  fetcher: () => Promise<T>,
  options: UseVersionedQueryOptions = {},
): UseVersionedQueryState<T> {
  const { enabled = true, keepPreviousData = true, cache = defaultQueryCache } = options;
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const [error, setError] = useState<Error | null>(null);
  const [fetching, setFetching] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  const subscribe = useCallback((listener: () => void) => cache.subscribe(listener), [cache]);
  const getSnapshot = useCallback(() => {
    if (!key || version === null) {
      return { data: undefined as T | undefined, isFresh: false, isStale: false, updatedAt: undefined };
    }
    return cache.peekSnapshot<T>(key, version);
  }, [cache, key, version]);

  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    if (!enabled || !key || version === null) {
      setFetching(false);
      return;
    }

    cache.syncVersion(version);
    const force = reloadTick > 0;
    if (!force && cache.has(key, version)) {
      // 刷新 LRU 热度，不触发网络/IPC 请求
      cache.get<T>(key, version);
      setError(null);
      setFetching(false);
      return;
    }

    let cancelled = false;
    setError(null);
    setFetching(true);

    void cache
      .fetch<T>(key, version, () => fetcherRef.current(), { force })
      .then(() => {
        if (!cancelled) {
          setError(null);
          setFetching(false);
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setError(reason instanceof Error ? reason : new Error(String(reason)));
          setFetching(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [cache, enabled, key, version, reloadTick]);

  const reload = useCallback(() => {
    setReloadTick((t) => t + 1);
  }, []);

  const visibleData = snap.isFresh
    ? (snap.data ?? null)
    : keepPreviousData && snap.isStale
      ? (snap.data ?? null)
      : null;

  const isStale = !snap.isFresh && visibleData !== null;
  const loading = enabled && key !== null && version !== null && visibleData === null && (fetching || !snap.isFresh);
  const revalidating = enabled && fetching && visibleData !== null;

  return {
    data: visibleData,
    error,
    loading,
    revalidating,
    isStale,
    reload,
  };
}
