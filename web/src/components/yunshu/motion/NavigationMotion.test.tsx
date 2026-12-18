import { expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import {
  CommandPaletteReveal,
  DrawerSlideSpring,
  edgeFadePx,
  PageTransitionStage,
  ScrollEdgeFade,
  TooltipSpring,
} from "./NavigationMotion";

const render = (node: ReactNode) => renderToStaticMarkup(<ThemeProvider>{node}</ThemeProvider>);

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
