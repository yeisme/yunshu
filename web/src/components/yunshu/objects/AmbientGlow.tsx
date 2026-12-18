import { useId, useImperativeHandle, useRef, type Ref } from "react";
import { cn } from "@/lib/utils";

export interface AmbientGlowHandle {
  /** 不经 React 渲染直接改光晕颜色（拖动卡组时按当前卡的品牌色实时换色） */
  setColor: (color: string) => void;
}

export interface AmbientGlowProps {
  /** 任意 CSS 颜色（品牌色用 OKLCH，禁止 hex；默认跟随主题强调色） */
  color?: string;
  strength?: "soft" | "strong";
  className?: string;
  testId?: string;
  ref?: Ref<AmbientGlowHandle>;
}

/**
 * 器物舞台的环境光（UI-SYSTEM-V3 §1.1「品牌只给色相」）：一层克制的径向柔光，颜色取自当前主角器物。
 * 用 SVG radialGradient 而不是 CSS 渐变类（视觉门禁只允许 style.css 里的渐变 token），由宿主 isolate 后垫在内容之下。
 */
export function AmbientGlow({ color, strength = "soft", className, testId, ref }: AmbientGlowProps) {
  const inner = useRef<SVGStopElement>(null);
  const mid = useRef<SVGStopElement>(null);
  const gradientId = useId();
  useImperativeHandle(
    ref,
    () => ({
      setColor(next: string) {
        inner.current?.setAttribute("stop-color", next);
        mid.current?.setAttribute("stop-color", next);
      },
    }),
    [],
  );
  const fill = color ?? "var(--primary)";
  const strong = strength === "strong";
  return (
    <svg
      aria-hidden="true"
      data-testid={testId}
      viewBox="0 0 800 480"
      preserveAspectRatio="none"
      className={cn("pointer-events-none absolute inset-0 -z-10 size-full", className)}
    >
      <defs>
        <radialGradient id={gradientId} cx="50%" cy="36%" r="58%">
          <stop ref={inner} offset="0%" stopColor={fill} stopOpacity={strong ? 0.28 : 0.14} />
          <stop ref={mid} offset="52%" stopColor={fill} stopOpacity={strong ? 0.08 : 0.04} />
          <stop offset="100%" stopColor="var(--card)" stopOpacity={0} />
        </radialGradient>
      </defs>
      <rect x={0} y={0} width={800} height={480} fill={`url(#${gradientId})`} />
    </svg>
  );
}
