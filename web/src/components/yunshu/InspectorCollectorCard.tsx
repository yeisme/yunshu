import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Compass, RotateCw, ShieldCheck, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";

export interface InspectorCollectorCardProps {
  /** 唯一切换键：标题或标的切换时触发 180° 抽卡旋转入场并复位到正面 */
  cardKey: string;
  /** 居中大图标（支持 CategoryIconBadge / BrandIcon / EntityAvatar / YunshuIcon） */
  emblem?: ReactNode;
  title: string;
  subtitle?: string;
  /** 语义 CSS 变量（禁止传入硬编码 #hex），驱动卡面微淡底色与边框强调 */
  accentColor?: string;
  /** 翻转背面展示的口径/核验摘要 */
  backSummary?: string;
  /** 翻转背面补充说明 */
  backMeta?: string;
  className?: string;
}

/**
 * 右侧检视器顶部「抽卡式悬浮 3D 大图标典藏卡」：
 * - 展开或切换左侧选中项时播放 180° 抽卡翻牌入场动画（ys-collector-card-enter）
 * - 静止时轻柔悬浮摇曳，悬停随指针 3D 倾斜（--tilt-x / --tilt-y）并呈现纸面光泽
 * - 居中展示 88px 大尺寸手绘图标舞台与背景暗纹呼应
 * - 点击或按 Enter/Space 触发 180° 3D 翻转查看背面手账核验印记
 */
export function InspectorCollectorCard({
  cardKey,
  emblem,
  title,
  subtitle,
  accentColor,
  backSummary,
  backMeta,
  className,
}: InspectorCollectorCardProps) {
  const [flipped, setFlipped] = useState(false);
  const [tilt, setTilt] = useState<{ rx: number; ry: number; px: number; py: number }>({
    rx: 0,
    ry: 0,
    px: 50,
    py: 26,
  });
  const cardRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setFlipped(false);
    setTilt({ rx: 0, ry: 0, px: 50, py: 26 });
  }, [cardKey]);

  const handlePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "touch") return;
    const el = cardRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width) * 2 - 1));
    const ny = Math.max(-1, Math.min(1, ((event.clientY - rect.top) / rect.height) * 2 - 1));
    setTilt({
      rx: Number((-ny * 10).toFixed(2)),
      ry: Number((nx * 13).toFixed(2)),
      px: Math.round(((nx + 1) / 2) * 100),
      py: Math.round(((ny + 1) / 2) * 100),
    });
  };

  const resetTilt = () => {
    setTilt({ rx: 0, ry: 0, px: 50, py: 26 });
  };

  const stageStyle = {
    "--tilt-x": `${tilt.rx}deg`,
    "--tilt-y": `${tilt.ry}deg`,
    "--sheen-x": `${tilt.px}%`,
    "--sheen-y": `${tilt.py}%`,
    ...(accentColor ? { "--collector-accent": accentColor } : {}),
  } as CSSProperties;

  const fallbackEmblem = (
    <span className="ys-icon-plate grid size-20 place-items-center">
      <Compass className="size-11" strokeWidth={2.05} aria-hidden="true" />
    </span>
  );

  return (
    <div
      key={cardKey}
      data-slot="inspector-collector-stage"
      className={cn("ys-collector-stage ys-collector-card-enter mx-auto w-full max-w-[21rem]", className)}
      style={stageStyle}
    >
      <button
        ref={cardRef}
        type="button"
        data-testid="inspector-collector-card"
        data-flipped={flipped ? "true" : "false"}
        aria-pressed={flipped}
        aria-label={`${title} 收藏检视卡，${flipped ? "当前为背面，点击翻回正面" : "点击 3D 翻转查看背面摘要"}`}
        onPointerMove={handlePointerMove}
        onPointerLeave={resetTilt}
        onBlur={resetTilt}
        onClick={() => setFlipped((v) => !v)}
        className="ys-collector-card group/collector relative block w-full cursor-pointer text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
      >
        <span className="ys-collector-float block w-full">
          <span className="ys-collector-rotor block w-full">
            {/* 卡面正面：抽卡典藏风格居中超大图标舞台 */}
            <span className="ys-collector-face ys-collector-front flex min-h-[13.5rem] flex-col items-center justify-between gap-3 px-5 py-4 text-center">
              <span className="ys-collector-sheen pointer-events-none" aria-hidden="true" />
              <span className="ys-collector-watermark pointer-events-none" aria-hidden="true">
                {emblem ?? fallbackEmblem}
              </span>

              <span className="relative z-[1] flex w-full items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-card/85 px-2.5 py-0.5 text-[11px] font-semibold text-primary">
                  <Sparkles className="size-3" strokeWidth={2} aria-hidden="true" />
                  手绘典藏卡
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border-hairline bg-card/85 px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors group-hover/collector:border-primary/45 group-hover/collector:text-primary">
                  <RotateCw className="size-3" strokeWidth={2} aria-hidden="true" />
                  点击旋转
                </span>
              </span>

              <span
                data-slot="collector-emblem"
                className="ys-collector-emblem grid size-24 shrink-0 place-items-center"
                aria-hidden="true"
              >
                {emblem ?? fallbackEmblem}
              </span>

              <span className="relative z-[1] flex w-full flex-col items-center gap-0.5">
                <span className="max-w-full truncate text-base font-semibold tracking-tight text-foreground">
                  {title}
                </span>
                {subtitle ? (
                  <span className="line-clamp-2 text-xs leading-5 text-muted-foreground">
                    {subtitle}
                  </span>
                ) : (
                  <span className="text-xs text-muted-foreground">
                    悬停倾斜视角 · 点击翻转背面印记
                  </span>
                )}
              </span>
            </span>

            {/* 卡面背面：口径核验与手账收藏印记 */}
            <span className="ys-collector-face ys-collector-back flex min-h-[13.5rem] flex-col justify-between gap-3 p-5 text-left">
              <span className="ys-collector-sheen pointer-events-none" aria-hidden="true" />
              <span className="relative z-[1] flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary">
                  <ShieldCheck className="size-3.5 shrink-0" strokeWidth={2} aria-hidden="true" />
                  手账检视印记
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border-hairline bg-card/85 px-2 py-0.5 text-[11px] text-muted-foreground">
                  <RotateCw className="size-3" strokeWidth={2} aria-hidden="true" />
                  翻回正面
                </span>
              </span>
              <span className="relative z-[1] flex flex-col gap-1.5">
                <span className="truncate text-base font-semibold text-foreground">{title}</span>
                <span className="line-clamp-3 text-xs leading-5 text-muted-foreground">
                  {backSummary || subtitle || "所有数据均来自本机 SQLite 真实账本，可随时对照左侧高亮条目直接点击切换。"}
                </span>
                {backMeta ? (
                  <span className="truncate rounded-md border border-border-hairline bg-card/70 px-2 py-1 font-mono text-[11px] text-muted-foreground">
                    {backMeta}
                  </span>
                ) : null}
              </span>
              <span className="relative z-[1] flex items-center justify-between text-[11px] text-muted-foreground/80">
                <span>左侧已高亮对照条目</span>
                <span>云枢 · 实体账本</span>
              </span>
            </span>
          </span>
        </span>
      </button>
    </div>
  );
}
