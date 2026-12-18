import type { CSSProperties, HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

/**
 * 器物材质（UI-SYSTEM-V3 §1）：
 *   paper      纸：票根、小票、还款券、预算信封、本月账页（可叠纸纹，外观「纸感」开关控制）
 *   enamel     珐琅：银行卡、钥匙卡（色相来自品牌，亮度由主题锁死，保证文字对比度）
 *   porcelain  瓷：日格、时间格
 */
export type ObjectMaterial = "paper" | "enamel" | "porcelain";

export interface ObjectSurfaceProps extends HTMLAttributes<HTMLDivElement> {
  material?: ObjectMaterial;
  /** 珐琅色相（0–360）；只给色相，明度/彩度由 token 锁定 */
  hue?: number;
  /** 幽灵态：虚线边、无阴影，用于空态 */
  ghost?: boolean;
}

export function ObjectSurface({ material = "paper", hue, ghost, className, style, ...rest }: ObjectSurfaceProps) {
  return (
    <div
      {...rest}
      data-material={material}
      className={cn("ys-obj-surface", `ys-mat-${material}`, ghost && "ys-obj-ghost", className)}
      style={hue == null ? style : ({ ...style, "--obj-hue": String(Math.round(hue)) } as CSSProperties)}
    />
  );
}
