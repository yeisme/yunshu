import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { Calculator, CalendarClock, Repeat, Target } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  SpatialCard,
  SpatialSegmentedControl,
} from "@/components/yunshu/spatial";
import { money } from "@/lib/format";

const SubsPage = lazy(() => import("@/pages/Subs"));
const GoalsPage = lazy(() => import("@/pages/Goals"));

export type RecurringTab = "subs" | "loans" | "goals";

function parseTabFromHash(): RecurringTab {
  const hash = location.hash;
  if (hash.startsWith("#/goals") || hash.includes("tab=goals")) return "goals";
  if (hash.includes("tab=loans")) return "loans";
  return "subs";
}

interface LoanRow {
  month: number;
  paymentMinor: number;
  principalMinor: number;
  interestMinor: number;
  remainingMinor: number;
}

/** 精确整数分房贷/分期摊还试算（M2 后端上线后自动叠加真实负债列表） */
function computeLoanSchedule(
  principalYuan: number,
  annualRatePct: number,
  totalMonths: number,
  method: "equal_installment" | "equal_principal",
  prepayYuan: number,
  prepayMonth: number,
): {
  rows: LoanRow[];
  firstPaymentMinor: number | null;
  totalInterestMinor: number;
  interestSavedMinor: number;
} {
  const principalMinor = Math.max(0, Math.round(principalYuan * 100));
  const months = Math.max(1, Math.min(600, Math.round(totalMonths)));
  const monthlyRate = Math.max(0, annualRatePct) / 100 / 12;

  const simulate = (extraMinor: number, extraAtMonth: number) => {
    const out: LoanRow[] = [];
    let rem = principalMinor;
    let totalInt = 0;

    const baseFactor = monthlyRate > 0 ? Math.pow(1 + monthlyRate, months) : 1;
    let fixedPmt =
      monthlyRate > 0
        ? Math.round((principalMinor * monthlyRate * baseFactor) / (baseFactor - 1))
        : Math.round(principalMinor / months);
    const fixedPrin = Math.round(principalMinor / months);

    for (let m = 1; m <= months && rem > 0; m++) {
      const interest = Math.round(rem * monthlyRate);
      let prin =
        method === "equal_installment"
          ? Math.max(0, fixedPmt - interest)
          : fixedPrin;
      if (m === months || prin >= rem) prin = rem;
      const payment = prin + interest;
      rem -= prin;
      totalInt += interest;

      if (extraMinor > 0 && m === extraAtMonth && rem > 0) {
        const applied = Math.min(rem, extraMinor);
        rem -= applied;
        // 缩短期限策略保持原月供
        if (method === "equal_installment" && fixedPmt <= Math.round(rem * monthlyRate)) {
          fixedPmt = Math.round(rem * monthlyRate) + Math.round(rem / Math.max(1, months - m));
        }
      }

      out.push({
        month: m,
        paymentMinor: payment,
        principalMinor: prin,
        interestMinor: interest,
        remainingMinor: rem,
      });
    }
    return { rows: out, totalInt };
  };

  const baseline = simulate(0, 0);
  const prepayMinor = Math.max(0, Math.round(prepayYuan * 100));
  const active = prepayMinor > 0 ? simulate(prepayMinor, prepayMonth) : baseline;

  return {
    rows: active.rows,
    firstPaymentMinor: active.rows[0]?.paymentMinor ?? null,
    totalInterestMinor: active.totalInt,
    interestSavedMinor: Math.max(0, baseline.totalInt - active.totalInt),
  };
}

function LoanAmortizationPanel() {
  const [principalStr, setPrincipalStr] = useState("1000000");
  const [rateStr, setRateStr] = useState("3.45");
  const [monthsStr, setMonthsStr] = useState("360");
  const [method, setMethod] = useState<"equal_installment" | "equal_principal">("equal_installment");
  const [prepayStr, setPrepayStr] = useState("0");
  const [prepayMonthStr, setPrepayMonthStr] = useState("24");
  const [showAll, setShowAll] = useState(false);

  const calc = useMemo(
    () =>
      computeLoanSchedule(
        Number(principalStr) || 0,
        Number(rateStr) || 0,
        Number(monthsStr) || 12,
        method,
        Number(prepayStr) || 0,
        Number(prepayMonthStr) || 12,
      ),
    [principalStr, rateStr, monthsStr, method, prepayStr, prepayMonthStr],
  );

  const visibleRows = showAll ? calc.rows : calc.rows.slice(0, 12);

  return (
    <div className="flex flex-col gap-5" data-testid="loan-amortization-panel">
      <div className="grid gap-4 lg:grid-cols-12" data-bento-grid="true">
        <SpatialCard variant="default" padding="hero" className="flex flex-col gap-4 lg:col-span-5">
          <div className="flex items-center gap-2">
            <Calculator className="size-4 text-primary" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">房贷 / 分期摊还与提前还款试算</h2>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">贷款本金（元）</label>
              <Input
                type="text"
                inputMode="decimal"
                value={principalStr}
                onChange={(e) => setPrincipalStr(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">年化利率（%）</label>
              <Input
                type="text"
                inputMode="decimal"
                value={rateStr}
                onChange={(e) => setRateStr(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">总期数（月）</label>
              <Input
                type="text"
                inputMode="numeric"
                value={monthsStr}
                onChange={(e) => setMonthsStr(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">还款方式</label>
              <Select value={method} onValueChange={(v) => setMethod(v as typeof method)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="equal_installment">等额本息</SelectItem>
                  <SelectItem value="equal_principal">等额本金</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="ys-spatial-well grid grid-cols-2 gap-3 rounded-xl p-3">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">模拟提前还款（元）</label>
              <Input
                type="text"
                inputMode="decimal"
                value={prepayStr}
                onChange={(e) => setPrepayStr(e.target.value)}
                placeholder="0"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">第 N 期提前还</label>
              <Input
                type="text"
                inputMode="numeric"
                value={prepayMonthStr}
                onChange={(e) => setPrepayMonthStr(e.target.value)}
              />
            </div>
          </div>
        </SpatialCard>

        <SpatialCard variant="hero" padding="hero" className="flex flex-col justify-between gap-4 lg:col-span-7">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">首期月供</span>
              <span className="num text-2xl font-semibold tracking-tight text-foreground">
                {money(calc.firstPaymentMinor, "CNY")}
              </span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">累计总利息</span>
              <span className="num text-2xl font-semibold tracking-tight text-foreground">
                {money(calc.totalInterestMinor, "CNY")}
              </span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">提前还款省息</span>
              <span className="num text-2xl font-semibold tracking-tight text-positive">
                {money(calc.interestSavedMinor, "CNY")}
              </span>
            </div>
          </div>

          <div className="overflow-x-auto border-t border-border-hairline pt-3">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border-hairline text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">期数</th>
                  <th className="py-2 pr-3 text-right font-medium">当期月供</th>
                  <th className="py-2 pr-3 text-right font-medium">偿还本金</th>
                  <th className="py-2 pr-3 text-right font-medium">支付利息</th>
                  <th className="py-2 text-right font-medium">剩余本金</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-hairline">
                {visibleRows.map((r) => (
                  <tr key={r.month}>
                    <td className="num py-2 pr-3 text-muted-foreground">第 {r.month} 期</td>
                    <td className="num py-2 pr-3 text-right font-medium text-foreground">
                      {money(r.paymentMinor, "CNY")}
                    </td>
                    <td className="num py-2 pr-3 text-right text-foreground">
                      {money(r.principalMinor, "CNY")}
                    </td>
                    <td className="num py-2 pr-3 text-right text-muted-foreground">
                      {money(r.interestMinor, "CNY")}
                    </td>
                    <td className="num py-2 text-right text-muted-foreground">
                      {money(r.remainingMinor, "CNY")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {calc.rows.length > 12 && (
              <div className="pt-3 text-center">
                <button
                  type="button"
                  onClick={() => setShowAll((v) => !v)}
                  className="cursor-pointer text-xs font-medium text-primary hover:underline"
                >
                  {showAll ? "收起明细" : `展开全部 ${calc.rows.length} 期摊还计划`}
                </button>
              </div>
            )}
          </div>
        </SpatialCard>
      </div>
    </div>
  );
}

/** 统一「周期与目标」旗舰页（#/recurring）：订阅票据 + 房贷/分期摊还 + 储蓄目标 */
export default function RecurringHubPage() {
  const [tab, setTab] = useState<RecurringTab>(parseTabFromHash);

  useEffect(() => {
    const sync = () => setTab(parseTabFromHash());
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  const handleTab = (next: RecurringTab) => {
    setTab(next);
    const desired = next === "subs" ? "#/recurring" : `#/recurring?tab=${next}`;
    if (location.hash !== desired) {
      history.replaceState(null, "", desired);
    }
  };

  return (
    <div className="flex flex-col gap-5" data-testid="recurring-hub-page">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SpatialSegmentedControl
          ariaLabel="周期与目标模块切换"
          data-testid="recurring-segment"
          value={tab}
          onChange={handleTab}
          options={[
            { value: "subs", label: "订阅与周期账", icon: Repeat },
            { value: "loans", label: "账单与分期计划", icon: CalendarClock },
            { value: "goals", label: "储蓄目标", icon: Target },
          ]}
        />
      </div>

      <Suspense fallback={<Skeleton className="h-96 w-full rounded-2xl" />}>
        {tab === "subs" && <SubsPage />}
        {tab === "loans" && <LoanAmortizationPanel />}
        {tab === "goals" && <GoalsPage />}
      </Suspense>
    </div>
  );
}
