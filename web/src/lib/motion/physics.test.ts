import { expect, test } from "bun:test";
import {
  SPRINGS, FAN_MOBILE, FAN_DESKTOP, FAN_STAGE_DESKTOP, FAN_STAGE_WIDE, FAN_STAGE_MOBILE,
  computeMobileStageGeometry, mobileCarouselPose3D, mobileCarouselCssTransform3D,
  stepSpring, advanceSpring, isSpringAtRest, rubberBand,
  clampWithRubber, projectRelease, nearestDetent, magneticPull, estimateVelocity, fanPose,
  fanCssTransform, fanStagePose3D, fanStageCssTransform3D, fanReach, computeFanScale, indexToDay, dayToIndex, easeOutQuart, lerpMinor,
  EXTENDED_SPRINGS, computeStaggerDelay, computeMagneticPull2D, computeTilt3D, computeDockScale, easeOutExpo, easeInOutCubic, easeOutBack, clamp01,
} from "./physics";

test("Appendix B springs converge at the same rate across frame rates and cap stalled frames", () => {
  expect(SPRINGS).toEqual({ snap: { zeta: 0.72, omega: 18.8 }, glide: { zeta: 0.82, omega: 19.9 },
    pop: { zeta: 0.5, omega: 29.6 }, lift: { zeta: 0.68, omega: 18.3 } });
  for (const hz of [30, 60, 120]) {
    let x = 0, v = 0, peak = 0;
    for (let t = 0; t < 0.46; t += 1 / hz) {
      [x, v] = advanceSpring(x, v, 1, SPRINGS.snap, Math.min(1 / hz, 0.46 - t));
      peak = Math.max(peak, x);
    }
    expect(Math.abs(x - 1) <= 0.002).toBe(true);
    expect(peak > 1 && peak < 1.04).toBe(true);
    expect(isSpringAtRest(x, v, 1)).toBe(true);
  }
  expect(isSpringAtRest(1, 1, 1)).toBe(false);
  expect(advanceSpring(0, 1, 2, SPRINGS.glide, 1)).toEqual(advanceSpring(0, 1, 2, SPRINGS.glide, 0.05));
  expect(stepSpring(2, 0, 2, SPRINGS.glide, 1 / 240)).toEqual([2, 0]);
});

test("rubber boundaries, release projection and nearest / magnetic stops", () => {
  const stops = [1, 4, 8];
  expect(rubberBand(-4, 1)).toBe(-rubberBand(4, 1));
  expect(clampWithRubber(2, 0, 4)).toBe(2);
  expect(clampWithRubber(-4, 0, 4)).toBe(-rubberBand(4, 1));
  expect(clampWithRubber(8, 0, 4)).toBe(4 + rubberBand(4, 1));
  expect(projectRelease(2, 10)).toBe(3.8);
  expect([0, 2.5, 6.1, 10].map((x) => nearestDetent(x, stops))).toEqual([1, 1, 8, 8]);
  expect(nearestDetent(2, [])).toBe(2);
  expect(magneticPull(2, [])).toEqual({ pos: 2, detent: null });
  expect(magneticPull(3, stops)).toEqual({ pos: 3, detent: null });
  const pull = magneticPull(3.8, stops);
  expect(pull.detent).toBe(4);
  expect(pull.pos > 3.8 && pull.pos < 4).toBe(true);
});

test("velocity uses only recent, distinct sample times", () => {
  expect(estimateVelocity([])).toBe(0);
  expect(estimateVelocity([{ t: 1, x: 2 }])).toBe(0);
  expect(estimateVelocity([{ t: 1, x: 2 }, { t: 1, x: 3 }])).toBe(0);
  expect(estimateVelocity([{ t: 0, x: 99 }, { t: 100, x: 3 }, { t: 150, x: 2 }])).toBe(-20);
});

test("Appendix C fan reach and scale fit both stage geometries", () => {
  expect(Math.abs(fanReach(FAN_MOBILE) - 176.5) < 0.5).toBe(true);
  expect(Math.abs(fanReach(FAN_DESKTOP) - 240.5) < 0.5).toBe(true);
  expect(Math.abs(computeFanScale(328, FAN_MOBILE) - 0.884) < 0.001).toBe(true);
  expect(computeFanScale(100, FAN_DESKTOP)).toBe(0.6);
  expect(computeFanScale(600, FAN_DESKTOP)).toBe(1);
  expect(fanPose(-3, FAN_MOBILE)).toEqual({ tx: -66, ty: 45, rot: -17.5, scale: 0.875, opacity: 0, z: 70 });
  expect(fanCssTransform(0, FAN_MOBILE)).toBe("translate3d(0.00px, 0.00px, 0) rotate(0.000deg) scale(1.0000)");
  const center3D = fanStagePose3D(0, FAN_STAGE_WIDE);
  const peek1 = fanStagePose3D(1, FAN_STAGE_WIDE);
  const peek2 = fanStagePose3D(2, FAN_STAGE_WIDE);
  expect(FAN_STAGE_DESKTOP.cardW > FAN_DESKTOP.cardW).toBe(true);
  expect(FAN_STAGE_WIDE.cardW > FAN_STAGE_DESKTOP.cardW).toBe(true);
  expect(center3D.opacity).toBe(1);
  expect(center3D.blurPx).toBe(0);
  expect(peek1.opacity > 0.7 && peek1.tz < 0 && peek1.rotY < 0).toBe(true);
  expect(peek2.opacity > 0.4 && peek2.blurPx > 0).toBe(true);
  expect(fanStageCssTransform3D(1, FAN_STAGE_DESKTOP).includes("rotateY(")).toBe(true);

  // Mobile wide-card carousel geometry & 3D pose invariants
  const g390 = computeMobileStageGeometry(390);
  const gNarrow = computeMobileStageGeometry(200);
  const gWide = computeMobileStageGeometry(600);
  expect(g390.cardW >= 310 && g390.cardH >= 400).toBe(true);
  expect(g390.txStep < g390.cardW).toBe(true);
  expect(gNarrow.cardW).toBe(264);
  expect(gWide.cardW).toBe(352);

  const mCenter = mobileCarouselPose3D(0, FAN_STAGE_MOBILE);
  const mRight = mobileCarouselPose3D(1, FAN_STAGE_MOBILE);
  const mLeft = mobileCarouselPose3D(-1, FAN_STAGE_MOBILE);
  const mFar = mobileCarouselPose3D(2.2, FAN_STAGE_MOBILE);
  expect(mCenter.opacity).toBe(1);
  expect(mCenter.scale).toBe(1);
  expect(mCenter.rotY).toBe(0);
  expect(mCenter.blurPx).toBe(0);
  expect(mRight.tx).toBe(-mLeft.tx);
  expect(mRight.rotY).toBe(-mLeft.rotY);
  expect(mRight.opacity).toBe(mLeft.opacity);
  expect(mRight.opacity > 0.5 && mRight.scale < 1 && mRight.tz < 0).toBe(true);
  expect(mFar.opacity).toBe(0);
  expect(mobileCarouselCssTransform3D(1, FAN_STAGE_MOBILE).includes("rotateY(")).toBe(true);
});

test("piecewise index and day mapping clamps, round-trips and favors first duplicate", () => {
  const days = [1, 5, 9, 11];
  for (let i = 0; i <= 3; i += 0.125) expect(dayToIndex(indexToDay(i, days), days)).toBe(i);
  expect([indexToDay(-1, days), indexToDay(8, days), dayToIndex(15, days)]).toEqual([1, 11, 3]);
  expect(dayToIndex(5, [1, 5, 5, 8])).toBe(1);
  expect([indexToDay(1, []), dayToIndex(1, [])]).toEqual([0, 0]);
});

test("every money frame rounds to safe integer cents, including opposite limits", () => {
  for (const [from, to] of [[42, -19], [Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER + 1]] as const) {
    expect(lerpMinor(from, to, 0)).toBe(from);
    expect(lerpMinor(from, to, 1)).toBe(to);
    for (let i = 0; i < 260; i++) expect(Number.isSafeInteger(lerpMinor(from, to, easeOutQuart(i / 260)))).toBe(true);
  }
  expect(lerpMinor(0, 11, 0.5)).toBe(6);
});

test("extended springs, easing curves, stagger delays, magnetic pull, 3D tilt, and dock scale", () => {
  expect(Object.keys(EXTENDED_SPRINGS).length >= 10).toBe(true);
  expect(clamp01(-0.5)).toBe(0);
  expect(clamp01(1.5)).toBe(1);
  expect(clamp01(Number.NaN)).toBe(0);
  expect(easeOutExpo(0)).toBe(0);
  expect(easeOutExpo(1)).toBe(1);
  expect(easeInOutCubic(0.5)).toBe(0.5);
  expect(Math.abs(easeOutBack(1) - 1) < 1e-5).toBe(true);

  expect(computeStaggerDelay(0, 5, { stepMs: 40 })).toBe(0);
  expect(computeStaggerDelay(2, 5, { stepMs: 40, pattern: "center-out" })).toBe(0);
  expect(computeStaggerDelay(0, 5, { stepMs: 40, pattern: "reverse" })).toBe(160);
  expect(computeStaggerDelay(10, 11, { stepMs: 100, maxMs: 300 })).toBe(300);
  expect(computeStaggerDelay(4, 9, { stepMs: 50, pattern: "radial", columns: 3 })).toBe(0);

  expect(computeMagneticPull2D(100, 0, 64, 0.5).active).toBe(false);
  const pull = computeMagneticPull2D(16, 0, 64, 0.5);
  expect(pull.active).toBe(true);
  expect(pull.x > 0).toBe(true);

  const tilt = computeTilt3D(1, -1, 10);
  expect(tilt).toEqual({ rotateX: 10, rotateY: 10, glareX: 100, glareY: 0 });

  expect(computeDockScale(0, 1.5, 100)).toBe(1.5);
  expect(computeDockScale(100, 1.5, 100)).toBe(1);
  expect(Math.abs(computeDockScale(50, 1.5, 100) - 1.25) < 1e-4).toBe(true);
});
