import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { BudgetItem, BudgetProgress } from "@/mygo";
import {
  BudgetEnvelopeCard,
  BudgetEnvelopeDeck,
  computeBudgetEnvelopeMetrics,
} from "./BudgetEnvelopeCard";

const diningItem: BudgetItem = {
  budget_id: "b_dining",
  scope: "category",
  category_id: "cat_dining",
  month: "2026-12",
  currency: "CNY",
  rollover_mode: "carry_surplus",
  limit_minor: 360000,
  warn_pct: 80,
  enabled: true,
  updated_at: "2026-12-18T00:00:00Z",
};

const diningProgress: BudgetProgress = {
  budget_id: "b_dining",
  scope: "category",
  category_id: "cat_dining",
  category_name: "餐饮与茶歇",
  month: "2026-12",
  currency: "CNY",
  rollover_mode: "carry_surplus",
  limit_minor: 360000,
  carryover_minor: 20000,
  effective_limit_minor: 380000,
  spent_minor: 246000,
  remaining_minor: 134000,
  daily_remaining_minor: 10308,
  usage_bp: 6474,
  warn_pct: 80,
  enabled: true,
  status: "ok",
};

const overrunProgress: BudgetProgress = {
  ...diningProgress,
  budget_id: "b_over",
  category_name: "居家与礼赠",
  carryover_minor: 0,
  limit_minor: 100000,
  effective_limit_minor: 100000,
  spent_minor: 125010,
  remaining_minor: -25010,
  daily_remaining_minor: 0,
  usage_bp: 12501,
  status: "exceeded",
};

describe("BudgetEnvelopeCard", () => {
  test("computeBudgetEnvelopeMetrics projects steady, fast, overrun, refund, carryover, and inactive states accurately", () => {
    // Carryover + fast pace (64.74% > 18/31 = 58.06%)
    const fast = computeBudgetEnvelopeMetrics(diningItem, diningProgress, 18, 31);
    expect(fast.effectiveLimitMinor).toBe(380000);
    expect(fast.usagePct).toBe(64.74);
    expect(fast.barPct).toBe(64.74);
    expect(fast.isOverrun).toBe(false);
    expect(fast.overrunMinor).toBe(0);
    expect(fast.pace).toBe("fast");
    expect(fast.statusTone).toBe("ok");
    expect(fast.statusLabel).toBe("正常");
    expect(fast.calendarPacePct !== null && Math.round(fast.calendarPacePct) === 58).toBe(true);

    // Steady pace (day 25/31 = 80.6% > 64.74%)
    const steady = computeBudgetEnvelopeMetrics(diningItem, diningProgress, 25, 31);
    expect(steady.pace).toBe("steady");

    // Overrun clamps barPct to 100 while preserving exact usagePct and overrunMinor
    const overrun = computeBudgetEnvelopeMetrics(diningItem, overrunProgress, 18, 31);
    expect(overrun.isOverrun).toBe(true);
    expect(overrun.usagePct).toBe(125.01);
    expect(overrun.barPct).toBe(100);
    expect(overrun.overrunMinor).toBe(25010);
    expect(overrun.pace).toBe("exceeded");
    expect(overrun.statusTone).toBe("exceeded");
    expect(overrun.statusLabel).toBe("已超支");

    // Negative refund spend clamps barPct to 0 without losing negative usagePct
    const refund = computeBudgetEnvelopeMetrics(
      diningItem,
      { ...diningProgress, spent_minor: -100, usage_bp: -100, remaining_minor: 380100 },
      10,
      31,
    );
    expect(refund.barPct).toBe(0);
    expect(refund.usagePct).toBe(-1);
    expect(refund.pace).toBe("steady");

    // Disabled / inactive budget without progress
    const disabled = computeBudgetEnvelopeMetrics({ ...diningItem, enabled: false }, undefined, 18, 0);
    expect(disabled.statusTone).toBe("inactive");
    expect(disabled.statusLabel).toBe("已停用");
    expect(disabled.spentMinor).toBe(null);
    expect(disabled.calendarPacePct).toBe(null);

    // Default monthly budget overridden by specific month
    const overridden = computeBudgetEnvelopeMetrics({ ...diningItem, month: "default" }, undefined);
    expect(overridden.statusLabel).toBe("本月已单独设置");
  });

  test("renders closed brass-clasp envelope cleanly with zero clipped peek text and full pocket metrics", () => {
    const html = renderToStaticMarkup(
      <BudgetEnvelopeCard
        item={diningItem}
        name="餐饮与茶歇"
        progress={diningProgress}
        daysElapsed={18}
        daysInMonth={31}
        onEdit={() => {}}
        onDisable={() => {}}
        onInspectCategory={() => {}}
      />,
    );

    expect(html.includes('data-testid="budget-envelope-b_dining"')).toBe(true);
    expect(html.includes('data-open="false"')).toBe(true);
    expect(html.includes('data-slip-state="closed"')).toBe(true);
    expect(html.includes("grid-rows-[0fr]")).toBe(true);
    expect(html.includes("invisible")).toBe(true);
    expect(html.includes('aria-expanded="false"')).toBe(true);
    expect(html.includes("ys-envelope-pocket")).toBe(true);
    expect(html.includes("ys-brass-button")).toBe(true);
    expect(html.includes("餐饮与茶歇")).toBe(true);
    expect(html.includes("64.74%")).toBe(true);
    expect(html.includes('role="progressbar"')).toBe(true);
    expect(html.includes('aria-valuenow="65"')).toBe(true);
    expect(html.includes('aria-valuetext="64.74%"')).toBe(true);
    expect(html.includes('data-testid="budget-pace-marker"')).toBe(true);
    expect(html.includes("今")).toBe(true);
    expect(html.includes("¥2,460.00")).toBe(true);
    expect(html.includes("¥3,800.00")).toBe(true);
    expect(html.includes('data-testid="budget-overrun-rule"')).toBe(false);
    // Closed slip buttons are removed from keyboard tab sequence
    expect(html.includes('tabindex="-1"')).toBe(true);
  });

  test("renders unclasped paper slip with remaining amount, daily pace allowance, rollover slot, and actions", () => {
    const html = renderToStaticMarkup(
      <BudgetEnvelopeCard
        item={diningItem}
        name="餐饮与茶歇"
        progress={diningProgress}
        daysElapsed={18}
        daysInMonth={31}
        defaultOpen
        onEdit={() => {}}
        onDisable={() => {}}
        onInspectCategory={() => {}}
        rolloverSlot={<span>含上月结转 +¥200.00</span>}
      />,
    );

    expect(html.includes('data-open="true"')).toBe(true);
    expect(html.includes('data-slip-state="open"')).toBe(true);
    expect(html.includes('aria-expanded="true"')).toBe(true);
    expect(html.includes("grid-rows-[1fr]")).toBe(true);
    expect(html.includes("ys-mat-paper")).toBe(true);
    expect(html.includes("ys-envelope-slip")).toBe(true);
    expect(html.includes("本月剩余可用")).toBe(true);
    expect(html.includes("¥1,340.00")).toBe(true);
    expect(html.includes("剩余日均建议")).toBe(true);
    expect(html.includes("¥103.08")).toBe(true);
    expect(html.includes("含上月结转 +¥200.00")).toBe(true);
    expect(html.includes('data-testid="budget-pace-badge"')).toBe(true);
    expect(html.includes('data-testid="budget-envelope-edit-b_dining"')).toBe(true);
    expect(html.includes('data-testid="budget-envelope-disable-b_dining"')).toBe(true);
    expect(html.includes('data-testid="budget-envelope-inspect-b_dining"')).toBe(true);
    expect(html.includes('tabindex="-1"')).toBe(false);
  });

  test("renders overrun warning rule when usage exceeds 100%", () => {
    const html = renderToStaticMarkup(
      <BudgetEnvelopeCard
        item={{ ...diningItem, budget_id: "b_over", limit_minor: 100000 }}
        name="居家与礼赠"
        progress={overrunProgress}
        daysElapsed={18}
        daysInMonth={31}
      />,
    );

    expect(html.includes('data-status="exceeded"')).toBe(true);
    expect(html.includes('data-testid="budget-overrun-rule"')).toBe(true);
    expect(html.includes("超支警示线")).toBe(true);
    expect(html.includes("¥250.10")).toBe(true);
    expect(html.includes('aria-valuenow="100"')).toBe(true);
    expect(html.includes('aria-valuetext="125.01%"')).toBe(true);
  });

  test("BudgetEnvelopeDeck renders landscape GhostDeck when empty and responsive envelope grid when populated", () => {
    const emptyHtml = renderToStaticMarkup(
      <BudgetEnvelopeDeck
        items={[]}
        progressMap={new Map()}
        resolveName={() => ""}
        onEdit={() => {}}
        onDisable={() => {}}
        onCreate={() => {}}
      />,
    );
    expect(emptyHtml.includes('data-testid="budget-envelope-empty-ghost"')).toBe(true);
    expect(emptyHtml.includes('data-shape="landscape"')).toBe(true);
    expect(emptyHtml.includes("预算信封")).toBe(true);
    expect(emptyHtml.includes("设置预算")).toBe(true);

    const populatedHtml = renderToStaticMarkup(
      <BudgetEnvelopeDeck
        items={[diningItem]}
        progressMap={new Map([[diningItem.budget_id, diningProgress]])}
        resolveName={() => "餐饮与茶歇"}
        selectedBudgetId={diningItem.budget_id}
        daysElapsed={18}
        daysInMonth={31}
        onEdit={() => {}}
        onDisable={() => {}}
      />,
    );
    expect(populatedHtml.includes('data-testid="budget-envelope-deck"')).toBe(true);
    expect(populatedHtml.includes('data-testid="budget-envelope-b_dining"')).toBe(true);
    expect(populatedHtml.includes("ring-2 ring-ring")).toBe(true);
  });

  test("respects reduced-motion fallbacks and zero static craft violations", async () => {
    const src = await (await fetch(new URL("./BudgetEnvelopeCard.tsx", import.meta.url))).text();
    expect(/#[0-9a-f]{3,8}\b/i.test(src)).toBe(false);
    expect(src.includes("motion-reduce:transition-none")).toBe(true);
    expect(src.includes("[[data-motion=reduced]_&]:transition-none")).toBe(true);
    expect(src.includes("dangerouslySetInnerHTML")).toBe(false);
    expect(src.includes("rounded-[")).toBe(false);
  });
});
