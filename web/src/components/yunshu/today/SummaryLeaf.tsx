import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import {
  ArrowRight, ArrowRightLeft, ArrowUpRight, Ban, CircleCheck, ClockAlert, Journal,
  Minus, Plane, ReceiptText, RotateCcw, TrendingDown, TrendingUp, Wallet,
} from "@/lib/ink-icons";
import { FlipCard } from "../objects/FlipCard";
import { StationeryPrint } from "../StationeryPrint";
import { formatCurrencyAmount } from "@/lib/fx";
import { mmdd, percent } from "@/lib/format";
import { useLedgerRead } from "@/lib/ledger-page";
import { hasPricedData, readMonthReview, reviewReadError } from "@/lib/month-review";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { Ledger, type LedgerPage, type MonthReview, type ReviewPayload } from "@/mygo";

export interface SummaryIssue {
  revision?: string;
  cutoff?: string;
  currentReview?: MonthReview;
}

interface LeafProps {
  kind: "month" | "daily" | "review";
  label: string;
  children: ReactNode;
  reverse: ReactNode;
  disabled: boolean;
}

/** A separate button keeps the receipt links, date slider and privacy switch
 * directly usable. Mouse drag previews the turn only on this folded corner. */
export function SummaryLeaf({ kind, label, children, reverse, disabled }: LeafProps) {
  const [flipped, setFlipped] = useState(false);
  const [mounted, setMounted] = useState(false);
  const fold = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const suppress = useRef(false);
  const open = flipped && !disabled;
  useEffect(() => {
    if (disabled) setFlipped(false);
    if (open) { setMounted(true); return; }
    if (!mounted) return;
    // Retain the printed content until it has passed behind the other face.
    const timer = window.setTimeout(() => setMounted(false), 460);
    return () => window.clearTimeout(timer);
  }, [disabled, open, mounted]);

  function end(e: PointerEvent<HTMLButtonElement>, cancel: boolean) {
    const start = drag.current;
    if (start?.id !== e.pointerId) return;
    drag.current = null;
    const dx = start.x - e.clientX, dy = start.y - e.clientY;
    const root = e.currentTarget.parentElement!;
    root.style.removeProperty("--flip-peek");
    delete root.dataset.dragging;
    suppress.current = cancel || Math.hypot(dx, dy) >= 6;
    if (!cancel && Math.max(dx, dy) > 34) setFlipped(v => !v);
  }
  return <div className="ys-summary-leaf" data-leaf={kind} data-open={open}
    onKeyDown={e => {
      if (e.key === "Escape" && (drag.current || open)) {
        e.preventDefault();
        e.stopPropagation();
        if (drag.current) fold.current?.releasePointerCapture(drag.current.id);
        else setFlipped(false);
        fold.current?.focus({ preventScroll: true });
      }
    }}>
    <FlipCard flipped={open} front={<>{children}{!disabled && <PrintedFold />}</>} testId={"today-" + kind + "-card"}
      back={<><section className={"ys-summary-card ys-" + kind + "-card ys-summary-note"} aria-label={label}>
        {(open || mounted) && !disabled && reverse}
      </section>{!disabled && <PrintedFold />}</>} />
    {!disabled && <button type="button" ref={fold} className="ys-fold" data-testid={"today-flip-" + kind}
      aria-pressed={open} aria-label={open ? "翻回正面 · " + label : "翻面查看" + label}
      title={open ? "翻回正面 · " + label + " (Esc)" : "点击或拖拽折角翻面 · " + label}
      onClick={e => { if (!e.detail || !suppress.current) setFlipped(v => !v); }}
      onPointerDown={e => {
        suppress.current = false;
        if (e.pointerType !== "mouse" || e.button !== 0 || !e.isPrimary) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
      }}
      onPointerMove={e => {
        const start = drag.current;
        if (start?.id !== e.pointerId) return;
        const span = Math.max(0, start.x - e.clientX, start.y - e.clientY);
        const root = e.currentTarget.parentElement!;
        root.dataset.dragging = "";
        root.style.setProperty("--flip-peek", (open ? -1 : 1) * Math.min(32, span * .5) + "deg");
      }}
      onPointerUp={e => end(e, false)}
      onPointerCancel={e => end(e, true)}
      onLostPointerCapture={e => end(e, true)} />}
  </div>;
}

// Keep a single keyboard target outside the rotor. Each face carries its own
// artwork, so the crease never hangs in mid-air while the paper is edge-on.
function PrintedFold() {
  return <svg className="ys-fold-print" viewBox="0 0 44 44" aria-hidden="true">
    <path d="M4 44Q10 44 16 38L38 16Q44 10 44 4V44Z" fill="var(--ledger-canvas)" />
    <path className="ys-curl" d="M4 44C21 43 8 23 18 18C27 12 42 22 44 4C44 13 38 19 32 25L23 34Q12 44 4 44Z" />
    <path d="M16 28Q15 15 29 16" fill="none" stroke="var(--ledger-line)" />
    <path d="M19 25Q20 19 26 20M22 18L19 21L22 24" fill="none" stroke="currentColor"
      strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" opacity=".78" />
  </svg>;
}

function NoteHeading({ icon: Icon, children, action, onClick }: {
  icon: typeof Journal; children: ReactNode; action: string; onClick: () => void;
}) {
  return <button className="ys-note-heading" type="button" onClick={onClick} aria-label={action}>
    <Icon size={18} strokeWidth={1.75} aria-hidden />
    {children}<ArrowUpRight size={16} strokeWidth={1.75} aria-hidden />
  </button>;
}

function NoteLine({ icon, label, amount, currency, total, onClick, title }: {
  icon?: ReactNode;
  label: string; amount: number | null; currency?: string; total?: boolean; onClick?: () => void; title?: string;
}) {
  const { masked } = usePrivacy();
  const formatted = amount == null ? "—" : masked ? PRIVACY_MASK_TEXT : formatCurrencyAmount(amount, currency);
  return <div className="ys-note-line" data-total={total || undefined} data-interactive={onClick ? "true" : undefined}>
    <dt>
      {icon}
      {onClick ? (
        <button type="button" className="ys-note-line-trigger" onClick={onClick} title={title || label}>
          {label}
        </button>
      ) : (
        label
      )}
    </dt>
    <dd className="num">{formatted}</dd>
  </div>;
}

/** Use the ledger's cutoff day, including the current business day. */
export function computeDailyAvgMinor(totalMinor: number | null | undefined, asOfDate: string | null | undefined) {
  if (totalMinor == null || !Number.isFinite(totalMinor)) return null;
  const elapsedDays = Math.max(1, Number(asOfDate?.slice(8, 10)) || 1);
  return { elapsedDays, avgMinor: Math.round(totalMinor / elapsedDays) };
}

/** The adjacent text carries the exact figure, including spending above 100%. */
function NoteMeter({ ratio, masked }: { ratio: number; masked: boolean }) {
  return <div className="ys-note-meter ys-note-stagger" aria-hidden="true" data-masked={masked}>
    <i style={masked ? undefined : { width: percent(Math.min(1, Math.max(0, ratio)), 2) }} />
    <i />
  </div>;
}

function MonthSummary({ review }: { review: MonthReview }) {
  const { masked } = usePrivacy();
  const { totals, as_of, coverage } = review;
  const average = computeDailyAvgMinor(totals.expense_minor, as_of);
  const ratio = totals.income_minor > 0 ? totals.expense_minor / totals.income_minor : null;
  return <div className="ys-note-summary" data-testid="month-note-summary">
    {(masked || ratio != null) && <NoteMeter ratio={ratio ?? 0} masked={masked} />}
    <div className="ys-note-chips num">
      {average && <span title="按截至日已过天数计算，退款单列">日均支出 <b>{masked ? PRIVACY_MASK_TEXT : formatCurrencyAmount(average.avgMinor)}</b></span>}
      {masked || ratio != null
        ? <span>支出占收入 <b>{masked ? PRIVACY_MASK_TEXT : percent(ratio)}</b></span>
        : <span>已覆盖 {coverage.covered_days} 天</span>}
    </div>
  </div>;
}

export function MonthNote({ month, currentReview, revision, cutoff, onClick }: SummaryIssue & { month: string; onClick: () => void }) {
  const { masked } = usePrivacy();
  const current = currentReview?.month === month ? currentReview : undefined;
  const read = useLedgerRead(!current && month ? JSON.stringify([month, cutoff, revision]) : null,
    signal => readMonthReview(month, signal));
  const review = current ?? read.data;
  const t = review?.totals;
  const priced = t && review && hasPricedData(t, review.coverage.covered_days > 0);
  const savingsRate = priced && t && t.income_minor > 0 ? t.balance_minor / t.income_minor : null;
  return <>
    <StationeryPrint className="ys-note-watermark" subject="calendar" />
    <NoteHeading icon={Journal} action="打开本月收支复盘" onClick={onClick}>{Number(month.slice(5))} 月收支</NoteHeading>
    {read.error ? <button className="ys-note-caption" type="button" onClick={read.reload}>{reviewReadError(read.error)} · 重试</button>
      : !t || !review ? <p>正在读取账册…</p>
      : <><dl className="ys-note-body ys-note-stagger">
        <NoteLine icon={<TrendingUp />} label="收入" amount={priced ? t.income_minor : null} />
        <NoteLine icon={<TrendingDown />} label="支出" amount={priced ? t.expense_minor : null} />
        <NoteLine icon={<RotateCcw />} label="退款" amount={priced ? t.refund_minor : null} />
        <NoteLine icon={<Wallet />} label="收支结余" amount={priced ? t.balance_minor : null} total />
      </dl>
      {priced && <MonthSummary review={review} />}
      <div className="ys-note-footer ys-note-stagger">
        <p className="ys-note-caption">{t.missing_fx_count ? t.missing_fx_count + " 笔缺汇率，未计入" :
          review.coverage.missing_ranges.length ? "部分日期未覆盖" : "截至 " + mmdd(review.as_of)}</p>
        {(savingsRate != null || (priced && masked)) && (
          <span className="ys-note-seal ys-note-stagger num" data-testid="month-note-savings-rate">
            结余率 {masked ? PRIVACY_MASK_TEXT : percent(savingsRate, 1)}
          </span>
        )}
      </div></>}
  </>;
}

const directions = new Map([
  ["income", { label: "收入", icon: TrendingUp }],
  ["expense", { label: "支出", icon: TrendingDown }],
  ["refund", { label: "退款", icon: RotateCcw }],
  ["transfer", { label: "转账", icon: ArrowRightLeft }],
]);

function lineKind(direction: string, status?: string) {
  if (status === "pending") return { label: "待确认", icon: ClockAlert };
  if (status === "excluded") return { label: "不计入", icon: Minus };
  if (status === "voided") return { label: "作废", icon: Ban };
  return directions.get(direction) ?? { label: "其他", icon: ReceiptText };
}

type DailyNoteProps = { date: string; onClick: () => void; covered: boolean };

export function DailyNote({ date, revision, cutoff, onClick, covered }: SummaryIssue & DailyNoteProps) {
  const page = useLedgerRead(JSON.stringify([date, revision, cutoff]), async signal => {
    const result = await Ledger.queryEntriesPage({ from: date, to: date, as_of: cutoff, page_size: 4, desc: true });
    signal.throwIfAborted();
    return result;
  });
  return <>
    <NoteHeading icon={ReceiptText} action="打开当日小票与完整明细" onClick={onClick}>{mmdd(date)} 明细</NoteHeading>
    {page.error ? <button className="ys-note-caption" type="button" onClick={page.reload}>账单读取失败 · 重试</button>
      : !page.data ? <p>正在读取账单…</p>
      : <DailyNoteDetails date={date} covered={covered} page={page.data} onClick={onClick} />}
  </>;
}

export function DailyNoteDetails({ date, covered, page, onClick }: DailyNoteProps & { page: Pick<LedgerPage, "rows" | "total"> }) {
  const rows = page.rows ?? [];
  const total = page.total;
  const short = rows.length > 0 && rows.length <= 2;
  return <>
    {!rows.length ? (
      <div className="ys-note-ticket ys-note-stagger" data-testid="daily-note-empty-ticket">
        <Plane aria-hidden size={32} strokeWidth={1.5} />
        <span className="num text-xs font-semibold">{mmdd(date)} · {total} 笔</span>
        <p className="text-xs">{total > 0 ? "明细暂不可用" : covered ? "当天没有账目" : "暂无记录，来源待同步"}</p>
      </div>
    ) : (
      <dl className="ys-note-body ys-note-stagger">{rows.slice(0, 3).map(row => {
        const { label, icon: Icon } = lineKind(row.direction, row.status);
        return <NoteLine key={row.entry_id} icon={<Icon />}
          label={[label, row.merchant_name || row.category_name].filter(Boolean).join(" · ")}
          currency={row.currency} amount={row.amount_minor} onClick={onClick} title="查看当日小票与完整明细" />;
      })}</dl>
    )}
    {short && <div className="ys-note-daily-band ys-note-stagger" data-testid="daily-note-summary">
      <span className="num">当日 {total} 笔</span>
      <span className="ys-note-seal ys-note-stagger">{covered ? "已覆盖" : "来源待同步"}</span>
    </div>}
    <div className="ys-note-footer ys-note-stagger">
      <button className="ys-note-caption" onClick={onClick} type="button">
        {total > 3 ? `查看全部 ${total} 笔` : "查看小票"} <ArrowRight size={14} aria-hidden />
      </button>
    </div>
  </>;
}

export function ReviewNote({ pending, progress, onClick }: {
  pending: ReviewPayload; progress?: { confirmed: number; ratio: number } | null; onClick: () => void;
}) {
  const { masked } = usePrivacy();
  const groups = pending.groups ?? [];
  const complete = groups.reduce((n, group) => n + group.count, 0) === pending.count;
  const short = pending.count > 0 && groups.length <= 2;
  return <>
    <NoteHeading icon={pending.count ? ClockAlert : CircleCheck} action="前往待核对队列" onClick={onClick}>待核对构成</NoteHeading>
    {!pending.count ? (
      <div className="ys-note-ticket ys-note-stagger" data-testid="review-note-cleared">
        <CircleCheck size={22} strokeWidth={1.5} aria-hidden />
        <p className="text-xs font-medium">都已核对</p>
      </div>
    ) : complete ? (
      <dl className="ys-note-body ys-note-stagger">{groups.map(g => {
        const { label, icon: Icon } = lineKind(g.direction);
        return <NoteLine key={g.direction + ":" + g.currency} icon={<Icon />}
          label={label + " · " + g.count + " 笔"} amount={g.amount_minor} currency={g.currency}
          onClick={onClick} title="前往待核对队列" />;
      })}</dl>
    ) : (
      <p>{pending.count} 笔待核对，分组暂不可用</p>
    )}
    {short && (
      <div className="ys-note-review-band" data-testid="review-note-summary">
        {progress && <>
          <span className="num">已入账 {masked ? PRIVACY_MASK_TEXT : progress.confirmed} 笔</span>
          <NoteMeter ratio={progress.ratio} masked={masked} />
        </>}
        <div className="ys-note-review-stamp ys-note-stagger num" data-testid="review-note-stamp">
          <ClockAlert size={14} strokeWidth={1.75} aria-hidden />
          <span>待核对 · {pending.count} 笔</span>
        </div>
        <button type="button" className="ys-note-review-action" onClick={onClick}>
          前往逐笔核对 <ArrowRight size={14} aria-hidden />
        </button>
      </div>
    )}
    <div className="ys-note-footer ys-note-stagger">
      {pending.count > 0 && !short
        ? <button className="ys-note-caption" onClick={onClick} type="button">逐笔核对 <ArrowRight size={14} aria-hidden /></button>
        : <p className="ys-note-caption">{pending.count ? "全账本 · 未入账" : "全账本"}</p>}
    </div>
  </>;
}
