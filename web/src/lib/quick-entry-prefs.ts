export const QUICK_ENTRY_PREFS_KEY = "yunshu.mqe.v2";
export const DESKTOP_CONFIRM_KEY = "yunshu.desktop.confirmOnSave.v1";
export const QUICK_ENTRY_ACCOUNTS_KEY = "yunshu.mqe.v2.accounts";

export type QuickEntryPrefs = {
  v: 1;
  confirmOnSave: boolean;
  lastAccountId: string;
  lastCurrency: string;
  lastCategory: Record<string, string>;
  amountChips: Record<string, number[]>;
};

export type CachedQuickAccount = { id: string; name: string; currency: string };

const DEFAULT_PREFS: QuickEntryPrefs = {
  v: 1,
  confirmOnSave: true,
  lastAccountId: "",
  lastCurrency: "CNY",
  lastCategory: { expense: "cat_food" },
  amountChips: { CNY: [1000, 1500, 2000, 3000, 5000, 10000] },
};

function getStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function cloneDefaults(): QuickEntryPrefs {
  return {
    ...DEFAULT_PREFS,
    lastCategory: { ...DEFAULT_PREFS.lastCategory },
    amountChips: { CNY: [...(DEFAULT_PREFS.amountChips.CNY ?? [])] },
  };
}

function isValidPrefs(value: unknown): value is QuickEntryPrefs {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.v !== 1 || typeof candidate.confirmOnSave !== "boolean")
    return false;
  if (
    typeof candidate.lastAccountId !== "string" ||
    typeof candidate.lastCurrency !== "string"
  )
    return false;
  if (!candidate.lastCategory || typeof candidate.lastCategory !== "object")
    return false;
  if (!candidate.amountChips || typeof candidate.amountChips !== "object")
    return false;
  return Object.values(candidate.amountChips as Record<string, unknown>).every(
    (chips) =>
      Array.isArray(chips) &&
      chips.every((minor) => Number.isSafeInteger(minor) && minor > 0),
  );
}

export function readQuickEntryPrefs(): QuickEntryPrefs {
  const storage = getStorage();
  try {
    const parsed = JSON.parse(
      storage?.getItem(QUICK_ENTRY_PREFS_KEY) ?? "null",
    );
    return isValidPrefs(parsed) ? parsed : cloneDefaults();
  } catch {
    return cloneDefaults();
  }
}

export function writeQuickEntryPrefs(prefs: QuickEntryPrefs): void {
  try {
    getStorage()?.setItem(QUICK_ENTRY_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Storage can be disabled by the browser.
  }
}

export function readDesktopConfirmOnSave(): boolean {
  return getStorage()?.getItem(DESKTOP_CONFIRM_KEY) === "1";
}

export function writeDesktopConfirmOnSave(value: boolean): void {
  try {
    getStorage()?.setItem(DESKTOP_CONFIRM_KEY, value ? "1" : "0");
  } catch {
    // Storage can be disabled by the browser.
  }
}

export function readQuickEntryAccounts(): CachedQuickAccount[] {
  try {
    const parsed = JSON.parse(
      getStorage()?.getItem(QUICK_ENTRY_ACCOUNTS_KEY) ?? "null",
    ) as unknown;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !Array.isArray((parsed as { accounts?: unknown }).accounts)
    )
      return [];
    return (parsed as { accounts: unknown[] }).accounts
      .filter((item): item is CachedQuickAccount => {
        if (!item || typeof item !== "object") return false;
        const account = item as Record<string, unknown>;
        return (
          typeof account.id === "string" &&
          typeof account.name === "string" &&
          typeof account.currency === "string"
        );
      })
      .slice(0, 30)
      .map(({ id, name, currency }) => ({ id, name, currency }));
  } catch {
    return [];
  }
}

export function writeQuickEntryAccounts(accounts: CachedQuickAccount[]): void {
  const clean = accounts
    .slice(0, 30)
    .map(({ id, name, currency }) => ({ id, name, currency }));
  try {
    getStorage()?.setItem(
      QUICK_ENTRY_ACCOUNTS_KEY,
      JSON.stringify({ fetched_at: new Date().toISOString(), accounts: clean }),
    );
  } catch {
    // Storage can be disabled by the browser.
  }
}
