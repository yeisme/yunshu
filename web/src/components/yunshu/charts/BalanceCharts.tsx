import type { NetWorthPoint } from "@/mygo";
import { money, percent } from "@/lib/format";
import { cn } from "@/lib/utils";

const CLASSES: { key: keyof NetWorthPoint; label: string; note: string }[] = [
  { key: "cash_minor", label: "现金类", note: "活期、货币基金" },
  { key: "fixed_minor", label: "固收", note: "定期、短债" },
  { key: "equity_minor", label: "权益", note: "指数基金" },
  { key: "locked_minor", label: "锁定", note: "公积金" },
  { key: "self_use_minor", label: "自用", note: "按摊销余额" },
];

/** 资产构成：现在（粗条）vs 12 个月前（细条），右侧写变化额与占比变化。只吃 Go 给的净值序列首尾两点。 */
export function AllocationCompare({ series }: { series: NetWorthPoint[] }) {
  const first = series[0];
  const last = series[series.length - 1];
  if (!first || !last) return null;
  const vals = CLASSES.map((c) => ({ ...c, now: last[c.key] as number, then: first[c.key] as number }));
  const max = Math.max(...vals.map((v) => Math.max(v.now, v.then)), 1);
  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col gap-3.5">
        {vals.map((v) => {
          const delta = v.now - v.then;
          const shareNow = last.assets_minor ? v.now / last.assets_minor : 0;
          const shareThen = first.assets_minor ? v.then / first.assets_minor : 0;
          return (
            <li key={v.key} className="grid grid-cols-[4.5rem_1fr_auto] items-center gap-3">
              <span className="flex flex-col">
                <span className="text-sm font-medium">{v.label}</span>
                <span className="text-xs text-muted-foreground">{v.note}</span>
              </span>
              <span className="flex flex-col gap-1" title={`现在 ${money(v.now)} · 12 个月前 ${money(v.then)}`}>
                <span className="h-2.5 rounded-full bg-[var(--series-1)]" style={{ width: `${Math.max(1, (v.now / max) * 100)}%` }} />
                <span className="h-1 rounded-full bg-muted-foreground/40" style={{ width: `${Math.max(v.then ? 1 : 0, (v.then / max) * 100)}%` }} />
              </span>
              <span className="flex min-w-28 flex-col items-end">
                <span className="num text-sm font-medium">{money(v.now, "CNY", { whole: true })}</span>
                <span className={cn("num text-xs", delta > 0 ? "text-positive" : delta < 0 ? "text-negative" : "text-muted-foreground")}>
                  {delta === 0 ? "持平" : money(delta, "CNY", { whole: true, sign: true })} · 占比 {percent(shareThen, 0)} → {percent(shareNow, 0)}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5"><i className="h-2.5 w-4 rounded-full bg-[var(--series-1)]" aria-hidden />现在（{last.d}）</span>
        <span className="inline-flex items-center gap-1.5"><i className="h-1 w-4 rounded-full bg-muted-foreground/40" aria-hidden />12 个月前（{first.d}）</span>
      </div>
    </div>
  );
}
