export const QUICK_ENTRY_PREFS_KEY = "yunshu.mqe.v2";
export const DESKTOP_CONFIRM_KEY = "yunshu.desktop.confirmOnSave.v1";
export const QUICK_ENTRY_ACCOUNTS_KEY = "yunshu.mqe.v2.accounts";
export type QuickEntryPrefs = { v: 1; confirmOnSave: boolean; lastAccountId: string; lastCurrency: string; lastCategory: Record<string, string>; amountChips: Record<string, number[]> };
export type CachedQuickAccount = { id: string; name: string; currency: string };
const defaults: QuickEntryPrefs = { v: 1, confirmOnSave: true, lastAccountId: "", lastCurrency: "CNY", lastCategory: { expense: "cat_food" }, amountChips: { CNY: [1000, 1500, 2000, 3000, 5000, 10000] } };
function storage(): Storage | null { try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; } }
function validPrefs(value: unknown): value is QuickEntryPrefs {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return v.v === 1 && typeof v.confirmOnSave === "boolean" && typeof v.lastAccountId === "string" && typeof v.lastCurrency === "string" && !!v.lastCategory && typeof v.lastCategory === "object" && !!v.amountChips && typeof v.amountChips === "object" && Object.values(v.amountChips as Record<string, unknown>).every((a) => Array.isArray(a) && a.every((n) => Number.isSafeInteger(n) && n > 0));
}
export function readQuickEntryPrefs(): QuickEntryPrefs { const s = storage(); if (!s) return structuredClone(defaults); try { const parsed = JSON.parse(s.getItem(QUICK_ENTRY_PREFS_KEY) ?? "null"); return validPrefs(parsed) ? parsed : structuredClone(defaults); } catch { return structuredClone(defaults); } }
export function writeQuickEntryPrefs(prefs: QuickEntryPrefs): void { storage()?.setItem(QUICK_ENTRY_PREFS_KEY, JSON.stringify(prefs)); }
export function readDesktopConfirmOnSave(): boolean { const value = storage()?.getItem(DESKTOP_CONFIRM_KEY); return value === "1"; }
export function writeDesktopConfirmOnSave(value: boolean): void { storage()?.setItem(DESKTOP_CONFIRM_KEY, value ? "1" : "0"); }
export function readQuickEntryAccounts(): CachedQuickAccount[] { try { const raw = JSON.parse(storage()?.getItem(QUICK_ENTRY_ACCOUNTS_KEY) ?? "null"); if (!raw || !Array.isArray(raw.accounts)) return []; return raw.accounts.filter((a: unknown) => { const x = a as Record<string, unknown>; return typeof x.id === "string" && typeof x.name === "string" && typeof x.currency === "string"; }).slice(0, 30); } catch { return []; } }
export function writeQuickEntryAccounts(accounts: CachedQuickAccount[]): void { storage()?.setItem(QUICK_ENTRY_ACCOUNTS_KEY, JSON.stringify({ fetched_at: new Date().toISOString(), accounts: accounts.slice(0, 30).map(({ id, name, currency }) => ({ id, name, currency })) })); }
