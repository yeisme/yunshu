import { useId, useState, type ReactNode } from "react";
import { ChevronDown, CircleCheck, Info, AlertCircle, X } from "@/lib/ink-icons";
import { OctagonAlert, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export type NoticeTone = "info" | "warning" | "negative" | "positive" | "neutral";

const TONE_ICON: Record<NoticeTone, LucideIcon> = {
  info: Info,
  warning: AlertCircle,
  negative: OctagonAlert,
  positive: CircleCheck,
  neutral: Info,
};

const DISMISS_STORAGE_PREFIX = "yunshu:notice-dismissed:";

function readDismissed(dismissKey?: string): boolean {
  if (!dismissKey || typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(DISMISS_STORAGE_PREFIX + dismissKey) === "1";
  } catch {
    return false;
  }
}

function writeDismissed(dismissKey?: string): void {
  if (!dismissKey || typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(DISMISS_STORAGE_PREFIX + dismissKey, "1");
  } catch {
    // 隐私模式静默忽略
  }
}

export interface NoticeProps {
  tone?: NoticeTone;
  /** 换掉按语气给的默认图标 */
  icon?: LucideIcon;
  /** 一句话结论（≤ 2 行，超出截断）；细节放 points / detail，不要拼长句 */
  title: ReactNode;
  /** 要点（例如来源名、区间），以 chip 呈现，最多显示 maxPoints 个，其余折叠为「+N」 */
  points?: readonly ReactNode[];
  maxPoints?: number;
  /** 展开后显示的完整细节（列表、表格、说明） */
  detail?: ReactNode;
  detailLabel?: string;
  /** 右侧动作（链接或按钮） */
  action?: ReactNode;
  /** 允许用户关闭提示条；配合 dismissKey 在当前会话内记住关闭状态 */
  dismissible?: boolean;
  /** 会话级去重键（写入 sessionStorage），避免重复弹出已关闭提示 */
  dismissKey?: string;
  onDismiss?: () => void;
  role?: "status" | "alert";
  className?: string;
  testId?: string;
  id?: string;
}

/**
 * 提示条（UI-SYSTEM-V3 §2.2「Notice」，反文字墙）：
 * 一行结论 + 最多 3 个要点 chip + 「+N」+ 可展开的详情。任何「把一组对象拼成一句话」的提示都必须用它，
 * 由 layout-audit 校验 [data-notice] 内单段文字 ≤ 80 字。
 */
export function Notice({
  tone = "info",
  icon,
  title,
  points = [],
  maxPoints = 3,
  detail,
  detailLabel = "详情",
  action,
  dismissible = false,
  dismissKey,
  onDismiss,
  role = "status",
  className,
  testId,
  id,
}: NoticeProps) {
  const canDismiss = dismissible || Boolean(dismissKey);
  const [dismissed, setDismissed] = useState<boolean>(() => (canDismiss ? readDismissed(dismissKey) : false));
  const [open, setOpen] = useState(false);
  const detailId = useId();

  if (canDismiss && dismissed) return null;

  const Icon = icon ?? TONE_ICON[tone];
  const shown = points.slice(0, maxPoints);
  const hidden = points.length - shown.length;

  const handleDismiss = () => {
    writeDismissed(dismissKey);
    setDismissed(true);
    onDismiss?.();
  };

  return (
    <div
      id={id}
      role={role}
      aria-live={role === "alert" ? "assertive" : "polite"}
      data-notice=""
      data-tone={tone}
      data-testid={testId}
      className={cn("ys-notice", className)}
    >
      <div className="ys-notice-row">
        <span className="ys-notice-icon" aria-hidden="true">
          <Icon className="size-4" strokeWidth={1.75} />
        </span>
        <div className="ys-notice-main">
          <p className="ys-notice-title">{title}</p>
          {shown.length > 0 && (
            <ul className="ys-notice-points">
              {shown.map((point, i) => (
                <li key={i} className="ys-notice-chip">
                  {point}
                </li>
              ))}
              {hidden > 0 &&
                (detail ? (
                  <li>
                    <button
                      type="button"
                      className="ys-notice-chip ys-notice-chip-more"
                      aria-expanded={open}
                      aria-controls={detailId}
                      onClick={() => setOpen(true)}
                    >
                      +{hidden}
                    </button>
                  </li>
                ) : (
                  <li className="ys-notice-chip ys-notice-chip-more">+{hidden}</li>
                ))}
            </ul>
          )}
        </div>
        {(detail || action || canDismiss) && (
          <div className="ys-notice-actions">
            {detail ? (
              <button
                type="button"
                className="ys-notice-toggle"
                aria-expanded={open}
                aria-controls={detailId}
                onClick={() => setOpen((v) => !v)}
              >
                {open ? "收起" : detailLabel}
                <ChevronDown className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              </button>
            ) : null}
            {action}
            {canDismiss ? (
              <button
                type="button"
                aria-label="关闭提示"
                data-testid={testId ? `${testId}-dismiss` : undefined}
                onClick={handleDismiss}
                className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
              >
                <X className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        )}
      </div>
      {detail ? (
        <div id={detailId} className="ys-notice-detail" data-open={open ? "true" : "false"} inert={!open}>
          <div className="ys-notice-detail-inner">{detail}</div>
        </div>
      ) : null}
    </div>
  );
}
