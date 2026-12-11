import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { useTheme, type MotionChoice } from "@/lib/theme";
import {
  EXTENDED_SPRINGS,
  SPRINGS,
  advanceSpring,
  clamp01,
  clampWithRubber,
  estimateVelocity,
  isSpringAtRest,
  projectRelease,
  type SpringConfig,
} from "@/lib/motion/physics";

const REDUCE_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReduce(onChange: () => void) {
  const mq = window.matchMedia(REDUCE_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

/** 生效档位：系统减弱动态永远优先。 */
export function useMotionMode(): MotionChoice {
  const { motion } = useTheme();
  const systemReduce = useSyncExternalStore(subscribeReduce, () => window.matchMedia(REDUCE_QUERY).matches, () => false);
  return systemReduce ? "reduced" : motion;
}

/** 非 Hook 版本：给 rAF 循环在每次启动前读取。 */
export function readMotionMode(): MotionChoice {
  if (typeof window === "undefined") return "reduced";
  if (window.matchMedia(REDUCE_QUERY).matches) return "reduced";
  const v = document.documentElement.dataset.motion;
  return v === "subtle" || v === "reduced" ? v : "expressive";
}

/** 动效档位幅度倍率：reduced=0（跳过位移），subtle=0.55，expressive=1。 */
export function getMotionScale(mode: MotionChoice): number {
  if (mode === "reduced") return 0;
  return mode === "subtle" ? 0.55 : 1;
}

/** 连续可打断的阻尼弹簧值 Hook，reduced 模式下直接落位。 */
export function useSpringValue(target: number, config: SpringConfig = SPRINGS.glide, eps = 0.0015): number {
  const mode = useMotionMode();
  const [value, setValue] = useState(target);
  const stateRef = useRef({ x: target, v: 0 });

  useEffect(() => {
    if (mode === "reduced" || readMotionMode() === "reduced") {
      stateRef.current = { x: target, v: 0 };
      setValue(target);
      return;
    }
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.max(0.001, (now - last) / 1000);
      last = now;
      const [nx, nv] = advanceSpring(stateRef.current.x, stateRef.current.v, target, config, dt);
      stateRef.current = { x: nx, v: nv };
      if (isSpringAtRest(nx, nv, target, eps)) {
        stateRef.current = { x: target, v: 0 };
        setValue(target);
        return;
      }
      setValue(nx);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, config, eps, mode]);

  return value;
}

/** 2D 耦合弹簧坐标 Hook（适用于磁吸、跟手、3D 倾角）。 */
export function useSpring2D(
  targetX: number,
  targetY: number,
  config: SpringConfig = EXTENDED_SPRINGS.snappy,
): { x: number; y: number } {
  const mode = useMotionMode();
  const [pos, setPos] = useState({ x: targetX, y: targetY });
  const stateRef = useRef({ x: targetX, vx: 0, y: targetY, vy: 0 });

  useEffect(() => {
    if (mode === "reduced" || readMotionMode() === "reduced") {
      stateRef.current = { x: targetX, vx: 0, y: targetY, vy: 0 };
      setPos({ x: targetX, y: targetY });
      return;
    }
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.max(0.001, (now - last) / 1000);
      last = now;
      const s = stateRef.current;
      const [nx, nvx] = advanceSpring(s.x, s.vx, targetX, config, dt);
      const [ny, nvy] = advanceSpring(s.y, s.vy, targetY, config, dt);
      stateRef.current = { x: nx, vx: nvx, y: ny, vy: nvy };
      const doneX = isSpringAtRest(nx, nvx, targetX, 0.01);
      const doneY = isSpringAtRest(ny, nvy, targetY, 0.01);
      if (doneX && doneY) {
        stateRef.current = { x: targetX, vx: 0, y: targetY, vy: 0 };
        setPos({ x: targetX, y: targetY });
        return;
      }
      setPos({ x: nx, y: ny });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [targetX, targetY, config, mode]);

  return pos;
}

/** 惯性滑行与越界橡皮筋回弹控制器。 */
export function useInertia(
  initial: number,
  bounds: { min: number; max: number; dimension?: number },
): {
  value: number;
  setRaw: (raw: number) => void;
  release: (velocity: number, snapTo?: (projected: number) => number) => void;
  jumpTo: (target: number) => void;
} {
  const [target, setTarget] = useState(initial);
  const value = useSpringValue(target, SPRINGS.snap, 0.01);

  const setRaw = useCallback(
    (raw: number) => {
      setTarget(clampWithRubber(raw, bounds.min, bounds.max, bounds.dimension ?? 120));
    },
    [bounds.min, bounds.max, bounds.dimension],
  );

  const release = useCallback(
    (velocity: number, snapTo?: (projected: number) => number) => {
      const projected = projectRelease(target, velocity, 0.16);
      const clamped = Math.max(bounds.min, Math.min(bounds.max, projected));
      setTarget(snapTo ? snapTo(clamped) : clamped);
    },
    [target, bounds.min, bounds.max],
  );

  const jumpTo = useCallback(
    (next: number) => {
      setTarget(Math.max(bounds.min, Math.min(bounds.max, next)));
    },
    [bounds.min, bounds.max],
  );

  return { value, setRaw, release, jumpTo };
}

/** 容器滚动进度 0..1 Hook（使用 passive listener + rAF 节流）。 */
export function useScrollProgress(ref: RefObject<HTMLElement | null>): number {
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const max = el.scrollHeight - el.clientHeight;
      setProgress(max <= 0 ? 0 : clamp01(el.scrollTop / max));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [ref]);

  return progress;
}

/** 视口入场检测 Hook：reduced 模式默认直接可见，避免内容卡在隐藏态。 */
export function useInViewReveal(
  ref: RefObject<HTMLElement | null>,
  opts: { threshold?: number; once?: boolean } = {},
): boolean {
  const { threshold = 0.12, once = true } = opts;
  const mode = useMotionMode();
  const [visible, setVisible] = useState(() => mode === "reduced");

  useEffect(() => {
    if (mode === "reduced" || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setVisible(true);
            if (once) io.disconnect();
          } else if (!once) {
            setVisible(false);
          }
        }
      },
      { threshold },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [ref, threshold, once, mode]);

  return visible;
}

/** 指针速度采样器（px/s），用于拖拽甩出与惯性投射。 */
export function usePointerVelocity(windowMs = 80) {
  const samplesRef = useRef<Array<{ t: number; x: number }>>([]);
  const push = useCallback((x: number) => {
    const now = performance.now();
    const next = samplesRef.current.filter((s) => now - s.t <= windowMs * 2);
    next.push({ t: now, x });
    samplesRef.current = next;
  }, [windowMs]);
  const read = useCallback(() => estimateVelocity(samplesRef.current, windowMs), [windowMs]);
  const reset = useCallback(() => {
    samplesRef.current = [];
  }, []);
  return { push, read, reset };
}

export type ChoreographyPhase = "idle" | "enter" | "active" | "exit";

/** 多阶段动效编排状态机（idle -> enter -> active -> exit）。 */
export function useChoreography(
  open: boolean,
  durations: { enterMs?: number; exitMs?: number } = {},
): ChoreographyPhase {
  const { enterMs = 240, exitMs = 180 } = durations;
  const mode = useMotionMode();
  const [phase, setPhase] = useState<ChoreographyPhase>(open ? "active" : "idle");

  useEffect(() => {
    if (mode === "reduced") {
      setPhase(open ? "active" : "idle");
      return;
    }
    if (open) {
      setPhase("enter");
      const timer = window.setTimeout(() => setPhase("active"), enterMs);
      return () => window.clearTimeout(timer);
    }
    setPhase((prev) => (prev === "idle" ? "idle" : "exit"));
    const timer = window.setTimeout(() => setPhase("idle"), exitMs);
    return () => window.clearTimeout(timer);
  }, [open, enterMs, exitMs, mode]);

  return phase;
}
