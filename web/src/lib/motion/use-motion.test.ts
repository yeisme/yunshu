/// <reference types="node" />
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { applyAppearanceDom, MOTION_OPTIONS, ThemeProvider, useTheme } from "../theme";
import { readMotionMode, useMotionMode } from "./use-motion";

test("system reduction wins over every DOM preference; legacy appearance calls restore defaults", () => {
  const globals = globalThis as Record<string, unknown>;
  const [doc, win] = [globals.document, globals.window];
  const dataset: Record<string, string> = {};
  let matches = false;
  try {
    delete globals.window;
    expect(readMotionMode()).toBe("reduced");
    globals.window = { matchMedia: () => ({ matches }) };
    globals.document = { documentElement: { dataset } };
    for (const { value } of MOTION_OPTIONS) {
      matches = false;
      applyAppearanceDom("dark", "ink", "compact", undefined, value, "off");
      expect(readMotionMode()).toBe(value);
      expect(dataset.paper).toBe("off");
      matches = true;
      expect(readMotionMode()).toBe("reduced");
    }
    applyAppearanceDom("light", "blue", "comfortable");
    expect([dataset.motion, dataset.paper]).toEqual(["expressive", "on"]);
  } finally {
    if (doc === undefined) delete globals.document; else globals.document = doc;
    if (win === undefined) delete globals.window; else globals.window = win;
  }
});

test("boot script and provider agree on persisted settings before the first paint", () => {
  const html = readFileSync(new URL("../../../index.html", import.meta.url), "utf8");
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
  const globals = globalThis as Record<string, unknown>;
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  function Probe() { return [useMotionMode(), useTheme().paper, useTheme().accent].join("/"); }
  try {
    for (const [motion, paper, accent, expected] of [
      ["subtle", "off", "ink", "subtle/off/ink"], ["reduced", "on", "pine", "reduced/on/pine"],
      ["expressive", "off", "terracotta", "expressive/off/terracotta"], ["bad", "bad", "bad", "expressive/on/blue"],
    ] as const) {
      const prefs: Record<string, string> = { "yunshu.motion": motion, "yunshu.paper": paper, "yunshu.accent": accent };
      const localStorage = { getItem: (key: string) => prefs[key] ?? null };
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: localStorage });
      const dataset: Record<string, string> = {};
      const documentElement = { dataset, style: { setProperty() {} }, classList: { toggle() {} } };
      runInNewContext(script, { document: { documentElement }, window: {}, localStorage });
      expect([dataset.motion, dataset.paper, dataset.accent].join("/")).toBe(expected);
      expect(renderToStaticMarkup(createElement(ThemeProvider, null, createElement(Probe)))).toBe(expected);
    }
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original); else delete globals.localStorage;
  }
});
