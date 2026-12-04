import { useEffect, useMemo, useState } from "react";
import { BookOpen, Check, ChevronLeft, ChevronRight, Copy, Download, X } from "lucide-react";
import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AnnualReview, type AnnualMonthPoint, type AnnualReviewReport } from "@/mygo";
import { money, moneyAxis, monthLabel, percent } from "@/lib/format";
import { useGo } from "@/lib/go";
import { isPreview } from "@/lib/mygo-preview";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { BrandIcon } from "./BrandIcon";
import { formatUserError, LoadError } from "./EmptyState";
import { Section } from "./Section";
import { SvgStackedRatioBar, type SvgStackedSegment } from "./charts/InteractiveSvgPrimitives";
import {
  ChartTooltipCard,
  ChartTooltipRow,
  InteractiveChartLegend,
  resolveRechartsClickIndex,
  useInteractiveSeries,
} from "./charts/shared";

const series = [
  { key: "income_minor", label: "收入", color: "var(--chart-2)" },
  { key: "expense_minor", label: "支出", color: "var(--chart-3)" },
  { key: "net_minor", label: "净结余", color: "var(--primary)" },
] as const;
const seriesKeys = series.map(s => s.key);
const card = "min-w-0 rounded-lg border border-border bg-card p-4";

function downloadBlob(blob: Blob, filename: string) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  try {
    link.href = url;
    link.download = filename;
    link.hidden = true;
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export function downloadAnnualReview(report: Pick<AnnualReviewReport, "year" | "markdown">) {
  downloadBlob(new Blob([report.markdown], { type: "text/markdown;charset=utf-8" }), `yunshu-annual-review-${report.year}.md`);
}

export async function exportAnnualReviewPNG(selectedYear: number) {
  const theme = document.documentElement.classList.contains("dark") ? "dark" : "light";
  const res = await AnnualReview.exportPNG(selectedYear, theme);
  const binary = atob(res.data_base64);
  if (!binary.startsWith("\x89PNG\r\n\x1a\n")) throw new Error("导出结果缺少 PNG 文件头");
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  downloadBlob(new Blob([bytes], { type: res.mime_type || "image/png" }), res.filename);
  return res;
}

function MonthlyChart({ months }: { months: AnnualMonthPoint[] }) {
  const selection = useInteractiveSeries(seriesKeys);
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);

  useEffect(() => {
    setSelectedMonth((prev) => (prev && months.some((m) => m.month === prev) ? prev : null));
  }, [months]);

  const selectedIdx = selectedMonth ? months.findIndex((m) => m.month === selectedMonth) : -1;
  const selectedPoint = selectedIdx >= 0 ? (months[selectedIdx] ?? null) : null;
  const prevPoint = selectedIdx > 0 ? (months[selectedIdx - 1] ?? null) : null;
  const rawNetDelta = selectedPoint && prevPoint ? selectedPoint.net_minor - prevPoint.net_minor : null;
  const netDeltaMinor = rawNetDelta !== null && Number.isSafeInteger(rawNetDelta) ? rawNetDelta : null;
  const tick = { fill: "var(--muted-foreground)", fontSize: 11 };

  return (
    <section className={card} aria-label="月度收支趋势">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-baseline gap-2">
          <h3 className="text-sm font-semibold">月度收支趋势</h3>
          <span className="text-[11px] text-muted-foreground">点击图表或月份查看当月明细</span>
        </div>
        <InteractiveChartLegend
          items={series}
          muted={selection.muted}
          hoveredKey={selection.hoveredKey}
          onHover={selection.setHoveredKey}
          onToggleMute={selection.toggleMute}
          onIsolate={selection.isolate}
          onReset={selection.reset}
        />
      </div>
      <ResponsiveContainer width="100%" height={232} minWidth={0}>
        <ComposedChart
          data={months}
          margin={{ left: 0, right: 8, top: 8, bottom: 0 }}
          accessibilityLayer
          onClick={(state, event) => {
            const idx = resolveRechartsClickIndex(state, months, "month", event, { leftAxisPx: 54, rightPadPx: 8 });
            if (idx == null || !months[idx]) return;
            const clickedMonth = months[idx]!.month;
            setSelectedMonth((prev) => (prev === clickedMonth ? null : clickedMonth));
          }}
        >
          <CartesianGrid stroke="var(--border)" vertical={false} />
          <XAxis dataKey="month" tickFormatter={monthLabel} minTickGap={8} tick={tick} axisLine={false} tickLine={false} />
          <YAxis tickFormatter={moneyAxis} width={54} tick={tick} axisLine={false} tickLine={false} />
          <Tooltip
            cursor={{ fill: "var(--muted)" }}
            isAnimationActive={false}
            content={({ active, payload }) => {
              const point: AnnualMonthPoint | undefined = payload?.[0]?.payload;
              if (!active || !point) return null;
              return (
                <ChartTooltipCard title={point.month}>
                  {series
                    .filter((s) => !selection.isMuted(s.key))
                    .map((s) => (
                      <ChartTooltipRow key={s.key} label={s.label} color={s.color} value={money(point[s.key])} />
                    ))}
                </ChartTooltipCard>
              );
            }}
          />
          {series.slice(0, 2).map((s) => (
            <Bar
              key={s.key}
              dataKey={s.key}
              name={s.label}
              fill={s.color}
              hide={selection.isMuted(s.key)}
              fillOpacity={selection.getOpacity(s.key)}
              maxBarSize={22}
              cursor="pointer"
              isAnimationActive={false}
            />
          ))}
          <Line
            dataKey="net_minor"
            name="净结余"
            type="monotone"
            stroke={series[2].color}
            strokeWidth={2}
            hide={selection.isMuted("net_minor")}
            strokeOpacity={selection.getOpacity("net_minor")}
            dot={{ r: 2.5, fill: series[2].color }}
            activeDot={{ r: 4.5, fill: series[2].color }}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>

      {months.length > 0 && (
        <div
          role="group"
          aria-label="选择月份固定查看明细"
          className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-border/70 pt-2.5"
        >
          {months.map((m) => {
            const active = m.month === selectedMonth;
            return (
              <button
                key={m.month}
                type="button"
                aria-pressed={active}
                data-testid={`annual-month-pill-${m.month}`}
                onClick={() => setSelectedMonth((prev) => (prev === m.month ? null : m.month))}
                className={cn(
                  "num min-h-6 max-md:min-h-9 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  active
                    ? "border-primary/40 bg-info-bg text-info-text"
                    : "border-border bg-background text-muted-foreground hover:text-foreground",
                )}
              >
                {monthLabel(m.month)}
              </button>
            );
          })}
        </div>
      )}

      {selectedPoint && (
        <div
          role="region"
          aria-label={`${selectedPoint.month} 月度收支明细`}
          data-testid="annual-month-detail-strip"
          className="mt-3 rounded-lg border border-border bg-muted/30 p-3"
        >
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <span className="num text-xs font-semibold text-foreground">{selectedPoint.month} 月度明细</span>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="max-md:min-h-9"
                disabled={selectedIdx <= 0}
                aria-label="上一月"
                data-testid="annual-month-prev"
                onClick={() => {
                  const prev = months[selectedIdx - 1];
                  if (prev) setSelectedMonth(prev.month);
                }}
              >
                <ChevronLeft className="size-3.5" aria-hidden="true" />
                上一月
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="max-md:min-h-9"
                disabled={selectedIdx < 0 || selectedIdx >= months.length - 1}
                aria-label="下一月"
                data-testid="annual-month-next"
                onClick={() => {
                  const next = months[selectedIdx + 1];
                  if (next) setSelectedMonth(next.month);
                }}
              >
                下一月
                <ChevronRight className="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                className="max-md:size-9"
                aria-label="收起月度明细"
                onClick={() => setSelectedMonth(null)}
              >
                <X className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>

          <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-5">
            <div className="min-w-0">
              <dt className="text-[11px] text-muted-foreground">收入</dt>
              <dd className="num mt-0.5 font-semibold text-foreground">{money(selectedPoint.income_minor)}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[11px] text-muted-foreground">支出</dt>
              <dd className="num mt-0.5 font-semibold text-foreground">{money(selectedPoint.expense_minor)}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[11px] text-muted-foreground">净结余</dt>
              <dd
                className={cn(
                  "num mt-0.5 font-semibold",
                  selectedPoint.net_minor > 0
                    ? "text-positive"
                    : selectedPoint.net_minor < 0
                      ? "text-negative"
                      : "text-foreground",
                )}
              >
                {money(selectedPoint.net_minor)}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[11px] text-muted-foreground">储蓄率</dt>
              <dd className="num mt-0.5 font-semibold text-foreground">
                {selectedPoint.income_minor > 0 ? percent(selectedPoint.savings_rate_bp / 10_000) : "—"}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-[11px] text-muted-foreground">较上月（净结余）</dt>
              <dd
                className={cn(
                  "num mt-0.5 font-semibold",
                  netDeltaMinor == null
                    ? "text-muted-foreground"
                    : netDeltaMinor > 0
                      ? "text-positive"
                      : netDeltaMinor < 0
                        ? "text-negative"
                        : "text-foreground",
                )}
              >
                {netDeltaMinor != null
                  ? money(netDeltaMinor, "CNY", { sign: true, whole: true })
                  : "首月无对比"}
              </dd>
            </div>
          </dl>
        </div>
      )}
    </section>
  );
}

export function AnnualReviewContent({ report }: { report: AnnualReviewReport }) {
  const [notice, setNotice] = useState("");
  const [exportingPng, setExportingPng] = useState(false);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const date = report.as_of.slice(0, 10);
  const kpis = [
    { label: "全年总收入", amount: report.total_income_minor, note: `${report.active_months} 个月有已确认收支` },
    { label: "全年总支出", amount: report.total_expense_minor, note: "退款已冲抵支出" },
    { label: "全年净结余", amount: report.net_savings_minor, note: report.total_income_minor > 0
      ? `储蓄率 ${percent(report.savings_rate_bp / 10_000)}` : "储蓄率 · 无收入基数" },
    { label: date === `${report.year}-12-31` ? "年终净资产" : "净资产快照", amount: report.net_worth_minor, note: `截至 ${date}` },
  ];
  const categorySegments = useMemo<SvgStackedSegment[]>(() => {
    const positive = report.top_categories.filter((c) => c.expense_minor > 0);
    if (positive.length === 0) return [];
    const top5 = positive.slice(0, 5);
    const top5Sum = top5.reduce((sum, c) => sum + c.expense_minor, 0);
    const remainingFromList = positive.slice(5).reduce((sum, c) => sum + c.expense_minor, 0);
    const remainingTotal = Math.max(
      remainingFromList,
      report.total_expense_minor > top5Sum ? report.total_expense_minor - top5Sum : 0,
    );
    const segs: SvgStackedSegment[] = top5.map((c, i) => ({
      id: c.category_id,
      label: c.category_name,
      value: c.expense_minor,
      displayValue: Number.isSafeInteger(c.expense_minor) ? money(c.expense_minor, "CNY", { whole: true }) : "—",
      color: `var(--chart-${(i % 5) + 1})`,
    }));
    if (remainingTotal > 0 && Number.isSafeInteger(remainingTotal)) {
      segs.push({
        id: "__other__",
        label: "其余分类",
        value: remainingTotal,
        displayValue: money(remainingTotal, "CNY", { whole: true }),
        color: "var(--muted-foreground)",
      });
    }
    return segs;
  }, [report.top_categories, report.total_expense_minor]);

  const venture = report.ventures;
  const ventureIncomeShare =
    report.total_income_minor > 0 && venture.total_revenue_minor >= 0
      ? venture.total_revenue_minor / report.total_income_minor
      : null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(report.markdown);
      setNotice(`已复制 ${report.year} 年报`);
    } catch {
      setNotice("浏览器未允许复制，可下载 Markdown 文件。");
    }
  };
  const download = () => {
    try {
      downloadAnnualReview(report);
      setNotice(`已开始下载 ${report.year} 年报`);
    } catch {
      setNotice("下载失败，请重试或复制年报。");
    }
  };
  const handleExportPNG = async () => {
    setExportingPng(true);
    setNotice("正在导出 PNG…");
    try {
      const res = await exportAnnualReviewPNG(report.year);
      const hint = res.warnings?.length ? `（${res.warnings.join("；")}）` : "";
      setNotice(`已导出 ${res.filename}（${res.width}×${res.height}）${hint}`);
    } catch (err) {
      const msg = formatUserError(err, "导出长图 PNG").inlineText;
      setNotice(isPreview() ? `${msg}（浏览器预览模式仅支持示例 PNG，完整渲染请使用桌面端）` : msg);
    } finally {
      setExportingPng(false);
    }
  };
  return (
    <div className="grid min-w-0 gap-4">
      <dl className="grid min-w-0 grid-cols-2 gap-2 xl:grid-cols-4">
        {kpis.map(({ label, amount, note }) => <div key={label} className="min-w-0 rounded-lg border bg-card p-3">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="num my-1 break-all text-xl font-semibold max-sm:text-base">{money(amount)}</dd>
          <dd className="text-xs text-muted-foreground">{note}</dd>
        </div>)}
      </dl>
      {report.active_months > 0 && (report.reimbursed_minor > 0 || report.estimated_side_tax_minor > 0) && (
        <section className="border-s-2 border-primary/40 ps-3">
          <h3 className="mb-1 text-sm font-medium">报销冲减与副业税负测算</h3>
          <dl className="flex flex-wrap gap-x-6 gap-y-1 text-xs tabular-nums">
            <div className="flex gap-2"><dt className="text-muted-foreground">已报销抵扣</dt><dd>{money(report.reimbursed_minor)}</dd></div>
            <div className="flex gap-2"><dt className="text-muted-foreground">净自费支出</dt><dd>{money(report.net_expense_after_reimb_minor)}</dd></div>
            {(venture.total_net_minor > 0 || report.estimated_side_tax_minor > 0) && (
              <div className="flex gap-2"><dt className="text-muted-foreground">副业预估税负</dt>
                <dd>{money(report.estimated_side_tax_minor)}（税率 {report.side_venture_tax_rate_bp / 100}%）</dd>
              </div>
            )}
          </dl>
        </section>
      )}
      {report.estimated_fx_count > 0 && <p className="text-xs text-muted-foreground">其中 {report.estimated_fx_count} 笔外币流水按预设汇率折算为人民币。</p>}
      {report.active_months > 0 ? <MonthlyChart months={report.monthly_series} />
        : <p className={card}>本年度暂无已确认收支记录。</p>}
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <section className={card}>
          <h3 className="mb-3 text-sm font-semibold">Top 10 消费分类占比</h3>
          {report.top_categories.length ? <div className="space-y-3">
            {categorySegments.length > 0 && (
              <SvgStackedRatioBar
                segments={categorySegments}
                height={10}
                ariaLabel="年度消费分类集中度"
                selectedId={selectedCategoryId}
                onSelectSegment={(seg) =>
                  setSelectedCategoryId((prev) => (prev === seg.id ? null : seg.id))
                }
              />
            )}
            <ol className="grid gap-3">
              {report.top_categories.map((c, i) => {
                const isSelected = selectedCategoryId === c.category_id;
                return (
                  <li
                    key={c.category_id}
                    className={cn(
                      "rounded-md transition-colors",
                      isSelected && "bg-muted/45 px-2 py-1 ring-1 ring-primary/30",
                    )}
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-xs">
                      <span className="min-w-0 break-words font-medium">{c.category_name}</span>
                      <span className="num">{money(c.expense_minor)} · {percent(c.share_bp / 10_000)}</span>
                    </div>
                    <div aria-hidden="true" className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                      <div className="h-full rounded-full" style={{ width: `${Math.min(100, Math.max(0, c.share_bp / 100))}%`,
                        backgroundColor: `var(--chart-${i % 5 + 1})` }} />
                    </div>
                  </li>
                );
              })}
            </ol>
          </div> : <p className="text-xs text-muted-foreground">暂无分类净支出。</p>}
        </section>
        <section className={card}>
          <h3 className="mb-3 text-sm font-semibold">Top 10 品牌商户排行</h3>
          {report.top_merchants.length ? <ol className="divide-y divide-border">
            {report.top_merchants.map((m, i) => <li key={m.merchant} className="flex min-w-0 items-center gap-2 py-1.5 text-xs">
              <span aria-hidden="true" className="num w-4 shrink-0 text-muted-foreground">{i + 1}</span>
              <BrandIcon merchant={m.merchant} size="sm" decorative />
              <span className="min-w-0 flex-1 break-words">{m.merchant}</span>
              <span className="num shrink-0">{money(m.expense_minor)}</span>
            </li>)}
          </ol> : <p className="text-xs text-muted-foreground">暂无商户净支出。</p>}
        </section>
        <section className={card}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">全年事业收支</h3>
            {ventureIncomeShare !== null && (
              <span
                data-testid="annual-venture-share-badge"
                className="num inline-flex items-center rounded-full bg-info-bg px-2.5 py-0.5 text-[11px] font-medium text-info-text"
              >
                事业收入占全年收入 {percent(ventureIncomeShare, 1)}
              </span>
            )}
          </div>
          <dl className="grid grid-cols-2 gap-2">
            {[{ name: "事业总收入", value: venture.total_revenue_minor }, { name: "事业净收益", value: venture.total_net_minor }].map(item =>
              <div key={item.name} className="min-w-0"><dt className="text-xs text-muted-foreground">{item.name}</dt>
                <dd className="num break-all text-base font-semibold">{money(item.value)}</dd></div>)}
          </dl>
          <p className="mt-2 break-words text-xs text-muted-foreground">共 {venture.venture_count} 项事业{venture.top_venture_name && ` · 收入最高：${venture.top_venture_name}`}</p>
        </section>
        <section className={card}>
          <h3 className="mb-3 text-sm font-semibold">年度已达成目标</h3>
          {report.achieved_goals.length ? <ul className="flex flex-wrap gap-2">
            {report.achieved_goals.map((g, i) => <li key={`${i}-${g}`} className="inline-flex max-w-full items-center gap-1 rounded-full bg-positive-bg px-2 py-1 text-xs text-positive">
              <Check className="size-3 shrink-0" aria-hidden="true" /><span className="min-w-0 break-words">{g}</span>
            </li>)}
          </ul> : <p className="text-xs text-muted-foreground">本年度暂无达成记录。</p>}
        </section>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" onClick={copy}><Copy aria-hidden="true" />复制 Markdown 年报</Button>
        <Button type="button" onClick={download}><Download aria-hidden="true" />下载 .md 年报</Button>
        <Button
          type="button"
          variant="outline"
          disabled={exportingPng || !report}
          aria-busy={exportingPng}
          onClick={() => void handleExportPNG()}
        >
          <Download aria-hidden="true" />导出长图 PNG
        </Button>
        <span role="status" className="text-xs text-muted-foreground">{notice}</span>
      </div>
    </div>
  );
}

function AnnualReviewResult({ year }: { year: number }) {
  const { data, error, reload } = useGo(() => AnnualReview.build(year), [year]);
  if (error) return <LoadError error={error} onRetry={reload} layout="banner" />;
  if (!data) return <p role="status" className="text-sm text-muted-foreground">正在读取 {year} 年报…</p>;
  return <AnnualReviewContent report={data} />;
}

export function AnnualReviewPanel({ version = 0 }: { version?: number }) {
  const current = new Date().getFullYear();
  const [year, setYear] = useState(current);
  const years = Array.from(new Set([2024, 2025, 2026, current])).sort((a, b) => a - b);
  return (
    <Section title="年度财务年鉴" icon={BookOpen} description="按自然年汇总已确认收支，金额以人民币计。" className="min-w-0"
      action={<label className="flex items-center gap-2 text-xs text-muted-foreground">年度
        <select value={year} onChange={e => setYear(Number(e.target.value))}
          className="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:text-base">
          {years.map(y => <option key={y} value={y}>{y}</option>)}
        </select>
      </label>}>
      <AnnualReviewResult key={`${year}-${version}`} year={year} />
    </Section>
  );
}
