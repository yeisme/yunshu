import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { UpdateStatusSnapshot } from "@/mygo";
import { formatUpdateBytes, hasActionableUpdate } from "@/lib/updates";
import { UpdateCenterCard } from "./UpdateCenterCard";

function makeSnapshot(overrides: Partial<UpdateStatusSnapshot> = {}): UpdateStatusSnapshot {
  return {
    engine_version: "1.0.0",
    web_version: "1.0.0",
    built_in_web_version: "1.0.0",
    rpc_contract_hash: "5e0833a4bf39a8d2",
    build_commit: "abc1234",
    platform: "darwin/arm64",
    channel: "stable",
    auto_apply_web: true,
    hub_proxy_active: true,
    active_source: "云枢中枢加速",
    updater_enabled: true,
    web_ota_enabled: true,
    web_ota_active: false,
    web_ota_trial: false,
    quarantined_count: 0,
    checking: false,
    installing: false,
    ...overrides,
  };
}

describe("UpdateCenterCard", () => {
  test("renders default up-to-date V3 surface with zero nested card slots", () => {
    const html = renderToStaticMarkup(<UpdateCenterCard initialStatus={makeSnapshot()} />);
    expect(html.includes('data-testid="update-center-card"')).toBe(true);
    expect(html.includes("应用更新")).toBe(true);
    expect(html.includes("版本与更新设置")).toBe(true);
    expect(html.indexOf('data-testid="update-check-btn"') < html.indexOf("<details")).toBe(true);
    expect(html.includes("v1.0.0")).toBe(true);
    expect(html.includes("内置界面")).toBe(true);
    expect(html.includes("云枢中枢加速")).toBe(true);
    expect(html.includes('data-testid="update-check-btn"')).toBe(true);
    expect(html.includes('data-testid="update-channel-stable"')).toBe(true);
    expect(html.includes('data-testid="update-channel-beta"')).toBe(true);
    expect(html.includes('data-slot="card"')).toBe(false);
    expect(html.includes("<h1")).toBe(false);
  });

  test("renders compatible Web UI OTA notice and hot-swap CTA", () => {
    const snap = makeSnapshot({
      available_web: {
        version: "1.0.0+web.2",
        min_engine_version: "1.0.0",
        notes: "右侧卡片细节打磨",
        size_bytes: 1_572_864,
        compatible: true,
        decision_kind: "apply_web_ota",
        decision_reason: "发现兼容的界面更新",
      },
    });
    expect(hasActionableUpdate(snap)).toBe(true);
    const html = renderToStaticMarkup(<UpdateCenterCard initialStatus={snap} />);
    expect(html.includes('data-testid="update-apply-web-btn"')).toBe(true);
    expect(html.includes('data-testid="update-web-notice"')).toBe(true);
    expect(html.includes("1.0.0+web.2")).toBe(true);
    expect(html.includes("1.5 MB")).toBe(true);
  });

  test("renders backup-first engine upgrade CTA and OTA rollback control", () => {
    const snap = makeSnapshot({
      web_ota_active: true,
      web_version: "1.0.0+web.1",
      available_engine: {
        version: "1.1.0",
        notes: "新增预算引擎接口",
        mandatory: true,
        reason: "包含新增后端接口",
      },
    });
    expect(hasActionableUpdate(snap)).toBe(true);
    const html = renderToStaticMarkup(<UpdateCenterCard initialStatus={snap} />);
    expect(html.includes('data-testid="update-install-engine-btn"')).toBe(true);
    expect(html.includes('data-testid="update-engine-notice"')).toBe(true);
    expect(html.includes('data-testid="update-rollback-web-btn"')).toBe(true);
    expect(html.includes("界面热更新 1.0.0+web.1")).toBe(true);
  });

  test("update helper utilities classify actionable updates and byte sizes", () => {
    expect(hasActionableUpdate(makeSnapshot())).toBe(false);
    expect(
      hasActionableUpdate(
        makeSnapshot({
          available_web: {
            version: "1.1.0+web.1",
            min_engine_version: "1.1.0",
            size_bytes: 1_200_000,
            compatible: false,
            decision_kind: "require_engine_upgrade",
            decision_reason: "需要升级引擎",
          },
        }),
      ),
    ).toBe(false);
    expect(formatUpdateBytes(1_572_864)).toBe("1.5 MB");
    expect(formatUpdateBytes(32_768)).toBe("32 KB");
  });
});
