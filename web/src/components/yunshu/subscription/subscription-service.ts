import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  Subscriptions,
  type SubscriptionSnapshot,
  type SubscriptionWriteRequest,
  type SubscriptionWriteResult,
} from "@/mygo";

export type SubBillingPeriod =
  | "weekly"
  | "monthly"
  | "quarterly"
  | "half_yearly"
  | "yearly"
  | "irregular"
  | "unknown";

export type SubLifecycleStatus =
  | "trial"
  | "active"
  | "cancelled_pending_end"
  | "suspected_stopped"
  | "ended";

export const BILLING_PERIOD_OPTIONS: readonly { value: SubBillingPeriod; label: string }[] = [
  { value: "monthly", label: "每月" },
  { value: "yearly", label: "每年" },
  { value: "quarterly", label: "每季" },
  { value: "half_yearly", label: "每半年" },
  { value: "weekly", label: "每周" },
  { value: "irregular", label: "不规律" },
  { value: "unknown", label: "周期未知" },
] as const;

export const BILLING_PERIOD_LABEL: Record<string, string> = Object.fromEntries(
  BILLING_PERIOD_OPTIONS.map((o) => [o.value, o.label]),
);

export const SUB_LIFECYCLE_LABEL: Record<string, string> = {
  trial: "试用中",
  active: "生效中",
  cancelled_pending_end: "待到期退订",
  suspected_stopped: "已暂停 / 疑似停扣",
  ended: "已退订结束",
};

export function billingPeriodLabel(period: string): string {
  return BILLING_PERIOD_LABEL[period] ?? period;
}

export function subscriptionLifecycleLabel(status: string): string {
  return SUB_LIFECYCLE_LABEL[status] ?? status;
}

// ---------------------------------------------------------------------------
// 浏览器预览模式会话态镜像（仅在 isPreview() 启用；MyGo 真桌面直连 Subscriptions.*）
// ---------------------------------------------------------------------------

export interface SubscriptionWriteContext {
  dataset: string | undefined;
  currentSnapshot?: SubscriptionSnapshot;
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

export async function listSubscriptions(_dataset: string | undefined): Promise<SubscriptionSnapshot[]> {
  const res = await Subscriptions.listSubscriptions({ lifecycle_status: "all", limit: 200 });
  return res.items ?? [];
}

export async function createSubscription(
  req: SubscriptionWriteRequest,
  _ctx: SubscriptionWriteContext,
): Promise<SubscriptionWriteResult> {
  const res = await Subscriptions.createSubscription(req);
  emitChange();
  return res;
}

export async function updateSubscription(
  subscriptionId: string,
  req: SubscriptionWriteRequest,
  _ctx: SubscriptionWriteContext,
): Promise<SubscriptionWriteResult> {
  const res = await Subscriptions.updateSubscription(subscriptionId, req);
  emitChange();
  return res;
}

export async function pauseSubscription(
  subscriptionId: string,
  req: SubscriptionWriteRequest,
  _ctx: SubscriptionWriteContext,
): Promise<SubscriptionWriteResult> {
  const res = await Subscriptions.pauseSubscription(subscriptionId, req);
  emitChange();
  return res;
}

export async function cancelSubscription(
  subscriptionId: string,
  req: SubscriptionWriteRequest,
  _ctx: SubscriptionWriteContext,
): Promise<SubscriptionWriteResult> {
  const res = await Subscriptions.cancelSubscription(subscriptionId, req);
  emitChange();
  return res;
}

export function useSubscriptionSnapshots(dataset: string | undefined, workspaceVersion = 0) {
  const localVersion = useSyncExternalStore(subscribe, getVersion, getVersion);
  const [items, setItems] = useState<SubscriptionSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);

  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    listSubscriptions(dataset).then(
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
