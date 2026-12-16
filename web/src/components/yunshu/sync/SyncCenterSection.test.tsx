import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  coerceWidgetSnapshot,
  custodyLabel,
  detectClientDeviceDefaults,
  parseQuickAddDeepLink,
  platformBadgeLabel,
  resolveInitialSyncTab,
  svgToDataUri,
} from "@/components/yunshu/sync/SyncCenterSection";
import {
  entityTypeLabel,
  extractObjectRecord,
  fieldDisplayLabel,
  formatConflictFieldValue,
} from "@/components/yunshu/sync/ConflictReviewDrawer";
import { formatSyncCompactLabel, isSyncPaired } from "@/components/yunshu/sync/SyncStatusPill";

describe("SyncCenterSection helpers", () => {
  test("converts valid SVG markup into data URI and rejects non-SVG payloads", () => {
    const uri = svgToDataUri('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>');
    expect(uri.startsWith("data:image/svg+xml;charset=utf-8,")).toBe(true);
    expect(svgToDataUri("")).toBe("");
    expect(svgToDataUri("<script>alert(1)</script>")).toBe("");
  });

  test("detects sensible device defaults across platforms", () => {
    expect(detectClientDeviceDefaults("ios").platform).toBe("ios");
    expect(detectClientDeviceDefaults("android").platform).toBe("android");
    expect(detectClientDeviceDefaults("darwin").platform).toBe("darwin");
    expect(detectClientDeviceDefaults("windows").platform).toBe("windows");
    expect(detectClientDeviceDefaults("linux").platform).toBe("linux");
  });

  test("maps custody mode and platform labels cleanly", () => {
    expect(custodyLabel("macos_keychain")).toBe("macOS 系统钥匙串托管");
    expect(custodyLabel("mobile_keystore")).toBe("系统安全区托管");
    expect(custodyLabel("windows_dpapi")).toBe("Windows DPAPI 托管");
    expect(custodyLabel("ios-keychain")).toBe("iOS Keychain 托管");
    expect(custodyLabel("android-keystore")).toBe("Android Keystore 托管");
    expect(custodyLabel(undefined)).toBe("零明文落地托管");

    expect(platformBadgeLabel("ios")).toBe("iOS 原生");
    expect(platformBadgeLabel("android-pwa")).toBe("Android PWA");
    expect(platformBadgeLabel("unknown-os")).toBe("unknown-os");
  });

  test("parses yunshu://quick-add deep links safely for valid and invalid inputs", () => {
    expect(parseQuickAddDeepLink("yunshu://quick-add?direction=income&category=cat_salary&amount=8800")).toEqual({
      direction: "income",
      categoryId: "cat_salary",
      amountStr: "8800",
      text: undefined,
    });
    expect(parseQuickAddDeepLink("yunshu://quick-add?direction=invalid")).toEqual({
      direction: undefined,
      categoryId: undefined,
      amountStr: undefined,
      text: undefined,
    });
    expect(parseQuickAddDeepLink("not-a-link")).toEqual({});
    // amount_minor 必须是整数分，换算成元后不得放大 100 倍
    const minorParsed = parseQuickAddDeepLink("yunshu://quick-add?direction=expense&amount_minor=1250&merchant=咖啡");
    expect(minorParsed.direction).toBe("expense");
    expect(minorParsed.amountMinor).toBe(1250);
    expect(minorParsed.amountStr).toBe("12.50");
    expect(minorParsed.merchant).toBe("咖啡");
  });

  test("coerces partial or null widget snapshots without crashing", () => {
    const empty = coerceWidgetSnapshot(null);
    expect(empty.currency).toBe("CNY");
    expect(empty.today.state).toBe("empty");
    expect(empty.upcoming_bills.length).toBe(0);

    const partial = coerceWidgetSnapshot({
      currency: "USD",
      today: { state: "ok", month_expense_text: "$120.00", today_expense_text: "$10.00", safe_to_spend_text: "$500.00", pending_count: 2 },
    });
    expect(partial.currency).toBe("USD");
    expect(partial.today.pending_count).toBe(2);
    expect(partial.budget.top_categories.length).toBe(0);
  });

  test("resolveInitialSyncTab selects client, host, or platform default smartly", () => {
    const pairedStatus = {
      mode: "paired" as const,
      profile_id: "default",
      hub_url: "https://192.168.1.10:8787",
      separate_e2ee: false,
      status: "idle" as const,
      last_pushed_changelog_seq: 1,
      last_pulled_seq: 1,
      pending_push_count: 0,
      deferred_count: 0,
      open_conflicts_count: 0,
      custody_mode: "macos_keychain",
    };
    const runningHost = {
      running: true,
      hub_id: "h1",
      hub_name: "Mac",
      initialized: true,
      web_enabled: false,
      separate_e2ee: false,
      listen_addr: ":8787",
      urls: [],
      url_candidates: [],
      device_count: 1,
      head_seq: 1,
      envelope_count: 1,
      blob_count: 0,
      has_wrapped_key: true,
      capabilities: [],
      pairing_required: false,
    };

    expect(resolveInitialSyncTab(pairedStatus, runningHost, "darwin")).toBe("client");
    expect(resolveInitialSyncTab(null, runningHost, "ios")).toBe("host");
    expect(resolveInitialSyncTab(null, null, "darwin")).toBe("host");
    expect(resolveInitialSyncTab(null, null, "windows")).toBe("host");
    expect(resolveInitialSyncTab(null, null, "ios")).toBe("client");
    expect(resolveInitialSyncTab(null, null, "android-pwa")).toBe("client");
    expect(resolveInitialSyncTab(null, null, "web")).toBe("client");
  });
});

describe("ConflictReviewDrawer helpers", () => {
  test("extracts object records from objects and JSON strings while ignoring malformed values", () => {
    expect(extractObjectRecord({ amount_minor: 1250 })).toEqual({ amount_minor: 1250 });
    expect(extractObjectRecord('{"merchant_name":"瑞幸"}')).toEqual({ merchant_name: "瑞幸" });
    expect(extractObjectRecord("{bad json")).toEqual({});
    expect(extractObjectRecord(["not-object"])).toEqual({});
    expect(extractObjectRecord(null)).toEqual({});
  });

  test("formats *_minor integer fields as currency without floating-point arithmetic", () => {
    expect(formatConflictFieldValue("amount_minor", 1850)).toBe("¥18.50");
    expect(formatConflictFieldValue("note", null)).toBe("—");
    expect(formatConflictFieldValue("note", "")).toBe("—");
    expect(formatConflictFieldValue("enabled", true)).toBe("是");
    expect(formatConflictFieldValue("merchant_name", "星巴克")).toBe("星巴克");
    expect(entityTypeLabel("entry")).toBe("账目流水");
    expect(fieldDisplayLabel("amount_minor")).toBe("金额");
  });
});

describe("SyncStatusPill compact label formatter", () => {
  test("recognizes paired vs local_only / disconnected states accurately", () => {
    expect(
      isSyncPaired({
        mode: "local_only",
        profile_id: "default",
        separate_e2ee: false,
        status: "idle",
        last_pushed_changelog_seq: 0,
        last_pulled_seq: 0,
        pending_push_count: 0,
        deferred_count: 0,
        open_conflicts_count: 0,
        custody_mode: "macos_keychain",
      }),
    ).toBe(false);
    expect(
      isSyncPaired({
        mode: "paired",
        profile_id: "default",
        hub_url: "https://192.168.1.10:8787",
        separate_e2ee: false,
        status: "idle",
        last_pushed_changelog_seq: 0,
        last_pulled_seq: 0,
        pending_push_count: 0,
        deferred_count: 0,
        open_conflicts_count: 0,
        custody_mode: "macos_keychain",
      }),
    ).toBe(true);
    expect(
      isSyncPaired({
        mode: "paired",
        profile_id: "default",
        hub_url: "https://192.168.1.10:8787",
        separate_e2ee: false,
        status: "disconnected",
        last_pushed_changelog_seq: 0,
        last_pulled_seq: 0,
        pending_push_count: 0,
        deferred_count: 0,
        open_conflicts_count: 0,
        custody_mode: "macos_keychain",
      }),
    ).toBe(false);
  });

  test("prioritizes syncing, conflicts, errors, pending push, synced, and host states", () => {
    expect(formatSyncCompactLabel(null, null, true).label).toBe("同步中…");
    expect(
      formatSyncCompactLabel(
        {
          mode: "paired",
          profile_id: "default",
          hub_url: "https://192.168.1.10:8787",
          separate_e2ee: false,
          status: "idle",
          last_pushed_changelog_seq: 1,
          last_pulled_seq: 1,
          pending_push_count: 0,
          deferred_count: 0,
          open_conflicts_count: 3,
          custody_mode: "macos_keychain",
        },
        null,
        false,
      ),
    ).toEqual({ label: "3 条同步冲突", tone: "warning" });

    expect(
      formatSyncCompactLabel(
        null,
        {
          running: true,
          hub_id: "h1",
          hub_name: "Mac",
          initialized: true,
          web_enabled: false,
          separate_e2ee: false,
          listen_addr: ":8787",
          urls: [],
          url_candidates: [],
          device_count: 2,
          head_seq: 10,
          envelope_count: 10,
          blob_count: 0,
          has_wrapped_key: true,
          capabilities: [],
          pairing_required: false,
        },
        false,
      ),
    ).toEqual({ label: "宿主机运行中 (2)", tone: "positive" });

    expect(formatSyncCompactLabel(null, null, false)).toEqual({
      label: "多端同步",
      tone: "muted",
    });
  });
});

describe("Sync UI static security & design contracts", () => {
  const syncFiles = [
    "SyncCenterSection.tsx",
    "ConflictReviewDrawer.tsx",
    "SyncStatusPill.tsx",
    "PwaAuthGate.tsx",
  ];

  test("forbids hardcoded hex, spinners, dangerouslySetInnerHTML, and localStorage secrets/acks", () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    for (const file of syncFiles) {
      const src = readFileSync(join(dir, file), "utf8");
      expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
      expect(/\banimate-spin\b|\bLoader2\b/.test(src)).toBe(false);
      expect(src.includes("dangerouslySetInnerHTML")).toBe(false);
      expect(/\blocalStorage\s*[.[]/.test(src)).toBe(false);
    }

    const centerSrc = readFileSync(join(dir, "SyncCenterSection.tsx"), "utf8");
    expect(centerSrc.includes('data-testid="sync-section-tabs"')).toBe(true);
    expect(centerSrc.includes("启动宿主机")).toBe(true);
    expect(centerSrc.includes("扫码配对")).toBe(true);
    expect(centerSrc.includes("配对并同步")).toBe(true);
  });
});
