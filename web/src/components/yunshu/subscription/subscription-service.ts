import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  Subscriptions,
  type SubscriptionSnapshot,
  type SubscriptionWriteRequest,
  type SubscriptionWriteResult,
} from "@/mygo";
import { isPreview } from "@/lib/mygo-preview";
import {
  extractDateOnly,
  isValidCurrencyCode,
  isValidYmd,
  simplePreviewHash,
} from "@/components/yunshu/shared/form-utils";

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

type DatasetKey = "demo" | "real";

interface PreviewSubBucket {
  created: SubscriptionSnapshot[];
  overrides: Record<string, SubscriptionSnapshot>;
  idempotency: Record<string, { fingerprint: string; result: SubscriptionWriteResult }>;
  auditSeq: number;
  lastEventHash: string;
}

function emptyBucket(): PreviewSubBucket {
  return {
    created: [],
    overrides: {},
    idempotency: {},
    auditSeq: 0,
    lastEventHash: "",
  };
}

const previewBuckets: Record<DatasetKey, PreviewSubBucket> = {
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
  bucket: PreviewSubBucket,
  action: string,
  before: SubscriptionSnapshot | null,
  after: SubscriptionSnapshot,
  nowIso: string,
): SubscriptionWriteResult {
  bucket.auditSeq += 1;
  const seq = bucket.auditSeq;
  const auditId = `aud_sub_${seq.toString().padStart(4, "0")}`;
  const changeId = `chg_sub_${seq.toString().padStart(4, "0")}`;
  const beforeHash = before ? simplePreviewHash(JSON.stringify(before)) : "";
  const afterHash = simplePreviewHash(JSON.stringify(after));
  const prevEventHash = bucket.lastEventHash;
  const eventHash = simplePreviewHash(`${auditId}|${prevEventHash}|${action}|${beforeHash}|${afterHash}|${nowIso}`);
  bucket.lastEventHash = eventHash;

  return {
    subscription_id: after.subscription_id,
    lifecycle_status: after.lifecycle_status,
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
    subscription: after,
  };
}

export interface SubscriptionWriteContext {
  dataset: string | undefined;
  currentSnapshot?: SubscriptionSnapshot;
}

export async function listSubscriptions(dataset: string | undefined): Promise<SubscriptionSnapshot[]> {
  if (!isPreview()) {
    const res = await Subscriptions.listSubscriptions({ lifecycle_status: "all", limit: 200 });
    return res.items ?? [];
  }
  const bucket = previewBuckets[toDatasetKey(dataset)];
  const byId = new Map<string, SubscriptionSnapshot>();
  for (const item of bucket.created) {
    byId.set(item.subscription_id, bucket.overrides[item.subscription_id] ?? item);
  }
  for (const [id, ov] of Object.entries(bucket.overrides)) {
    if (!byId.has(id)) byId.set(id, ov);
  }
  return [...byId.values()].map((s) => ({ ...s }));
}

export async function createSubscription(
  req: SubscriptionWriteRequest,
  ctx: SubscriptionWriteContext,
): Promise<SubscriptionWriteResult> {
  if (!isPreview()) {
    const res = await Subscriptions.createSubscription(req);
    emitChange();
    return res;
  }
  const bucket = previewBuckets[toDatasetKey(ctx.dataset)];
  const key = (req.idempotency_key || "").trim();
  if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");

  const merchant = (req.merchant_name ?? "").trim();
  if (!merchant) throw new Error("YUNSHU_INVALID_ARGUMENT: 商户名称 merchant_name 必填");
  if (req.price_minor != null && req.price_minor < 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 订阅金额不能为负数（未知请留空）");
  }
  const currency = (req.currency ?? "CNY").trim().toUpperCase();
  if (!isValidCurrencyCode(currency)) {
    throw new Error(`YUNSHU_INVALID_ARGUMENT: 币种格式无效: ${currency}`);
  }
  const period = (req.billing_period ?? "unknown").trim().toLowerCase();
  if (!BILLING_PERIOD_OPTIONS.some((o) => o.value === period)) {
    throw new Error(`YUNSHU_INVALID_ARGUMENT: 不支持的计费周期: ${period}`);
  }
  const lifecycle = (req.lifecycle_status ?? "active").trim().toLowerCase();
  if (lifecycle !== "active" && lifecycle !== "trial") {
    throw new Error(`YUNSHU_INVALID_ARGUMENT: 新增订阅初始状态仅允许 trial 或 active`);
  }
  const renewalDate = extractDateOnly(req.next_renewal_at);
  if (req.next_renewal_at && !isValidYmd(renewalDate)) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 扣费日格式须为 YYYY-MM-DD");
  }

  const fp = simplePreviewHash(JSON.stringify({ op: "create", req: { ...req, idempotency_key: "" } }));
  const hit = bucket.idempotency[`create:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已绑定不同请求");
    }
    return { ...hit.result, idempotent_replay: true };
  }

  const nowIso = new Date().toISOString();
  const snap: SubscriptionSnapshot = {
    subscription_id: `sub_ui_${Date.now().toString(36)}_${(bucket.auditSeq + 1).toString(36)}`,
    account_id: req.account_id?.trim() || null,
    source_id: req.source_id?.trim() || "src_manual_subscriptions",
    merchant_name: merchant,
    plan_name: req.plan_name?.trim() || null,
    price_minor: req.price_minor ?? null,
    currency,
    billing_period: period,
    next_renewal_at: renewalDate || null,
    lifecycle_status: lifecycle,
    revision: 1,
    updated_at: nowIso,
  };
  bucket.created = [snap, ...bucket.created];
  const res = nextPreviewResult(bucket, "subscription.create", null, snap, nowIso);
  bucket.idempotency[`create:${key}`] = { fingerprint: fp, result: res };
  emitChange();
  return res;
}

export async function updateSubscription(
  subscriptionId: string,
  req: SubscriptionWriteRequest,
  ctx: SubscriptionWriteContext,
): Promise<SubscriptionWriteResult> {
  if (!isPreview()) {
    const res = await Subscriptions.updateSubscription(subscriptionId, req);
    emitChange();
    return res;
  }
  const bucket = previewBuckets[toDatasetKey(ctx.dataset)];
  const key = (req.idempotency_key || "").trim();
  if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");
  if (!req.expected_revision || req.expected_revision <= 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 编辑订阅必须提供正整数 expected_revision");
  }

  const fp = simplePreviewHash(JSON.stringify({ op: "edit", subscriptionId, req: { ...req, idempotency_key: "" } }));
  const hit = bucket.idempotency[`edit:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已绑定不同请求");
    }
    return { ...hit.result, idempotent_replay: true };
  }

  const before =
    bucket.overrides[subscriptionId] ??
    bucket.created.find((s) => s.subscription_id === subscriptionId) ??
    ctx.currentSnapshot;
  if (!before) throw new Error(`YUNSHU_NOT_FOUND: 找不到订阅 ${subscriptionId}`);
  if (before.revision !== req.expected_revision) {
    throw new Error(`YUNSHU_REVISION_CONFLICT: 版本冲突：期望 revision=${req.expected_revision}，当前 revision=${before.revision}`);
  }
  if (before.lifecycle_status === "ended") {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 已退订结束的订阅不可编辑");
  }

  const nowIso = new Date().toISOString();
  const after: SubscriptionSnapshot = {
    ...before,
    merchant_name: req.merchant_name?.trim() || before.merchant_name,
    plan_name: req.clear_plan_name ? null : req.plan_name !== undefined ? (req.plan_name.trim() || null) : before.plan_name,
    price_minor: req.clear_price_minor ? null : req.price_minor !== undefined ? req.price_minor : before.price_minor,
    currency: req.currency?.trim().toUpperCase() || before.currency,
    billing_period: req.billing_period?.trim().toLowerCase() || before.billing_period,
    next_renewal_at: req.clear_next_renewal_at
      ? null
      : req.next_renewal_at !== undefined
        ? (extractDateOnly(req.next_renewal_at) || null)
        : before.next_renewal_at,
    account_id: req.clear_account_id ? null : req.account_id !== undefined ? (req.account_id.trim() || null) : before.account_id,
    lifecycle_status: req.lifecycle_status?.trim().toLowerCase() || before.lifecycle_status,
    revision: before.revision + 1,
    updated_at: nowIso,
  };
  bucket.overrides[subscriptionId] = after;
  const res = nextPreviewResult(bucket, "subscription.edit", before, after, nowIso);
  bucket.idempotency[`edit:${key}`] = { fingerprint: fp, result: res };
  emitChange();
  return res;
}

export async function pauseSubscription(
  subscriptionId: string,
  req: SubscriptionWriteRequest,
  ctx: SubscriptionWriteContext,
): Promise<SubscriptionWriteResult> {
  if (!isPreview()) {
    const res = await Subscriptions.pauseSubscription(subscriptionId, req);
    emitChange();
    return res;
  }
  const bucket = previewBuckets[toDatasetKey(ctx.dataset)];
  const key = (req.idempotency_key || "").trim();
  if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");
  if (!req.expected_revision || req.expected_revision <= 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 暂停订阅必须提供正整数 expected_revision");
  }

  const fp = simplePreviewHash(JSON.stringify({ op: "pause", subscriptionId, req: { ...req, idempotency_key: "" } }));
  const hit = bucket.idempotency[`pause:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已绑定不同请求");
    }
    return { ...hit.result, idempotent_replay: true };
  }

  const before =
    bucket.overrides[subscriptionId] ??
    bucket.created.find((s) => s.subscription_id === subscriptionId) ??
    ctx.currentSnapshot;
  if (!before) throw new Error(`YUNSHU_NOT_FOUND: 找不到订阅 ${subscriptionId}`);
  if (before.revision !== req.expected_revision) {
    throw new Error(`YUNSHU_REVISION_CONFLICT: 版本冲突：期望 revision=${req.expected_revision}，当前 revision=${before.revision}`);
  }
  if (before.lifecycle_status === "suspected_stopped") {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 订阅已处于暂停状态");
  }
  if (before.lifecycle_status !== "active" && before.lifecycle_status !== "trial") {
    throw new Error(`YUNSHU_INVALID_ARGUMENT: 当前状态 ${before.lifecycle_status} 不可暂停`);
  }

  const nowIso = new Date().toISOString();
  const after: SubscriptionSnapshot = {
    ...before,
    lifecycle_status: "suspected_stopped",
    next_renewal_at: null,
    revision: before.revision + 1,
    updated_at: nowIso,
  };
  bucket.overrides[subscriptionId] = after;
  const res = nextPreviewResult(bucket, "subscription.pause", before, after, nowIso);
  bucket.idempotency[`pause:${key}`] = { fingerprint: fp, result: res };
  emitChange();
  return res;
}

export async function cancelSubscription(
  subscriptionId: string,
  req: SubscriptionWriteRequest,
  ctx: SubscriptionWriteContext,
): Promise<SubscriptionWriteResult> {
  if (!isPreview()) {
    const res = await Subscriptions.cancelSubscription(subscriptionId, req);
    emitChange();
    return res;
  }
  const bucket = previewBuckets[toDatasetKey(ctx.dataset)];
  const key = (req.idempotency_key || "").trim();
  if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");
  if (!req.expected_revision || req.expected_revision <= 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 退订必须提供正整数 expected_revision");
  }

  const fp = simplePreviewHash(JSON.stringify({ op: "cancel", subscriptionId, req: { ...req, idempotency_key: "" } }));
  const hit = bucket.idempotency[`cancel:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已绑定不同请求");
    }
    return { ...hit.result, idempotent_replay: true };
  }

  const before =
    bucket.overrides[subscriptionId] ??
    bucket.created.find((s) => s.subscription_id === subscriptionId) ??
    ctx.currentSnapshot;
  if (!before) throw new Error(`YUNSHU_NOT_FOUND: 找不到订阅 ${subscriptionId}`);
  if (before.revision !== req.expected_revision) {
    throw new Error(`YUNSHU_REVISION_CONFLICT: 版本冲突：期望 revision=${req.expected_revision}，当前 revision=${before.revision}`);
  }
  if (before.lifecycle_status === "ended") {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 订阅已退订结束");
  }

  const targetStatus = req.pending_end || req.lifecycle_status === "cancelled_pending_end"
    ? "cancelled_pending_end"
    : "ended";
  const nowIso = new Date().toISOString();
  const after: SubscriptionSnapshot = {
    ...before,
    lifecycle_status: targetStatus,
    next_renewal_at: targetStatus === "ended" ? null : before.next_renewal_at,
    revision: before.revision + 1,
    updated_at: nowIso,
  };
  bucket.overrides[subscriptionId] = after;
  const res = nextPreviewResult(bucket, "subscription.cancel", before, after, nowIso);
  bucket.idempotency[`cancel:${key}`] = { fingerprint: fp, result: res };
  emitChange();
  return res;
}

export function useSubscriptionSnapshots(dataset: string | undefined, workspaceVersion = 0) {
  const localVersion = useSyncExternalStore(subscribe, getVersion, getVersion);
  const [items, setItems] = useState<SubscriptionSnapshot[]>([]);
  const [loading, setLoading] = useState(!isPreview());
  const [tick, setTick] = useState(0);

  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let alive = true;
    if (isPreview()) {
      const bucket = previewBuckets[toDatasetKey(dataset)];
      const byId = new Map<string, SubscriptionSnapshot>();
      for (const item of bucket.created) {
        byId.set(item.subscription_id, bucket.overrides[item.subscription_id] ?? item);
      }
      for (const [id, ov] of Object.entries(bucket.overrides)) {
        if (!byId.has(id)) byId.set(id, ov);
      }
      setItems([...byId.values()]);
      setLoading(false);
      return;
    }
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
