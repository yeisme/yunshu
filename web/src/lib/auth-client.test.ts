import { describe, expect, test } from "bun:test";
import type { ProxyConfigView, RelayRequest, RelayResponse } from "@/mygo";
import {
  AuthClientError,
  listHubDevices,
  listHubSessions,
  revokeHubDevice,
  revokeHubSession,
} from "./auth-client";

async function expectAuthError(
  fn: () => Promise<unknown>,
  expectedCode: string,
): Promise<AuthClientError> {
  let caught: unknown = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  expect(caught instanceof AuthClientError).toBe(true);
  const authErr = caught as AuthClientError;
  expect(authErr.code).toBe(expectedCode);
  return authErr;
}

describe("auth-client Hub devices & sessions governance", () => {
  test("lists and revokes Hub devices and sessions via SyncProxy.RelayAuthRequest when native proxy is active", async () => {
    const g = globalThis as Record<string, unknown>;
    const origMygo = g.mygo;
    const origFetch = g.fetch;
    const relayCalls: RelayRequest[] = [];
    let fetchCalled = false;

    g.fetch = async () => {
      fetchCalled = true;
      throw new Error("fetch should not be called when SyncProxy relay is active");
    };

    g.mygo = {
      preview: false,
      platform: "darwin/arm64",
      callWith: async (method: string, args: unknown[]) => {
        if (method === "SyncProxy.Config") {
          return {
            enabled: true,
            active_profile_id: "px_1",
            bypass_private_lan: true,
            bypass_hosts: [],
            proxy_for_lan_hub: false,
            profiles: [],
            updated_at: "2026-12-04T00:00:00Z",
          } satisfies ProxyConfigView;
        }
        if (method === "SyncProxy.RelayAuthRequest") {
          const req = args[0] as RelayRequest;
          relayCalls.push(req);
          if (req.method === "GET" && req.url.endsWith("/v1/devices")) {
            return {
              status_code: 200,
              content_type: "application/json",
              body: JSON.stringify({
                devices: [
                  {
                    device_id: "dev_mac_1",
                    device_name: "MacBook Pro",
                    device_platform: "macos",
                    status: "active",
                    created_at: "2026-12-01T00:00:00Z",
                    last_seen_at: "2026-12-04T08:00:00Z",
                    current: true,
                  },
                  {
                    device_id: "dev_ios_2",
                    device_name: "iPhone 15",
                    platform: "ios",
                    status: "active",
                    created_at: "2026-12-02T00:00:00Z",
                  },
                ],
              }),
            } satisfies RelayResponse;
          }
          if (req.method === "POST" && req.url.endsWith("/v1/devices/dev_ios_2/revoke")) {
            return {
              status_code: 200,
              content_type: "application/json",
              body: JSON.stringify({ ok: true }),
            } satisfies RelayResponse;
          }
          if (req.method === "GET" && req.url.endsWith("/v1/auth/sessions")) {
            return {
              status_code: 200,
              content_type: "application/json",
              body: JSON.stringify({
                sessions: [
                  {
                    session_id: "ses_1",
                    device_id: "dev_mac_1",
                    device_name: "MacBook Pro",
                    status: "active",
                    created_at: "2026-12-04T00:00:00Z",
                    refresh_expires_at: "2027-01-03T00:00:00Z",
                    current: true,
                  },
                  {
                    session_id: "ses_2",
                    device_id: "dev_ios_2",
                    status: "active",
                    created_at: "2026-12-04T01:00:00Z",
                    access_expires_at: "2026-12-04T01:15:00Z",
                  },
                ],
              }),
            } satisfies RelayResponse;
          }
          if (req.method === "POST" && req.url.endsWith("/v1/auth/sessions/revoke")) {
            return {
              status_code: 200,
              content_type: "application/json",
              body: JSON.stringify({ ok: true, session_id: "ses_2", status: "revoked" }),
            } satisfies RelayResponse;
          }
        }
        throw new Error(`unexpected method ${method}`);
      },
    };

    try {
      const devices = await listHubDevices("https://sync.example.com/", "at_secret_123");
      expect(devices.length).toBe(2);
      expect(devices[0]?.platform).toBe("macos");
      expect(devices[0]?.current).toBe(true);
      expect(devices[1]?.platform).toBe("ios");
      expect(devices[1]?.current).toBe(false);

      await revokeHubDevice("https://sync.example.com", "at_secret_123", "dev_ios_2", "px_1");

      const sessions = await listHubSessions("https://sync.example.com", "at_secret_123");
      expect(sessions.length).toBe(2);
      expect(sessions[0]?.expires_at).toBe("2027-01-03T00:00:00Z");
      expect(sessions[1]?.expires_at).toBe("2026-12-04T01:15:00Z");

      await revokeHubSession("https://sync.example.com", "at_secret_123", "ses_2");

      expect(fetchCalled).toBe(false);
      expect(relayCalls.map((c) => `${c.method} ${c.url}`)).toEqual([
        "GET https://sync.example.com/v1/devices",
        "POST https://sync.example.com/v1/devices/dev_ios_2/revoke",
        "GET https://sync.example.com/v1/auth/sessions",
        "POST https://sync.example.com/v1/auth/sessions/revoke",
      ]);
      expect(relayCalls.every((c) => c.bearer_token === "at_secret_123")).toBe(true);
      expect(relayCalls[3]?.body).toBe(JSON.stringify({ session_id: "ses_2" }));
    } finally {
      if (origMygo === undefined) delete g.mygo;
      else g.mygo = origMygo;
      if (origFetch === undefined) delete g.fetch;
      else g.fetch = origFetch;
    }
  });

  test("falls back to direct fetch() when native runtime is absent and maps 401 errors", async () => {
    const g = globalThis as Record<string, unknown>;
    const origMygo = g.mygo;
    const origFetch = g.fetch;
    delete g.mygo;

    const fetchCalls: Array<{ url: string; method: string; auth: string | null }> = [];
    g.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      fetchCalls.push({
        url,
        method: init?.method ?? "GET",
        auth: headers.get("Authorization"),
      });
      if (url.endsWith("/v1/devices")) {
        return new Response(JSON.stringify({ devices: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({ error: { code: "YUNSHU_AUTH_INVALID_TOKEN", message: "revoked" } }),
        { status: 401, headers: { "content-type": "application/json" } },
      );
    };

    try {
      const devices = await listHubDevices("http://127.0.0.1:8787", "tok_ok");
      expect(devices).toEqual([]);
      expect(fetchCalls[0]).toEqual({
        url: "http://127.0.0.1:8787/v1/devices",
        method: "GET",
        auth: "Bearer tok_ok",
      });

      const err = await expectAuthError(
        () => listHubSessions("http://127.0.0.1:8787", "tok_expired"),
        "YUNSHU_AUTH_INVALID_TOKEN",
      );
      expect(err.status).toBe(401);
    } finally {
      if (origMygo === undefined) delete g.mygo;
      else g.mygo = origMygo;
      if (origFetch === undefined) delete g.fetch;
      else g.fetch = origFetch;
    }
  });

  test("rejects missing tokens and traversal device/session IDs before issuing requests", async () => {
    const g = globalThis as Record<string, unknown>;
    const origFetch = g.fetch;
    let called = false;
    g.fetch = async () => {
      called = true;
      throw new Error("should not be called");
    };

    try {
      await expectAuthError(() => listHubDevices("http://127.0.0.1:8787", "  "), "YUNSHU_AUTH_INVALID_TOKEN");
      await expectAuthError(() => revokeHubDevice("http://127.0.0.1:8787", "tok", ""), "YUNSHU_INVALID_ARGUMENT");
      await expectAuthError(() => revokeHubDevice("http://127.0.0.1:8787", "tok", "../etc"), "YUNSHU_INVALID_ARGUMENT");
      await expectAuthError(() => revokeHubDevice("http://127.0.0.1:8787", "tok", "a/b"), "YUNSHU_INVALID_ARGUMENT");
      await expectAuthError(() => revokeHubDevice("http://127.0.0.1:8787", "tok", "a\\b"), "YUNSHU_INVALID_ARGUMENT");
      await expectAuthError(() => revokeHubSession("http://127.0.0.1:8787", "tok", "   "), "YUNSHU_INVALID_ARGUMENT");
      expect(called).toBe(false);
    } finally {
      if (origFetch === undefined) delete g.fetch;
      else g.fetch = origFetch;
    }
  });
});
