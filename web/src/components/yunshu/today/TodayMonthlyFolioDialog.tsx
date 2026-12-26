import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, Copy } from "@/lib/ink-icons";
import { Button } from "@/components/ui/button";
import { FolioFullscreenDialog, type FolioEdition, type FolioDocumentMeta } from "@/components/yunshu/folio";
import type { BudgetStatusReport, LedgerTodayPayload, ReviewTotals } from "@/mygo";
import { spanLabel, type CoverageSummary } from "@/lib/coverage-summary";
import { mmdd, money, percent } from "@/lib/format";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { paceVerdict, pendingSummary } from "@/lib/today-pace";

export type TodayFolioState = "complete" | "partial" | "empty" | "error";

export interface TodayMonthlyFolioInput {
  state: TodayFolioState;
  asOf?: string;
  data: LedgerTodayPayload | null;
  totals?: ReviewTotals;
  coverageSummary: CoverageSummary;
  budget?: BudgetStatusReport | null;
  staleValuationsCount?: number;
  masked?: boolean;
}

export interface TodayMonthlyFolioOutput {
  markdown: string;
  meta: FolioDocumentMeta;
}

const MONTH_SEAL_LABELS: readonly string[] = [
  "一月",
  "二月",
  "三月",
  "四月",
  "五月",
  "六月",
  "七月",
  "八月",
  "九月",
  "十月",
  "十一月",
  "十二月",
];

/** 将 YYYY-MM 或 YYYY-MM-DD 转为宋版朱砂月令印文（一月–十二月），缺失时回退「本月」。 */
export function chineseMonthSeal(ymd: string | undefined): string {
  if (!ymd || ymd.length < 7) return "本月";
  const monthNum = Number(ymd.slice(5, 7));
  if (!Number.isInteger(monthNum) || monthNum < 1 || monthNum > 12) return "本月";
  return MONTH_SEAL_LABELS[monthNum - 1] ?? "本月";
}

function sanitizeCell(raw: string | null | undefined, fallback = "—"): string {
  const cleaned = (raw ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\|/g, "／")
    .trim();
  return cleaned || fallback;
}

function formatAmount(
  minor: number | null | undefined,
  currency: string,
  masked: boolean,
  opts?: { sign?: boolean },
): string {
  if (minor == null || !Number.isSafeInteger(minor)) return "—";
  if (masked) return PRIVACY_MASK_TEXT;
  return money(minor, currency, opts);
}

/**
 * 严格基于已加载的 Today 状态合成「本月复盘成册」宋版 Markdown 与书册元信息：
 * 绝不编造任何数值、分类或预测；隐私遮罩开启时全部金额替换为 ••••。
 */
export function buildTodayMonthlyFolioMarkdown(
  input: TodayMonthlyFolioInput,
): TodayMonthlyFolioOutput {
  const {
    state,
    asOf,
    data,
    totals,
    coverageSummary,
    budget = null,
    staleValuationsCount = 0,
    masked = false,
  } = input;

  const effectiveDate = asOf?.slice(0, 10) || coverageSummary.asOfDate || "";
  const yearStr = effectiveDate.length >= 4 ? effectiveDate.slice(0, 4) : "";
  const monthNum = effectiveDate.length >= 7 ? Number(effectiveDate.slice(5, 7)) : NaN;
  const hasYearMonth = Boolean(yearStr) && Number.isInteger(monthNum) && monthNum >= 1 && monthNum <= 12;

  const monthHeading = hasYearMonth
    ? `${yearStr} 年 ${monthNum} 月`
    : sanitizeCell(data?.period_label, "本月");
  const issueCode = hasYearMonth ? effectiveDate.slice(0, 7) : "本月";
  const stampArc = hasYearMonth
    ? `${yearStr}.${String(monthNum).padStart(2, "0")}`
    : undefined;

  const currency = data?.mtd.currency || "CNY";
  const readable = state !== "empty" && state !== "error" && data != null;
  const hasGaps = coverageSummary.month.gaps > 0;
  const confirmedCount = readable ? (data.mtd.entry_count ?? 0) : 0;
  const mtdMinor = readable ? data.mtd.total_minor : null;
  const mtdText = formatAmount(mtdMinor, currency, masked);

  const pace = paceVerdict(data?.comparison, {
    available: readable && mtdMinor != null,
    hasCoverageGap: hasGaps,
    currency,
    hideAmounts: masked,
  });

  const pending = pendingSummary(data?.pending, readable, {
    currency,
    hideAmounts: masked,
  });
  const pendingCount = readable && !data.pending.cleared ? data.pending.count : 0;

  const monthDaily = (data?.daily ?? []).filter(
    (p) => !coverageSummary.monthStart || p.business_date >= coverageSummary.monthStart,
  );
  const observedDays = monthDaily.filter((p) => p.state === "observed" && p.amount_minor != null);
  const positiveSpendDays = observedDays.filter((p) => (p.amount_minor ?? 0) > 0);
  const observedAvgMinor =
    observedDays.length > 0
      ? Math.round(
          observedDays.reduce((acc, p) => acc + (p.amount_minor ?? 0), 0) / observedDays.length,
        )
      : null;
  const peakDay =
    positiveSpendDays.length > 0
      ? [...positiveSpendDays].sort(
          (a, b) =>
            (b.amount_minor ?? 0) - (a.amount_minor ?? 0) ||
            b.business_date.localeCompare(a.business_date),
        )[0]
      : null;

  const coverageValue =
    coverageSummary.month.elapsed > 0
      ? `${coverageSummary.month.covered}/${coverageSummary.month.elapsed} 天`
      : "—";
  const coverageDelta =
    state === "error"
      ? "覆盖状态读取失败"
      : coverageSummary.groups.length === 0
        ? "尚未接入账单来源"
        : hasGaps
          ? `存在 ${coverageSummary.month.gaps} 天缺口`
          : coverageSummary.lagging.length > 0
            ? `${coverageSummary.lagging.length} 源待同步`
            : "本月来源已覆盖";
  const coverageTone =
    state === "error" || hasGaps || coverageSummary.lagging.length > 0
      ? "warn"
      : coverageSummary.groups.length > 0
        ? "pos"
        : "neutral";

  const mtdDelta =
    state === "error"
      ? "读取失败"
      : !readable
        ? "尚未入账"
        : mtdMinor == null
          ? "总额暂不合计"
          : `${confirmedCount} 笔支出及退款`;

  const pendingTone = !readable ? "neutral" : pending.waiting ? "warn" : "pos";

  const summaryLine =
    state === "error"
      ? "本月账本读取失败，暂不生成金额统计，请返回总览重试。"
      : !readable
        ? "当前月份尚未录得已确认账目，导入账单或记下首笔后即可自动成册。"
        : [
            `截至 ${effectiveDate || monthHeading}`,
            mtdMinor != null ? `本月已确认净支出 ${mtdText}（${confirmedCount} 笔）` : "本月已确认净支出暂不合计",
            `来源覆盖 ${coverageValue}`,
            pace.headline,
          ].join("，") + "。";

  const refs = coverageSummary.groups.map((g) => sanitizeCell(g.name));

  const meta: FolioDocumentMeta = {
    title: `${monthHeading} · 月度账册复盘`,
    kind: "月度账册",
    issue: issueCode,
    summary: summaryLine,
    ...(refs.length > 0 ? { refs } : {}),
    ...(asOf ? { updatedAt: asOf } : {}),
  };

  const lines: string[] = [];

  // 第一章：本月总览与支出节奏
  lines.push("## 本月总览与支出节奏");
  lines.push("");
  lines.push(":::kpi");
  lines.push(`本月净支出 | ${mtdText} | ${mtdDelta} | neutral`);
  lines.push(`来源覆盖进度 | ${coverageValue} | ${coverageDelta} | ${coverageTone}`);
  lines.push(`待核对账目 | ${pending.value} | ${sanitizeCell(pending.note)} | ${pendingTone}`);
  lines.push(":::");
  lines.push("");

  if (state === "error") {
    lines.push("当前未能从本地账本读取本月统计数据，书册仅保留安全占位，未作任何估算。");
  } else if (!readable) {
    lines.push("本月尚未导入外部账单或手工记账。完成首笔记录并确认后，本册将按真实已确认口径自动编排支出节奏与分类明细。");
  } else {
    const narrativeParts: string[] = [];
    if (mtdMinor != null) {
      narrativeParts.push(
        `截至 ${effectiveDate || monthHeading}，本月已确认 ${confirmedCount} 笔支出及退款，合计净支出 ${mtdText}。`,
      );
    } else {
      narrativeParts.push(
        `截至 ${effectiveDate || monthHeading}，本月净支出暂不可用。`,
      );
    }
    if (observedDays.length > 0 && observedAvgMinor != null) {
      narrativeParts.push(
        `有支出或退款的 ${observedDays.length} 天，日均净支出 ${formatAmount(observedAvgMinor, currency, masked)}。`,
      );
    }
    if (peakDay) {
      narrativeParts.push(
        `净支出最高的一天是 ${mmdd(peakDay.business_date)}，共 ${formatAmount(peakDay.amount_minor, currency, masked)}（${peakDay.entry_count} 笔）。`,
      );
    }
    lines.push(narrativeParts.join(""));
    if (totals && mtdMinor != null) {
      const amount = (value: number) => formatAmount(value, currency, masked);
      lines.push("", "### 收支结算单", "", "| 项目 | 金额 |", "| --- | ---: |",
        `| 收入（${totals.income_count} 笔） | ${amount(totals.income_minor)} |`,
        `| 支出 | ${amount(totals.expense_minor)} |`,
        `| 退款 | ${amount(totals.refund_minor)} |`,
        `| 收支结余 | ${amount(totals.balance_minor)} |`);
    }
  }
  lines.push("");

  lines.push(":::pullquote");
  lines.push(pace.detail ? `${pace.headline} —— ${pace.detail}` : pace.headline);
  lines.push(":::");
  lines.push("");

  if (budget?.overall) {
    const overall = budget.overall;
    const budgetCurrency = overall.currency || currency;
    const usagePct = `${(overall.usage_bp / 100).toFixed(1)}%`;
    const budgetStatusText =
      overall.status === "exceeded"
        ? "已超出本月预算"
        : overall.status === "warning"
          ? "已接近预算上限"
          : "处于预算控制区间";
    const effectiveLimitMinor = overall.effective_limit_minor || overall.limit_minor;
    lines.push(
      `本月总预算执行至 **${usagePct}**（${budgetStatusText}）：已用 ${formatAmount(overall.spent_minor, budgetCurrency, masked)}，预算额度 ${formatAmount(effectiveLimitMinor, budgetCurrency, masked)}，剩余 ${formatAmount(overall.remaining_minor, budgetCurrency, masked)}。`,
    );
    lines.push("");
  }

  // 第二章：分类支出构成（Booktabs 三线账册表）
  lines.push("## 分类支出构成");
  lines.push("");

  const activeCategories = readable
    ? [...(data.categories ?? [])]
        .filter((c) => c.entry_count > 0 || c.amount_minor !== 0)
        .sort((a, b) => b.amount_minor - a.amount_minor || b.entry_count - a.entry_count)
    : [];

  if (activeCategories.length === 0) {
    lines.push("本月暂无已确认的分类支出记录。");
  } else {
    const topCategories = activeCategories.slice(0, 10);
    lines.push("| 分类 | 净支出 | 占比 | 笔数 | 较上月同期 |");
    lines.push("| --- | ---: | ---: | ---: | ---: |");
    for (const cat of topCategories) {
      const shareStr = cat.share != null && (mtdMinor ?? 0) > 0 && cat.share >= 0 && Number.isFinite(cat.share)
        ? percent(cat.share, 1) : "—";
      const deltaStr =
        cat.delta_minor != null && Number.isSafeInteger(cat.delta_minor)
          ? formatAmount(cat.delta_minor, currency, masked, { sign: true })
          : "—";
      lines.push(
        `| ${sanitizeCell(cat.name, "未分类")} | ${formatAmount(cat.amount_minor, currency, masked)} | ${shareStr} | ${cat.entry_count} 笔 | ${deltaStr} |`,
      );
    }
    if (activeCategories.length > topCategories.length) {
      lines.push("");
      lines.push(`另有 ${activeCategories.length - topCategories.length} 个小额分类未展开列示。`);
    }
  }
  lines.push("");

  // 第三章：每日节奏与来源核验
  lines.push("## 每日节奏与来源核验");
  lines.push("");

  if (positiveSpendDays.length > 0) {
    const topDays = [...positiveSpendDays]
      .sort(
        (a, b) =>
          (b.amount_minor ?? 0) - (a.amount_minor ?? 0) ||
          b.business_date.localeCompare(a.business_date),
      )
      .slice(0, 6);
    lines.push("### 本月重点支出日");
    lines.push("");
    lines.push("| 业务日 | 当日净支出 | 入账笔数 |");
    lines.push("| --- | ---: | ---: |");
    for (const pt of topDays) {
      lines.push(
        `| ${sanitizeCell(pt.business_date)} | ${formatAmount(pt.amount_minor, currency, masked)} | ${pt.entry_count} 笔 |`,
      );
    }
    lines.push("");
  }

  if (coverageSummary.groups.length > 0) {
    lines.push("### 数据来源与覆盖口径");
    lines.push("");
    lines.push("| 来源 | 类型 | 覆盖状态 |");
    lines.push("| --- | --- | --- |");
    for (const group of coverageSummary.groups) {
      const kindLabel = group.kind === "manual" ? "手工记账" : "导入 / 同步";
      const statusText =
        group.kind === "manual"
          ? `已记 ${group.manualDays} 天`
          : group.lagging && group.until
            ? `截至 ${mmdd(group.until)}（滞后 ${group.lagDays} 天）`
            : group.until
              ? `截至 ${mmdd(group.until)}`
              : "正常";
      lines.push(`| ${sanitizeCell(group.name)} | ${kindLabel} | ${statusText} |`);
    }
    lines.push("");
  } else {
    lines.push("当前尚未接入外部账单来源，可在设置中导入账单或开启同步。");
    lines.push("");
  }

  const alerts: string[] = [];
  if (totals?.missing_fx_count) alerts.push(`${totals.missing_fx_count} 笔缺少汇率，未计入合计。`);
  if (totals && totals.transfer_count + totals.excluded_count > 0) {
    alerts.push(`另有 ${totals.transfer_count} 笔转账、${totals.excluded_count} 笔不计入。`);
  }
  if (coverageSummary.currentGaps.length > 0) {
    const spans = coverageSummary.currentGaps.slice(0, 3).map(spanLabel).join("、");
    alerts.push(`本月来源未完整覆盖（${spans}），合计只包含已确认且可折算的记录。`);
  }
  if (coverageSummary.comparisonGaps.length > 0) {
    const spans = coverageSummary.comparisonGaps.slice(0, 3).map(spanLabel).join("、");
    alerts.push(`上月同期存在缺口（${spans}），环比仅供参考。`);
  }
  if (coverageSummary.lagging.length > 0) {
    const laggingText = coverageSummary.lagging
      .slice(0, 3)
      .map((g) => (g.until ? `${sanitizeCell(g.name)}（至 ${mmdd(g.until)}）` : sanitizeCell(g.name)))
      .join("、");
    alerts.push(`以下来源尚待同步：${laggingText}。`);
  }
  if (pendingCount > 0) {
    alerts.push(
      `仍有 ${pendingCount} 笔待核对账目未计入本月合计（${sanitizeCell(pending.note)}），建议前往流水核对。`,
    );
  }
  if (staleValuationsCount > 0) {
    alerts.push(`另有 ${staleValuationsCount} 项资产估值待更新，不影响本月消费统计。`);
  }
  if (budget && (budget.exceeded_count > 0 || budget.warning_count > 0)) {
    const parts: string[] = [];
    if (budget.exceeded_count > 0) parts.push(`${budget.exceeded_count} 项预算已超支`);
    if (budget.warning_count > 0) parts.push(`${budget.warning_count} 项预算接近上限`);
    alerts.push(`预算提醒：${parts.join("，")}。`);
  }

  if (alerts.length > 0) {
    lines.push(":::callout 口径与提醒");
    for (const alert of alerts) {
      lines.push(alert);
    }
    lines.push(":::");
    lines.push("");
  } else if (state === "complete" && confirmedCount > 0 && !hasGaps && pendingCount === 0) {
    const stampHead = stampArc ? `已确认 · ${stampArc}` : "已确认";
    lines.push(
      `:::stamp ${stampHead} | 本月来源覆盖完整，已计入 ${confirmedCount} 笔支出及退款`,
    );
    lines.push(":::");
    lines.push("");
  }

  return {
    markdown: lines.join("\n").trim(),
    meta,
  };
}

export interface TodayMonthlyFolioDialogProps extends Omit<TodayMonthlyFolioInput, "masked"> {
  edition?: FolioEdition;
  headingSlot?: ReactNode;
  actions?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 可选覆盖隐私遮罩状态（单测用；默认读取 usePrivacy()） */
  masked?: boolean;
}

/**
 * 总览「本月复盘成册」全屏精读台（UI-SYSTEM-V4 Wave 2）：
 * 将当前已加载的本月真实账本数据实时装订为宋版对开书册 / 墨水屏电纸书 / 长卷。
 */
export function TodayMonthlyFolioDialog({
  open,
  edition,
  headingSlot,
  actions,
  onOpenChange,
  state,
  asOf,
  data,
  totals,
  coverageSummary,
  budget,
  staleValuationsCount,
  masked: maskedProp,
}: TodayMonthlyFolioDialogProps) {
  const { masked: privacyMasked } = usePrivacy();
  const masked = privacyMasked || !!maskedProp;
  const [copied, setCopied] = useState<"success" | "error" | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setCopied(null);
    return () => {
      if (copyTimerRef.current != null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, [asOf, masked]);

  const folio = useMemo(
    () =>
      open
        ? buildTodayMonthlyFolioMarkdown({
            state,
            asOf,
            data,
            totals,
            coverageSummary,
            budget,
            staleValuationsCount,
            masked,
          })
        : null,
    [open, state, asOf, data, totals, coverageSummary, budget, staleValuationsCount, masked],
  );

  if (!open || !folio) return null;

  const handleCopyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(folio.markdown);
      setCopied("success");
    } catch {
      setCopied("error");
    }
    if (copyTimerRef.current != null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopied(null), 1800);
  };

  return (
    <FolioFullscreenDialog
      edition={edition}
      headingSlot={headingSlot}
      open={open}
      onOpenChange={onOpenChange}
      content={folio.markdown}
      meta={folio.meta}
      testId="today-monthly-folio-dialog"
      actions={<>
        {actions}
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label="复制 Markdown"
          title="复制 Markdown"
          disabled={!!edition && !data}
          data-testid="today-folio-copy-btn"
          onClick={() => void handleCopyMarkdown()}
        >
          {copied === "success" ? (
            <>
              <Check className="size-3.5 text-positive" strokeWidth={1.75} aria-hidden="true" />
              <span>已复制</span>
            </>
          ) : (
            <>
              <Copy className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              <span>复制 Markdown</span>
            </>
          )}
        </Button>
        {copied && <span role="status" className="ys-copy-result">{copied === "error" ? "无法复制，请检查剪贴板权限" : "已复制 Markdown"}</span>}
      </>}
    />
  );
}
