import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CalendarClock, Repeat, Target } from "@/lib/ink-icons";
import { Calculator } from "lucide-react";
import type { LoanScheduleRequest } from "@/mygo";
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
import { InstallmentVoucherBook } from "@/components/yunshu/recurring/InstallmentVoucherBook";
import { parseDisplayAmountToMinor } from "@/components/yunshu/balance/balance-service";
import { useGo, useWorkspace } from "@/lib/go";
import { useIsMobile } from "@/lib/use-mobile";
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

export interface BuildLoanScheduleParams {
  liabilityId: string;
  method: "equal_installment" | "equal_principal";
  principalMinor: number;
  annualRateBps: number;
  totalMonths: number;
  startDate: string;
  prepayMinor: number;
  prepayMonth: number;
  prepayMode: "shorten_term" | "reduce_payment";
}

/** 仅当提前还款金额 > 0 时才携带 prepayment_* 字段，避免初始 0 元状态触发参数校验报错。 */
export function buildLoanScheduleRequest(params: BuildLoanScheduleParams): LoanScheduleRequest {
  const req: LoanScheduleRequest = {
    liability_id: params.liabilityId !== "custom" ? params.liabilityId : undefined,
    method: params.method,
    principal_minor: params.principalMinor,
    annual_rate_bps: params.annualRateBps,
    total_months: params.totalMonths,
    start_date: params.startDate,
  };
  if (params.prepayMinor > 0) {
    req.prepayment_minor = params.prepayMinor;
    req.prepayment_month = params.prepayMonth;
    req.prepayment_mode = params.prepayMode;
  }
  return req;
}

function LoanAmortizationPanel() {
  const isMobile = useIsMobile();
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
  const [loading, setLoading] = useState(true);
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
    const delayMs = reqId === 1 ? 0 : 120;
    const runPreview = () => {
      setLoading(true);
      setError(null);
      const startDate =
        balanceSheet?.meta?.as_of?.slice(0, 10) || new Date().toISOString().slice(0, 10);
      BalanceSheet.previewLoanSchedule(
        buildLoanScheduleRequest({
          liabilityId: selectedLiabilityId,
          method,
          principalMinor,
          annualRateBps,
          totalMonths,
          startDate,
          prepayMinor,
          prepayMonth,
          prepayMode,
        }),
      )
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
    };
    if (delayMs === 0) {
      runPreview();
      return;
    }
    const timer = window.setTimeout(runPreview, delayMs);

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
  const parsedPrincipalForUi = parseDisplayAmountToMinor(principalStr, "CNY");
  const principalMinorForUi = parsedPrincipalForUi.ok ? (parsedPrincipalForUi.minor ?? 0) : 0;
  const parsedPrepayForUi = prepayStr.trim()
    ? parseDisplayAmountToMinor(prepayStr, "CNY")
    : { ok: true as const, minor: 0 };
  const prepayMinorForUi = parsedPrepayForUi.ok ? Math.max(0, parsedPrepayForUi.minor ?? 0) : 0;
  const prepayActive = prepayMinorForUi > 0;
  const totalMonthsForUi = Math.max(1, Math.min(600, Math.round(Number(monthsStr) || 12)));
  const prepayMonthForUi = Math.max(
    1,
    Math.min(totalMonthsForUi, Math.round(Number(prepayMonthStr) || 1)),
  );
  const selectedLiabilityName = useMemo(() => {
    if (selectedLiabilityId === "custom") return undefined;
    return loanLiabilities.find((l) => l.liability_id === selectedLiabilityId)?.name;
  }, [selectedLiabilityId, loanLiabilities]);

  return (
    <div className="flex flex-col gap-5" data-testid="loan-amortization-panel">
      <InstallmentVoucherBook
        result={result}
        loading={loading}
        currency="CNY"
        liabilityName={selectedLiabilityName}
        method={method}
        prepayActive={prepayActive}
        prepayMode={prepayMode}
        prepayMonth={prepayMonthForUi}
        prepayMinor={prepayMinorForUi}
        principalMinor={principalMinorForUi}
        onQuickPrepay={(amountYuan, nextMode) => {
          setPrepayMode(nextMode);
          setPrepayStr(amountYuan);
        }}
      />
      <div className="grid min-w-0 gap-4 lg:grid-cols-12" data-bento-grid="true">
        <SpatialCard variant="default" padding="hero" className="flex min-w-0 flex-col gap-4 lg:col-span-5">
          <div className="flex min-w-0 items-center gap-2">
            <Calculator className="size-4 shrink-0 text-primary" aria-hidden="true" />
            <h2 className="min-w-0 text-base font-semibold text-foreground">房贷 / 分期摊还与提前还款试算</h2>
          </div>

          {loanLiabilities.length > 0 && (
            <div className="flex min-w-0 flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">关联已有负债（可选）</label>
              <Select value={selectedLiabilityId} onValueChange={handleSelectLiability}>
                <SelectTrigger className="w-full min-w-0" data-testid="loan-liability-select">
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

          <div className="grid min-w-0 grid-cols-1 gap-3 min-[380px]:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">贷款本金（元）</label>
              <Input
                type="text"
                inputMode="decimal"
                value={principalStr}
                onChange={(e) => setPrincipalStr(e.target.value)}
              />
            </div>
            <div className="flex min-w-0 flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">年化利率（%）</label>
              <Input
                type="text"
                inputMode="decimal"
                value={rateStr}
                onChange={(e) => setRateStr(e.target.value)}
              />
            </div>
            <div className="flex min-w-0 flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">总期数（月）</label>
              <Input
                type="text"
                inputMode="numeric"
                value={monthsStr}
                onChange={(e) => setMonthsStr(e.target.value)}
              />
            </div>
            <div className="flex min-w-0 flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">还款方式</label>
              <Select value={method} onValueChange={(v) => setMethod(v as typeof method)}>
                <SelectTrigger className="w-full min-w-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="equal_installment">等额本息</SelectItem>
                  <SelectItem value="equal_principal">等额本金</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="ys-spatial-well flex min-w-0 flex-col gap-3 rounded-xl p-3">
            <div className="grid min-w-0 grid-cols-1 gap-3 min-[380px]:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-1.5">
                <label className="text-xs font-medium text-muted-foreground">模拟提前还款（元）</label>
                <Input
                  type="text"
                  inputMode="decimal"
                  value={prepayStr}
                  onChange={(e) => setPrepayStr(e.target.value)}
                  placeholder="0"
                />
              </div>
              <div className="flex min-w-0 flex-col gap-1.5">
                <label className="text-xs font-medium text-muted-foreground">第 N 期提前还</label>
                <Input
                  type="text"
                  inputMode="numeric"
                  value={prepayMonthStr}
                  onChange={(e) => setPrepayMonthStr(e.target.value)}
                />
              </div>
            </div>
            <div className="flex min-w-0 flex-col gap-1.5">
              <label className="text-xs font-medium text-muted-foreground">提前还款策略</label>
              <Select value={prepayMode} onValueChange={(v) => setPrepayMode(v as typeof prepayMode)}>
                <SelectTrigger className="w-full min-w-0" data-testid="loan-prepay-mode-select">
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

        <SpatialCard variant="hero" padding="hero" className="flex min-w-0 flex-col justify-between gap-4 lg:col-span-7">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 sm:divide-x sm:divide-border-hairline">
            <div className="flex min-w-0 flex-col gap-1 sm:pr-4">
              <span className="text-xs font-medium text-muted-foreground">首期月供</span>
              <span className="num text-xl leading-tight font-semibold tracking-tight whitespace-nowrap text-foreground">
                {firstPaymentMinor != null ? money(firstPaymentMinor, "CNY") : "—"}
              </span>
              <span className="text-2xs text-muted-foreground">
                {method === "equal_installment" ? "等额本息 · 逐月固定" : "等额本金 · 逐月递减"}
              </span>
            </div>
            <div className="flex min-w-0 flex-col gap-1 sm:px-4">
              <span className="text-xs font-medium text-muted-foreground">累计总利息</span>
              <span className="num text-xl leading-tight font-semibold tracking-tight whitespace-nowrap text-foreground">
                {result ? money(result.total_interest_minor, "CNY") : "—"}
              </span>
              <span className="num text-2xs text-muted-foreground">
                {result ? `共 ${result.actual_months} 期还清` : "输入本金后自动试算"}
              </span>
            </div>
            <div className="flex min-w-0 flex-col gap-1 sm:pl-4">
              <span className="text-xs font-medium text-muted-foreground">提前还款省息</span>
              <span
                className={
                  result && result.interest_saved_minor > 0
                    ? "num text-xl leading-tight font-semibold tracking-tight whitespace-nowrap text-positive"
                    : "num text-xl leading-tight font-semibold tracking-tight whitespace-nowrap text-muted-foreground"
                }
              >
                {result ? money(result.interest_saved_minor, "CNY") : "—"}
              </span>
              {savedMonths > 0 ? (
                <span className="num inline-flex items-center gap-1 text-2xs font-medium text-positive">
                  <CalendarClock className="size-3 shrink-0" aria-hidden="true" />
                  缩短 {savedMonths} 期
                </span>
              ) : (
                <span className="text-2xs text-muted-foreground">
                  {prepayActive ? "月供已按策略重算" : "未启用提前还款"}
                </span>
              )}
            </div>
          </div>

          {error && (
            <p role="alert" className="rounded-xl border border-negative/30 bg-negative-bg px-3 py-2 text-xs text-negative">
              试算失败：{error}
            </p>
          )}

          <div className="min-w-0 border-t border-border-hairline pt-3">
            {loading && !result ? (
              <Skeleton className="h-48 w-full rounded-xl" />
            ) : (
              <>
                {isMobile ? (
                  <ul className="divide-y divide-border-hairline" data-testid="loan-schedule-mobile-list">
                    {visibleRows.map((r) => (
                      <li key={r.month_index} className="flex flex-col gap-1.5 py-2.5 text-xs">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="num min-w-0 truncate font-medium text-foreground">
                            第 {r.month_index} 期
                            {r.due_date ? (
                              <span className="ml-1.5 text-2xs font-normal text-muted-foreground">{r.due_date}</span>
                            ) : null}
                          </span>
                          <span className="num shrink-0 text-sm font-semibold text-foreground">
                            {money(r.payment_minor, "CNY")}
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-2 text-2xs text-muted-foreground">
                          <div className="flex min-w-0 flex-col">
                            <span>本金</span>
                            <span className="num truncate font-medium text-foreground">
                              {money(r.principal_minor, "CNY")}
                            </span>
                          </div>
                          <div className="flex min-w-0 flex-col">
                            <span>利息</span>
                            <span className="num truncate text-foreground">
                              {money(r.interest_minor, "CNY")}
                            </span>
                          </div>
                          <div className="flex min-w-0 flex-col text-right">
                            <span>剩余本金</span>
                            <span className="num truncate text-foreground">
                              {money(r.remaining_principal_minor, "CNY")}
                            </span>
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-border-hairline text-2xs text-muted-foreground">
                          <th className="py-2 pr-3 font-medium whitespace-nowrap">期数 / 日期</th>
                          <th className="py-2 pr-3 text-right font-medium whitespace-nowrap">当期月供</th>
                          <th className="py-2 pr-3 text-right font-medium whitespace-nowrap">偿还本金</th>
                          <th className="py-2 pr-3 text-right font-medium whitespace-nowrap">支付利息</th>
                          <th className="py-2 text-right font-medium whitespace-nowrap">剩余本金</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-hairline">
                        {visibleRows.map((r) => (
                          <tr key={r.month_index} className="transition-colors hover:bg-muted/35">
                            <td className="num py-2.5 pr-3 whitespace-nowrap text-foreground">
                              <span className="font-medium">第 {r.month_index} 期</span>
                              {r.due_date ? (
                                <span className="ml-1.5 text-2xs text-muted-foreground">{r.due_date}</span>
                              ) : null}
                            </td>
                            <td className="num py-2.5 pr-3 text-right font-semibold whitespace-nowrap text-foreground">
                              {money(r.payment_minor, "CNY")}
                            </td>
                            <td className="num py-2.5 pr-3 text-right whitespace-nowrap text-foreground">
                              {money(r.principal_minor, "CNY")}
                            </td>
                            <td className="num py-2.5 pr-3 text-right whitespace-nowrap text-muted-foreground">
                              {money(r.interest_minor, "CNY")}
                            </td>
                            <td className="num py-2.5 text-right whitespace-nowrap text-muted-foreground">
                              {money(r.remaining_principal_minor, "CNY")}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {rows.length > 12 && (
                  <div className="pt-3 text-center">
                    <button
                      type="button"
                      onClick={() => setShowAll((v) => !v)}
                      className="min-h-9 cursor-pointer rounded-md px-3 py-1.5 text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
      { id: "subs", label: "订阅", icon: Repeat, testId: "recurring-segment-subs" },
      { id: "loans", label: "账单分期", icon: CalendarClock, testId: "recurring-segment-loans" },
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
              { value: "subs", label: "订阅", icon: Repeat },
              { value: "loans", label: "账单分期", icon: CalendarClock },
              { value: "goals", label: "储蓄目标", icon: Target },
            ]}
          />
        </div>
      )}

      <Suspense fallback={<Skeleton className="h-96 w-full rounded-2xl" />}>
        <div key={tab}>
          {tab === "subs" && <SubsPage />}
          {tab === "loans" && <LoanAmortizationPanel />}
          {tab === "goals" && <GoalsPage />}
        </div>
      </Suspense>
    </div>
  );
}
