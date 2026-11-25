import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  Goals,
  type GoalSnapshot,
  type GoalWriteRequest,
  type GoalWriteResult,
} from "@/mygo";
import { isPreview } from "@/lib/mygo-preview";
import {
  isValidCurrencyCode,
  isValidYmd,
  simplePreviewHash,
} from "@/components/yunshu/shared/form-utils";

export type GoalStatusValue =
  | "draft"
  | "active"
  | "paused"
  | "achieved"
  | "converted"
  | "overdue"
  | "cancelled";

export type GoalArchiveStatus = "cancelled" | "achieved" | "converted";

export const GOAL_STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  active: "进行中",
  paused: "已暂停",
  overdue: "已逾期",
  achieved: "已达成",
  converted: "已转资产",
  cancelled: "已归档取消",
};

export const GOAL_ARCHIVE_OPTIONS: readonly { value: GoalArchiveStatus; label: string; hint: string }[] = [
  { value: "cancelled", label: "取消并归档", hint: "停止储蓄计划，释放优先级槽位" },
  { value: "achieved", label: "标记已达成", hint: "资金已到位，归档保留达成记录" },
  { value: "converted", label: "已转为资产", hint: "已完成购置并转入资产负债表" },
] as const;

export function goalStatusLabel(status: string): string {
  return GOAL_STATUS_LABEL[status] ?? status;
}

export function isGoalArchivedStatus(status: string): boolean {
  return status === "cancelled" || status === "achieved" || status === "converted";
}

// ---------------------------------------------------------------------------
// 浏览器预览模式会话态镜像（仅在 isPreview() 启用；MyGo 真桌面直连 Goals.*）
// ---------------------------------------------------------------------------

type DatasetKey = "demo" | "real";

interface PreviewGoalBucket {
  created: GoalSnapshot[];
  overrides: Record<string, GoalSnapshot>;
  idempotency: Record<string, { fingerprint: string; result: GoalWriteResult }>;
  auditSeq: number;
  lastEventHash: string;
}

function emptyBucket(): PreviewGoalBucket {
  return {
    created: [],
    overrides: {},
    idempotency: {},
    auditSeq: 0,
    lastEventHash: "",
  };
}

const previewBuckets: Record<DatasetKey, PreviewGoalBucket> = {
  demo: emptyBucket(),
  real: emptyBucket(),
};

let storeVersion = 0;
const listeners = new Set<() => void>();

function emitChange() {
  storeVersion += 1;
  for (const fn of listeners) fn();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getVersion() {
  return storeVersion;
}

function toDatasetKey(dataset: string | undefined): DatasetKey {
  return dataset === "real" ? "real" : "demo";
}

function nextPreviewResult(
  bucket: PreviewGoalBucket,
  action: string,
  before: GoalSnapshot | null,
  after: GoalSnapshot,
  nowIso: string,
): GoalWriteResult {
  bucket.auditSeq += 1;
  const seq = bucket.auditSeq;
  const auditId = `aud_goal_${seq.toString().padStart(4, "0")}`;
  const changeId = `chg_goal_${seq.toString().padStart(4, "0")}`;
  const beforeHash = before ? simplePreviewHash(JSON.stringify(before)) : "";
  const afterHash = simplePreviewHash(JSON.stringify(after));
  const prevEventHash = bucket.lastEventHash;
  const eventHash = simplePreviewHash(`${auditId}|${prevEventHash}|${action}|${beforeHash}|${afterHash}|${nowIso}`);
  bucket.lastEventHash = eventHash;

  return {
    goal_id: after.goal_id,
    status: after.status,
    revision: after.revision,
    audit_id: auditId,
    before_hash: beforeHash || undefined,
    after_hash: afterHash,
    prev_event_hash: prevEventHash || undefined,
    event_hash: eventHash,
    change_id: changeId,
    change_seq: seq,
    occurred_at: nowIso,
    idempotent_replay: false,
    goal: after,
  };
}

export interface GoalWriteContext {
  dataset: string | undefined;
  currentSnapshot?: GoalSnapshot;
  allSnapshots?: GoalSnapshot[];
}

export async function listGoals(dataset: string | undefined): Promise<GoalSnapshot[]> {
  if (!isPreview()) {
    const res = await Goals.listGoals({ status: "all", limit: 200 });
    return res.items ?? [];
  }
  const bucket = previewBuckets[toDatasetKey(dataset)];
  const byId = new Map<string, GoalSnapshot>();
  for (const item of bucket.created) {
    byId.set(item.goal_id, bucket.overrides[item.goal_id] ?? item);
  }
  for (const [id, ov] of Object.entries(bucket.overrides)) {
    if (!byId.has(id)) byId.set(id, ov);
  }
  return [...byId.values()].map((g) => ({ ...g }));
}

function activePriorityTaken(
  all: GoalSnapshot[],
  rank: number,
  status: string,
  excludeGoalId: string,
): GoalSnapshot | undefined {
  if (status !== "active" && status !== "overdue") return undefined;
  return all.find(
    (g) =>
      g.goal_id !== excludeGoalId &&
      (g.status === "active" || g.status === "overdue") &&
      g.priority_rank === rank,
  );
}

export async function createGoal(
  req: GoalWriteRequest,
  ctx: GoalWriteContext,
): Promise<GoalWriteResult> {
  if (!isPreview()) {
    const res = await Goals.createGoal(req);
    emitChange();
    return res;
  }
  const bucket = previewBuckets[toDatasetKey(ctx.dataset)];
  const key = (req.idempotency_key || "").trim();
  if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");

  const name = (req.name ?? "").trim();
  if (!name) throw new Error("YUNSHU_INVALID_ARGUMENT: 目标名称 name 必填");
  const targetDate = (req.target_date ?? "").trim();
  if (!targetDate || !isValidYmd(targetDate)) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: target_date 必填（YYYY-MM-DD）");
  }
  const fundsNeededBy = (req.funds_needed_by ?? "").trim() || targetDate;
  if (!isValidYmd(fundsNeededBy)) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: funds_needed_by 格式须为 YYYY-MM-DD");
  }
  const fundsReason = req.funds_needed_reason?.trim() || null;
  if (fundsNeededBy > targetDate && !fundsReason) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 资金到位日晚于目标死线时必须填写说明");
  }
  if (req.target_amount_minor != null && req.target_amount_minor < 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 目标金额不能为负数（未知请留空）");
  }
  const currency = (req.currency ?? "CNY").trim().toUpperCase();
  if (!isValidCurrencyCode(currency)) {
    throw new Error(`YUNSHU_INVALID_ARGUMENT: 币种格式无效: ${currency}`);
  }
  const status = (req.status ?? "active").trim().toLowerCase();
  if (!["draft", "active", "paused"].includes(status)) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 新增目标初始状态仅允许 draft|active|paused");
  }

  const fp = simplePreviewHash(JSON.stringify({ op: "create", req: { ...req, idempotency_key: "" } }));
  const hit = bucket.idempotency[`create:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已绑定不同请求");
    }
    return { ...hit.result, idempotent_replay: true };
  }

  const pool = [...(ctx.allSnapshots ?? []), ...bucket.created.map((g) => bucket.overrides[g.goal_id] ?? g)];
  const maxRank = pool
    .filter((g) => g.status === "active" || g.status === "overdue")
    .reduce((m, g) => Math.max(m, g.priority_rank), 0);
  const rank = req.priority_rank != null ? req.priority_rank : maxRank + 1;
  if (rank < 0) throw new Error("YUNSHU_INVALID_ARGUMENT: priority_rank 不能为负数");
  const conflict = activePriorityTaken(pool, rank, status, "");
  if (conflict) {
    throw new Error(`YUNSHU_DUPLICATE: 优先级 #${rank} 已被进行中目标「${conflict.name}」占用`);
  }

  const nowIso = new Date().toISOString();
  const snap: GoalSnapshot = {
    goal_id: `goal_ui_${Date.now().toString(36)}_${(bucket.auditSeq + 1).toString(36)}`,
    name,
    currency,
    target_date: targetDate,
    funds_needed_by: fundsNeededBy,
    funds_needed_reason: fundsReason,
    target_amount_minor: req.target_amount_minor ?? null,
    priority_rank: rank,
    status,
    source_id: req.source_id?.trim() || null,
    revision: 1,
    updated_at: nowIso,
  };
  bucket.created = [snap, ...bucket.created];
  const res = nextPreviewResult(bucket, "goal.create", null, snap, nowIso);
  bucket.idempotency[`create:${key}`] = { fingerprint: fp, result: res };
  emitChange();
  return res;
}

export async function updateGoal(
  goalId: string,
  req: GoalWriteRequest,
  ctx: GoalWriteContext,
): Promise<GoalWriteResult> {
  if (!isPreview()) {
    const res = await Goals.updateGoal(goalId, req);
    emitChange();
    return res;
  }
  const bucket = previewBuckets[toDatasetKey(ctx.dataset)];
  const key = (req.idempotency_key || "").trim();
  if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");
  if (!req.expected_revision || req.expected_revision <= 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 编辑目标必须提供正整数 expected_revision");
  }

  const fp = simplePreviewHash(JSON.stringify({ op: "edit", goalId, req: { ...req, idempotency_key: "" } }));
  const hit = bucket.idempotency[`edit:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已绑定不同请求");
    }
    return { ...hit.result, idempotent_replay: true };
  }

  const before =
    bucket.overrides[goalId] ??
    bucket.created.find((g) => g.goal_id === goalId) ??
    ctx.currentSnapshot;
  if (!before) throw new Error(`YUNSHU_NOT_FOUND: 找不到目标 ${goalId}`);
  if (before.revision !== req.expected_revision) {
    throw new Error(`YUNSHU_REVISION_CONFLICT: 版本冲突：期望 revision=${req.expected_revision}，当前 revision=${before.revision}`);
  }
  if (before.status === "cancelled") {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 已归档取消的目标不可编辑");
  }

  const nextTargetDate = req.target_date?.trim() || before.target_date;
  const nextFundsBy = req.funds_needed_by?.trim() || before.funds_needed_by;
  const nextFundsReason = req.clear_funds_needed_reason
    ? null
    : req.funds_needed_reason !== undefined
      ? (req.funds_needed_reason.trim() || null)
      : before.funds_needed_reason;
  if (nextFundsBy > nextTargetDate && !nextFundsReason) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 资金到位日晚于目标死线时必须填写说明");
  }
  const nextRank = req.priority_rank != null ? req.priority_rank : before.priority_rank;
  const nextStatus = req.status?.trim().toLowerCase() || before.status;
  const pool = [...(ctx.allSnapshots ?? []), ...bucket.created.map((g) => bucket.overrides[g.goal_id] ?? g)];
  const conflict = activePriorityTaken(pool, nextRank, nextStatus, goalId);
  if (conflict) {
    throw new Error(`YUNSHU_DUPLICATE: 优先级 #${nextRank} 已被进行中目标「${conflict.name}」占用`);
  }

  const nowIso = new Date().toISOString();
  const after: GoalSnapshot = {
    ...before,
    name: req.name?.trim() || before.name,
    currency: req.currency?.trim().toUpperCase() || before.currency,
    target_date: nextTargetDate,
    funds_needed_by: nextFundsBy,
    funds_needed_reason: nextFundsReason,
    target_amount_minor: req.clear_target_amount
      ? null
      : req.target_amount_minor !== undefined
        ? req.target_amount_minor
        : before.target_amount_minor,
    priority_rank: nextRank,
    status: nextStatus,
    revision: before.revision + 1,
    updated_at: nowIso,
  };
  bucket.overrides[goalId] = after;
  const res = nextPreviewResult(bucket, "goal.edit", before, after, nowIso);
  bucket.idempotency[`edit:${key}`] = { fingerprint: fp, result: res };
  emitChange();
  return res;
}

export async function archiveGoal(
  goalId: string,
  req: GoalWriteRequest,
  ctx: GoalWriteContext,
): Promise<GoalWriteResult> {
  if (!isPreview()) {
    const res = await Goals.archiveGoal(goalId, req);
    emitChange();
    return res;
  }
  const bucket = previewBuckets[toDatasetKey(ctx.dataset)];
  const key = (req.idempotency_key || "").trim();
  if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");
  if (!req.expected_revision || req.expected_revision <= 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 归档目标必须提供正整数 expected_revision");
  }

  const fp = simplePreviewHash(JSON.stringify({ op: "archive", goalId, req: { ...req, idempotency_key: "" } }));
  const hit = bucket.idempotency[`archive:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已绑定不同请求");
    }
    return { ...hit.result, idempotent_replay: true };
  }

  const before =
    bucket.overrides[goalId] ??
    bucket.created.find((g) => g.goal_id === goalId) ??
    ctx.currentSnapshot;
  if (!before) throw new Error(`YUNSHU_NOT_FOUND: 找不到目标 ${goalId}`);
  if (before.revision !== req.expected_revision) {
    throw new Error(`YUNSHU_REVISION_CONFLICT: 版本冲突：期望 revision=${req.expected_revision}，当前 revision=${before.revision}`);
  }
  const targetStatus = (req.status ?? "cancelled").trim().toLowerCase();
  if (!["cancelled", "achieved", "converted"].includes(targetStatus)) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 目标归档状态仅允许 cancelled|achieved|converted");
  }
  if (before.status === targetStatus || before.status === "cancelled") {
    throw new Error(`YUNSHU_INVALID_ARGUMENT: 目标当前已处于归档状态 ${before.status}`);
  }

  const nowIso = new Date().toISOString();
  const after: GoalSnapshot = {
    ...before,
    status: targetStatus,
    revision: before.revision + 1,
    updated_at: nowIso,
  };
  bucket.overrides[goalId] = after;
  const res = nextPreviewResult(bucket, "goal.archive", before, after, nowIso);
  bucket.idempotency[`archive:${key}`] = { fingerprint: fp, result: res };
  emitChange();
  return res;
}

export function useGoalSnapshots(dataset: string | undefined, workspaceVersion = 0) {
  const localVersion = useSyncExternalStore(subscribe, getVersion, getVersion);
  const [items, setItems] = useState<GoalSnapshot[]>([]);
  const [loading, setLoading] = useState(!isPreview());
  const [tick, setTick] = useState(0);

  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let alive = true;
    if (isPreview()) {
      const bucket = previewBuckets[toDatasetKey(dataset)];
      const byId = new Map<string, GoalSnapshot>();
      for (const item of bucket.created) {
        byId.set(item.goal_id, bucket.overrides[item.goal_id] ?? item);
      }
      for (const [id, ov] of Object.entries(bucket.overrides)) {
        if (!byId.has(id)) byId.set(id, ov);
      }
      setItems([...byId.values()]);
      setLoading(false);
      return;
    }
    setLoading(true);
    listGoals(dataset).then(
      (rows) => {
        if (!alive) return;
        setItems(rows);
        setLoading(false);
      },
      () => {
        if (!alive) return;
        setItems([]);
        setLoading(false);
      },
    );
    return () => {
      alive = false;
    };
  }, [dataset, workspaceVersion, localVersion, tick]);

  return { items, loading, reload };
}
