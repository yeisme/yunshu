import type { CSSProperties, HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

/**
 * 六材物理器物材质（UI-SYSTEM-V4 §2）：
 *   paper      宣纸：书册内页、票根、小票、还款券、预算信封、本月账页、持仓凭证（纸纹受 data-paper="off" 控制）
 *   enamel     珐琅：银行卡、钥匙卡（色相来自品牌，亮度由主题锁死，保证文字对比度）
 *   porcelain  瓷釉：总览日格、FlipCard 背面来源与口径层
 *   linen      麻布精装：书册外封与书脊、目标愿景卡裱框（支持 coverTone 设置 data-cover）
 *   eink       墨水屏：电纸书阅读器单页介质与标本展陈（纸纹受 data-paper="off" 控制）
 *   brass      拉丝黄铜：预算信封绕线扣、凭证铭牌、装订夹与丝带配套金属细节
 */
export type ObjectMaterial = "paper" | "enamel" | "porcelain" | "linen" | "eink" | "brass";

export type LinenCoverTone = "indigo" | "pine" | "hemp";

export interface ObjectSurfaceProps extends HTMLAttributes<HTMLDivElement> {
  material?: ObjectMaterial;
  /** 珐琅色相（0–360）；只给色相，明度/彩度由 token 锁定 */
  hue?: number;
  /** 麻布封面预设色相（青黛 / 松墨 / 原麻）；传入时写入 data-cover */
  coverTone?: LinenCoverTone;
  /** 幽灵态：虚线边、无阴影，用于空态 */
  ghost?: boolean;
}

export function ObjectSurface({
  material = "paper",
  hue,
  coverTone,
  ghost,
  className,
  style,
  ...rest
}: ObjectSurfaceProps) {
  return (
    <div
      {...rest}
      data-material={material}
      data-cover={coverTone}
      className={cn("ys-obj-surface", `ys-mat-${material}`, ghost && "ys-obj-ghost", className)}
      style={hue == null ? style : ({ ...style, "--obj-hue": String(Math.round(hue)) } as CSSProperties)}
    />
  );
}
