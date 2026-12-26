import { describe, expect, test } from "bun:test";
import { isCallError } from "mygo-runtime";
import {
  createHttpRpcRuntime,
  getRpcBaseUrl,
  getRpcCandidateUrls,
  installHttpRpcRuntime,
  isHttpRpcRuntime,
  isNativeMyGo,
  probeIsolatedGateway,
  resetPreviewStore,
  setRpcBaseUrl,
  setRpcCandidateUrls,
} from "./go-rpc";

describe("Real Browser HTTP RPC transport (go-rpc)", () => {
  test("forwards Service.Method calls to POST /api/rpc/{Service}/{Method} and unwraps result", async () => {
    const seen: Array<{ url: string; method: string; body: string }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({
        url: String(input),
        method: init?.method ?? "GET",
        body: String(init?.body ?? ""),
      });
      return new Response(JSON.stringify({ result: { dataset: "real", total_count: 3 } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const rt = createHttpRpcRuntime({ baseUrl: "http://127.0.0.1:18421/", fetchImpl });
    const res = await rt.callWith("Ledger.SearchFast", [{ query: "星巴克", limit: 10 }]);
    expect(res).toEqual({ dataset: "real", total_count: 3 });
    expect(seen).toEqual([
      {
        url: "http://127.0.0.1:18421/api/rpc/Ledger/SearchFast",
        method: "POST",
        body: JSON.stringify([{ query: "星巴克", limit: 10 }]),
      },
    ]);
  });

  test("surfaces Go RPC errors as CallError with structured code and HTTP status", async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          code: "YUNSHU_PERMISSION_DENIED",
          error: "演示数据模式为只读",
        }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;

    const rt = createHttpRpcRuntime({ fetchImpl });
    let caught: unknown = null;
    try {
      await rt.call("Ledger.CreateEntry", { amount_minor: 100 });
    } catch (err) {
      caught = err;
    }
    expect(isCallError(caught)).toBe(true);
    expect((caught as { code?: string }).code).toBe("YUNSHU_PERMISSION_DENIED");
    expect((caught as Error).message.includes("YUNSHU_PERMISSION_DENIED")).toBe(true);
    expect((caught as Error).message.includes("演示数据模式为只读")).toBe(true);
  });

  test("rejects malformed method names before issuing network requests", async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return new Response("{}");
    }) as typeof fetch;

    const rt = createHttpRpcRuntime({ fetchImpl });
    let errMsg = "";
    try {
      await rt.call("BadMethodName");
    } catch (err) {
      errMsg = err instanceof Error ? err.message : String(err);
    }
    expect(errMsg.includes("YUNSHU_INVALID_ARGUMENT")).toBe(true);
    expect(called).toBe(false);
  });

  test("preserves native WebView runtime untouched and installs only when globalThis.mygo is absent", () => {
    const g = globalThis as Record<string, unknown>;
    const prev = g.mygo;
    try {
      const nativeStub = { call: async () => "native", callWith: async () => "native" };
      g.mygo = nativeStub;
      expect(installHttpRpcRuntime()).toBe(false);
      expect(g.mygo).toBe(nativeStub);
      expect(isNativeMyGo()).toBe(true);
      expect(isHttpRpcRuntime()).toBe(false);

      delete g.mygo;
      expect(installHttpRpcRuntime()).toBe(true);
      expect(isHttpRpcRuntime()).toBe(true);
      expect(isNativeMyGo()).toBe(false);
    } finally {
      if (prev === undefined) delete g.mygo;
      else g.mygo = prev;
    }
  });

  test("posts POST /api/reset via resetPreviewStore", async () => {
    let seenUrl = "";
    let seenBody = "";
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenBody = String(init?.body ?? "");
      return new Response(JSON.stringify({ result: { dataset: "real" } }), { status: 200 });
    }) as typeof fetch;

    const info = await resetPreviewStore({ dataset: "real", seed: true, fetchImpl });
    expect(seenUrl).toBe("/api/reset");
    expect(JSON.parse(seenBody)).toEqual({ dataset: "real", seed: true });
    expect(info).toEqual({ dataset: "real" });
  });

  test("attaches Bearer token + X-Yunshu-CSRF and retries once after 401 refresh", async () => {
    let token: string | null = "expired_tok";
    const calls: Array<{ url: string; auth: string | null; csrf: string | null }> = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, auth: headers.get("Authorization"), csrf: headers.get("X-Yunshu-CSRF") });
      if (url.endsWith("/v1/vault/refresh")) {
        return new Response(JSON.stringify({ access_token: "fresh_tok" }), { status: 200 });
      }
      if (headers.get("Authorization") === "Bearer expired_tok") {
        return new Response(JSON.stringify({ code: "YUNSHU_AUTH_INVALID", error: "expired" }), { status: 401 });
      }
      return new Response(JSON.stringify({ result: { ok: true } }), { status: 200 });
    }) as typeof fetch;

    const rt = createHttpRpcRuntime({
      baseUrl: "https://hub.local:8787",
      fetchImpl,
      getAccessToken: () => token,
      setAccessToken: (next) => {
        token = next;
      },
    });
    const res = await rt.call("Ledger.Today");
    expect(res).toEqual({ ok: true });
    expect(token).toBe("fresh_tok");
    expect(calls.length).toBe(3);
    expect(calls[0]?.csrf).toBe("1");
    expect(calls[1]?.url).toBe("https://hub.local:8787/v1/vault/refresh");
    expect(calls[2]?.auth).toBe("Bearer fresh_tok");
  });

  test("clears token and surfaces 401 CallError when refresh fails", async () => {
    let token: string | null = "bad_tok";
    const fetchImpl = (async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/v1/vault/refresh")) {
        return new Response(JSON.stringify({ code: "YUNSHU_DEVICE_REVOKED", error: "revoked" }), { status: 401 });
      }
      return new Response(JSON.stringify({ code: "YUNSHU_AUTH_INVALID", error: "unauthorized" }), { status: 401 });
    }) as typeof fetch;

    const rt = createHttpRpcRuntime({
      baseUrl: "https://hub.local:8787",
      fetchImpl,
      getAccessToken: () => token,
      setAccessToken: (next) => {
        token = next;
      },
    });
    let caught: { code?: string; status?: number } | null = null;
    try {
      await rt.call("Ledger.Today");
    } catch (err) {
      caught = err as { code?: string; status?: number };
    }
    expect(token === null).toBe(true);
    expect(caught?.status).toBe(401);
    expect(caught?.code).toBe("YUNSHU_AUTH_INVALID");
  });

  test("fails over to next candidate hub URL on network failure and promotes healthy origin while keeping single-flight 401 refresh", async () => {
    const prevBase = getRpcBaseUrl();
    const prevCandidates = getRpcCandidateUrls();
    let token: string | null = "expired_tok";
    let refreshCalls = 0;
    const visited: string[] = [];

    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      visited.push(url);
      if (url.startsWith("https://lan.local:8787")) {
        throw new TypeError("Failed to fetch");
      }
      if (url === "https://ts.net:8787/v1/vault/refresh") {
        refreshCalls += 1;
        await new Promise((r) => setTimeout(r, 10));
        return new Response(JSON.stringify({ access_token: "fresh_failover_tok" }), { status: 200 });
      }
      const headers = new Headers(init?.headers);
      if (headers.get("Authorization") === "Bearer expired_tok") {
        return new Response(JSON.stringify({ code: "YUNSHU_AUTH_INVALID", error: "expired" }), { status: 401 });
      }
      return new Response(JSON.stringify({ result: { hub: "tailscale" } }), { status: 200 });
    }) as typeof fetch;

    try {
      setRpcBaseUrl("");
      setRpcCandidateUrls(["https://lan.local:8787/", "https://ts.net:8787/", "https://ts.net:8787"]);
      expect(getRpcCandidateUrls()).toEqual(["https://lan.local:8787", "https://ts.net:8787"]);

      const rt = createHttpRpcRuntime({
        fetchImpl,
        getAccessToken: () => token,
        setAccessToken: (next) => {
          token = next;
        },
      });

      const [r1, r2] = await Promise.all([rt.call("Ledger.Today"), rt.call("Workspace.Info")]);
      expect(r1).toEqual({ hub: "tailscale" });
      expect(r2).toEqual({ hub: "tailscale" });
      expect(refreshCalls).toBe(1);
      expect(getRpcBaseUrl()).toBe("https://ts.net:8787");
      expect(visited.some((u) => u.startsWith("https://lan.local:8787"))).toBe(true);
      expect(visited.some((u) => u === "https://ts.net:8787/v1/vault/refresh")).toBe(true);

      // Next call goes directly to promoted origin without hitting dead LAN URL again
      const beforeCount = visited.length;
      await rt.call("Ledger.Today");
      expect(visited.slice(beforeCount)).toEqual(["https://ts.net:8787/api/rpc/Ledger/Today"]);
    } finally {
      setRpcCandidateUrls(prevCandidates);
      setRpcBaseUrl(prevBase);
    }
  });
});

test("only an explicitly isolated gateway can skip the Hub reads", async () => {
  const probe = (body: unknown, status = 200) => probeIsolatedGateway((async (path: string, req: RequestInit) => {
    expect(path).toBe("/api/health");
    expect(req.cache).toBe("no-store");
    return Response.json(body, { status });
  }) as typeof fetch);
  expect(await probe({ ok: true, isolated_db: true })).toBe(true);
  expect(await probe({ ok: true, isolated_db: false })).toBe(false);
  expect(await probe({ ok: true, isolated_db: "true" })).toBe(false);
  expect(await probe({ ok: false, isolated_db: true })).toBe(false);
  expect(await probe({ ok: true, isolated_db: true }, 401)).toBe(false);
  expect(await probeIsolatedGateway((async () => { throw new Error("offline"); }) as typeof fetch)).toBe(false);
});
