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
export function createScrubChannel(days: readonly number[]) {
  const stops = [...new Set(days)];
  let frame: ScrubFrame = { index: 0, day: days[0] ?? 0, settled: true };
  const listeners = new Set<(frame: ScrubFrame) => void>();
  let cancel: (() => void) | undefined;
  function publish(index: number, day: number, settled: boolean) {
    frame = { index, day, settled };
    for (const paint of listeners) paint(frame);
  }
  return {
    days,
    stops,
    get: () => frame,
    subscribe(paint: (frame: ScrubFrame) => void) {
      listeners.add(paint);
      return () => {
        listeners.delete(paint);
      };
    },
    stop() {
      cancel?.();
      cancel = undefined;
    },
    claim(cleanup: () => void) {
      cancel?.();
      cancel = cleanup;
    },
    release(cleanup: () => void) {
      if (cancel === cleanup) cancel = undefined;
    },
    index(index: number, settled = false) {
      publish(index, indexToDay(index, days), settled);
    },
    day(day: number) {
      publish(dayToIndex(day, days), day, false);
    },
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

/** The two surfaces share pointer ownership and the same continuous position. Only finish commits React selection. */
export function useScrubGesture(
  channel: ScrubChannel,
  axis: "index" | "day",
  selected: number,
  onCommit: (index: number) => void,
  gap: () => number,
) {
  const drag = useRef<Drag | null>(null);
  const raf = useRef(0);
  const suppressClick = useRef(false);
  const ruler = axis === "day";
  const max = ruler ? 30 : channel.days.length - 1;
  const owner = useRef(() => {
    cancelAnimationFrame(raf.current);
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
  function settle(target: number, velocity = 0, byDay = false) {
    channel.claim(owner);
    const frame = channel.get();
    const from = byDay ? frame.day : frame.index;
    const to = byDay ? channel.days[target]! : target;
    const finish = () => {
      channel.index(target, true);
      channel.release(owner);
      onCommit(target);
    };
    const mode = readMotionMode();
    if (mode === "reduced" || isSpringAtRest(from, velocity, to)) return finish();
    const started = performance.now();
    let previous = started;
    let pos = from;
    const duration = mode === "subtle" ? 260 : byDay ? 380 : 460;
    function animate(now: number) {
      const t = (now - started) / duration;
      if (t >= 1) return finish();
      if (mode === "subtle") pos = from + (to - from) * easeOutQuart(t);
      else
        [pos, velocity] = advanceSpring(
          pos,
          velocity,
          to,
          byDay ? SPRINGS.glide : SPRINGS.snap,
          (now - previous) / 1000,
        );
      previous = now;
      if (byDay) channel.day(pos);
      else channel.index(pos);
      raf.current = requestAnimationFrame(animate);
    }
    raf.current = requestAnimationFrame(animate);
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
    if (Math.abs(dx) >= 42 || Math.abs(velocity) >= 0.9) {
      const direction = Math.sign(Math.abs(dx) >= 42 ? dx : velocity);
      const next = Math.round(d.start) + direction;
      target = direction > 0 ? Math.max(next, target) : Math.min(next, target);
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
      onLostPointerCapture: cancel,
      onPointerLeave: (e: PointerEvent<HTMLElement>) => {
        if (!drag.current?.captured) cancel(e);
      },
    },
  };
}
