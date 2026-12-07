import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  DEFAULT_QUERY_CACHE_MAX_ENTRIES,
  buildQueryKey,
  createQueryCache,
  defaultQueryCache,
  fetchQueryCache,
  getQueryCache,
  getQueryCacheStats,
  invalidateQueryCache,
  peekStaleQueryCache,
  setQueryCache,
  syncQueryCacheVersion,
  useVersionedQuery,
} from "./query-cache";

describe("DB-Version SWR Query Cache", () => {
  test("buildQueryKey produces deterministic keys regardless of object key order", () => {
    const k1 = buildQueryKey("ledger.search", { q: "星巴克", limit: 20, status: "active" });
    const k2 = buildQueryKey("ledger.search", { status: "active", q: "星巴克", limit: 20 });
    const k3 = buildQueryKey("ledger.search", { q: "星巴克", limit: 20, status: "pending" });

    expect(k1).toBe(k2);
    expect(k1 === k3).toBe(false);
    expect(buildQueryKey("dashboard.summary")).toBe("dashboard.summary");
  });

  test("instant synchronous hit when workspace.version is unchanged and automatic invalidation on version bump", () => {
    const cache = createQueryCache();
    cache.set("ledger:2026-12", 1, { totalMinor: 12800 });

    // 同步命中：版本号未变
    expect(cache.get<{ totalMinor: number }>("ledger:2026-12", 1)).toEqual({ totalMinor: 12800 });
    expect(cache.has("ledger:2026-12", 1)).toBe(true);
    expect(cache.getStats().hits).toBe(1);

    // 版本号递增 1 -> 2：自动失效，原 key 不再同步命中，但保留 SWR 旧快照
    expect(cache.get<{ totalMinor: number }>("ledger:2026-12", 2)).toBe(undefined);
    expect(cache.size).toBe(0);
    expect(cache.peekStale<{ totalMinor: number }>("ledger:2026-12")).toEqual({ totalMinor: 12800 });
    expect(cache.getStats().activeVersion).toBe(2);

    // 写入新版本后再次同步命中并清除旧快照
    cache.set("ledger:2026-12", 2, { totalMinor: 25600 });
    expect(cache.get<{ totalMinor: number }>("ledger:2026-12", 2)).toEqual({ totalMinor: 25600 });
    expect(cache.peekStale("ledger:2026-12")).toBe(undefined);
  });

  test("inflight deduplication shares a single fetcher promise for concurrent identical requests", async () => {
    const cache = createQueryCache();
    let calls = 0;
    let resolvePending!: (val: { count: number }) => void;

    const fetcher = () => {
      calls += 1;
      return new Promise<{ count: number }>((resolve) => {
        resolvePending = resolve;
      });
    };

    const p1 = cache.fetch("calendar:2026-12", 3, fetcher);
    const p2 = cache.fetch("calendar:2026-12", 3, fetcher);
    const p3 = cache.fetch("calendar:2026-12", 3, fetcher);

    expect(calls).toBe(1);
    expect(cache.getStats().inflightCount).toBe(1);
    expect(cache.getStats().deduped).toBe(2);

    resolvePending({ count: 42 });
    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(r1).toEqual({ count: 42 });
    expect(r2).toEqual({ count: 42 });
    expect(r3).toEqual({ count: 42 });
    expect(cache.getStats().inflightCount).toBe(0);

    // 完成后后续同版本请求同步命中，不再调用 fetcher
    const r4 = await cache.fetch("calendar:2026-12", 3, fetcher);
    expect(r4).toEqual({ count: 42 });
    expect(calls).toBe(1);
  });

  test("failed fetch is never cached and allows immediate retry", async () => {
    const cache = createQueryCache();
    let attempt = 0;
    let caughtMessage = "";

    try {
      await cache.fetch("accounts:list", 1, async () => {
        attempt += 1;
        throw new Error("sqlite busy");
      });
    } catch (err) {
      caughtMessage = err instanceof Error ? err.message : String(err);
    }

    expect(caughtMessage).toBe("sqlite busy");
    expect(cache.get("accounts:list", 1)).toBe(undefined);
    expect(cache.getStats().inflightCount).toBe(0);

    const recovered = await cache.fetch("accounts:list", 1, async () => {
      attempt += 1;
      return ["招商银行", "支付宝"];
    });
    expect(recovered).toEqual(["招商银行", "支付宝"]);
    expect(attempt).toBe(2);
  });

  test("version bump or explicit invalidate prevents stale inflight response from polluting new version", async () => {
    const cache = createQueryCache();
    let resolveV1!: (val: string) => void;
    const pV1 = cache.fetch("summary", 1, () => new Promise<string>((r) => { resolveV1 = r; }));

    // 版本在请求返回前递增到 2
    cache.syncVersion(2);
    cache.set("summary", 2, "fresh-v2");

    // 晚归的 v1 响应不得覆盖 v2 缓存
    resolveV1("stale-v1");
    expect(await pV1).toBe("stale-v1");
    expect(cache.get<string>("summary", 2)).toBe("fresh-v2");

    // 显式失效也能阻断在途回写
    let resolveV2!: (val: string) => void;
    const pV2 = cache.fetch("budget", 2, () => new Promise<string>((r) => { resolveV2 = r; }));
    cache.invalidate("budget");
    resolveV2("late-after-invalidate");
    await pV2;
    expect(cache.get<string>("budget", 2)).toBe(undefined);
  });

  test("LRU cap defaults to 128 and evicts least-recently-used key while preserving hot keys", () => {
    const cache = createQueryCache();
    expect(DEFAULT_QUERY_CACHE_MAX_ENTRIES).toBe(128);
    expect(cache.getStats().maxEntries).toBe(128);

    for (let i = 0; i < 128; i += 1) {
      cache.set(`k:${i}`, 1, i);
    }
    expect(cache.size).toBe(128);

    // 触摸 k:0 提升热度，使 k:1 成为最久未使用
    expect(cache.get<number>("k:0", 1)).toBe(0);

    // 插入第 129 条，应淘汰 k:1 而保留 k:0
    cache.set("k:128", 1, 128);
    expect(cache.size).toBe(128);
    expect(cache.get<number>("k:0", 1)).toBe(0);
    expect(cache.get<number>("k:1", 1)).toBe(undefined);
    expect(cache.get<number>("k:128", 1)).toBe(128);
    expect(cache.getStats().evictions).toBe(1);
  });

  test("supports prefix, regex, predicate, and global invalidateQueryCache()", async () => {
    defaultQueryCache.reset();
    syncQueryCacheVersion(10);

    setQueryCache("ledger:2026-12", 10, [1, 2]);
    setQueryCache("ledger:2026-11", 10, [3]);
    setQueryCache("goals:all", 10, [{ id: "g1" }]);
    setQueryCache("subs:upcoming", 10, [{ id: "s1" }]);

    // 前缀失效
    invalidateQueryCache("ledger:");
    expect(getQueryCache("ledger:2026-12", 10)).toBe(undefined);
    expect(getQueryCache("ledger:2026-11", 10)).toBe(undefined);
    expect(getQueryCache("goals:all", 10)).toEqual([{ id: "g1" }]);

    // 正则失效
    invalidateQueryCache(/^goals:/);
    expect(getQueryCache("goals:all", 10)).toBe(undefined);
    expect(getQueryCache("subs:upcoming", 10)).toEqual([{ id: "s1" }]);

    // 谓词失效
    setQueryCache("audit:recent", 10, ["ok"]);
    invalidateQueryCache((k) => k.endsWith(":recent"));
    expect(getQueryCache("audit:recent", 10)).toBe(undefined);

    // 全局失效同时清除 fresh 与 SWR stale 快照
    syncQueryCacheVersion(11);
    expect(peekStaleQueryCache("subs:upcoming")).toEqual([{ id: "s1" }]);
    invalidateQueryCache();
    expect(peekStaleQueryCache("subs:upcoming")).toBe(undefined);
    expect(getQueryCacheStats().size).toBe(0);
    expect(getQueryCacheStats().staleSize).toBe(0);

    // 全局 helper fetchQueryCache 正常工作
    const fetched = await fetchQueryCache("kpi:month", 11, async () => 9900);
    expect(fetched).toBe(9900);
    expect(getQueryCache<number>("kpi:month", 11)).toBe(9900);
    defaultQueryCache.reset();
  });

  test("useVersionedQuery renders cached data synchronously on initial pass with loading=false when version unchanged", () => {
    const cache = createQueryCache();
    cache.set("networth:summary", 5, { netMinor: 880000 });
    let fetchCalls = 0;

    function Probe({ version }: { version: number }) {
      const state = useVersionedQuery(
        "networth:summary",
        version,
        async () => {
          fetchCalls += 1;
          return { netMinor: 999999 };
        },
        { cache },
      );
      return createElement(
        "div",
        null,
        `loading=${state.loading};stale=${state.isStale};val=${state.data?.netMinor ?? "none"}`,
      );
    }

    const freshHtml = renderToStaticMarkup(createElement(Probe, { version: 5 }));
    expect(freshHtml.includes("loading=false;stale=false;val=880000")).toBe(true);
    expect(fetchCalls).toBe(0);

    // 版本递增后，SWR 首帧展示旧快照且 isStale=true
    const staleHtml = renderToStaticMarkup(createElement(Probe, { version: 6 }));
    expect(staleHtml.includes("loading=false;stale=true;val=880000")).toBe(true);
  });
});
