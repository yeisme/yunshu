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

  test("normalizes full endpoint URLs without double-appending /v1 paths and emits valid V2 JSON", () => {
    const endpoint = "https://mac.example.ts.net/v1/shortcuts/quick-capture";
    const script = buildScriptableWidgetScript(endpoint);
    expect(script.includes("https://mac.example.ts.net/v1/widgets/snapshot")).toBe(true);
    expect(script.includes("/v1/shortcuts/quick-capture/v1/")).toBe(false);

    const httpCfg = JSON.parse(buildHttpShortcutsConfig(endpoint));
    expect(httpCfg.request.url).toBe("https://mac.example.ts.net/v1/shortcuts/quick-capture");
    expect(typeof httpCfg.request.body.amount_minor).toBe("number");
    expect(httpCfg.request.body.text).toBe(undefined);
  });
});
