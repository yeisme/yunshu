import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { TooltipProvider } from "@/components/ui/tooltip";
import { shouldShowMotionSystemOverride } from "@/components/yunshu/settings/PolicySection";
import { UpdateCenterCard } from "@/components/yunshu/settings/UpdateCenterCard";
import { getDefaultKeyBindings } from "@/lib/keymap";
import { WorkspaceProvider } from "@/lib/go";
import { ThemeProvider } from "@/lib/theme";
import { FALLBACK_BROWSER_UPDATE_STATUS } from "@/lib/updates";
import App, {
  APPEARANCE_MOTION_LABELS,
  APPEARANCE_REDUCED_MOTION_NOTICE,
  detectShellPlatform,
  formatSearchShortcutPill,
  shouldShowReducedMotionOverride,
  topbarSyncWarning,
} from "./App";

function renderAppForPlatform(navPlatform: string, navUserAgent: string, route = "overview"): string {
  const g = globalThis as Record<string, unknown>;
  const prevWin = g.window;
  const prevDoc = g.document;
  const prevLoc = g.location;
  const prevNav = g.navigator;
  const prevGetComputedStyle = g.getComputedStyle;

  g.location = { hash: "#/" + route };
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
            <App />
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

describe("App shell navigation, platform shortcuts and sync status", () => {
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

  test("macOS keeps its drag regions, search shortcut and local ledger menu without a version badge", () => {
    const html = renderAppForPlatform("MacIntel", "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6)");
    expect(html.includes('data-platform="macos"')).toBe(true);
    expect(html.includes('data-testid="sidebar-version-badge"')).toBe(false);
    expect(html.includes('data-testid="sidebar-runtime-status"')).toBe(true);
    expect(html.includes("本地档案")).toBe(true);
    expect(html.includes("仅本机保存")).toBe(false);
    expect(html.includes('data-testid="topbar-sync-pill"')).toBe(false);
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
    expect(html.includes('data-testid="sidebar-version-badge"')).toBe(false);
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

  test("search precedes page actions on every route and keeps its shortcut when collapsed", () => {
    const actionGroups = new Set<string>();
    for (const route of ["overview", "ledger", "accounts", "investments", "recurring", "planning", "agents", "settings"]) {
      const html = renderAppForPlatform("MacIntel", "Macintosh", route);
      const header = html.match(/<header[\s\S]*?<\/header>/)?.[0] ?? "";
      expect(header.includes('title="全局搜索 (⌘K)"')).toBe(true);
      expect(header.includes('data-testid="mobile-search-orb"')).toBe(true);
      const group = header.match(/<div class="([^"]+)"><button [^>]*data-testid="global-search-trigger"/)?.[1];
      expect(group?.includes("shrink-0")).toBe(true);
      if (group) actionGroups.add(group);
      const search = header.indexOf('data-testid="global-search-trigger"');
      expect(search > 0).toBe(true);
      const action = route === "settings" ? "privacy-toggle-btn" : "topbar-primary-cta";
      expect(header.indexOf(`data-testid="${action}"`) > search).toBe(true);
      expect(header.includes("仅本机")).toBe(false);
    }
    expect(actionGroups.size).toBe(1);
  });

  test("only conflicts and failures surface in the topbar, with no raw diagnostics", () => {
    const local = { mode: "local_only", status: "idle", open_conflicts_count: 0 };
    const paired = { ...local, mode: "paired" };
    expect(topbarSyncWarning(null)).toBe(null);
    expect(topbarSyncWarning(local)).toBe(null);
    expect(topbarSyncWarning(paired)).toBe(null);
    expect(topbarSyncWarning({ ...paired, status: "syncing" })).toBe(null);
    expect(topbarSyncWarning({ ...local, status: "disconnected", last_error: "old error" })).toBe(null);
    expect(topbarSyncWarning({ ...paired, status: "disconnected", last_error: "old error" })).toBe(null);
    expect(topbarSyncWarning({ ...paired, last_error: " " })).toBe(null);
    expect(topbarSyncWarning({ ...paired, status: "error", open_conflicts_count: 3 })).toBe("3 条同步冲突");
    expect(topbarSyncWarning({ ...paired, status: "error" })).toBe("同步失败");
    expect(topbarSyncWarning({ ...paired, status: "failed" })).toBe("同步失败");
    expect(topbarSyncWarning({ ...paired, status: "revoked" })).toBe("同步授权已撤销");
    expect(topbarSyncWarning({ ...paired, last_error: "unavailable" })).toBe("同步待重试");
  });

  test("the update center owns the runtime version", () => {
    const status = { ...FALLBACK_BROWSER_UPDATE_STATUS, engine_version: "2.3.4" };
    const html = renderToStaticMarkup(<UpdateCenterCard initialStatus={status} />);
    expect(html.includes('data-testid="update-engine-version"')).toBe(true);
    expect(html.includes("云枢 v2.3.4")).toBe(true);
  });

  test("topbar appearance menu syncs motion labels and reduced-motion override condition with settings across all 6 states", () => {
    expect(APPEARANCE_MOTION_LABELS).toEqual({
      expressive: "弹簧过渡",
      subtle: "轻微过渡",
      reduced: "减少动态效果",
    });
    expect(APPEARANCE_REDUCED_MOTION_NOTICE).toBe("已按系统设置减少动态效果");

    const preferences = ["expressive", "subtle", "reduced"] as const;
    for (const systemReduced of [false, true]) {
      for (const preference of preferences) {
        const effective = systemReduced ? "reduced" : preference;
        const expectedShow = systemReduced && preference !== "reduced";
        expect(shouldShowReducedMotionOverride(preference, effective)).toBe(expectedShow);
        expect(shouldShowReducedMotionOverride(preference, effective)).toBe(
          shouldShowMotionSystemOverride(preference, effective),
        );
      }
    }

    const appSrc = readFileSync(fileURLToPath(new URL("./App.tsx", import.meta.url)), "utf8");
    const policySrc = readFileSync(fileURLToPath(new URL("./components/yunshu/settings/PolicySection.tsx", import.meta.url)), "utf8");
    expect(appSrc.includes("APPEARANCE_MOTION_LABELS[opt.value]")).toBe(true);
    expect(appSrc.includes("useMotionMode()")).toBe(true);
    expect(appSrc.includes("shouldShowReducedMotionOverride(motion, effectiveMotion)")).toBe(true);
    expect(appSrc.includes("motion-reduce:block")).toBe(false);
    expect(appSrc.includes("系统已开启减弱动态，当前按「无动效」运行")).toBe(false);
    expect(policySrc.includes("shouldShowMotionSystemOverride(motion, effectiveMotion)")).toBe(true);
    expect(policySrc.includes(APPEARANCE_REDUCED_MOTION_NOTICE)).toBe(true);
  });

  test("shell obeys strict static contracts", () => {
    const src = readFileSync(fileURLToPath(new URL("./App.tsx", import.meta.url)), "utf8");
    expect(src.includes("1.1.0")).toBe(false);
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
