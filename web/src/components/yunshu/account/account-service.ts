import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  Accounts,
  type AccountSnapshot,
  type AccountWriteRequest,
  type AccountWriteResult,
} from "@/mygo";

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

export async function listAccounts(_dataset: string | undefined): Promise<AccountSnapshot[]> {
  const res = await Accounts.listAccounts({ status: "all", limit: 200 });
  return res.items ?? [];
}

export async function createAccount(
  req: AccountWriteRequest,
  _dataset: string | undefined,
): Promise<AccountWriteResult> {
  const res = await Accounts.createAccount(req);
  emitChange();
  return res;
}

export async function updateAccount(
  accountId: string,
  req: AccountWriteRequest,
  _dataset: string | undefined,
): Promise<AccountWriteResult> {
  const res = await Accounts.updateAccount(accountId, req);
  emitChange();
  return res;
}

export async function disableAccount(
  accountId: string,
  req: AccountWriteRequest,
  _dataset: string | undefined,
): Promise<AccountWriteResult> {
  const res = await Accounts.disableAccount(accountId, req);
  emitChange();
  return res;
}

export function useAccounts(dataset: string | undefined, workspaceVersion = 0) {
  const localVersion = useSyncExternalStore(subscribe, getVersion, getVersion);
  const [items, setItems] = useState<AccountSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [tick, setTick] = useState(0);

  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    let alive = true;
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
