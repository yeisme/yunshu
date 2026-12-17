import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "cn";

/**
 * 整页加载骨架：路由分包加载、账本切换（数据集尚未就绪）时占位。
 * 形状对应 V3 页框：标题行 → 主角器物舞台 → 三格指标 → 台面面板；120ms 后才淡入（快速加载不闪），
 * 各块沿用 motion.css 的入场交错，骨架流光由 shell.css 统一驱动。
 */
export function PageSkeleton({ label = "正在打开页面", className }: { label?: string; className?: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      data-testid="page-skeleton"
      className={cn("ys-page-skeleton grid gap-4", className)}
    >
      <span className="sr-only">{label}</span>
      <div className="flex items-end justify-between gap-4" aria-hidden="true">
        <div className="grid gap-2">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-7 w-48 max-sm:w-36" />
        </div>
        <Skeleton className="h-8 w-28 rounded-full max-sm:w-20" />
      </div>
      <Skeleton className="h-52 w-full rounded-lg max-md:h-40" aria-hidden="true" />
      <div className="grid gap-4 md:grid-cols-3" aria-hidden="true">
        <Skeleton className="h-24 rounded-lg" />
        <Skeleton className="h-24 rounded-lg max-md:hidden" />
        <Skeleton className="h-24 rounded-lg max-md:hidden" />
      </div>
      <Skeleton className="h-64 w-full rounded-lg max-md:h-48" aria-hidden="true" />
    </div>
  );
}
