import { expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import {
  CommandPaletteReveal,
  DockMagnification,
  dockScalesForPointer,
  DrawerSlideSpring,
  edgeFadePx,
  FloatingActionMorph,
  PageTransitionStage,
  ScrollEdgeFade,
  ToastStackMotion,
  TooltipSpring,
} from "./NavigationMotion";

const render = (node: ReactNode) => renderToStaticMarkup(<ThemeProvider>{node}</ThemeProvider>);

test("PageTransitionStage, CommandPaletteReveal, DrawerSlideSpring, and ToastStackMotion", () => {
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
      <ToastStackMotion
        items={[{ id: "t1", text: "已保存" }]}
        renderItem={(it) => <span>{it.text}</span>}
      />
    </>,
  );
  expect(html.includes("今日概览")).toBe(true);
  expect(html.includes("命令面板")).toBe(true);
  expect(html.includes("侧边抽屉")).toBe(true);
  expect(html.includes("已保存")).toBe(true);
});

test("FloatingActionMorph, TooltipSpring, DockMagnification, and ScrollEdgeFade", () => {
  const scales = dockScalesForPointer(60, [0, 60, 120], 1.45, 120);
  expect(scales[1]).toBe(1.45);
  expect(edgeFadePx(0, 0, 400, 200, 200, 200, 18)).toEqual({ top: 0, bottom: 18, left: 0, right: 0 });

  const html = render(
    <>
      <FloatingActionMorph
        open={true}
        trigger={<span>新建</span>}
        menu={<span>记一笔</span>}
      />
      <TooltipSpring open={true} content="快捷键 ⌘K">
        <button type="button">搜索</button>
      </TooltipSpring>
      <DockMagnification
        items={["首页", "账本"]}
        renderItem={(item) => <span>{item}</span>}
      />
      <ScrollEdgeFade orientation="vertical">
        <div>滚动区域</div>
      </ScrollEdgeFade>
    </>,
  );
  expect(html.includes("记一笔")).toBe(true);
  expect(html.includes("快捷键 ⌘K")).toBe(true);
  expect(html.includes("首页")).toBe(true);
  expect(html.includes("滚动区域")).toBe(true);
});
