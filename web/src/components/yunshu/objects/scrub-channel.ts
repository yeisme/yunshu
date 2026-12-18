import { useLayoutEffect, useRef, type PointerEvent } from "react";
import {
  advanceSpring,
  clampWithRubber,
  dayToIndex,
  easeOutQuart,
  estimateVelocity,
  indexToDay,
  isSpringAtRest,
  magneticPull,
  nearestDetent,
  projectRelease,
  SPRINGS,
} from "@/lib/motion/physics";
import { readMotionMode } from "@/lib/motion/use-motion";

export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
export function dateLabel(date: string) {
  const day = new Date(date + "T00:00:00Z").getUTCDay();
  return Number(date.slice(5, 7)) + "月" + Number(date.slice(8)) + "日 周" + "日一二三四五六"[day];
}
export interface ScrubFrame {
  index: number;
  day: number;
  settled: boolean;
}
export interface AnimateToOptions {
  onComplete?: (index: number) => void;
  byDay?: boolean;
  velocity?: number;
}
export function createScrubChannel(days: readonly number[]) {
  const stops = [...new Set(days)];
  let frame: ScrubFrame = { index: 0, day: days[0] ?? 0, settled: true };
  const listeners = new Set<(frame: ScrubFrame) => void>();
  let cancel: (() => void) | undefined;
  let activeVelocity = 0;
  let activeTarget: number | null = null;
  function publish(index: number, day: number, settled: boolean) {
    frame = { index, day, settled };
    for (const paint of listeners) paint(frame);
  }
  function stop() {
    cancel?.();
    cancel = undefined;
    activeVelocity = 0;
    activeTarget = null;
  }
  function claim(cleanup: () => void) {
    cancel?.();
    cancel = cleanup;
  }
  function release(cleanup: () => void) {
    if (cancel === cleanup) cancel = undefined;
  }
  function index(pos: number, settled = false) {
    if (settled) {
      activeVelocity = 0;
      activeTarget = null;
    }
    publish(pos, indexToDay(pos, days), settled);
  }
  function day(pos: number) {
    publish(dayToIndex(pos, days), pos, false);
  }
  function animateTo(targetIndex: number, opts?: AnimateToOptions) {
    if (days.length === 0) {
      stop();
      return;
    }
    const target = clamp(Math.round(targetIndex), 0, days.length - 1);
    const prevVelocity = activeVelocity;
    const targetDay = days[target] ?? 0;
    const useDayAxis = Boolean(opts?.byDay) && Math.abs(targetDay - frame.day) > 0.0015;
    const from = useDayAxis ? frame.day : frame.index;
    const to = useDayAxis ? targetDay : target;

    const finishImmediate = () => {
      stop();
      publish(target, targetDay, true);
      opts?.onComplete?.(target);
    };

    const mode = readMotionMode();
    const canRaf = typeof requestAnimationFrame === "function" && typeof cancelAnimationFrame === "function";
    const initialVelocity =
      opts?.velocity !== undefined
        ? opts.velocity
        : Math.sign(to - from) === Math.sign(prevVelocity)
          ? clamp(prevVelocity, -24, 24)
          : clamp(prevVelocity * 0.35, -8, 8);

    if (
      mode === "reduced" ||
      !canRaf ||
      (isSpringAtRest(from, initialVelocity, to) && Math.abs(frame.index - target) < 0.0015)
    ) {
      finishImmediate();
      return;
    }

    let cancelled = false;
    let rafId = 0;
    const cleanup = () => {
      if (cancelled) return;
      cancelled = true;
      if (rafId) cancelAnimationFrame(rafId);
      rafId = 0;
      activeTarget = null;
    };

    claim(cleanup);
    activeTarget = target;
    frame = { index: frame.index, day: frame.day, settled: false };

    const cardsSpan = Math.max(Math.abs(target - frame.index), useDayAxis ? Math.abs(to - from) / 4 : 0);
    // Adaptive duration: ~280ms for 1-card hop, ~360-520ms for multi-card jumps (3-15 cards).
    const duration =
      mode === "subtle"
        ? clamp(Math.round(220 + Math.sqrt(Math.max(0, cardsSpan - 1)) * 42), 220, 360)
        : clamp(Math.round(280 + Math.sqrt(Math.max(0, cardsSpan - 1)) * 64), 280, 520);
    // Match spring settling time ln(500) / (zeta * omega) to adaptive duration for zero end-pop.
    const zeta = useDayAxis ? SPRINGS.glide.zeta : cardsSpan > 1.5 ? 0.84 : 0.78;
    const omega = Math.log(500) / (zeta * (duration / 1000));
    const springCfg = { zeta, omega };

    let started: number | null = null;
    let previous = 0;
    let pos = from;
    let vel = initialVelocity;

    const finish = () => {
      if (cancelled) return;
      cancelled = true;
      rafId = 0;
      activeVelocity = 0;
      activeTarget = null;
      release(cleanup);
      publish(target, targetDay, true);
      opts?.onComplete?.(target);
    };

    function tick(now: number) {
      if (cancelled) return;
      if (started === null) {
        started = now - 16;
        previous = started;
      }
      const elapsed = Math.max(0, now - started);
      const t = elapsed / duration;
      if (t >= 1) {
        finish();
        return;
      }
      const dt = Math.max(1 / 240, Math.min(0.05, (now - previous) / 1000));
      previous = now;
      if (mode === "subtle") {
        const nextPos = from + (to - from) * easeOutQuart(clamp(t, 0, 1));
        vel = (nextPos - pos) / dt;
        pos = nextPos;
      } else {
        [pos, vel] = advanceSpring(pos, vel, to, springCfg, dt);
        if (isSpringAtRest(pos, vel, to)) {
          finish();
          return;
        }
      }
      activeVelocity = vel;
      if (useDayAxis) publish(dayToIndex(pos, days), pos, false);
      else publish(pos, indexToDay(pos, days), false);
      if (!cancelled) {
        rafId = requestAnimationFrame(tick);
      }
    }

    rafId = requestAnimationFrame(tick);
  }
  return {
    days,
    stops,
    get: () => frame,
    target: () => activeTarget ?? clamp(Math.round(frame.index), 0, Math.max(0, days.length - 1)),
    subscribe(paint: (frame: ScrubFrame) => void) {
      listeners.add(paint);
      return () => {
        listeners.delete(paint);
      };
    },
    stop,
    claim,
    release,
    index,
    day,
    animateTo,
  };
}
export type ScrubChannel = ReturnType<typeof createScrubChannel>;

type Drag = {
  id: number;
  x: number;
  y: number;
  start: number;
  time: number;
  gap: number;
  captured: boolean;
  samples: { t: number; x: number }[];
  el: HTMLElement;
};

/**
 * Guard against bubbling `lostpointercapture` from a child element when the
 * deck container calls `setPointerCapture` on touch swipe.
 */
export function shouldCancelOnLostPointerCapture(
  e: Pick<PointerEvent<HTMLElement>, "target" | "currentTarget">,
): boolean {
  return e.target === e.currentTarget;
}

export interface ScrubGestureOptions {
  /** 单次横滑最大跨卡数（如设 1 实现分页式单步翻卡；未传则保留惯性多卡甩动） */
  maxSwipeStep?: number;
}

/** The two surfaces share pointer ownership and the same continuous position. Only finish commits React selection. */
export function useScrubGesture(
  channel: ScrubChannel,
  axis: "index" | "day",
  selected: number,
  onCommit: (index: number) => void,
  gap: () => number,
  opts?: ScrubGestureOptions,
) {
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const ruler = axis === "day";
  const max = ruler ? 30 : channel.days.length - 1;
  const owner = useRef(() => {
    const d = drag.current;
    drag.current = null;
    if (d) {
      delete d.el.dataset.dragging;
      if (d.el.hasPointerCapture(d.id)) d.el.releasePointerCapture(d.id);
    }
  }).current;
  useLayoutEffect(
    () => () => {
      owner();
      channel.release(owner);
    },
    [channel, owner, selected],
  );
  useLayoutEffect(
    () => () => {
      channel.stop();
    },
    [channel],
  );
  function settle(target: number, velocity = 0, byDay = false) {
    owner();
    channel.release(owner);
    channel.animateTo(target, { onComplete: onCommit, byDay, velocity });
  }
  function down(e: PointerEvent<HTMLElement>) {
    if (e.button !== 0 || !e.isPrimary) return;
    channel.claim(owner);
    const start = channel.get()[axis];
    drag.current = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      start,
      time: e.timeStamp,
      gap: gap(),
      captured: false,
      samples: [{ t: e.timeStamp, x: start }],
      el: e.currentTarget,
    };
    suppressClick.current = false;
  }
  function move(e: PointerEvent<HTMLElement>) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    if (!d.captured) {
      if (Math.abs(dx) <= 6 || Math.abs(dx) <= 1.2 * Math.abs(e.clientY - d.y)) return;
      d.el.setPointerCapture(d.id);
      d.el.dataset.dragging = "true";
      d.captured = true;
      suppressClick.current = true;
    }
    const raw = d.start - dx / d.gap;
    const bounded = readMotionMode() === "expressive" ? clampWithRubber(raw, 0, max) : clamp(raw, 0, max);
    if (ruler) channel.day(magneticPull(bounded, channel.stops).pos);
    else channel.index(bounded);
    d.samples = d.samples.filter((s) => e.timeStamp - s.t <= 80);
    d.samples.push({ t: e.timeStamp, x: channel.get()[axis] });
  }
  function up(e: PointerEvent<HTMLElement>) {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = d.x - e.clientX;
    if (!d.captured) {
      suppressClick.current = e.timeStamp - d.time >= 300 || Math.hypot(dx, d.y - e.clientY) >= 6;
      owner();
      channel.release(owner);
      if (!channel.get().settled) settle(selected);
      return;
    }
    move(e);
    const velocity = estimateVelocity(d.samples);
    const projected = projectRelease(channel.get()[axis], velocity, ruler ? 0.16 : 0.18);
    if (ruler) return settle(channel.days.indexOf(nearestDetent(projected, channel.stops)), velocity, true);
    let target = Math.round(projected);
    const origin = Math.round(d.start);
    if (Math.abs(dx) >= 42 || Math.abs(velocity) >= 0.9) {
      const direction = Math.sign(Math.abs(dx) >= 42 ? dx : velocity);
      const next = origin + direction;
      target = direction > 0 ? Math.max(next, target) : Math.min(next, target);
    }
    const stepLimit = opts?.maxSwipeStep;
    if (stepLimit !== undefined && Number.isFinite(stepLimit) && stepLimit > 0) {
      const maxStep = Math.floor(stepLimit);
      target = clamp(target, origin - maxStep, origin + maxStep);
    }
    settle(clamp(target, 0, max), velocity);
  }
  function cancel(e: PointerEvent<HTMLElement>) {
    if (drag.current?.id === e.pointerId) {
      owner();
      channel.release(owner);
      channel.index(selected, true);
    }
  }
  return {
    settle,
    suppressClick,
    events: {
      onPointerDown: down,
      onPointerMove: move,
      onPointerUp: up,
      onPointerCancel: cancel,
      onLostPointerCapture: (e: PointerEvent<HTMLElement>) => {
        if (shouldCancelOnLostPointerCapture(e)) cancel(e);
      },
      onPointerLeave: (e: PointerEvent<HTMLElement>) => {
        if (!drag.current?.captured) cancel(e);
      },
    },
  };
}
