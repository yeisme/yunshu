import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { ArrowUpRight, Plane, ClockAlert, CircleCheck } from "@/lib/ink-icons";
import { FlipCard } from "../objects/FlipCard";
import { formatCurrencyAmount } from "@/lib/fx";
import { mmdd, percent } from "@/lib/format";
import { useLedgerRead } from "@/lib/ledger-page";
import { hasPricedData, readMonthReview, reviewReadError } from "@/lib/month-review";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { Ledger, type MonthReview, type ReviewPayload } from "@/mygo";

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

function NoteHeading({ children, action, onClick }: { children: ReactNode; action: string; onClick: () => void }) {
  return <button className="ys-note-heading" type="button" onClick={onClick} aria-label={action}>
    {children}<ArrowUpRight size={17} aria-hidden />
  </button>;
}

function NoteLine({ label, amount, currency, total, onClick, title }: {
  label: string; amount: number | null; currency?: string; total?: boolean; onClick?: () => void; title?: string;
}) {
  const { masked } = usePrivacy();
  const formatted = amount == null ? "—" : masked ? PRIVACY_MASK_TEXT : formatCurrencyAmount(amount, currency);
  return <div className="ys-note-line" data-total={total || undefined} data-interactive={onClick ? "true" : undefined}>
    <dt>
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
    <NoteHeading action="打开本月收支复盘" onClick={onClick}>{Number(month.slice(5))} 月收支</NoteHeading>
    {read.error ? <button className="ys-note-caption" type="button" onClick={read.reload}>{reviewReadError(read.error)} · 重试</button>
      : !t ? <p>正在读取账册…</p>
      : <><dl className="ys-note-body">
        <NoteLine label="收入" amount={priced ? t.income_minor : null} />
        <NoteLine label="支出" amount={priced ? t.expense_minor : null} />
        <NoteLine label="退款" amount={priced ? t.refund_minor : null} />
        <NoteLine label="收支结余" amount={priced ? t.balance_minor : null} total />
      </dl>
      <div className="ys-note-footer">
        <p className="ys-note-caption">{t.missing_fx_count ? t.missing_fx_count + " 笔缺汇率，未计入" :
          review?.coverage.missing_ranges.length ? "部分日期未覆盖" : "截至 " + mmdd(review!.as_of)}</p>
        {savingsRate != null && (
          <span className="ys-note-seal num" data-testid="month-note-savings-rate">
            结余率 {masked ? PRIVACY_MASK_TEXT : percent(savingsRate, 1)}
          </span>
        )}
      </div></>}
  </>;
}

const directions = new Map([["income", "收入"], ["expense", "支出"], ["refund", "退款"], ["transfer", "转账"]]);

export function DailyNote({ date, revision, cutoff, onClick, covered }: SummaryIssue & { date: string; onClick: () => void; covered: boolean }) {
  const page = useLedgerRead(JSON.stringify([date, revision, cutoff]), async signal => {
    const result = await Ledger.queryEntriesPage({ from: date, to: date, as_of: cutoff, page_size: 4, desc: true });
    signal.throwIfAborted();
    return result;
  });
  const rows = page.data?.rows ?? [];
  return <>
    <NoteHeading action="打开当日小票与完整明细" onClick={onClick}>{mmdd(date)} 明细</NoteHeading>
    {page.error ? <button className="ys-note-caption" type="button" onClick={page.reload}>账单读取失败 · 重试</button>
      : page.loading ? <p>正在读取账单…</p> : !rows.length ? <div className="ys-note-ticket" data-testid="daily-note-empty-ticket">
        <span className="num inline-flex items-center gap-1.5 text-xs font-semibold">
          <Plane aria-hidden size={15} strokeWidth={1.5} />
          {mmdd(date)} · 0 笔
        </span>
        <p className="text-xs">{covered ? "当天没有账目" : "暂无记录，来源待同步"}</p>
      </div>
      : <dl className="ys-note-body">{rows.slice(0, 3).map(row => <NoteLine key={row.entry_id}
        label={[row.status === "pending" ? "待确认" : row.status === "excluded" ? "不计入" : row.status === "voided" ? "作废" :
          directions.get(row.direction), row.merchant_name || row.category_name].filter(Boolean).join(" · ")}
        currency={row.currency} amount={row.amount_minor} onClick={onClick} title="点击查看当日小票与完整明细" />)}</dl>}
    {page.data && (
      <div className="ys-note-footer">
        <button className="ys-note-caption" onClick={onClick} type="button">查看小票 · {page.data.total} 笔</button>
        {!rows.length && (
          <span className="ys-note-seal">{covered ? "已覆盖" : "来源待同步"}</span>
        )}
      </div>
    )}
  </>;
}

export function ReviewNote({ pending, onClick }: { pending: ReviewPayload; onClick: () => void }) {
  const groups = pending.groups ?? [];
  const complete = groups.reduce((n, group) => n + group.count, 0) === pending.count;
  return <>
    <NoteHeading action="前往待核对队列" onClick={onClick}>待核对构成</NoteHeading>
    {!pending.count ? (
      <div className="ys-note-ticket" data-testid="review-note-cleared">
        <CircleCheck size={22} strokeWidth={1.5} aria-hidden />
        <p className="text-xs font-medium">都已核对</p>
      </div>
    ) : complete ? (
      <dl className="ys-note-body">{groups.map(g => <NoteLine key={g.direction + ":" + g.currency}
        label={(directions.get(g.direction) || "其他") + " · " + g.count + " 笔"} amount={g.amount_minor} currency={g.currency}
        onClick={onClick} title="点击前往待核对队列" />)}</dl>
    ) : (
      <p>{pending.count} 笔待核对，分组暂不可用</p>
    )}
    {pending.count > 0 && groups.length < 2 && (
      <div className="ys-note-review-stamp num" data-testid="review-note-stamp">
        <ClockAlert size={15} strokeWidth={1.6} aria-hidden />
        <span>待核对 · {pending.count} 笔</span>
      </div>
    )}
    <div className="ys-note-footer">
      <p className="ys-note-caption">{pending.count ? "全账本 · 未入账" : "全账本"}</p>
      {pending.count > 0 && (
        <button className="ys-note-caption" onClick={onClick} type="button">逐笔核对</button>
      )}
    </div>
  </>;
}
