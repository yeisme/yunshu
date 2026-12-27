import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { renderToStaticMarkup } from "react-dom/server";
import { readSettingsLocation, resolveSettingsTarget, SETTINGS_SECTIONS, settingsPath, sectionSuffix } from "@/lib/settings-navigation";
import { SettingsNavigation } from "@/components/yunshu/settings/SettingsNavigation";

describe("Settings and shell", () => {
  test("App.tsx removes sidebar indicator ghost on settings route and syncs 1.1.0 version badge", () => {
    const appSrc = readFileSync(fileURLToPath(new URL("../App.tsx", import.meta.url)), "utf8");

    expect(appSrc.includes('route !== "settings"')).toBe(true);
    expect(appSrc.includes('data-testid="sidebar-nav-indicator"')).toBe(true);
    expect(appSrc.includes("if (!active)")).toBe(true);
    expect(appSrc.includes("indicator.hidden = true")).toBe(true);
    expect(appSrc.includes('data-testid="sidebar-version-badge"')).toBe(true);
    expect(appSrc.includes("1.1.0")).toBe(true);

    expect(/#[0-9a-f]{3,8}\b/i.test(appSrc)).toBe(false);
    expect(/\brgba?\s*\(/i.test(appSrc)).toBe(false);
    expect(appSrc.includes("animate-" + "spin")).toBe(false);
    const bareToken = ["outline", "none"].join("-");
    const bareLines = appSrc
      .split(/\r?\n/)
      .filter((line) => line.includes(bareToken) && !line.includes("focus-visible:"));
    expect(bareLines).toEqual([]);
  });

  test("each preference lives in its section, without duplicate status bars or agent shortcuts", () => {
    const settingsSrc = readFileSync(
      fileURLToPath(new URL("./Settings.tsx", import.meta.url)),
      "utf8",
    );

    expect(settingsSrc.includes("settings-overview-bar")).toBe(false);
    expect(settingsSrc.includes("AgentsHubCalloutCard")).toBe(false);
    expect(settingsSrc.includes("<AppearanceSection ")).toBe(true);
    expect(/<h1[\s>]/i.test(settingsSrc)).toBe(false);
    expect(/#[0-9a-f]{3,8}\b/i.test(settingsSrc)).toBe(false);
    expect(/\brgba?\s*\(/i.test(settingsSrc)).toBe(false);
    expect(settingsSrc.includes("animate-" + "spin")).toBe(false);
    const bareToken = ["outline", "none"].join("-");
    const bareLines = settingsSrc
      .split(/\r?\n/)
      .filter((line) => line.includes(bareToken) && !line.includes("focus-visible:"));
    expect(bareLines).toEqual([]);
  });
});

describe("settings navigation", () => {
  test("seven unique tabs share the same category order and panel ids on narrow and wide screens", () => {
    const html = renderToStaticMarkup(<SettingsNavigation active="data" />);
    expect(SETTINGS_SECTIONS.map((s) => s.id)).toEqual([
      "appearance", "keymap", "profiles", "accounts", "advanced", "sync", "data",
    ]);
    expect(html.match(/role="tab"/g)?.length).toBe(7);
    expect(html.match(/aria-selected="true"/g)?.length).toBe(1);
    expect(html.includes('aria-controls="settings-tabs"')).toBe(true);
    for (const { id } of SETTINGS_SECTIONS) {
      const panel = "settings-panel-" + sectionSuffix(id);
      expect(html.includes('aria-controls="' + panel + '"')).toBe(true);
      expect(readSettingsLocation("#" + settingsPath(id))).toEqual({ category: id });
      expect(resolveSettingsTarget(panel)).toEqual({ category: id });
    }
  });

  test("updates, command palette results and legacy anchors round trip through the URL", () => {
    const cases = [
      ["settings-updates", "data"], ["settings-export", "data"], ["settings-backup", "data"],
      ["settings-fx", "accounts"], ["settings-accounts", "accounts"], ["settings-sources", "accounts"],
      ["settings-rules", "advanced"], ["settings-policy-anchor", "advanced"],
      ["settings-diagnostics-anchor", "advanced"], ["settings-history", "advanced"],
    ] as const;
    for (const [anchor, category] of cases) {
      expect(readSettingsLocation("#" + settingsPath(anchor))).toEqual({ category, anchor });
      expect(readSettingsLocation("#/settings?section=" + anchor)).toEqual({ category, anchor });
    }
    expect(readSettingsLocation("#/settings?section=updates")).toEqual({ category: "data", anchor: "settings-updates" });
    expect(readSettingsLocation("#/settings?section=sync")).toEqual({ category: "sync" });
  });

  test("returning to appearance does not reuse the previous target or scroll to arbitrary DOM ids", () => {
    expect(readSettingsLocation("#/settings")).toEqual({ category: "appearance" });
    expect(readSettingsLocation("#/settings?section=__proto__")).toEqual({ category: "appearance" });
    expect(readSettingsLocation("#/settings?section=appearance&target=settings-export")).toEqual({ category: "appearance" });
    expect(readSettingsLocation("#/settings?section=data&target=main")).toEqual({ category: "data" });
  });
});
