import type {
  BalanceSheetScreen,
  CoordinateAllocation,
  CoordinateConflict,
  CoordinateFeasibility,
  CoordinateInput,
  CoordinateLoanImpact,
  CoordinateLoanImpactItem,
  CoordinateLoanOverride,
  CoordinateResult,
  Coverage,
  EnvelopeCoordinateResult,
  Goal,
  GoalsScreen,
} from "@/mygo";

/**
 * 浏览器预览模式下的多目标统筹（Coordinate）精确镜像。
 * 算法与 internal/planning/coordinate.go 保持一致；MyGo 桌面应用内直连 Go 后端。
 */

const COORDINATE_FORMULA = "plan-coordinate-v1";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function parseYmd(ymd: string): Date {
  return new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10)));
}

function addMonthsYmd(ymd: string, months: number): string {
  const y = +ymd.slice(0, 4);
  const m = +ymd.slice(5, 7) - 1 + months;
  const d = +ymd.slice(8, 10);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const out = new Date(Date.UTC(y, m, Math.min(d, last)));
  return `${out.getUTCFullYear()}-${pad2(out.getUTCMonth() + 1)}-${pad2(out.getUTCDate())}`;
}

function monthsUntil(fromYmd: string, toYmd: string): number {
  const from = parseYmd(fromYmd);
  const to = parseYmd(toYmd);
  let months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth());
  if (to.getUTCDate() > from.getUTCDate()) months++;
  return Math.max(1, months);
}

function loanPayment(principal: number, annualRate: number, term: number, method: string): number {
  if (principal <= 0) return 0;
  if (annualRate === 0) return Math.ceil(principal / term);
  const monthly = annualRate / 12;
  if (method === "equal_principal") {
    return Math.round(principal / term + principal * monthly);
  }
  const factor = Math.pow(1 + monthly, term);
  return Math.round((principal * monthly * factor) / (factor - 1));
}

function requiredMonthlyForGoal(g: Goal, months: number, annualRate: number): number {
  if (months <= 0) return 0;
  const target = g.progress.need_minor - g.progress.paid_minor - g.progress.saved_minor;
  if (target <= 0) return 0;
  const i = Math.pow(1 + annualRate, 1 / 12) - 1;
  const p = i === 0 ? target / months : (target * i) / (Math.pow(1 + i, months) - 1);
  return Math.ceil(p / 100) * 100;
}

function projectedDateFor(g: Goal, monthly: number, annualRate: number, asOfYmd: string): string | null {
  let start = g.progress.saved_minor;
  const target = g.progress.need_minor - g.progress.paid_minor;
  if (start >= target) return asOfYmd;
  if (monthly <= 0 && annualRate <= 0) return null;
  const i = Math.pow(1 + annualRate, 1 / 12) - 1;
  for (let n = 1; n <= 720; n++) {
    start = start * (1 + i) + monthly + g.progress.auto_inflow_minor;
    if (start >= target) return addMonthsYmd(asOfYmd, n);
  }
  return null;
}

export function previewCoordinateEnvelope(
  input: CoordinateInput,
  src: { goals: GoalsScreen; balance: BalanceSheetScreen },
): EnvelopeCoordinateResult {
  const asOf = src.goals.meta.as_of;
  const asOfYmd = asOf.slice(0, 10);
  const coverage: Coverage = { covered_days: 0, missing_ranges: [], sources: [] };
  const assumptions: string[] = [];

  const unavailable = (reason: string): EnvelopeCoordinateResult => {
    const cov: Coverage = { covered_days: 0, missing_ranges: [{ from: "", to: "", reason }], sources: [] };
    const data: CoordinateResult = {
      state: "empty",
      allocation: [],
      conflicts: [],
      loan_impact: { loans: [], total_payment_minor: 0, total_interest_minor: 0, dti: null, emergency_months: null },
      feasibility: { tier: "insufficient_data", reasons: [reason] },
      assumptions,
      coverage: cov,
      as_of: asOf,
    };
    return {
      request_id: "req_preview_coord_empty",
      state: "empty",
      data,
      as_of: asOf,
      timezone: "Asia/Shanghai",
      data_scope: "plan; dataset=demo; currency=CNY",
      coverage: cov,
      formula: COORDINATE_FORMULA,
      refs: [],
      warnings: [reason],
      error: null,
    };
  };

  if (input.income_minor <= 0 || input.outflow_minor < 0) return unavailable("缺少收入或支出数据");

  const ratio = input.investment.allocation_ratio > 0 ? input.investment.allocation_ratio : 1;
  const annualRate = input.investment.annual_rate ?? 0;
  const debtService = input.debt_service_minor || src.goals.profile.debt_service_minor;
  const liquidDefault = src.balance.assets
    .filter((a) => a.liquidity === "liquid" || a.asset_class === "cash")
    .reduce((s, a) => s + a.market_value_minor, 0);
  const emergencyFund = input.emergency_fund_minor || liquidDefault;

  const enabledMap = new Set(input.goals.filter((g) => g.enabled).map((g) => g.goal_id));
  const overrideMap = new Map<string, CoordinateLoanOverride>(input.loan_overrides.map((o) => [o.goal_id, o]));

  const loans: CoordinateLoanImpactItem[] = [];
  let totalPayment = 0;
  let totalInterest = 0;
  for (const g of src.goals.goals) {
    if (!enabledMap.has(g.goal_id)) continue;
    const o = overrideMap.get(g.goal_id);
    for (const lp of g.loan_plan) {
      let principal = lp.principal_minor;
      let rate = lp.annual_rate;
      let term = lp.term_months;
      let changed = false;
      if (lp.name === "公积金贷款" && o) {
        if (o.provident_fund_principal_minor != null) { principal = o.provident_fund_principal_minor; changed = true; }
        if (o.provident_fund_annual_rate != null) { rate = o.provident_fund_annual_rate; changed = true; }
        if (o.provident_fund_term_months != null) { term = o.provident_fund_term_months; changed = true; }
      }
      if (lp.name === "商业贷款" && o) {
        if (o.commercial_principal_minor != null) { principal = o.commercial_principal_minor; changed = true; }
        if (o.commercial_annual_rate != null) { rate = o.commercial_annual_rate; changed = true; }
        if (o.commercial_term_months != null) { term = o.commercial_term_months; changed = true; }
      }
      const payment = loanPayment(principal, rate, term, lp.method);
      const interest = payment * term - principal;
      loans.push({
        goal_id: g.goal_id,
        name: g.name,
        loan_name: lp.name,
        principal_minor: principal,
        annual_rate: rate,
        term_months: term,
        payment_minor: payment,
        total_interest_minor: interest,
        rate_source: changed ? "user_estimate" : (lp.rate_source || "fixture"),
      });
      totalPayment += payment;
      totalInterest += interest;
    }
  }

  const dti = input.income_minor > 0 ? (debtService + totalPayment) / input.income_minor : null;
  const monthlyBurn = input.outflow_minor + debtService + totalPayment;
  const emergencyMonths = monthlyBurn > 0 ? emergencyFund / monthlyBurn : null;
  const loanImpact: CoordinateLoanImpact = {
    loans,
    total_payment_minor: totalPayment,
    total_interest_minor: totalInterest,
    dti,
    emergency_months: emergencyMonths,
  };

  const capacity = input.income_minor - input.outflow_minor - debtService - totalPayment;
  assumptions.push(`资金池=收入-支出-既有债务服务-新贷款月供=${capacity}`);
  assumptions.push(`投资年化假设=${annualRate.toFixed(4)},投入比例=${ratio.toFixed(4)}`);

  const goalById = new Map(src.goals.goals.map((g) => [g.goal_id, g]));
  const plans = input.goals
    .filter((gi) => gi.enabled)
    .flatMap((gi) => {
      const base = goalById.get(gi.goal_id);
      if (!base) {
        coverage.missing_ranges.push({ from: "", to: "", reason: `unknown goal ${gi.goal_id}` });
        return [];
      }
      const o = overrideMap.get(gi.goal_id);
      const g: Goal = o?.down_payment_minor != null
        ? { ...base, progress: { ...base.progress, need_minor: base.progress.paid_minor + o.down_payment_minor } }
        : base;
      const priority = gi.priority > 0 ? gi.priority : g.priority_rank;
      const missing = !gi.target_date;
      let requested = gi.pace_minor;
      if (requested === 0 && !missing) {
        requested = requiredMonthlyForGoal(g, monthsUntil(asOfYmd, gi.target_date), annualRate);
      }
      requested = Math.round(requested * ratio);
      return [{ input: gi, goal: g, priority, requested, missing }];
    });

  if (plans.length === 0) return unavailable("没有启用目标");

  plans.sort((a, b) => (a.priority !== b.priority ? a.priority - b.priority : a.goal.goal_id.localeCompare(b.goal.goal_id)));

  let remaining = Math.max(0, capacity);
  const allocation: CoordinateAllocation[] = [];
  for (const p of plans) {
    const allocated = Math.max(0, Math.min(p.requested, remaining));
    remaining -= allocated;
    const shortfall = p.requested - allocated;
    const projected = p.missing ? null : projectedDateFor(p.goal, allocated, annualRate, asOfYmd);
    let delay: number | null = null;
    if (projected && p.input.target_date) {
      const diffMs = parseYmd(projected).getTime() - parseYmd(p.input.target_date).getTime();
      delay = diffMs > 0 ? Math.round((diffMs / 86400000 / 30.4375) * 100) / 100 : 0;
    }
    if (p.missing) coverage.missing_ranges.push({ from: "", to: "", reason: `goal ${p.goal.goal_id} missing target_date` });
    allocation.push({
      goal_id: p.goal.goal_id,
      priority: p.priority,
      requested_minor: p.requested,
      allocated_minor: allocated,
      shortfall_minor: shortfall,
      projected_date: projected,
      target_date: p.input.target_date || null,
      delay_months: delay,
    });
  }

  const conflicts: CoordinateConflict[] = [];
  for (let i = 0; i < allocation.length; i++) {
    if (allocation[i]!.shortfall_minor <= 0) continue;
    for (let j = 0; j < i; j++) {
      if (allocation[j]!.allocated_minor <= 0) continue;
      conflicts.push({
        source_goal_id: allocation[j]!.goal_id,
        target_goal_id: allocation[i]!.goal_id,
        source_allocation_minor: allocation[j]!.allocated_minor,
        target_shortfall_minor: allocation[i]!.shortfall_minor,
        delay_months: allocation[i]!.delay_months,
        reason: "优先级目标占用同一资金池",
      });
      break;
    }
  }

  const reasons: string[] = [];
  if (capacity < 0) reasons.push("贷款与固定支出超过月收入");
  if (conflicts.length > 0) reasons.push("目标请求总额超过可支配资金池");
  if (dti != null && dti > 0.5) reasons.push("DTI 超过 50%");
  if (monthlyBurn > 0 && emergencyFund >= 0 && emergencyFund / monthlyBurn < 3) reasons.push("应急金覆盖不足 3 个月");

  let feasibility: CoordinateFeasibility;
  if (reasons.length === 0) feasibility = { tier: "easy", reasons: ["资金池覆盖启用目标"] };
  else if (capacity <= 0 || (dti != null && dti > 0.7)) feasibility = { tier: "unreal", reasons };
  else feasibility = { tier: "adjust", reasons };

  const state = coverage.missing_ranges.length > 0 ? "partial" : "complete";
  const data: CoordinateResult = {
    state,
    allocation,
    conflicts,
    loan_impact: loanImpact,
    feasibility,
    assumptions,
    coverage,
    as_of: asOf,
  };

  return {
    request_id: "req_preview_coord_demo",
    state,
    data,
    as_of: asOf,
    timezone: "Asia/Shanghai",
    data_scope: "plan; dataset=demo; currency=CNY",
    coverage,
    formula: COORDINATE_FORMULA,
    refs: [],
    warnings: [],
    error: null,
  };
}
