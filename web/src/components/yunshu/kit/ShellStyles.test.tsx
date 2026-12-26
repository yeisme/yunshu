import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { CashflowCenterCard } from "../budget/CashflowCenterCard";
import { Notice } from "./Notice";

const read = (path: string) => readFileSync(new URL("../../../" + path, import.meta.url), "utf8");
const shell = read("style.css");
const today = read("styles/ledger-day.css");
const kit = read("styles/kit.css");
const statement = read("styles/statement.css");

function rule(css: string, selector: string) {
  const body = css.split(selector + " {")[1];
  if (!body) throw new Error("Missing CSS rule " + selector);
  return body.slice(0, body.indexOf("}"));
}

test("monthly statement keeps reported figures, anomaly comparisons and the unrounded expense share", () => {
  const html = renderToStaticMarkup(<CashflowCenterCard data={{
    month: "2026-11", currency: "CNY", total_income_minor: 2400000, fixed_expense_minor: 412700,
    discretionary_expense_minor: 360171, net_savings_minor: 1627129, savings_rate: 1627129 / 2400000,
    waterfall: [], category_budgets: [], warnings: [],
    anomalies: [
      { category_id: "cat_health", current_minor: 32400, average_minor: 55000 },
      { category_id: "cat_shopping", current_minor: 118100, average_minor: 62000 },
    ],
  }} />);
  for (const value of ["+¥16,271.29", "结余率 67.8%", "¥7,728.71", "−41%", "+90%"]) {
    expect(html.includes(value)).toBe(true);
  }
  expect(html.includes("width:" + (412700 / 772871) * 100 + "%")).toBe(true);
  const amount = rule(statement, ".ys-statement dd");
  expect(amount.includes("margin-inline-start: auto")).toBe(true);
  expect(amount.includes("text-align: end")).toBe(true);
  expect(rule(statement, ".ys-statement-balance .ys-sketch").includes("display: none")).toBe(true);
  expect(/gradient\(|mask(?:-image)?:|rotate\(|box-shadow|--grain-url/.test(statement)).toBe(false);
});

test("alerts retain the icon, live message and keyboard controls on a flat surface", () => {
  const html = renderToStaticMarkup(
    <Notice tone="negative" role="alert" title="读取失败" detail="错误详情" action={<button>重试</button>} />,
  );
  expect(html.includes('aria-live="assertive"')).toBe(true);
  expect(/class="ys-notice-icon"[^>]*><svg/.test(html)).toBe(true);
  expect(html.includes('aria-expanded="false"')).toBe(true);
  expect(rule(kit, ".ys-notice").includes("var(--ledger-quiet)")).toBe(true);
  expect(/\.ys-notice[^{]*\{[^}]*(?:--surface-sheen|--shadow-panel|gradient\()/.test(kit)).toBe(false);
  expect(rule(kit, ".ys-notice-row").includes("align-items: center")).toBe(true);
  for (const selector of [".ys-notice-icon", ".ys-notice-actions"]) {
    const slot = rule(kit, selector);
    expect(slot.includes("align-self: flex-start")).toBe(true);
    expect(slot.includes("height: var(--notice-line)")).toBe(true);
  }
  expect(rule(kit, ".ys-notice-main").includes("var(--notice-line) - var(--notice-leading)")).toBe(true);
  expect(/\.ys-notice [^{]+:focus-visible\s*\{[^}]*outline: 2px solid var\(--ring\)/.test(kit)).toBe(true);
  expect(/\.ys-notice-icon\s*\{[^}]*display:\s*none/.test(today)).toBe(false);
});

test("overview calendar and statement share a quiet surface, with a separate fold target and icon", () => {
  for (const card of [rule(today, ".ys-month-calendar .ys-obj-surface"), rule(statement, ".ys-statement")]) {
    expect(card.includes("background: var(--ledger-quiet)")).toBe(true);
    expect(card.includes("border-radius: var(--radius-lg)")).toBe(true);
  }
  for (const axis of ["width", "height"]) {
    expect(rule(today, ".ys-fold").includes(axis + ": 44px")).toBe(true);
    expect(rule(today, ".ys-fold::before").includes(axis + ": 16px")).toBe(true);
  }
  const icon = rule(today, ".ys-fold::before");
  expect(icon.includes("mask: url(")).toBe(true);
  expect(icon.includes("pointer-events: none")).toBe(true);
  const focus = rule(today, ".ys-summary .ys-fold:focus-visible");
  expect(focus.includes("outline: 2px solid var(--ring)")).toBe(true);
  expect(focus.includes("outline-offset: 2px")).toBe(true);
  expect(rule(today, ".ys-fold-print").includes("display: none")).toBe(true);
  expect(rule(today, ".ys-month-card .ys-sketch-book").includes("display: none")).toBe(true);
});

// Resolve the two ledger palettes separately. The previews must not depend on the host's active theme.
function ledgerColor(name: string, theme: number): string {
  const value = [...shell.matchAll(new RegExp("--" + name + ":\\s*([^;]+);", "g"))][theme]?.[1];
  if (!value) throw new Error("Missing ledger color " + name);
  if (value.startsWith("var(--")) return ledgerColor(value.slice(6, -1), theme);
  if (!value.startsWith("#")) return value;
  const hex = value.slice(1).replace(/^(.)(.)(.)$/, "$1$1$2$2$3$3");
  return ["r", "g", "b("].join("") + hex.match(/../g)!.map(pair => parseInt(pair, 16)).join(" ") + ")";
}

test("each preview pane matches its own ledger palette even under the opposite theme", () => {
  for (const [theme, mode] of ["light", "dark"].entries()) {
    const pane = rule(shell, ".dark .ys-theme-thumb-" + mode);
    for (const [sample, token] of Object.entries({
      canvas: "canvas", main: "quiet", "nav-selected": "selected", line: "line", ink: "ink",
    })) {
      expect(pane.includes("--thumb-" + sample + ": " + ledgerColor("ledger-" + token, theme) + ";")).toBe(true);
    }
  }
  expect(rule(shell, ".ys-theme-thumb-nav-active").includes("var(--thumb-nav-selected)")).toBe(true);
  expect(rule(shell, ".ys-theme-thumb-card").includes("var(--thumb-main)")).toBe(true);
  expect(rule(shell, ".ys-theme-thumb-card .ys-sketch-book").includes("display: none")).toBe(true);
  expect(rule(shell, ".ys-theme-thumb-pair span").includes("var(--thumb-canvas)")).toBe(true);
  expect(rule(shell, ".ys-theme-thumb-pair span").includes("var(--thumb-line)")).toBe(true);
});

test("dark compact calendar shares an increasing heat scale with the legend and preserves coverage gaps", () => {
  const css = read("styles/calendars.css");
  const compact = ".dark .ys-month-body[data-small]";
  const zero = rule(css, compact + ' [data-heat-level="0"]');
  expect(zero.includes("background-color: transparent")).toBe(true);
  expect(/background(?:-image)?:/.test(zero)).toBe(false);
  expect(rule(css, ".ys-activity-date[data-gap]").includes("repeating-linear-gradient")).toBe(true);
  const level = (n: number) => rule(css, `.ys-month-body [data-heat-level="${n}"]`);
  expect(level(2).includes("var(--heat-color)")).toBe(true);
  expect(level(4).includes("var(--heat-peak)")).toBe(true);
  // Resolve the CSS endpoints and mix weights, then check the rendered 8-bit channel values.
  const channels = (body: string, stop: string) => {
    const token = body.match(new RegExp("--heat-" + stop + ":\\s*var\\(--(ledger-[a-z-]+)\\)"))?.[1];
    if (!token) throw new Error("Missing calendar color " + stop);
    return ledgerColor(token, 1).match(/\d+/g)!.map(Number);
  };
  const mix = (n: 1 | 3, color: number[], other: number[]) => {
    const match = level(n).match(/color-mix\(in srgb, var\(--heat-color\) ([\d.]+)%, var\(--heat-(base|peak)\)\)/);
    expect(match?.[2]).toBe(n === 1 ? "base" : "peak");
    const share = Number(match?.[1]) / 100;
    return color.map((v, i) => Math.round(v * share + other[i]! * (1 - share)));
  };
  const luminance = (color: number[]) => color.reduce((sum, v, i) => {
    const c = v / 255;
    return sum + [0.2126, 0.7152, 0.0722][i]! * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  }, 0);
  const base = channels(rule(css, compact), "base");
  expect(base).toEqual(ledgerColor("ledger-quiet", 1).match(/\d+/g)!.map(Number));
  const expense = rule(css, "\n.ys-month-body");
  const refund = rule(css, ".ys-activity-date[data-credit]") + rule(css, compact + " [data-credit]");
  expect(refund.includes("var(--ledger-blue)")).toBe(true);
  for (const palette of [expense, refund]) {
    const color = channels(palette, "color"), peak = channels(palette, "peak");
    const steps = [base, mix(1, color, base), color, mix(3, color, peak), peak].map(luminance);
    expect(steps.every((v, i) => i === 0 || v > steps[i - 1]!)).toBe(true);
  }
});

test("native and Radix segments keep the same text metrics and accept both selection attributes", () => {
  const item = '[data-slot="toggle-group-item"][data-variant="segmented"]';
  const css = shell.replace(/\s+/g, " ");
  const base = rule(css, ".ys-spatial-segment-btn, " + item);
  expect(base.includes("font-weight: 600")).toBe(true);
  expect(base.includes("box-shadow: none")).toBe(true);
  const active = rule(css, `.ys-spatial-segment-btn[data-active="true"], ${item}:is([data-state="on"], [aria-checked="true"])`);
  expect(active.includes("background-color: var(--ledger-selected)")).toBe(true);
  expect(active.includes("color: var(--ledger-ink)")).toBe(true);
  expect(/font-weight:|box-shadow:|padding:/.test(active)).toBe(false);
  expect(/\.ys-spatial-segment-btn[^{]*:hover[^{]*\{[^}]*var\(--row-wash\)/.test(css)).toBe(true);
  const focus = rule(css, ".ys-spatial-segment-btn:focus-visible, " + item + ":focus-visible");
  expect(focus.includes("outline: 2px solid var(--ring)")).toBe(true);
});

test("cash flow keeps dashed outer edges, light ~3:1 estimate dashes, hollow estimate highlights, crossing knockout, and reserves the button frame for currency switches", () => {
  const css = read("styles/paper-flow.css");
  expect(rule(css, ".ys-band-thread").includes("display: none")).toBe(true);
  expect(rule(css, ".ys-band-shadow").includes("var(--ledger-canvas)")).toBe(true);
  expect(rule(css, '.ys-paper-band[data-flow="estimate"] .ys-band-shadow').includes("display: none")).toBe(true);
  const estimateEdge = rule(css, '.ys-paper-band[data-flow="estimate"] .ys-band-edge');
  expect(estimateEdge.includes("stroke-dasharray: 5 5")).toBe(true);
  const estimateLightOpacity = Number(estimateEdge.match(/stroke-opacity: ([\d.]+)/)?.[1]);
  expect(estimateLightOpacity >= 0.68 && estimateLightOpacity <= 0.75).toBe(true);
  expect(rule(css, '.dark .ys-paper-band[data-flow="estimate"] .ys-band-edge').includes("stroke-opacity: .57")).toBe(true);
  expect(rule(css, '.ys-paper-band[data-flow="estimate"]:is([data-lit], :hover, :focus-visible) .ys-band-paper').includes("var(--ledger-canvas)")).toBe(true);
  expect(rule(css, '.ys-paper-band[data-lit]:not([data-flow="estimate"]) .ys-band-paper').includes("currentColor")).toBe(true);
  expect(rule(css, '.ys-paper-band:not([data-flow="estimate"]):focus-visible .ys-band-paper').includes("currentColor")).toBe(true);
  const opacity = Number(rule(css, ".ys-band-edge").match(/stroke-opacity: ([\d.]+)/)?.[1]);
  expect(opacity > 0 && opacity < 0.57).toBe(true);
  const quietShare = Number(rule(css, ".ys-band-paper").match(/var\(--ledger-quiet\) ([\d.]+)%/)?.[1]);
  expect(quietShare > 0 && quietShare <= 40).toBe(true);
  expect(rule(css, ".ys-paper-band:focus-visible .ys-band-edge").includes("var(--ring)")).toBe(true);
  expect(rule(css, ".ys-flow-ticket[data-lit]").includes("var(--ledger-blue)")).toBe(true);
  expect(/\.ys-flow-code[^{]*\{[^}]*(?:border|padding)[-\w]*:/.test(css)).toBe(false);
  expect(rule(css, ".ys-flow-heading button").includes("var(--border-hairline)")).toBe(true);
});

test("7-day preview keeps crisp zero/no-record dashes and review meter uses compact top spacing", () => {
  const reviewMeter = rule(today, ".ys-review-meter");
  expect(reviewMeter.includes("margin-top: 16px")).toBe(true);
  expect(reviewMeter.includes("margin-top: auto")).toBe(false);
  expect(rule(today, ".ys-day-preview").includes("margin-top: auto")).toBe(true);
  const barRule = rule(today, ".ys-day-preview i");
  expect(barRule.includes("min(1, var(--bar)")).toBe(true);
  expect(barRule.includes(".13")).toBe(true);
  const noRecordRule = rule(today, '.ys-day-preview [data-state="no_record"] i');
  expect(noRecordRule.includes("height: 2px")).toBe(true);
  expect(noRecordRule.includes("transform: none")).toBe(true);
  expect(noRecordRule.includes("color-mix(in srgb, var(--ledger-sub) 68%, var(--ledger-canvas))")).toBe(true);
  expect(noRecordRule.includes("opacity: 1")).toBe(true);
  expect(rule(today, '.dark .ys-day-preview [data-state="no_record"] i').includes("var(--ledger-sub) 46%")).toBe(true);
  const gapRule = rule(today, '.ys-day-preview :is([data-state="gap"], [data-state="unavailable"]) i');
  expect(gapRule.includes("1px dashed var(--ledger-sub)")).toBe(true);
  const stationery = read("styles/stationery.css");
  expect(stationery.includes('.ys-day-preview [data-selected="true"] i')).toBe(false);
});

test("switches share global accent tokens, keep unchecked track fill on keyboard focus, and isolate disabled state", () => {
  const settingsCss = read("styles/settings.css");
  expect(settingsCss.includes('[data-slot="switch"]')).toBe(false);
  expect(rule(settingsCss, ".settings-choice-check").includes("var(--ledger-action)")).toBe(true);
  const stationery = read("styles/stationery.css");
  const uncheckedBg = rule(stationery, '[data-slot="switch"][data-state="unchecked"]:not([data-disabled])');
  expect(uncheckedBg.includes("background-color: color-mix(in srgb, var(--ledger-sub)")).toBe(true);
  expect(uncheckedBg.includes("border-color:")).toBe(false);
  const uncheckedBorder = rule(stationery, '[data-slot="switch"][data-state="unchecked"]:not([data-disabled]):not(:focus-visible)');
  expect(uncheckedBorder.includes("border-color: color-mix(in srgb, var(--ledger-sub)")).toBe(true);
  expect(uncheckedBorder.includes("background-color:")).toBe(false);
  expect(rule(stationery, '[data-slot="switch"][data-disabled]').includes("var(--border-hairline)")).toBe(true);
  expect(rule(stationery, '[data-slot="switch"]:focus-visible').includes("outline: 2px solid var(--ring)")).toBe(true);
});

test("appearance choices reserve the same border and hit area in both states with an independent focus ring", () => {
  const css = read("styles/settings.css");
  const choice = ".settings-preference .settings-choice";
  const base = rule(css, choice);
  expect(base.includes("border: 1px solid transparent")).toBe(true);
  expect(base.includes("min-height: 44px")).toBe(true);
  expect(base.includes("border-radius: var(--radius-sm)")).toBe(true);
  expect(rule(css, choice + '[aria-checked="true"]').includes("border")).toBe(false);
  expect(rule(css, choice + ":focus-visible").includes("outline: 2px solid var(--ring)")).toBe(true);
});
