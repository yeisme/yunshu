import { expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import {
  badgeCountLabel,
  CurrencyRollover,
  FlipWordCycler,
  GradientShimmerText,
  HighlightSweep,
  MorphingBadgeCount,
  NumberTickerDelta,
  RollingCounter,
  scrambleFrame,
  ScrambleText,
  splitCounterChars,
  SplitTextReveal,
  splitTextUnits,
  TypewriterStream,
} from "./TextMotion";

const render = (node: ReactNode) => renderToStaticMarkup(<ThemeProvider>{node}</ThemeProvider>);

test("RollingCounter and SplitTextReveal render accessible text and char/word splits", () => {
  expect(splitCounterChars("12.3").length).toBe(4);
  expect(splitTextUnits("a b", "word").length).toBe(3);
  const html = render(
    <>
      <RollingCounter value={128} prefix="¥" suffix="元" />
      <SplitTextReveal text="云枢记账" by="char" />
    </>,
  );
  expect(html.includes("128")).toBe(true);
  expect(html.includes("云枢记账")).toBe(true);
});

test("ScrambleText, TypewriterStream, NumberTickerDelta, and GradientShimmerText", () => {
  expect(scrambleFrame("ABCD", 1)).toBe("ABCD");
  const html = render(
    <>
      <ScrambleText text="SYNC-99" />
      <TypewriterStream text="本地加密同步" />
      <NumberTickerDelta deltaMinor={1280} currency="CNY" label="今日结余" />
      <GradientShimmerText active>精选洞察</GradientShimmerText>
    </>,
  );
  expect(html.includes("SYNC-99")).toBe(true);
  expect(html.includes("本地加密同步")).toBe(true);
  expect(html.includes("今日结余")).toBe(true);
  expect(html.includes("精选洞察")).toBe(true);
});

test("MorphingBadgeCount, FlipWordCycler, CurrencyRollover, and HighlightSweep", () => {
  expect(badgeCountLabel(120, 99)).toBe("99+");
  const html = render(
    <>
      <MorphingBadgeCount count={120} max={99} />
      <FlipWordCycler words={["省心", "安全", "离线"]} />
      <CurrencyRollover amountMinor={2500} currency="USD" />
      <HighlightSweep active>核心资产</HighlightSweep>
    </>,
  );
  expect(html.includes("99+")).toBe(true);
  expect(html.includes("省心")).toBe(true);
  expect(html.includes("USD")).toBe(true);
  expect(html.includes("核心资产")).toBe(true);
});
