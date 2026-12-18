import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface FlipCardProps {
  front: ReactNode;
  back: ReactNode;
  flipped: boolean;
  className?: string;
  testId?: string;
}

/**
 * 翻面（UI-SYSTEM-V3 §1.2「翻面 Flip」）：正面是器物本身，背面是来源 / 口径 / 证据。
 * 不在可见面的一侧设为 inert，键盘焦点永远不会落到背面看不见的按钮上；
 * reduced 档位不做 3D 旋转，改为交叉淡入。翻面开关由调用方的按钮控制（aria-pressed）。
 */
export function FlipCard({ front, back, flipped, className, testId }: FlipCardProps) {
  return (
    <div className={cn("ys-flip", className)} data-flipped={flipped ? "true" : "false"} data-testid={testId}>
      <div className="ys-flip-rotor">
        <div className="ys-flip-face ys-flip-front" aria-hidden={flipped} inert={flipped}>
          {front}
        </div>
        <div className="ys-flip-face ys-flip-back" aria-hidden={!flipped} inert={!flipped}>
          {back}
        </div>
      </div>
    </div>
  );
}
