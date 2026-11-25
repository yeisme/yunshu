import { useEffect, useMemo, useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  CalendarRange,
  Check,
  Copy,
  FileText,
  FlaskConical,
  Inbox,
  Pencil,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { Ventures as VenturesApi, type VenturePnL as GoVenturePnL } from "@/mygo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, formatUserError } from "@/components/yunshu/EmptyState";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  deriveMonthlyReport,
  deriveMonthlyReportFromGoPnl,
  formatMonthlyReportText,
  formatShareBp,
  monthDateRange,
  recentCompleteMonths,
  type VentureMonthlyReport,
  type VenturePnl,
} from "@/lib/ventures";

export interface VentureMonthlyReportPanelProps {
  pnl: VenturePnl;
  isRealMode: boolean;
  /** 外部（如 real 模式）记录的按月产出数，key 为 YYYY-MM */
  realMonthlyOutputs?: Record<string, number | null>;
  onRecordOutput: (month: string, count: number | null) => void | Promise<void>;
  onAnnounce: (msg: string) => void;
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 回退到离屏 textarea 复制，兼容无头浏览器与非安全上下文
  }
  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "true");
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

/**
 * 事业月报视图（严格对齐 spec/venture-pnl.md §4.3）：
 * - 最近 6 个完整月切换
 * - 收入段（按来源拆分，显示 share_bp）
 * - 成本段（订阅 / 设备摊销 / 一次性，每项显式显示「按 X% 计入」）
 * - 结果行（本月净收益正绿负红 + 累计回本进度 + 累计净收益）
 * - 产出数与单位经济（无产出时诚实显示「未记录产出数，无法计算单期成本」）
 * - 一键复制规范纯文本（aria-live 播报）
 */
export function VentureMonthlyReportPanel({
  pnl,
  isRealMode,
  realMonthlyOutputs,
  onRecordOutput,
  onAnnounce,
}: VentureMonthlyReportPanelProps) {
  const months = useMemo(() => recentCompleteMonths(pnl.as_of_month, 6), [pnl.as_of_month]);
  const [selectedMonth, setSelectedMonth] = useState<string>(months[0] ?? pnl.as_of_month);
  const [realGoPnl, setRealGoPnl] = useState<GoVenturePnL | null>(null);
  const [loadingReal, setLoadingReal] = useState(false);
  const [realErr, setRealErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [editingOutput, setEditingOutput] = useState(false);
  const [outputDraft, setOutputDraft] = useState("");

  useEffect(() => {
    if (!months.includes(selectedMonth)) {
      setSelectedMonth(months[0] ?? pnl.as_of_month);
    }
  }, [months, selectedMonth, pnl.as_of_month]);

  const recordedRealOutput = realMonthlyOutputs?.[selectedMonth] ?? null;

  useEffect(() => {
    if (!isRealMode) {
      setRealGoPnl(null);
      setRealErr(null);
      return;
    }
    let cancelled = false;
    const { from, to } = monthDateRange(selectedMonth);
    setLoadingReal(true);
    setRealErr(null);
    const req =
      recordedRealOutput != null && recordedRealOutput > 0
        ? VenturesApi.venturePnLOfWithOutput(pnl.venture.venture_id, from, to, recordedRealOutput)
        : VenturesApi.venturePnLOf(pnl.venture.venture_id, from, to);
    req
      .then((res) => {
        if (!cancelled) setRealGoPnl(res);
      })
      .catch((e) => {
        if (!cancelled) {
          setRealErr(formatUserError(e, `读取 ${selectedMonth} 月报`).inlineText);
          setRealGoPnl(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingReal(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isRealMode, pnl.venture.venture_id, pnl.links, selectedMonth, recordedRealOutput]);

  const report: VentureMonthlyReport = useMemo(() => {
    if (isRealMode && realGoPnl) {
      return deriveMonthlyReportFromGoPnl(realGoPnl, pnl, selectedMonth);
    }
    return deriveMonthlyReport(pnl, selectedMonth, { isDemo: !isRealMode });
  }, [isRealMode, realGoPnl, pnl, selectedMonth]);

  const plainText = useMemo(() => formatMonthlyReportText(report), [report]);
  const unitLabel = report.output_unit ?? "期";

  const handleCopy = async () => {
    const ok = await copyTextSafe(plainText);
    if (ok) {
      setCopied(true);
      onAnnounce(`已复制 ${report.venture_name} ${report.month} 月报文本`);
      setTimeout(() => setCopied(false), 1800);
    } else {
      onAnnounce("复制月报文本失败，请手动选中下方文本复制");
    }
  };

  const commitOutput = async () => {
    const n = outputDraft.trim() === "" ? null : Number(outputDraft);
    const val = n != null && Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
    await onRecordOutput(selectedMonth, val);
    onAnnounce(
      val != null
        ? `已记录 ${selectedMonth} 产出 ${val} ${unitLabel}`
        : `已清空 ${selectedMonth} 产出记录`,
    );
    setEditingOutput(false);
  };

  const paybackText =
    report.payback_ratio == null
      ? "暂无成本（不适用）"
      : `${report.paid_back ? "已回本" : "投入期"} · ${Math.round(report.payback_ratio * 100)}%`;

  return (
    <div className="flex flex-col gap-4" data-testid="venture-monthly-report">
      {/* 头部：最近 6 个完整月切换 + 复制按钮 */}
      <div className="flex flex-col gap-3 rounded-lg border bg-muted/20 p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <CalendarRange className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
            <span className="whitespace-nowrap text-sm font-semibold text-foreground">
              {report.month} 月报
            </span>
            {!isRealMode && (
              <Badge
                variant="outline"
                className="h-5 shrink-0 gap-1 rounded-full border-warning/30 bg-[var(--state-warning-bg)] px-1.5 text-[11px] font-normal text-warning"
              >
                <FlaskConical className="size-2.5" aria-hidden />
                演示
              </Badge>
            )}
          </div>
          <Button
            size="xs"
            variant="outline"
            className="shrink-0 max-md:h-9 max-md:px-3"
            onClick={() => void handleCopy()}
            data-testid="copy-monthly-report-btn"
          >
            {copied ? (
              <Check className="size-3 text-positive" aria-hidden />
            ) : (
              <Copy className="size-3" aria-hidden />
            )}
            {copied ? "已复制" : "复制月报文本"}
          </Button>
        </div>

        <div
          className="flex flex-wrap items-center gap-1.5"
          role="group"
          aria-label="选择最近 6 个完整月"
        >
          {months.map((m) => {
            const active = m === selectedMonth;
            return (
              <Button
                key={m}
                type="button"
                size="xs"
                variant={active ? "secondary" : "outline"}
                aria-pressed={active}
                data-testid={`report-month-${m}`}
                onClick={() => {
                  setSelectedMonth(m);
                  setEditingOutput(false);
                  onAnnounce(`已切换至 ${m} 事业月报`);
                }}
                className={cn("num max-md:h-9 max-md:px-3", active && "border-foreground/25 font-semibold")}
              >
                {m}
              </Button>
            );
          })}
        </div>
      </div>

      {realErr && (
        <div className="rounded-lg border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative" role="alert">
          {realErr}
        </div>
      )}

      {isRealMode && loadingReal ? (
        <div className="flex flex-col gap-3" aria-busy="true">
          <Skeleton className="h-24" />
          <Skeleton className="h-28" />
          <Skeleton className="h-32" />
        </div>
      ) : report.is_empty ? (
        /* 空态：本月无收入无成本（统一复用 EmptyState） */
        <div className="flex flex-col gap-2 rounded-lg border border-dashed px-4 py-4" data-testid="venture-report-empty-month">
          <EmptyState
            variant="zero"
            layout="compact"
            icon={Inbox}
            title={`还没有 ${report.month} 归属记录 · 切换月份或挂载账目`}
            description={`${report.month} 没有任何关联到「${report.venture_name}」的收入、订阅、设备摊销或一次性支出。`}
          />
          <div className="flex flex-wrap items-center justify-center gap-3 border-t pt-3 text-xs text-muted-foreground">
            <span className="num">累计回本进度：{paybackText}</span>
            <span>·</span>
            <span className="num">
              累计净收益：
              <strong className={cn("font-medium", report.cumulative_net_minor >= 0 ? "text-positive" : "text-negative")}>
                {money(report.cumulative_net_minor, "CNY", { sign: true })}
              </strong>
            </span>
          </div>
        </div>
      ) : (
        <>
          {/* 结果行：本月净收益（正绿负红）+ 累计回本进度 + 累计净收益 */}
          <section aria-label="月报结果汇总" className="flex flex-col gap-3 rounded-lg border p-3.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-xs text-muted-foreground">本月净收益（{report.month}）</span>
              <span
                className={cn(
                  "num inline-flex items-center gap-1.5 whitespace-nowrap text-xl leading-none font-semibold tracking-tight",
                  report.net_minor >= 0 ? "text-positive" : "text-negative",
                )}
              >
                {report.net_minor >= 0 ? (
                  <TrendingUp className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
                ) : (
                  <TrendingDown className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
                )}
                {money(report.net_minor, "CNY", { sign: true })}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-3 border-t pt-2.5">
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] text-muted-foreground">累计回本进度</span>
                <span className={cn("num whitespace-nowrap text-sm font-semibold", report.paid_back ? "text-positive" : "text-foreground")}>
                  {paybackText}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 border-l pl-3">
                <span className="text-[11px] text-muted-foreground">累计净收益</span>
                <span
                  className={cn(
                    "num whitespace-nowrap text-sm font-semibold",
                    report.cumulative_net_minor >= 0 ? "text-positive" : "text-negative",
                  )}
                >
                  {money(report.cumulative_net_minor, "CNY", { sign: true })}
                </span>
              </div>
            </div>
          </section>

          {/* 产出数与单位经济（诚实性：缺产出数时绝不编数字） */}
          <section aria-label="本月产出与单位经济" className="flex flex-col gap-2 rounded-lg border border-dashed px-3.5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-foreground">产出数与单位经济（{report.month}）</span>
              {!editingOutput && (
                <Button
                  size="xs"
                  variant="ghost"
                  className="max-md:h-9 max-md:px-3"
                  onClick={() => {
                    setOutputDraft(report.output_count != null ? String(report.output_count) : "");
                    setEditingOutput(true);
                  }}
                >
                  <Pencil className="size-3" aria-hidden />
                  {report.output_count != null ? "修改产出数" : "记录产出数"}
                </Button>
              )}
            </div>
            {editingOutput ? (
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  type="number"
                  min={0}
                  step={1}
                  value={outputDraft}
                  onChange={(e) => setOutputDraft(e.target.value)}
                  placeholder="留空或 0 表示未记录"
                  className="num h-7 w-36 text-xs max-md:h-10"
                  aria-label={`${report.month} 产出数`}
                />
                <span className="text-muted-foreground">{unitLabel}</span>
                <Button size="xs" className="max-md:h-10 max-md:px-4" onClick={() => void commitOutput()}>
                  保存
                </Button>
                <Button size="xs" variant="ghost" className="max-md:h-10 max-md:px-4" onClick={() => setEditingOutput(false)}>
                  取消
                </Button>
              </div>
            ) : report.output_count != null && report.unit_cost_minor != null && report.unit_revenue_minor != null ? (
              <p className="num text-foreground">
                <strong>{report.output_count}</strong> {unitLabel} · 单期成本{" "}
                <strong>{money(report.unit_cost_minor)}</strong> / 单期收入{" "}
                <strong className="text-positive">{money(report.unit_revenue_minor)}</strong>
              </p>
            ) : (
              <p className="text-muted-foreground">
                未记录产出数，无法计算单期成本
              </p>
            )}
          </section>

          {/* 1. 收入段：本月事业收入合计 + 按来源拆分 */}
          <section aria-label="本月事业收入明细" className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <h4 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                <ArrowUpRight className="size-4 text-positive" strokeWidth={1.75} aria-hidden />
                收入段
              </h4>
              <span className="num text-sm font-semibold text-positive">
                +{money(report.revenue_minor)}
              </span>
            </div>
            {report.revenue_items.length === 0 ? (
              <p className="rounded-lg border border-dashed px-3 py-2.5 text-xs text-muted-foreground">
                本月未记录归属该事业的收入。
              </p>
            ) : (
              <ul className="divide-y rounded-lg border">
                {report.revenue_items.map((item) => (
                  <li key={`${item.link_id}-${item.label}`} className="flex items-start justify-between gap-3 px-3 py-2.5 text-xs">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-foreground">{item.label}</span>
                        {item.source !== item.label && (
                          <Badge variant="outline" className="h-5 px-1.5 text-[11px]">
                            {item.source}
                          </Badge>
                        )}
                      </div>
                      <span className="num text-muted-foreground">
                        按 {formatShareBp(item.share_bp)} 计入 · 原额 {money(item.source_amount_minor)}
                      </span>
                    </div>
                    <span className="num shrink-0 font-semibold text-positive">
                      +{money(item.allocated_minor)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* 2. 成本段：本月事业成本合计 + 按类型拆分（订阅 / 设备摊销 / 一次性） */}
          <section aria-label="本月事业成本明细" className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <h4 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                <ArrowDownRight className="size-4 text-negative" strokeWidth={1.75} aria-hidden />
                成本段
              </h4>
              <span className="num text-sm font-semibold text-negative">
                −{money(report.cost_minor)}
              </span>
            </div>
            {report.cost_minor === 0 && report.cost_by_bucket.every((b) => b.items.length === 0) ? (
              <p className="rounded-lg border border-dashed px-3 py-2.5 text-xs text-muted-foreground">
                本月未记录归属该事业的成本。
              </p>
            ) : (
              <div className="flex flex-col gap-2.5">
                {report.cost_by_bucket.map((bucket) => (
                  <div key={bucket.bucket} className="rounded-lg border">
                    <div className="flex items-center justify-between border-b bg-muted/25 px-3 py-2 text-xs">
                      <span className="font-medium text-foreground">{bucket.label}</span>
                      <span className="num font-medium text-foreground">
                        {bucket.amount_minor > 0 ? `−${money(bucket.amount_minor)}` : "¥0.00"}
                      </span>
                    </div>
                    {bucket.items.length === 0 ? (
                      <p className="px-3 py-2 text-[11px] text-muted-foreground">本月无{bucket.label}项</p>
                    ) : (
                      <ul className="divide-y">
                        {bucket.items.map((item) => (
                          <li key={`${item.link_id}-${item.label}`} className="flex items-start justify-between gap-3 px-3 py-2 text-xs">
                            <div className="flex min-w-0 flex-col gap-0.5">
                              <span className="font-medium text-foreground">{item.label}</span>
                              <span className="num text-muted-foreground">
                                按 {formatShareBp(item.share_bp)} 计入 · 原额 {money(item.source_amount_minor)}
                              </span>
                            </div>
                            <span className="num shrink-0 font-semibold text-negative">
                              −{money(item.allocated_minor)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}

      {/* 纯文本月报预览（严格对齐 spec §4.3，便于复制归档/分享） */}
      <section aria-label="纯文本月报" className="flex flex-col gap-2 rounded-lg border bg-muted/25 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <FileText className="size-3.5" strokeWidth={1.75} aria-hidden />
            可复制文本（spec §4.3）
          </span>
          <span className="text-[11px] text-muted-foreground">
            {isRealMode ? "本地账本口径" : "演示数据"}
          </span>
        </div>
        <pre
          data-testid="venture-report-plaintext"
          className="num overflow-x-auto whitespace-pre-wrap font-mono text-xs leading-5 text-foreground"
        >
          {plainText}
        </pre>
      </section>
    </div>
  );
}
