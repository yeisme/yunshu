import { useRef, useState, type KeyboardEvent } from "react";
import { CircleHelp, TrendingUp } from "lucide-react";
import type { Subscription } from "@/lib/derive/subscriptions";
import { cadenceText } from "@/lib/derive/subscriptions";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { addMonths, daysBetween, money, mmdd } from "@/lib/format";
import { cn } from "@/lib/utils";

export interface LifecycleGanttProps {
  subs: Subscription[];
  /** 时间窗（含两端，YYYY-MM-DD） */
  from: string;
  to: string;
  asOf: string;
  selected: string | null;
  onSelect: (id: string) => void;
  /** 扣费点的说法：真实数据集「真实扣费」、演示数据集「演示扣费」 */
  chargeLabel: string;
}

const dot = "absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full";

/**
 * 订阅生命周期甘特：每行一个订阅，左边已发生、右边是预计（不计入）。
 * 五种标记：扣费点（实心）/ 预计（虚线空心）/ 试用（条纹）/ 已退仍扣（红点加环）/ 需手动续（琥珀菱形），另有涨价箭头与周期未知。
 * 键盘：整张图一个 Tab 位，↑↓ 在订阅间移动，Enter 选中看详情。
 */
export function LifecycleGantt({ subs, from, to, asOf, selected, onSelect, chargeLabel }: LifecycleGanttProps) {
  const usable = subs.filter((s) => s.charges.length >= 2 || s.forecasts.length > 0 || s.next_renewal_at);
  if (usable.length < 2) {
    const subject = subs[0];
    return <div className="grid gap-2 border border-dashed border-border p-3" data-sparse-tier="too_sparse" role="status"><p className="text-sm font-medium">数据不足，暂不画生命周期甘特</p><p className="text-xs text-muted-foreground">{subject ? "只有 " + subs.length + " 个订阅" + ((subject.billing_period === "unknown" || subject.billing_period === "irregular") ? "且周期未知" : "，可用周期证据不足") + "，甘特不成立。" : "还没有足够的订阅周期数据。"}</p></div>;
  }
  const total = Math.max(1, daysBetween(from, to));
  const x = (d: string) => Math.max(0, Math.min(100, (daysBetween(from, d) / total) * 100));
  const months: string[] = [];
  for (let m = `${from.slice(0, 7)}-01`; m <= to; m = addMonths(m, 1, 1)) if (m >= from) months.push(m);
  const listRef = useRef<HTMLDivElement>(null);
  const [cursor, setCursor] = useState(0);
  const active = Math.min(cursor, Math.max(0, subs.length - 1));
  const focusRow = (i: number) => {
    const next = Math.max(0, Math.min(subs.length - 1, i));
    setCursor(next);
    listRef.current?.querySelectorAll<HTMLDivElement>("[role=option]")[next]?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>, i: number, id: string) => {
    if (e.key === "ArrowDown") (e.preventDefault(), focusRow(i + 1));
    else if (e.key === "ArrowUp") (e.preventDefault(), focusRow(i - 1));
    else if (e.key === "Home") (e.preventDefault(), focusRow(0));
    else if (e.key === "End") (e.preventDefault(), focusRow(subs.length - 1));
    else if (e.key === "Enter" || e.key === " ") (e.preventDefault(), onSelect(id));
  };

  return (
    <div className="flex flex-col gap-3 [--label-w:9.5rem] sm:[--label-w:13rem]">
      <div className="grid grid-cols-[var(--label-w)_1fr] items-end gap-3 text-xs text-muted-foreground">
        <span className="pl-1">订阅 · 周期</span>
        <div className="relative h-5" aria-hidden>
          {months
            .filter((m) => Math.abs(x(m) - x(asOf)) >= 5)
            .map((m) => (
              <span key={m} className="num absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${x(m)}%` }}>
                {m.slice(5, 7) === "01" ? `${m.slice(0, 4)} · 1 月` : `${+m.slice(5, 7)} 月`}
              </span>
            ))}
        </div>
      </div>
      <div className="relative">
        {/* 月份网格线与「今天」线，叠在时间轴那一列上 */}
        <div className="pointer-events-none absolute inset-y-0 right-0 left-[calc(var(--label-w)+0.75rem)]" aria-hidden>
          {months.map((m) => (
            <span key={m} className="absolute inset-y-0 border-l border-border/70" style={{ left: `${x(m)}%` }} />
          ))}
          <span className="absolute inset-y-0 border-l border-dashed border-[var(--series-accent)]" style={{ left: `${x(asOf)}%` }} />
          <span className="absolute -top-5 -translate-x-1/2 rounded bg-card px-1 text-xs font-medium text-[var(--series-accent)]" style={{ left: `${x(asOf)}%` }}>
            今天 {mmdd(asOf)}
          </span>
        </div>
        <div ref={listRef} role="listbox" aria-label="订阅生命周期" className="relative flex flex-col">
          {subs.map((s, i) => {
            const confirmed = s.charges.filter((c) => c.status === "confirmed");
            const cancelled = s.cancel_effective_at != null && s.cancel_effective_at <= asOf;
            const start = s.started_on && s.started_on > from ? s.started_on : from;
            const end = cancelled && !s.charges.some((c) => c.after_cancel)
              ? s.cancel_effective_at!
              : s.forecasts.length || s.next_renewal_at
                ? to
                : (confirmed[confirmed.length - 1]?.date ?? start);
            const unknown = s.billing_period === "unknown" || s.billing_period === "irregular";
            const price = s.price_minor != null ? money(s.price_minor) : s.variable ? `${money(s.variable.min, "CNY", { whole: true })}–${money(s.variable.max, "CNY", { whole: true })}` : "金额不定";
            const sel = selected === s.subscription_id;
            const summary = `${s.merchant_name}：${cadenceText(s)}，${confirmed.length} 笔已扣${s.next_renewal_at ? `，下次 ${s.next_renewal_at}` : ""}`;
            return (
              <div
                key={s.subscription_id}
                role="option"
                aria-selected={sel}
                aria-label={summary}
                tabIndex={i === active ? 0 : -1}
                onFocus={() => setCursor(i)}
                onClick={() => onSelect(s.subscription_id)}
                onKeyDown={(e) => onKey(e, i, s.subscription_id)}
                className={cn("grid cursor-pointer grid-cols-[var(--label-w)_1fr] items-center gap-3 rounded-md px-1 py-1.5 transition-colors hover:bg-muted/60", sel && "bg-muted")}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <BrandIcon merchant={s.merchant_name} categoryId={s.category_id} size="sm" />
                  <div className="flex min-w-0 flex-col">
                    <span className="flex items-center gap-1 truncate text-sm font-medium">
                      <span className="truncate">{s.merchant_name}</span>
                      {s.declared && <span className="shrink-0 rounded bg-muted px-1 text-xs font-normal text-muted-foreground">演示</span>}
                    </span>
                    <span className={cn("num truncate text-xs text-muted-foreground", unknown && "text-warning")}>
                      {unknown ? cadenceText(s) : `${cadenceText(s)} · ${price}`}
                    </span>
                  </div>
                </div>
                <div className="relative h-7">
                  {/* 生效期 */}
                  <span className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-foreground/12 dark:bg-foreground/20" style={{ left: `${x(start)}%`, width: `${Math.max(0.6, x(end) - x(start))}%` }} />
                  {/* 试用 */}
                  {s.trial_until && s.started_on && (
                    <span className="trial-stripes absolute top-1/2 h-3 -translate-y-1/2 rounded-sm border border-info/50" style={{ left: `${x(s.started_on)}%`, width: `${Math.max(0.8, x(s.trial_until) - x(s.started_on))}%` }} title={`试用 ${mmdd(s.started_on)} 至 ${mmdd(s.trial_until)}`} />
                  )}
                  {/* 退订生效 */}
                  {s.cancel_effective_at && (
                    <span className="absolute top-1/2 h-4 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-negative" style={{ left: `${x(s.cancel_effective_at)}%` }} title={`${mmdd(s.cancel_effective_at)} 标了已退订`} />
                  )}
                  {/* 已发生的扣费 */}
                  {s.charges.filter((c) => c.date >= from && c.date <= to).map((c) => (
                    <span
                      key={c.entry_id}
                      className={cn(
                        dot,
                        c.status === "pending" ? "border-2 border-warning bg-card" : c.after_cancel ? "bg-negative ring-3 ring-negative/30" : "bg-[var(--series-1)]",
                      )}
                      style={{ left: `${x(c.date)}%` }}
                      title={`${mmdd(c.date)} ${c.status === "pending" ? "待确认（不计入）" : c.after_cancel ? "退订后仍扣" : chargeLabel} ${money(c.amount_minor)}${c.price_up ? " · 涨价" : ""}`}
                    />
                  ))}
                  {/* 观察到 / 已通知的涨价 */}
                  {s.price_changes.filter((p) => p.to_minor > p.from_minor && p.date >= from && p.date <= to).map((p) => (
                    <TrendingUp
                      key={`${p.date}-up`}
                      className="absolute -top-1 size-3.5 -translate-x-1/2 text-negative"
                      strokeWidth={2.25}
                      style={{ left: `${x(p.date)}%` }}
                      aria-label={`${mmdd(p.date)} 涨价 ${money(p.from_minor)} → ${money(p.to_minor)}${p.announced ? "（已通知）" : ""}`}
                    />
                  ))}
                  {/* 预计（不计入） */}
                  {s.forecasts.filter((f) => f.date <= to).map((f) =>
                    f.kind === "manual" ? (
                      <span key={f.date} className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px] bg-warning" style={{ left: `${x(f.date)}%` }} title={`${mmdd(f.date)} 需手动续 ${money(f.amount_minor)}`} />
                    ) : (
                      <span
                        key={f.date}
                        className={cn(dot, "border-2 border-dashed bg-card", f.kind === "after_cancel" ? "border-negative" : f.kind === "trial_convert" ? "border-info" : "border-muted-foreground")}
                        style={{ left: `${x(f.date)}%` }}
                        title={`${mmdd(f.date)} 预计${f.kind === "after_cancel" ? "（若不处理还会扣）" : f.kind === "trial_convert" ? "（试用转正）" : f.kind === "variable" ? "（金额不定）" : ""} ${f.amount_minor == null ? "" : money(f.amount_minor)} · 不计入`}
                      />
                    ),
                  )}
                  {unknown && (
                    <span className="absolute top-1/2 right-0 -translate-y-1/2 rounded-full border border-dashed px-1.5 text-xs text-muted-foreground" title="至少两期相邻扣费才能给出周期，这里不预计">
                      <CircleHelp className="mr-0.5 inline size-3" strokeWidth={1.75} aria-hidden />不预计
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <GanttLegend chargeLabel={chargeLabel} />
    </div>
  );
}

function GanttLegend({ chargeLabel }: { chargeLabel: string }) {
  const item = (mark: React.ReactNode, text: string) => (
    <span className="inline-flex items-center gap-1.5">
      <span className="relative inline-grid h-3 w-4 place-items-center" aria-hidden>{mark}</span>
      {text}
    </span>
  );
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
      {item(<i className="size-2.5 rounded-full bg-[var(--series-1)]" />, chargeLabel)}
      {item(<i className="size-2.5 rounded-full border-2 border-warning bg-card" />, "待确认（不计入）")}
      {item(<i className="h-1.5 w-4 rounded-full bg-foreground/15" />, "生效期")}
      {item(<i className="size-2.5 rounded-full border-2 border-dashed border-muted-foreground bg-card" />, "预计（不计入）")}
      {item(<i className="trial-stripes h-3 w-4 rounded-sm border border-info/50" />, "试用")}
      {item(<i className="size-2.5 rounded-full bg-negative ring-3 ring-negative/30" />, "已退仍扣")}
      {item(<i className="size-2.5 rotate-45 rounded-[2px] bg-warning" />, "需手动续")}
      {item(<TrendingUp className="size-3.5 text-negative" strokeWidth={2.25} />, "涨价")}
      {item(<CircleHelp className="size-3.5" strokeWidth={1.75} />, "周期未知，不预计")}
    </div>
  );
}
