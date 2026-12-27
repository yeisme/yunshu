import { useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "@/lib/ink-icons";
import {
  fanStageCssTransform3D,
  fanStagePose3D,
  mobileCarouselCssTransform3D,
  mobileCarouselPose3D,
} from "@/lib/motion/physics";
import { useMotionMode } from "@/lib/motion/use-motion";
import type { MotionChoice } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { initialDeckGeometry, measureDeck, type DeckLayout, type DeckShape } from "./deck-geometry";
import { clamp, useScrubGesture, type ScrubChannel, type ScrubFrame } from "./scrub-channel";
import { useIdleMotion } from "./useIdleMotion";

/** 只在中心与相邻卡之间略微抬起，弹簧越过中心时倾角自然反向。
 * 在整卡位置归零，拖动、改向和最终挂载主卡时都不用另播落位动画。 */
export function deckTurnTransform(offset: number, mode: MotionChoice, mobile: boolean) {
  if (mode === "reduced" || offset === 0 || Math.abs(offset) >= 1) return "";
  const amount = (mode === "subtle" ? .5 : 1) * (mobile ? .6 : 1);
  const tilt = Math.sin(offset * Math.PI) * amount;
  const lift = Math.abs(tilt);
  return ` rotateY(${(-2.4 * tilt).toFixed(2)}deg) rotateZ(${(.65 * tilt).toFixed(2)}deg)`
    + ` translateY(${(-2 * lift).toFixed(2)}px) scale(${(1 + .016 * lift).toFixed(4)})`;
}

export interface DeckFaceContext {
  /** 是否为当前居中的主卡（唯一可交互、可打开的那张） */
  center: boolean;
  /** 在 items 中的下标 */
  index: number;
  /** 相对主卡的整数偏移（左负右正） */
  offset: number;
}

export interface ObjectDeckProps<T> {
  items: readonly T[];
  getKey: (item: T) => string;
  /** 已提交（React 侧）的主卡下标；拖动中的连续位置只走 channel，不触发渲染 */
  selected: number;
  channel: ScrubChannel;
  onCommit: (index: number) => void;
  /** 卡面。必须返回单个根元素：快速拖动时引擎会克隆它作为预览卡。 */
  renderFace: (item: T, ctx: DeckFaceContext) => ReactNode;
  /** 主卡按钮的无障碍名称 */
  centerLabel: (item: T) => string;
  /** 点按主卡（或键盘 Enter）时打开详情 */
  onOpen?: (item: T, index: number) => void;
  shape?: DeckShape;
  /**
   * 快速拖过 ±3 挂载窗口之外的卡时，克隆主卡卡面并就地重绘（不经 React）。
   * 不提供时窗口外的卡在拖动中不显示，落位后正常挂载。
   */
  paintPreview?: (node: HTMLElement, item: T, index: number) => void;
  /** 预览卡重绘依赖（例如隐私遮罩开关），变化时清空并重建预览卡 */
  previewKey?: string;
  cardStyle?: (item: T, index: number) => CSSProperties | undefined;
  /** 每张卡的附加类（紧跟在 ys-deck-card 之后） */
  cardClassName?: string;
  /** 主卡附加类 */
  centerCardClassName?: string;
  className?: string;
  /** 主卡空闲微动（UI-SYSTEM-V3 §1.2）；只在 expressive 档位、可见且无交互时运行 */
  idle?: boolean;
  testIds?: { deck?: string; center?: string; prev?: string; next?: string };
  navLabels?: { prev: string; next: string };
  /** 移动端横向手势容器标记（mobile-audit 用） */
  mobileScrollId?: string;
  /** 单次横滑最大跨卡数（如设 1 实现分页式单步翻卡，不设则保留多卡惯性甩动） */
  maxSwipeStep?: number;
}

/**
 * 器物卡组引擎（UI-SYSTEM-V3 objects/）：订阅票根、卡包、还款券、愿景卡、持仓凭证、钥匙卡共用。
 *
 * - 桌面：3D 透视扇形（`fanStagePose3D`），左右各露 3 张；手机：全宽轮播（`mobileCarouselPose3D`）。
 * - 拖动、滚轮、方向键、日期标尺都通过同一条 scrub channel 驱动连续位置，引擎直接写 DOM，不触发 React 渲染；
 *   只有落位（settle）时通过 onCommit 提交选中项。
 * - 只有主卡是按钮；侧卡点按会动画切换到该卡。
 * - 舞台只在水平方向裁切（侧卡露边），垂直方向不裁，卡片阴影自然落下，不会在舞台底边切出硬边灰带。
 */
export function ObjectDeck<T>({
  items,
  getKey,
  selected,
  channel,
  onCommit,
  renderFace,
  centerLabel,
  onOpen,
  shape = "portrait",
  paintPreview,
  previewKey,
  cardStyle,
  cardClassName,
  centerCardClassName,
  className,
  idle = true,
  testIds,
  navLabels = { prev: "上一张", next: "下一张" },
  mobileScrollId,
  maxSwipeStep,
}: ObjectDeckProps<T>) {
  const stage = useRef<HTMLDivElement>(null);
  const fan = useRef<HTMLDivElement>(null);
  const step = useRef(86);
  const focusAfter = useRef(false);
  const lastSelected = useRef(selected);
  const mode = useMotionMode();
  const gesture = useScrubGesture(channel, "index", selected, onCommit, () => step.current, {
    maxSwipeStep,
  });
  useIdleMotion(stage, { enabled: idle && items.length > 0 });
  const painter = useRef(paintPreview);
  painter.current = paintPreview;

  const start = Math.max(0, selected - 3);
  const mounted = items.slice(start, selected + 4);
  const initial = initialDeckGeometry(shape);

  useLayoutEffect(() => {
    const el = stage.current!;
    const root = fan.current!;
    const originals = new Map(
      Array.from(root.children, (node) => [Number((node as HTMLElement).dataset.index), node as HTMLElement]),
    );
    const previews = new Map<number, HTMLElement>();
    let layout: DeckLayout = measureDeck(shape, 0, mode === "expressive");

    function paint({ index, settled }: ScrubFrame) {
      // 减弱动态下保留手势判定，只绘制松手后的目标位置。
      if (mode === "reduced" && !settled) return;
      const mobileStage = layout.mobile;
      const reach = mobileStage ? (settled ? 2 : 2.4) : settled ? 3 : 3.4;
      for (const [i, node] of previews)
        if (Math.abs(i - index) > reach || (settled && originals.has(i))) {
          node.remove();
          previews.delete(i);
        }
      for (const [i, node] of originals) node.hidden = Math.abs(i - index) > reach;
      for (let i = Math.max(0, Math.ceil(index - reach)); i <= Math.min(items.length - 1, Math.floor(index + reach)); i++) {
        let node = originals.get(i) ?? previews.get(i);
        if (!node) {
          const paintNode = painter.current;
          const face = root.querySelector<HTMLElement>("[data-deck-card] > *");
          if (!paintNode || !face) continue;
          node = document.createElement("div");
          node.className = cn("ys-deck-card", cardClassName, "pointer-events-none");
          node.setAttribute("aria-hidden", "true");
          const clone = face.cloneNode(true) as HTMLElement;
          clone.querySelectorAll("[data-deck-center-only]").forEach((n) => n.remove());
          node.appendChild(clone);
          paintNode(node, items[i]!, i);
          root.appendChild(node);
          previews.set(i, node);
        }
        const offset = i - index;
        const pose = mobileStage ? mobileCarouselPose3D(offset, layout.geometry) : fanStagePose3D(offset, layout.geometry);
        const transform = mobileStage
          ? mobileCarouselCssTransform3D(offset, layout.geometry)
          : fanStageCssTransform3D(offset, layout.geometry);
        node.style.transform = transform + deckTurnTransform(offset, mode, mobileStage);
        // 在半张卡内渐变到主卡的不透明度，避免跨过中心时景深突然跳变。
        const depth = Math.min(1, Math.abs(offset) * 2);
        node.style.opacity = String(1 - (1 - pose.opacity) * depth);
        node.style.zIndex = String(pose.z);
        node.style.setProperty("--drag-offset", clamp(offset, -1.2, 1.2).toFixed(3));
        node.dataset.offset = String(Math.round(offset));
        node.dataset.side = offset < -0.25 ? "left" : offset > 0.25 ? "right" : "center";
        node.dataset.peek = Math.abs(offset) >= 0.5 && Math.abs(offset) <= (mobileStage ? 1.6 : 2.6) ? "true" : "false";
      }
    }

    function measure(width: number) {
      layout = measureDeck(shape, width, mode === "expressive");
      step.current = layout.step;
      if (layout.mobile) el.dataset.mobileStage = "true";
      else delete el.dataset.mobileStage;
      el.style.setProperty("--fan-scale", String(layout.scale));
      el.style.setProperty("--card-w", layout.cardW + "px");
      el.style.setProperty("--card-h", layout.cardH + "px");
      el.style.setProperty("--deck-h", layout.deckH + "px");
      const frame = channel.get();
      paint(mode === "reduced" && !frame.settled ? { ...frame, index: selected, settled: true } : frame);
    }

    measure(el.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) measure(entry.contentRect.width);
    });
    observer.observe(el);
    const unsubscribe = channel.subscribe(paint);
    if (lastSelected.current !== selected) {
      const center = root.querySelector<HTMLElement>("[data-deck-center]");
      if (center) center.dataset.switchDir = selected > lastSelected.current ? "next" : "prev";
      if (focusAfter.current) center?.focus({ preventScroll: true });
      focusAfter.current = false;
      lastSelected.current = selected;
    }
    return () => {
      unsubscribe();
      observer.disconnect();
      for (const node of previews.values()) node.remove();
    };
  }, [items, selected, channel, mode, shape, cardClassName, previewKey]);

  useLayoutEffect(() => {
    // 已启动的弹簧记住了启动时的档位。中途开启减弱动态时立刻提交原目标，
    // 正在按住的手势则仍由松手/取消负责判定，避免误选。
    if (mode !== "reduced" || channel.get().settled || stage.current?.dataset.dragging) return;
    const target = channel.target();
    focusAfter.current = target !== selected && fan.current?.querySelector("[data-deck-center]") === document.activeElement;
    channel.stop();
    channel.index(target, true);
    onCommit(target);
  }, [channel, mode, onCommit, selected]);

  function selectCard(index: number, keyboardSource?: HTMLButtonElement) {
    const target = clamp(index, 0, items.length - 1);
    if (target === channel.target()) return;
    channel.animateTo(target, {
      onComplete: (next) => {
        // 切换中可以 Tab 离开，也可以用拖动打断键盘操作。
        focusAfter.current = next !== selected && keyboardSource === document.activeElement;
        onCommit(next);
      },
    });
  }

  function keyDown(e: KeyboardEvent<HTMLButtonElement>) {
    const current = channel.target();
    const index = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: items.length - 1 }[e.key];
    if (index == null) return;
    e.preventDefault();
    selectCard(index, e.currentTarget);
  }

  return (
    <div
      ref={stage}
      className={cn("ys-deck touch-pan-y overflow-x-clip overflow-y-visible", className)}
      data-shape={shape}
      data-artifact="deck"
      data-testid={testIds?.deck}
      data-mobile-scroll={mobileScrollId}
      {...gesture.events}
    >
      <div ref={fan} className="ys-deck-fan">
        {mounted.map((item, j) => {
          const i = start + j;
          const f = i - selected;
          const center = f === 0;
          const pose = fanStagePose3D(f, initial);
          const props = {
            className: cn(
              "ys-deck-card",
              cardClassName,
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card",
              center && centerCardClassName,
            ),
            "data-deck-card": "",
            "data-offset": f,
            "data-index": i,
            "data-side": f < 0 ? "left" : f > 0 ? "right" : "center",
            "data-peek": Math.abs(f) >= 1 && Math.abs(f) <= 2 ? "true" : "false",
            style: {
              transform: fanStageCssTransform3D(f, initial),
              opacity: pose.opacity,
              zIndex: pose.z,
              "--drag-offset": clamp(f, -1.2, 1.2).toFixed(3),
              ...cardStyle?.(item, i),
            } as CSSProperties,
          };
          const face = renderFace(item, { center, index: i, offset: f });
          return center ? (
            <button
              key={`center-${getKey(item)}`}
              type="button"
              {...props}
              data-deck-center=""
              data-testid={testIds?.center}
              onKeyDown={keyDown}
              aria-label={centerLabel(item)}
              onClick={(e) => {
                if (e.detail === 0 || !gesture.suppressClick.current) onOpen?.(item, i);
              }}
            >
              {face}
              {idle && (
                <span className="ys-deck-sheen" aria-hidden="true" data-deck-center-only="">
                  <span className="ys-deck-sheen-band" />
                </span>
              )}
            </button>
          ) : (
            <div
              key={getKey(item)}
              {...props}
              aria-hidden="true"
              onClick={() => {
                if (!gesture.suppressClick.current) selectCard(i);
              }}
            >
              {face}
            </div>
          );
        })}
      </div>
      {items.length > 1 && (
        <>
          <button
            type="button"
            data-testid={testIds?.prev}
            disabled={selected <= 0}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              selectCard(channel.target() - 1);
            }}
            aria-label={navLabels.prev}
            className="ys-deck-nav-btn left-2 max-sm:hidden sm:left-3"
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            data-testid={testIds?.next}
            disabled={selected >= items.length - 1}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              selectCard(channel.target() + 1);
            }}
            aria-label={navLabels.next}
            className="ys-deck-nav-btn right-2 max-sm:hidden sm:right-3"
          >
            <ChevronRight className="size-4" aria-hidden="true" />
          </button>
        </>
      )}
    </div>
  );
}
