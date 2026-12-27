import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import {
  buildShortcutReferenceGroups,
  ShortcutReferenceCard,
} from "./ShortcutReferenceCard";

describe("ShortcutReferenceCard", () => {
  test("renders macOS ⌘ keycaps, IME-safe prefixes, G-chord navigation, and desktop scroll-to-top", () => {
    const html = renderToStaticMarkup(<ShortcutReferenceCard platform="macos" />);
    expect(html.includes('data-testid="shortcut-reference-card"')).toBe(true);
    expect(html.includes('data-platform="macos"')).toBe(true);
    expect(html.includes("<kbd")).toBe(true);
    expect(html.includes("⌘")).toBe(true);
    expect(html.includes("》")).toBe(true);
    expect(html.includes("¥")).toBe(true);
    expect(html.includes("回到页面顶部")).toBe(true);
    expect(html.includes("G")).toBe(true);
    expect(html.includes("<h1")).toBe(false);
    expect(html.includes('data-slot="card"')).toBe(false);
  });

  test("adapts modifier keycaps cleanly for Windows (Ctrl / Alt / Enter)", () => {
    const groups = buildShortcutReferenceGroups("windows");
    expect(groups.length).toBe(4);
    const html = renderToStaticMarkup(<ShortcutReferenceCard platform="windows" />);
    expect(html.includes('data-platform="windows"')).toBe(true);
    expect(html.includes("Ctrl")).toBe(true);
    expect(html.includes("Alt")).toBe(true);
    expect(html.includes("Enter")).toBe(true);
    expect(html.includes("⌘")).toBe(false);
  });

  test("reference follows the current platform shortcuts for capture and navigation", () => {
    for (const platform of ["macos", "windows"] as const) {
      const items = buildShortcutReferenceGroups(platform).flatMap(group => group.items);
      const keys = (id: string) => items.find(item => item.id === id)?.keys;
      expect(keys("quick-entry")).toEqual(platform === "macos" ? ["⌘", "N"] : ["Alt", "N"]);
      expect(keys("paste-ocr")).toEqual(platform === "macos" ? ["⌘", "⇧", "V"] : ["Alt", "Shift", "V"]);
      expect(items.find(item => item.id === "nav-num")?.detail?.includes("Agent 与连接")).toBe(true);
    }
  });

  test("satisfies strict visual, hex, and accessibility invariants", () => {
    const src = readFileSync(fileURLToPath(new URL("./ShortcutReferenceCard.tsx", import.meta.url)), "utf8");
    expect(/#[0-9a-f]{3,8}\b/i.test(src)).toBe(false);
    expect(/\brgba?\s*\(/i.test(src)).toBe(false);
    expect(src.includes("animate-" + "spin")).toBe(false);
    const bareFocusLines = src
      .split(/\r?\n/)
      .filter((line) => line.includes("outline-" + "none") && !line.includes("focus-visible:"));
    expect(bareFocusLines).toEqual([]);
  });
});
