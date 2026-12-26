import { useState } from "react";
import { RotateCcw, Layers } from "@/lib/ink-icons";
import { Play, Activity } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { SpatialSegmentedControl } from "@/components/yunshu/spatial/SpatialPrimitives";
import { EXTENDED_SPRINGS } from "@/lib/motion/physics";
import { useMotionMode, useSpringValue } from "@/lib/motion/use-motion";
import { FlipCard3D, SharedPillIndicator, Tilt3DCard } from "./SurfaceMotion";
import {
  AnimatedCheckmark,
  AnimatedCrossMark,
  AnimatedProgressRing,
  MorphingStatusDot,
  PulseWaveBeacon,
  ShakeOnError,
  SkeletonWave,
  SuccessFlashBorder,
  type StatusDotState,
} from "./FeedbackMotion";
import { HighlightSweep, MorphingBadgeCount } from "./TextMotion";
import {
  AnimatedCollapseRow,
  CarouselStack,
  StaggerGrid,
  StaggerList,
  SwipeToActionRow,
} from "./ListMotion";
import { PageTransitionStage, ScrollEdgeFade, TooltipSpring } from "./NavigationMotion";
import { ObjectsShowcase } from "@/components/yunshu/objects/ObjectsShowcase";

type StudioCategory = "objects" | "physics" | "surface" | "feedback" | "text" | "list" | "nav";

const STUDIO_TABS = [
  { value: "objects", label: "票据" },
  { value: "surface", label: "卡片" },
  { value: "feedback", label: "反馈" },
  { value: "physics", label: "弹簧" },
  { value: "text", label: "文字数字" },
  { value: "list", label: "列表手势" },
  { value: "nav", label: "导航浮层" },
] as const;

const PILL_DEMO_OPTIONS = [
  { value: "day", label: "日" },
  { value: "week", label: "周" },
  { value: "month", label: "月" },
] as const;

export interface MotionStudioSectionProps {
  /** 可选受控展开状态，便于与 AppearanceSection 共用单一开关。 */
  expanded?: boolean;
  onExpandedChange?: (next: boolean) => void;
  /** 嵌入 AppearanceSection 时仅渲染内容区，由外层承载单一折叠入口。 */
  headless?: boolean;
  extraTextDemo?: React.ReactNode;
  extraListDemo?: React.ReactNode;
  extraNavDemo?: React.ReactNode;
}

/**
 * 动效预览（Motion Studio）：
 * 集中展示并交互验证保留下来的动效原语，实时响应 expressive / subtle / reduced 三档设置。默认折叠。
 */
export function MotionStudioSection({
  expanded: controlledExpanded,
  onExpandedChange,
  headless = false,
  extraTextDemo,
  extraListDemo,
  extraNavDemo,
}: MotionStudioSectionProps) {
  const mode = useMotionMode();
  const [uncontrolledExpanded, setUncontrolledExpanded] = useState(false);
  const expanded = controlledExpanded ?? uncontrolledExpanded;
  const setExpanded = (updater: boolean | ((prev: boolean) => boolean)) => {
    const next = typeof updater === "function" ? updater(expanded) : updater;
    if (controlledExpanded === undefined) setUncontrolledExpanded(next);
    onExpandedChange?.(next);
  };
  const [tab, setTab] = useState<StudioCategory>("objects");

  // Surface demos
  const [flipped, setFlipped] = useState(false);
  const [pillVal, setPillVal] = useState<"day" | "week" | "month">("month");

  // Feedback demos
  const [checkKey, setCheckKey] = useState(1);
  const [dotStatus, setDotStatus] = useState<StatusDotState>("syncing");
  const [ringPct, setRingPct] = useState(72);
  const [shakeCount, setShakeCount] = useState(0);
  const [flashOn, setFlashOn] = useState(false);

  // Physics demo
  const [springTarget, setSpringTarget] = useState(0);
  const springPos = useSpringValue(springTarget, EXTENDED_SPRINGS.elasticSoft, 0.05);

  // Text / List / Nav demos
  const [counterVal, setCounterVal] = useState(128);
  const [accOpen, setAccOpen] = useState(true);
  const [stackIdx, setStackIdx] = useState(1);
  const [tipOpen, setTipOpen] = useState(false);
  const [routeStep, setRouteStep] = useState(0);

  const previewBody = (
    <div className="flex flex-col gap-4 border-t border-border pt-4">
      <SpatialSegmentedControl
        ariaLabel="动效分类"
        value={tab}
        onChange={(v) => setTab(v as StudioCategory)}
        options={STUDIO_TABS}
        data-testid="motion-studio-tabs"
      />

          {tab === "objects" && <ObjectsShowcase />}

          {tab === "surface" && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <Tilt3DCard className="border border-border bg-card p-4">
                <div className="text-xs font-medium text-muted-foreground">卡片倾斜</div>
                <p className="mt-1 text-sm font-semibold">3D 透视倾斜与镜面高光</p>
                <p className="mt-2 text-xs text-muted-foreground">移动指针查看倾斜与高光</p>
              </Tilt3DCard>

              <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-muted-foreground">卡片翻面</span>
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
            </div>
          )}

          {tab === "feedback" && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="flex items-center justify-between rounded-2xl border border-border bg-card p-4">
                <div className="flex items-center gap-3">
                  <AnimatedCheckmark key={`ok-${checkKey}`} played size={28} />
                  <AnimatedCrossMark key={`err-${checkKey}`} played size={28} />
                  <div>
                    <div className="text-xs font-medium">成功与失败</div>
                    <div className="text-2xs text-muted-foreground">查看操作完成时的反馈</div>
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
                  <div className="text-xs font-medium">环形进度</div>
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
                  <SkeletonWave className="h-3 w-16" />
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
                    {Object.keys(EXTENDED_SPRINGS).length} 种阻尼弹簧预设 + useSpringValue / useSpring2D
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
                  className="flex h-7 w-16 items-center justify-center rounded-lg bg-primary text-2xs font-semibold text-primary-foreground"
                  style={{ transform: `translate3d(${springPos.toFixed(1)}px, 0, 0)` }}
                >
                  Spring
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {Object.keys(EXTENDED_SPRINGS).map((name) => (
                  <Badge key={name} variant="outline" className="text-2xs">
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
                      <span className="text-xs text-muted-foreground">数字变化</span>
                      <div className="flex items-center gap-2 text-lg font-semibold">
                        <MorphingBadgeCount count={counterVal} max={99} />
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => setCounterVal((v) => (v >= 200 ? 42 : v + 37))}
                    >
                      变化数值
                    </Button>
                  </div>
                  <div className="flex flex-col gap-2 rounded-2xl border border-border bg-card p-4 text-xs">
                    <span className="text-muted-foreground">文字高亮</span>
                    <div className="flex flex-wrap items-center gap-2">
                      <HighlightSweep active>荧光笔标记</HighlightSweep>
                    </div>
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
                    <div className="mb-2 text-xs font-medium text-muted-foreground">列表入场</div>
                    <StaggerList direction="up">
                      <div className="rounded-lg bg-muted/50 px-3 py-1.5 text-xs">列表项 A</div>
                      <div className="rounded-lg bg-muted/50 px-3 py-1.5 text-xs">列表项 B</div>
                    </StaggerList>
                    <StaggerGrid columns={3} origin="center" className="mt-2">
                      <span className="rounded-md bg-muted/40 p-1.5 text-center text-2xs">1</span>
                      <span className="rounded-md bg-muted/40 p-1.5 text-center text-2xs">2</span>
                      <span className="rounded-md bg-muted/40 p-1.5 text-center text-2xs">3</span>
                    </StaggerGrid>
                    <div className="mt-3 flex items-center justify-between">
                      <span className="text-xs font-medium text-muted-foreground">展开与收起</span>
                      <Button type="button" size="xs" variant="outline" onClick={() => setAccOpen((v) => !v)}>
                        {accOpen ? "折叠" : "展开"}
                      </Button>
                    </div>
                    <AnimatedCollapseRow open={accOpen} className="mt-2">
                      <div className="rounded-lg bg-muted/40 p-2 text-2xs text-muted-foreground">折叠行展开中</div>
                    </AnimatedCollapseRow>
                  </div>
                  <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4">
                    <SwipeToActionRow leftAction="归档" rightAction="删除">
                      <div className="rounded-xl border border-border px-3 py-2 text-xs">左右滑动查看操作</div>
                    </SwipeToActionRow>
                    <CarouselStack
                      items={["卡 1", "卡 2", "卡 3"]}
                      activeIndex={stackIdx}
                      onSelect={setStackIdx}
                      renderItem={(it) => <div className="px-4 py-2 text-xs font-medium">{it}</div>}
                    />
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
                      <span className="text-xs font-medium text-muted-foreground">页面切换与提示</span>
                      <Button type="button" size="xs" variant="outline" onClick={() => setRouteStep((s) => s + 1)}>
                        切换路由 ({routeStep})
                      </Button>
                    </div>
                    <PageTransitionStage routeKey={String(routeStep)} direction="forward">
                      <div className="rounded-xl bg-muted/50 p-3 text-xs">示例页面 {routeStep}</div>
                    </PageTransitionStage>
                    <div className="flex items-center gap-3">
                      <TooltipSpring open={tipOpen} content="快捷键 ⌘K">
                        <Button type="button" size="xs" variant="secondary" onClick={() => setTipOpen((v) => !v)}>
                          {tipOpen ? "隐藏提示" : "显示 TooltipSpring"}
                        </Button>
                      </TooltipSpring>
                    </div>
                  </div>
                  <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card p-4">
                    <ScrollEdgeFade orientation="vertical" className="h-20 overflow-y-auto rounded-xl border border-border p-2 text-xs text-muted-foreground">
                      <div>滚动时边缘渐隐</div>
                      <div className="mt-2">中间账目明细示例</div>
                      <div className="mt-2">底部摘要信息</div>
                      <div className="mt-2">最后一条记录</div>
                    </ScrollEdgeFade>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
  );

  if (headless) {
    return expanded ? previewBody : null;
  }

  return (
    <section className="settings-section" data-testid="motion-studio-section">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-foreground">动效预览</h3>
          <p className="text-xs text-muted-foreground">
            {mode === "reduced" ? "已减少动态效果" : mode === "subtle" ? "轻微过渡" : "弹簧过渡"}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          data-testid="motion-studio-toggle"
        >
          {expanded ? "收起预览" : "查看预览"}
        </Button>
      </div>

      <AnimatedCollapseRow open={expanded} className={expanded ? "mt-4" : undefined}>
        {previewBody}
      </AnimatedCollapseRow>
    </section>
  );
}
