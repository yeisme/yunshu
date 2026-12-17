import type { CashflowDay, CashflowEvent, CashflowResult, EnvelopeCashflowResult, SafeToSpend } from "@/mygo";

export interface RunwayPoint {
  x: number;
  y: number;
  businessDate: string;
  closingMinor: number | null;
  inflowMinor: number;
  outflowMinor: number;
  state: string;
}

export interface RunwayChartGeometry {
  width: number;
  height: number;
  polylinePoints: string;
  zeroBaselineY: number | null;
  lowestPoint: RunwayPoint | null;
  points: RunwayPoint[];
  minMinor: number | null;
  maxMinor: number | null;
}

export type SafeToSpendTone = "positive" | "warning" | "negative" | "neutral";

/** Computes integer-minor SVG runway coordinates with zero-baseline and lowest-day marker. */
export function buildCashflowRunwayGeometry(
  days: CashflowDay[],
  width = 360,
  height = 84,
): RunwayChartGeometry {
  const padX = 8;
  const padY = 10;
  const observed = days.filter((d) => d.closing_minor != null);
  if (observed.length === 0) {
    return {
      width,
      height,
      polylinePoints: "",
      zeroBaselineY: null,
      lowestPoint: null,
      points: [],
      minMinor: null,
      maxMinor: null,
    };
  }

  const first = observed[0];
  if (!first || first.closing_minor == null) {
    return {
      width,
      height,
      polylinePoints: "",
      zeroBaselineY: null,
      lowestPoint: null,
      points: [],
      minMinor: null,
      maxMinor: null,
    };
  }

  let minMinor = first.closing_minor;
  let maxMinor = first.closing_minor;
  for (const d of observed) {
    if (d.closing_minor == null) continue;
    const val = d.closing_minor;
    if (val < minMinor) minMinor = val;
    if (val > maxMinor) maxMinor = val;
  }

  const plotMin = minMinor < 0 ? minMinor : 0;
  const plotMax = maxMinor > 0 ? maxMinor : 0;
  const span = plotMax - plotMin;
  const innerW = Math.max(1, width - padX * 2);
  const innerH = Math.max(1, height - padY * 2);

  const toY = (minor: number): number => {
    if (span === 0) return Math.round(height / 2);
    const ratio = (minor - plotMin) / span;
    return Number((height - padY - ratio * innerH).toFixed(1));
  };

  const count = days.length;
  const points: RunwayPoint[] = [];
  let lowestPoint: RunwayPoint | null = null;

  for (let i = 0; i < count; i++) {
    const d = days[i];
    if (!d || d.closing_minor == null) continue;
    const x = count <= 1 ? Math.round(width / 2) : Number((padX + (i * innerW) / (count - 1)).toFixed(1));
    const y = toY(d.closing_minor);
    const pt: RunwayPoint = {
      x,
      y,
      businessDate: d.business_date,
      closingMinor: d.closing_minor,
      inflowMinor: d.inflow_minor,
      outflowMinor: d.outflow_minor,
      state: d.state,
    };
    points.push(pt);
    if (lowestPoint == null || d.closing_minor < (lowestPoint.closingMinor ?? 0)) {
      lowestPoint = pt;
    }
  }

  const zeroBaselineY = plotMin <= 0 && plotMax >= 0 ? toY(0) : null;
  const polylinePoints = points.map((p) => `${p.x},${p.y}`).join(" ");

  return {
    width,
    height,
    polylinePoints,
    zeroBaselineY,
    lowestPoint,
    points,
    minMinor,
    maxMinor,
  };
}

export function classifySafeToSpendTone(safe: SafeToSpend | null | undefined, envelopeState?: string): SafeToSpendTone {
  if (!safe || safe.amount_minor == null || safe.state === "unavailable" || envelopeState === "empty" || envelopeState === "error") {
    return "neutral";
  }
  if (safe.amount_minor < 0) return "negative";
  if (safe.state === "partial" || envelopeState === "partial" || safe.amount_minor < 100000) {
    return "warning";
  }
  return "positive";
}

const UNAVAILABLE_CAUSE_LABEL: Record<string, string> = {
  missing_anchor: "尚未录入账户余额",
  missing_balance_anchor: "尚未录入账户余额",
  no_balance_anchor: "尚未录入账户余额",
  stale_anchor: "账户余额已过期",
  stale_balance_anchor: "账户余额已过期",
  mixed_currency: "包含多币种账户，暂不合并估算",
  insufficient_history: "历史账目不足，暂不推演",
};

export function describeSafeToSpendState(safe: SafeToSpend | null | undefined): string {
  if (!safe || safe.amount_minor == null || safe.state === "unavailable") {
    const cause = safe?.unavailable_cause
      ? (UNAVAILABLE_CAUSE_LABEL[safe.unavailable_cause] ?? safe.unavailable_cause)
      : "尚未确认账户余额";
    return `暂不计算 · ${cause}`;
  }
  if (safe.state === "partial") {
    return "部分周期尚不确定，已按保守方式扣减已知固定支出";
  }
  return safe.lowest_on ? `最低结余在 ${safe.lowest_on}（已预留房租与固定订阅）` : "基于账户当前余额与已知固定收支测算";
}

export function selectUpcomingCashflowEvents(events: CashflowEvent[] | null | undefined, limit = 3): CashflowEvent[] {
  if (!events || events.length === 0) return [];
  return events.slice(0, limit);
}

export function extractCashflowResult(env: EnvelopeCashflowResult | null | undefined): CashflowResult | null {
  return env?.data ?? null;
}
