import { Ban, CircleDashed, CloudOff, FileUp, History, Lock, PieChart, Plug, RotateCw, Settings2, Upload, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { DeckShape } from "@/components/yunshu/objects/deck-geometry";
import { GhostDeck } from "@/components/yunshu/objects/GhostDeck";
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
  no_data: { icon: FileUp, title: "还没有账单 · 导入第一份开始统计", body: "导入 CSV 账单后，这里才会有数字；云枢不会用示例数字填空。", action: "导入账单", actionIcon: Upload, tone: "neutral" },
  zero: { icon: CircleDashed, title: "这段时间是 0", body: "来源已覆盖，只是没有已确认的支出——这是真的 0，不是读不到。", tone: "neutral" },
  stale: { icon: History, title: "数据可能过期 · 刷新来源同步最新状态", body: "最近一次成功同步已经有一段时间了；数字照常显示，但它反映的是那时的情况。", action: "去刷新", actionIcon: RotateCw, tone: "warning" },
  partial: { icon: PieChart, title: "只覆盖了一部分 · 查看缺失来源", body: "有来源没覆盖到今天，缺的那几天不画成 0，合计也只算已覆盖的部分。", action: "看来源", actionIcon: Settings2, tone: "warning" },
  sync_failed: { icon: CloudOff, title: "暂时读不到本地数据", body: "请检查本地账本是否正在被其他进程占用，然后点击重试；为避免误导，不显示上一次的结果。", action: "重试", actionIcon: RotateCw, tone: "negative" },
  permission: { icon: Lock, title: "没有读取权限", body: "请在系统设置或来源配置中重新授权后再试；授权之前不读、不猜。", action: "去授权", actionIcon: Settings2, tone: "warning" },
  unavailable: { icon: Ban, title: "暂时算不出 · 补齐所需数据", body: "缺少必要的口径或来源覆盖，所以不给数字。", tone: "neutral" },
  not_configured: { icon: Plug, title: "还没有接入来源 · 前往设置配置", body: "这一块需要先配置来源，云枢不会用示例数字填空。", action: "配置来源", actionIcon: Settings2, tone: "neutral" },
};

const TONE: Record<Tone, string> = {
  neutral: "bg-muted text-muted-foreground",
  info: "bg-info-bg text-info-text",
  warning: "bg-warning-bg text-warning",
  negative: "bg-negative-bg text-negative",
};

/** 幽灵器物：与该模块真实主角器物同形（UI-SYSTEM-V3 §1.1），告诉用户「这里将出现什么」。 */
export interface EmptyArtifact {
  shape?: DeckShape;
  /** 幽灵卡面上的图标，默认沿用空态图标 */
  icon?: LucideIcon;
  /** 幽灵卡面上的一行小字，例如「订阅票根」「银行卡」 */
  label: string;
}

export interface EmptyStateProps {
  variant: EmptyVariant;
  title?: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  /** 换掉默认图标（例如搜索无结果用放大镜） */
  icon?: LucideIcon;
  /** 换掉主动作按钮的图标，让图标与动作一致（例如「记一笔」用加号而不是上传箭头） */
  actionIcon?: LucideIcon;
  /** 竖排块（默认）/ 紧凑块 / 横幅（页面顶部提示 partial、stale 用） */
  layout?: "block" | "compact" | "banner";
  /** @deprecated 用 layout="compact" */
  compact?: boolean;
  /** 有主角器物的模块传入：渲染幽灵卡组而不是单个图标（banner 布局忽略） */
  artifact?: EmptyArtifact;
  className?: string;
  testId?: string;
}

/**
 * 空态：标题 + 说明 + 至多一个主动作。有主角器物的模块传 artifact，渲染同形的幽灵卡组
 * （UI-SYSTEM-V3 §1.1：任何空态都不是空白框）；其余仍是图标 + 文案。
 */
export function EmptyState({ variant, title, description, actionLabel, onAction, icon, actionIcon, layout, compact, artifact, className, testId }: EmptyStateProps) {
  const s = SPEC[variant];
  const Icon = icon ?? s.icon;
  const ActionIcon = actionIcon ?? s.actionIcon ?? RotateCw;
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
  if (artifact && mode !== "banner") {
    return (
      <GhostDeck
        shape={artifact.shape}
        icon={artifact.icon ?? Icon}
        objectLabel={artifact.label}
        title={title ?? s.title}
        description={description ?? s.body}
        actions={action || undefined}
        size={mode === "compact" ? "compact" : "default"}
        className={className}
        testId={testId}
      />
    );
  }
  if (mode === "banner") {
    return (
      <div className={cn("ys-empty flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3", className)} role={liveRole} aria-live={liveMode} data-variant={variant} data-testid={testId}>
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
    <div className={cn("ys-empty flex flex-col items-center justify-center gap-2 text-center", mode === "compact" ? "py-6" : "py-12", className)} role={liveRole} aria-live={liveMode} data-variant={variant} data-testid={testId}>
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
const LOCKED = /busy|locked|SQLITE_BUSY|database is locked/i;
const TIMEOUT = /timeout|timed out|abort|ETIMEDOUT/i;
const NETWORK = /network|fetch|ECONNREFUSED|offline|disconnected/i;
const CONFLICT = /conflict|revision|expected_revision|100%|exceed/i;
const NOT_FOUND = /not found|ENOENT|no such/i;

/**
 * 统一用户可读错误翻译（LAYOUT-SYSTEM-V1 §七.5）：
 * 永远输出「发生了什么 + 你能做什么」，绝不向界面裸露原始 Error.message 或堆栈。
 */
export function formatUserError(
  error: unknown,
  context = "读取数据",
): { kind: "permission" | "sync_failed"; title: string; description: string; inlineText: string } {
  const raw = error instanceof Error ? `${error.name} ${error.message}` : String(error ?? "");
  if (PERMISSION.test(raw)) {
    const title = "没有读取权限";
    const description = `${context}缺少系统或本地文件权限；请前往设置重新授权后再试。`;
    return { kind: "permission", title, description, inlineText: `${title}：${description}` };
  }
  if (LOCKED.test(raw)) {
    const title = "本地账本正在被占用";
    const description = `${context}时数据库正在写入；请等待当前操作完成后再重试。`;
    return { kind: "sync_failed", title, description, inlineText: `${title}：${description}` };
  }
  if (TIMEOUT.test(raw)) {
    const title = `${context}超时`;
    const description = "本地服务响应时间过长；请稍后重试，若持续超时可重新打开应用。";
    return { kind: "sync_failed", title, description, inlineText: `${title}：${description}` };
  }
  if (NETWORK.test(raw)) {
    const title = "暂时连不上本地服务";
    const description = `${context}失败，无法连接本地运行时；请确认服务已启动后重试。`;
    return { kind: "sync_failed", title, description, inlineText: `${title}：${description}` };
  }
  if (CONFLICT.test(raw)) {
    const title = "数据版本或比例冲突";
    const description = `${context}未通过校验（可能已被其他操作修改或跨事业比例超限）；请刷新页面后核对再试。`;
    return { kind: "sync_failed", title, description, inlineText: `${title}：${description}` };
  }
  if (NOT_FOUND.test(raw)) {
    const title = "找不到对应记录或文件";
    const description = `${context}时目标对象不存在或已被移走；请刷新列表后重新选择。`;
    return { kind: "sync_failed", title, description, inlineText: `${title}：${description}` };
  }
  const title = `${context}失败`;
  const description = "当前无法完成该操作，为避免误导已暂停更新；请稍后重试，或刷新页面核对状态。";
  return { kind: "sync_failed", title, description, inlineText: `${title}：${description}` };
}

/**
 * 读取失败的统一出口：按错误类别转为可读「发生了什么 + 你能做什么」，
 * 绝不展示原始异常信息，也不保留上一次旧数字（ui-contract §1）。
 */
export function LoadError({ error, onRetry, layout }: { error: Error | null; onRetry: () => void; layout?: EmptyStateProps["layout"] }) {
  const friendly = formatUserError(error, "读取账本数据");
  if (friendly.kind === "permission") {
    return (
      <EmptyState
        variant="permission"
        layout={layout}
        title={friendly.title}
        description={friendly.description}
        onAction={() => (location.hash = "/settings")}
      />
    );
  }
  return (
    <EmptyState
      variant="sync_failed"
      layout={layout}
      title={friendly.title}
      description={friendly.description}
      onAction={onRetry}
    />
  );
}
