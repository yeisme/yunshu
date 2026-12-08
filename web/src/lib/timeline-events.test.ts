import { describe, expect, test } from "bun:test";
import type {
  BudgetItem,
  BudgetStatusReport,
  Goal,
  PendingQueue,
  PlanningTask,
  SubscriptionSnapshot,
} from "@/mygo";
import {
  bucketTimelineNodes,
  buildTimelineNodes,
  GOALS_TAB_STORAGE_KEY,
  navigateToPlanningTimeline,
  type VentureRecord,
} from "./timeline-events";

function makeGoal(overrides: Partial<Goal> = {}): Goal {
  return {
    goal_id: overrides.goal_id ?? "g_1",
    name: overrides.name ?? "购车基金",
    short_name: overrides.short_name ?? "购车",
    kind: "purchase",
    category: "car",
    currency: "CNY",
    priority_rank: overrides.priority_rank ?? 1,
    target_date: overrides.target_date ?? "2026-12-28",
    funds_needed_by: overrides.funds_needed_by ?? overrides.target_date ?? "2026-12-28",
    lead_reason: overrides.lead_reason ?? "年底提车",
    date_flexibility: "fixed",
    max_delay_months: 0,
    target_amount_minor: overrides.target_amount_minor ?? 1000000,
    price_minor: null,
    down_ratio: null,
    extra_costs: [],
    loan_plan: [],
    pace: { v_minor: 50000, source: "manual" },
    progress: overrides.progress ?? {
      saved_minor: 400000,
      paid_minor: 0,
      total_minor: 400000,
      need_minor: 1000000,
      remain_minor: 600000,
      pct: 0.4,
      auto_inflow_minor: 0,
    },
    required_monthly: { pmt_minor: 60000, feasible: true, note: "" } as unknown as Goal["required_monthly"],
    projected_date: null,
    late_months: null,
    required_return: null,
    urgency: null,
    feasibility: overrides.feasibility ?? ({ tier: "easy", reasons: [] } as unknown as Goal["feasibility"]),
    post_purchase_health: null,
    status: overrides.status ?? "active",
  };
}

function makeVenture(overrides: Partial<VentureRecord> = {}): VentureRecord {
  return {
    venture_id: overrides.venture_id ?? "vn_1",
    name: overrides.name ?? "播客专栏",
    kind: "content",
    started_on: overrides.started_on ?? "2026-06-01",
    ended_on: overrides.ended_on ?? null,
    status: overrides.status ?? "active",
    revenue_target_minor: overrides.revenue_target_minor ?? 500000,
    notes: null,
    created_at: "2026-06-01T00:00:00+08:00",
  };
}

function makeSub(overrides: Partial<SubscriptionSnapshot> = {}): SubscriptionSnapshot {
  return {
    subscription_id: overrides.subscription_id ?? "sub_1",
    account_id: null,
    source_id: "src_1",
    merchant_name: overrides.merchant_name ?? "Figma",
    plan_name: overrides.plan_name ?? "Pro",
    price_minor: overrides.price_minor ?? 9800,
    currency: "CNY",
    billing_period: overrides.billing_period ?? "monthly",
    next_renewal_at: "next_renewal_at" in overrides ? (overrides.next_renewal_at ?? null) : "2026-12-12",
    lifecycle_status: overrides.lifecycle_status ?? "active",
    revision: 1,
    updated_at: null,
  };
}

function makeTask(overrides: Partial<PlanningTask> = {}): PlanningTask {
  return {
    task_id: overrides.task_id ?? "tsk_1",
    subject_kind: overrides.subject_kind ?? "standalone",
    subject_id: overrides.subject_id ?? "ms_1",
    title: overrides.title ?? "季度财务复盘",
    notes: overrides.notes ?? "",
    due_date: overrides.due_date ?? null,
    priority: overrides.priority ?? "normal",
    starred: overrides.starred ?? false,
    done: overrides.done ?? false,
    completed_at: null,
    target_amount_minor: overrides.target_amount_minor ?? null,
    status: overrides.status ?? "active",
    sort_order: overrides.sort_order ?? 0,
    created_at: "2026-12-01T09:00:00+08:00",
    updated_at: "2026-12-01T09:00:00+08:00",
    subtasks: [],
  };
}

describe("timeline-events cross-module aggregation & bucketing", () => {
  const asOf = "2026-12-10";

  test("aggregates all 5 modules and assigns honest buckets", () => {
    const goals: Goal[] = [
      makeGoal({ goal_id: "g_overdue", name: "逾期目标", funds_needed_by: "2026-12-01", target_date: "2026-12-01" }),
      makeGoal({ goal_id: "g_month", name: "本月目标", funds_needed_by: "2026-12-25", target_date: "2026-12-25" }),
      makeGoal({ goal_id: "g_done", name: "已完成目标", status: "achieved", funds_needed_by: "2026-11-20" }),
    ];
    const ventures: VentureRecord[] = [
      makeVenture({ venture_id: "vn_active", name: "独立开发", status: "active", started_on: "2026-01-01" }),
      makeVenture({ venture_id: "vn_ended", name: "旧副业", status: "ended", ended_on: "2026-10-15" }),
    ];
    const subscriptions: SubscriptionSnapshot[] = [
      makeSub({ subscription_id: "sub_week", merchant_name: "Notion", next_renewal_at: "2026-12-15" }),
      makeSub({ subscription_id: "sub_future", merchant_name: "iCloud", next_renewal_at: "2027-01-20" }),
    ];
    const budgets: BudgetItem[] = [
      {
        budget_id: "b_1",
        scope: "overall",
        category_id: "",
        month: "2026-12",
        currency: "CNY",
        rollover_mode: "none",
        limit_minor: 800000,
        warn_pct: 80,
        enabled: true,
        updated_at: "2026-12-01T00:00:00+08:00",
      },
    ];
    const budgetStatus: BudgetStatusReport = {
      month: "2026-12",
      days_in_month: 31,
      days_elapsed: 10,
      days_remaining: 21,
      estimated_fx_count: 0,
      overall: {
        budget_id: "b_1",
        scope: "overall",
        category_id: "",
        category_name: "总预算",
        month: "2026-12",
        currency: "CNY",
        rollover_mode: "none",
        limit_minor: 800000,
        carryover_minor: 0,
        effective_limit_minor: 800000,
        spent_minor: 320000,
        remaining_minor: 480000,
        daily_remaining_minor: 22857,
        usage_bp: 4000,
        warn_pct: 80,
        status: "ok",
        enabled: true,
      },
      categories: [],
      exceeded_count: 0,
      warning_count: 0,
    };
    const pendingQueue: PendingQueue = {
      count: 3,
      amount_minor: 45900,
      cleared: false,
      items: [],
    };
    const tasks: PlanningTask[] = [
      makeTask({
        task_id: "tsk_ms_week",
        subject_kind: "standalone",
        subject_id: "ms_tax",
        title: "年度专项附加扣除申报",
        due_date: "2026-12-14",
        target_amount_minor: 200000,
      }),
      makeTask({
        task_id: "tsk_vn_overdue",
        subject_kind: "venture",
        subject_id: "vn_active",
        title: "补齐上月投放发票",
        due_date: "2026-12-03",
      }),
    ];

    const nodes = buildTimelineNodes({
      goals,
      ventures,
      subscriptions,
      budgets,
      budgetStatus,
      pendingQueue,
      tasks,
      asOfYmd: asOf,
    });

    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    expect(byId.get("budget:pending-ledger")?.module).toBe("budget");
    expect(byId.get("budget:pending-ledger")?.navigateRoute).toBe("ledger");
    expect(byId.get("budget:pending-ledger")?.bucketId).toBe("today_week");
    expect(byId.get("budget:budget:2026-12")?.bucketId).toBe("month");
    expect(byId.get("goal:g_overdue")?.bucketId).toBe("overdue");
    expect(byId.get("goal:g_month")?.bucketId).toBe("month");
    expect(byId.get("goal:g_done")?.bucketId).toBe("archive");
    expect(byId.get("venture:vn_active")?.bucketId).toBe("overdue");
    expect(byId.get("venture:vn_ended")?.bucketId).toBe("archive");
    expect(byId.get("subscription:sub_week")?.bucketId).toBe("today_week");
    expect(byId.get("subscription:sub_future")?.bucketId).toBe("upcoming");
    expect(byId.get("standalone:ms_tax")?.bucketId).toBe("today_week");

    const grouped = bucketTimelineNodes(nodes, asOf);
    expect(grouped.map((g) => g.id)).toEqual(["overdue", "today_week", "month", "upcoming", "archive"]);
  });

  test("handles empty inputs, zero pending count, and missing dates honestly", () => {
    const nodes = buildTimelineNodes({
      goals: [],
      ventures: [makeVenture({ venture_id: "vn_nodate", started_on: "", status: "active" })],
      subscriptions: [makeSub({ subscription_id: "sub_nodate", next_renewal_at: null })],
      budgets: [],
      pendingQueue: { count: 0, amount_minor: 0, cleared: true, items: [] },
      tasks: [],
      asOfYmd: asOf,
    });

    expect(nodes.find((n) => n.subjectId === "pending-ledger")).toBe(undefined);
    expect(nodes.find((n) => n.nodeId === "venture:vn_nodate")?.bucketId).toBe("upcoming");
    expect(nodes.find((n) => n.nodeId === "subscription:sub_nodate")?.bucketId).toBe("upcoming");

    const emptyBuckets = bucketTimelineNodes([], asOf);
    expect(emptyBuckets).toEqual([]);

    const mixedPendingNodes = buildTimelineNodes({
      pendingQueue: {
        count: 2,
        amount_minor: null,
        cleared: false,
        items: [],
      },
      asOfYmd: asOf,
    });
    const pendingNode = mixedPendingNodes.find((n) => n.subjectId === "pending-ledger");
    expect(pendingNode?.amountMinor).toBe(null);
    expect(pendingNode?.statusLabel).toBe("2 笔待确认");
  });

  test("keeps achieved goals with open tasks visible and handles undated/malformed dates cleanly", () => {
    const nodes = buildTimelineNodes({
      goals: [
        makeGoal({
          goal_id: "g_ach_open",
          name: "已达成但有未完待办",
          status: "achieved",
          target_date: "2026-11-10",
          funds_needed_by: "2026-11-10",
        }),
        makeGoal({
          goal_id: "g_undated",
          name: "无期限目标",
          status: "active",
          target_date: "",
          funds_needed_by: "",
        }),
        makeGoal({
          goal_id: "g_bad_cal",
          name: "非法日期目标",
          status: "active",
          target_date: "2026-02-29",
          funds_needed_by: "2026-02-29",
        }),
        makeGoal({
          goal_id: "g_bad_str",
          name: "乱码日期目标",
          status: "active",
          target_date: "not-a-date",
          funds_needed_by: "   ",
        }),
      ],
      ventures: [
        makeVenture({ venture_id: "vn_past_active", started_on: "2025-01-01", status: "active" }),
      ],
      pendingQueue: { count: 0, amount_minor: 0, cleared: true, items: [] },
      tasks: [
        makeTask({
          task_id: "tsk_ach_open",
          subject_kind: "goal",
          subject_id: "g_ach_open",
          title: "办理结清证明",
          due_date: null,
          done: false,
        }),
      ],
      asOfYmd: asOf,
    });

    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    // Achieved goal with open task must NOT be buried in archive
    expect(byId.get("goal:g_ach_open")?.bucketId !== "archive").toBe(true);
    expect(byId.get("goal:g_undated")?.bucketId).toBe("upcoming");
    expect(byId.get("goal:g_bad_str")?.date).toBe(null);
    expect(byId.get("goal:g_bad_str")?.bucketId).toBe("upcoming");
    expect(byId.get("venture:vn_past_active")?.bucketId).toBe("upcoming");
    // Invalid calendar date 2026-02-29 should normalize to null and bucket into upcoming, not overdue
    expect(byId.get("goal:g_bad_cal")?.date).toBe(null);
    expect(byId.get("goal:g_bad_cal")?.bucketId).toBe("upcoming");

    // Calling bucketTimelineNodes directly with empty-string date must NOT misclassify into overdue
    const directGrouped = bucketTimelineNodes(
      [
        {
          nodeId: "goal:raw_empty",
          module: "goal",
          subjectId: "raw_empty",
          title: "空日期直传",
          subtitle: "",
          date: "",
          bucketId: "upcoming",
          statusTone: "info",
          statusLabel: "进行中",
          amountMinor: null,
          secondaryAmountMinor: null,
          progressPct: null,
          navigateRoute: "goals",
          tasks: [],
          taskStats: { total: 0, done: 0, open: 0, starred: 0, overdue: 0, highPriorityOpen: 0, completionPct: 0 },
        },
      ],
      asOf,
    );
    expect(directGrouped.map((g) => g.id)).toEqual(["upcoming"]);
  });

  test("navigateToPlanningTimeline stores timeline tab and updates hash safely", () => {
    const store = new Map<string, string>();
    const prevSession = globalThis.sessionStorage;
    const prevLocation = globalThis.location;
    (globalThis as Record<string, unknown>).sessionStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    };
    const fakeLoc = { hash: "#/ventures" };
    (globalThis as Record<string, unknown>).location = fakeLoc;

    try {
      navigateToPlanningTimeline();
      expect(store.get(GOALS_TAB_STORAGE_KEY)).toBe("timeline");
      expect(fakeLoc.hash === "/goals" || fakeLoc.hash === "#/goals").toBe(true);
    } finally {
      (globalThis as Record<string, unknown>).sessionStorage = prevSession;
      (globalThis as Record<string, unknown>).location = prevLocation;
    }
  });
});
