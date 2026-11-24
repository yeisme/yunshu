import { Ban, CircleDashed, CloudOff, FileUp, History, Lock, PieChart, Plug, RotateCw, Settings2, Upload, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * 空态 / 异常态的六种基本情况（加两种补充）。每种都对应一个「为什么没有数字」，不互相冒充：
 *   no_data     从没有过数据（没导入）          zero         有来源覆盖，真的是 0
 *   stale       数据旧了（照常显示，但要标）     partial      只覆盖了一部分，缺的不画成 0
 *   sync_failed 这次读取失败（不显示旧结果）     permission   没有读取权限（授权前不读、不猜）
 *   unavailable 口径不全，算不出                not_configured 这一块还没接入
 */
export type EmptyVariant = "no_data" | "zero" | "stale" | "partial" | "sync_failed" | "permission" | "unavailable" | "not_configured";

type Tone = "neutral" | "warning" | "negative" | "info";

const SPEC: Record<EmptyVariant, { icon: LucideIcon; title: string; body: string; action?: string; actionIcon?: LucideIcon; tone: Tone }> = {
  no_data: { icon: FileUp, title: "还没有数据", body: "导入第一份账单后，这里才会有数字；云枢不会用示例数字填空。", action: "导入账单", actionIcon: Upload, tone: "neutral" },
  zero: { icon: CircleDashed, title: "这段时间是 0", body: "来源已覆盖，只是没有已确认的支出——这是真的 0，不是读不到。", tone: "neutral" },
  stale: { icon: History, title: "数据可能过期", body: "最近一次成功同步已经有一段时间了；数字照常显示，但它反映的是那时的情况。", action: "去刷新", actionIcon: RotateCw, tone: "warning" },
  partial: { icon: PieChart, title: "只覆盖了一部分", body: "有来源没覆盖到今天，缺的那几天不画成 0，合计也只算已覆盖的部分。", action: "看来源", actionIcon: Settings2, tone: "warning" },
  sync_failed: { icon: CloudOff, title: "这次没读到数据", body: "读取失败了。为避免误导，不显示上一次的结果。", action: "重试", actionIcon: RotateCw, tone: "negative" },
  permission: { icon: Lock, title: "没有读取权限", body: "需要你在系统设置里允许云枢读取这个来源；授权之前不读、不猜。", action: "去授权", actionIcon: Settings2, tone: "warning" },
  unavailable: { icon: Ban, title: "算不出", body: "缺少必要的口径，所以不给数字。", tone: "neutral" },
  not_configured: { icon: Plug, title: "还没接入来源", body: "这一块需要先配置来源，云枢不会用示例数字填空。", action: "配置来源", actionIcon: Settings2, tone: "neutral" },
};

const TONE: Record<Tone, string> = {
  neutral: "bg-muted text-muted-foreground",
  info: "bg-info-bg text-info-text",
  warning: "bg-warning-bg text-warning",
  negative: "bg-negative-bg text-negative",
};

export interface EmptyStateProps {
  variant: EmptyVariant;
  title?: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  /** 换掉默认图标（例如搜索无结果用放大镜） */
  icon?: LucideIcon;
  /** 竖排块（默认）/ 紧凑块 / 横幅（页面顶部提示 partial、stale 用） */
  layout?: "block" | "compact" | "banner";
  /** @deprecated 用 layout="compact" */
  compact?: boolean;
  className?: string;
}

/** 空态：图标 + 标题 + 说明 + 至多一个动作，不用插画（refs/05 §4）。 */
export function EmptyState({ variant, title, description, actionLabel, onAction, icon, layout, compact, className }: EmptyStateProps) {
  const s = SPEC[variant];
  const Icon = icon ?? s.icon;
  const ActionIcon = s.actionIcon ?? RotateCw;
  const mode = layout ?? (compact ? "compact" : "block");
  const isError = variant === "sync_failed" || variant === "permission";
  const liveRole = isError ? "alert" : "status";
  const liveMode = isError ? "assertive" : "polite";
  const action = onAction && (
    <Button type="button" size="sm" variant="outline" onClick={onAction}>
      <ActionIcon className="size-4" strokeWidth={1.75} aria-hidden="true" />
      {actionLabel ?? s.action ?? "重试"}
    </Button>
  );
  if (mode === "banner") {
    return (
      <div className={cn("flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3", className)} role={liveRole} aria-live={liveMode} data-variant={variant}>
        <span className={cn("grid size-8 shrink-0 place-items-center rounded-full", TONE[s.tone])} aria-hidden="true">
          <Icon className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-medium">{title ?? s.title}</span>
          <span className="text-xs text-muted-foreground">{description ?? s.body}</span>
        </div>
        {action}
      </div>
    );
  }
  return (
    <div className={cn("flex flex-col items-center justify-center gap-2 text-center", mode === "compact" ? "py-6" : "py-12", className)} role={liveRole} aria-live={liveMode} data-variant={variant}>
      <span className={cn("grid size-10 place-items-center rounded-full", TONE[s.tone])} aria-hidden="true">
        <Icon className="size-5" strokeWidth={1.75} aria-hidden="true" />
      </span>
      <p className="text-base font-medium">{title ?? s.title}</p>
      <p className="max-w-sm text-sm text-muted-foreground">{description ?? s.body}</p>
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}

const PERMISSION = /permission|denied|not permitted|unauthori[sz]ed|EACCES|EPERM|未授权|无权限/i;

/**
 * 读取失败的统一出口：Go 调用报权限类错误（沙盒、文件或钥匙串授权）时提示去授权，
 * 其余显示「这次没读到」+ 重试。两种都不显示上一次的结果（ui-contract §1）。
 */
export function LoadError({ error, onRetry, layout }: { error: Error | null; onRetry: () => void; layout?: EmptyStateProps["layout"] }) {
  if (error && PERMISSION.test(`${error.name} ${error.message}`)) {
    return <EmptyState variant="permission" layout={layout} description={`${error.message}。授权之前不读、不猜。`} onAction={() => (location.hash = "/settings")} />;
  }
  return <EmptyState variant="sync_failed" layout={layout} onAction={onRetry} />;
}
