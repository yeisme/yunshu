import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import { FlipCard, trackFlipTurn } from "../objects/FlipCard";
import { deckTurnTransform } from "../objects/ObjectDeck";
import {
  CommandPaletteReveal,
  DrawerSlideSpring,
  edgeFadePx,
  PageTransitionStage,
  resolveRouteDirection,
  ScrollEdgeFade,
  TooltipSpring,
} from "./NavigationMotion";

const render = (node: ReactNode) => renderToStaticMarkup(<ThemeProvider>{node}</ThemeProvider>);

test("route direction follows the supplied order, including non-adjacent and reversed routes", () => {
  const order = ["overview", "ledger", "accounts", "investments", "recurring", "planning", "agents", "settings"];
  for (const [i, prev] of order.entries()) {
    for (const [j, next] of order.entries()) {
      expect(resolveRouteDirection(prev, next, order)).toBe(i === j ? "fade" : i < j ? "forward" : "back");
    }
  }
  expect(resolveRouteDirection("overview", "ledger", [...order].reverse())).toBe("back");
});

test("initial, missing and unknown routes never imply a direction", () => {
  const order = ["overview", "ledger"] as const;
  for (const prev of [null, undefined, "", "unknown"]) {
    expect(resolveRouteDirection(prev, "overview", order)).toBe("fade");
  }
  expect(resolveRouteDirection("ledger", "unknown", order)).toBe("fade");
  expect(resolveRouteDirection("overview", "ledger", [])).toBe("fade");
});

test("one accessible current page is rendered for every direction and motion preference", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  try {
    for (const motion of ["expressive", "subtle", "reduced"]) {
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: { getItem: (key: string) => key === "yunshu.motion" ? motion : null },
      });
      for (const direction of ["forward", "back", "fade", undefined] as const) {
        const html = render(
          <PageTransitionStage routeKey="ledger" direction={direction}>
            <button type="button">查看明细</button>
          </PageTransitionStage>,
        );
        expect(html.includes(`data-motion="${motion}"`)).toBe(true);
        expect(html.includes(`data-direction="${direction ?? "fade"}"`)).toBe(true);
        expect(html.includes('data-route-key="ledger"')).toBe(true);
        expect(html.match(/class="ys-nm-page"/g)?.length).toBe(1);
        expect(html.match(/查看明细/g)?.length).toBe(1);
        expect(/inert|aria-hidden/.test(html)).toBe(false);
      }
    }
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("page motion explicitly opts out for system and app reduction without animating the stage twice", () => {
  const css = readFileSync(new URL("../../../styles/motion.css", import.meta.url), "utf8");
  expect(css.includes("#main > * > *")).toBe(false);
  expect(css.includes('@media (prefers-reduced-motion: no-preference)')).toBe(true);
  expect(css.includes('html:not([data-motion="reduced"]) .ys-nm-stage:not([data-motion="reduced"]) > .ys-nm-page')).toBe(true);
  const duration = [...css.matchAll(/--page-enter:\s*(\d+)ms/g)].map((match) => Number(match[1]));
  expect(duration.length).toBe(2);
  expect(duration[0]! <= 260 && duration[1] === duration[0]! / 2).toBe(true);
});

test("FlipCard keeps both faces mounted and only the hidden face inert, including initial back views", () => {
  for (const axis of ["X", "Y"] as const) {
    for (const flipped of [false, true]) {
      const html = render(<FlipCard axis={axis} flipped={flipped} front={<input />} back={<button>返回</button>} />);
      expect(html.includes(`data-axis="${axis}" data-flipped="${flipped}"`)).toBe(true);
      expect(html.includes("data-turning")).toBe(false);
      expect(html.includes("<input")).toBe(true);
      expect(html.includes("<button>返回</button>")).toBe(true);
      const faces = html.match(/<div class="ys-flip-face [^>]+>/g) ?? [];
      expect(faces.length).toBe(2);
      for (const [index, face] of faces.entries()) {
        const hidden = index === 0 ? flipped : !flipped;
        expect(face.includes(`aria-hidden="${hidden}"`)).toBe(true);
        expect(face.includes('inert=""')).toBe(hidden);
      }
    }
  }
});

function turnFixture(duration: number) {
  let finish!: () => void;
  let cancel!: () => void;
  const finished = new Promise<void>((resolve, reject) => {
    finish = resolve;
    cancel = reject;
  });
  const effect = { getKeyframes: () => [], getTiming: () => ({ duration }) };
  return { animation: { transitionProperty: "transform", effect, finished }, finish, cancel };
}

test("turn light cleans up on completion, interruption, reversal and unmount", async () => {
  const first = turnFixture(440);
  const second = turnFixture(85.5);
  const third = turnFixture(220);
  let animation = first.animation;
  const properties = new Map<string, string>();
  const card = {
    dataset: {},
    style: {
      setProperty: (key: string, value: string) => properties.set(key, value),
      removeProperty: (key: string) => properties.delete(key),
    },
    querySelector: () => ({ getAnimations: () => [{ transitionProperty: "opacity" }, animation] }),
  } as unknown as HTMLElement;
  const cleanup = trackFlipTurn(card, "expressive");
  expect(card.dataset.turning).toBe("true");
  expect(properties.get("--turn-time")).toBe("440ms");
  cleanup?.();
  expect(card.dataset.turning).toBe(undefined);
  expect(properties.size).toBe(0);
  animation = second.animation;
  trackFlipTurn(card, "expressive");
  first.cancel();
  await Promise.resolve();
  expect(card.dataset.turning).toBe("true");
  expect(properties.get("--turn-time")).toBe("85.5ms");
  second.finish();
  await Promise.resolve();
  expect(card.dataset.turning).toBe(undefined);
  expect(properties.size).toBe(0);
  animation = third.animation;
  trackFlipTurn(card, "subtle");
  expect(properties.get("--turn-time")).toBe("220ms");
  third.cancel();
  await Promise.resolve();
  expect(card.dataset.turning).toBe(undefined);
  expect(properties.size).toBe(0);
});

test("reduced motion and unrelated transitions never start a turn", () => {
  const card = {
    dataset: {},
    querySelector: () => ({ getAnimations: () => [{ transitionProperty: "opacity" }] }),
  } as unknown as HTMLElement;
  expect(trackFlipTurn(card, "expressive")).toBe(undefined);
  expect(trackFlipTurn({ dataset: {} } as HTMLElement, "reduced")).toBe(undefined);
  expect(card.dataset.turning).toBe(undefined);
});

test("deck turn mirrors its tilt, reduces travel on mobile and returns exactly to rest", () => {
  const right = deckTurnTransform(.5, "expressive", false);
  const left = deckTurnTransform(-.5, "expressive", false);
  expect(right.includes("rotateY(-2.40deg)")).toBe(true);
  expect(left.includes("rotateY(2.40deg)")).toBe(true);
  expect(right.includes("translateY(-2.00px)")).toBe(true);
  expect(deckTurnTransform(.5, "subtle", false).includes("translateY(-1.00px)")).toBe(true);
  expect(deckTurnTransform(.5, "expressive", true).includes("translateY(-1.20px)")).toBe(true);
  for (const offset of [-2, -1, 0, 1, 2]) expect(deckTurnTransform(offset, "expressive", true)).toBe("");
  expect(deckTurnTransform(.5, "reduced", false)).toBe("");
});

test("PageTransitionStage, CommandPaletteReveal, and DrawerSlideSpring", () => {
  const html = render(
    <>
      <PageTransitionStage routeKey="today" direction="forward">
        <div>今日概览</div>
      </PageTransitionStage>
      <CommandPaletteReveal open={true}>
        <div>命令面板</div>
      </CommandPaletteReveal>
      <DrawerSlideSpring open={true} side="right">
        <div>侧边抽屉</div>
      </DrawerSlideSpring>
    </>,
  );
  expect(html.includes("今日概览")).toBe(true);
  expect(html.includes("命令面板")).toBe(true);
  expect(html.includes("侧边抽屉")).toBe(true);
});

test("TooltipSpring and ScrollEdgeFade", () => {
  expect(edgeFadePx(0, 0, 400, 200, 200, 200, 18)).toEqual({ top: 0, bottom: 18, left: 0, right: 0 });

  const html = render(
    <>
      <TooltipSpring open={true} content="快捷键 ⌘K">
        <button type="button">搜索</button>
      </TooltipSpring>
      <ScrollEdgeFade orientation="vertical">
        <div>滚动区域</div>
      </ScrollEdgeFade>
    </>,
  );
  expect(html.includes("快捷键 ⌘K")).toBe(true);
  expect(html.includes("滚动区域")).toBe(true);
});
