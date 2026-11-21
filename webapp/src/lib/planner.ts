// 目标规划与资产负债（plan-v10 §8）：快照来自 design/visual-v10 引擎导出的验收向量（mock-plan.json），
// Simulate（G3 存入日 / G4 每月需存 / G5 预计达成）在这里实时计算，逐行对应 web/planner.go。
import type { BalanceSheetScreen, GoalsScreen, Meta, SimulateResult } from "./contract";
import { cst, requestId, ymd } from "./aggregation";
import { plan } from "./mock";

function planMeta(formula: string): Meta {
  return {
    request_id: requestId(), as_of: plan.as_of, timezone: "Asia/Shanghai", data_scope: "plan", coverage_state: "partial",
    formula_id: formula, formula_version: "v10.1", source_refs: ["design/visual-v10/src/engine-data.js"],
    warnings: ["演示数据：目标与资产负债来自 v10 规划引擎的验收向量，不是你的真实账户"],
  };
}

export function goals(): GoalsScreen {
  return { meta: planMeta("plan.goals"), assumption_set_id: plan.assumption_set_id, data_note: plan.data_note, profile: plan.profile, goals: plan.goals, achieved: plan.achieved };
}

export function balanceSheet(): BalanceSheetScreen {
  return {
    meta: planMeta("plan.balance_sheet"), assumption_set_id: plan.assumption_set_id, data_note: plan.data_note, thresholds: plan.thresholds,
    assets: plan.assets, liabilities: plan.liabilities, net_worth_series: plan.net_worth_series, net_worth_change: plan.net_worth_change, health: plan.health,
  };
}

const date = (s: string) => cst(Number(s.slice(0, 4)), Number(s.slice(5, 7)), Number(s.slice(8, 10)));

/** G3：as_of 之后的每月 10 日。 */
export function contributionDates(asOf: number, max: number): number[] {
  const [y, m] = ymd(asOf).split("-").map(Number) as [number, number];
  const first = cst(y, m, 10) > asOf ? m : m + 1;
  return Array.from({ length: max }, (_, k) => cst(y, first + k, 10));
}

/** Go 的 math.Round 是「远离 0」取整；JS 的 Math.round 在 .5 时朝 +∞，负数会差一分。 */
const roundHalfAway = (x: number) => Math.sign(x) * Math.round(Math.abs(x));

/** 一个目标在给定月存入（分）与年化规划收益下的 G4 / G5。纯函数：不落库，同输入同输出。 */
export function simulate(goalId: string, paceMinor: number, annualRate: number): SimulateResult {
  const g = plan.goals.find((x) => x.goal_id === goalId);
  if (!g) throw new Error(`unknown goal "${goalId}"`);
  if (!(paceMinor >= 0) || !(annualRate >= 0) || annualRate > 3) throw new Error("pace must be >= 0 and annual rate within [0, 300%]");
  const asOf = date(plan.as_of);
  const needBy = date(g.funds_needed_by);
  const dates = contributionDates(asOf, 720);
  const n = dates.filter((d) => d <= needBy).length;
  const pr = g.progress;
  const res: SimulateResult = {
    goal_id: goalId, pace_minor: paceMinor, annual_rate: annualRate, n, required_monthly_minor: 0,
    projected_date: null, late_months: null, on_time: false, never: false, formula_id: "plan.g4_g5",
  };
  const i = Math.pow(1 + annualRate, 1 / 12) - 1; // 年化 → 月（复利等价）
  // G4 每月需存，向上取整到元
  if (n > 0) {
    const gap = pr.need_minor - pr.paid_minor;
    let pmt: number;
    if (i === 0) pmt = (gap - pr.saved_minor - pr.auto_inflow_minor * n) / n;
    else {
      const f = Math.pow(1 + i, n);
      const a = (f - 1) / i;
      pmt = (gap - pr.saved_minor * f - pr.auto_inflow_minor * a) / a;
    }
    if (pmt > 0) res.required_monthly_minor = Math.ceil(pmt / 100) * 100;
  }
  // G5 预计达成：bal_k = bal_{k−1}·(1+i) + pace + auto，取第一个 bal_k ≥ need − paid 的存入日
  const target = pr.need_minor - pr.paid_minor;
  let bal = pr.saved_minor;
  if (bal >= target) {
    res.projected_date = ymd(asOf);
    res.on_time = true;
  } else if (paceMinor + pr.auto_inflow_minor <= 0 && i === 0) {
    res.never = true;
  } else {
    for (const d of dates) {
      bal = bal * (1 + i) + (paceMinor + pr.auto_inflow_minor);
      if (bal >= target) {
        res.projected_date = ymd(d);
        res.late_months = roundHalfAway(((d - needBy) / 86_400_000 / 30.4375) * 100) / 100;
        res.on_time = d <= needBy;
        break;
      }
    }
    res.never = res.projected_date == null;
  }
  return res;
}
