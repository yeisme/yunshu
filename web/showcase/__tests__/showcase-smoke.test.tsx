import { afterEach, beforeEach, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import { PrivacyProvider } from "@/lib/privacy";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AgentView, auditHash } from "../AgentView";
import { ChartsView } from "../ChartsView";
import { DownloadView, copyCommandText, preferredDownload } from "../DownloadView";
import { HomeView } from "../HomeView";
import { PlanningView } from "../PlanningView";
import { planningDays } from "../fixtures/planning";
import { loanSchedule } from "../loanSchedule";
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
  [PlanningView, ["ledger-calendar-view", "planning-day-detail", "提前还款试算", "loan-interest-saved"]],
  [
    AgentView,
    [
      "agent-workflow-platform-linux",
      "agent-workflow-platform-macos",
      "agent-workflow-platform-windows",
      "agent-workflow-code-claude",
      "confirmed-count",
    ],
  ],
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
test("calendar summaries reconcile with the transactions, including empty and mixed days", () => {
  expect(planningDays).toHaveLength(31);
  expect(planningDays[3]!.transactions).toHaveLength(0);
  expect(planningDays[4]!.summary.expense_minor).toBe(403680);
  expect(planningDays[14]!.summary.income_minor).toBe(1620000);
  for (const { transactions, summary } of planningDays) {
    expect(transactions.length).toBe(summary.count);
    expect(transactions.reduce((total, row) => total + row.minor, 0)).toBe(
      summary.income_minor - summary.expense_minor,
    );
  }
});

// Golden results from app.PreviewLoanSchedule, 150 万元, 3.45%, 360 months,
// with an extra 20 万元 after the 24th regular payment.
for (const [method, mode, saved, months, followingPayment] of [
  ["equal_installment", "reduce_payment", 11218277n, 360, 576476n],
  ["equal_installment", "reduce_term", 27391045n, 290, 669387n],
  ["equal_principal", "reduce_payment", 9688719n, 360, 702142n],
  ["equal_principal", "reduce_term", 17968780n, 313, 761666n],
] as const) {
  test(`mortgage matches Go cents: ${method}, ${mode}`, () => {
    const terms = { method, principal: 150000000n, annualBps: 345n, months: 360 };
    const original = loanSchedule(terms);
    const extra = { period: 24, amount: 20000000n, mode, original };
    const adjusted = loanSchedule(terms, extra);
    expect(adjusted.length).toBe(months);
    expect(original.at(-1)!.cumulativeInterest - adjusted.at(-1)!.cumulativeInterest).toBe(saved);
    expect(adjusted[24]!.principal + adjusted[24]!.interest).toBe(followingPayment);
    expect(adjusted.reduce((sum, row) => sum + row.principal, 0n)).toBe(terms.principal);
    expect(adjusted.at(-1)!.balance).toBe(0n);
    expect(loanSchedule(terms, { ...extra, amount: 0n })).toEqual(original);
    expect(loanSchedule(terms, { ...extra, period: 359, amount: original[358]!.balance })).toHaveLength(359);
  });
}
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

test("copyCommandText uses clipboard when available", async () => {
  const writes: string[] = [];
  const result = await copyCommandText("echo yunshu", null, {
    clipboard: { writeText: async (text) => writes.push(text) },
    execCommand: () => {
      throw new Error("fallback should not run");
    },
  });
  expect(result).toBe("copied");
  expect(writes).toEqual(["echo yunshu"]);
});

test("copyCommandText selects text and uses execCommand after clipboard failure", async () => {
  let selected = false;
  let copied = false;
  const codeEl = {} as HTMLElement;
  const selection = {
    removeAllRanges: () => undefined,
    addRange: () => {
      selected = true;
    },
  } as unknown as Selection;
  const range = { selectNodeContents: (node: Node) => expect(node).toBe(codeEl) } as unknown as Range;
  const result = await copyCommandText("echo yunshu", codeEl, {
    clipboard: { writeText: async () => { throw new Error("denied"); } },
    getSelection: () => selection,
    createRange: () => range,
    execCommand: () => {
      copied = true;
      return true;
    },
  });
  expect(result).toBe("copied");
  expect(selected).toBe(true);
  expect(copied).toBe(true);
});

test("copyCommandText keeps the selection when both copy paths fail", async () => {
  let selected = false;
  const selection = {
    removeAllRanges: () => undefined,
    addRange: () => {
      selected = true;
    },
  } as unknown as Selection;
  const result = await copyCommandText("echo yunshu", {} as HTMLElement, {
    clipboard: { writeText: async () => { throw new Error("denied"); } },
    getSelection: () => selection,
    createRange: () => ({ selectNodeContents: () => undefined }) as unknown as Range,
    execCommand: () => false,
  });
  expect(result).toBe("selected");
  expect(selected).toBe(true);
});
