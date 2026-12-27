export type WidgetDisplayState = {
  base: "unavailable" | "empty" | "normal";
  rolledOver: boolean;
  aged: boolean;
  stale: boolean;
  statusSlot:
    "none" | "ok" | "conflict" | "revoked" | "sync_error" | "stale" | "syncing";
  runwayTone: "neutral" | "accent" | "warning" | "over";
  masked: boolean;
  showPendingBadge: boolean;
};

function shanghaiDate(value: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(
    value,
  );
}

export function resolveWidgetDisplayState(input: {
  snapshot: any;
  now: Date | string;
}): WidgetDisplayState {
  const snapshot = input.snapshot;
  if (
    !snapshot ||
    typeof snapshot !== "object" ||
    snapshot.schema_version !== 1
  ) {
    return {
      base: "unavailable",
      rolledOver: false,
      aged: false,
      stale: false,
      statusSlot: "none",
      runwayTone: "neutral",
      masked: false,
      showPendingBadge: false,
    };
  }
  const empty =
    snapshot.today?.state === "empty" && snapshot.budget?.state === "empty";
  const base = empty ? "empty" : "normal";
  const now = new Date(input.now);
  const rolledOver = snapshot.as_of_date !== shanghaiDate(now);
  const ageSeconds =
    (now.getTime() - new Date(snapshot.generated_at).getTime()) / 1000;
  const aged =
    snapshot.sync_summary?.mode === "paired" &&
    ageSeconds > Number(snapshot.stale_after_sec || 0);
  const stale = rolledOver || aged;
  let statusSlot: WidgetDisplayState["statusSlot"] = "none";
  if (Number(snapshot.sync_summary?.open_conflicts_count || 0) > 0)
    statusSlot = "conflict";
  else if (snapshot.sync_summary?.status === "revoked") statusSlot = "revoked";
  else if (snapshot.sync_summary?.status === "error") statusSlot = "sync_error";
  else if (stale) statusSlot = "stale";
  else if (
    Number(snapshot.sync_summary?.pending_push_count || 0) > 0 ||
    snapshot.sync_summary?.status === "syncing"
  )
    statusSlot = "syncing";
  else if (snapshot.sync_summary?.mode === "paired") statusSlot = "ok";
  const used = Number(snapshot.budget?.used_bp || 0);
  let runwayTone: WidgetDisplayState["runwayTone"] = "neutral";
  if (snapshot.budget?.state === "complete")
    runwayTone =
      used >= 10000 || snapshot.budget?.pace === "over"
        ? "over"
        : snapshot.budget?.pace === "ahead"
          ? "warning"
          : "accent";
  return {
    base,
    rolledOver,
    aged,
    stale,
    statusSlot,
    runwayTone,
    masked: snapshot.privacy_masked === true,
    showPendingBadge: Number(snapshot.today?.pending_count || 0) > 0,
  };
}

export type AmountTier = {
  tier: "kpi" | "t22" | "t19" | "t16";
  androidSp: number;
  webPx: number;
};
export function resolveAmountTier(text: string): AmountTier {
  const length = [...text].length;
  if (length <= 9) return { tier: "kpi", androidSp: 26, webPx: 28 };
  if (length <= 11) return { tier: "t22", androidSp: 22, webPx: 22 };
  if (length <= 13) return { tier: "t19", androidSp: 19, webPx: 19 };
  return { tier: "t16", androidSp: 16, webPx: 16 };
}

const SYMBOLS: Record<string, string> = {
  CNY: "¥",
  USD: "$",
  EUR: "€",
  GBP: "£",
  JPY: "¥",
  HKD: "HK$",
  AUD: "A$",
  CAD: "CA$",
  SGD: "S$",
};
export function maskCurrencyText(text: string, currency: string): string {
  if (
    !text ||
    text === "—" ||
    text.includes("未设预算") ||
    text.includes("待定")
  )
    return text;
  return `${SYMBOLS[currency.toUpperCase()] || currency.toUpperCase()}••••`;
}
