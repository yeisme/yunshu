import type { Comparison, ReviewPayload } from "@/mygo";
import { money, percent } from "@/lib/format";

/**
 * "Am I okay?" for the Today page, derived only from facts the ledger already computed:
 * `Ledger.Today.comparison` is this month-to-date against the same span last month
 * (internal/ledger.Compare, aggregation §3). No budget is invented and nothing is extrapolated.
 */
export type PaceTone = "positive" | "neutral" | "caution" | "alert" | "unknown";

export interface PaceVerdict {
  tone: PaceTone;
  /** Short verdict, e.g. "比上月同期少 12.3%" */
  headline: string;
  /** The fact behind it, e.g. "上月同期 ¥8,420.00 · 少花 ¥1,036.40" */
  detail: string;
}

/** Within ±5% of last month reads as flat; above +20% is no longer a nudge but an alert. */
export const PACE_FLAT_BAND = 0.05;
export const PACE_ALERT_RATIO = 0.2;

export function paceVerdict(
  comparison: Comparison | null | undefined,
  opts: { available: boolean; hasCoverageGap: boolean; currency?: string; hideAmounts?: boolean },
): PaceVerdict {
  const currency = opts.currency ?? "CNY";
  const gapNote = opts.hasCoverageGap ? " · 只计已覆盖来源" : "";
  // Privacy mask: the percentage stays (it reveals no amount); every money figure is dropped.
  const amount = (minor: number | null | undefined) => (opts.hideAmounts ? null : money(minor, currency));
  if (!opts.available || !comparison) {
    return { tone: "unknown", headline: "暂无可比节奏", detail: "有已确认支出后，与上月同期对比。" };
  }
  if (comparison.state === "not_comparable") {
    return { tone: "unknown", headline: "暂不可比", detail: `${comparison.reason || "上月同期无记录"}${gapNote}` };
  }
  // Refunds count negative in the Go sum (internal/ledger.signed), so a net-refund span yields a
  // previous total ≤ 0 while the state can still read "comparable" with a sign-flipped ratio.
  // A percentage against a non-positive base means nothing: say so instead of inverting the verdict.
  const previousMinor = comparison.previous_minor;
  if (comparison.state === "zero_base" || comparison.ratio == null || previousMinor == null || previousMinor <= 0) {
    const current = amount(comparison.current_minor);
    return {
      tone: "neutral",
      headline: previousMinor != null && previousMinor < 0 ? "上月同期为净退款" : "上月同期为 0",
      detail: `百分比不可用${current ? ` · 本月已确认 ${current}` : ""}${gapNote}`,
    };
  }

  // With a positive base the ratio's sign equals the delta's; the delta decides direction, the
  // ratio only supplies the magnitude.
  const delta = comparison.delta_minor ?? (comparison.current_minor ?? 0) - previousMinor;
  const magnitude = Math.abs(comparison.ratio);
  const previous = amount(previousMinor);
  const base = `上月同期（${comparison.previous_label}）${previous ?? ""}`;
  if (magnitude <= PACE_FLAT_BAND) {
    return { tone: "neutral", headline: "与上月同期持平", detail: `${base}${gapNote}` };
  }
  const diff = amount(Math.abs(delta));
  if (delta < 0) {
    return {
      tone: "positive",
      headline: `比上月同期少 ${percent(magnitude, 1)}`,
      detail: `${base}${diff ? ` · 少花 ${diff}` : ""}${gapNote}`,
    };
  }
  return {
    tone: magnitude > PACE_ALERT_RATIO ? "alert" : "caution",
    headline: `比上月同期多 ${percent(magnitude, 1)}`,
    detail: `${base}${diff ? ` · 多花 ${diff}` : ""}${gapNote}`,
  };
}

export interface PendingSummary {
  /** "3 笔" / "清完了" / "—" */
  value: string;
  /** "¥128.00 待核对 · 不计入合计" */
  note: string;
  /** Whether anything is actually waiting (drives the attention dot). */
  waiting: boolean;
}

/** Pending entries stated as money that is waiting outside the confirmed total, not just a count. */
export function pendingSummary(
  pending: ReviewPayload | null | undefined,
  available: boolean,
  opts: { currency?: string; hideAmounts?: boolean } = {},
): PendingSummary {
  if (!available || !pending) return { value: "—", note: "不计入本月合计", waiting: false };
  if (pending.cleared || pending.count === 0) return { value: "清完了", note: "没有待核对的账目", waiting: false };
  const amount =
    pending.amount_minor != null && !opts.hideAmounts ? `${money(pending.amount_minor, opts.currency ?? "CNY")} 待核对 · ` : "";
  return { value: `${pending.count} 笔`, note: `${amount}不计入合计`, waiting: true };
}
