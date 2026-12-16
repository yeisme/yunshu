import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  Goals,
  type GoalSnapshot,
  type GoalWriteRequest,
  type GoalWriteResult,
} from "@/mygo";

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

export interface GoalWriteContext {
  dataset: string | undefined;
  currentSnapshot?: GoalSnapshot;
  allSnapshots?: GoalSnapshot[];
}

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

export async function listGoals(_dataset: string | undefined): Promise<GoalSnapshot[]> {
  const res = await Goals.listGoals({ status: "all", limit: 200 });
  return res.items ?? [];
}

export async function createGoal(
  req: GoalWriteRequest,
  _ctx: GoalWriteContext,
): Promise<GoalWriteResult> {
  const res = await Goals.createGoal(req);
  emitChange();
  return res;
}

export async function updateGoal(
  goalId: string,
  req: GoalWriteRequest,
  _ctx: GoalWriteContext,
): Promise<GoalWriteResult> {
  const res = await Goals.updateGoal(goalId, req);
  emitChange();
  return res;
}

export async function archiveGoal(
  goalId: string,
  req: GoalWriteRequest,
  _ctx: GoalWriteContext,
): Promise<GoalWriteResult> {
  const res = await Goals.archiveGoal(goalId, req);
  emitChange();
  return res;
}

export function useGoalSnapshots(dataset: string | undefined, workspaceVersion = 0) {
  const localVersion = useSyncExternalStore(subscribe, getVersion, getVersion);
  const [items, setItems] = useState<GoalSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [tick, setTick] = useState(0);

  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    listGoals(dataset).then(
      (rows) => {
        if (!alive) return;
        setItems(rows);
        setLoading(false);
      },
      (err: unknown) => {
        if (!alive) return;
        setItems([]);
        setError(err instanceof Error ? err : new Error(String(err)));
        setLoading(false);
      },
    );
    return () => {
      alive = false;
    };
  }, [dataset, workspaceVersion, localVersion, tick]);

  return { items, loading, error, reload };
}
