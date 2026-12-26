import { useEffect, useMemo, useState } from "react";
import { CalendarClock, Scissors } from "@/lib/ink-icons";
import type { LoanScheduleResult, LoanScheduleRow } from "@/mygo";
import { ObjectSurface } from "@/components/yunshu/objects";
import { money } from "@/lib/format";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { cn } from "@/lib/utils";

export interface InstallmentVoucherStub {
  monthIndex: number;
  dueDate: string | null;
  paymentMinor: number | null;
  principalMinor: number | null;
  interestMinor: number | null;
  remainingPrincipalMinor: number | null;
  prepaymentMinor: number;
  torn: boolean;
  isPrepayPeriod: boolean;
  isFinalActive: boolean;
}

export interface InstallmentVoucherPlan {
  stubs: InstallmentVoucherStub[];
  originalMonths: number;
  actualMonths: number;
  savedMonths: number;
  interestSavedMinor: number;
  hiddenLeadingCount: number;
  hiddenTornCount: number;
  visibleActiveCount: number;
  visibleTornCount: number;
}

export interface BuildInstallmentVoucherPlanOptions {
  maxVisible?: number;
  prepayActive?: boolean;
  prepayMonth?: number;
}

/**
 * 将摊还试算结果映射为可物理撕离的横向还款券存根窗口：
 * - 期数 <= maxVisible（默认 12）时逐期完整映射；
 * - 长周期房贷（如 360 期）锚定尾段与撕离边界，左侧以「前 N 期已装订」承接，右侧清晰呈现物理撕离存根。
 */
export function buildInstallmentVoucherPlan(
  result: LoanScheduleResult | null,
  options: BuildInstallmentVoucherPlanOptions = {},
): InstallmentVoucherPlan {
  const maxVisible = Math.max(4, Math.min(18, Math.round(options.maxVisible ?? 12)));
  const prepayActive = Boolean(options.prepayActive);
  const prepayMonth = options.prepayMonth ?? 0;

  if (!result) {
    return {
      stubs: [],
      originalMonths: 0,
      actualMonths: 0,
      savedMonths: 0,
      interestSavedMinor: 0,
      hiddenLeadingCount: 0,
      hiddenTornCount: 0,
      visibleActiveCount: 0,
      visibleTornCount: 0,
    };
  }

  const schedule = result.schedule ?? [];
  const originalSchedule = result.original_schedule ?? [];
  const originalMonths = Math.max(
    0,
    Math.round(result.original_months || originalSchedule.length || schedule.length),
  );
  const actualMonths = Math.max(
    0,
    Math.min(originalMonths, Math.round(result.actual_months || schedule.length)),
  );
  const savedMonths = Math.max(0, originalMonths - actualMonths);
  const interestSavedMinor = Math.max(0, result.interest_saved_minor ?? 0);

  if (originalMonths === 0) {
    return {
      stubs: [],
      originalMonths: 0,
      actualMonths: 0,
      savedMonths: 0,
      interestSavedMinor,
      hiddenLeadingCount: 0,
      hiddenTornCount: 0,
      visibleActiveCount: 0,
      visibleTornCount: 0,
    };
  }

  const actualByMonth = new Map<number, LoanScheduleRow>();
  for (const row of schedule) {
    actualByMonth.set(row.month_index, row);
  }
  const originalByMonth = new Map<number, LoanScheduleRow>();
  for (const row of originalSchedule) {
    originalByMonth.set(row.month_index, row);
  }

  const fallbackPaymentMinor =
    originalSchedule[originalSchedule.length - 1]?.payment_minor ??
    schedule[schedule.length - 1]?.payment_minor ??
    schedule[0]?.payment_minor ??
    null;

  let activeStart = 1;
  let visibleActiveCount = actualMonths;
  let visibleTornCount = savedMonths;
  let hiddenLeadingCount = 0;
  let hiddenTornCount = 0;

  if (originalMonths > maxVisible) {
    if (savedMonths === 0) {
      visibleActiveCount = Math.min(actualMonths, maxVisible);
      activeStart = Math.max(1, actualMonths - visibleActiveCount + 1);
      hiddenLeadingCount = Math.max(0, activeStart - 1);
      visibleTornCount = 0;
      hiddenTornCount = 0;
    } else {
      const minActiveSlots = Math.min(actualMonths, Math.max(3, Math.floor(maxVisible / 2) - 1));
      visibleTornCount = Math.min(savedMonths, maxVisible - minActiveSlots);
      visibleActiveCount = Math.min(actualMonths, maxVisible - visibleTornCount);
      activeStart = Math.max(1, actualMonths - visibleActiveCount + 1);
      hiddenLeadingCount = Math.max(0, activeStart - 1);
      hiddenTornCount = Math.max(0, savedMonths - visibleTornCount);
    }
  }

  const stubs: InstallmentVoucherStub[] = [];

  for (let m = activeStart; m < activeStart + visibleActiveCount; m += 1) {
    const row = actualByMonth.get(m);
    stubs.push({
      monthIndex: m,
      dueDate: row?.due_date || null,
      paymentMinor: row?.payment_minor ?? null,
      principalMinor: row?.principal_minor ?? null,
      interestMinor: row?.interest_minor ?? null,
      remainingPrincipalMinor: row?.remaining_principal_minor ?? null,
      prepaymentMinor: row?.prepayment_minor ?? 0,
      torn: false,
      isPrepayPeriod: (row?.prepayment_minor ?? 0) > 0 || (prepayActive && prepayMonth === m),
      isFinalActive: m === actualMonths,
    });
  }

  for (let m = actualMonths + 1; m <= actualMonths + visibleTornCount; m += 1) {
    const orig = originalByMonth.get(m);
    stubs.push({
      monthIndex: m,
      dueDate: orig?.due_date || null,
      paymentMinor: orig?.payment_minor ?? fallbackPaymentMinor,
      principalMinor: orig?.principal_minor ?? null,
      interestMinor: orig?.interest_minor ?? null,
      remainingPrincipalMinor: orig?.remaining_principal_minor ?? null,
      prepaymentMinor: 0,
      torn: true,
      isPrepayPeriod: false,
      isFinalActive: false,
    });
  }

  return {
    stubs,
    originalMonths,
    actualMonths,
    savedMonths,
    interestSavedMinor,
    hiddenLeadingCount,
    hiddenTornCount,
    visibleActiveCount,
    visibleTornCount,
  };
}

function formatShortPeriod(stub: InstallmentVoucherStub): string {
  if (stub.dueDate && stub.dueDate.length >= 7) {
    return `${stub.dueDate.slice(2, 4)}.${stub.dueDate.slice(5, 7)}`;
  }
  return `第${stub.monthIndex}期`;
}

function formatStubMoney(
  minor: number | null,
  currency: string,
  masked: boolean,
  whole = true,
): string {
  if (minor == null || !Number.isSafeInteger(minor)) return "—";
  if (masked) return PRIVACY_MASK_TEXT;
  return money(minor, currency, whole ? { whole: true } : undefined);
}

export interface InstallmentVoucherBookProps {
  result: LoanScheduleResult | null;
  loading?: boolean;
  currency?: string;
  liabilityName?: string;
  method?: "equal_installment" | "equal_principal";
  prepayActive?: boolean;
  prepayMode?: "shorten_term" | "reduce_payment";
  prepayMonth?: number;
  prepayMinor?: number;
  principalMinor?: number;
  /** 可选快捷提前还款试算回调（传入元字符串与策略），与下方计算器保持单一真源 */
  onQuickPrepay?: (amountYuan: string, mode: "shorten_term" | "reduce_payment") => void;
  /** 可选覆盖隐私遮罩状态（单测用；默认读取 usePrivacy()） */
  masked?: boolean;
  className?: string;
}

/**
 * UI-SYSTEM-V4 Wave 2 分期主角器物：「撕票式还款券簿」。
 *
 * - 宣纸材质（`ObjectSurface material="paper"`）+ 左侧麻布装订脊（`.ys-linen-spine-edge`）+ 横向齿孔存根（`.ys-voucher-stub`）。
 * - 模拟提前还款缩短年限时，尾段被免除的还款券存根触发 `.is-torn` / `data-torn="true"` 物理撕离倾斜淡出；
 *   在 `data-motion="reduced"` / `prefers-reduced-motion: reduce` 下由 `objects.css` 自动退化为无位移瞬切态。
 */
export function InstallmentVoucherBook({
  result,
  loading = false,
  currency = "CNY",
  liabilityName,
  method = "equal_installment",
  prepayActive = false,
  prepayMode = "shorten_term",
  prepayMonth = 24,
  prepayMinor = 0,
  principalMinor = 0,
  onQuickPrepay,
  masked: maskedProp,
  className,
}: InstallmentVoucherBookProps) {
  const { masked: privacyMasked } = usePrivacy();
  const masked = maskedProp ?? privacyMasked;

  const plan = useMemo(
    () =>
      buildInstallmentVoucherPlan(result, {
        maxVisible: 12,
        prepayActive,
        prepayMonth,
      }),
    [result, prepayActive, prepayMonth],
  );

  const defaultSelectedMonth = useMemo(() => {
    if (plan.stubs.length === 0) return null;
    if (plan.savedMonths > 0) {
      const firstTorn = plan.stubs.find((s) => s.torn);
      if (firstTorn) return firstTorn.monthIndex;
    }
    const lastActive = [...plan.stubs].reverse().find((s) => !s.torn);
    return lastActive?.monthIndex ?? plan.stubs[0]!.monthIndex;
  }, [plan]);

  const [selectedMonth, setSelectedMonth] = useState<number | null>(defaultSelectedMonth);

  useEffect(() => {
    if (
      selectedMonth == null ||
      !plan.stubs.some((s) => s.monthIndex === selectedMonth)
    ) {
      setSelectedMonth(defaultSelectedMonth);
    }
  }, [plan.stubs, selectedMonth, defaultSelectedMonth]);

  const activeStub = useMemo(
    () =>
      plan.stubs.find((s) => s.monthIndex === selectedMonth) ??
      plan.stubs.find((s) => s.monthIndex === defaultSelectedMonth) ??
      null,
    [plan.stubs, selectedMonth, defaultSelectedMonth],
  );

  const savedInterestText = formatStubMoney(plan.interestSavedMinor, currency, masked, false);
  const hasSavedPeriods = plan.savedMonths > 0;
  const hasSavedInterest = plan.interestSavedMinor > 0;

  const quickPresets = useMemo(() => {
    if (!onQuickPrepay || principalMinor <= 0) return [];
    const principalYuan = Math.floor(principalMinor / 100);
    const step1 = principalYuan >= 200000 ? 100000 : Math.max(1000, Math.round(principalYuan * 0.1 / 1000) * 1000);
    const step2 = principalYuan >= 400000 ? 200000 : Math.max(step1 * 2, Math.round(principalYuan * 0.25 / 1000) * 1000);
    const candidates = [
      { label: "不提前还", yuan: 0 },
      ...(step1 > 0 && step1 < principalYuan ? [{ label: `提前 ${step1 >= 10000 ? `${Math.round(step1 / 10000)} 万` : `¥${step1}`}`, yuan: step1 }] : []),
      ...(step2 > step1 && step2 < principalYuan ? [{ label: `提前 ${step2 >= 10000 ? `${Math.round(step2 / 10000)} 万` : `¥${step2}`}`, yuan: step2 }] : []),
    ];
    return candidates;
  }, [onQuickPrepay, principalMinor]);

  return (
    <ObjectSurface
      material="paper"
      data-testid="installment-voucher-book"
      data-saved-months={plan.savedMonths}
      data-torn-count={plan.visibleTornCount}
      className={cn(
        "ys-linen-spine-edge flex min-w-0 max-w-full flex-col gap-3 p-4 sm:p-5",
        className,
      )}
    >
      {/* 宋版双线眉栏 */}
      <div className="relative z-1 flex flex-wrap items-start justify-between gap-3 border-b-[3px] border-double border-[var(--folio-rule-strong)] pb-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className="ys-ed-seal-square"
            data-testid="voucher-book-seal"
            aria-hidden="true"
          >
            {hasSavedPeriods ? "省期" : "券簿"}
          </span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2 className="truncate font-[family-name:var(--font-folio-serif)] text-sm font-semibold text-foreground sm:text-base">
                撕票式还款券簿
              </h2>
              {liabilityName && (
                <span className="inline-flex max-w-44 truncate rounded-full border border-[var(--folio-rule)] bg-card/75 px-2 py-0.5 text-2xs font-medium text-muted-foreground">
                  {liabilityName}
                </span>
              )}
              <span className="text-2xs text-muted-foreground">
                {method === "equal_installment" ? "等额本息" : "等额本金"}
              </span>
            </div>
            <p className="num text-xs text-muted-foreground">
              {plan.originalMonths === 0
                ? "输入贷款本金与期数后自动装订还款券"
                : hasSavedPeriods
                  ? `原 ${plan.originalMonths} 期 → 现 ${plan.actualMonths} 期 · 尾段已沿齿孔撕离 ${plan.savedMonths} 张还款券`
                  : prepayActive && prepayMode === "reduce_payment"
                    ? `共 ${plan.actualMonths} 期不变 · 提前还款后各期月供已调降`
                    : `共 ${plan.originalMonths} 期 · 模拟缩短年限的提前还款，尾段券根将沿齿孔撕离`}
            </p>
          </div>
        </div>

        <div
          data-testid="voucher-saved-summary"
          className={cn(
            "num inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium",
            hasSavedPeriods || hasSavedInterest
              ? "border-positive/35 bg-positive-bg text-positive"
              : "border-[var(--folio-rule)] bg-card/80 text-muted-foreground",
          )}
        >
          {hasSavedPeriods ? (
            <>
              <Scissors className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              <span>
                缩短 {plan.savedMonths} 期 · 省息 {savedInterestText}
              </span>
            </>
          ) : hasSavedInterest ? (
            <>
              <CalendarClock className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              <span>期数不变 · 省息 {savedInterestText}</span>
            </>
          ) : (
            <span>保留全部 {plan.originalMonths} 期</span>
          )}
        </div>
      </div>

      {/* 横向齿孔还款券存根带 */}
      {loading && plan.stubs.length === 0 ? (
        <div
          aria-busy="true"
          className="relative z-1 flex min-h-28 items-center justify-center rounded-lg border border-dashed border-[var(--folio-rule)] text-xs text-muted-foreground"
        >
          正在装订还款券簿…
        </div>
      ) : plan.stubs.length === 0 ? (
        <div
          data-testid="voucher-book-empty"
          className="relative z-1 flex min-h-24 items-center justify-center rounded-lg border border-dashed border-[var(--folio-rule)] px-4 py-5 text-center text-xs text-muted-foreground"
        >
          在下方输入贷款本金、年化利率与总期数，即可生成可交互撕票的还款券簿。
        </div>
      ) : (
        <div
          role="group"
          aria-label="分期还款券存根，点按可核对单期明细"
          data-testid="voucher-strip"
          data-mobile-scroll="installment-voucher-strip"
          className="relative z-1 flex min-w-0 items-stretch gap-1.5 overflow-x-auto pt-1 pb-8"
        >
          {plan.hiddenLeadingCount > 0 && (
            <div
              data-testid="voucher-leading-stack"
              className="flex min-h-24 w-14 shrink-0 flex-col items-center justify-between rounded-md border border-[var(--linen-deboss)] bg-[var(--linen-bg)] px-1.5 py-2 text-center text-[var(--linen-ink)]"
              title={`前 ${plan.hiddenLeadingCount} 期已装订在券簿前段`}
            >
              <span className="text-2xs opacity-80">前段</span>
              <span className="num text-xs font-semibold">{plan.hiddenLeadingCount} 期</span>
              <span className="text-2xs opacity-75">已装订</span>
            </div>
          )}

          {plan.stubs.map((stub) => {
            const isSelected = activeStub?.monthIndex === stub.monthIndex;
            const amountShort = formatStubMoney(stub.paymentMinor, currency, masked, true);
            const periodLabel = formatShortPeriod(stub);
            const ariaDesc = stub.torn
              ? `第 ${stub.monthIndex} 期还款券，已随提前还款撕离免还`
              : `第 ${stub.monthIndex} 期还款券，${periodLabel}，月供 ${amountShort}`;

            return (
              <button
                key={stub.monthIndex}
                type="button"
                data-testid={`voucher-stub-${stub.monthIndex}`}
                data-torn={stub.torn ? "true" : undefined}
                data-prepay-mark={stub.isPrepayPeriod ? "true" : undefined}
                data-selected={isSelected ? "true" : undefined}
                aria-pressed={isSelected}
                aria-label={ariaDesc}
                onClick={() => setSelectedMonth(stub.monthIndex)}
                className={cn(
                  "ys-voucher-stub relative flex min-h-24 w-[66px] shrink-0 cursor-pointer flex-col items-center justify-between px-1.5 py-2 text-center focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:w-[72px]",
                  stub.torn && "is-torn",
                  isSelected && !stub.torn && "ring-2 ring-primary/60",
                  isSelected && stub.torn && "ring-1 ring-[var(--seal-ink)]",
                  stub.isPrepayPeriod && !stub.torn && "border-t-2 border-t-[var(--seal-ink)]",
                )}
              >
                <span className="num text-2xs font-medium text-muted-foreground">
                  {String(stub.monthIndex).padStart(2, "0")}
                </span>
                <span className="flex flex-col items-center gap-0.5">
                  <span className="num text-2xs text-foreground/85">{periodLabel}</span>
                  {stub.torn ? (
                    <span className="text-2xs font-semibold text-[var(--seal-ink)]">已撕</span>
                  ) : stub.isPrepayPeriod ? (
                    <span className="text-2xs font-semibold text-[var(--seal-ink)]">提前</span>
                  ) : stub.isFinalActive && hasSavedPeriods ? (
                    <span className="text-2xs font-semibold text-positive">终期</span>
                  ) : null}
                </span>
                <span className="num max-w-full truncate text-2xs font-semibold text-foreground">
                  {amountShort}
                </span>
              </button>
            );
          })}

          {plan.hiddenTornCount > 0 && (
            <div
              data-testid="voucher-torn-overflow"
              data-torn="true"
              className="ys-voucher-stub is-torn flex min-h-24 w-16 shrink-0 flex-col items-center justify-center gap-1 px-1.5 py-2 text-center"
              aria-label={`另有 ${plan.hiddenTornCount} 期一并撕离免还`}
            >
              <span className="num text-xs font-semibold text-[var(--seal-ink)]">
                +{plan.hiddenTornCount}
              </span>
              <span className="text-2xs text-muted-foreground">期已撕</span>
            </div>
          )}
        </div>
      )}

      {/* 底部选中券面核对行 + 快捷试算按钮 */}
      <div className="relative z-1 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--folio-rule)] pt-2.5 text-xs">
        <div
          data-testid="voucher-selected-detail"
          className="num min-w-0 flex-1 text-2xs leading-relaxed text-muted-foreground"
        >
          {activeStub ? (
            activeStub.torn ? (
              <span>
                第 {activeStub.monthIndex} 期还款券已随提前还款方案撕离免还 · 累计缩短{" "}
                <strong className="font-semibold text-positive">{plan.savedMonths} 期</strong>
                ，省息{" "}
                <strong className="font-semibold text-positive">{savedInterestText}</strong>
              </span>
            ) : (
              <span>
                第 <strong className="font-semibold text-foreground">{activeStub.monthIndex}</strong> 期
                {activeStub.dueDate ? `（${activeStub.dueDate}）` : ""} · 月供{" "}
                <strong className="font-semibold text-foreground">
                  {formatStubMoney(activeStub.paymentMinor, currency, masked, false)}
                </strong>
                {activeStub.principalMinor != null && (
                  <> · 本金 {formatStubMoney(activeStub.principalMinor, currency, masked, false)}</>
                )}
                {activeStub.interestMinor != null && (
                  <> · 利息 {formatStubMoney(activeStub.interestMinor, currency, masked, false)}</>
                )}
                {activeStub.remainingPrincipalMinor != null && (
                  <> · 剩余本金 {formatStubMoney(activeStub.remainingPrincipalMinor, currency, masked, false)}</>
                )}
              </span>
            )
          ) : (
            <span>点按任意存根核对单期本息构成</span>
          )}
        </div>

        {quickPresets.length > 0 && onQuickPrepay && (
          <div
            role="group"
            aria-label="快捷提前还款撕票试算"
            data-testid="voucher-quick-presets"
            className="flex flex-wrap items-center gap-1.5"
          >
            {quickPresets.map((preset) => {
              const targetMinor = preset.yuan * 100;
              const isCurrent =
                preset.yuan === 0
                  ? prepayMinor === 0
                  : prepayMinor === targetMinor && prepayMode === "shorten_term";
              return (
                <button
                  key={preset.yuan}
                  type="button"
                  aria-pressed={isCurrent}
                  data-testid={`voucher-preset-${preset.yuan}`}
                  onClick={() => onQuickPrepay(String(preset.yuan), "shorten_term")}
                  className={cn(
                    "inline-flex min-h-7 cursor-pointer items-center rounded-full border px-2.5 py-0.5 text-2xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    isCurrent
                      ? "border-[var(--folio-seal)] bg-[var(--folio-quote-bg)] text-[var(--folio-seal)]"
                      : "border-[var(--folio-rule)] bg-card/80 text-muted-foreground hover:border-primary/40 hover:text-foreground",
                  )}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </ObjectSurface>
  );
}
