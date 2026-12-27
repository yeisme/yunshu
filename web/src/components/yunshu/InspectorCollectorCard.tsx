import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Compass, RotateCw } from "@/lib/ink-icons";
import { useIdleMotion } from "@/components/yunshu/objects/useIdleMotion";
import { cn } from "@/lib/utils";

export interface InspectorCollectorFact {
  label: string;
  value: string;
  tone?: "default" | "positive" | "negative" | "warning" | "muted";
}

export interface InspectorCollectorSpecRow {
  label: string;
  value: string;
  mono?: boolean;
}

export interface InspectorCollectorCardProps {
  /** 唯一切换键：标题或标的切换时触发落牌入场并复位到正面 */
  cardKey: string;
  /** 卡面插图或商标（支持 CategoryIconBadge / BrandIcon / EntityAvatar / YunshuIcon） */
  emblem?: ReactNode;
  title: string;
  subtitle?: string;
  /** 顶部左侧发丝轨眉标（如「支出分类 · 排名 #5」），未传时显示精简标目 */
  kicker?: string;
  /** 正面核心财务主数（如「¥332.00」）；传入时呈现瑞士/日式财务标本卡排版 */
  primaryValue?: string;
  /** 核心主数下方辅助说明（如「占总额 5.0% · 1 笔已确认」） */
  primarySub?: string;
  /** 正面底部发丝线事实读数（最多展示 3 项，零套框） */
  facts?: readonly InspectorCollectorFact[];
  /** 语义 CSS 变量（禁止传入硬编码 #hex），驱动徽章凹槽描边与色标印点 */
  accentColor?: string;
  /** 翻转背面展示的口径/核验摘要 */
  backSummary?: string;
  /** 翻转背面补充说明 */
  backMeta?: string;
  /** 翻转背面结构化发丝线规格表（手表保修卡式键值表） */
  backSpecs?: readonly InspectorCollectorSpecRow[];
  className?: string;
}

const FACT_TONE_CLASS: Record<NonNullable<InspectorCollectorFact["tone"]>, string> = {
  default: "text-foreground",
  positive: "text-positive",
  negative: "text-negative",
  warning: "text-warning",
  muted: "ys-collector-muted",
};

/**
 * 右侧检视器顶部 3D 翻面财务标本卡（UI-SYSTEM-V3 棉质档案纸 / 瓷面规格卡）：
 * - 单一 perspective 挂在按钮本身，空闲轻浮位于透视层外且纯 2D，杜绝 WebKit / WKWebView 3D 斜切与透穿
 * - 正面采用温润棉质档案纸 + 压印发丝内框 + 内凹瓷质徽章槽，数字作为视觉主角
 * - 背面采用釉面瓷质规格表（口径版本、统计范围、笔数、来源覆盖），冷静克制无徽章堆砌
 */
export function InspectorCollectorCard({
  cardKey,
  emblem,
  title,
  subtitle,
  kicker,
  primaryValue,
  primarySub,
  facts,
  accentColor,
  backSummary,
  backMeta,
  backSpecs,
  className,
}: InspectorCollectorCardProps) {
  const [flipped, setFlipped] = useState(false);
  const frame = useRef(0);
  const cardRef = useRef<HTMLButtonElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  useIdleMotion(stageRef);

  const resetTilt = () => {
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = 0;
    for (const prop of ["--tilt-x", "--tilt-y", "--sheen-x", "--sheen-y"]) {
      cardRef.current?.style.removeProperty(prop);
    }
  };

  useEffect(() => {
    setFlipped(false);
    resetTilt();
    return () => { if (frame.current) cancelAnimationFrame(frame.current); };
  }, [cardKey]);

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "touch" || frame.current || document.documentElement.dataset.motion !== "expressive"
      || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const { clientX, clientY } = event;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const el = cardRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = Math.max(-1, Math.min(1, (clientX - rect.left) / rect.width * 2 - 1));
      const ny = Math.max(-1, Math.min(1, (clientY - rect.top) / rect.height * 2 - 1));
      el.style.setProperty("--tilt-x", (-ny * 2.4).toFixed(2) + "deg");
      el.style.setProperty("--tilt-y", (nx * 3).toFixed(2) + "deg");
      el.style.setProperty("--sheen-x", Math.round((nx + 1) * 50) + "%");
      el.style.setProperty("--sheen-y", Math.round((ny + 1) * 50) + "%");
    });
  };

  const handleToggleFlip = () => {
    resetTilt();
    setFlipped((v) => !v);
  };

  const stageStyle = accentColor ? { "--collector-accent": accentColor } as CSSProperties : undefined;

  const fallbackEmblem = <Compass size={36} strokeWidth={1.45} aria-hidden="true" />;

  const visibleFacts = (facts ?? []).slice(0, 3);
  const resolvedSpecs: readonly InspectorCollectorSpecRow[] =
    backSpecs && backSpecs.length > 0
      ? backSpecs.slice(0, 4)
      : [
          { label: "标目", value: title },
          {
            label: "核验",
            value: backSummary || subtitle || "来自本机账本记录",
          },
          ...(backMeta ? [{ label: "口径", value: backMeta, mono: true }] : []),
        ];

  const resolvedKicker = kicker || (primaryValue ? title : "档案标本");
  const showSpecimenTitle = Boolean(primaryValue && kicker && title && title !== kicker);

  return (
    <div
      key={cardKey}
      ref={stageRef}
      data-slot="inspector-collector-stage"
      className={cn("ys-collector-stage ys-collector-card-enter w-full", className)}
      style={stageStyle}
    >
      <div className="ys-collector-float w-full" data-flipped={flipped ? "true" : "false"}>
        <button
          ref={cardRef}
          type="button"
          data-testid="inspector-collector-card"
          data-flipped={flipped ? "true" : "false"}
          aria-pressed={flipped}
          aria-label={`${title} 检视卡，${flipped ? "当前为背面，点击翻回正面" : "点击翻转查看数据口径"}`}
          onPointerMove={handlePointerMove}
          onPointerLeave={resetTilt}
          onBlur={resetTilt}
          onClick={handleToggleFlip}
          className="ys-collector-card group/collector relative block w-full cursor-pointer text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
        >
          <span className="ys-collector-rotor block w-full">
            {/* 正面：温润棉质档案纸 + 压印发丝内框 + 内凹瓷质徽章槽 */}
            <span
              inert={flipped} aria-hidden={flipped}
              className="ys-collector-face ys-collector-front min-h-[10.5rem]"
            >
              <span className="ys-collector-clip gap-3 px-5 py-4">
                <span className="ys-collector-sheen pointer-events-none" aria-hidden="true" />

                <span className="ys-collector-rule relative z-[1] flex items-center justify-between gap-2 border-b pb-2.5">
                  <span className="ys-collector-muted flex min-w-0 items-center gap-1.5 text-2xs font-medium tracking-wider">
                    {accentColor ? <span className="ys-collector-dot" aria-hidden="true" /> : null}
                    <span className="truncate">{resolvedKicker}</span>
                  </span>
                  <span className="ys-collector-muted inline-flex shrink-0 items-center gap-1 text-2xs font-medium transition-colors group-hover/collector:text-foreground">
                    口径
                    <RotateCw className="size-3" strokeWidth={1.75} aria-hidden="true" />
                  </span>
                </span>

                {primaryValue ? (
                  <span className="relative z-[1] flex flex-1 items-center gap-4 py-1">
                    <span
                      data-slot="collector-emblem"
                      className="ys-collector-emblem grid size-[3.25rem] shrink-0 place-items-center"
                      aria-hidden="true"
                    >
                      {emblem ?? fallbackEmblem}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      {showSpecimenTitle ? (
                        <span className="ys-collector-muted truncate text-xs font-medium">
                          {title}
                        </span>
                      ) : null}
                      <span
                        data-slot="collector-primary-value"
                        className="num truncate text-3xl leading-tight font-semibold tracking-tight text-foreground"
                      >
                        {primaryValue}
                      </span>
                      {primarySub ? (
                        <span className="ys-collector-muted num truncate text-xs leading-4">
                          {primarySub}
                        </span>
                      ) : null}
                    </span>
                  </span>
                ) : (
                  <span className="relative z-[1] flex flex-1 items-center gap-4 py-1.5">
                    <span
                      data-slot="collector-emblem"
                      className="ys-collector-emblem grid size-[3.25rem] shrink-0 place-items-center"
                      aria-hidden="true"
                    >
                      {emblem ?? fallbackEmblem}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="truncate text-base font-semibold tracking-tight text-foreground">
                        {title}
                      </span>
                      {subtitle ? (
                        <span className="ys-collector-muted line-clamp-2 text-xs leading-5">
                          {subtitle}
                        </span>
                      ) : null}
                    </span>
                  </span>
                )}

                {visibleFacts.length > 0 ? (
                  <span
                    className="ys-collector-rule relative z-[1] grid divide-x divide-border-hairline border-t pt-2.5"
                    style={{ gridTemplateColumns: `repeat(${visibleFacts.length}, minmax(0, 1fr))` }}
                  >
                    {visibleFacts.map((fact, idx) => (
                      <span
                        key={`${fact.label}-${idx}`}
                        className={cn(
                          "flex min-w-0 flex-col gap-0.5",
                          idx > 0 && "pl-3",
                          idx < visibleFacts.length - 1 && "pr-3",
                        )}
                      >
                        <span className="ys-collector-muted truncate text-2xs leading-4">
                          {fact.label}
                        </span>
                        <span
                          className={cn(
                            "num truncate text-xs leading-4 font-semibold",
                            FACT_TONE_CLASS[fact.tone ?? "default"],
                          )}
                        >
                          {fact.value}
                        </span>
                      </span>
                    ))}
                  </span>
                ) : null}
              </span>
            </span>

            {/* 背面：釉面瓷质规格表（手表保修卡式发丝线键值列） */}
            <span
              inert={!flipped} aria-hidden={!flipped}
              className="ys-collector-face ys-collector-back min-h-[10.5rem]"
            >
              <span className="ys-collector-clip justify-between gap-2.5 px-5 py-4 text-left">
                <span className="ys-collector-sheen pointer-events-none" aria-hidden="true" />

                <span className="ys-collector-rule relative z-[1] flex items-center justify-between gap-2 border-b pb-2.5">
                  <span className="truncate text-2xs font-semibold tracking-wider text-foreground">
                    数据口径
                  </span>
                  <span className="ys-collector-muted inline-flex shrink-0 items-center gap-1 text-2xs font-medium transition-colors group-hover/collector:text-foreground">
                    正面
                    <RotateCw className="size-3" strokeWidth={1.75} aria-hidden="true" />
                  </span>
                </span>

                <span
                  data-slot="collector-back-specs"
                  className="relative z-[1] flex flex-1 flex-col justify-center divide-y divide-border-hairline"
                >
                  {resolvedSpecs.map((spec, idx) => (
                    <span
                      key={`${spec.label}-${idx}`}
                      className="flex items-baseline justify-between gap-3 py-1.5 first:pt-0.5 last:pb-0.5"
                    >
                      <span className="ys-collector-muted shrink-0 text-2xs leading-4">
                        {spec.label}
                      </span>
                      <span
                        className={cn(
                          "num min-w-0 truncate text-right text-xs leading-4 font-medium text-foreground",
                          spec.mono && "font-mono text-2xs",
                        )}
                        title={spec.value}
                      >
                        {spec.value}
                      </span>
                    </span>
                  ))}
                </span>
              </span>
            </span>
          </span>
        </button>
      </div>
    </div>
  );
}
