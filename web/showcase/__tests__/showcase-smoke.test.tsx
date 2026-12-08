import { afterEach, beforeEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import { PrivacyProvider } from "@/lib/privacy";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AgentView, auditHash } from "../AgentView";
import { ChartsView } from "../ChartsView";
import { DownloadView, preferredDownload } from "../DownloadView";
import { HomeView } from "../HomeView";
import { PassesView } from "../PassesView";
import { agentQueue } from "../fixtures/agentQueue";
import { ledger, merchantTotals, netWorth } from "../fixtures/charts";
import { subscriptions } from "../fixtures/subscriptions";

// The production SVG theme reads CSS custom properties while rendering.
const globals = globalThis as Record<string, unknown>;
let previous: PropertyDescriptorMap;
beforeEach(() => {
  previous = Object.getOwnPropertyDescriptors(globals);
  globals.document = { documentElement: { dataset: {} } };
  globals.getComputedStyle = () => ({ getPropertyValue: () => "" });
});
afterEach(() => {
  for (const key of ["document", "getComputedStyle"]) {
    if (previous[key]) Object.defineProperty(globals, key, previous[key]!);
    else delete globals[key];
  }
});
const views = [
  [HomeView, ["subs-ticket-deck", "subs-deck-dots", "0.56 ms"]],
  [PassesView, ["subs-ticket-deck", "wallet-card-credit", "wallet-card-alipay", "同日"]],
  [
    ChartsView,
    [
      "ledger-daily-scale-toggle",
      "cashflow-sankey-chart",
      "category-pareto-chart",
      "category-weekday-heatmap",
      "networth-window-",
    ],
  ],
  [AgentView, ["agent-workflow-platform-toggle", "agent-workflow-code-claude", "confirmed-count"]],
  [DownloadView, ["yunshu-1.0.0.dmg", "linux-amd64", "windows-amd64-setup.exe", "SHA256SUMS.txt"]],
] as const;
for (const [View, markers] of views) {
  test(View.name + " renders production content and clean copy", () => {
    const html = renderToStaticMarkup(
      <ThemeProvider>
        <PrivacyProvider>
          <TooltipProvider>
            <View />
          </TooltipProvider>
        </PrivacyProvider>
      </ThemeProvider>,
    );
    for (const marker of markers) expect(html).toContain(marker);
    // SVG path commands such as "v2.3" are coordinates.
    const copy = html.replace(/ d="[^"]*"/g, "");
    expect(
      copy.match(/赋能|闭环|矩阵|壁垒|博物馆级|革命性|新一代|一站式|演示数据|v2\.[23]|lucide-sparkles/),
    ).toBeNull();
  });
}
test("fixtures preserve rent spikes, same-day subscriptions and unknown prices", () => {
  expect(ledger.days).toHaveLength(90);
  expect(ledger.days.filter((d) => d.confirmed_minor === 380000)).toHaveLength(3);
  expect(merchantTotals.rows).toHaveLength(8);
  expect(netWorth).toHaveLength(12);
  expect(subscriptions).toHaveLength(12);
  expect(subscriptions.filter((t) => t.dayOffset === 4)).toHaveLength(3);
  expect(subscriptions.find((t) => t.kind === "variable")?.amount_minor).toBeNull();
});
test("audit digest binds the entry, decision and previous digest", async () => {
  const seed = "0".repeat(64);
  const first = agentQueue[0]!;
  const digest = await auditHash(seed, first, "confirm");
  expect(digest).toMatch(/^[0-9a-f]{64}$/);
  expect(await auditHash(seed, first, "confirm")).toBe(digest);
  expect(await auditHash(seed, first, "reject")).not.toBe(digest);
  expect(await auditHash(digest, first, "confirm")).not.toBe(digest);
  expect(await auditHash(seed, { ...first, minor: first.minor + 1 }, "confirm")).not.toBe(digest);
});
test("download chooses a compatible desktop and lets mobile visitors choose", () => {
  expect(preferredDownload("X11; Linux aarch64").url).toEndWith("linux-arm64.tar.gz");
  expect(preferredDownload("Windows NT; Win64; x64").url).toEndWith(".exe");
  expect(preferredDownload("Macintosh; Intel Mac OS X").url).toEndWith(".dmg");
  expect(preferredDownload("Linux; Android Mobile").url).toBe("#/download");
});
