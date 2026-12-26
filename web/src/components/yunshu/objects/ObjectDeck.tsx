import { useEffect, useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "@/lib/ink-icons";
import { useMotionMode } from "@/lib/motion/use-motion";
import { cn } from "@/lib/utils";
import { measureDeck, type DeckShape } from "./deck-geometry";
import { clamp, useScrubGesture, type ScrubChannel, type ScrubFrame } from "./scrub-channel";
import { useIdleMotion } from "./useIdleMotion";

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
   * 不提供时窗口外只显示相邻边沿，落位后正常挂载卡面。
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

/** 首帧与连续拖动共用同一个位置函数。按卡宽平移，缩小后的邻卡只露出约 6%。
 * 以最近的整数索引判定前景，恰好翻过半张时也只有一张卡展示内容。 */
export function deckCardPose(index: number, position: number, reduced: boolean) {
  const offset = index - Math.round(position);
  const drag = reduced ? offset : index - position;
  const depth = Math.min(1, Math.abs(drag));
  // 手指移动时拉开两卡，落位时收回；平移量不随舞台宽度增长。
  const travel = Math.sign(drag) * depth * (8 + (1 - depth) * 36);
  return {
    offset,
    hidden: Math.abs(offset) > 1,
    peek: Math.abs(offset) === 1,
    side: offset < 0 ? "left" : offset > 0 ? "right" : "center",
    transform: `translate3d(${travel.toFixed(3)}%, 0, 0) scale(${(1 - depth * 0.04).toFixed(4)})`,
    opacity: clamp((1.5 - Math.abs(drag)) * 2, 0, 1),
    zIndex: offset === 0 ? 2 : 1,
    dragOffset: clamp(drag, -1, 1).toFixed(3),
  };
}

/** 共用卡组只在落位时提交 React 选择。拖动和日期标尺在每帧直接更新前景与相邻边沿。 */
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
  const focusAfter = useRef<number | null>(null);
  const prevSelectedRef = useRef(selected);
  const switchDir: "next" | "prev" | null =
    selected > prevSelectedRef.current ? "next" : selected < prevSelectedRef.current ? "prev" : null;
  useEffect(() => {
    prevSelectedRef.current = selected;
  }, [selected]);
  const mode = useMotionMode();
  const gesture = useScrubGesture(channel, "index", selected, onCommit, () => step.current, {
    maxSwipeStep,
  });
  useIdleMotion(stage, { enabled: idle && items.length > 0 && mode === "expressive" });
  const painter = useRef(paintPreview);
  painter.current = paintPreview;

  const start = Math.max(0, selected - 3);
  const mounted = items.slice(start, selected + 4);
  const reduced = mode === "reduced";
  const navBelow = items.length > 1;

  useLayoutEffect(() => {
    const el = stage.current!;
    const root = fan.current!;
    const originals = new Map(
      Array.from(root.children, (node) => [Number((node as HTMLElement).dataset.index), node as HTMLElement]),
    );
    const previews = new Map<number, HTMLElement>();

    function paint({ index }: ScrubFrame) {
      // 无预览画笔时，跨过挂载窗口的长跳转停在最远的可用卡面，直到提交新窗口。
      const position = painter.current
        ? clamp(index, 0, items.length - 1)
        : clamp(index, start, start + mounted.length - 1);
      const front = Math.round(position);
      for (const [i, node] of previews)
        if (Math.abs(i - front) > 1) {
          node.remove();
          previews.delete(i);
        }
      for (const [i, node] of originals) {
        const hidden = Math.abs(i - front) > 1;
        if (node.hidden !== hidden) node.hidden = hidden;
      }
      for (let i = Math.max(0, front - 1); i <= Math.min(items.length - 1, front + 1); i++) {
        let node = originals.get(i) ?? previews.get(i);
        if (!node) {
          node = document.createElement("div");
          node.className = cn("ys-deck-card", cardClassName, "pointer-events-none");
          node.setAttribute("aria-hidden", "true");
          root.appendChild(node);
          previews.set(i, node);
        }
        // 窗口外的邻卡只需边沿，进入前景时才克隆、填充真实内容。
        if (i === front && previews.has(i) && !node.firstElementChild && painter.current) {
          const face = root.querySelector<HTMLElement>("[data-deck-center] > :first-child");
          if (!face) continue;
          const clone = face.cloneNode(true) as HTMLElement;
          clone.querySelectorAll("[data-deck-center-only]").forEach((n) => n.remove());
          node.appendChild(clone);
          painter.current(node, items[i]!, i);
        }
        const pose = deckCardPose(i, position, reduced);
        node.style.transform = pose.transform;
        node.style.opacity = String(pose.opacity);
        node.style.zIndex = String(pose.zIndex);
        node.style.setProperty("--drag-offset", pose.dragOffset);
        node.dataset.offset = String(pose.offset);
        node.dataset.side = pose.side;
        node.dataset.peek = String(pose.peek);
      }
    }

    function measure(width: number) {
      const layout = measureDeck(shape, width, mode === "expressive");
      // 只需容纳主卡和左右边沿，不再按展开三张扇面的宽度缩小主卡。
      const scale = width > 0 ? Math.min(1, width / (layout.cardW * 1.14)) : 1;
      step.current = Math.max(84, layout.cardW * scale * (layout.mobile ? 0.62 : 0.52));
      if (layout.mobile) el.dataset.mobileStage = "true";
      else delete el.dataset.mobileStage;
      el.style.setProperty("--fan-scale", String(scale));
      el.style.setProperty("--card-w", layout.cardW + "px");
      el.style.setProperty("--card-h", layout.cardH + "px");
      const frame = channel.get();
      // 父组件可能在下一次 layout effect 才把受控选择同步到 channel。
      paint(frame.settled ? { ...frame, index: selected } : frame);
    }

    measure(el.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) measure(entry.contentRect.width);
    });
    observer.observe(el);
    const unsubscribe = channel.subscribe(paint);
    if (focusAfter.current === selected) {
      root.querySelector<HTMLElement>("[data-deck-center]")?.focus({ preventScroll: true });
      focusAfter.current = null;
    }
    return () => {
      unsubscribe();
      observer.disconnect();
      for (const node of previews.values()) node.remove();
    };
  }, [items, selected, channel, mode, shape, cardClassName, previewKey, start, mounted.length, reduced]);

  function navigateTo(index: number, keyboard: boolean) {
    const origin = keyboard ? document.activeElement : null;
    channel.animateTo(index, {
      onComplete: (next) => {
        // 只在翻页落位后回焦。长跳转会隐藏原按钮，但用户已 Tab 离开时不能夺回焦点。
        const active = document.activeElement;
        focusAfter.current = origin && next !== selected && (active === origin || active === document.body) ? next : null;
        onCommit(next);
      },
    });
  }

  function keyDown(e: KeyboardEvent) {
    if (e.defaultPrevented) return;
    const current = channel.target();
    const index = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: items.length - 1 }[e.key];
    if (index == null) return;
    e.preventDefault();
    navigateTo(index, true);
  }

  return (
    <div
      ref={stage}
      className={cn("ys-deck touch-pan-y overflow-x-clip overflow-y-visible", className)}
      data-shape={shape}
      data-nav-placement={navBelow ? "below" : undefined}
      onKeyDown={keyDown}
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
          const pose = deckCardPose(i, selected, reduced);
          const props = {
            className: cn(
              "ys-deck-card",
              cardClassName,
              center && centerCardClassName,
              !reduced && center && switchDir === "next" && "ys-deck-arrive-next",
              !reduced && center && switchDir === "prev" && "ys-deck-arrive-prev",
            ),
            "data-deck-card": "",
            hidden: pose.hidden,
            "data-offset": pose.offset,
            "data-index": i,
            "data-side": pose.side,
            "data-peek": String(pose.peek),
            "data-switch-dir": center && switchDir ? switchDir : undefined,
            style: {
              ...cardStyle?.(item, i),
              transform: pose.transform,
              opacity: pose.opacity,
              zIndex: pose.zIndex,
              "--drag-offset": pose.dragOffset,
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
                if (!gesture.suppressClick.current) channel.animateTo(i, { onComplete: onCommit });
              }}
            >
              {face}
            </div>
          );
        })}
      </div>
      {navBelow && (
        <>
          <button
            type="button"
            data-testid={testIds?.prev}
            disabled={selected <= 0}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              navigateTo(channel.target() - 1, e.detail === 0);
            }}
            aria-label={navLabels.prev}
            className="ys-deck-nav-btn ys-deck-nav-prev"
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
              navigateTo(channel.target() + 1, e.detail === 0);
            }}
            aria-label={navLabels.next}
            className="ys-deck-nav-btn ys-deck-nav-next"
          >
            <ChevronRight className="size-4" aria-hidden="true" />
          </button>
        </>
      )}
    </div>
  );
}
