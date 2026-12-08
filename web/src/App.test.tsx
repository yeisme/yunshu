import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider } from "@/lib/auth-context";
import { getDefaultKeyBindings } from "@/lib/keymap";
import { WorkspaceProvider } from "@/lib/go";
import { ThemeProvider } from "@/lib/theme";
import { YUNSHU_COMMERCIAL_VERSION } from "@/components/yunshu/settings/AboutLicenseCard";
import App, { detectShellPlatform, formatSearchShortcutPill } from "./App";

function renderAppForPlatform(navPlatform: string, navUserAgent: string): string {
  const g = globalThis as Record<string, unknown>;
  const prevWin = g.window;
  const prevDoc = g.document;
  const prevLoc = g.location;
  const prevNav = g.navigator;
  const prevGetComputedStyle = g.getComputedStyle;

  g.location = { hash: "#/overview" };
  g.navigator = { platform: navPlatform, userAgent: navUserAgent };
  g.window = {
    location: g.location,
    scrollY: 0,
    innerWidth: 1360,
    innerHeight: 860,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    clearTimeout,
    setTimeout,
  };
  g.document = {
    documentElement: {
      classList: { toggle: () => false },
      style: { colorScheme: "", setProperty: () => {}, removeProperty: () => {} },
      dataset: {},
    },
  };
  g.getComputedStyle = () => ({ getPropertyValue: () => "" });

  try {
    return renderToStaticMarkup(
      <ThemeProvider>
        <TooltipProvider delayDuration={200}>
          <WorkspaceProvider>
            <AuthProvider>
              <App />
            </AuthProvider>
          </WorkspaceProvider>
        </TooltipProvider>
      </ThemeProvider>,
    );
  } finally {
    g.window = prevWin;
    g.document = prevDoc;
    g.location = prevLoc;
    g.navigator = prevNav;
    g.getComputedStyle = prevGetComputedStyle;
  }
}

describe("App shell platform chrome & v2.3.0 shortcut fidelity", () => {
  test("detectShellPlatform prioritizes Go WorkspaceInfo.platform and falls back to navigator", () => {
    expect(detectShellPlatform("darwin/arm64", "Win32", "Windows NT")).toBe("macos");
    expect(detectShellPlatform("windows/amd64", "MacIntel", "Macintosh")).toBe("windows");
    expect(detectShellPlatform("linux/amd64", "MacIntel", "Macintosh")).toBe("linux");
    expect(detectShellPlatform(undefined, "Win32", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("windows");
    expect(detectShellPlatform(undefined, "MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)")).toBe("macos");
    expect(detectShellPlatform(undefined, "Linux x86_64", "Mozilla/5.0 (X11; Linux x86_64)")).toBe("linux");
  });

  test("formatSearchShortcutPill outputs ⌘K on macOS and Ctrl K on Windows/Linux", () => {
    expect(formatSearchShortcutPill(getDefaultKeyBindings("macos")["open-search"], "macos")).toBe("⌘K");
    expect(formatSearchShortcutPill(getDefaultKeyBindings("windows")["open-search"], "windows")).toBe("Ctrl K");
    expect(formatSearchShortcutPill(getDefaultKeyBindings("linux")["open-search"], "linux")).toBe("Ctrl K");
  });

  test("renders macOS frameless titlebar drag regions, ⌘K search pill, and 2.3.0 version badge", () => {
    const html = renderAppForPlatform("MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6)");
    expect(html.includes('data-platform="macos"')).toBe(true);
    expect(html.includes('data-testid="sidebar-version-badge"')).toBe(true);
    expect(html.includes(">2.3.0<")).toBe(true);
    expect(html.includes('data-testid="topbar-search-kbd"')).toBe(true);
    expect(html.includes(">⌘K<")).toBe(true);
    expect(html.includes("app-titlebar-drag")).toBe(true);
    expect(html.includes("padding-top:max(1rem, env(safe-area-inset-top))")).toBe(false);
    expect(html.includes("⌘⇧P")).toBe(true);
    expect(html.includes("⌘⇧L")).toBe(true);
  });

  test("renders Windows native titlebar chrome with zero traffic-light waste, Ctrl K search pill, and zero Apple ⌘ symbols", () => {
    const html = renderAppForPlatform("Win32", "Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    expect(html.includes('data-platform="windows"')).toBe(true);
    expect(html.includes(">2.3.0<")).toBe(true);
    expect(html.includes(">Ctrl K<")).toBe(true);
    expect(html.includes("padding-top:max(1rem, env(safe-area-inset-top))")).toBe(true);
    expect(html.includes("app-titlebar-drag")).toBe(false);
    expect(html.includes("Ctrl+Shift+P")).toBe(true);
    expect(html.includes("Alt+Shift+L")).toBe(true);
    expect(html.includes("Ctrl+\\")).toBe(true);

    // Desktop sidebar + topbar chrome owned by App.tsx must contain zero Apple ⌘ symbols on Windows
    const asideMatch = html.match(/<aside[\s\S]*?<\/aside>/);
    const headerMatch = html.match(/<header[\s\S]*?<\/header>/);
    expect(asideMatch != null).toBe(true);
    expect(headerMatch != null).toBe(true);
    expect(asideMatch?.[0].includes("⌘")).toBe(false);
    expect(headerMatch?.[0].includes("⌘")).toBe(false);
  });

  test("keeps sidebar version synced with AboutLicenseCard and obeys strict static contracts", () => {
    const src = readFileSync(fileURLToPath(new URL("./App.tsx", import.meta.url)), "utf8");
    expect(YUNSHU_COMMERCIAL_VERSION).toBe("2.3.0");
    expect(src.includes("2.3.0")).toBe(true);
    expect(/#[0-9a-f]{3,8}\b/i.test(src)).toBe(false);
    expect(/\brgba?\s*\(/i.test(src)).toBe(false);
    expect(src.includes("animate-" + "spin")).toBe(false);
    const bareToken = ["outline", "none"].join("-");
    const bareLines = src
      .split(/\r?\n/)
      .filter((line) => line.includes(bareToken) && !line.includes("focus-visible:"));
    expect(bareLines).toEqual([]);
  });
});
