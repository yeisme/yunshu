import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";

/**
 * `web/public/sw.js` 的策略回归测试（§0.1 I4）。
 *
 * 在 `node:vm` 中加载真实 Service Worker 脚本，伪造 `self` / `caches` / `fetch`，
 * 断言 `/api/*` 与 `/v1/*` 的 GET 请求既不会调用 `respondWith`，也不会调用 `cache.put`。
 * 脚本本身不属于任何 Lane，本文件只读它，绝不修改。
 */

const SW_PATH = fileURLToPath(new URL("../../../public/sw.js", import.meta.url));
const ORIGIN = "https://hub.example";

interface FakeRequest {
  method: string;
  url: string;
  mode: string;
}

interface Harness {
  handlers: Map<string, ((event: unknown) => void)[]>;
  cachePuts: string[];
  cacheMatches: string[];
  fetchCalls: string[];
}

function loadServiceWorker(): Harness {
  const source = readFileSync(SW_PATH, "utf8");
  const handlers = new Map<string, ((event: unknown) => void)[]>();
  const cachePuts: string[] = [];
  const cacheMatches: string[] = [];
  const fetchCalls: string[] = [];

  const cache = {
    addAll: async () => undefined,
    put: async (request: FakeRequest) => {
      cachePuts.push(request.url);
    },
    match: async (request: FakeRequest) => {
      cacheMatches.push(request.url);
      return undefined;
    },
  };
  const caches = {
    open: async () => cache,
    keys: async () => [],
    delete: async () => true,
    match: async () => undefined,
  };
  const fetch = async (request: FakeRequest) => {
    fetchCalls.push(request.url);
    return { ok: true, clone: () => ({ ok: true }) };
  };
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, handler: (event: unknown) => void) => {
      const list = handlers.get(type) ?? [];
      list.push(handler);
      handlers.set(type, list);
    },
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
  };

  const context = createContext({ self, caches, fetch, URL, Promise, console });
  runInContext(source, context);

  return { handlers, cachePuts, cacheMatches, fetchCalls };
}

async function dispatchFetch(
  harness: Harness,
  request: FakeRequest,
): Promise<{ respondWith: unknown[]; waitUntil: unknown[] }> {
  const respondWith: unknown[] = [];
  const waitUntil: unknown[] = [];
  const event = {
    request,
    respondWith: (value: unknown) => respondWith.push(value),
    waitUntil: (value: unknown) => waitUntil.push(value),
  };
  for (const handler of harness.handlers.get("fetch") ?? []) handler(event);
  // 让 respondWith 的 promise 链跑完，才能观察到是否发生 cache.put。
  for (const value of respondWith) await Promise.resolve(value).catch(() => undefined);
  return { respondWith, waitUntil };
}

describe("service worker cache policy", () => {
  test("never intercepts or caches /api/* and /v1/* GET responses", async () => {
    const paths = [
      "/api/rpc/Ledger/CreateEntry",
      "/api/events",
      "/api/reset",
      "/v1/healthz",
      "/v1/widgets/snapshot",
      "/v1/vault/refresh",
    ];
    for (const path of paths) {
      const harness = loadServiceWorker();
      const result = await dispatchFetch(harness, {
        method: "GET",
        url: `${ORIGIN}${path}`,
        mode: "cors",
      });
      expect(`${path} respondWith=${result.respondWith.length}`).toBe(`${path} respondWith=0`);
      expect(`${path} cache.put=${harness.cachePuts.length}`).toBe(`${path} cache.put=0`);
      expect(`${path} cache.match=${harness.cacheMatches.length}`).toBe(`${path} cache.match=0`);
      expect(`${path} fetch=${harness.fetchCalls.length}`).toBe(`${path} fetch=0`);
    }
  });

  test("also ignores non-GET API writes", async () => {
    const harness = loadServiceWorker();
    const result = await dispatchFetch(harness, {
      method: "POST",
      url: `${ORIGIN}/api/rpc/Ledger/CreateEntry`,
      mode: "cors",
    });
    expect(result.respondWith.length).toBe(0);
    expect(harness.cachePuts.length).toBe(0);
    expect(harness.fetchCalls.length).toBe(0);
  });

  test("ignores cross-origin requests entirely", async () => {
    const harness = loadServiceWorker();
    const result = await dispatchFetch(harness, {
      method: "GET",
      url: "https://cdn.example/app.js",
      mode: "cors",
    });
    expect(result.respondWith.length).toBe(0);
    expect(harness.cachePuts.length).toBe(0);
  });

  test("still serves fingerprinted static assets and caches them (harness sanity check)", async () => {
    const harness = loadServiceWorker();
    const result = await dispatchFetch(harness, {
      method: "GET",
      url: `${ORIGIN}/assets/index-abc123.js`,
      mode: "no-cors",
    });
    expect(result.respondWith.length).toBe(1);
    expect(harness.cachePuts).toEqual([`${ORIGIN}/assets/index-abc123.js`]);
  });

  test("falls back to the app shell for offline navigations", async () => {
    const harness = loadServiceWorker();
    const result = await dispatchFetch(harness, {
      method: "GET",
      url: `${ORIGIN}/ledger`,
      mode: "navigate",
    });
    expect(result.respondWith.length).toBe(1);
    // 导航请求走「网络优先」，绝不把 API 响应写进缓存。
    expect(harness.cachePuts.length).toBe(0);
  });
});
