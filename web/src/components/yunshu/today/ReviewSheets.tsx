import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { handleCalendarKeys, useCalendarPreview } from "@/lib/calendar-interactions";
import { ArrowUpRight, ChevronRight } from "@/lib/ink-icons";
import { ImageDown } from "lucide-react";
import { buildCalendarMonthGrid, CHINESE_WEEKDAYS } from "@/components/ui/date-picker";
import { AnimatedAmount } from "@/components/yunshu/motion";
import { type FolioMedium, type FolioSheet } from "@/components/yunshu/folio";
import { type CoverageSummary, spanLabel } from "@/lib/coverage-summary";
import { historySummary, reviewAmount, reviewDayLabel } from "@/lib/month-review";
import { PRIVACY_MASK_TEXT } from "@/lib/privacy";
import { mmdd, money, percent } from "@/lib/format";
import type { BudgetStatusReport, MonthReview } from "@/mygo";
import machine from "@/assets/yunshu-register.webp";
import { chineseMonthSeal } from "./TodayMonthlyFolioDialog";

export type InspectReview =
  | { type: "date"; date: string }
  | { type: "category"; categoryId: string; name: string }
  | { type: "pending" };

interface PrintOptions {
  review: MonthReview;
  summary: CoverageSummary;
  budget?: BudgetStatusReport | null;
  budgetError: boolean;
  masked: boolean;
  onInspect: (target: InspectReview) => void;
  onSave: () => void;
  lastAmount: RefObject<number | null>;
}

interface Geometry { height: number; width: number; medium: FolioMedium }
const two = (n: number) => String(n).padStart(2, "0");

// Balance consecutive sheets so an individual table row is never orphaned.
export function pageChunks<T>(items: readonly T[], capacity: number): T[][] {
  const count = Math.max(1, Math.ceil(items.length / Math.max(1, Math.floor(capacity))));
  return Array.from({ length: count }, (_, i) => items.slice(Math.ceil(i * items.length / count), Math.ceil((i + 1) * items.length / count)));
}

function ReceiptCode() {
  return <span className="ys-receipt-code" aria-hidden="true" />;
}

function PrintedAmount({ net, masked, last }: { net: number | null; masked: boolean; last: RefObject<number | null> }) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || el.closest(".ys-folio-turning-leaf")) return;
    if (!masked && net != null && last.current !== net) el.dataset.roll = "";
    // Count an amount as seen only once this face reaches a frame. A discarded
    // layout (including StrictMode's first pass) must not consume its animation.
    const frame = requestAnimationFrame(() => { last.current = net; });
    return () => {
      cancelAnimationFrame(frame);
      delete el.dataset.roll;
    };
  }, [net, masked, last]);
  return <strong ref={ref} data-long={!masked && money(net).length > 12 || undefined}>
    {masked ? PRIVACY_MASK_TEXT : <AnimatedAmount minor={net} split="deck" />}
  </strong>;
}

function SpendCalendar({ review, masked, onInspect }: PrintOptions) {
  const preview = useCalendarPreview(review.month);
  const days = review.days;
  const focused = days.find(day => day.date === preview.active);
  const { peak } = historySummary(review);
  const max = Math.max(1, ...days.map(d => d.totals.net_expense_minor));
  const cells = buildCalendarMonthGrid(Number(review.month.slice(0, 4)), Number(review.month.slice(5)));
  return (
    <>
    <div className="ys-print-calendar" role="group" aria-label="每日收支" onKeyDown={handleCalendarKeys}>
      {CHINESE_WEEKDAYS.map(w => <span key={w}>{w}</span>)}
      {cells.map(cell => {
        const item = cell.inCurrentMonth && days[cell.day - 1];
        if (!item) return <i key={cell.iso} aria-hidden="true" />;
        const n = item.totals.net_expense_minor;
        const intensity = masked || n <= 0 ? 0 : Math.ceil(4 * Math.sqrt(n / max));
        const title = `${cell.iso} · ${reviewDayLabel(item, masked)}`;
        return <button key={cell.iso} {...preview.cellProps(cell.iso)} type="button" disabled={item.state === "future"} aria-label={title}
          data-print-heat={intensity} data-gap={item.state === "unavailable" || undefined}
          onClick={() => onInspect({ type: "date", date: cell.iso })}>{cell.day}</button>;
      })}
    </div>
    {focused ? <div className="ys-peak-link"><b>{mmdd(focused.date)}</b><span>{reviewDayLabel(focused, masked)}</span></div>
      : peak && !masked ? <button type="button" className="ys-peak-link" onClick={() => onInspect({ type: "date", date: peak.date })}>
          <span>净支出最高 · {mmdd(peak.date)}</span><strong>{money(peak.totals.net_expense_minor)}</strong>
          <ArrowUpRight size={16} aria-hidden="true" />
        </button> : <p className="ys-print-note">点按日期查看并保存单日小票</p>}
    </>
  );
}

function BudgetLine({ budget, budgetError, masked }: PrintOptions) {
  const overall = budget?.overall;
  if (!overall) return <p className="ys-print-note">{budgetError ? "预算暂时读取失败" :
    budget?.categories.length ? `已设 ${budget.categories.length} 项分类预算，${budget.exceeded_count} 项超支` :
    budget ? "本月未设置总预算" : "预算暂不可用"}</p>;
  const usage = overall.usage_bp / 100;
  return <div className="ys-slip-budget">
    <div><span>总预算 {masked ? PRIVACY_MASK_TEXT : money(overall.effective_limit_minor, overall.currency)}</span>
      <b>{usage > 100 ? "超出" : "已用"} {Math.abs(usage > 100 ? usage - 100 : usage).toFixed(1)}%</b></div>
    <div className="ys-print-meter" aria-hidden="true">{Array.from({ length: 10 }, (_, i) =>
      <i key={i}><b style={{ width: Math.max(0, Math.min(100, usage * 10 - i * 100)) + "%" }} /></i>)}</div>
  </div>;
}

export function monthlySheets(options: PrintOptions, { width, height, medium }: Geometry): FolioSheet[] {
  const { review, masked, onSave, onInspect, summary } = options;
  const { month, days, totals: t, comparison: c } = review;
  const { active, longest } = historySummary(review);
  const year = month.slice(0, 4);
  const issue = month.replace("-", ".");
  const to = review.as_of.slice(0, 10);
  const net = reviewAmount(review);
  const amount = (n: number | null, sign = false) => masked ? PRIVACY_MASK_TEXT : money(n, "CNY", { sign });
  const value = (n: number) => amount(net == null ? null : n);
  const row = (title: string, n: number, count?: number) => <div className="ys-slip-line" key={title}>
    <span>{title}</span><small>{count != null ? `${count} 笔` : ""}</small><strong>{value(n)}</strong>
  </div>;
  const capacity = medium === "scroll" ? Infinity : Math.max(3, Math.floor((height - 192) / (width < 380 ? 55 : 49)));
  const categories = review.categories.filter(cat => cat.entry_count > 0);
  const sections = pageChunks(categories, capacity);
  const sources = pageChunks(summary.groups, Math.max(2, capacity - 2));
  const sheets: FolioSheet[] = [];
  function add(id: string, chapter: string, body: ReactNode) {
    sheets.push({ id, chapter, body });
  }

  add("cover", "月度账册", <div className="ys-month-cover">
    <div className="ys-cover-folio"><span>云枢 · 个人账册</span><span>VOL. {issue}</span></div>
    <div className="ys-cover-title">
      <h3>{chineseMonthSeal(month)}账册</h3>
      <span aria-hidden="true">云<br />枢</span>
    </div>
    <div className="ys-cover-machine"><img src={machine} alt="" draggable={false} /></div>
    <div className="ys-cover-balance">
      <span>{t.missing_fx_count ? "已折算净支出" : "本月净支出"}</span>
      <PrintedAmount net={net} masked={masked} last={options.lastAmount} />
      <div><span>{t.entry_count} 笔支出及退款</span>
        {net != null && c.state === "comparable" && (c.previous_minor ?? 0) > 0 && c.ratio != null
          ? <span>较上月同期{c.ratio === 0 ? "持平" : (c.ratio < 0 ? "少 " : "多 ") + percent(Math.abs(c.ratio), 1)}</span>
          : <span>{t.missing_fx_count ? "部分汇率缺失" : "暂无同期对比"}</span>}
      </div>
    </div>
  </div>);

  add("statement", "收支结算", <div className="ys-printed-slip">
    <header><h3>收支结算单</h3><ReceiptCode /></header>
    <p>{month.replace("-", ".")}.01 — {to.replaceAll("-", ".")}<span>CNY</span></p>
    <div className="ys-slip-lines">
      {row("收入", t.income_minor, t.income_count)}
      {row("支出", t.expense_minor)}
      {row("退款", t.refund_minor)}
      {row("净支出", t.net_expense_minor, t.entry_count)}
    </div>
    <div className="ys-slip-total"><span>收支结余</span><b>{value(t.balance_minor)}</b></div>
    <BudgetLine {...options} />
    <div className="ys-slip-tail">
      <span>{t.missing_fx_count ? `${t.missing_fx_count} 笔缺汇率，未计入合计` : "退款已从支出中扣除"}</span>
      <span>{t.pending_count ? `${t.pending_count} 笔待核对` : "个人账单"}</span>
    </div>
  </div>);

  sections.forEach((group, i) => {
    const title = i ? "分类明细 · 续" : "支出分类";
    add("categories-" + i, title, <>
      <h3>{title}</h3>
      {group.length ? <div className="ys-print-list">
        <div className="ys-print-cols"><span>类别 / 笔数</span><span>净支出</span><span>较上月同期</span></div>
        {group.map(cat => <button type="button" key={cat.category_id}
          onClick={() => onInspect({ type: "category", categoryId: cat.category_id, name: cat.name })}>
          <span><b>{cat.name}</b><small>{cat.entry_count} 笔{cat.share != null && (net ?? 0) > 0 && cat.share >= 0 ? " · " + percent(cat.share, 1) : ""}</small></span>
          <strong>{amount(cat.amount_minor)}</strong>
          <span>{cat.delta_minor == null ? "—" : amount(cat.delta_minor, true)}<ChevronRight size={12} aria-hidden="true" /></span>
        </button>)}
      </div> : <p className="ys-print-empty">本月暂无已确认的分类支出</p>}
      <p className="ys-print-note">{group.length > 0 && "点按分类，查看逐笔明细"}{sections.length > 1 && ` · ${i + 1} / ${sections.length}`}</p>
    </>);
  });

  add("daily", "每日收支", <>
    <h3>每日收支</h3>
    <div className="ys-print-highlights">
      <span>有收支 <b>{active}</b> 天</span><span>最长连续 <b>{longest}</b> 天</span>
    </div>
    <SpendCalendar {...options} />
  </>);

  // Reserve the closing page for reconciliation. A facing index balances
  // spreads when long category or source lists require extra pages.
  if ((sheets.length + sources.length) % 2 === 1) {
    const ranked = days.filter(day => day.totals.entry_count > 0 || day.totals.income_count > 0);
    if (!masked) ranked.sort((a, b) => b.totals.net_expense_minor - a.totals.net_expense_minor);
    const title = masked ? "记账日" : "重点收支日";
    add("receipts", title, <>
      <h3>{title}</h3>
      <div className="ys-receipt-index">
        {ranked.slice(0, Math.min(6, Math.max(2, Math.floor((height - 156) / 64)))).map(d =>
          <button key={d.date} type="button" onClick={() => onInspect({ type: "date", date: d.date })}>
            <b>{mmdd(d.date)}</b><span>支出及退款 {d.totals.entry_count} 笔</span>
            <strong>{amount(d.totals.net_expense_minor)}</strong><ChevronRight size={14} aria-hidden="true" />
          </button>)}
        {!ranked.length && <p className="ys-print-empty">本月暂无已确认收支</p>}
      </div>
      {ranked.length > 0 && <p className="ys-print-note">点按日期，查看单日小票</p>}
    </>);
  }

  sources.forEach((group, i) => add("sources-" + i, i ? "来源明细 · 续" : "核对与归档", <>
    <h3>{i ? "来源明细 · 续" : "核对与归档"}</h3>
    <div className="ys-print-highlights"><span>来源覆盖 <b>{summary.month.covered}</b> / {summary.month.elapsed} 天</span>
      <span>待确认 <b>{t.pending_count}</b> 笔</span></div>
    <div className="ys-print-sources">
      {group.map(src => <div key={src.key}><b>{src.name}</b><span>{src.kind === "manual" ? `${src.manualDays} 天`
        : !src.until ? "未提供日期" : src.lagging ? `截至 ${mmdd(src.until)}` : "已同步"}</span></div>)}
      {group.length === 0 && <p className="ys-print-note">这个月还没有账单来源</p>}
    </div>
    {summary.currentGaps.length > 0 && <p className="ys-print-note">{summary.currentGaps.map(g => spanLabel(g)).join("、")} 缺少来源覆盖</p>}
    {t.missing_fx_count > 0 && <p className="ys-print-note">有 {t.missing_fx_count} 笔缺少汇率，合计仅含已折算金额。</p>}
    {t.excluded_count + t.transfer_count > 0 && <p className="ys-print-note">另有 {t.transfer_count} 笔转账、{t.excluded_count} 笔不计入。</p>}
    {t.pending_count > 0 && <button type="button" className="ys-peak-link" onClick={() => onInspect({ type: "pending" })}>
      查看待确认流水 <ArrowUpRight size={16} aria-hidden="true" /></button>}
    {i === sources.length - 1 && <div className="ys-print-end"><ReceiptCode />
      <button type="button" onClick={onSave}><ImageDown size={16} aria-hidden="true" />保存月报</button>
    </div>}
  </>));

  return sheets.map(({ id, chapter, body }, i) => ({ id, section: id === "receipts" ? "daily" : id.replace(/-\d+$/, ""), chapter, body: <>
    {i > 0 && <div className="ys-printed-head"><span>云枢 / {year} 年 {Number(month.slice(5))} 月</span><span>月度账册</span></div>}
    <section className="ys-print-content">{body}</section>
    <footer className="ys-printed-foot"><span>{chapter}</span><span>{two(i + 1)} / {two(sheets.length)}</span></footer>
  </> }));
}
