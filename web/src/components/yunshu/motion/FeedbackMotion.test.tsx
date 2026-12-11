import { expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import {
  AnimatedCheckmark,
  AnimatedCrossMark,
  AnimatedProgressRing,
  ConfettiBurst,
  LiquidProgressBar,
  MorphingStatusDot,
  PulseWaveBeacon,
  ShakeOnError,
  SkeletonWave,
  SuccessFlashBorder,
} from "./FeedbackMotion";

const render = (node: ReactNode) => renderToStaticMarkup(<ThemeProvider>{node}</ThemeProvider>);

test("SVG checkmark and crossmark render accessible roles and animation classes", () => {
  const html = render(
    <>
      <AnimatedCheckmark played aria-label="同步完成" />
      <AnimatedCrossMark played aria-label="校验失败" />
    </>,
  );
  expect(html.includes('aria-label="同步完成"')).toBe(true);
  expect(html.includes("ys-svg-draw-check")).toBe(true);
  expect(html.includes('aria-label="校验失败"')).toBe(true);
  expect(html.includes("ys-svg-draw-cross-1")).toBe(true);
  expect(html.includes("ys-svg-draw-cross-2")).toBe(true);
});

test("MorphingStatusDot, AnimatedProgressRing, and LiquidProgressBar expose semantic states", () => {
  const html = render(
    <>
      <MorphingStatusDot status="syncing" label="同步中" />
      <AnimatedProgressRing value={120} label="100%" />
      <LiquidProgressBar value={-10} aria-label="预算" />
    </>,
  );
  expect(html.includes('data-status="syncing"')).toBe(true);
  expect(html.includes("ys-dot-ping")).toBe(true);
  expect(html.includes('aria-valuenow="100"')).toBe(true);
  expect(html.includes('aria-valuenow="0"')).toBe(true);
});

test("ConfettiBurst, PulseWaveBeacon, SkeletonWave, ShakeOnError, and SuccessFlashBorder", () => {
  const html = render(
    <>
      <ConfettiBurst active count={6} />
      <PulseWaveBeacon active tone="positive" />
      <SkeletonWave className="h-4 w-24" />
      <ShakeOnError trigger={1}><span>输入错误</span></ShakeOnError>
      <SuccessFlashBorder active><span>保存成功</span></SuccessFlashBorder>
    </>,
  );
  expect(html.match(/ys-confetti-piece/g)?.length).toBe(6);
  expect(html.includes("ys-beacon-ring-delayed")).toBe(true);
  expect(html.includes("ys-skeleton-wave")).toBe(true);
  expect(html.includes('data-shake="true"')).toBe(true);
  expect(html.includes('data-flash="true"')).toBe(true);
});
