import { describe, expect, test } from "bun:test";
import {
  buildHttpShortcutsConfig,
  buildIosShortcutsGuide,
  buildScriptableWidgetScript,
} from "./automation-templates";
describe("automation templates", () => {
  test("inject hub and avoid secret defaults", () => {
    const hub = "https://mac.example.ts.net";
    expect(buildScriptableWidgetScript(hub).includes(hub)).toBe(true);
    expect(buildHttpShortcutsConfig(hub).includes(hub)).toBe(true);
    expect(buildIosShortcutsGuide(hub).includes(hub)).toBe(true);
    expect(buildHttpShortcutsConfig(hub).includes("parseFloat")).toBe(false);
    expect(buildScriptableWidgetScript(hub).includes("yst_live")).toBe(false);
  });
});
