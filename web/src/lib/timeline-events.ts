import type {
  BudgetItem,
  BudgetStatusReport,
  Goal,
  PendingQueue,
  PlanningTask,
  SubscriptionSnapshot,
} from "@/mygo";

export interface VentureRecord {
  venture_id: string;
  name: string;
  status: string;
  started_on?: string | null;
  ended_on?: string | null;
  revenue_target_minor?: number | null;
  [key: string]: unknown;
}
import { addDays } from "@/lib/format";
import { computeTaskStats, type TaskStats } from "@/lib/timeline-tasks";

export const GOALS_TAB_STORAGE_KEY = "yunshu.goalsTab";
export const EVENT_OPEN_GOALS_TIMELINE = "yunshu:open-goals-timeline";

export function navigateToPlanningTimeline(): void {
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.setItem(GOALS_TAB_STORAGE_KEY, "timeline");
    }
  } catch {
    // Ignore storage errors
  }
  try {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(EVENT_OPEN_GOALS_TIMELINE));
    }
  } catch {
    // Ignore event dispatch errors in headless environments
  }
  if (typeof location !== "undefined") {
    location.hash = "/goals";
  }
}

export type TimelineModuleKind = "goal" | "venture" | "subscription" | "budget" | "standalone";
export type TimelineBucketId = "overdue" | "today_week" | "month" | "upcoming" | "archive";
export type TimelineStatusTone = "positive" | "warning" | "negative" | "info" | "neutral";
export type TimelineNavigateRoute = "goals" | "investments" | "subs" | "categories" | "ledger";

export interface TimelineNode {
  nodeId: string;
  module: TimelineModuleKind;
  subjectId: string;
  title: string;
  subtitle: string;
  date: string | null;
  bucketId: TimelineBucketId;
  statusTone: TimelineStatusTone;
  statusLabel: string;
  amountMinor: number | null;
  secondaryAmountMinor: number | null;
  progressPct: number | null;
  navigateRoute: TimelineNavigateRoute;
  tasks: PlanningTask[];
  taskStats: TaskStats;
  isCompleted?: boolean;
  isAlert?: boolean;
}

export interface TimelineBucketGroup {
  id: TimelineBucketId;
  label: string;
  nodes: TimelineNode[];
}

export const TIMELINE_BUCKET_ORDER: readonly TimelineBucketId[] = [
  "overdue",
  "today_week",
  "month",
  "upcoming",
  "archive",
];

export const TIMELINE_BUCKET_META: Record<TimelineBucketId, { label: string; shortLabel: string }> = {
  overdue: { label: "已逾期 · 优先处理", shortLabel: "已逾期" },
  today_week: { label: "今日 · 本周推进", shortLabel: "今日·本周" },
  month: { label: "本月待达", shortLabel: "本月" },
  upcoming: { label: "未来规划", shortLabel: "未来规划" },
  archive: { label: "已完成 · 归档", shortLabel: "已完成" },
};

export const TIMELINE_MODULE_ORDER: readonly TimelineModuleKind[] = [
  "goal",
  "venture",
  "subscription",
  "budget",
  "standalone",
];

export const TIMELINE_MODULE_META: Record<TimelineModuleKind, { label: string }> = {
  goal: { label: "目标" },
  venture: { label: "事业" },
  subscription: { label: "订阅" },
  budget: { label: "预算与待办" },
  standalone: { label: "里程碑" },
};

export interface BuildTimelineNodesInput {
  goals?: readonly Goal[];
  ventures?: readonly VentureRecord[];
  subscriptions?: readonly SubscriptionSnapshot[];
  budgets?: readonly BudgetItem[];
  budgetStatus?: BudgetStatusReport | null;
  pendingQueue?: PendingQueue | null;
  tasks?: readonly PlanningTask[];
  asOfYmd: string;
}

function toSafeMinor(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function clampPct(pct: number | null | undefined): number | null {
  if (typeof pct !== "number" || !Number.isFinite(pct)) return null;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

function normalizeYmd(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return `${match[1]}-${match[2]}-${match[3]}`;
}

export function endOfMonthYmd(ymd: string): string {
  const safe = normalizeYmd(ymd) ?? "2026-01-01";
  const y = Number(safe.slice(0, 4));
  const m = Number(safe.slice(5, 7)); // 1-12
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
}

function groupTasksBySubject(tasks: readonly PlanningTask[]): Map<string, PlanningTask[]> {
  const map = new Map<string, PlanningTask[]>();
  for (const task of tasks) {
    if (task.status === "archived") continue;
    const kind = task.subject_kind || "standalone";
    const subjectId = kind === "standalone" ? task.subject_id || task.task_id : task.subject_id || "";
    const key = `${kind}:${subjectId}`;
    const list = map.get(key) ?? [];
    list.push(task);
    map.set(key, list);
  }
  return map;
}

function resolveBucketId(node: TimelineNode, asOfYmd: string): TimelineBucketId {
  const safeAsOf = normalizeYmd(asOfYmd) ?? "2026-01-01";
  const nodeDate = normalizeYmd(node.date);
  const weekEnd = addDays(safeAsOf, 7);
  const monthEnd = endOfMonthYmd(safeAsOf);
  const terminal = Boolean(node.isCompleted);

  if (terminal && node.taskStats.open === 0) {
    return "archive";
  }

  const hasOverdueTask = node.taskStats.overdue > 0;
  const dateOverdue =
    nodeDate != null &&
    nodeDate < safeAsOf &&
    !terminal &&
    (Boolean(node.isAlert) ||
      node.module === "goal" ||
      node.module === "subscription" ||
      node.module === "standalone");

  if (hasOverdueTask || dateOverdue) {
    return "overdue";
  }

  const hasWeekTask = node.tasks.some((t) => {
    if (t.status === "archived" || t.done) return false;
    const due = normalizeYmd(t.due_date);
    return due != null && due >= safeAsOf && due <= weekEnd;
  });
  const dateInWeek = nodeDate != null && nodeDate >= safeAsOf && nodeDate <= weekEnd;
  if (dateInWeek || hasWeekTask) {
    return "today_week";
  }

  if (nodeDate != null && nodeDate > weekEnd && nodeDate <= monthEnd) {
    return "month";
  }

  return "upcoming";
}

function billingPeriodLabel(period: string): string {
  switch (period) {
    case "weekly":
      return "周付";
    case "monthly":
      return "月付";
    case "quarterly":
      return "季付";
    case "yearly":
    case "annual":
      return "年付";
    default:
      return period || "周期扣费";
  }
}

export function buildTimelineNodes(input: BuildTimelineNodesInput): TimelineNode[] {
  const safeAsOf = normalizeYmd(input.asOfYmd) ?? "2026-01-01";
  const tasksByKey = groupTasksBySubject(input.tasks ?? []);
  const nodes: TimelineNode[] = [];

  // 1. Goals
  for (const g of input.goals ?? []) {
    const key = `goal:${g.goal_id}`;
    const nodeTasks = tasksByKey.get(key) ?? [];
    const taskStats = computeTaskStats(nodeTasks, safeAsOf);
    const status = g.status ?? "active";
    const isCompleted = status === "achieved" || status === "converted" || status === "cancelled";
    const date = normalizeYmd(g.funds_needed_by) ?? normalizeYmd(g.target_date);
    const tier = g.feasibility?.tier ?? "";

    let statusTone: TimelineStatusTone = "info";
    let statusLabel = "进行中";
    let isAlert = false;

    if (status === "achieved" || status === "converted") {
      statusTone = "positive";
      statusLabel = "已达成";
    } else if (status === "cancelled") {
      statusTone = "neutral";
      statusLabel = "已取消";
    } else if (tier === "easy") {
      statusTone = "positive";
      statusLabel = "轻松达成";
    } else if (tier === "adjust") {
      statusTone = "warning";
      statusLabel = "需调整";
    } else if (tier === "unreal") {
      statusTone = "negative";
      statusLabel = "有缺口";
      isAlert = true;
    }

    const amountMinor = toSafeMinor(g.target_amount_minor) ?? toSafeMinor(g.progress?.need_minor);
    const secondaryAmountMinor = toSafeMinor(g.progress?.saved_minor);
    const progressPct = clampPct(g.progress?.pct != null ? g.progress.pct * 100 : null);

    const draft: TimelineNode = {
      nodeId: key,
      module: "goal",
      subjectId: g.goal_id,
      title: g.name,
      subtitle: g.lead_reason ? `目标 · ${g.lead_reason}` : `储蓄目标 · 优先级 P${g.priority_rank}`,
      date,
      bucketId: "upcoming",
      statusTone,
      statusLabel,
      amountMinor,
      secondaryAmountMinor,
      progressPct,
      navigateRoute: "goals",
      tasks: nodeTasks,
      taskStats,
      isCompleted,
      isAlert,
    };
    draft.bucketId = resolveBucketId(draft, safeAsOf);
    nodes.push(draft);
  }

  // 2. Ventures
  for (const v of input.ventures ?? []) {
    const key = `venture:${v.venture_id}`;
    const nodeTasks = tasksByKey.get(key) ?? [];
    const taskStats = computeTaskStats(nodeTasks, safeAsOf);
    const isCompleted = v.status === "ended";
    const startedOn = normalizeYmd(v.started_on);
    const endedOn = normalizeYmd(v.ended_on);
    // Active ongoing ventures don't become overdue just because started_on < asOfYmd.
    const date = isCompleted ? endedOn : startedOn && startedOn > safeAsOf ? startedOn : null;

    let statusTone: TimelineStatusTone = "info";
    let statusLabel = "进行中";
    if (v.status === "ended") {
      statusTone = "neutral";
      statusLabel = "已结束";
    } else if (v.status === "paused") {
      statusTone = "warning";
      statusLabel = "已暂停";
    }

    const draft: TimelineNode = {
      nodeId: key,
      module: "venture",
      subjectId: v.venture_id,
      title: v.name,
      subtitle: startedOn ? `事业项目 · 始于 ${startedOn}` : "事业项目",
      date,
      bucketId: "upcoming",
      statusTone,
      statusLabel,
      amountMinor: toSafeMinor(v.revenue_target_minor),
      secondaryAmountMinor: null,
      progressPct: null,
      navigateRoute: "investments",
      tasks: nodeTasks,
      taskStats,
      isCompleted,
    };
    draft.bucketId = resolveBucketId(draft, safeAsOf);
    nodes.push(draft);
  }

  // 3. Subscriptions
  for (const s of input.subscriptions ?? []) {
    const key = `subscription:${s.subscription_id}`;
    const nodeTasks = tasksByKey.get(key) ?? [];
    const taskStats = computeTaskStats(nodeTasks, safeAsOf);
    const isCompleted = s.lifecycle_status === "ended";
    const date = normalizeYmd(s.next_renewal_at);
    const isAlert = s.lifecycle_status === "cancelled_pending_end" || s.lifecycle_status === "suspected_stopped";

    let statusTone: TimelineStatusTone = "positive";
    let statusLabel = "正常续费";
    if (s.lifecycle_status === "ended") {
      statusTone = "neutral";
      statusLabel = "已结束";
    } else if (s.lifecycle_status === "cancelled_pending_end") {
      statusTone = "warning";
      statusLabel = "待到期取消";
    } else if (s.lifecycle_status === "suspected_stopped") {
      statusTone = "warning";
      statusLabel = "疑似停用";
    } else if (s.lifecycle_status === "trial") {
      statusTone = "info";
      statusLabel = "试用中";
    }

    const draft: TimelineNode = {
      nodeId: key,
      module: "subscription",
      subjectId: s.subscription_id,
      title: s.plan_name ? `${s.merchant_name} · ${s.plan_name}` : s.merchant_name,
      subtitle: `${billingPeriodLabel(s.billing_period)}订阅${date ? ` · 下次扣费 ${date}` : ""}`,
      date,
      bucketId: "upcoming",
      statusTone,
      statusLabel,
      amountMinor: toSafeMinor(s.price_minor),
      secondaryAmountMinor: null,
      progressPct: null,
      navigateRoute: "subs",
      tasks: nodeTasks,
      taskStats,
      isCompleted,
      isAlert,
    };
    draft.bucketId = resolveBucketId(draft, safeAsOf);
    nodes.push(draft);
  }

  // 4. Budgets (monthly checkpoints `budget:<YYYY-MM>`)
  const activeBudgets = (input.budgets ?? []).filter((b) => b.enabled && /^\d{4}-\d{2}$/.test(b.month));
  const budgetsByMonth = new Map<string, BudgetItem[]>();
  for (const b of activeBudgets) {
    const list = budgetsByMonth.get(b.month) ?? [];
    list.push(b);
    budgetsByMonth.set(b.month, list);
  }
  if (input.budgetStatus && /^\d{4}-\d{2}$/.test(input.budgetStatus.month)) {
    const statusMonth = input.budgetStatus.month;
    if (!budgetsByMonth.has(statusMonth) && (input.budgetStatus.overall || input.budgetStatus.categories.length > 0)) {
      budgetsByMonth.set(statusMonth, []);
    }
  }

  const currentYm = safeAsOf.slice(0, 7);
  for (const [month, items] of budgetsByMonth.entries()) {
    const subjectId = `budget:${month}`;
    const key = `budget:${subjectId}`;
    const nodeTasks = tasksByKey.get(key) ?? [];
    const taskStats = computeTaskStats(nodeTasks, safeAsOf);
    const matchingStatus = input.budgetStatus?.month === month ? input.budgetStatus : null;

    let limitMinor: number | null = null;
    let spentMinor: number | null = null;
    let progressPct: number | null = null;
    let exceededCount = 0;
    let warningCount = 0;

    if (matchingStatus) {
      const overall = matchingStatus.overall;
      const cats = matchingStatus.categories ?? [];
      if (overall) {
        limitMinor = toSafeMinor(overall.limit_minor);
        spentMinor = toSafeMinor(overall.spent_minor);
        progressPct = clampPct(overall.usage_bp / 100);
      } else if (cats.length > 0) {
        const sumLimit = cats.reduce((acc, c) => acc + c.limit_minor, 0);
        const sumSpent = cats.reduce((acc, c) => acc + c.spent_minor, 0);
        limitMinor = toSafeMinor(sumLimit);
        spentMinor = toSafeMinor(sumSpent);
        progressPct = sumLimit > 0 ? clampPct((sumSpent / sumLimit) * 100) : 0;
      }
      exceededCount = matchingStatus.exceeded_count;
      warningCount = matchingStatus.warning_count;
    } else {
      const overallItem = items.find((i) => i.scope === "overall");
      const totalLimit = overallItem
        ? overallItem.limit_minor
        : items.reduce((acc, i) => acc + i.limit_minor, 0);
      limitMinor = toSafeMinor(totalLimit);
    }

    const monthEndDate = endOfMonthYmd(`${month}-01`);
    const isPastMonth = month < currentYm;
    const isAlert = exceededCount > 0 || (progressPct != null && progressPct >= 100);
    const isWarning = warningCount > 0 || (progressPct != null && progressPct >= 80);

    let statusTone: TimelineStatusTone = "positive";
    let statusLabel = "节奏平稳";
    if (isAlert) {
      statusTone = "negative";
      statusLabel = exceededCount > 0 ? `${exceededCount} 项超支` : "预算超支";
    } else if (isWarning) {
      statusTone = "warning";
      statusLabel = warningCount > 0 ? `${warningCount} 项预警` : "接近上限";
    } else if (isPastMonth) {
      statusTone = "neutral";
      statusLabel = "月度已结束";
    }

    const draft: TimelineNode = {
      nodeId: key,
      module: "budget",
      subjectId,
      title: `${month} 月度预算检查点`,
      subtitle:
        exceededCount > 0 || warningCount > 0
          ? `超支 ${exceededCount} 项 · 预警 ${warningCount} 项`
          : `共 ${Math.max(items.length, matchingStatus?.categories.length ?? 0)} 项启用预算`,
      date: monthEndDate,
      bucketId: "month",
      statusTone,
      statusLabel,
      amountMinor: limitMinor,
      secondaryAmountMinor: spentMinor,
      progressPct,
      navigateRoute: "categories",
      tasks: nodeTasks,
      taskStats,
      isCompleted: isPastMonth && !isAlert,
      isAlert,
    };
    draft.bucketId = resolveBucketId(draft, safeAsOf);
    nodes.push(draft);
  }

  // 5. Pending Ledger Triage (under canonical module = "budget", subjectId = "pending-ledger")
  if (input.pendingQueue && input.pendingQueue.count > 0) {
    const subjectId = "pending-ledger";
    const key = `budget:${subjectId}`;
    const nodeTasks = tasksByKey.get(key) ?? [];
    const taskStats = computeTaskStats(nodeTasks, safeAsOf);
    const draft: TimelineNode = {
      nodeId: key,
      module: "budget",
      subjectId,
      title: "待确认流水核对",
      subtitle: `${input.pendingQueue.count} 笔账目等待确认与归类`,
      date: safeAsOf,
      bucketId: "today_week",
      statusTone: "warning",
      statusLabel: `${input.pendingQueue.count} 笔待确认`,
      amountMinor: toSafeMinor(input.pendingQueue.amount_minor),
      secondaryAmountMinor: null,
      progressPct: null,
      navigateRoute: "ledger",
      tasks: nodeTasks,
      taskStats,
      isCompleted: false,
      isAlert: true,
    };
    draft.bucketId = resolveBucketId(draft, safeAsOf);
    nodes.push(draft);
  }

  // 6. Standalone Milestones (grouped from standalone tasks)
  for (const [key, groupTasks] of tasksByKey.entries()) {
    if (!key.startsWith("standalone:")) continue;
    const subjectId = key.slice("standalone:".length);
    const ordered = groupTasks.slice().sort((a, b) => a.sort_order - b.sort_order);
    const primary = ordered[0];
    if (!primary) continue;
    const taskStats = computeTaskStats(ordered, safeAsOf);
    const earliestOpenDue =
      ordered
        .filter((t) => !t.done && t.due_date != null)
        .map((t) => t.due_date!)
        .sort()[0] ?? normalizeYmd(primary.due_date);

    const allDone = taskStats.total > 0 && taskStats.open === 0;
    const draft: TimelineNode = {
      nodeId: key,
      module: "standalone",
      subjectId,
      title: primary.title,
      subtitle: primary.notes ? primary.notes : "自定义规划里程碑",
      date: earliestOpenDue,
      bucketId: "upcoming",
      statusTone: allDone ? "positive" : taskStats.overdue > 0 ? "negative" : "info",
      statusLabel: allDone ? "已完成" : taskStats.overdue > 0 ? "有逾期项" : "推进中",
      amountMinor: toSafeMinor(primary.target_amount_minor),
      secondaryAmountMinor: null,
      progressPct: taskStats.total > 0 ? taskStats.completionPct : null,
      navigateRoute: "goals",
      tasks: ordered,
      taskStats,
      isCompleted: allDone,
      isAlert: taskStats.overdue > 0,
    };
    draft.bucketId = resolveBucketId(draft, safeAsOf);
    nodes.push(draft);
  }

  return nodes;
}

const MODULE_SORT_RANK: Record<TimelineModuleKind, number> = {
  budget: 0,
  goal: 1,
  subscription: 2,
  venture: 3,
  standalone: 4,
};

export function bucketTimelineNodes(
  nodes: readonly TimelineNode[],
  asOfYmd: string,
): TimelineBucketGroup[] {
  const safeAsOf = normalizeYmd(asOfYmd) ?? "2026-01-01";
  const buckets = new Map<TimelineBucketId, TimelineNode[]>();
  for (const id of TIMELINE_BUCKET_ORDER) {
    buckets.set(id, []);
  }

  for (const node of nodes) {
    const normalizedDate = normalizeYmd(node.date);
    const bucketId = resolveBucketId(node, safeAsOf);
    const normalized: TimelineNode =
      node.bucketId === bucketId && node.date === normalizedDate
        ? node
        : { ...node, date: normalizedDate, bucketId };
    buckets.get(bucketId)?.push(normalized);
  }

  for (const id of TIMELINE_BUCKET_ORDER) {
    buckets.get(id)?.sort((a, b) => {
      if (a.date !== b.date) {
        if (!a.date) return 1;
        if (!b.date) return -1;
        return a.date < b.date ? -1 : 1;
      }
      const modDiff = MODULE_SORT_RANK[a.module] - MODULE_SORT_RANK[b.module];
      if (modDiff !== 0) return modDiff;
      return a.title.localeCompare(b.title, "zh-CN");
    });
  }

  return TIMELINE_BUCKET_ORDER.map((id) => ({
    id,
    label: TIMELINE_BUCKET_META[id].label,
    nodes: buckets.get(id) ?? [],
  })).filter((group) => group.nodes.length > 0);
}
