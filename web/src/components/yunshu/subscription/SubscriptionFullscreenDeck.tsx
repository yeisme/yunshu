import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  PauseCircle,
  PenLine,
  Receipt,
  RotateCcw,
  RotateCw,
  X,
} from "lucide-react";
import { resolveBrandCardRecipe } from "@/lib/brand-cards";
import type { DeckTicket } from "@/lib/derive/subscription-deck";
import type { Subscription } from "@/lib/derive/subscriptions";
import { formatCurrencyAmount } from "@/lib/fx";
import { mmdd, relDays } from "@/lib/format";
import {
  FAN_STAGE_MOBILE,
  computeMobileStageGeometry,
  mobileCarouselCssTransform3D,
  mobileCarouselPose3D,
  rubberBand,
} from "@/lib/motion/physics";
import { useMotionMode } from "@/lib/motion/use-motion";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { cn } from "@/lib/utils";
import { DateRulerScrubber } from "./DateRulerScrubber";
import {
  SubscriptionTicketFace,
  cadenceShortLabel,
  kindLabel,
  planLabel,
  ticketAmount,
  type DeckTicketFace,
} from "./SubscriptionTicketDeck";
import { clamp, dateLabel, useScrubGesture, type ScrubChannel, type ScrubFrame } from "./scrub-channel";

export interface SubscriptionFullscreenDeckProps {
  open: boolean;
  onClose: () => void;
  asOf: string;
  tickets: readonly DeckTicketFace[];
  selected: number;
  channel: ScrubChannel;
  onCommit: (index: number) => void;
  subscriptionsById?: ReadonlyMap<string, Subscription>;
  accountNames?: ReadonlyMap<string, string>;
  onOpenDetail: (subscriptionId: string) => void;
  onBook?: (subscriptionId: string) => void;
  onEdit?: (subscriptionId: string) => void;
  onPause?: (subscriptionId: string) => void;
}

/** 订阅全屏卡背面：同源 OKLCH 品牌色深研票面，呈现账户、月/年化、近 4 笔扣费与一键动作 */
function SubscriptionTicketBack({
  ticket,
  sub,
  accountName,
  masked,
  onFlipBack,
  onBook,
  onEdit,
  onPause,
  onOpenDetail,
}: {
  ticket: DeckTicketFace;
  sub?: Subscription;
  accountName?: string;
  masked: boolean;
  onFlipBack: () => void;
  onBook?: (subscriptionId: string) => void;
  onEdit?: (subscriptionId: string) => void;
  onPause?: (subscriptionId: string) => void;
  onOpenDetail: (subscriptionId: string) => void;
}) {
  const recipe = resolveBrandCardRecipe(ticket.merchant_name);
  const { theme } = recipe;
  const recentCharges = useMemo(() => (sub?.charges ?? []).slice(-4).reverse(), [sub]);
  const canPause = sub ? sub.lifecycle_status === "active" || sub.lifecycle_status === "trial" : false;

  const surfaceStyle = {
    backgroundImage: theme.bgGradient,
    backgroundColor: theme.surfaceColor,
    color: theme.inkColor,
    boxShadow: `inset 0 1px 0 ${theme.borderColor}, inset 0 0 0 1px ${theme.borderColor}`,
    "--ticket-rim": theme.borderColor,
    "--ticket-brand-color": theme.surfaceColor,
  } as CSSProperties;

  const wellStyle: CSSProperties = {
    backgroundColor: theme.pillBg,
    boxShadow: `inset 0 0 0 1px ${theme.borderColor}`,
  };

  const monthlyText = masked
    ? PRIVACY_MASK_TEXT
    : sub?.monthly_minor != null
      ? formatCurrencyAmount(sub.monthly_minor, sub.currency)
      : "—";
  const annualText = masked
    ? PRIVACY_MASK_TEXT
    : sub?.annualized_minor != null
      ? formatCurrencyAmount(sub.annualized_minor, sub.currency)
      : "—";

  return (
    <div
      data-testid="subs-fullscreen-card-back"
      className="ys-ticket ys-ticket-pass-fullscreen flex size-full flex-col justify-between gap-3 overflow-hidden p-5 text-left"
      style={surfaceStyle}
      onClick={(e) => e.stopPropagation()}
    >
      {/* 背面顶栏 */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-semibold tracking-tight" style={{ color: theme.inkColor }}>
            {ticket.merchant_name}
          </p>
          <p className="truncate text-xs" style={{ color: theme.mutedInkColor }}>
            {planLabel(ticket) || cadenceShortLabel(ticket.billing_period) || "周期订阅"} · {kindLabel(ticket)}
          </p>
        </div>
        <button
          type="button"
          data-testid="subs-fullscreen-flip-back-btn"
          onClick={onFlipBack}
          aria-label="翻回正面"
          className="inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 text-xs font-medium transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          style={wellStyle}
        >
          <RotateCcw className="size-3.5" aria-hidden="true" />
          正面
        </button>
      </div>

      {/* 核心指标 2×2 玻璃格 */}
      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="flex min-w-0 flex-col gap-0.5 rounded-xl px-3 py-2" style={wellStyle}>
          <span className="text-[11px]" style={{ color: theme.mutedInkColor }}>
            扣款账户
          </span>
          <span className="truncate font-medium" style={{ color: theme.inkColor }}>
            {accountName || "未关联账户"}
          </span>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5 rounded-xl px-3 py-2" style={wellStyle}>
          <span className="text-[11px]" style={{ color: theme.mutedInkColor }}>
            月化成本
          </span>
          <span className="num truncate font-semibold" style={{ color: theme.inkColor }}>
            {monthlyText}
          </span>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5 rounded-xl px-3 py-2" style={wellStyle}>
          <span className="text-[11px]" style={{ color: theme.mutedInkColor }}>
            年化预计
          </span>
          <span className="num truncate font-semibold" style={{ color: theme.inkColor }}>
            {annualText}
          </span>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5 rounded-xl px-3 py-2" style={wellStyle}>
          <span className="text-[11px]" style={{ color: theme.mutedInkColor }}>
            下次扣费
          </span>
          <span className="num truncate font-medium" style={{ color: theme.inkColor }}>
            {mmdd(ticket.date)} · {ticketAmount(ticket, masked)}
          </span>
        </div>
      </div>

      {/* 近 4 笔扣费历史 */}
      <div className="flex min-h-0 flex-1 flex-col gap-1.5 rounded-xl px-3 py-2.5" style={wellStyle}>
        <div className="flex items-center justify-between text-[11px]" style={{ color: theme.mutedInkColor }}>
          <span>近期扣费记录</span>
          <span className="num">{sub ? `共 ${sub.charges.length} 笔` : "预测项"}</span>
        </div>
        {recentCharges.length === 0 ? (
          <p className="py-2 text-xs" style={{ color: theme.mutedInkColor }}>
            暂无历史已扣流水，可点击下方「入账」记录本期扣费。
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5 text-xs">
            {recentCharges.map((c) => (
              <li key={c.entry_id} className="flex items-center justify-between gap-2">
                <span className="num truncate" style={{ color: theme.mutedInkColor }}>
                  {c.date}
                  {c.price_up ? " · 涨价" : ""}
                </span>
                <span className="num shrink-0 font-medium" style={{ color: theme.inkColor }}>
                  {masked ? PRIVACY_MASK_TEXT : formatCurrencyAmount(c.amount_minor, sub?.currency ?? ticket.currency)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* 底部快捷动作条（精简 2 字按钮） */}
      <div className="grid grid-cols-4 gap-1.5 pt-0.5">
        {onBook && (
          <button
            type="button"
            data-testid="subs-fullscreen-action-book"
            onClick={() => onBook(ticket.subscription_id)}
            className="flex min-h-10 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-medium transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            style={wellStyle}
          >
            <Receipt className="size-3.5" aria-hidden="true" />
            <span>入账</span>
          </button>
        )}
        {onEdit && (
          <button
            type="button"
            data-testid="subs-fullscreen-action-edit"
            onClick={() => onEdit(ticket.subscription_id)}
            className="flex min-h-10 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-medium transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            style={wellStyle}
          >
            <PenLine className="size-3.5" aria-hidden="true" />
            <span>编辑</span>
          </button>
        )}
        {onPause && canPause && (
          <button
            type="button"
            data-testid="subs-fullscreen-action-pause"
            onClick={() => onPause(ticket.subscription_id)}
            className="flex min-h-10 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-medium transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            style={wellStyle}
          >
            <PauseCircle className="size-3.5" aria-hidden="true" />
            <span>暂停</span>
          </button>
        )}
        <button
          type="button"
          data-testid="subs-fullscreen-action-detail"
          onClick={() => onOpenDetail(ticket.subscription_id)}
          className={cn(
            "flex min-h-10 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[11px] font-medium transition-opacity hover:opacity-85 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            !onBook && !onEdit && "col-span-4",
          )}
          style={wellStyle}
        >
          <ArrowUpRight className="size-3.5" aria-hidden="true" />
          <span>详情</span>
        </button>
      </div>
    </div>
  );
}

/**
 * 订阅与周期「真·全屏沉浸卡片模式」：
 * - 100dvh × 100vw 动态 OKLCH 品牌柔光氛围场（SVG RadialGradient，零渐变类）
 * - 与页内 SubscriptionTicketHero 共用同一 ScrubChannel，3D 弹簧跟手滑动 + 底部磁吸标尺双向实时锁步
 * - 支持 3D 正反面翻转卡片（背面展示扣款账户、月/年化、近 4 笔扣费与一键入账/编辑/暂停/详情）
 * - 支持垂直下拉橡皮筋阻尼收起、Esc 关闭与减弱动态无障碍降级
 */
export function SubscriptionFullscreenDeck({
  open,
  onClose,
  asOf,
  tickets,
  selected,
  channel,
  onCommit,
  subscriptionsById,
  accountNames,
  onOpenDetail,
  onBook,
  onEdit,
  onPause,
}: SubscriptionFullscreenDeckProps) {
  const glowId = useId();
  const glowStopRef = useRef<SVGStopElement>(null);
  const glowMidStopRef = useRef<SVGStopElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const fanRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const stepRef = useRef(210);
  const pullRef = useRef<{ id: number; startX: number; startY: number; startTime: number; active: boolean } | null>(null);

  const [flipped, setFlipped] = useState(false);
  const [pullY, setPullY] = useState(0);

  const { masked } = usePrivacy();
  const mode = useMotionMode();
  const gesture = useScrubGesture(channel, "index", selected, onCommit, () => stepRef.current);

  const themes = useMemo(() => tickets.map((t) => resolveBrandCardRecipe(t.merchant_name).theme), [tickets]);
  const sameDayMeta = useMemo(() => {
    const byDate = new Map<string, DeckTicket[]>();
    for (const t of tickets) {
      const group = byDate.get(t.date);
      if (group) group.push(t);
      else byDate.set(t.date, [t]);
    }
    const meta = new Map<string, { index: number; total: number }>();
    for (const group of byDate.values()) {
      group.forEach((t, idx) => {
        meta.set(t.key, { index: idx + 1, total: group.length });
      });
    }
    return meta;
  }, [tickets]);

  const activeTicket = tickets[selected];
  const activeTheme = themes[selected] ?? null;

  // 切卡时自动翻回正面
  useEffect(() => {
    setFlipped(false);
  }, [selected, open]);

  // 锁定底层页面滚动 & 键盘控制（Esc / ← / → / F）
  useEffect(() => {
    if (!open || typeof document === "undefined") return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        const target = clamp(channel.target() - 1, 0, tickets.length - 1);
        channel.animateTo(target, { onComplete: onCommit });
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        const target = clamp(channel.target() + 1, 0, tickets.length - 1);
        channel.animateTo(target, { onComplete: onCommit });
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        setFlipped((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose, channel, tickets.length, onCommit]);

  // 驱动全屏 3D 轮播舞台与品牌氛围光
  useLayoutEffect(() => {
    if (!open) return;
    const el = stageRef.current;
    const root = fanRef.current;
    if (!el || !root) return;

    const originals = new Map(
      Array.from(root.children, (node) => [Number((node as HTMLElement).dataset.index), node as HTMLElement]),
    );
    let geometry = FAN_STAGE_MOBILE;

    function paint({ index, settled }: ScrubFrame) {
      const pos = clamp(Math.round(index), 0, Math.max(0, themes.length - 1));
      const t = themes[pos];
      if (t && glowStopRef.current) {
        glowStopRef.current.setAttribute("stop-color", t.surfaceColor);
        glowMidStopRef.current?.setAttribute("stop-color", t.surfaceColor);
      }
      if (!settled) setFlipped(false);

      const reach = 2.2;
      for (const [i, node] of originals) {
        const offset = i - index;
        node.hidden = Math.abs(offset) > reach;
        if (node.hidden) continue;
        const pose = mobileCarouselPose3D(offset, geometry);
        node.style.transform = mobileCarouselCssTransform3D(offset, geometry);
        node.style.opacity = String(pose.opacity);
        node.style.zIndex = String(pose.z);
        node.style.filter = pose.blurPx > 0 ? `blur(${pose.blurPx}px)` : "";
        node.style.setProperty("--drag-offset", clamp(offset, -1.2, 1.2).toFixed(3));
        node.dataset.offset = String(Math.round(offset));
      }
    }

    function measure(width: number, height: number) {
      const base = computeMobileStageGeometry(Math.min(width, 460));
      const maxH = Math.max(360, Math.min(520, Math.round(height * 0.88)));
      const cardW = Math.min(372, Math.max(276, Math.round(Math.min(width * 0.86, maxH / 1.32))));
      const cardH = Math.min(maxH, Math.round(cardW * 1.34));
      geometry = {
        ...base,
        cardW,
        cardH,
        txStep: Math.round(cardW * 0.96),
        rotStep: mode === "expressive" ? 4.5 : 1.5,
      };
      stepRef.current = Math.max(130, cardW * 0.65);
      el!.style.setProperty("--card-w", `${cardW}px`);
      el!.style.setProperty("--card-h", `${cardH}px`);
      paint(channel.get());
    }

    const rect = el.getBoundingClientRect();
    measure(rect.width || 390, rect.height || 480);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) measure(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(el);
    const unsubscribe = channel.subscribe(paint);
    return () => {
      unsubscribe();
      observer.disconnect();
    };
  }, [open, tickets, selected, channel, themes, mode]);

  // 垂直下拉阻尼关闭手势（与水平切卡互斥，仅当明显向下拉动时激活）
  const onStagePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      gesture.events.onPointerDown(e);
      if (e.button !== 0 || !e.isPrimary) return;
      pullRef.current = { id: e.pointerId, startX: e.clientX, startY: e.clientY, startTime: e.timeStamp, active: false };
    },
    [gesture.events],
  );

  const onStagePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      gesture.events.onPointerMove(e);
      const p = pullRef.current;
      if (!p || p.id !== e.pointerId) return;
      if (stageRef.current?.dataset.dragging === "true") {
        p.active = false;
        if (pullY !== 0) setPullY(0);
        return;
      }
      const dy = e.clientY - p.startY;
      const dx = Math.abs(e.clientX - p.startX);
      if (!p.active) {
        if (dy > 16 && dy > dx * 1.45) {
          p.active = true;
        } else {
          return;
        }
      }
      if (dy > 0) {
        setPullY(rubberBand(dy, 260, 0.72));
      } else {
        setPullY(0);
      }
    },
    [gesture.events, pullY],
  );

  const onStagePointerUp = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      gesture.events.onPointerUp(e);
      const p = pullRef.current;
      pullRef.current = null;
      if (p?.active) {
        const dy = e.clientY - p.startY;
        const dt = Math.max(16, e.timeStamp - p.startTime);
        const vel = (dy / dt) * 1000;
        setPullY(0);
        if (dy >= 96 || (dy >= 48 && vel >= 520)) {
          onClose();
        }
      } else if (pullY !== 0) {
        setPullY(0);
      }
    },
    [gesture.events, onClose, pullY],
  );

  const onStagePointerCancel = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      gesture.events.onPointerCancel(e);
      pullRef.current = null;
      if (pullY !== 0) setPullY(0);
    },
    [gesture.events, pullY],
  );

  if (!open || !activeTicket) return null;

  const start = Math.max(0, selected - 2);
  const mounted = tickets.slice(start, selected + 3);
  const pullProgress = clamp(pullY / 180, 0, 1);
  const pullScale = 1 - pullProgress * 0.08;

  const overlay = (
    <div
      ref={backdropRef}
      role="dialog"
      aria-modal="true"
      aria-label="全屏订阅卡片浏览"
      data-testid="subs-fullscreen-deck"
      className="ys-fullscreen-deck-backdrop fixed inset-0 z-50 flex flex-col overflow-hidden bg-background text-foreground"
      style={{ opacity: Number((1 - pullProgress * 0.35).toFixed(3)) }}
    >
      {/* 品牌 OKLCH 氛围光背景 */}
      <svg
        aria-hidden="true"
        data-testid="subs-fullscreen-ambient"
        viewBox="0 0 800 1200"
        preserveAspectRatio="none"
        className="pointer-events-none absolute inset-0 -z-10 size-full"
      >
        <defs>
          <radialGradient id={glowId} cx="50%" cy="42%" r="64%">
            <stop
              ref={glowStopRef}
              offset="0%"
              stopColor={activeTheme?.surfaceColor ?? "var(--primary)"}
              stopOpacity={0.28}
            />
            <stop
              ref={glowMidStopRef}
              offset="52%"
              stopColor={activeTheme?.surfaceColor ?? "var(--primary)"}
              stopOpacity={0.09}
            />
            <stop offset="100%" stopColor="var(--background)" stopOpacity={0} />
          </radialGradient>
        </defs>
        <rect x={0} y={0} width={800} height={1200} fill={`url(#${glowId})`} />
      </svg>

      {/* 顶部悬浮 HUD */}
      <header className="relative z-20 flex shrink-0 items-center justify-between gap-3 px-4 pt-[max(0.875rem,env(safe-area-inset-top))] pb-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex items-center gap-2">
            <span className="num text-lg leading-tight font-semibold tracking-tight text-foreground">
              {relDays(activeTicket.dayOffset)}
            </span>
            <span className="num inline-flex items-center rounded-full border border-border-hairline bg-card/80 px-2 py-0.5 text-[11px] font-medium text-muted-foreground backdrop-blur-md">
              {selected + 1} / {tickets.length}
            </span>
          </div>
          <span className="text-xs text-muted-foreground">{dateLabel(activeTicket.date)}</span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            data-testid="subs-fullscreen-flip-btn"
            aria-pressed={flipped}
            onClick={() => setFlipped((v) => !v)}
            className="inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-full border border-border-hairline bg-card/85 px-3 text-xs font-medium text-foreground backdrop-blur-md transition-colors hover:bg-card focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <RotateCw className="size-3.5" aria-hidden="true" />
            <span>{flipped ? "正面" : "翻面"}</span>
          </button>
          <button
            type="button"
            data-testid="subs-fullscreen-close-btn"
            onClick={onClose}
            aria-label="关闭全屏卡片"
            className="grid size-10 cursor-pointer place-items-center rounded-full border border-border-hairline bg-card/85 text-foreground backdrop-blur-md transition-colors hover:bg-card focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* 中央全幅 3D 沉浸卡片舞台（支持左右弹簧滑切 + 下拉阻尼关闭） */}
      <div
        ref={stageRef}
        data-testid="subs-fullscreen-stage"
        data-mobile-scroll="subs-fullscreen-stage"
        className="ys-fullscreen-deck-stage relative flex min-h-0 flex-1 items-center justify-center overflow-clip touch-none select-none"
        style={{
          transform: pullY > 0 ? `translate3d(0, ${pullY.toFixed(1)}px, 0) scale(${pullScale.toFixed(4)})` : undefined,
        }}
        onPointerDown={onStagePointerDown}
        onPointerMove={onStagePointerMove}
        onPointerUp={onStagePointerUp}
        onPointerCancel={onStagePointerCancel}
        onLostPointerCapture={onStagePointerCancel}
      >
        <div ref={fanRef} className="ys-fullscreen-deck-fan">
          {mounted.map((t, j) => {
            const idx = start + j;
            const offset = idx - selected;
            const isCenter = offset === 0;
            const pose = mobileCarouselPose3D(offset, FAN_STAGE_MOBILE);
            const brandTheme = resolveBrandCardRecipe(t.merchant_name).theme;
            const meta = sameDayMeta.get(t.key) ?? { index: 1, total: 1 };
            const sub = subscriptionsById?.get(t.subscription_id);
            const accountName = t.account_id ? accountNames?.get(t.account_id) : undefined;

            return (
              <div
                key={`fs-${t.key}`}
                data-index={idx}
                data-offset={offset}
                aria-hidden={!isCenter || undefined}
                className={cn(
                  "ys-fullscreen-card-slot ys-ticket-shadow",
                  isCenter && "ys-ticket-card-center",
                )}
                style={{
                  transform: mobileCarouselCssTransform3D(offset, FAN_STAGE_MOBILE),
                  opacity: pose.opacity,
                  zIndex: pose.z,
                  filter: pose.blurPx > 0 ? `blur(${pose.blurPx}px)` : undefined,
                  "--card-hue": brandTheme.brandHue,
                  "--ticket-brand-color": brandTheme.surfaceColor,
                  "--drag-offset": clamp(offset, -1.2, 1.2).toFixed(3),
                } as CSSProperties}
                onClick={() => {
                  if (gesture.suppressClick.current) return;
                  if (!isCenter) {
                    channel.animateTo(idx, { onComplete: onCommit });
                  }
                }}
              >
                {isCenter ? (
                  <div className="ys-flip-scene size-full">
                    <div className="ys-flip-inner size-full" data-flipped={flipped ? "true" : "false"}>
                      <div
                        className="ys-flip-face ys-flip-front size-full"
                        onClick={() => {
                          if (!gesture.suppressClick.current) setFlipped(true);
                        }}
                      >
                        <SubscriptionTicketFace
                          ticket={t}
                          center
                          masked={masked}
                          sameDayIndex={meta.index}
                          sameDayTotal={meta.total}
                          size="fullscreen"
                          footerHint="轻点翻面查看账户与明细"
                        />
                      </div>
                      <div className="ys-flip-face ys-flip-back size-full">
                        <SubscriptionTicketBack
                          ticket={t}
                          sub={sub}
                          accountName={accountName}
                          masked={masked}
                          onFlipBack={() => setFlipped(false)}
                          onBook={
                            onBook
                              ? (id) => {
                                  onClose();
                                  onBook(id);
                                }
                              : undefined
                          }
                          onEdit={
                            onEdit
                              ? (id) => {
                                  onClose();
                                  onEdit(id);
                                }
                              : undefined
                          }
                          onPause={
                            onPause
                              ? (id) => {
                                  onClose();
                                  onPause(id);
                                }
                              : undefined
                          }
                          onOpenDetail={(id) => {
                            onClose();
                            onOpenDetail(id);
                          }}
                        />
                      </div>
                    </div>
                  </div>
                ) : (
                  <SubscriptionTicketFace
                    ticket={t}
                    center={false}
                    masked={masked}
                    sameDayIndex={meta.index}
                    sameDayTotal={meta.total}
                    size="fullscreen"
                  />
                )}
              </div>
            );
          })}
        </div>

        {/* 桌面端左右切换箭头 */}
        {tickets.length > 1 && (
          <>
            <button
              type="button"
              disabled={selected <= 0}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => {
                const target = clamp(channel.target() - 1, 0, tickets.length - 1);
                channel.animateTo(target, { onComplete: onCommit });
              }}
              aria-label="上一张订阅卡"
              className="ys-deck-nav-btn left-4 max-sm:hidden"
            >
              <ChevronLeft className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={selected >= tickets.length - 1}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => {
                const target = clamp(channel.target() + 1, 0, tickets.length - 1);
                channel.animateTo(target, { onComplete: onCommit });
              }}
              aria-label="下一张订阅卡"
              className="ys-deck-nav-btn right-4 max-sm:hidden"
            >
              <ChevronRight className="size-4" aria-hidden="true" />
            </button>
          </>
        )}
      </div>

      {/* 底部联动磁吸标尺与品牌页码点 */}
      <footer className="relative z-20 flex shrink-0 flex-col gap-2 px-4 pt-1 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {tickets.length > 1 && tickets.length <= 16 && (
          <div className="flex items-center justify-center gap-1" aria-hidden="true">
            {tickets.map((t, idx) => {
              const active = idx === selected;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => channel.animateTo(idx, { onComplete: onCommit })}
                  aria-label={`切换到第 ${idx + 1} 张`}
                  className="inline-flex min-h-7 min-w-5 cursor-pointer items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <span
                    className={cn(
                      "block h-1.5 rounded-full transition-all duration-300",
                      active ? "w-6" : "w-1.5 bg-foreground/30",
                    )}
                    style={
                      active
                        ? { backgroundColor: activeTheme?.surfaceColor ?? "var(--primary)" }
                        : undefined
                    }
                  />
                </button>
              );
            })}
          </div>
        )}
        <DateRulerScrubber asOf={asOf} tickets={tickets} selected={selected} channel={channel} onCommit={onCommit} />
        <p className="text-center text-[11px] text-muted-foreground">
          左右滑动切卡 · 轻点卡片翻面 · 下拉退出
        </p>
      </footer>
    </div>
  );

  if (typeof document !== "undefined" && document.body) {
    return createPortal(overlay, document.body);
  }
  return overlay;
}
