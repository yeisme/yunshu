import { parseMinorAmount } from "./fx";

export type QuickAddPrefill = {
  direction?: "expense" | "income" | "refund";
  categoryId?: string;
  accountId?: string;
  amountMinor?: number;
  currency?: string;
  merchant?: string;
  note?: string;
  confirmOnSave?: boolean;
  source?: "widget" | "tile" | "control" | "shortcut" | "pwa" | "lock";
  date?: string;
};

const SOURCES = new Set(["widget", "tile", "control", "shortcut", "pwa", "lock"]);

function getParams(input: string | URL): URLSearchParams | null {
  const value = String(input).trim();
  if (value === "yunshu://quick-add") return new URLSearchParams();
  if (value.startsWith("yunshu://quick-add?"))
    return new URLSearchParams(value.slice("yunshu://quick-add?".length));
  const hashIdx = value.indexOf("#/quick-add");
  if (hashIdx >= 0) {
    const rest = value.slice(hashIdx + "#/quick-add".length);
    if (!rest) return new URLSearchParams();
    if (rest.startsWith("?")) return new URLSearchParams(rest.slice(1));
  }
  const queryStart = value.indexOf("?");
  if (queryStart < 0) return null;
  const params = new URLSearchParams(value.slice(queryStart + 1));
  return params.get("quick") === "1" ? params : null;
}

export function parseQuickAddLink(
  input = typeof location === "undefined" ? "" : location.href,
): QuickAddPrefill | null {
  const params = getParams(input);
  if (!params) return null;
  const direction = params.get("direction");
  const currency = params.get("currency")?.trim().toUpperCase() || undefined;
  const result: QuickAddPrefill = {
    direction:
      direction === "income" || direction === "refund" ? direction : "expense",
    categoryId: params.get("category") || undefined,
    accountId: params.get("account") || undefined,
    currency,
    merchant: params.get("merchant")?.slice(0, 80) || undefined,
    note: params.get("note")?.slice(0, 200) || undefined,
    confirmOnSave: params.has("confirm")
      ? params.get("confirm") === "1"
      : undefined,
    source: SOURCES.has(params.get("source") ?? "")
      ? (params.get("source") as QuickAddPrefill["source"])
      : undefined,
    date: params.get("date") || undefined,
  };
  const minor = params.get("amount_minor");
  if (minor && /^\d+$/.test(minor) && Number.isSafeInteger(Number(minor))) {
    result.amountMinor = Number(minor);
  } else if (params.has("amount")) {
    const parsed = parseMinorAmount(
      params.get("amount") ?? "",
      currency ?? "CNY",
    );
    if (parsed.ok) result.amountMinor = parsed.minor;
  }
  return result;
}
