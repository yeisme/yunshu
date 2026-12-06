import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  Accounts,
  type AccountSnapshot,
  type AccountWriteRequest,
  type AccountWriteResult,
} from "@/mygo";
import { isPreview } from "@/lib/mygo-preview";
import {
  isValidCurrencyCode,
  isValidYmd,
  simplePreviewHash,
  todayInShanghai,
} from "@/components/yunshu/shared/form-utils";

export type AccountTypeValue =
  | "bank"
  | "card"
  | "wallet"
  | "cash"
  | "service"
  | "investment"
  | "other";

export const ACCOUNT_TYPE_OPTIONS: readonly { value: AccountTypeValue; label: string }[] = [
  { value: "bank", label: "银行储蓄" },
  { value: "card", label: "信用卡" },
  { value: "wallet", label: "电子钱包" },
  { value: "cash", label: "现金" },
  { value: "service", label: "服务与云账户" },
  { value: "investment", label: "投资账户" },
  { value: "other", label: "其他账户" },
] as const;

export const ACCOUNT_TYPE_LABEL: Record<string, string> = Object.fromEntries(
  ACCOUNT_TYPE_OPTIONS.map((o) => [o.value, o.label]),
);

export const ACCOUNT_STATUS_LABEL: Record<string, string> = {
  active: "启用中",
  archived: "已停用",
};

export function accountTypeLabel(accountType: string): string {
  return ACCOUNT_TYPE_LABEL[accountType] ?? accountType;
}

// ---------------------------------------------------------------------------
// 浏览器预览模式会话态镜像（严格仅在 isPreview() 时启用；桌面 MyGo 直连 Accounts.*）
// ---------------------------------------------------------------------------

type DatasetKey = "demo" | "real";

interface PreviewAccountBucket {
  items: AccountSnapshot[];
  idempotency: Record<string, { fingerprint: string; result: AccountWriteResult }>;
  auditSeq: number;
  lastEventHash: string;
}

const DEMO_SEED_ACCOUNTS: AccountSnapshot[] = [
  {
    account_id: "acct_cmb_debit",
    name: "招商银行储蓄卡",
    account_type: "bank",
    institution: "招商银行",
    card_network: "unionpay",
    currency: "CNY",
    last4: "6218",
    status: "active",
    source_id: "src_cmb",
    opened_on: "2022-03-10",
    closed_on: null,
    revision: 1,
    updated_at: "2026-11-01T09:00:00+08:00",
  },
  {
    account_id: "acct_cmb_card",
    name: "招商银行信用卡",
    account_type: "card",
    institution: "招商银行",
    card_network: "visa",
    currency: "CNY",
    last4: "4091",
    status: "active",
    source_id: "src_cmb",
    opened_on: "2023-05-15",
    closed_on: null,
    revision: 1,
    updated_at: "2026-11-01T09:00:00+08:00",
  },
  {
    account_id: "acct_alipay",
    name: "支付宝",
    account_type: "wallet",
    institution: "蚂蚁集团",
    card_network: null,
    currency: "CNY",
    last4: null,
    status: "active",
    source_id: "src_alipay",
    opened_on: "2020-01-01",
    closed_on: null,
    revision: 1,
    updated_at: "2026-11-01T09:00:00+08:00",
  },
  {
    account_id: "acct_wechat",
    name: "微信支付",
    account_type: "wallet",
    institution: "财付通",
    card_network: null,
    currency: "CNY",
    last4: null,
    status: "active",
    source_id: "src_wechat",
    opened_on: "2020-01-01",
    closed_on: null,
    revision: 1,
    updated_at: "2026-11-01T09:00:00+08:00",
  },
  {
    account_id: "acct_cloud",
    name: "腾讯云账户",
    account_type: "service",
    institution: "腾讯云",
    card_network: null,
    currency: "CNY",
    last4: null,
    status: "active",
    source_id: null,
    opened_on: "2025-06-01",
    closed_on: null,
    revision: 1,
    updated_at: "2026-11-01T09:00:00+08:00",
  },
  {
    account_id: "acct_manual_cny",
    name: "手工记账账户 (CNY)",
    account_type: "cash",
    institution: null,
    card_network: null,
    currency: "CNY",
    last4: null,
    status: "active",
    source_id: null,
    opened_on: "2026-01-01",
    closed_on: null,
    revision: 1,
    updated_at: "2026-11-01T09:00:00+08:00",
  },
];

function createSeedBucket(seed: AccountSnapshot[]): PreviewAccountBucket {
  return {
    items: seed.map((item) => ({ ...item })),
    idempotency: {},
    auditSeq: 0,
    lastEventHash: "",
  };
}

const previewBuckets: Record<DatasetKey, PreviewAccountBucket> = {
  demo: createSeedBucket(DEMO_SEED_ACCOUNTS),
  real: createSeedBucket(DEMO_SEED_ACCOUNTS.slice(0, 2)),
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
  bucket: PreviewAccountBucket,
  action: string,
  before: AccountSnapshot | null,
  after: AccountSnapshot,
  nowIso: string,
): AccountWriteResult {
  bucket.auditSeq += 1;
  const seq = bucket.auditSeq;
  const auditId = `aud_acct_${seq.toString().padStart(4, "0")}`;
  const changeId = `chg_acct_${seq.toString().padStart(4, "0")}`;
  const beforeHash = before ? simplePreviewHash(JSON.stringify(before)) : "";
  const afterHash = simplePreviewHash(JSON.stringify(after));
  const prevEventHash = bucket.lastEventHash;
  const eventHash = simplePreviewHash(`${auditId}|${prevEventHash}|${action}|${beforeHash}|${afterHash}|${nowIso}`);
  bucket.lastEventHash = eventHash;

  return {
    account_id: after.account_id,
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
    account: after,
  };
}

export function previewAccountId(name: string, dataset: string): string | undefined {
  return previewBuckets[toDatasetKey(dataset)].items.find((account) => account.name === name)?.account_id;
}

export async function listAccounts(dataset: string | undefined): Promise<AccountSnapshot[]> {
  if (!isPreview()) {
    const res = await Accounts.listAccounts({ status: "all", limit: 200 });
    return res.items ?? [];
  }
  const bucket = previewBuckets[toDatasetKey(dataset)];
  return bucket.items.map((x) => ({ ...x }));
}

export async function createAccount(
  req: AccountWriteRequest,
  dataset: string | undefined,
): Promise<AccountWriteResult> {
  if (!isPreview()) {
    const res = await Accounts.createAccount(req);
    emitChange();
    return res;
  }
  const bucket = previewBuckets[toDatasetKey(dataset)];
  const key = (req.idempotency_key || "").trim();
  if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");

  const name = (req.name ?? "").trim();
  if (!name || Array.from(name).length > 120) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 账户名称长度必须在 1 到 120 个字符之间");
  }
  const accountType = (req.account_type ?? "").trim().toLowerCase();
  if (!ACCOUNT_TYPE_OPTIONS.some((o) => o.value === accountType)) {
    throw new Error(`YUNSHU_INVALID_ARGUMENT: 不支持的账户类型 account_type: ${req.account_type ?? ""}`);
  }
  const currency = (req.currency ?? "CNY").trim().toUpperCase();
  if (!isValidCurrencyCode(currency)) {
    throw new Error(`YUNSHU_INVALID_ARGUMENT: 币种格式无效: ${currency}`);
  }
  const last4 = req.last4?.trim() || null;
  if (last4 != null && !/^\d{4}$/.test(last4)) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 卡号尾号必须为 4 位数字");
  }
  const openedOn = req.opened_on?.trim() || null;
  if (openedOn && !isValidYmd(openedOn)) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 开户日期格式须为 YYYY-MM-DD");
  }

  const fp = simplePreviewHash(JSON.stringify({ op: "create", req: { ...req, idempotency_key: "" } }));
  const hit = bucket.idempotency[`create:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已绑定不同请求");
    }
    return { ...hit.result, idempotent_replay: true };
  }

  if (bucket.items.some((a) => a.name === name)) {
    throw new Error(`YUNSHU_DUPLICATE: 账户名称已存在: ${name}`);
  }

  const nowIso = new Date().toISOString();
  const snap: AccountSnapshot = {
    account_id: `acct_ui_${Date.now().toString(36)}_${(bucket.auditSeq + 1).toString(36)}`,
    name,
    account_type: accountType,
    institution: req.institution?.trim() || null,
    card_network: req.card_network?.trim() || null,
    currency,
    last4,
    status: "active",
    source_id: req.source_id?.trim() || null,
    opened_on: openedOn,
    closed_on: null,
    revision: 1,
    updated_at: nowIso,
  };
  bucket.items = [snap, ...bucket.items];
  const res = nextPreviewResult(bucket, "account.create", null, snap, nowIso);
  bucket.idempotency[`create:${key}`] = { fingerprint: fp, result: res };
  emitChange();
  return res;
}

export async function updateAccount(
  accountId: string,
  req: AccountWriteRequest,
  dataset: string | undefined,
): Promise<AccountWriteResult> {
  if (!isPreview()) {
    const res = await Accounts.updateAccount(accountId, req);
    emitChange();
    return res;
  }
  const bucket = previewBuckets[toDatasetKey(dataset)];
  const key = (req.idempotency_key || "").trim();
  if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");
  if (!req.expected_revision || req.expected_revision <= 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 编辑账户必须提供正整数 expected_revision");
  }

  const fp = simplePreviewHash(JSON.stringify({ op: "edit", accountId, req: { ...req, idempotency_key: "" } }));
  const hit = bucket.idempotency[`edit:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已绑定不同请求");
    }
    return { ...hit.result, idempotent_replay: true };
  }

  const idx = bucket.items.findIndex((a) => a.account_id === accountId);
  const before = idx >= 0 ? bucket.items[idx] : undefined;
  if (!before) throw new Error(`YUNSHU_NOT_FOUND: 找不到账户 ${accountId}`);
  if (before.revision !== req.expected_revision) {
    throw new Error(`YUNSHU_REVISION_CONFLICT: 版本冲突：期望 revision=${req.expected_revision}，当前 revision=${before.revision}`);
  }
  if (before.status === "archived") {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 已停用的账户不可编辑");
  }

  const nextName = req.name?.trim() || before.name;
  if (bucket.items.some((a) => a.account_id !== accountId && a.name === nextName)) {
    throw new Error(`YUNSHU_DUPLICATE: 账户名称已存在: ${nextName}`);
  }
  const nextLast4 = req.clear_last4 ? null : req.last4 !== undefined ? (req.last4.trim() || null) : before.last4;
  if (nextLast4 != null && !/^\d{4}$/.test(nextLast4)) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 卡号尾号必须为 4 位数字");
  }
  const nextOpened = req.clear_opened_on ? null : req.opened_on !== undefined ? (req.opened_on.trim() || null) : before.opened_on;
  const nextClosed = req.clear_closed_on ? null : req.closed_on !== undefined ? (req.closed_on.trim() || null) : before.closed_on;
  if (nextOpened && nextClosed && nextClosed < nextOpened) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 停用日期不能早于开户日期");
  }

  const nextCardNetwork = req.clear_card_network
    ? null
    : req.card_network !== undefined
      ? req.card_network.trim() || null
      : before.card_network;

  const nowIso = new Date().toISOString();
  const after: AccountSnapshot = {
    ...before,
    name: nextName,
    account_type: req.account_type?.trim() || before.account_type,
    institution: req.clear_institution ? null : req.institution !== undefined ? (req.institution.trim() || null) : before.institution,
    card_network: nextCardNetwork,
    currency: req.currency?.trim().toUpperCase() || before.currency,
    last4: nextLast4,
    opened_on: nextOpened,
    closed_on: nextClosed,
    revision: before.revision + 1,
    updated_at: nowIso,
  };
  const nextItems = [...bucket.items];
  nextItems[idx] = after;
  bucket.items = nextItems;

  const res = nextPreviewResult(bucket, "account.edit", before, after, nowIso);
  bucket.idempotency[`edit:${key}`] = { fingerprint: fp, result: res };
  emitChange();
  return res;
}

export async function disableAccount(
  accountId: string,
  req: AccountWriteRequest,
  dataset: string | undefined,
): Promise<AccountWriteResult> {
  if (!isPreview()) {
    const res = await Accounts.disableAccount(accountId, req);
    emitChange();
    return res;
  }
  const bucket = previewBuckets[toDatasetKey(dataset)];
  const key = (req.idempotency_key || "").trim();
  if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");
  if (!req.expected_revision || req.expected_revision <= 0) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 停用账户必须提供正整数 expected_revision");
  }

  const fp = simplePreviewHash(JSON.stringify({ op: "disable", accountId, req: { ...req, idempotency_key: "" } }));
  const hit = bucket.idempotency[`disable:${key}`];
  if (hit) {
    if (hit.fingerprint !== fp) {
      throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已绑定不同请求");
    }
    return { ...hit.result, idempotent_replay: true };
  }

  const idx = bucket.items.findIndex((a) => a.account_id === accountId);
  const before = idx >= 0 ? bucket.items[idx] : undefined;
  if (!before) throw new Error(`YUNSHU_NOT_FOUND: 找不到账户 ${accountId}`);
  if (before.revision !== req.expected_revision) {
    throw new Error(`YUNSHU_REVISION_CONFLICT: 版本冲突：期望 revision=${req.expected_revision}，当前 revision=${before.revision}`);
  }
  if (before.status === "archived") {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 账户已处于停用状态");
  }

  const closedOn = req.closed_on?.trim() || before.closed_on || todayInShanghai();
  if (before.opened_on && closedOn < before.opened_on) {
    throw new Error("YUNSHU_INVALID_ARGUMENT: 停用日期不能早于开户日期");
  }

  const nowIso = new Date().toISOString();
  const after: AccountSnapshot = {
    ...before,
    status: "archived",
    closed_on: closedOn,
    revision: before.revision + 1,
    updated_at: nowIso,
  };
  const nextItems = [...bucket.items];
  nextItems[idx] = after;
  bucket.items = nextItems;

  const res = nextPreviewResult(bucket, "account.disable", before, after, nowIso);
  bucket.idempotency[`disable:${key}`] = { fingerprint: fp, result: res };
  emitChange();
  return res;
}

export function useAccounts(dataset: string | undefined, workspaceVersion = 0) {
  const localVersion = useSyncExternalStore(subscribe, getVersion, getVersion);
  const [items, setItems] = useState<AccountSnapshot[]>(() =>
    isPreview() ? previewBuckets[toDatasetKey(dataset)].items.map((x) => ({ ...x })) : [],
  );
  const [loading, setLoading] = useState(!isPreview());
  const [error, setError] = useState<Error | null>(null);
  const [tick, setTick] = useState(0);

  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let alive = true;
    if (isPreview()) {
      setItems(previewBuckets[toDatasetKey(dataset)].items.map((x) => ({ ...x })));
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    listAccounts(dataset).then(
      (rows) => {
        if (!alive) return;
        setItems(rows);
        setLoading(false);
      },
      (err: unknown) => {
        if (!alive) return;
        setError(err instanceof Error ? err : new Error(String(err)));
        setLoading(false);
      },
    );
    return () => {
      alive = false;
    };
  }, [dataset, workspaceVersion, localVersion, tick]);

  const activeAccounts = items.filter((a) => a.status === "active");
  return { items, activeAccounts, loading, error, reload };
}
