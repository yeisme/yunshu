import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Calculator, CalendarClock, Repeat, Sparkles, Target } from "lucide-react";
import { BalanceSheet, type Liability, type LoanScheduleResult } from "@/mygo";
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
import { parseDisplayAmountToMinor } from "@/components/yunshu/balance/balance-service";
import { useGo, useWorkspace } from "@/lib/go";
import { useTopbarSubnav, type TopbarSubnavItem } from "@/lib/topbar-slot";
import { money } from "@/lib/format";

const EMPTY_SUBNAV: readonly TopbarSubnavItem[] = [];

function useIsDesktopLg(): boolean {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(min-width: 1024px)").matches
      : true,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 1024px)");
    const sync = () => setIsDesktop(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return isDesktop;
}

const SubsPage = lazy(() => import("@/pages/Subs"));
const GoalsPage = lazy(() => import("@/pages/Goals"));

export type RecurringTab = "subs" | "loans" | "goals";

function parseTabFromHash(): RecurringTab {
  const hash = location.hash;
  if (hash.startsWith("#/goals") || hash.includes("tab=goals")) return "goals";
  if (hash.includes("tab=loans")) return "loans";
  return "subs";
}

function minorToYuanInput(minor: number | null | undefined): string {
  if (minor == null || minor <= 0) return "";
  const whole = Math.floor(minor / 100);
  const cents = minor % 100;
  return cents === 0 ? String(whole) : `${whole}.${String(cents).padStart(2, "0")}`;
}

function LoanAmortizationPanel() {
  const { version } = useWorkspace();
  const { data: balanceSheet } = useGo(() => BalanceSheet.snapshot(), [version], { cacheKey: "balance.snapshot" });
  const loanLiabilities = useMemo<Liability[]>(
    () =>
      (balanceSheet?.liabilities ?? []).filter(
        (l) => (l.balance_minor ?? 0) > 0 || l.installment != null,
      ),
    [balanceSheet?.liabilities],
  );

  const [selectedLiabilityId, setSelectedLiabilityId] = useState<string>("custom");
  const [principalStr, setPrincipalStr] = useState("1000000");
  const [rateStr, setRateStr] = useState("3.45");
  const [monthsStr, setMonthsStr] = useState("360");
  const [method, setMethod] = useState<"equal_installment" | "equal_principal">("equal_installment");
  const [prepayStr, setPrepayStr] = useState("0");
  const [prepayMonthStr, setPrepayMonthStr] = useState("24");
  const [prepayMode, setPrepayMode] = useState<"shorten_term" | "reduce_payment">("shorten_term");
  const [showAll, setShowAll] = useState(false);

  const [result, setResult] = useState<LoanScheduleResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);

  const handleSelectLiability = (id: string) => {
    setSelectedLiabilityId(id);
    if (id === "custom") return;
    const found = loanLiabilities.find((l) => l.liability_id === id);
    if (!found) return;
    const bal = found.balance_minor ?? found.installment?.original_minor ?? 0;
    if (bal > 0) setPrincipalStr(minorToYuanInput(bal));
    const rate = found.annual_rate ?? found.apr;
    if (rate != null && rate > 0) {
      setRateStr((rate * 100).toFixed(2).replace(/\.?0+$/, ""));
    }
    if (found.installment?.term_months && found.installment.term_months > 0) {
      setMonthsStr(String(found.installment.term_months));
    }
  };

  useEffect(() => {
    const parsedPrincipal = parseDisplayAmountToMinor(principalStr, "CNY");
    const principalMinor = parsedPrincipal.ok ? (parsedPrincipal.minor ?? 0) : 0;
    const parsedPrepay = prepayStr.trim()
      ? parseDisplayAmountToMinor(prepayStr, "CNY")
      : { ok: true as const, minor: 0 };
    const prepayMinor = parsedPrepay.ok ? Math.max(0, parsedPrepay.minor ?? 0) : 0;

    const rateNum = Number(rateStr);
    const annualRateBps =
      Number.isFinite(rateNum) && rateNum >= 0 ? Math.round(rateNum * 100) : 0;
    const totalMonths = Math.max(1, Math.min(600, Math.round(Number(monthsStr) || 12)));
    const prepayMonth = Math.max(1, Math.min(totalMonths, Math.round(Number(prepayMonthStr) || 1)));

    if (principalMinor <= 0) {
      setResult(null);
      setError(null);
      return;
    }

    const reqId = ++seqRef.current;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError(null);
      const startDate =
        balanceSheet?.meta?.as_of?.slice(0, 10) || new Date().toISOString().slice(0, 10);
      BalanceSheet.previewLoanSchedule({
        liability_id: selectedLiabilityId !== "custom" ? selectedLiabilityId : undefined,
        method,
        principal_minor: principalMinor,
        annual_rate_bps: annualRateBps,
        total_months: totalMonths,
        start_date: startDate,
        prepayment_minor: prepayMinor > 0 ? prepayMinor : undefined,
        prepayment_month: prepayMinor > 0 ? prepayMonth : undefined,
        prepayment_mode: prepayMode,
      })
        .then((res) => {
          if (reqId === seqRef.current) {
            setResult(res);
          }
        })
        .catch((err) => {
          if (reqId === seqRef.current) {
            setError(err instanceof Error ? err.message : String(err));
          }
        })
        .finally(() => {
          if (reqId === seqRef.current) setLoading(false);
        });
    }, 120);

    return () => window.clearTimeout(timer);
  }, [
    selectedLiabilityId,
    principalStr,
    rateStr,
    monthsStr,
    method,
    prepayStr,
    prepayMonthStr,
    prepayMode,
    balanceSheet?.meta?.as_of,
  ]);

  const rows = result?.schedule ?? [];
  const visibleRows = showAll ? rows : rows.slice(0, 12);
  const firstPaymentMinor = rows[0]?.payment_minor ?? null;
  const savedMonths =
    result && result.original_months > result.actual_months
      ? result.original_months - result.actual_months
      : 0;

  return (
    <div className="flex flex-col gap-5" data-testid="loan-amortization-panel">
      <div className="grid gap-4 lg:grid-cols-12" data-bento-grid="true">
        <SpatialCard variant="default" padding="hero" className="flex flex-col gap-4 lg:col-span-5">
          <div className="flex items-center gap-2">
            <Calculator className="size-4 text-primary" aria-hidden="true" />
            <h2 className="text-base font-semibold text-foreground">房贷 / 分期摊还与提前还款试算</h2>
          </div>

          {loanLiabilities.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">关联已有负债（可选）</label>
              <Select value={selectedLiabilityId} onValueChange={handleSelectLiability}>
                <SelectTrigger className="w-full" data-testid="loan-liability-select">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="custom">自定义试算</SelectItem>
                  {loanLiabilities.map((l) => (
                    <SelectItem key={l.liability_id} value={l.liability_id}>
                      {l.name}
                      {l.balance_minor != null ? ` · ${money(l.balance_minor, l.currency || "CNY")}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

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

          <div className="ys-spatial-well flex flex-col gap-3 rounded-xl p-3">
            <div className="grid grid-cols-2 gap-3">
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
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">提前还款策略</label>
              <Select value={prepayMode} onValueChange={(v) => setPrepayMode(v as typeof prepayMode)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="shorten_term">缩短年限（月供不变，省息最多）</SelectItem>
                  <SelectItem value="reduce_payment">减少月供（年限不变，减轻压力）</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </SpatialCard>

        <SpatialCard variant="hero" padding="hero" className="flex flex-col justify-between gap-4 lg:col-span-7">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">首期月供</span>
              <span className="num text-xl font-semibold tracking-tight text-foreground">
                {firstPaymentMinor != null ? money(firstPaymentMinor, "CNY") : "—"}
              </span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">累计总利息</span>
              <span className="num text-xl font-semibold tracking-tight text-foreground">
                {result ? money(result.total_interest_minor, "CNY") : "—"}
              </span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">提前还款省息</span>
              <span className="num text-xl font-semibold tracking-tight text-positive">
                {result ? money(result.interest_saved_minor, "CNY") : "—"}
              </span>
              {savedMonths > 0 && (
                <span className="num inline-flex items-center gap-1 text-[11px] font-medium text-positive">
                  <Sparkles className="size-3" aria-hidden="true" />
                  缩短 {savedMonths} 期
                </span>
              )}
            </div>
          </div>

          {error && (
            <p className="rounded-xl border border-negative/30 bg-negative-bg px-3 py-2 text-xs text-negative">
              试算失败：{error}
            </p>
          )}

          <div className="overflow-x-auto border-t border-border-hairline pt-3">
            {loading && !result ? (
              <Skeleton className="h-48 w-full rounded-xl" />
            ) : (
              <>
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-border-hairline text-muted-foreground">
                      <th className="py-2 pr-3 font-medium">期数 / 日期</th>
                      <th className="py-2 pr-3 text-right font-medium">当期月供</th>
                      <th className="py-2 pr-3 text-right font-medium">偿还本金</th>
                      <th className="py-2 pr-3 text-right font-medium">支付利息</th>
                      <th className="py-2 text-right font-medium">剩余本金</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-hairline">
                    {visibleRows.map((r) => (
                      <tr key={r.month_index}>
                        <td className="num py-2 pr-3 text-muted-foreground">
                          第 {r.month_index} 期
                          {r.due_date ? (
                            <span className="ml-1.5 text-[11px] opacity-75">{r.due_date}</span>
                          ) : null}
                        </td>
                        <td className="num py-2 pr-3 text-right font-medium text-foreground">
                          {money(r.payment_minor, "CNY")}
                        </td>
                        <td className="num py-2 pr-3 text-right text-foreground">
                          {money(r.principal_minor, "CNY")}
                        </td>
                        <td className="num py-2 pr-3 text-right text-muted-foreground">
                          {money(r.interest_minor, "CNY")}
                        </td>
                        <td className="num py-2 text-right text-muted-foreground">
                          {money(r.remaining_principal_minor, "CNY")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {rows.length > 12 && (
                  <div className="pt-3 text-center">
                    <button
                      type="button"
                      onClick={() => setShowAll((v) => !v)}
                      className="cursor-pointer text-xs font-medium text-primary hover:underline"
                    >
                      {showAll ? "收起明细" : `展开全部 ${rows.length} 期摊还计划`}
                    </button>
                  </div>
                )}
              </>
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
  const isDesktopLg = useIsDesktopLg();
  const [topbarSlotMounted, setTopbarSlotMounted] = useState(false);

  useEffect(() => {
    const sync = () => setTab(parseTabFromHash());
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent("yunshu:hub-subtab", { detail: { route: "recurring", tab } }),
    );
  }, [tab]);

  const handleTab = useCallback((next: RecurringTab) => {
    setTab(next);
    const desired = next === "subs" ? "#/recurring" : `#/recurring?tab=${next}`;
    if (location.hash !== desired) {
      history.replaceState(null, "", desired);
    }
  }, []);

  const subnavItems = useMemo<readonly TopbarSubnavItem[]>(
    () => [
      { id: "subs", label: "订阅与周期账", icon: Repeat, testId: "recurring-segment-subs" },
      { id: "loans", label: "账单与分期计划", icon: CalendarClock, testId: "recurring-segment-loans" },
      { id: "goals", label: "储蓄目标", icon: Target, testId: "recurring-segment-goals" },
    ],
    [],
  );

  useTopbarSubnav(
    isDesktopLg ? subnavItems : EMPTY_SUBNAV,
    tab,
    (next) => handleTab(next as RecurringTab),
    "周期与目标模块切换",
  );

  useEffect(() => {
    if (!isDesktopLg) {
      setTopbarSlotMounted(false);
      return;
    }
    const check = () => {
      setTopbarSlotMounted(Boolean(document.querySelector('[data-testid="topbar-subnav-slot"]')));
    };
    check();
    const raf = window.requestAnimationFrame(check);
    return () => window.cancelAnimationFrame(raf);
  }, [isDesktopLg, tab]);

  const showInlineSegment = !isDesktopLg || !topbarSlotMounted;

  return (
    <div className="flex flex-col gap-5" data-testid="recurring-hub-page">
      {showInlineSegment && (
        <div className={isDesktopLg ? "flex flex-wrap items-center justify-between gap-3" : "flex flex-wrap items-center justify-between gap-3 lg:hidden"}>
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
      )}

      <Suspense fallback={<Skeleton className="h-96 w-full rounded-2xl" />}>
        {tab === "subs" && <SubsPage />}
        {tab === "loans" && <LoanAmortizationPanel />}
        {tab === "goals" && <GoalsPage />}
      </Suspense>
    </div>
  );
}
