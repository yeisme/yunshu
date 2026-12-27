import { clamp01, easeOutQuart } from "@/lib/motion/physics";
import { readMotionMode } from "@/lib/motion/use-motion";

export type TurnDirection = "next" | "prev";

export interface TurnFrame {
  active: boolean;
  dir: TurnDirection;
  progress: number;
  half: "first" | "second";
  angleDeg: number;
  lightFront: number;
  lightBack: number;
  underShadeNext: number;
  underShadePrev: number;
  targetSpread: number;
}

export interface FolioTurnControllerOptions {
  onFrame: (frame: TurnFrame) => void;
  onFinish: (commit: boolean, targetSpread: number) => void;
}

export interface FolioTurnAnimateParams {
  dir: TurnDirection;
  fromProgress: number;
  commit: boolean;
  targetSpread: number;
  durationMs?: number;
}

export interface FolioTurnController {
  getFrame: () => TurnFrame;
  isActive: () => boolean;
  setManual: (dir: TurnDirection, progress: number, targetSpread: number) => TurnFrame;
  animate: (params: FolioTurnAnimateParams) => void;
  trigger: (dir: TurnDirection, targetSpread: number, durationMs?: number) => void;
  cancel: () => void;
}

export const TURN_COMMIT_PROGRESS = 0.3;
export const TURN_COMMIT_VELOCITY = 0.45;

export const IDLE_TURN_FRAME: TurnFrame = {
  active: false,
  dir: "next",
  progress: 0,
  half: "first",
  angleDeg: 0,
  lightFront: 0,
  lightBack: 0,
  underShadeNext: 0,
  underShadePrev: 0,
  targetSpread: 0,
};

function round3(value: number): number {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

/**
 * Pure deterministic 3D spine-fold kinematics for continuous 0..1 page turns.
 * Uses a `sin(PI * p)` curve for fold lighting and landing shadow, plus a strict
 * `p < 0.5` midpoint split (`half: "first" | "second"`) to prevent WebKit/WKWebView
 * 3D backface mirror bleed-through.
 */
export function computeTurnFrame(
  dir: TurnDirection,
  progress: number,
  targetSpread: number,
): TurnFrame {
  const p = clamp01(progress);
  const half: "first" | "second" = p < 0.5 ? "first" : "second";
  const rawAngle = dir === "next" ? -180 * p : 180 * p;
  const angleDeg = normalizeZero(Math.round(rawAngle * 100) / 100);
  const bend = Math.sin(Math.PI * p);

  const lightFront = round3(bend * 0.92);
  const lightBack = round3(bend * 0.85);
  const revealShade = p >= 1 ? 0 : round3((1 - p) * 0.72);
  const landingShade = round3(bend * (0.12 + 0.34 * p));

  const underShadeNext = dir === "next" ? revealShade : landingShade;
  const underShadePrev = dir === "prev" ? revealShade : landingShade;

  return {
    active: true,
    dir,
    progress: p,
    half,
    angleDeg,
    lightFront,
    lightBack,
    underShadeNext,
    underShadePrev,
    targetSpread,
  };
}

/**
 * Commit threshold for pointer-drag release: commit when dragged past 30%
 * or flicked faster than 0.45 px/ms in the turn direction.
 */
export function shouldCommitTurn(progress: number, velocityPxPerMs: number): boolean {
  const progressPass = Number.isFinite(progress) && progress > TURN_COMMIT_PROGRESS;
  const velocityPass = Number.isFinite(velocityPxPerMs) && velocityPxPerMs > TURN_COMMIT_VELOCITY;
  return progressPass || velocityPass;
}

function easeSpineFold(t: number): number {
  const clamped = clamp01(t);
  return 1 - Math.pow(1 - clamped, 3.2);
}

/**
 * rAF settle & snapback controller driving continuous 0..1 spine-fold turns.
 * Reads `readMotionMode()` on each animation start:
 * - `reduced`: instant zero-animation commit
 * - `subtle`: shorter crisp `easeOutQuart` curve
 * - `expressive`: damped spine-fold settle curve
 */
export function createFolioTurnController(
  opts: FolioTurnControllerOptions,
): FolioTurnController {
  let frame: TurnFrame = { ...IDLE_TURN_FRAME };
  let rafId = 0;

  function stopRaf() {
    if (rafId !== 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(rafId);
    }
    rafId = 0;
  }

  function emit(next: TurnFrame) {
    frame = next;
    opts.onFrame(frame);
  }

  function setManual(dir: TurnDirection, progress: number, targetSpread: number): TurnFrame {
    stopRaf();
    const next = computeTurnFrame(dir, progress, targetSpread);
    emit(next);
    return next;
  }

  function animate({
    dir,
    fromProgress,
    commit,
    targetSpread,
    durationMs,
  }: FolioTurnAnimateParams) {
    stopRaf();
    const startP = clamp01(fromProgress);
    const toP = commit ? 1 : 0;
    const mode = readMotionMode();
    const canRaf =
      typeof requestAnimationFrame === "function" &&
      typeof cancelAnimationFrame === "function";

    if (mode === "reduced" || !canRaf) {
      const idle: TurnFrame = {
        ...IDLE_TURN_FRAME,
        dir,
        targetSpread,
      };
      emit(idle);
      opts.onFinish(commit, targetSpread);
      return;
    }

    const distance = Math.abs(toP - startP);
    const baseDuration =
      durationMs !== undefined
        ? Math.max(120, Math.round(durationMs))
        : Math.max(220, Math.round(distance * 460));
    const duration =
      mode === "subtle"
        ? Math.max(120, Math.round(baseDuration * 0.65))
        : baseDuration;

    if (distance < 0.001) {
      const finalFrame = computeTurnFrame(dir, toP, targetSpread);
      emit(finalFrame);
      frame = { ...IDLE_TURN_FRAME, dir, targetSpread };
      opts.onFinish(commit, targetSpread);
      return;
    }

    let startTime: number | null = null;
    const ease = mode === "subtle" ? easeOutQuart : easeSpineFold;

    const tick = (now: number) => {
      if (startTime === null) {
        startTime = now;
      }
      const elapsed = Math.max(0, now - startTime);
      const t = clamp01(elapsed / duration);
      const p = startP + (toP - startP) * ease(t);
      const next = computeTurnFrame(dir, p, targetSpread);
      emit(next);

      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = 0;
        // Mark controller inactive before React commits the settled spread;
        // leaf stays visually at toP until FolioBook clears turnSession in the same commit.
        frame = { ...IDLE_TURN_FRAME, dir, targetSpread };
        opts.onFinish(commit, targetSpread);
      }
    };

    emit(computeTurnFrame(dir, startP, targetSpread));
    rafId = requestAnimationFrame(tick);
  }

  function trigger(dir: TurnDirection, targetSpread: number, durationMs?: number) {
    animate({
      dir,
      fromProgress: 0,
      commit: true,
      targetSpread,
      durationMs: durationMs ?? 480,
    });
  }

  function cancel() {
    stopRaf();
    if (frame.active) {
      emit({ ...IDLE_TURN_FRAME, dir: frame.dir, targetSpread: frame.targetSpread });
    }
  }

  return {
    getFrame: () => frame,
    isActive: () => frame.active || rafId !== 0,
    setManual,
    animate,
    trigger,
    cancel,
  };
}
