import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { BudgetProgress } from "@/mygo";
import { BudgetUsage } from "./BudgetProgressStrip";

const base: BudgetProgress = { budget_id: "b", scope: "overall", category_id: "", category_name: "", month: "2026-12", currency: "CNY",
  rollover_mode: "carry_surplus", limit_minor: 9000, carryover_minor: 1000, effective_limit_minor: 10000, spent_minor: 2500,
  remaining_minor: 7500, daily_remaining_minor: 0, usage_bp: 2500, warn_pct: 80, enabled: true, status: "ok" };

test("ticket shows reported usage against the effective limit and puts today's marker outside the split", () => {
  const html = renderToStaticMarkup(<BudgetUsage progress={base} daysElapsed={15} daysInMonth={30} />);
  for (const part of ['role="progressbar"', 'data-size="sm"', 'data-tone="accent"', '--split-at:25%', 'ys-hatch-future',
    'title="今"', '--marker-at:50%', 'data-testid="budget-pace-marker"', 'data-testid="budget-pace-badge"', '¥90.00', '¥75.00']) {
    expect(html.includes(part)).toBe(true);
  }
});

test("warning and exceeded budgets keep distinct tones and expose the exact overage", () => {
  const warning = renderToStaticMarkup(<BudgetUsage progress={{ ...base, status: "warning" }} />);
  expect(warning.includes('data-tone="warning"')).toBe(true);
  expect(warning.includes('budget-pace-marker')).toBe(false);
  const exceeded = renderToStaticMarkup(<BudgetUsage progress={{ ...base, status: "exceeded", spent_minor: 12345, remaining_minor: -2345, usage_bp: 12345 }} />);
  for (const part of ['data-tone="negative"', '--split-at:100%', 'data-over="true"', 'aria-valuenow="100"', 'aria-valuetext="123.45%"', '超出', '¥23.45']) {
    expect(exceeded.includes(part)).toBe(true);
  }
});
