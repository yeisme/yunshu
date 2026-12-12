import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import type { Goal } from "@/mygo";
import {
  GoalFloatingStage,
  computeGoalStageCardPose,
  resolveGoalSwipeTarget,
} from "./Goals";

function makeGoal(id: string, name: string, rank: number): Goal {
  return {
    goal_id: id,
    name,
    category: "house",
    priority_rank: rank,
    currency: "CNY",
    target_amount_minor: 50000000,
    funds_needed_by: "2028-06-01",
    progress: {
      paid_minor: 10000000,
      saved_minor: 5000000,
      total_minor: 15000000,
      need_minor: 50000000,
      remaining_minor: 35000000,
      pct: 0.3,
    },
    required_monthly: {
      months: 30,
      pmt_minor: 1166667,
      total_need_minor: 35000000,
    },
    feasibility: {
      tier: "on_track",
      surplus_minor: 2000000,
      required_minor: 1166667,
      shortfall_minor: 0,
      baseline_source: "observed",
      summary: "按当前结余可达成",
    },
    funding_accounts: [],
    archived: false,
  } as unknown as Goal;
}

describe("GoalFloatingStage mobile 3D swipe physics and accessibility", () => {
  test("computes centered active pose and horizontal peeking neighbors on mobile", () => {
    const active = computeGoalStageCardPose(0, true, 360);
    expect(active.tx).toBe(0);
    expect(active.ty).toBe(0);
    expect(active.tz).toBe(0);
    expect(active.rotY).toBe(0);
    expect(active.scale).toBe(1);
    expect(active.opacity).toBe(1);
    expect(active.blurPx).toBe(0);

    const rightPeek = computeGoalStageCardPose(1, true, 360);
    expect(rightPeek.tx > 250).toBe(true);
    expect(rightPeek.tz < 0).toBe(true);
    expect(rightPeek.rotY < 0).toBe(true);
    expect(rightPeek.scale < 1).toBe(true);

    const leftPeek = computeGoalStageCardPose(-1, true, 360);
    expect(leftPeek.tx).toBe(-rightPeek.tx);
    expect(leftPeek.rotY).toBe(-rightPeek.rotY);
  });

  test("preserves desktop 3D fan layout geometry", () => {
    const active = computeGoalStageCardPose(0, false, 1024);
    expect(active.tx).toBe(0);
    expect(active.blurPx).toBe(0);

    const neighbor = computeGoalStageCardPose(1, false, 1024);
    expect(neighbor.tx).toBe(124);
    expect(neighbor.rotY).toBe(-7);
    expect(neighbor.tz).toBe(-68);
  });

  test("resolves swipe gestures with distance threshold, flick velocity, and edge clamping", () => {
    // Swiping left (negative dx) advances to next card
    expect(resolveGoalSwipeTarget(0, 4, -80, 0, 300)).toBe(1);
    // Fast flick left even with shorter distance advances cleanly by 1 card without overshooting
    expect(resolveGoalSwipeTarget(0, 4, -20, 1.4, 300)).toBe(1);
    expect(resolveGoalSwipeTarget(0, 4, -240, 12, 300)).toBe(1);
    // Tiny jitter snaps back to current card
    expect(resolveGoalSwipeTarget(1, 4, -15, 0.1, 300)).toBe(1);
    // Swiping right at first card clamps at 0
    expect(resolveGoalSwipeTarget(0, 4, 180, -2.5, 300)).toBe(0);
    // Swiping left at last card clamps at count - 1
    expect(resolveGoalSwipeTarget(3, 4, -180, 2.5, 300)).toBe(3);
  });

  test("renders carousel semantics, mobile scroll marker, and zero static violations", () => {
    const goals = [
      makeGoal("g1", "购房首付", 1),
      makeGoal("g2", "子女教育金", 2),
      makeGoal("g3", "退休储备", 3),
    ];
    const html = renderToStaticMarkup(
      <GoalFloatingStage
        goals={goals}
        asOf="2026-12-12"
        dataset="demo"
        onFocusGoal={() => {}}
        onEditGoal={() => {}}
      />,
    );
    expect(html.includes('data-testid="goals-floating-stage"')).toBe(true);
    expect(html.includes('data-mobile-scroll="goals-floating-stage"')).toBe(true);
    expect(html.includes('aria-roledescription="carousel"')).toBe(true);
    expect(html.includes('data-testid="goals-stage-counter"')).toBe(true);
    expect(html.includes("1 / 3")).toBe(true);

    const src = readFileSync(fileURLToPath(new URL("./Goals.tsx", import.meta.url)), "utf8");
    expect(/#[0-9a-f]{3,8}\b/i.test(src)).toBe(false);
    expect(/\banimate-spin\b|\bLoader2\b/.test(src)).toBe(false);
  });
});
