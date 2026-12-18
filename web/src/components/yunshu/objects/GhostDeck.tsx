import { useRef, type CSSProperties, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { DeckShape } from "./deck-geometry";
import { useIdleMotion } from "./useIdleMotion";

export interface GhostDeckProps {
  /** 与该模块真实卡组一致的画幅：票根/凭证用 portrait，卡包/券/钥匙/信封用 landscape */
  shape?: DeckShape;
  /** 中心幽灵卡上的模块图标（lucide） */
  icon: LucideIcon;
  /** 幽灵卡面上的一行小字（例如「订阅票根」「银行卡」），说明这里将来会出现什么 */
  objectLabel: string;
  title: ReactNode;
  description?: ReactNode;
  /** 至多两个动作（主动作在前） */
  actions?: ReactNode;
  className?: string;
  testId?: string;
  /** 紧凑：嵌在已有区块里时缩小舞台高度 */
  size?: "default" | "compact";
}

const GHOST_OFFSETS = [-1, 1, 0] as const;

/**
 * 幽灵器物（UI-SYSTEM-V3 §1.1 空态）：没有数据时，展示与该模块真实卡组同形、同姿态的三张虚线卡，
 * 首次出现时从叠放「发牌」展开，中心卡在空闲时轻微浮动——告诉用户「这里会出现什么」，而不是一个空白框。
 */
export function GhostDeck({
  shape = "portrait",
  icon: Icon,
  objectLabel,
  title,
  description,
  actions,
  className,
  testId,
  size = "default",
}: GhostDeckProps) {
  const host = useRef<HTMLDivElement>(null);
  useIdleMotion(host);
  return (
    <div
      ref={host}
      className={cn("ys-ghost-deck", className)}
      data-shape={shape}
      data-size={size}
      data-artifact="ghost"
      data-testid={testId}
      role="status"
    >
      <div className="ys-ghost-fan" aria-hidden="true">
        {GHOST_OFFSETS.map((f) => (
          <div
            key={f}
            className="ys-ghost-card ys-obj-surface ys-mat-paper"
            data-offset={f}
            style={{ "--ghost-f": f } as CSSProperties}
          >
            {f === 0 ? (
              <span className="ys-ghost-face">
                <span className="ys-ghost-emblem">
                  <Icon className="size-6" strokeWidth={1.75} aria-hidden="true" />
                </span>
                <span className="ys-ghost-label">{objectLabel}</span>
                <span className="ys-ghost-lines">
                  <span />
                  <span />
                  <span />
                </span>
              </span>
            ) : (
              <span className="ys-ghost-lines ys-ghost-lines-side">
                <span />
                <span />
              </span>
            )}
          </div>
        ))}
      </div>
      <div className="ys-ghost-copy">
        <p className="text-base font-semibold text-foreground">{title}</p>
        {description ? <p className="max-w-sm text-sm text-muted-foreground">{description}</p> : null}
        {actions ? <div className="mt-1 flex flex-wrap items-center justify-center gap-2">{actions}</div> : null}
      </div>
    </div>
  );
}
