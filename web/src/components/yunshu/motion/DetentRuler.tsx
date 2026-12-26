import { Fragment, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { advanceSpring, clampWithRubber, easeOutQuart, estimateVelocity, isSpringAtRest, magneticPull, nearestDetent, projectRelease, SPRINGS } from "@/lib/motion/physics";
import { readMotionMode, useMotionMode } from "@/lib/motion/use-motion";

export interface DetentRulerProps {
  /** 受控：已吸附的停靠点（与 detents 同单位） */
  value: number;
  min: number;
  max: number;
  /** 升序停靠点；省略 = 每个整数单位 */
  detents?: readonly number[];
  minorPerMajor?: number; // 默认 3
  label?: (unit: number) => string | null; // 主刻度文字（12px HTML）；null 不渲染
  markers?: readonly { at: number; kind: "today" | "event" }[];
  surface?: "sky" | "paper" | "metal";
  /** 拖动逐帧（只允许轻量写 DOM / 变量，禁止 setState） */
  onScrub?: (pos: number) => void;
  /** 落位后提交 */
  onCommit: (detent: number) => void;
  ariaLabel: string;
  ariaValueText: (detent: number) => string;
  pageStep?: number; // 默认 7
  "data-testid"?: string;
  "data-mobile-scroll"?: string; // 窄屏必填（A11）
}

type Drag = { pointerId: number; x0: number; pos0: number; gap: number; detent: number | null; samples: { t: number; x: number }[] };

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

// The implicit integer scale can span a large range. Only build stops near the pointer.
function localStops(pos: number, min: number, max: number, detents?: readonly number[]) {
  if (detents?.length) return detents;
  return [clamp(Math.floor(pos), min, max), clamp(Math.ceil(pos), min, max)];
}

export function rulerKeyTarget(key: string, value: number, min: number, max: number, detents: readonly number[] | undefined, pageStep: number) {
  const first = detents?.[0] ?? min;
  const last = detents?.at(-1) ?? max;
  switch (key) {
    case "Home": return first;
    case "End": return last;
    case "ArrowRight": case "ArrowUp":
      return detents?.length ? detents.find((d) => d > value) ?? last : Math.min(last, Math.floor(value) + 1);
    case "ArrowLeft": case "ArrowDown": {
      if (detents?.length) {
        for (let i = detents.length - 1; i >= 0; i--) if (detents[i]! < value) return detents[i]!;
        return first;
      }
      return Math.max(first, Math.ceil(value) - 1);
    }
    case "PageUp": case "PageDown": {
      const pos = value + (key === "PageUp" ? pageStep : -pageStep);
      return nearestDetent(pos, localStops(pos, min, max, detents));
    }
    default: return null;
  }
}

export function DetentRuler({ value, min, max, detents, minorPerMajor = 3, label, markers, surface = "sky", onScrub, onCommit,
  ariaLabel, ariaValueText, pageStep = 7, "data-testid": testId, "data-mobile-scroll": mobileScroll }: DetentRulerProps) {
  const root = useRef<HTMLDivElement>(null);
  const needle = useRef<HTMLSpanElement>(null);
  const drag = useRef<Drag | null>(null);
  const pos = useRef(value);
  const frame = useRef(0);
  const tickTimer = useRef(0);
  const callbacks = useRef({ onScrub, onCommit });
  useLayoutEffect(() => { callbacks.current = { onScrub, onCommit }; });
  const [center, setCenter] = useState(Math.floor(value));
  const mode = useMotionMode();
  const stops = useMemo(() => detents?.filter((d) => d >= min && d <= max), [detents, min, max]);

  function show(next: number) {
    const oldCenter = Math.floor(pos.current);
    pos.current = next;
    root.current?.style.setProperty("--pos", next.toFixed(4));
    if (oldCenter !== Math.floor(next)) setCenter(Math.floor(next));
  }
  function scrub(next: number) {
    show(next);
    callbacks.current.onScrub?.(next);
  }
  function stop() {
    cancelAnimationFrame(frame.current);
    window.clearTimeout(tickTimer.current);
    if (needle.current) delete needle.current.dataset.tick;
    const id = drag.current?.pointerId;
    drag.current = null;
    const el = root.current;
    if (el) {
      delete el.dataset.dragging;
      if (id != null && el.hasPointerCapture(id)) el.releasePointerCapture(id);
    }
  }
  useLayoutEffect(() => {
    show(value);
    return stop;
  }, [value, min, max, mode]);

  const tickGap = (el: HTMLElement) => surface === "metal"
    ? clamp(el.clientWidth / 4, 32, 62) : parseFloat(getComputedStyle(document.documentElement).fontSize) * 2.25;

  function down(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0) return;
    stop();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    el.dataset.dragging = "true";
    const gap = tickGap(el);
    drag.current = { pointerId: e.pointerId, x0: e.clientX, pos0: pos.current, gap,
      detent: null, samples: [{ t: e.timeStamp, x: pos.current }] };
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d && surface === "metal" && e.pointerType === "mouse" && !frame.current) {
      const el = e.currentTarget;
      const pos = value + (e.clientX - el.getBoundingClientRect().left - el.clientWidth / 2) / tickGap(el);
      callbacks.current.onScrub?.(clamp(pos, min, max));
    }
    if (!d || d.pointerId !== e.pointerId) return;
    const raw = d.pos0 - (e.clientX - d.x0) / d.gap;
    const bounded = mode === "expressive" ? clampWithRubber(raw, min, max) : clamp(raw, min, max);
    const pull = magneticPull(bounded, localStops(bounded, min, max, stops));
    if (pull.detent !== null && pull.detent !== d.detent && readMotionMode() !== "reduced" && needle.current) {
      const el = needle.current;
      delete el.dataset.tick;
      void el.offsetWidth; // Restart a tick even if the previous 90ms pulse is still playing.
      el.dataset.tick = "true";
      window.clearTimeout(tickTimer.current);
      tickTimer.current = window.setTimeout(() => { delete el.dataset.tick; }, 90);
    }
    d.detent = pull.detent;
    d.samples = d.samples.filter((s) => e.timeStamp - s.t <= 80);
    d.samples.push({ t: e.timeStamp, x: pull.pos });
    scrub(pull.pos);
  }
  function release(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId) return;
    move(e);
    let velocity = estimateVelocity(d.samples);
    stop();
    const from = pos.current;
    const tap = surface === "metal" && Math.abs(e.clientX - d.x0) < 4;
    const rect = e.currentTarget.getBoundingClientRect();
    const projected = tap ? clamp(value + (e.clientX - rect.left - rect.width / 2) / d.gap, min, max)
      : projectRelease(from, velocity, surface === "metal" ? 0.05 : 0.16);
    const target = nearestDetent(projected, localStops(projected, min, max, stops));
    const finish = () => { frame.current = 0; scrub(target); callbacks.current.onCommit(target); };
    const activeMode = readMotionMode();
    if (activeMode === "reduced" || isSpringAtRest(from, velocity, target)) return finish();
    const start = performance.now();
    let previous = start;
    const settle = (now: number) => {
      const elapsed = now - start;
      if (elapsed >= (activeMode === "subtle" ? 220 : 380)) return finish();
      let next: number;
      if (activeMode === "subtle") {
        next = from + (target - from) * easeOutQuart(clamp(elapsed / 220, 0, 1));
      } else {
        [next, velocity] = advanceSpring(pos.current, velocity, target, SPRINGS.glide, (now - previous) / 1000);
        if (isSpringAtRest(next, velocity, target)) return finish();
      }
      previous = now;
      scrub(next);
      frame.current = requestAnimationFrame(settle);
    };
    frame.current = requestAnimationFrame(settle);
  }
  function cancel(e: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId === e.pointerId) { stop(); scrub(value); }
  }
  function keyDown(e: KeyboardEvent<HTMLDivElement>) {
    const target = rulerKeyTarget(e.key, value, min, max, stops, pageStep);
    if (target === null) return;
    e.preventDefault();
    e.stopPropagation();
    stop();
    scrub(target);
    onCommit(target);
  }

  const divisions = Math.max(1, Math.floor(minorPerMajor) + 1);
  const ticks = [];
  const begin = surface === "metal" ? center - 5 : Math.max(center - 5, min);
  const end = surface === "metal" ? center + 5 : Math.min(center + 5, max);
  for (let i = Math.ceil(begin * divisions); i <= Math.floor(end * divisions); i++) {
    const unit = i / divisions;
    const major = i % divisions === 0;
    const style = { "--i": unit } as CSSProperties;
    const caption = major ? label?.(unit) : null;
    ticks.push(<Fragment key={i}>
      <i className="ys-ruler-tick" data-outside={unit < min || unit > max || undefined} data-major={major || undefined} style={style} />
      {caption != null && <span className="ys-ruler-label text-xs" style={style}>{caption}</span>}
    </Fragment>);
  }
  return <div ref={root} role="slider" tabIndex={0} aria-label={ariaLabel} aria-valuemin={min} aria-valuemax={max}
    aria-valuenow={value} aria-valuetext={ariaValueText(value)} className="ys-ruler focus-visible:outline-ring" style={{ "--pos": value } as CSSProperties}
    data-surface={surface} data-testid={testId} data-mobile-scroll={mobileScroll}
    onPointerLeave={() => { if (surface === "metal" && !drag.current && !frame.current) callbacks.current.onScrub?.(value); }}
    onPointerDown={down} onPointerMove={move} onPointerUp={release} onPointerCancel={cancel} onLostPointerCapture={cancel} onKeyDown={keyDown}>
    <div className="ys-ruler-track" aria-hidden="true">{ticks}
      {markers?.filter(({ at }) => at >= begin && at <= end).map(({ at, kind }) => (
        <i key={kind + at} data-kind={kind} className="ys-ruler-marker" style={{ "--i": at } as CSSProperties} />
      ))}
    </div>
    <span ref={needle} className="ys-ruler-needle" aria-hidden="true" />
  </div>;
}
