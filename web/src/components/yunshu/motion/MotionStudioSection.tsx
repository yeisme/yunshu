import { useState } from "react";
import { Sparkles, Play, RotateCcw, Layers, Activity, MousePointerClick } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { SpatialCard, SpatialSegmentedControl } from "@/components/yunshu/spatial/SpatialPrimitives";
import { EXTENDED_SPRINGS } from "@/lib/motion/physics";
import { useMotionMode, useSpringValue } from "@/lib/motion/use-motion";
import {
  BreathingHalo,
  ExpandableSurface,
  FlipCard3D,
  GlassSheenOverlay,
  MagneticButton,
  ParallaxLayer,
  RippleSurface,
  SharedPillIndicator,
  SpotlightCard,
  Tilt3DCard,
} from "./SurfaceMotion";
import {
  AnimatedCheckmark,
  AnimatedCrossMark,
  AnimatedProgressRing,
  ConfettiBurst,
  LiquidProgressBar,
  MorphingStatusDot,
  PulseWaveBeacon,
  ShakeOnError,
  SkeletonWave,
  SuccessFlashBorder,
  type StatusDotState,
} from "./FeedbackMotion";
import {
  CurrencyRollover,
  FlipWordCycler,
  GradientShimmerText,
  HighlightSweep,
  MorphingBadgeCount,
  NumberTickerDelta,
  RollingCounter,
  ScrambleText,
  SplitTextReveal,
  TypewriterStream,
} from "./TextMotion";
import {
  AnimatedCollapseRow,
  CarouselStack,
  MarqueeStrip,
  PullToRefreshStage,
  StaggerGrid,
  StaggerList,
  SwipeToActionRow,
} from "./ListMotion";
import {
  DockMagnification,
  FloatingActionMorph,
  PageTransitionStage,
  ScrollEdgeFade,
  TooltipSpring,
} from "./NavigationMotion";

type StudioCategory = "physics" | "surface" | "feedback" | "text" | "list" | "nav";

const STUDIO_TABS = [
  { value: "surface", label: "空间卡片 (10)" },
  { value: "feedback", label: "反馈与 SVG (10)" },
  { value: "physics", label: "物理引擎 (10)" },
  { value: "text", label: "文字数字 (10)" },
  { value: "list", label: "列表手势 (8)" },
  { value: "nav", label: "导航浮层 (8)" },
] as const;

const PILL_DEMO_OPTIONS = [
  { value: "day", label: "日" },
  { value: "week", label: "周" },
  { value: "month", label: "月" },
] as const;

export interface MotionStudioSectionProps {
  extraTextDemo?: React.ReactNode;
  extraListDemo?: React.ReactNode;
  extraNavDemo?: React.ReactNode;
}

/**
 * 开源动效实验室（Motion Studio）：
 * 集中展示并交互验证 56 项动效原语，实时响应 expressive / subtle / reduced 三档设置。
 */
export function MotionStudioSection({
  extraTextDemo,
  extraListDemo,
  extraNavDemo,
}: MotionStudioSectionProps) {
  const mode = useMotionMode();
  const [expanded, setExpanded] = useState(false);
  const [tab, setTab] = useState<StudioCategory>("surface");

  // Surface demos
  const [flipped, setFlipped] = useState(false);
  const [pillVal, setPillVal] = useState<"day" | "week" | "month">("month");
  const [accOpen, setAccOpen] = useState(true);
  const [sheenActive, setSheenActive] = useState(false);

  // Feedback demos
  const [checkKey, setCheckKey] = useState(1);
  const [dotStatus, setDotStatus] = useState<StatusDotState>("syncing");
  const [ringPct, setRingPct] = useState(72);
  const [confettiOn, setConfettiOn] = useState(false);
  const [shakeCount, setShakeCount] = useState(0);
  const [flashOn, setFlashOn] = useState(false);

  // Physics demo
  const [springTarget, setSpringTarget] = useState(0);
  const springPos = useSpringValue(springTarget, EXTENDED_SPRINGS.elasticSoft, 0.05);

  // Text / List / Nav demos
  const [counterVal, setCounterVal] = useState(128);
  const [currencyCode, setCurrencyCode] = useState<"CNY" | "USD">("CNY");
  const [stackIdx, setStackIdx] = useState(1);
  const [fabOpen, setFabOpen] = useState(false);
  const [tipOpen, setTipOpen] = useState(false);
  const [routeStep, setRouteStep] = useState(0);

  return (
    <SpatialCard padding="default" data-testid="motion-studio-section">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="flex size-9 items-center justify-center rounded-xl bg-primary/12 text-primary">
            <Sparkles className="size-4.5" aria-hidden="true" />
          </span>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-foreground">开源动效组件实验室</h3>
              <Badge variant="secondary" className="text-[11px]">56 项动效原语</Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              当前生效档位：<span className="font-medium text-foreground">{mode}</span> · 零外部动效库依赖，全量支持减弱动态
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setExpanded((v) => !v)}
          data-testid="motion-studio-toggle"
        >
          {expanded ? "收起实验室" : "展开交互预览"}
        </Button>
      </div>

      <ExpandableSurface open={expanded} className={expanded ? "mt-4" : undefined}>
        {expanded && (
        <div className="flex flex-col gap-4 border-t border-border pt-4">
          <SpatialSegmentedControl
            ariaLabel="动效分类"
            value={tab}
            onChange={(v) => setTab(v as StudioCategory)}
            options={STUDIO_TABS}
            data-testid="motion-studio-tabs"
          />

          {tab === "surface" && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <Tilt3DCard className="border border-border bg-card p-4">
                <div className="text-xs font-medium text-muted-foreground">1. Tilt3DCard + 9. GlassSheenOverlay</div>
                <p className="mt-1 text-sm font-semibold">3D 透视倾斜与镜面高光</p>
                <div className="mt-3 flex items-center gap-2">
                  <Button type="button" size="xs" variant="secondary" onClick={() => setSheenActive((v) => !v)}>
                    触发高光扫过
                  </Button>
                </div>
                <GlassSheenOverlay active={sheenActive} />
              </Tilt3DCard>

              <SpotlightCard className="p-4">
                <div className="text-xs font-medium text-muted-foreground">2. SpotlightCard + 8. ParallaxLayer</div>
                <p className="mt-1 text-sm font-semibold">鼠标跟随径向聚光灯</p>
                <ParallaxLayer offsetX={flipped ? 12 : 0} offsetY={flipped ? -6 : 0} depth={0.4} className="mt-2">
                  <span className="text-xs text-muted-foreground">移动鼠标查看光斑与平面位移</span>
                </ParallaxLayer>
              </SpotlightCard>

              <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-border bg-card p-4">
                <MagneticButton
                  className="bg-primary px-4 py-2 text-xs font-medium text-primary-foreground"
                  onClick={() => setFlipped((v) => !v)}
                >
                  <MousePointerClick className="mr-1.5 size-3.5" aria-hidden="true" />
                  3. MagneticButton
                </MagneticButton>
                <RippleSurface className="cursor-pointer rounded-xl border border-border px-3 py-2 text-xs font-medium">
                  4. RippleSurface 点击水波纹
                </RippleSurface>
                <BreathingHalo tone="positive">
                  <span className="rounded-full bg-card px-2.5 py-1 text-xs font-medium">10. BreathingHalo</span>
                </BreathingHalo>
              </div>

              <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">5. FlipCard3D & 6. SharedPillIndicator</span>
                  <Button type="button" size="xs" variant="ghost" onClick={() => setFlipped((v) => !v)}>
                    翻转卡片
                  </Button>
                </div>
                <FlipCard3D
                  flipped={flipped}
                  onToggle={() => setFlipped((v) => !v)}
                  className="h-16"
                  front={
                    <div className="flex h-full items-center justify-between rounded-xl border border-border bg-muted/40 px-3 text-xs">
                      <span>正面：点击或按 Enter 翻转</span>
                      <Layers className="size-4 text-primary" aria-hidden="true" />
                    </div>
                  }
                  back={
                    <div className="flex h-full items-center justify-between rounded-xl border border-primary/40 bg-primary/10 px-3 text-xs">
                      <span>背面：3D 背面细节已展开</span>
                      <RotateCcw className="size-4 text-primary" aria-hidden="true" />
                    </div>
                  }
                />
                <SharedPillIndicator
                  ariaLabel="胶囊切换"
                  value={pillVal}
                  onChange={setPillVal}
                  options={PILL_DEMO_OPTIONS}
                />
              </div>

              <div className="rounded-2xl border border-border bg-card p-4 md:col-span-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-muted-foreground">7. ExpandableSurface（零跳变 Grid 折叠）</span>
                  <Button type="button" size="xs" variant="outline" onClick={() => setAccOpen((v) => !v)}>
                    {accOpen ? "折叠" : "展开"}
                  </Button>
                </div>
                <ExpandableSurface open={accOpen} className="mt-2">
                  <p className="rounded-xl bg-muted/50 p-3 text-xs text-muted-foreground">
                    使用 CSS Grid `0fr → 1fr` 实现平滑高度过渡，避免传统 `max-height` 造成的时序失真与焦点裁剪问题。
                  </p>
                </ExpandableSurface>
              </div>
            </div>
          )}

          {tab === "feedback" && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="flex items-center justify-between rounded-2xl border border-border bg-card p-4">
                <div className="flex items-center gap-3">
                  <AnimatedCheckmark key={`ok-${checkKey}`} played size={28} />
                  <AnimatedCrossMark key={`err-${checkKey}`} played size={28} />
                  <div>
                    <div className="text-xs font-medium">SVG 描边打钩 / 叉号</div>
                    <div className="text-[11px] text-muted-foreground">stroke-dashoffset 路径绘制</div>
                  </div>
                </div>
                <Button type="button" size="xs" variant="outline" onClick={() => setCheckKey((k) => k + 1)}>
                  重播
                </Button>
              </div>

              <div className="flex items-center justify-between rounded-2xl border border-border bg-card p-4">
                <div className="flex items-center gap-3">
                  <MorphingStatusDot status={dotStatus} size={10} />
                  <PulseWaveBeacon active={dotStatus === "syncing"} size={28} />
                  <span className="text-xs font-medium">状态点与雷达信标：{dotStatus}</span>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    const order: StatusDotState[] = ["idle", "syncing", "ok", "warn", "error"];
                    setDotStatus(order[(order.indexOf(dotStatus) + 1) % order.length]!);
                  }}
                >
                  切换状态
                </Button>
              </div>

              <div className="flex items-center justify-between rounded-2xl border border-border bg-card p-4">
                <div className="flex items-center gap-3">
                  <AnimatedProgressRing value={ringPct} size={52} label={`${ringPct}%`} />
                  <div className="w-32">
                    <div className="mb-1 text-xs font-medium">环形与流光进度</div>
                    <LiquidProgressBar value={ringPct} />
                  </div>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setRingPct((p) => (p >= 100 ? 24 : Math.min(100, p + 26)))}
                >
                  +26%
                </Button>
              </div>

              <SuccessFlashBorder active={flashOn} onDone={() => setFlashOn(false)}>
                <ShakeOnError trigger={shakeCount} className="relative flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-card p-4">
                  <ConfettiBurst active={confettiOn} />
                  <SkeletonWave className="h-3 w-16" />
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      setConfettiOn(false);
                      requestAnimationFrame(() => setConfettiOn(true));
                    }}
                  >
                    礼花庆祝
                  </Button>
                  <Button type="button" size="xs" variant="outline" onClick={() => setShakeCount((c) => c + 1)}>
                    错误抖动
                  </Button>
                  <Button type="button" size="xs" variant="outline" onClick={() => setFlashOn(true)}>
                    成功闪光
                  </Button>
                </ShakeOnError>
              </SuccessFlashBorder>
            </div>
          )}

          {tab === "physics" && (
            <div className="rounded-2xl border border-border bg-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Activity className="size-4 text-primary" aria-hidden="true" />
                  <span className="text-xs font-medium">
                    10 种阻尼弹簧预设 + useSpringValue / useSpring2D / useInertia / computeDockScale
                  </span>
                </div>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setSpringTarget((v) => (v === 0 ? 180 : 0))}
                >
                  <Play className="mr-1 size-3" aria-hidden="true" />
                  触发弹性位移
                </Button>
              </div>
              <div className="mt-3 h-10 rounded-xl bg-muted/50 p-1.5">
                <div
                  className="flex h-7 w-16 items-center justify-center rounded-lg bg-primary text-[11px] font-semibold text-primary-foreground"
                  style={{ transform: `translate3d(${springPos.toFixed(1)}px, 0, 0)` }}
                >
                  Spring
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {Object.keys(EXTENDED_SPRINGS).map((name) => (
                  <Badge key={name} variant="outline" className="text-[11px]">
                    {name}
                  </Badge>
                ))}
              </div>
            </div>
          )}

          {tab === "text" && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {extraTextDemo ?? (
                <>
                  <div className="flex items-center justify-between rounded-2xl border border-border bg-card p-4">
                    <div className="flex flex-col gap-1">
                      <span className="text-xs text-muted-foreground">RollingCounter / MorphingBadgeCount / CurrencyRollover</span>
                      <div className="flex items-center gap-2 text-lg font-semibold">
                        <RollingCounter value={counterVal} prefix="¥" />
                        <MorphingBadgeCount count={counterVal} max={99} />
                        <CurrencyRollover amountMinor={counterVal * 100} currency={currencyCode} className="text-xs text-muted-foreground" />
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        setCounterVal((v) => (v >= 200 ? 42 : v + 37));
                        setCurrencyCode((c) => (c === "CNY" ? "USD" : "CNY"));
                      }}
                    >
                      变化数值
                    </Button>
                  </div>
                  <div className="flex flex-col gap-2 rounded-2xl border border-border bg-card p-4 text-xs">
                    <SplitTextReveal text="云枢本地加密账本" by="char" />
                    <div className="flex flex-wrap items-center gap-2">
                      <ScrambleText text={`PAIR-${counterVal}`} trigger={counterVal} />
                      <NumberTickerDelta deltaMinor={counterVal * 10} label="结余" />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <GradientShimmerText active>流光强调</GradientShimmerText>
                      <HighlightSweep active>荧光笔标记</HighlightSweep>
                      <FlipWordCycler words={["省心", "安全", "离线"]} />
                    </div>
                    <TypewriterStream text="流式打字机：全本地 SQLite 账本引擎" />
                  </div>
                </>
              )}
            </div>
          )}

          {tab === "list" && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {extraListDemo ?? (
                <>
                  <div className="rounded-2xl border border-border bg-card p-4">
                    <div className="mb-2 text-xs font-medium text-muted-foreground">StaggerList / StaggerGrid / AnimatedCollapseRow</div>
                    <StaggerList direction="up">
                      <div className="rounded-lg bg-muted/50 px-3 py-1.5 text-xs">列表项 A</div>
                      <div className="rounded-lg bg-muted/50 px-3 py-1.5 text-xs">列表项 B</div>
                    </StaggerList>
                    <StaggerGrid columns={3} origin="center" className="mt-2">
                      <span className="rounded-md bg-muted/40 p-1.5 text-center text-[11px]">1</span>
                      <span className="rounded-md bg-muted/40 p-1.5 text-center text-[11px]">2</span>
                      <span className="rounded-md bg-muted/40 p-1.5 text-center text-[11px]">3</span>
                    </StaggerGrid>
                    <AnimatedCollapseRow open={accOpen} className="mt-2">
                      <div className="rounded-lg bg-muted/40 p-2 text-[11px] text-muted-foreground">折叠行展开中</div>
                    </AnimatedCollapseRow>
                  </div>
                  <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4">
                    <SwipeToActionRow leftAction="归档" rightAction="删除">
                      <div className="rounded-xl border border-border px-3 py-2 text-xs">左右滑动此行（SwipeToActionRow）</div>
                    </SwipeToActionRow>
                    <PullToRefreshStage pullDistance={28} refreshing={false}>
                      <CarouselStack
                        items={["卡 1", "卡 2", "卡 3"]}
                        activeIndex={stackIdx}
                        onSelect={setStackIdx}
                        renderItem={(it) => <div className="px-4 py-2 text-xs font-medium">{it}</div>}
                      />
                    </PullToRefreshStage>
                    <MarqueeStrip className="rounded-lg bg-muted/40 py-1.5 text-[11px] text-muted-foreground">
                      <span>本地优先</span>
                      <span>E2EE 端到端加密</span>
                      <span>零依赖弹簧动效</span>
                    </MarqueeStrip>
                  </div>
                </>
              )}
            </div>
          )}

          {tab === "nav" && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {extraNavDemo ?? (
                <>
                  <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-muted-foreground">PageTransitionStage & TooltipSpring</span>
                      <Button type="button" size="xs" variant="outline" onClick={() => setRouteStep((s) => s + 1)}>
                        切换路由 ({routeStep})
                      </Button>
                    </div>
                    <PageTransitionStage routeKey={String(routeStep)} direction="forward">
                      <div className="rounded-xl bg-muted/50 p-3 text-xs">当前路由视图 #{routeStep}</div>
                    </PageTransitionStage>
                    <div className="flex items-center gap-3">
                      <TooltipSpring open={tipOpen} content="快捷键 ⌘K">
                        <Button type="button" size="xs" variant="secondary" onClick={() => setTipOpen((v) => !v)}>
                          {tipOpen ? "隐藏提示" : "显示 TooltipSpring"}
                        </Button>
                      </TooltipSpring>
                      <FloatingActionMorph
                        open={fabOpen}
                        onClose={() => setFabOpen(false)}
                        trigger={
                          <Button type="button" size="xs" onClick={() => setFabOpen((v) => !v)}>
                            FAB 菜单
                          </Button>
                        }
                        menu={<div className="rounded-xl border border-border bg-card p-2 text-xs shadow-sm">记一笔 · 扫票据</div>}
                      />
                    </div>
                  </div>
                  <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4">
                    <DockMagnification
                      items={["今", "账", "订", "标", "设"]}
                      renderItem={(label) => (
                        <span className="flex size-8 items-center justify-center rounded-xl border border-border bg-background text-xs font-medium">
                          {label}
                        </span>
                      )}
                    />
                    <ScrollEdgeFade orientation="vertical" className="h-20 overflow-y-auto rounded-xl border border-border p-2 text-xs text-muted-foreground">
                      <div>顶部内容 · ScrollEdgeFade 动态边缘渐隐</div>
                      <div className="mt-2">中间账目明细示例</div>
                      <div className="mt-2">底部摘要信息</div>
                      <div className="mt-2">末尾节点</div>
                    </ScrollEdgeFade>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
        )}
      </ExpandableSurface>
    </SpatialCard>
  );
}
