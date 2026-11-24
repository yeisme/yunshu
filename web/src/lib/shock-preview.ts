import type {
  BalanceSheetScreen,
  Coverage,
  Cuttable,
  EntriesPage,
  EnvelopeShockResult,
  GoalsScreen,
  ShockInput,
  ShockResult,
  TodayScreen,
} from "@/mygo";

/**
 * 浏览器预览模式（非 MyGo 桌面窗口）下的 Shock Runway 精确镜像计算器。
 * 公式逐行对齐 internal/planning/shock.go 与 internal/planning/shock_baseline.go，
 * 输入数据全部来自 go-snapshot.json（同一批 Go 演示快照），仅用于 dev:web 与真实浏览器预览。
 * 在 MyGo 桌面端内运行会直接调用 Go 的 PlannerEnvelope.PreviewShockRunway，不会走到此处。
 */

const SHOCK_FORMULA = "plan-shock-v1";
const CUT_LABELS: Record<string, string> = {
  cat_subscription: "非刚性订阅",
  cat_cloud: "云服务订阅",
  cat_software: "软件",
  cat_shopping: "购物",
};

interface PreviewSources {
  dataset: "real" | "demo";
  balance: BalanceSheetScreen;
  goals: GoalsScreen;
  entries: EntriesPage;
  today: TodayScreen;
}

function roundShock(x: number): number {
  return Math.round(x * 10) / 10;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** 对齐 Go shockDate：按 Asia/Shanghai 日历月对齐并夹紧月末，小数部分乘以下月天数向下取整。 */
function shockDate(asOfYmd: string, months: number): string {
  const y = Number(asOfYmd.slice(0, 4));
  const m = Number(asOfYmd.slice(5, 7)) - 1;
  const d = Number(asOfYmd.slice(8, 10));

  const anchor = (offsetMonths: number): Date => {
    const first = new Date(Date.UTC(y, m + offsetMonths, 1));
    const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, lastDay)));
  };

  const whole = Math.floor(months);
  const start = anchor(whole);
  const end = anchor(whole + 1);
  const spanDays = (end.getTime() - start.getTime()) / 86400000;
  const extraDays = Math.floor((months - whole) * spanDays);
  const out = new Date(start.getTime() + extraDays * 86400000);
  return `${out.getUTCFullYear()}-${pad2(out.getUTCMonth() + 1)}-${pad2(out.getUTCDate())}`;
}

function shockMonths(liquid: number, normalNet: number, rigid: number, stopMonths: number): number {
  if (liquid === 0) return 0;
  if (stopMonths > 0 && Math.floor(liquid / rigid) < stopMonths) {
    return liquid / rigid;
  }
  const remaining = liquid - stopMonths * rigid;
  if (remaining === 0) return stopMonths;
  if (normalNet <= 0) return Number.POSITIVE_INFINITY;
  return stopMonths + remaining / normalNet;
}

function validateInput(input: ShockInput): string | null {
  if (input.income_stop_months < 0 || input.income_stop_months > 12) {
    return "income_stop_months must be within [0, 12]";
  }
  if (input.one_off_minor < 0) {
    return "one_off_minor must be >= 0";
  }
  if (input.fixed_cost_pct < 0 || input.fixed_cost_pct > 50) {
    return "fixed_cost_pct must be within [0, 50]";
  }
  const cuts = input.cut_categories ?? [];
  const seen = new Set<string>();
  for (const cat of cuts) {
    if (!(cat in CUT_LABELS) || seen.has(cat)) {
      return `unknown or duplicate cut category "${cat}"`;
    }
    seen.add(cat);
  }
  return null;
}

function isCoveredOn(
  sources: Array<{ coverage_start: string | null; coverage_end: string | null }>,
  day: string,
): boolean {
  if (sources.length === 0) return false;
  return sources.every((s) => s.coverage_start != null && s.coverage_end != null && day >= s.coverage_start && day <= s.coverage_end);
}

export function previewShockEnvelope(input: ShockInput, src: PreviewSources): EnvelopeShockResult {
  const asOf = src.balance.meta.as_of;
  const asOfDate = asOf.slice(0, 10);
  const scope = src.dataset === "real" ? "plan; dataset=real; currency=CNY" : "plan; dataset=demo; currency=CNY";
  const emptyCoverage: Coverage = { covered_days: 0, missing_ranges: [], sources: [] };

  const validationErr = validateInput(input);
  if (validationErr) {
    return {
      request_id: "req_preview_shock_err",
      state: "error",
      data: null,
      as_of: asOf,
      timezone: "Asia/Shanghai",
      data_scope: scope,
      coverage: emptyCoverage,
      formula: SHOCK_FORMULA,
      refs: [],
      warnings: [],
      error: { code: "YUNSHU_INVALID_ARGUMENT", message: validationErr, retryable: false },
    };
  }

  // 与 Go ForLiveShock 严格一致：真实数据集尚未接入规划快照，返回 empty，绝不混用演示资产
  if (src.dataset === "real") {
    const cause = "真实账本尚未接入可动用资产、月供和必要订阅的规划快照；不会用演示数据代替";
    const data: ShockResult = {
      state: "empty",
      runway_months: null,
      depletion_date: null,
      monthly_gap_minor: 0,
      liquid_minor: 0,
      rigid_monthly_minor: 0,
      cuttable_list: [],
      deferrable_goals: [],
      coverage: emptyCoverage,
      assumptions: ["无可用的真实规划快照或覆盖日期"],
      warnings: [cause],
      unavailable_cause: cause,
    };
    return {
      request_id: "req_preview_shock_real_empty",
      state: "empty",
      data,
      as_of: asOf,
      timezone: "Asia/Shanghai",
      data_scope: scope,
      coverage: emptyCoverage,
      formula: SHOCK_FORMULA,
      refs: [],
      warnings: data.warnings,
      error: null,
    };
  }

  const nowHealth = src.balance.health.find((h) => h.key === "now")?.metrics;
  if (!nowHealth || nowHealth.liquid_minor <= 0) {
    const cause = "规划快照缺少当前 HealthMetrics，无法计算 runway";
    const data: ShockResult = {
      state: "empty",
      runway_months: null,
      depletion_date: null,
      monthly_gap_minor: 0,
      liquid_minor: 0,
      rigid_monthly_minor: 0,
      cuttable_list: [],
      deferrable_goals: [],
      coverage: emptyCoverage,
      assumptions: [],
      warnings: [cause],
      unavailable_cause: cause,
    };
    return {
      request_id: "req_preview_shock_empty",
      state: "empty",
      data,
      as_of: asOf,
      timezone: "Asia/Shanghai",
      data_scope: scope,
      coverage: emptyCoverage,
      formula: SHOCK_FORMULA,
      refs: [],
      warnings: data.warnings,
      error: null,
    };
  }

  // 近 6 个完整月（2026-05-01 至 2026-10-31）
  const year = Number(asOfDate.slice(0, 4));
  const monthIdx = Number(asOfDate.slice(5, 7)) - 1;
  const endDateObj = new Date(Date.UTC(year, monthIdx, 1));
  const startDateObj = new Date(Date.UTC(year, monthIdx - 6, 1));
  const lastDateObj = new Date(endDateObj.getTime() - 86400000);
  const startStr = `${startDateObj.getUTCFullYear()}-${pad2(startDateObj.getUTCMonth() + 1)}-${pad2(startDateObj.getUTCDate())}`;
  const lastStr = `${lastDateObj.getUTCFullYear()}-${pad2(lastDateObj.getUTCMonth() + 1)}-${pad2(lastDateObj.getUTCDate())}`;

  const ledgerSources = src.today.data.source_coverage.sources ?? [];
  const coverage: Coverage = {
    covered_days: 0,
    missing_ranges: [],
    sources: [
      { source_id: "planning-demo", name: "规划演示快照", status: "active", coverage_start: null, coverage_end: null, last_success_at: asOf },
      ...ledgerSources.map((s) => ({
        source_id: s.source_id,
        name: s.name,
        status: s.status,
        coverage_start: s.coverage_start,
        coverage_end: s.coverage_end,
        last_success_at: s.last_success_at,
      })),
    ],
  };

  let inGap = false;
  for (let ts = startDateObj.getTime(); ts < endDateObj.getTime(); ts += 86400000) {
    const dt = new Date(ts);
    const label = `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
    if (isCoveredOn(ledgerSources, label)) {
      coverage.covered_days++;
      inGap = false;
    } else if (inGap) {
      coverage.missing_ranges[coverage.missing_ranges.length - 1]!.to = label;
    } else {
      coverage.missing_ranges.push({ from: label, to: label, reason: "source_lag" });
      inGap = true;
    }
  }

  const eligibleMonths = new Set<string>();
  for (let k = 0; k < 6; k++) {
    const first = new Date(Date.UTC(startDateObj.getUTCFullYear(), startDateObj.getUTCMonth() + k, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
    const firstStr = `${first.getUTCFullYear()}-${pad2(first.getUTCMonth() + 1)}-${pad2(first.getUTCDate())}`;
    const monthLastStr = `${last.getUTCFullYear()}-${pad2(last.getUTCMonth() + 1)}-${pad2(last.getUTCDate())}`;
    if (isCoveredOn(ledgerSources, firstStr) && isCoveredOn(ledgerSources, monthLastStr)) {
      eligibleMonths.add(firstStr.slice(0, 7));
    }
  }

  const catSums: Record<string, number> = {};
  for (const row of src.entries.rows) {
    if (
      row.business_date < startStr ||
      row.business_date > lastStr ||
      !eligibleMonths.has(row.business_date.slice(0, 7)) ||
      row.status !== "confirmed" ||
      row.currency !== "CNY" ||
      !row.category_id
    ) {
      continue;
    }
    if (row.direction === "expense") catSums[row.category_id] = (catSums[row.category_id] ?? 0) + row.amount_minor;
    else if (row.direction === "refund") catSums[row.category_id] = (catSums[row.category_id] ?? 0) - row.amount_minor;
  }

  const monthDivisor = Math.max(1, eligibleMonths.size);
  const avg: Record<string, number> = {};
  for (const [cat, total] of Object.entries(catSums)) {
    avg[cat] = Math.max(0, Math.trunc(total / monthDivisor));
  }

  const baseRigid = nowHealth.debt_service_minor + (avg["cat_housing"] ?? 0);
  const pct = input.fixed_cost_pct;
  const delta = Math.trunc(baseRigid / 100) * pct + Math.trunc(((baseRigid % 100) * pct + 50) / 100);
  const rigidMonthly = baseRigid + delta;
  const liquid = Math.max(0, nowHealth.liquid_minor - input.one_off_minor);

  const selectedCuts = new Set(input.cut_categories ?? []);
  const baseCuts: Cuttable[] = Object.entries(CUT_LABELS)
    .filter(([cat]) => (avg[cat] ?? 0) > 0)
    .map(([category, label]) => ({
      category,
      label,
      monthly_minor: avg[category]!,
      runway_extension_months: null,
      prevents_depletion: false,
      selected: selectedCuts.has(category),
    }));

  let normalNet = nowHealth.outflow_minor + delta - nowHealth.income_minor;
  for (const cut of baseCuts) {
    if (cut.selected) normalNet -= cut.monthly_minor;
  }

  const monthlyGap = input.income_stop_months > 0 ? rigidMonthly : Math.max(0, normalNet);
  const rawRunway = shockMonths(liquid, normalNet, rigidMonthly, input.income_stop_months);

  const runwayMonths = Number.isFinite(rawRunway) ? roundShock(rawRunway) : null;
  let depletionDate: string | null = null;
  let depletionNote: string | undefined;
  if (rawRunway > 24) {
    depletionNote = "24 个月内不会见底";
  } else {
    depletionDate = shockDate(asOfDate, rawRunway);
  }

  const cuttableList = baseCuts
    .map((cut) => {
      const uncutNet = cut.selected ? normalNet + cut.monthly_minor : normalNet;
      const uncut = shockMonths(liquid, uncutNet, rigidMonthly, input.income_stop_months);
      const cur = cut.selected ? rawRunway : shockMonths(liquid, uncutNet - cut.monthly_minor, rigidMonthly, input.income_stop_months);
      let ext: number | null = null;
      let prevents = false;
      if (!Number.isFinite(uncut)) {
        // already solvent
      } else if (!Number.isFinite(cur)) {
        prevents = true;
      } else {
        ext = roundShock(Math.max(0, cur - uncut));
      }
      return { ...cut, runway_extension_months: ext, prevents_depletion: prevents };
    })
    .sort((a, b) => (b.monthly_minor === a.monthly_minor ? a.category.localeCompare(b.category) : b.monthly_minor - a.monthly_minor));

  const deferrableGoals = src.goals.goals
    .filter((g) => g.date_flexibility !== "fixed" && g.max_delay_months > 0)
    .map((g) => g.name);

  const warnings = ["规划资产和收入来自演示估算，不是你的真实账户或工资单"];
  if (coverage.missing_ranges.length > 0) {
    warnings.push("分类月均的来源存在覆盖缺口；仅使用全来源覆盖的完整月份估算。");
  }

  const assumptions = [
    `规划演示快照截至 ${asOfDate}：采用 HealthMetrics.now 的可动用流动资产、月供、收入与总月流出。`,
    "收入为演示画像推断，非实际工资单；未假设投资收益、税费、续借、赔付或变现折价。",
    "收入中断时按刚性支出模式生活，只考虑居住、负债月供、必要订阅；其它生活开支不在中断期模型内。",
    "削减候选按分类月均估算，不保证每笔可以停掉；中断期已停止非刚性支出，额外削减只影响恢复后。",
    `居住和可削减分类来自共享演示账本 ${startStr} 至 ${lastStr} 的 6 个完整月 CNY 已确认净支出；覆盖缺口不补零。`,
    "必要订阅只认明确的必要分类；演示账本无该分类，未将任何通用订阅计作必要。",
  ];

  const data: ShockResult = {
    state: warnings.length > 0 || coverage.missing_ranges.length > 0 ? "partial" : "complete",
    runway_months: runwayMonths,
    depletion_date: depletionDate,
    depletion_note: depletionNote,
    monthly_gap_minor: monthlyGap,
    liquid_minor: liquid,
    rigid_monthly_minor: rigidMonthly,
    cuttable_list: cuttableList,
    deferrable_goals: deferrableGoals,
    coverage,
    assumptions,
    warnings,
  };

  return {
    request_id: "req_preview_shock_demo",
    state: data.state,
    data,
    as_of: asOf,
    timezone: "Asia/Shanghai",
    data_scope: scope,
    coverage,
    formula: SHOCK_FORMULA,
    refs: coverage.sources.map((s) => s.source_id),
    warnings,
    error: null,
  };
}
