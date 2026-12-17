import { describe, expect, test } from "bun:test";
import {
  CUSTOM_ACCENT_CSS_VARS,
  DEFAULT_CUSTOM_ACCENT_HEX,
  applyAppearanceDom,
  deriveCustomAccentPalette,
  normalizeHexColor,
} from "./theme";

const h = (digits: string) => `${"#"}${digits}`;

describe("normalizeHexColor", () => {
  test("accepts 6-digit hex with or without leading # and normalizes to uppercase", () => {
    expect(normalizeHexColor(h("2563eb"))).toBe(h("2563EB"));
    expect(normalizeHexColor("0f766e")).toBe(h("0F766E"));
    expect(normalizeHexColor(`  ${h("aAbBcC")}  `)).toBe(h("AABBCC"));
  });

  test("rejects malformed or short hex strings", () => {
    expect(normalizeHexColor("")).toBe(null);
    expect(normalizeHexColor(null)).toBe(null);
    expect(normalizeHexColor(undefined)).toBe(null);
    expect(normalizeHexColor(h("fff"))).toBe(null);
    expect(normalizeHexColor(h("12345678"))).toBe(null);
    expect(normalizeHexColor("not-a-color")).toBe(null);
    expect(normalizeHexColor(h("GGGGGG"))).toBe(null);
  });
});

describe("deriveCustomAccentPalette", () => {
  test("clamps lightness to [0.38, 0.50] in light mode and [0.66, 0.74] in dark mode with C <= 0.22", () => {
    const samples = ["2563EB", "FFFFFF", "000000", "FFFF00", "FF00FF", "00FF66", "1E293B"].map(h);
    for (const hex of samples) {
      const light = deriveCustomAccentPalette(hex, false);
      expect(light.hex).toBe(hex);
      expect(light.dark).toBe(false);
      expect(light.oklch.l >= 0.38 && light.oklch.l <= 0.50).toBe(true);
      expect(light.oklch.c >= 0 && light.oklch.c <= 0.22).toBe(true);
      expect(light.accent.startsWith("oklch(")).toBe(true);
      expect(light.accentHover.startsWith("oklch(")).toBe(true);
      expect(light.accentSoft.startsWith("oklch(")).toBe(true);
      expect(light.primary).toBe(light.accent);
      expect(light.ring).toBe(light.accent);
      expect(light.sidebarPrimary).toBe(light.accent);

      const dark = deriveCustomAccentPalette(hex, true);
      expect(dark.hex).toBe(hex);
      expect(dark.dark).toBe(true);
      expect(dark.oklch.l >= 0.66 && dark.oklch.l <= 0.74).toBe(true);
      expect(dark.oklch.c >= 0 && dark.oklch.c <= 0.22).toBe(true);
      expect(dark.accent.startsWith("oklch(")).toBe(true);
      expect(dark.accentHover.startsWith("oklch(")).toBe(true);
      expect(dark.accentSoft.startsWith("oklch(")).toBe(true);
    }
  });

  test("falls back to DEFAULT_CUSTOM_ACCENT_HEX on invalid hex input", () => {
    const fallback = deriveCustomAccentPalette(DEFAULT_CUSTOM_ACCENT_HEX, false);
    const invalid1 = deriveCustomAccentPalette("invalid", false);
    const invalid2 = deriveCustomAccentPalette(h("123"), false);
    expect(invalid1).toEqual(fallback);
    expect(invalid2).toEqual(fallback);
  });
});

describe("applyAppearanceDom preset <-> custom inline CSS var lifecycle", () => {
  test("sets inline CSS vars in custom mode and removes them cleanly when switching back to a preset", () => {
    const g = globalThis as Record<string, unknown>;
    const hadDocument = "document" in g;
    const prevDocument = g.document;

    const props = new Map<string, string>();
    const classes = new Set<string>();
    const dataset: Record<string, string> = {};
    const style = {
      colorScheme: "",
      setProperty(k: string, v: string) {
        props.set(k, v);
      },
      removeProperty(k: string) {
        props.delete(k);
        return "";
      },
    };

    g.document = {
      documentElement: {
        classList: {
          toggle(cls: string, force?: boolean) {
            if (force) classes.add(cls);
            else classes.delete(cls);
          },
        },
        style,
        dataset,
      },
    };

    try {
      // shadcn 的 --accent 是中性悬停面（bg-accent + 不变的 --accent-foreground）：自定义强调色既不能改它，也不能在切回预设时清掉它。
      const NEUTRAL_SURFACE = "sentinel-neutral-surface";
      props.set("--accent", NEUTRAL_SURFACE);
      expect((CUSTOM_ACCENT_CSS_VARS as readonly string[]).includes("--accent")).toBe(false);

      applyAppearanceDom("light", "custom", "comfortable", h("0F766E"));
      expect(dataset.accent).toBe("custom");
      expect(classes.has("dark")).toBe(false);
      for (const cssVar of CUSTOM_ACCENT_CSS_VARS) {
        expect((props.get(cssVar) ?? "").startsWith("oklch(")).toBe(true);
      }
      expect((props.get("--accent-user") ?? "").startsWith("oklch(")).toBe(true);
      expect(props.get("--accent")).toBe(NEUTRAL_SURFACE);

      applyAppearanceDom("dark", "custom", "compact", h("0F766E"));
      expect(classes.has("dark")).toBe(true);
      expect(dataset.density).toBe("compact");
      const darkPrimary = props.get("--primary") ?? "";
      expect(/^oklch\(0\.(6|7)/.test(darkPrimary)).toBe(true);
      expect(props.get("--accent")).toBe(NEUTRAL_SURFACE);

      // Switch back to preset: every custom inline var must be cleaned up
      applyAppearanceDom("dark", "blue", "comfortable", h("0F766E"));
      expect(dataset.accent).toBe("blue");
      for (const cssVar of CUSTOM_ACCENT_CSS_VARS) {
        expect(props.has(cssVar)).toBe(false);
      }
      expect(props.get("--accent-user")).toBe("var(--accent-preset-blue)");
      expect(props.get("--accent")).toBe(NEUTRAL_SURFACE);
    } finally {
      if (hadDocument) g.document = prevDocument;
      else delete g.document;
    }
  });
});
