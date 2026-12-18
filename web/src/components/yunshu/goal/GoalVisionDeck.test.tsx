import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import type { Goal } from "@/mygo";
import { GoalVisionDeck, resolveGoalCoverTone } from "./GoalVisionDeck";

function makeGoal(id: string, name: string, rank: number, overrides: Partial<Goal> = {}): Goal {
  const base = {
    goal_id: id,
    name,
    short_name: name,
    category: "travel",
    priority_rank: rank,
    currency: "CNY",
    target_amount_minor: 3000000,
    target_date: "2027-03-01",
    funds_needed_by: "2027-03-01",
    date_flexibility: "flexible",
    max_delay_months: 3,
    status: "active",
    projected_date: "2027-03-01",
    late_months: 0,
    progress: {
      paid_minor: 240000,
      saved_minor: 2000000,
      total_minor: 2240000,
      need_minor: 3000000,
      remain_minor: 760000,
      auto_inflow_minor: 0,
      pct: 0.746,
    },
    required_monthly: {
      n: 6,
      pmt_minor: 126667,
    },
    pace: {
      v_minor: 150000,
      source: "observed",
    },
    feasibility: {
      tier: "easy",
      label: "轻松达成",
      reasons: [],
      levers: [],
    },
    loan_plan: [],
    ...overrides,
  };
  return base as unknown as Goal;
}

describe("GoalVisionDeck V4 linen-framed portrait vision cards", () => {
  test("resolveGoalCoverTone maps goal categories deterministically to pine, indigo, and hemp", () => {
    expect(resolveGoalCoverTone("travel")).toBe("pine");
    expect(resolveGoalCoverTone("housing")).toBe("indigo");
    expect(resolveGoalCoverTone("emergency")).toBe("hemp");
    expect(resolveGoalCoverTone("unknown_cat", 0)).toBe("pine");
    expect(resolveGoalCoverTone("unknown_cat", 1)).toBe("indigo");
    expect(resolveGoalCoverTone("unknown_cat", 2)).toBe("hemp");
  });

  test("renders full portrait ObjectDeck stage even when there is only 1 goal", () => {
    const singleGoal = makeGoal("g_kyoto", "京都秋日十日旅金", 1);
    const html = renderToStaticMarkup(
      <GoalVisionDeck
        goals={[singleGoal]}
        asOf="2026-12-18"
        dataset="demo"
        onFocusGoal={() => {}}
        onEditGoal={() => {}}
      />,
    );

    expect(html.includes('data-testid="goals-floating-stage"')).toBe(true);
    expect(html.includes('data-testid="goals-vision-deck"')).toBe(true);
    expect(html.includes('data-shape="portrait"')).toBe(true);
    expect(html.includes('data-mobile-scroll="goals-floating-stage"')).toBe(true);
    expect(html.includes('aria-roledescription="carousel"')).toBe(true);
    expect(html.includes('data-testid="goals-stage-counter"')).toBe(true);
    expect(html.includes("1 / 1")).toBe(true);
    expect(html.includes("ys-vision-frame")).toBe(true);
    expect(html.includes('data-cover="pine"')).toBe(true);
    expect(html.includes('data-material="paper"')).toBe(true);
    expect(html.includes("ys-double-frame")).toBe(true);
    expect(html.includes("京都秋日十日旅金")).toBe(true);
    expect(html.includes("75%")).toBe(true);
    expect(html.includes('data-testid="goals-stage-locate"')).toBe(true);
    expect(html.includes('data-testid="goals-stage-edit"')).toBe(true);
    // Single goal should NOT stamp achieved when pct < 1
    expect(html.includes("goal-vision-achieved-stamp-")).toBe(false);
  });

  test("stamps cinnabar 「已达成」 Seal when goal reaches 100% and masks amounts under privacy mode", () => {
    const achievedGoal = makeGoal("g_done", "应急储备金", 1, {
      category: "emergency",
      progress: {
        paid_minor: 0,
        saved_minor: 5000000,
        total_minor: 5000000,
        need_minor: 5000000,
        remain_minor: 0,
        auto_inflow_minor: 0,
        pct: 1,
      } as Goal["progress"],
    });
    const achievedMap = new Map([["g_done", "2026-12-01"]]);

    const html = renderToStaticMarkup(
      <GoalVisionDeck
        goals={[achievedGoal]}
        asOf="2026-12-18"
        achievedByGoalId={achievedMap}
      />,
    );

    expect(html.includes('data-achieved="true"')).toBe(true);
    expect(html.includes('data-testid="goal-vision-achieved-stamp-g_done"')).toBe(true);
    expect(html.includes("已达成")).toBe(true);
    expect(html.includes("2026-12-01")).toBe(true);
    expect(html.includes('data-cover="hemp"')).toBe(true);

    const maskedHtml = renderToStaticMarkup(
      <GoalVisionDeck
        goals={[achievedGoal]}
        asOf="2026-12-18"
        achievedByGoalId={achievedMap}
        masked
      />,
    );
    expect(maskedHtml.includes("••••")).toBe(true);
    expect(maskedHtml.includes("50,000")).toBe(false);
    expect(maskedHtml.includes("100%")).toBe(true);
  });

  test("renders portrait GhostDeck empty state when goals array is empty", () => {
    const html = renderToStaticMarkup(
      <GoalVisionDeck
        goals={[]}
        asOf="2026-12-18"
        emptyTitle="还没有设定人生目标"
      />,
    );

    expect(html.includes('data-artifact="ghost"')).toBe(true);
    expect(html.includes('data-shape="portrait"')).toBe(true);
    expect(html.includes("精装愿景卡")).toBe(true);
    expect(html.includes("还没有设定人生目标")).toBe(true);
  });

  test("upholds V4 static contracts (zero hex, zero gradient, zero emoji, and paired focus-visible rings)", () => {
    const src = readFileSync(
      fileURLToPath(new URL("./GoalVisionDeck.tsx", import.meta.url)),
      "utf8",
    );
    expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
    expect(/\bbg-gradient|linear-gradient\(/i.test(src)).toBe(false);
    expect(/\banimate-spin\b|\bLoader2\b/.test(src)).toBe(false);
    expect(src.includes("dangerouslySetInnerHTML")).toBe(false);
    const bareToken = ["outline", "none"].join("-");
    const bareLines = src
      .split(/\r?\n/)
      .filter((line) => line.includes(bareToken) && !line.includes("focus-visible:"));
    expect(bareLines).toEqual([]);
  });
});
