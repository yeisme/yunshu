import { expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import {
  AnimatedCollapseRow,
  CarouselStack,
  flipDurationMs,
  ReorderableSpringItem,
  stackPose,
  StaggerGrid,
  StaggerList,
  swipeOffset,
  swipeRelease,
  SwipeToActionRow,
} from "./ListMotion";

const render = (node: ReactNode) => renderToStaticMarkup(<ThemeProvider>{node}</ThemeProvider>);

test("StaggerList, StaggerGrid, AnimatedCollapseRow, and ReorderableSpringItem render children", () => {
  expect(flipDurationMs("reduced")).toBe(0);
  expect(flipDurationMs("expressive") > 0).toBe(true);
  const html = render(
    <>
      <StaggerList direction="up">
        <span>行一</span>
        <span>行二</span>
      </StaggerList>
      <StaggerGrid columns={2} origin="center">
        <span>格一</span>
        <span>格二</span>
      </StaggerGrid>
      <AnimatedCollapseRow open={true}><span>展开行</span></AnimatedCollapseRow>
      <AnimatedCollapseRow open={false}><span>收起行</span></AnimatedCollapseRow>
      <ReorderableSpringItem index={2}><span>排序项</span></ReorderableSpringItem>
    </>,
  );
  expect(html.includes("行一")).toBe(true);
  expect(html.includes("格一")).toBe(true);
  expect(html.includes("展开行")).toBe(true);
  expect(html.includes("排序项")).toBe(true);
});

test("SwipeToActionRow physics and CarouselStack", () => {
  const bounds = { revealLeft: true, revealRight: true };
  expect(swipeOffset(200, bounds, 96, 320).offset < 200).toBe(true);
  expect(swipeRelease(96, 0, 96).fire).toBe("right");
  expect(swipeRelease(-96, 0, 96).fire).toBe("left");
  expect(swipeRelease(10, 0, 96).fire).toBe(null);
  expect(stackPose(0).scale).toBe(1);

  const html = render(
    <>
      <SwipeToActionRow leftAction="归档" rightAction="删除">
        <div>账目行</div>
      </SwipeToActionRow>
      <CarouselStack
        items={["卡A", "卡B", "卡C"]}
        activeIndex={1}
        renderItem={(it) => <div>{it}</div>}
      />
    </>,
  );
  expect(html.includes("归档")).toBe(true);
  expect(html.includes("卡B")).toBe(true);
});
