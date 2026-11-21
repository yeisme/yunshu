import type { FreshTier } from "@/lib/derive/settings";
import { cn } from "@/lib/utils";

const TIER: Record<FreshTier, { color: string; text: string }> = {
  fresh: { color: "var(--state-positive)", text: "不到 1 天" },
  recent: { color: "var(--state-info)", text: "1–7 天" },
  aging: { color: "color-mix(in oklab, var(--state-info) 45%, var(--muted-foreground))", text: "7 天到阈值" },
  stale: { color: "var(--state-warning)", text: "超过阈值" },
  never: { color: "transparent", text: "未连接" },
};

/** 距今多久：7 小时前 / 2.7 天前 / 52 天前 / 从未连接 */
export function ageText(age: number | null): string {
  if (age == null) return "从未连接";
  if (age < 1) return `${Math.max(1, Math.round(age * 24))} 小时前`;
  if (age < 10) return `${age.toFixed(1)} 天前`;
  return `${Math.round(age)} 天前`;
}

/** 水位条：越满越新；颜色按新鲜度分档，「未连接」是虚线空槽（不是 0 格）。 */
export function FreshnessBar({ tier, level, label, className }: { tier: FreshTier; level: number; label: string; className?: string }) {
  return (
    <span
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(level * 100)}
      title={label}
      className={cn("relative block h-2 w-full overflow-hidden rounded-full", tier === "never" ? "border border-dashed border-muted-foreground/50" : "bg-muted", className)}
    >
      <span className="absolute inset-y-0 left-0 rounded-full transition-[width]" style={{ width: `${level * 100}%`, background: TIER[tier].color }} />
    </span>
  );
}

export function FreshnessLegend() {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {(Object.keys(TIER) as FreshTier[]).map((t) => (
        <span key={t} className="inline-flex items-center gap-1.5">
          <i className={cn("inline-block h-2 w-4 rounded-full", t === "never" && "border border-dashed border-muted-foreground/60")} style={{ background: TIER[t].color }} aria-hidden />
          {TIER[t].text}
        </span>
      ))}
    </div>
  );
}

export const TIER_TEXT: Record<FreshTier, string> = { fresh: "新鲜", recent: "较新", aging: "偏旧", stale: "过期", never: "未连接" };
