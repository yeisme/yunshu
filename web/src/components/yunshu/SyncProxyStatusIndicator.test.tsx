import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ProxyConfigView, ProxyProfileView, ProxyTestResult } from "@/mygo";
import {
  createProxyIndicatorController,
  dispatchSyncProxyChanged,
  EVENT_SYNC_PROXY_CHANGED,
  resolveProxyIndicatorState,
  SyncProxyStatusIndicator,
  type ProxyIndicatorStateSnapshot,
} from "./SyncProxyStatusIndicator";

function makeProfile(overrides: Partial<ProxyProfileView> = {}): ProxyProfileView {
  return {
    id: "px_1",
    name: "办公代理",
    type: "socks5",
    host: "10.10.250.250",
    port: 10250,
    username: "secret-alice",
    has_password: true,
    created_at: "2026-12-03T00:00:00Z",
    updated_at: "2026-12-03T00:00:00Z",
    ...overrides,
  };
}

function makeConfig(overrides: Partial<ProxyConfigView> = {}): ProxyConfigView {
  return {
    enabled: false,
    active_profile_id: "",
    bypass_private_lan: true,
    bypass_hosts: [],
    proxy_for_lan_hub: false,
    profiles: [],
    updated_at: "2026-12-03T00:00:00Z",
    ...overrides,
  };
}

describe("SyncProxyStatusIndicator state machine & credential isolation", () => {
  test("resolves all 5 states (idle, bypass, ok with latency, warn, error)", () => {
    // 1. idle
    expect(resolveProxyIndicatorState(null, null, null).dotState).toBe("idle");
    expect(resolveProxyIndicatorState(makeConfig({ enabled: false }), true, 12)).toEqual({
      dotState: "idle",
      label: "代理关闭",
      ariaLabel: "网络代理状态：代理关闭，点击前往代理设置",
    });

    // 2. bypass (enabled without active profile or explicit direct profile)
    expect(
      resolveProxyIndicatorState(makeConfig({ enabled: true, active_profile_id: "" }), null, null),
    ).toEqual({
      dotState: "bypass",
      label: "直连",
      ariaLabel: "网络代理状态：直连，点击前往代理设置",
    });
    const directProfile = makeProfile({ id: "px_dir", name: "直连", type: "direct", host: "", port: 0 });
    expect(
      resolveProxyIndicatorState(
        makeConfig({ enabled: true, active_profile_id: "px_dir", profiles: [directProfile] }),
        true,
        4,
      ),
    ).toEqual({
      dotState: "bypass",
      label: "直连",
      ariaLabel: "网络代理状态：直连，点击前往代理设置",
    });

    // 3. warn (enabled with active_profile_id missing from profiles)
    expect(
      resolveProxyIndicatorState(
        makeConfig({ enabled: true, active_profile_id: "px_missing", profiles: [makeProfile()] }),
        null,
        null,
      ),
    ).toEqual({
      dotState: "warn",
      label: "代理未匹配",
      ariaLabel: "网络代理状态：代理未匹配，点击前往代理设置",
    });

    // 4. error (enabled & probe failed)
    expect(
      resolveProxyIndicatorState(
        makeConfig({ enabled: true, active_profile_id: "px_1", profiles: [makeProfile()] }),
        false,
        null,
      ),
    ).toEqual({
      dotState: "error",
      label: "代理异常",
      ariaLabel: "网络代理状态：代理异常，点击前往代理设置",
    });

    // 5. ok (with name + latency, and fallback to host:port when name is empty)
    const okNamed = resolveProxyIndicatorState(
      makeConfig({ enabled: true, active_profile_id: "px_1", profiles: [makeProfile()] }),
      true,
      18,
    );
    expect(okNamed).toEqual({
      dotState: "ok",
      label: "办公代理 · 18ms",
      ariaLabel: "网络代理状态：办公代理 · 18ms，点击前往代理设置",
    });
    expect(okNamed.label.includes("secret-alice")).toBe(false);
    expect(okNamed.ariaLabel.includes("secret-alice")).toBe(false);

    const okEndpointFallback = resolveProxyIndicatorState(
      makeConfig({
        enabled: true,
        active_profile_id: "px_2",
        profiles: [makeProfile({ id: "px_2", name: "", host: "10.10.250.250", port: 10250 })],
      }),
      null,
      null,
    );
    expect(okEndpointFallback.dotState).toBe("ok");
    expect(okEndpointFallback.label).toBe("10.10.250.250:10250");
    expect(okEndpointFallback.label.includes("secret-alice")).toBe(false);
  });

  test("renders topbar & menu variants safely in SSR with focus ring and no data-slot=button", () => {
    const topbarHtml = renderToStaticMarkup(<SyncProxyStatusIndicator variant="topbar" />);
    expect(topbarHtml.includes('data-testid="topbar-proxy-indicator"')).toBe(true);
    expect(topbarHtml.includes("ys-proxy-dot")).toBe(true);
    expect(topbarHtml.includes('data-state="idle"')).toBe(true);
    expect(topbarHtml.includes("sm:inline-flex")).toBe(true);
    expect(topbarHtml.includes("focus-visible:ring-2")).toBe(true);
    expect(topbarHtml.includes('data-slot="button"')).toBe(false);
    expect(topbarHtml.includes('aria-hidden="true"')).toBe(true);
    expect(topbarHtml.includes("代理关闭")).toBe(true);

    const menuHtml = renderToStaticMarkup(
      <SyncProxyStatusIndicator variant="menu" testId="sidebar-proxy-indicator" />,
    );
    expect(menuHtml.includes('data-testid="sidebar-proxy-indicator"')).toBe(true);
    expect(menuHtml.includes("min-h-9")).toBe(true);
    expect(menuHtml.includes("网络代理")).toBe(true);
    expect(menuHtml.includes('data-slot="button"')).toBe(false);
  });

  test("dispatches yunshu:sync-proxy-changed custom event with config and probe detail", () => {
    const g = globalThis as Record<string, unknown>;
    const origWindow = g.window;
    const dispatched: Array<{ type: string; detail: unknown }> = [];

    g.window = {
      dispatchEvent: (ev: { type: string; detail?: unknown }) => {
        dispatched.push({ type: ev.type, detail: ev.detail });
        return true;
      },
    };

    try {
      const cfg = makeConfig({
        enabled: true,
        active_profile_id: "px_1",
        profiles: [makeProfile()],
      });
      dispatchSyncProxyChanged({ config: cfg, lastProbeOk: true, lastLatencyMs: 22 });
      expect(dispatched.length).toBe(1);
      expect(dispatched[0]?.type).toBe(EVENT_SYNC_PROXY_CHANGED);
      expect(dispatched[0]?.detail).toEqual({
        config: cfg,
        lastProbeOk: true,
        lastLatencyMs: 22,
      });
    } finally {
      if (origWindow === undefined) delete g.window;
      else g.window = origWindow;
    }
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("SyncProxyStatusIndicator epoch guard against stale async completions", () => {
  test("discards stale fetchConfig() and probeConnection() responses after rapid profile switch", async () => {
    const p1 = makeProfile({ id: "px_1", name: "慢速节点" });
    const p2 = makeProfile({ id: "px_2", name: "快速节点", port: 7890 });
    const cfg1 = makeConfig({ enabled: true, active_profile_id: "px_1", profiles: [p1, p2] });
    const cfg2 = makeConfig({ enabled: true, active_profile_id: "px_2", profiles: [p1, p2] });

    const fetch1 = deferred<ProxyConfigView>();
    const fetch2 = deferred<ProxyConfigView>();
    const probe1 = deferred<ProxyTestResult>();
    const probe2 = deferred<ProxyTestResult>();
    let fetchCalls = 0;

    let latest: ProxyIndicatorStateSnapshot = { config: null, lastProbeOk: null, lastLatencyMs: null };
    const controller = createProxyIndicatorController({
      fetchConfig: () => (++fetchCalls === 1 ? fetch1.promise : fetch2.promise),
      probeConnection: ({ profile_id }) =>
        profile_id === "px_1" ? probe1.promise : probe2.promise,
      onState: (next) => {
        latest = next;
      },
    });

    // 1. Concurrent refresh() #1 (slow) and #2 (fast)
    const r1 = controller.refresh();
    const r2 = controller.refresh();
    fetch2.resolve(cfg2);
    probe2.resolve({
      ok: true,
      route_decision: "proxy",
      target_host: p2.host,
      latency_ms: 11,
    });
    await r2;
    expect(latest.config?.active_profile_id).toBe("px_2");
    expect(latest.lastProbeOk).toBe(true);
    expect(latest.lastLatencyMs).toBe(11);

    // Late resolution of fetch1 must NOT overwrite cfg2 or probe2
    fetch1.resolve(cfg1);
    await r1;
    expect(latest.config?.active_profile_id).toBe("px_2");
    expect(latest.lastProbeOk).toBe(true);
    expect(latest.lastLatencyMs).toBe(11);

    // 2. Rapid profile switch while older probeConnection() is still pending
    const probe1Slow = deferred<ProxyTestResult>();
    const probe2Fast = deferred<ProxyTestResult>();
    let latest2: ProxyIndicatorStateSnapshot = { config: null, lastProbeOk: null, lastLatencyMs: null };
    const controller2 = createProxyIndicatorController({
      fetchConfig: async () => cfg1,
      probeConnection: ({ profile_id }) =>
        profile_id === "px_1" ? probe1Slow.promise : probe2Fast.promise,
      onState: (next) => {
        latest2 = next;
      },
    });

    controller2.handleChanged({ config: cfg1 });
    controller2.handleChanged({ config: cfg2 });
    probe2Fast.resolve({
      ok: true,
      route_decision: "proxy",
      target_host: p2.host,
      latency_ms: 9,
    });
    await Promise.resolve();
    await Promise.resolve();

    // Even if px_1 fails late, px_2's ok=true / 9ms state must remain intact
    probe1Slow.reject(new Error("stale timeout"));
    await Promise.resolve();
    await Promise.resolve();
    expect(latest2.config?.active_profile_id).toBe("px_2");
    expect(latest2.lastProbeOk).toBe(true);
    expect(latest2.lastLatencyMs).toBe(9);

    // 3. Disposing stops any further updates from in-flight promises
    const probe3 = deferred<ProxyTestResult>();
    let emitCount = 0;
    const controller3 = createProxyIndicatorController({
      fetchConfig: async () => cfg1,
      probeConnection: () => probe3.promise,
      onState: () => {
        emitCount += 1;
      },
    });
    const r3 = controller3.refresh();
    await Promise.resolve();
    const countBeforeDispose = emitCount;
    controller3.dispose();
    probe3.resolve({ ok: false, route_decision: "proxy", target_host: p1.host, latency_ms: 0, error: "late" });
    await r3;
    expect(emitCount).toBe(countBeforeDispose);
  });
});

describe("SyncProxyStatusIndicator static gate hygiene", () => {
  test("contains zero hex literals, palette colors, rgba, gradients, spinners, or bare focus outline removal", async () => {
    const bunGlobal = (
      globalThis as unknown as {
        Bun?: { file: (path: URL) => { text: () => Promise<string> } };
      }
    ).Bun;
    expect(Boolean(bunGlobal)).toBe(true);

    const src = await bunGlobal!.file(new URL("./SyncProxyStatusIndicator.tsx", import.meta.url)).text();
    const hexPattern = new RegExp("#[0-9a-fA-F]{3,8}\\b");
    const tailwindPalettePattern = new RegExp(
      "\\b(?:bg|text|border)-(?:zinc|gray|slate|neutral|stone|amber|red|blue|green|emerald|yellow)-\\d{2,3}\\b",
    );
    const rgbaPattern = new RegExp("\\brgba?\\(");
    const spinPattern = new RegExp("animate" + "-spin|Loader" + "2");
    const bareOutlineClass = "outline" + "-none";

    expect(hexPattern.test(src)).toBe(false);
    expect(tailwindPalettePattern.test(src)).toBe(false);
    expect(rgbaPattern.test(src)).toBe(false);
    expect(spinPattern.test(src)).toBe(false);

    for (const line of src.split(/\r?\n/)) {
      if (line.includes(bareOutlineClass)) {
        expect(line.includes("focus-visible:")).toBe(true);
      }
    }
  });
});
