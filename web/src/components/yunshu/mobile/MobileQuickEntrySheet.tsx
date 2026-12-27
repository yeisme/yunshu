import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, X } from "@/lib/ink-icons";
import { Accounts, FX } from "@/mygo";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import {
  categoryCompatibleWithDirection,
  useCategories,
} from "@/lib/categories";
import {
  ENTRY_CURRENCY_OPTIONS,
  formatCurrencyAmount,
  formatMinorDecimal,
  parseMinorAmount,
} from "@/lib/fx";
import {
  discardItem,
  submitCapture,
  useOfflineQueueSummary,
} from "@/lib/offline-queue";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import {
  readQuickEntryAccounts,
  readQuickEntryPrefs,
  writeQuickEntryAccounts,
  writeQuickEntryPrefs,
  type CachedQuickAccount,
  type QuickEntryPrefs,
} from "@/lib/quick-entry-prefs";
import {
  SYSTEM_CATEGORIES,
  type EntryDirection,
} from "@/components/yunshu/entry/entry-service";
import { cn } from "@/lib/utils";

export interface MobileQuickEntryPrefill {
  direction?: EntryDirection;
  categoryId?: string;
  amountStr?: string;
  amountMinor?: number;
  merchant?: string;
  note?: string;
  accountId?: string;
  currency?: string;
  confirmOnSave?: boolean;
  date?: string;
  /** 从离线队列「编辑后重试」打开时携带，新记录提交/入队成功后移除原失败记录。 */
  replaceQueueItemId?: string;
}

type Account = CachedQuickAccount;
type Direction = "expense" | "income" | "refund";

const DIRECTIONS: readonly { value: Direction; label: string }[] = [
  { value: "expense", label: "支出" },
  { value: "income", label: "收入" },
  { value: "refund", label: "退款" },
];

function makeIdempotencyKey(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `mqe_${crypto.randomUUID().replace(/-/g, "")}`;
  }
  return `mqe_${Date.now().toString(36)}_${Math.random().toString(16).slice(2)}`;
}

function clickedAtShanghai(): string {
  const now = new Date();
  const local = now.toLocaleString("sv-SE", {
    timeZone: "Asia/Shanghai",
    hour12: false,
  });
  return `${local.replace(" ", "T")}+08:00`;
}

function moveRadio<T extends string>(
  values: readonly T[],
  current: T,
  key: string,
): T | null {
  const index = values.indexOf(current);
  if (index < 0) return null;
  if (key === "ArrowRight" || key === "ArrowDown")
    return values[(index + 1) % values.length] ?? null;
  if (key === "ArrowLeft" || key === "ArrowUp")
    return values[(index - 1 + values.length) % values.length] ?? null;
  return null;
}

export function shouldForceUnconfirmed(
  currency: string,
  hasUsableRate = false,
): boolean {
  return currency.toUpperCase() !== "CNY" && !hasUsableRate;
}

export function resolveQuickQueueHint(online: boolean, queued: number): string {
  return !online || queued > 0
    ? `离线 · 已暂存 ${queued} 笔，联网后自动回传`
    : "在线 · 新记录会立即提交";
}

export function formatQuickSuccessAmount(
  minor: number,
  currency: string,
  masked: boolean,
): string {
  return masked
    ? `${currency.toUpperCase() === "CNY" ? "¥" : currency.toUpperCase()}${PRIVACY_MASK_TEXT}`
    : formatCurrencyAmount(minor, currency, { symbol: true });
}

export function MobileQuickEntrySheet({
  open,
  onOpenChange,
  onClosed,
  prefill,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClosed?: () => void;
  prefill?: MobileQuickEntryPrefill | null;
  onCreated?: (entryId: string) => void;
}) {
  const { masked } = usePrivacy();
  const queue = useOfflineQueueSummary();
  const [prefs, setPrefs] = useState<QuickEntryPrefs>(() =>
    readQuickEntryPrefs(),
  );
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [direction, setDirection] = useState<Direction>("expense");
  const [accountId, setAccountId] = useState("");
  const [currency, setCurrency] = useState("CNY");
  const [categoryId, setCategoryId] = useState("cat_food");
  const [amount, setAmount] = useState("");
  const [merchant, setMerchant] = useState("");
  const [note, setNote] = useState("");
  const [confirmOnSave, setConfirmOnSave] = useState(true);
  const [moreAccountsOpen, setMoreAccountsOpen] = useState(false);
  const [accountSearch, setAccountSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(makeIdempotencyKey);
  const [hasUsableFxRate, setHasUsableFxRate] = useState(false);
  const directionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const accountRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const categoryRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const { activeCategories } = useCategories();

  const availableCategories = useMemo(() => {
    const filtered = activeCategories.filter((c) =>
      categoryCompatibleWithDirection(c.kind, direction),
    );
    if (filtered.length > 0) {
      return filtered.slice(0, 12).map((c) => ({ id: c.category_id, name: c.name }));
    }
    if (direction === "expense" || direction === "refund") {
      return SYSTEM_CATEGORIES.slice(0, 8).map((c) => ({
        id: c.id,
        name: c.name,
      }));
    }
    return [];
  }, [activeCategories, direction]);

  const selectedAccount = accounts.find((account) => account.id === accountId);
  const fxUnavailable = shouldForceUnconfirmed(currency, hasUsableFxRate);
  const displayedAccounts = useMemo(() => {
    const normalizedSearch = accountSearch.trim().toLocaleLowerCase();
    return accounts
      .filter(
        (account) =>
          !normalizedSearch ||
          account.name.toLocaleLowerCase().includes(normalizedSearch),
      )
      .sort((left, right) => {
        if (left.id === prefs.lastAccountId) return -1;
        if (right.id === prefs.lastAccountId) return 1;
        return left.name.localeCompare(right.name, "zh-CN");
      });
  }, [accountSearch, accounts, prefs.lastAccountId]);
  const chips = prefs.amountChips[currency] ?? prefs.amountChips.CNY ?? [];

  useEffect(() => {
    if (!open) return;
    const nextPrefs = readQuickEntryPrefs();
    const next = prefill ?? {};
    setPrefs(nextPrefs);
    setDirection(
      next.direction === "income" || next.direction === "refund"
        ? next.direction
        : "expense",
    );
    setCategoryId(
      next.categoryId ?? nextPrefs.lastCategory.expense ?? "cat_food",
    );
    setAccountId(next.accountId ?? nextPrefs.lastAccountId);
    setCurrency(next.currency?.toUpperCase() ?? nextPrefs.lastCurrency);
    setAmount(
      next.amountMinor === undefined
        ? (next.amountStr ?? "")
        : formatMinorDecimal(next.amountMinor, next.currency ?? "CNY", true),
    );
    setMerchant(next.merchant ?? "");
    setNote(next.note ?? "");
    setConfirmOnSave(next.confirmOnSave ?? nextPrefs.confirmOnSave);
    setError(null);
    setFeedback(null);
    setMoreAccountsOpen(false);
    setAccountSearch("");
    setIdempotencyKey(makeIdempotencyKey());
    setAccounts(readQuickEntryAccounts());
    void Accounts.listAccounts({ status: "active", limit: 30 })
      .then((response) => {
        const fresh = response.items.map((account) => ({
          id: account.account_id,
          name: account.name,
          currency: account.currency,
        }));
        setAccounts(fresh);
        writeQuickEntryAccounts(fresh);
      })
      .catch(() => undefined);
  }, [open, prefill]);

  useEffect(() => {
    if (selectedAccount) setCurrency(selectedAccount.currency.toUpperCase());
  }, [selectedAccount]);

  useEffect(() => {
    if (!open || currency.toUpperCase() === "CNY") {
      setHasUsableFxRate(false);
      return;
    }
    let alive = true;
    const asOfDate = prefill?.date || clickedAtShanghai().slice(0, 10);
    void FX.lookupDateRate(currency.toUpperCase(), "CNY", asOfDate)
      .then((res) => {
        if (!alive) return;
        const rate = (res as { rate_micro?: number; found?: boolean } | null);
        setHasUsableFxRate(Boolean(rate && ((rate.rate_micro ?? 0) > 0 || rate.found)));
      })
      .catch(() => {
        if (alive) setHasUsableFxRate(false);
      });
    return () => {
      alive = false;
    };
  }, [open, currency, prefill?.date]);

  useEffect(() => {
    if (availableCategories.length === 0) return;
    if (!availableCategories.some((c) => c.id === categoryId)) {
      setCategoryId(availableCategories[0]!.id);
    }
  }, [availableCategories, categoryId]);

  useEffect(() => {
    if (fxUnavailable && confirmOnSave) setConfirmOnSave(false);
  }, [confirmOnSave, fxUnavailable]);

  const vibrateOnSuccess = () => {
    if (
      typeof window === "undefined" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    navigator.vibrate?.(10);
  };

  const save = async (keepOpen: boolean) => {
    setError(null);
    const parsed = parseMinorAmount(amount, currency);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setBusy(true);
    const request = {
      idempotency_key: idempotencyKey,
      entrypoint: "ui",
      occurred_at: prefill?.date
        ? `${prefill.date}T12:00:00+08:00`
        : clickedAtShanghai(),
      amount_minor: parsed.minor,
      currency,
      direction,
      is_refund: direction === "refund",
      merchant_name: merchant.trim() || undefined,
      category_id: availableCategories.length > 0 ? categoryId || undefined : undefined,
      account_id: accountId || undefined,
      note: note.trim() || undefined,
      ...(confirmOnSave
        ? { status: "confirmed" as const }
        : { status: "pending" as const, pending_reason: "missing_evidence" as const }),
    };
    const outcome = await submitCapture(
      confirmOnSave ? "Ledger.CreateEntryConfirmed" : "Ledger.CreateEntry",
      request,
      { waitMs: 1500 },
    );
    setBusy(false);
    if (outcome.kind === "rejected") {
      setError(outcome.message);
      return;
    }
    if (prefill?.replaceQueueItemId) {
      void discardItem(prefill.replaceQueueItemId).catch(() => undefined);
    }
    if (outcome.kind === "committed" && outcome.entry_id)
      onCreated?.(outcome.entry_id);
    vibrateOnSuccess();
    const visibleAmount = formatQuickSuccessAmount(
      parsed.minor,
      currency,
      masked,
    );
    setFeedback(
      outcome.kind === "queued"
        ? "已离线暂存"
        : `${confirmOnSave ? "已入账" : "已存为待确认"} ${visibleAmount}`,
    );
    const nextPrefs: QuickEntryPrefs = {
      ...prefs,
      confirmOnSave,
      lastAccountId: accountId,
      lastCurrency: currency,
      lastCategory: { ...prefs.lastCategory, [direction]: categoryId },
    };
    setPrefs(nextPrefs);
    writeQuickEntryPrefs(nextPrefs);
    if (keepOpen) {
      setAmount("");
      setMerchant("");
      setNote("");
      setIdempotencyKey(makeIdempotencyKey());
    } else {
      onOpenChange(false);
    }
  };

  const queueText = resolveQuickQueueHint(queue.online, queue.queued);
  const currencyOptions = ENTRY_CURRENCY_OPTIONS;

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      onAnimationEnd={(isOpen) => {
        if (!isOpen) onClosed?.();
      }}
    >
      <DrawerContent
        data-testid="mobile-quick-entry-sheet"
        className="max-h-[92dvh]"
      >
        <DrawerHeader className="flex flex-row items-center justify-between">
          <DrawerTitle>快速记一笔</DrawerTitle>
          <button
            type="button"
            aria-label="关闭"
            onClick={() => onOpenChange(false)}
            className="inline-flex size-11 items-center justify-center rounded-full text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </DrawerHeader>
        <div className="space-y-3 overflow-y-auto px-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          <p
            data-testid="mqe-queue-hint"
            className={cn(
              "text-xs",
              !queue.online || queue.queued > 0
                ? "rounded-lg border border-warning/35 bg-warning-bg px-3 py-2 text-warning"
                : "text-muted-foreground",
            )}
          >
            {queueText}
          </p>
          <div
            role="radiogroup"
            aria-label="交易方向"
            className="grid grid-cols-3 gap-2"
          >
            {DIRECTIONS.map((item, index) => (
              <button
                key={item.value}
                ref={(element) => {
                  directionRefs.current[index] = element;
                }}
                type="button"
                role="radio"
                aria-checked={direction === item.value}
                data-testid={`mqe-direction-${item.value}`}
                onClick={() => setDirection(item.value)}
                onKeyDown={(event) => {
                  const next = moveRadio(
                    DIRECTIONS.map((entry) => entry.value),
                    direction,
                    event.key,
                  );
                  if (!next) return;
                  event.preventDefault();
                  setDirection(next);
                  directionRefs.current[
                    DIRECTIONS.findIndex((entry) => entry.value === next)
                  ]?.focus();
                }}
                className={cn(
                  "min-h-11 rounded-lg border",
                  direction === item.value
                    ? "border-primary bg-primary/10"
                    : "border-border",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <Input
              data-testid="mqe-amount-input"
              inputMode="decimal"
              aria-label="金额"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              className="text-right text-3xl tabular-nums"
            />
            <select
              data-testid="mqe-currency-chip"
              aria-label="币种"
              value={currency}
              onChange={(event) => {
                const nextCur = event.target.value;
                setCurrency(nextCur);
                if (
                  selectedAccount &&
                  selectedAccount.currency.toUpperCase() !== nextCur.toUpperCase()
                ) {
                  setAccountId("");
                }
              }}
              className="min-h-11 rounded-full border border-border bg-muted px-3 text-sm font-medium text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              {currencyOptions.map((option) => (
                <option key={option.code} value={option.code}>
                  {option.code}
                </option>
              ))}
            </select>
          </div>
          <div data-mobile-scroll="mqe-amount-chips" className="flex gap-2 overflow-x-auto">
            {chips.map((minor) => {
              const dec = formatMinorDecimal(minor, currency, true);
              const shortText = dec.endsWith(".00") ? dec.slice(0, -3) : dec;
              const prefix = currency === "CNY" || currency === "JPY" ? "¥" : currency === "USD" ? "$" : `${currency} `;
              return (
                <button
                  key={minor}
                  type="button"
                  data-testid={`mqe-amount-chip-${minor}`}
                  onClick={() => setAmount(dec)}
                  className="min-h-11 shrink-0 rounded-full border border-border bg-muted/40 px-3 text-sm font-medium text-foreground tabular-nums hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {prefix}
                  {shortText}
                </button>
              );
            })}
          </div>
          <div
            role="radiogroup"
            aria-label="账户"
            data-mobile-scroll="mqe-account-chips"
            className="flex gap-2 overflow-x-auto"
          >
            <button
              type="button"
              role="radio"
              aria-checked={!accountId}
              data-testid="mqe-account-chip-default"
              onClick={() => setAccountId("")}
              className="min-h-11 shrink-0 rounded-full border border-border px-3"
            >
              {!accountId ? "● " : ""}默认账户
            </button>
            {displayedAccounts.slice(0, 5).map((account, index) => (
              <button
                key={account.id}
                ref={(element) => {
                  accountRefs.current[index] = element;
                }}
                type="button"
                role="radio"
                aria-checked={accountId === account.id}
                data-testid={`mqe-account-chip-${account.id}`}
                onClick={() => setAccountId(account.id)}
                onKeyDown={(event) => {
                  const next = moveRadio(
                    displayedAccounts.map((item) => item.id),
                    accountId,
                    event.key,
                  );
                  if (!next) return;
                  event.preventDefault();
                  setAccountId(next);
                  accountRefs.current[
                    displayedAccounts.findIndex((item) => item.id === next)
                  ]?.focus();
                }}
                className="min-h-11 shrink-0 rounded-full border border-border px-3"
              >
                {accountId === account.id ? "● " : ""}
                {account.name}
              </button>
            ))}
            {accounts.length > 5 && (
              <button
                type="button"
                onClick={() => setMoreAccountsOpen((value) => !value)}
                className="min-h-11 shrink-0 rounded-full border border-border px-3"
              >
                更多{" "}
                <ChevronDown className="inline size-3" aria-hidden="true" />
              </button>
            )}
          </div>
          {moreAccountsOpen && (
            <div className="rounded-lg border border-border p-2">
              <Input
                aria-label="搜索账户"
                value={accountSearch}
                onChange={(event) => setAccountSearch(event.target.value)}
                placeholder="搜索账户"
              />
              <div className="mt-2 grid gap-1">
                {displayedAccounts.map((account) => (
                  <button
                    key={account.id}
                    type="button"
                    onClick={() => {
                      setAccountId(account.id);
                      setMoreAccountsOpen(false);
                    }}
                    className="min-h-11 rounded-md px-2 text-left hover:bg-muted"
                  >
                    {account.name}
                  </button>
                ))}
              </div>
            </div>
          )}
          {availableCategories.length > 0 && (
            <div
              role="radiogroup"
              aria-label="分类"
              className="grid grid-cols-4 gap-2"
            >
              {availableCategories.map((category, index) => (
                <button
                  key={category.id}
                  ref={(element) => {
                    categoryRefs.current[index] = element;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={categoryId === category.id}
                  data-testid={`mqe-category-${category.id}`}
                  onClick={() => setCategoryId(category.id)}
                  onKeyDown={(event) => {
                    const next = moveRadio(
                      availableCategories.map((item) => item.id),
                      categoryId,
                      event.key,
                    );
                    if (!next) return;
                    event.preventDefault();
                    setCategoryId(next);
                  }}
                  className={cn(
                    "min-h-11 truncate rounded-lg border px-1.5 text-xs",
                    categoryId === category.id
                      ? "border-primary bg-primary/10 font-medium text-primary"
                      : "border-border text-foreground",
                  )}
                >
                  {category.name}
                </button>
              ))}
            </div>
          )}
          <Input
            data-testid="mqe-merchant-input"
            value={merchant}
            maxLength={80}
            onChange={(event) => setMerchant(event.target.value)}
            placeholder="商户 / 对方"
          />
          <Input
            data-testid="mqe-note-input"
            value={note}
            maxLength={200}
            onChange={(event) => setNote(event.target.value)}
            placeholder="备注（可选）"
          />
          {fxUnavailable && (
            <p data-testid="mqe-fx-hint" className="text-xs text-warning">
              暂无可用汇率，已关闭保存并确认
            </p>
          )}
          <label className="flex min-h-11 items-center justify-between">
            <span className="text-sm font-medium text-foreground">保存并确认入账</span>
            <button
              type="button"
              role="switch"
              aria-checked={confirmOnSave}
              disabled={fxUnavailable}
              data-testid="mqe-confirm-switch"
              onClick={() => setConfirmOnSave((value) => !value)}
              className={cn(
                "inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-border p-0.5 transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                confirmOnSave ? "justify-end bg-primary" : "justify-start bg-muted",
                fxUnavailable && "opacity-50",
              )}
            >
              <span className="block size-4 rounded-full bg-background" aria-hidden="true" />
              <span className="sr-only">切换确认</span>
            </button>
          </label>
          {feedback && (
            <p
              role="status"
              className="flex items-center gap-1.5 text-sm text-positive"
            >
              <Check className="size-4" aria-hidden="true" />
              {feedback}
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-negative">
              {error}
            </p>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              data-testid="mqe-save-continue"
              onClick={() => void save(true)}
              className="min-h-11"
            >
              再记一笔
            </Button>
            <Button
              type="button"
              disabled={busy}
              data-testid="mqe-submit"
              onClick={() => void save(false)}
              className="min-h-11"
            >
              {busy ? "保存中…" : confirmOnSave ? "保存并入账" : "保存为待确认"}
            </Button>
          </div>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
