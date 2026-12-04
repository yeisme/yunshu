import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  Sync,
  SyncHub,
  SyncProxy,
  Profiles,
  AgentAuth,
  AnnualReview,
  Workspace,
  type ProxyConfigView,
  type RelayRequest,
  type RelayResponse,
} from "@/mygo";
import { installPreviewRuntime } from "@/lib/mygo-preview";
import { AuthProvider } from "@/lib/auth-context";
import {
  AuthClientError,
  consumeResetPasswordToken,
  loginWithPassword,
} from "@/lib/auth-client";
import { clearSessionTokens } from "@/lib/auth-vault";
import {
  formatProfilePingStatus,
  formatProxyProfileEndpoint,
  PairingQRCodeGraphic,
  proxyRouteDecisionMeta,
  SyncDevicesSessionsPanel,
  SyncProxyPanel,
  PairingRequests,
  RealtimePulse,
} from "./SyncSection";
import { RadarResults } from "./SyncRadarDialog";
import {
  createInitialProxyDraft,
  validateProxyProfileDraft,
} from "./SyncProxyDialog";

async function expectRejectsWith(fn: () => Promise<unknown>, substr: string): Promise<void> {
  let caught: unknown = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  const msg = caught instanceof Error ? caught.message : String(caught ?? "");
  expect(msg.includes(substr)).toBe(true);
}

describe("v1.4 preview bindings and sync settings", () => {
  async function withPreview(check: () => Promise<void>) {
    const globals = globalThis as Record<string, unknown>;
    const { mygo, location } = globals;
    try {
      delete globals.mygo;
      globals.location = { search: "" };
      await installPreviewRuntime();
      await check();
    } finally {
      if (mygo === undefined) delete globals.mygo; else globals.mygo = mygo;
      if (location === undefined) delete globals.location; else globals.location = location;
    }
  }

  test("radar renders matching hubs, rejected targets and a scoped empty result", () => withPreview(async () => {
    const scan = await SyncHub.scanLAN({});
    expect(scan.subnets).toEqual(["10.10.31.0/24"]);
    expect(scan.scanned_ports).toEqual([8787]);
    expect(scan.scanned_hosts).toBe(254);
    const result = await SyncHub.scanLAN({ subnets: ["10.10.31.5/24", "8.8.8.8/32", "10.0.0.0/8"], ports: [8787, 8790] });
    expect(result.rejected_cidrs).toEqual(["8.8.8.8/32", "10.0.0.0/8"]);
    expect(result.subnets).toEqual(scan.subnets);
    expect(result.scanned_ports).toEqual([8787, 8790]);
    const render = (data: typeof scan) => renderToStaticMarkup(<RadarResults result={data} onSelectHub={() => {}} />);
    const html = render(result);
    for (const label of ["MacBook-Air.local", "10.10.31.37:8787", "3 ms", "局域网", "9f2a1c8e", "一键填入连接", "已拒绝扫描以下网段", "8.8.8.8/32"]) {
      expect(html.includes(label)).toBe(true);
    }
    for (const [kind, label] of [["tailscale", "Tailscale"], ["loopback", "本机"]] as const) {
      expect(render({ ...scan, hubs: [{ ...scan.hubs[0]!, network_kind: kind }] }).includes(label)).toBe(true);
    }
    const rejected = await SyncHub.scanLAN({ subnets: ["8.8.8.8/32", "100.128.0.1", "169.254.0.1", "bad"] });
    expect(rejected.scanned_hosts).toBe(0);
    expect(rejected.subnets).toEqual([]);
    expect(rejected.rejected_cidrs?.length).toBe(4);
    const empty = await SyncHub.scanLAN({ subnets: ["100.64.1.0/24", "192.168.1.0/24"] });
    expect(empty.rejected_cidrs).toBe(undefined);
    expect(render(empty).includes("暂未发现同步主机")).toBe(true);
    expect(render(empty).includes("一键填入连接")).toBe(false);
    expect((await SyncHub.scanLAN({ ports: [8888] })).hubs).toEqual([]);
    await expectRejectsWith(() => SyncHub.scanLAN({ ports: [0] }), "YUNSHU_INVALID_ARGUMENT");
  }));

  test("host reviews single-use codes and only pending peers have approval actions", () => withPreview(async () => {
    const session = await SyncHub.createPairingCode();
    expect(session.formatted).toBe("482-917");
    expect(Date.parse(session.expires_at) - Date.parse(session.created_at)).toBe(300_000);
    await expectRejectsWith(() => SyncHub.submitPairingCode("111111", "Bad", ""), "YUNSHU_INVALID_ARGUMENT");
    const first = await SyncHub.submitPairingCode(" 482- 917 ", "测试电脑", "192.168.1.20");
    expect(first.state).toBe("pending");
    expect(first.expires_at).toBe(session.expires_at);
    await expectRejectsWith(() => SyncHub.submitPairingCode(session.code, "重复", ""), "YUNSHU_INVALID_ARGUMENT");
    const render = async () => renderToStaticMarkup(<PairingRequests requests={await SyncHub.listPendingPairings()} busy={false} onDecide={() => {}} />);
    const queued = await render();
    for (const label of [first.device_name, first.client_ip, first.fingerprint, "允许接入", "拒绝"]) expect(queued.includes(label)).toBe(true);
    expect((await SyncHub.approvePairing(first.request_id)).state).toBe("approved");
    const secondCode = await SyncHub.createPairingCode();
    const second = await SyncHub.submitPairingCode(secondCode.code, "平板", "");
    expect((await SyncHub.rejectPairing(second.request_id)).state).toBe("rejected");
    expect((await SyncHub.listPendingPairings()).map(item => item.state)).toEqual(["rejected", "approved"]);
    expect((await render()).includes("暂无待处理")).toBe(true);
    expect((await render()).includes("允许接入")).toBe(false);
    await expectRejectsWith(() => SyncHub.rejectPairing(first.request_id), "YUNSHU_NOT_FOUND");
    await expectRejectsWith(() => SyncHub.approvePairing("missing"), "YUNSHU_NOT_FOUND");
    const expiring = await SyncHub.createPairingCode();
    const originalNow = Date.now;
    try {
      Date.now = () => Date.parse(expiring.expires_at);
      await expectRejectsWith(() => SyncHub.submitPairingCode(expiring.code, "迟到", ""), "YUNSHU_INVALID_ARGUMENT");
    } finally { Date.now = originalNow; }
  }));

  test("the realtime pulse follows status, start, reconnect and stop", () => withPreview(async () => {
    const initial = await Sync.realtimeStatus();
    const render = (status: typeof initial) => renderToStaticMarkup(<RealtimePulse status={status} />);
    expect(render(initial).includes("实时同步未开启")).toBe(true);
    const active = await Sync.startRealtime();
    expect(await Sync.realtimeStatus()).toEqual(active);
    expect(render(active).includes("实时同步已连接")).toBe(true);
    expect(Boolean(active.last_event_at)).toBe(true);
    expect(render(active).includes("游标 " + active.last_cursor)).toBe(true);
    expect(render(active).includes("自动推送 已开启")).toBe(true);
    expect(render({ ...active, connected: false }).includes("重连中")).toBe(true);
    expect(render(await Sync.stopRealtime()).includes("实时同步未开启")).toBe(true);
  }));

  test("sharing validates enums before mutation and normalizes owner modes", () => withPreview(async () => {
    const { profile_id: id } = await Profiles.createProfile("协作账本", "book");
    expect((await Profiles.updateProfileSharing(id, "shared_member", "viewer")).share_role).toBe("viewer");
    for (const [mode, role] of [["public", "owner"], ["private", "admin"]] as const) {
      await expectRejectsWith(() => Profiles.updateProfileSharing(id, mode, role), "YUNSHU_INVALID_ARGUMENT");
    }
    expect((await Profiles.listProfiles()).profiles.find(p => p.profile_id === id)?.share_role).toBe("viewer");
    expect((await Profiles.updateProfileSharing(id, "shared_owner", "editor")).share_role).toBe("owner");
    expect((await Profiles.updateProfileSharing(id, "private", "viewer")).share_role).toBe("owner");
  }));

  test("inbox rejection persists and chart payloads match export metadata", () => withPreview(async () => {
    const [item] = await AgentAuth.listPendingConfirmations();
    expect(item?.state).toBe("pending");
    expect(/^[a-f0-9]{64}$/.test(item?.digest_sha256 ?? "")).toBe(true);
    expect(Date.parse(item!.expires_at) > Date.now()).toBe(true);
    await AgentAuth.rejectPendingConfirmation(item!.token_id, "测试拒绝");
    expect(await AgentAuth.listPendingConfirmations()).toEqual([]);
    await expectRejectsWith(() => AgentAuth.rejectPendingConfirmation(item!.token_id, "重复"), "YUNSHU_NOT_FOUND");
    const views = await AnnualReview.listViews();
    expect(views.map(v => v.view)).toEqual(["monthly_overview", "category_breakdown", "cashflow_trend", "balance_sheet", "shock_runway",
      "goals_progress", "subscriptions_calendar", "ventures_overview", "budget_health", "annual_review"]);
    const svg = await AnnualReview.renderChart("annual_review", "2026", "dark", "svg", true);
    const bytes = Uint8Array.from(atob(svg.data_base64), c => c.charCodeAt(0));
    expect(svg.byte_size).toBe(bytes.length);
    for (const value of ["年度财务年鉴", "2026", "dark", "已脱敏"]) expect(new TextDecoder().decode(bytes).includes(value)).toBe(true);
    const png = await AnnualReview.renderChart("annual_review", "2026", "light", "png", false);
    expect(png.mime_type).toBe("image/png");
    expect(atob(png.data_base64).slice(1, 4)).toBe("PNG");
    expect(png.byte_size).toBe(atob(png.data_base64).length);
  }));
});

describe("SyncProxyDialog validation & password masking", () => {
  test("validates profile name, host, and port boundaries", () => {
    expect(
      validateProxyProfileDraft({
        name: "   ",
        type: "socks5",
        host: "127.0.0.1",
        port: "7890",
        username: "",
        password: "",
        clearPassword: false,
        setActive: true,
      }).error !== null,
    ).toBe(true);

    expect(
      validateProxyProfileDraft({
        name: "Clash",
        type: "socks5",
        host: "http://127.0.0.1",
        port: "7890",
        username: "",
        password: "",
        clearPassword: false,
        setActive: true,
      }).error !== null,
    ).toBe(true);

    expect(
      validateProxyProfileDraft({
        name: "Clash",
        type: "socks5",
        host: "127.0.0.1",
        port: "70000",
        username: "",
        password: "",
        clearPassword: false,
        setActive: true,
      }).error !== null,
    ).toBe(true);

    expect(
      validateProxyProfileDraft({
        name: "直连模式",
        type: "direct",
        host: "",
        port: "",
        username: "",
        password: "",
        clearPassword: false,
        setActive: true,
      }).error,
    ).toBe(null);

    const valid = validateProxyProfileDraft({
      name: "  本机 SOCKS5  ",
      type: "socks5",
      host: " 127.0.0.1 ",
      port: "7890",
      username: "u1",
      password: "",
      clearPassword: false,
      setActive: true,
    });
    expect(valid.error).toBe(null);
    expect(valid.trimmedName).toBe("本机 SOCKS5");
    expect(valid.trimmedHost).toBe("127.0.0.1");
    expect(valid.portNum).toBe(7890);
  });

  test("preserves has_password masking without exposing plaintext on edit draft", () => {
    const draft = createInitialProxyDraft(
      {
        id: "px_1",
        name: "公司代理",
        type: "http",
        host: "proxy.corp.example",
        port: 8080,
        username: "alice",
        has_password: true,
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      },
      true,
    );
    expect(draft.password).toBe("");
    expect(draft.clearPassword).toBe(false);
    expect(draft.setActive).toBe(true);
    expect(draft.username).toBe("alice");
  });
});

describe("SyncProxyPanel helpers & SSR rendering", () => {
  test("maps route_decision values to distinct Chinese badges and dot states", () => {
    expect(proxyRouteDecisionMeta("direct_bypass", true)).toEqual({
      label: "直连绕过 (内网)",
      dotState: "bypass",
      badgeClassName: "border-info/35 bg-info-bg text-info-text",
    });
    expect(proxyRouteDecisionMeta("proxy", true)).toEqual({
      label: "经代理连接",
      dotState: "ok",
      badgeClassName: "border-positive/35 bg-positive-bg text-positive",
    });
    expect(proxyRouteDecisionMeta("direct", true)).toEqual({
      label: "直连",
      dotState: "ok",
      badgeClassName: "border-border bg-muted text-foreground",
    });
    expect(proxyRouteDecisionMeta("proxy", false)).toEqual({
      label: "代理连接失败",
      dotState: "error",
      badgeClassName: "border-negative/35 bg-negative-bg text-negative",
    });
    expect(
      formatProxyProfileEndpoint({ type: "socks5", host: "127.0.0.1", port: 7890 }),
    ).toBe("127.0.0.1:7890");
    expect(
      formatProxyProfileEndpoint({ type: "direct", host: "", port: 0 }),
    ).toBe("直接连接（不经过代理）");
  });

  test("renders SyncProxyPanel as a non-Card div container with Telegram 2-toggle master card", () => {
    const html = renderToStaticMarkup(<SyncProxyPanel serverUrl="http://127.0.0.1:8787" />);
    expect(html.includes('id="sync-proxy-panel"')).toBe(true);
    expect(html.includes('data-testid="sync-proxy-panel"')).toBe(true);
    expect(html.includes('data-slot="card"')).toBe(false);
    expect(html.includes('data-testid="sync-proxy-master-card"')).toBe(true);
    expect(html.includes('data-testid="sync-proxy-enable-switch"')).toBe(true);
    expect(html.includes('data-testid="sync-proxy-lan-hub-switch"')).toBe(true);
    expect(html.includes('data-testid="sync-proxy-add-btn"')).toBe(true);
    expect(html.includes('data-testid="sync-proxy-test-btn"')).toBe(true);
    expect(html.includes('data-testid="sync-proxy-lan-toggle"')).toBe(true);
    expect(html.includes("网络代理")).toBe(true);
    expect(html.includes("对局域网 / 内网同步启用代理")).toBe(true);
    expect(html.includes("tg://socks")).toBe(false);
    expect(html.includes("yunshu-proxy://")).toBe(false);
  });

  test("formats per-profile auto-ping subline cleanly across probing, ok, direct, and unreachable states", () => {
    expect(formatProfilePingStatus({ type: "socks5" })).toEqual({
      text: "socks5: 待探测",
      tone: "muted",
    });
    expect(formatProfilePingStatus({ type: "socks5" }, { status: "probing" })).toEqual({
      text: "socks5: 测试中…",
      tone: "muted",
    });
    expect(
      formatProfilePingStatus(
        { type: "socks5" },
        {
          status: "done",
          result: {
            ok: true,
            route_decision: "proxy",
            target_host: "127.0.0.1",
            latency_ms: 18,
          },
        },
      ),
    ).toEqual({
      text: "socks5: 已连接 (ping: 18 毫秒)",
      tone: "ok",
    });
    expect(
      formatProfilePingStatus(
        { type: "direct" },
        {
          status: "done",
          result: {
            ok: true,
            route_decision: "direct",
            target_host: "",
            latency_ms: 4,
          },
        },
      ),
    ).toEqual({
      text: "direct: 直连可用 (ping: 4 毫秒)",
      tone: "ok",
    });
    expect(
      formatProfilePingStatus(
        { type: "http" },
        {
          status: "done",
          result: {
            ok: false,
            route_decision: "proxy",
            target_host: "10.0.0.2",
            latency_ms: 0,
            error: "connection refused",
          },
        },
      ),
    ).toEqual({
      text: "http: 不可达 · connection refused",
      tone: "error",
    });
    expect(
      formatProfilePingStatus({ type: "https" }, { status: "error", message: "timeout" }),
    ).toEqual({
      text: "https: 不可达 · timeout",
      tone: "error",
    });
  });
});

describe("mygo-preview SyncProxy CRUD & intranet bypass probing", () => {
  test("supports SaveProfile, UpdateSettings, TestConnection (direct_bypass vs proxy), and DeleteProfile", async () => {
    (globalThis as { location?: { search: string } }).location = { search: "" };
    await installPreviewRuntime();

    const initial = await SyncProxy.config();
    expect(initial.enabled).toBe(false);
    expect(initial.bypass_private_lan).toBe(true);
    expect(initial.proxy_for_lan_hub).toBe(false);

    // Invalid port rejected
    await expectRejectsWith(
      () =>
        SyncProxy.saveProfile({
          name: "Bad",
          type: "socks5",
          host: "127.0.0.1",
          port: 70000,
        }),
      "YUNSHU_INVALID_ARGUMENT",
    );

    // Save SOCKS5 profile with password -> never leaks plaintext password
    const afterSave = await SyncProxy.saveProfile({
      name: "本机 Clash",
      type: "socks5",
      host: "127.0.0.1",
      port: 7890,
      username: "yunshu",
      password: "super-secret-password",
      set_active: true,
    });
    expect(afterSave.profiles.length).toBe(1);
    const saved = afterSave.profiles[0]!;
    expect(saved.has_password).toBe(true);
    expect("password" in saved).toBe(false);
    expect(JSON.stringify(afterSave).includes("super-secret-password")).toBe(false);

    // Enable proxy + configure bypass_hosts
    const updated = await SyncProxy.updateSettings({
      enabled: true,
      active_profile_id: saved.id,
      bypass_private_lan: true,
      bypass_hosts: ["*.corp.internal", "100.64.0.0/10"],
      proxy_for_lan_hub: false,
    });
    expect(updated.enabled).toBe(true);
    expect(updated.active_profile_id).toBe(saved.id);
    expect(updated.bypass_hosts).toEqual(["*.corp.internal", "100.64.0.0/10"]);

    // Intranet host resolves direct_bypass
    const lanProbe = await SyncProxy.testConnection({
      target_url: "http://192.168.1.50:8787/healthz",
    });
    expect(lanProbe.ok).toBe(true);
    expect(lanProbe.route_decision).toBe("direct_bypass");
    expect(lanProbe.latency_ms >= 0).toBe(true);

    // Public remote host resolves proxy
    const publicProbe = await SyncProxy.testConnection({
      target_url: "https://sync.example.com/healthz",
    });
    expect(publicProbe.ok).toBe(true);
    expect(publicProbe.route_decision).toBe("proxy");
    expect(publicProbe.proxy_summary).toBe("socks5://127.0.0.1:7890");

    // Profile-targeted auto-ping without target_url works for both proxy and direct profiles
    const profilePing = await SyncProxy.testConnection({ profile_id: saved.id });
    expect(profilePing.ok).toBe(true);
    expect(profilePing.route_decision).toBe("proxy");
    expect(profilePing.latency_ms > 0).toBe(true);

    const withDirect = await SyncProxy.saveProfile({
      name: "直连模式",
      type: "direct",
      host: "",
      port: 0,
      set_active: false,
    });
    const directProfile = withDirect.profiles.find((p) => p.type === "direct")!;
    const directPing = await SyncProxy.testConnection({ profile_id: directProfile.id });
    expect(directPing.ok).toBe(true);
    expect(directPing.route_decision).toBe("direct");
    expect(directPing.latency_ms >= 0).toBe(true);

    // for_lan_hub=true bypasses when proxy_for_lan_hub=false, and proxies when proxy_for_lan_hub=true
    const hubBypassed = await SyncProxy.testConnection({
      target_url: "https://hub.example.com/healthz",
      for_lan_hub: true,
    });
    expect(hubBypassed.ok).toBe(true);
    expect(hubBypassed.route_decision).toBe("direct_bypass");

    await SyncProxy.updateSettings({
      enabled: true,
      active_profile_id: saved.id,
      bypass_private_lan: false,
      bypass_hosts: [],
      proxy_for_lan_hub: true,
    });
    const hubViaProxy = await SyncProxy.testConnection({
      target_url: "http://10.10.250.250:10250/healthz",
      for_lan_hub: true,
    });
    expect(hubViaProxy.ok).toBe(true);
    expect(hubViaProxy.route_decision).toBe("proxy");

    // Delete profile disables active proxy
    const afterDelete = await SyncProxy.deleteProfile(saved.id);
    expect(afterDelete.profiles.length).toBe(1);
    expect(afterDelete.enabled).toBe(false);
    await SyncProxy.deleteProfile(directProfile.id);
  });
});

describe("auth-client SyncProxy.RelayAuthRequest routing", () => {
  test("routes /v1/auth/* and /v1/sync/state via SyncProxy.RelayAuthRequest when native proxy is enabled", async () => {
    const g = globalThis as Record<string, unknown>;
    const origMygo = g.mygo;
    const origFetch = g.fetch;
    const relayCalls: Array<{ method: string; req: RelayRequest }> = [];
    let fetchCalled = false;

    g.fetch = async () => {
      fetchCalled = true;
      throw new Error("fetch should not be called when native proxy relay is enabled");
    };

    g.mygo = {
      preview: false,
      platform: "darwin/arm64",
      callWith: async (method: string, args: unknown[]) => {
        if (method === "SyncProxy.Config") {
          const cfg: ProxyConfigView = {
            enabled: true,
            active_profile_id: "px_1",
            bypass_private_lan: true,
            bypass_hosts: [],
            proxy_for_lan_hub: false,
            profiles: [],
            updated_at: "2026-12-03T00:00:00Z",
          };
          return cfg;
        }
        if (method === "SyncProxy.RelayAuthRequest") {
          const req = args[0] as RelayRequest;
          relayCalls.push({ method, req });
          if (req.url.endsWith("/v1/auth/login")) {
            const resp: RelayResponse = {
              status_code: 200,
              content_type: "application/json; charset=utf-8",
              body: JSON.stringify({
                user_id: "usr_proxy",
                device_id: "dev_proxy",
                session_id: "ses_proxy",
                access_token: "at_proxy",
                refresh_token: "rt_proxy",
                token_type: "Bearer",
                expires_in: 900,
                access_expires_at: new Date(Date.now() + 900_000).toISOString(),
                refresh_expires_at: new Date(Date.now() + 86_400_000).toISOString(),
                wrapped_data_key: "v1:aes256gcm:abc",
                kdf_params: {},
              }),
            };
            return resp;
          }
          if (req.url.endsWith("/v1/sync/state")) {
            const resp: RelayResponse = {
              status_code: 200,
              content_type: "application/json",
              body: JSON.stringify({
                user_id: "usr_proxy",
                server_seq: 42,
                total_entities: 10,
                active_entities: 9,
                voided_entities: 1,
                entity_counts: {},
                last_pushed_at: "2026-12-03T08:00:00Z",
                device_count: 2,
              }),
            };
            return resp;
          }
          if (req.url.endsWith("/v1/auth/email-tokens/consume")) {
            const resp: RelayResponse = {
              status_code: 429,
              content_type: "application/json",
              retry_after: "45",
              body: JSON.stringify({
                error: {
                  code: "YUNSHU_RATE_LIMITED",
                  message: "too many requests",
                  retryable: true,
                },
              }),
            };
            return resp;
          }
        }
        if (method === "Auth.StoreRefreshToken") {
          return { ref: "kc_ref_proxy" };
        }
        if (method === "Auth.DeleteRefreshToken") {
          return { ok: true };
        }
        throw new Error(`unexpected method ${method}`);
      },
    };

    try {
      const receipt = await loginWithPassword({
        baseUrl: "https://sync.example.com",
        email: "owner@yunshu.app",
        password: "maple-harbor-quartz-791!",
      });
      expect(fetchCalled).toBe(false);
      expect(receipt.userId).toBe("usr_proxy");
      expect(receipt.serverSeq).toBe(42);
      expect(relayCalls.map((c) => c.req.url)).toEqual([
        "https://sync.example.com/v1/auth/login",
        "https://sync.example.com/v1/sync/state",
      ]);
      expect(relayCalls[1]?.req.bearer_token).toBe("at_proxy");

      let rateErr: unknown = null;
      try {
        await consumeResetPasswordToken("https://sync.example.com", "tok_123");
      } catch (err) {
        rateErr = err;
      }
      expect(rateErr instanceof AuthClientError).toBe(true);
      expect((rateErr as AuthClientError).code).toBe("YUNSHU_RATE_LIMITED");
      expect((rateErr as AuthClientError).retryAfterSeconds).toBe(45);
    } finally {
      await clearSessionTokens(null);
      if (origMygo === undefined) delete g.mygo;
      else g.mygo = origMygo;
      if (origFetch === undefined) delete g.fetch;
      else g.fetch = origFetch;
    }
  });

  test("falls back to fetch() when native proxy is disabled and maps relay timeouts cleanly", async () => {
    const g = globalThis as Record<string, unknown>;
    const origMygo = g.mygo;
    const origFetch = g.fetch;
    let fetchCount = 0;

    g.fetch = async () => {
      fetchCount += 1;
      return new Response(JSON.stringify({ ok: true, user_id: "usr_direct" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    g.mygo = {
      preview: false,
      callWith: async (method: string) => {
        if (method === "SyncProxy.Config") {
          return {
            enabled: false,
            active_profile_id: "",
            bypass_private_lan: true,
            bypass_hosts: [],
            proxy_for_lan_hub: false,
            profiles: [],
            updated_at: "",
          } satisfies ProxyConfigView;
        }
        throw new Error(`unexpected method ${method}`);
      },
    };

    try {
      const directRes = await consumeResetPasswordToken("http://127.0.0.1:8787", "tok_direct");
      expect(fetchCount).toBe(1);
      expect(directRes).toEqual({ ok: true, user_id: "usr_direct" });

      // Now enable proxy and simulate relay timeout error
      g.mygo = {
        preview: false,
        callWith: async (method: string) => {
          if (method === "SyncProxy.Config") {
            return {
              enabled: true,
              active_profile_id: "px_1",
              bypass_private_lan: true,
              bypass_hosts: [],
              proxy_for_lan_hub: false,
              profiles: [],
              updated_at: "",
            } satisfies ProxyConfigView;
          }
          if (method === "SyncProxy.RelayAuthRequest") {
            throw new Error("context deadline exceeded (Client.Timeout)");
          }
          throw new Error(`unexpected method ${method}`);
        },
      };

      let timeoutErr: unknown = null;
      try {
        await consumeResetPasswordToken("https://sync.example.com", "tok_timeout");
      } catch (err) {
        timeoutErr = err;
      }
      expect(timeoutErr instanceof AuthClientError).toBe(true);
      expect((timeoutErr as AuthClientError).code).toBe("YUNSHU_NETWORK_TIMEOUT");
      expect((timeoutErr as AuthClientError).isNetworkError).toBe(true);
    } finally {
      if (origMygo === undefined) delete g.mygo;
      else g.mygo = origMygo;
      if (origFetch === undefined) delete g.fetch;
      else g.fetch = origFetch;
    }
  });
});

describe("M5 static gate hygiene", () => {
  test("owned UI files contain zero hex literals, Tailwind palette colors, rgba, gradients, spinners, or raw sm:max-w-*", async () => {
    const bunGlobal = (
      globalThis as unknown as {
        Bun?: { file: (path: URL) => { text: () => Promise<string> } };
      }
    ).Bun;
    expect(Boolean(bunGlobal)).toBe(true);

    const files = [
      "./SyncSection.tsx",
      "./SyncRadarDialog.tsx",
      "./SyncProxyDialog.tsx",
      "../SyncProxyStatusIndicator.tsx",
      "../FloatingQuickDock.tsx",
      "../../../lib/auth-client.ts",
    ];
    const hexPattern = new RegExp("#[0-9a-fA-F]{3,8}\\b");
    const tailwindPalettePattern =
      /\b(?:bg|text|border)-(?:zinc|gray|slate|neutral|stone|amber|red|blue|green|emerald|yellow)-\d{2,3}\b/;
    const rgbaPattern = /\brgba?\(/;
    const gradientPattern = new RegExp(
      "\\b(?:bg-" +
        "gradient|bg-" +
        "linear|bg-" +
        "radial|bg-" +
        "conic|linear-" +
        "gradient|shadow-" +
        "glow)|(?:^|[\\s\"'`:{(])!?(?:from|via|to)-[\\w[\\]().%/#-]+",
      "m",
    );
    const spinPattern = new RegExp("animate" + "-spin|Loader" + "2");
    const rawWidthPattern = new RegExp("sm:" + "max-w-");

    for (const rel of files) {
      const src = await bunGlobal!.file(new URL(rel, import.meta.url)).text();
      expect(hexPattern.test(src)).toBe(false);
      expect(tailwindPalettePattern.test(src)).toBe(false);
      expect(rgbaPattern.test(src)).toBe(false);
      expect(gradientPattern.test(src)).toBe(false);
      expect(spinPattern.test(src)).toBe(false);
      expect(rawWidthPattern.test(src)).toBe(false);
    }
  });
});

describe("M3-B Offline Pairing QR, Hub Devices/Sessions & Field Conflict Override", () => {
  test("generates deterministic square QR matrix via SyncHub.pairingQR and renders clean <svg> without hex literals", async () => {
    (globalThis as { location?: { search: string } }).location = { search: "" };
    await installPreviewRuntime();

    const info = await SyncHub.pairingURI();
    expect(info.uri.startsWith("yunshu-sync://v1?data=")).toBe(true);

    const qr = await SyncHub.pairingQR(info.uri);
    expect(qr.uri).toBe(info.uri);
    expect(qr.size >= 21).toBe(true);
    expect(qr.modules.length).toBe(qr.size);
    expect(qr.modules.every((row) => row.length === qr.size)).toBe(true);

    const svgHtml = renderToStaticMarkup(<PairingQRCodeGraphic qr={qr} />);
    expect(svgHtml.includes('role="img"')).toBe(true);
    expect(svgHtml.includes('aria-label="局域网配对二维码"')).toBe(true);
    expect(svgHtml.includes('data-testid="synchub-pairing-qr"')).toBe(true);
    expect(svgHtml.includes('fill="currentColor"')).toBe(true);
    expect(/#[0-9a-fA-F]{3,8}\b/.test(svgHtml)).toBe(false);
    expect(/rgba?\(/i.test(svgHtml)).toBe(false);
    expect(svgHtml.includes("<img")).toBe(false);

    await expectRejectsWith(() => SyncHub.pairingQR(""), "YUNSHU_INVALID_ARGUMENT");
    await expectRejectsWith(() => SyncHub.pairingQR("tg://" + "socks?server=1.2.3.4"), "YUNSHU_INVALID_ARGUMENT");
    await expectRejectsWith(() => SyncHub.pairingQR("yunshu-" + "proxy://test"), "YUNSHU_INVALID_ARGUMENT");
    await expectRejectsWith(() => SyncHub.pairingQR("https://evil.example"), "配对串");
  });

  test("lists and revokes Hub devices & sessions in preview runtime (real vs demo) and renders governance panel", async () => {
    (globalThis as { location?: { search: string } }).location = { search: "" };
    await installPreviewRuntime();
    await Workspace.setDataset("demo");

    // Demo dataset: empty device/session lists and mutation rejected
    expect(await Sync.listDevices()).toEqual([]);
    expect(await Sync.listSessions()).toEqual([]);
    await expectRejectsWith(() => Sync.revokeDevice("dev_any"), "YUNSHU_PERMISSION_DENIED");
    await expectRejectsWith(() => Sync.revokeSession("ses_any"), "YUNSHU_PERMISSION_DENIED");

    // Real dataset: seeded devices & sessions
    await Workspace.setDataset("real");
    const devices = await Sync.listDevices();
    const sessions = await Sync.listSessions();
    expect(devices.length >= 2).toBe(true);
    expect(devices.some((d) => d.current)).toBe(true);
    const peerDevice = devices.find((d) => !d.current && d.status === "active");
    expect(Boolean(peerDevice)).toBe(true);

    expect(sessions.length >= 2).toBe(true);
    expect(sessions.some((s) => s.current)).toBe(true);

    // Revoking non-current device marks device and its active session revoked
    await Sync.revokeDevice(peerDevice!.device_id);
    const updatedDevices = await Sync.listDevices();
    expect(updatedDevices.find((d) => d.device_id === peerDevice!.device_id)?.status).toBe("revoked");
    const updatedSessions = await Sync.listSessions();
    expect(
      updatedSessions.filter((s) => s.device_id === peerDevice!.device_id).every((s) => s.status === "revoked"),
    ).toBe(true);

    // Revoking current session marks it revoked
    const activeCurrentSess = updatedSessions.find((s) => s.current && s.status === "active");
    expect(Boolean(activeCurrentSess)).toBe(true);
    await Sync.revokeSession(activeCurrentSess!.session_id);
    const afterSessRevoke = await Sync.listSessions();
    expect(afterSessRevoke.find((s) => s.session_id === activeCurrentSess!.session_id)?.status).toBe("revoked");

    // Invalid/missing ID rejections
    await expectRejectsWith(() => Sync.revokeDevice("../bad"), "YUNSHU_INVALID_ARGUMENT");
    await expectRejectsWith(() => Sync.revokeDevice("dev_missing"), "YUNSHU_NOT_FOUND");
    await expectRejectsWith(() => Sync.revokeSession("   "), "YUNSHU_INVALID_ARGUMENT");
    await expectRejectsWith(() => Sync.revokeSession("ses_missing"), "YUNSHU_NOT_FOUND");

    // SSR rendering of governance panel
    const panelHtml = renderToStaticMarkup(
      <AuthProvider>
        <SyncDevicesSessionsPanel serverUrl="http://127.0.0.1:8787" />
      </AuthProvider>,
    );
    expect(panelHtml.includes('data-testid="sync-governance-panel"')).toBe(true);
    expect(panelHtml.includes('data-slot="card"')).toBe(false);
    expect(panelHtml.includes("设备与会话管理")).toBe(true);
  });

  test("overrides conflict fields via Sync.overrideConflictFields and rejects invalid arguments", async () => {
    (globalThis as { location?: { search: string } }).location = { search: "" };
    await installPreviewRuntime();
    await Workspace.setDataset("demo");

    await expectRejectsWith(
      () => Sync.overrideConflictFields("conf_req_4954753fccf3", [{ field: "amount_minor", side: "remote" }]),
      "YUNSHU_PERMISSION_DENIED",
    );

    await Workspace.setDataset("real");
    const initial = await Sync.conflicts();
    const target = initial.find((c) => c.conflict_id === "conf_req_4954753fccf3");
    expect(Boolean(target)).toBe(true);
    const prevRev = target!.resolved_revision;

    const overridden = await Sync.overrideConflictFields("conf_req_4954753fccf3", [
      { field: "amount_minor", side: "remote" },
    ]);
    expect(overridden.status).toBe("overridden");
    expect(overridden.resolved_revision > prevRev).toBe(true);
    const overriddenField = overridden.conflict.conflicting_fields.find((f) => f.field === "amount_minor");
    expect(overriddenField?.winner).toBe("remote");
    expect(overriddenField?.winning_value).toBe(4200);
    expect((overridden.conflict.merged_snapshot as Record<string, unknown>).amount_minor).toBe(4200);

    const refreshed = await Sync.conflicts();
    const refreshedTarget = refreshed.find((c) => c.conflict_id === "conf_req_4954753fccf3");
    expect(refreshedTarget?.status).toBe("overridden");
    expect(refreshedTarget?.resolved_revision).toBe(overridden.resolved_revision);

    // Negative cases
    await expectRejectsWith(() => Sync.overrideConflictFields("", [{ field: "amount_minor", side: "local" }]), "YUNSHU_INVALID_ARGUMENT");
    await expectRejectsWith(() => Sync.overrideConflictFields("conf_req_4954753fccf3", []), "YUNSHU_INVALID_ARGUMENT");
    await expectRejectsWith(
      () => Sync.overrideConflictFields("conf_req_4954753fccf3", [{ field: "amount_minor", side: "base" }]),
      "YUNSHU_INVALID_ARGUMENT",
    );
    await expectRejectsWith(
      () => Sync.overrideConflictFields("conf_missing", [{ field: "amount_minor", side: "local" }]),
      "YUNSHU_NOT_FOUND",
    );
  });
});
