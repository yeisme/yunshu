import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { YUNSHU_COMMERCIAL_VERSION } from "@/components/yunshu/settings/AboutLicenseCard";

describe("Settings & Shell v2.2.1 Craft Invariants", () => {
  test("App.tsx removes sidebar indicator ghost on settings route and syncs 2.2.1 version badge", () => {
    const appSrc = readFileSync(fileURLToPath(new URL("../App.tsx", import.meta.url)), "utf8");

    expect(appSrc.includes('route !== "settings"')).toBe(true);
    expect(appSrc.includes('data-testid="sidebar-nav-indicator"')).toBe(true);
    expect(appSrc.includes("if (!active)")).toBe(true);
    expect(appSrc.includes("indicator.hidden = true")).toBe(true);
    expect(appSrc.includes('data-testid="sidebar-version-badge"')).toBe(true);
    expect(appSrc.includes(YUNSHU_COMMERCIAL_VERSION)).toBe(true);

    expect(/#[0-9a-f]{3,8}\b/i.test(appSrc)).toBe(false);
    expect(/\brgba?\s*\(/i.test(appSrc)).toBe(false);
    expect(appSrc.includes("animate-" + "spin")).toBe(false);
    const bareToken = ["outline", "none"].join("-");
    const bareLines = appSrc
      .split(/\r?\n/)
      .filter((line) => line.includes(bareToken) && !line.includes("focus-visible:"));
    expect(bareLines).toEqual([]);
  });

  test("Settings.tsx syncs top theme status pill with live resolved theme and obeys strict contracts", () => {
    const settingsSrc = readFileSync(
      fileURLToPath(new URL("./Settings.tsx", import.meta.url)),
      "utf8",
    );

    expect(settingsSrc.includes("useResolvedThemeMode")).toBe(true);
    expect(settingsSrc.includes('resolvedTheme === "dark" ? "深色" : "浅色"')).toBe(true);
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
