import { useState } from "react";
import { Ban, ChevronDown, ChevronUp, CircleCheck, ClockAlert, History, PieChart, RefreshCw } from "lucide-react";
import type { CategoryShare, Comparison, EntryRow, Source } from "@/mygo";
import { deriveHistory } from "@/lib/derive/settings";
import { money, mmdd, percent, timeHM, PENDING_REASON } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Section } from "@/components/yunshu/Section";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { EmptyState } from "@/components/yunshu/EmptyState";
import { cn } from "@/lib/utils";

const HISTORY_PREVIEW_COUNT = 5;

const KIND = {
  sync: { icon: RefreshCw, cls: "bg-[color-mix(in_oklab,var(--state-info)_14%,transparent)] text-info" },
  confirmed: { icon: CircleCheck, cls: "bg-positive-bg text-positive" },
  pending: { icon: ClockAlert, cls: "bg-[var(--state-warning-bg)] text-warning" },
  excluded: { icon: Ban, cls: "bg-muted text-muted-foreground" },
} as const;

/** 确认历史：默认只展示最近 5 条，支持展开全部与 aria-live 播报（UI-BEAUTY-V1 §B Settings）。 */
export function HistorySection({ rows, sources, comparison }: { rows: EntryRow[]; sources: Source[]; comparison: Comparison | null }) {
  const [expanded, setExpanded] = useState(false);
  const { events, older } = deriveHistory(rows, sources, PENDING_REASON, 12);
  const visible = expanded ? events : events.slice(0, HISTORY_PREVIEW_COUNT);
  const canToggle = events.length > HISTORY_PREVIEW_COUNT;

  return (
    <Section
      title="确认历史"
      icon={History}
      description="每次同步与确认都留痕，撤销也是一条新记录；时间按北京时间"
      action={
        canToggle ? (
          <Button
            size="xs"
            variant="outline"
            aria-expanded={expanded}
            aria-controls="settings-history-list"
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? (
              <>
                <ChevronUp className="size-3.5" aria-hidden />
                收起至最近 5 条
              </>
            ) : (
              <>
                <ChevronDown className="size-3.5" aria-hidden />
                展开全部（{events.length}）
              </>
            )}
          </Button>
        ) : undefined
      }
    >
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {expanded ? `已展开全部 ${events.length} 条确认历史` : `当前显示最近 ${visible.length} 条确认历史`}
      </div>
      {events.length === 0 ? (
        <EmptyState variant="no_data" layout="compact" title="还没有任何同步" description="导入第一份账单后，这里按时间记下每一次同步和确认。" />
      ) : (
        <ol id="settings-history-list" className="relative flex flex-col">
          <span className="absolute top-2 bottom-2 left-[15px] w-px bg-border" aria-hidden />
          {visible.map((e) => {
            const k = KIND[e.kind];
            return (
              <li key={e.key} className="relative flex gap-3 py-2">
                <span className={cn("relative z-10 grid size-8 shrink-0 place-items-center rounded-full ring-4 ring-card", k.cls)}>
                  <k.icon className="size-4" strokeWidth={1.75} aria-hidden />
                </span>
                <div className="flex min-w-0 flex-1 flex-col">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-sm font-medium">
                      {e.merchant ? `${e.merchant} · ${e.title}` : e.title}
                      {e.kind === "sync" && <span className={cn("ml-2 text-xs font-normal", e.status === "正常" ? "text-positive" : "text-warning")}>{e.status}</span>}
                    </span>
                    {e.amount_minor != null && <MoneyCell minor={e.amount_minor} direction="expense" muted={e.kind === "pending"} struck={e.kind === "excluded"} className="shrink-0 text-sm" />}
                  </div>
                  <span className="num text-xs text-muted-foreground">{mmdd(e.at)} {timeHM(e.at)} · {e.detail}</span>
                </div>
              </li>
            );
          })}
          <li className="relative flex gap-3 py-2 text-xs text-muted-foreground">
            <span className="relative z-10 grid size-8 shrink-0 place-items-center rounded-full border border-dashed bg-card ring-4 ring-card">…</span>
            <span className="self-center">
              {!expanded && canToggle
                ? `其余 ${events.length - visible.length} 条已折叠${older > 0 ? `，更早的 ${older} 笔在账本里查` : ""}`
                : older > 0
                  ? `更早的 ${older} 笔在账本里查`
                  : comparison?.state === "not_comparable"
                    ? `${comparison.previous_label.slice(0, 5)} 以前没有任何记录：${comparison.reason}`
                    : "没有更早的记录"}
            </span>
          </li>
        </ol>
      )}
    </Section>
  );
}

/** 本月归类覆盖：已确认支出按分类切成一条横条，未归类标琥珀——规则越全，琥珀越短。 */
export function CoverageSection({ categories }: { categories: CategoryShare[] }) {
  const total = categories.reduce((s, c) => s + c.amount_minor, 0);
  const unc = categories.find((c) => c.category_id === "uncategorized")?.amount_minor ?? 0;
  const rows = [...categories].filter((c) => c.amount_minor > 0).sort((a, b) => (a.category_id === "uncategorized" ? 1 : b.category_id === "uncategorized" ? -1 : b.amount_minor - a.amount_minor));
  const shade = (i: number) => `color-mix(in oklab, var(--series-1) ${Math.max(18, 88 - i * 12)}%, transparent)`;
  return (
    <Section title="本月归类覆盖" icon={PieChart} description="本月已确认支出里，有多少已经归到分类；未归类不影响合计，只影响分类图">
      {total === 0 ? (
        <EmptyState variant="zero" layout="compact" title="本月还没有已确认支出" description="有了已确认账目才谈得上归类覆盖。" />
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex items-baseline gap-3">
            <span className="num text-2xl font-semibold tracking-tight">{percent((total - unc) / total, 1)}</span>
            <span className="text-sm text-muted-foreground">已归类 · 未归类 <span className={cn("num", unc > 0 && "text-warning")}>{money(unc)}</span></span>
          </div>
          <div className="flex h-3 w-full overflow-hidden rounded-full bg-muted" role="img" aria-label={`已归类 ${percent((total - unc) / total, 1)}，未归类 ${money(unc)}`}>
            {rows.map((c, i) => (
              <span
                key={c.category_id}
                className="h-full border-r border-card last:border-r-0"
                style={{ width: `${(c.amount_minor / total) * 100}%`, background: c.category_id === "uncategorized" ? "var(--state-warning)" : shade(i) }}
                title={`${c.name} ${money(c.amount_minor)}（${percent(c.share)}）`}
              />
            ))}
          </div>
          <ul className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-3">
            {rows.map((c, i) => (
              <li key={c.category_id} className="flex items-center gap-1.5">
                <i className="inline-block size-2.5 shrink-0 rounded-[2px]" style={{ background: c.category_id === "uncategorized" ? "var(--state-warning)" : shade(i) }} aria-hidden />
                <span className="truncate">{c.name}</span>
                <span className="num ml-auto text-muted-foreground">{percent(c.share, 0)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Section>
  );
}
