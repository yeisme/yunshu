import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import { MotionStudioSection } from "./MotionStudioSection";

test("MotionStudioSection renders the 动效预览 header and toggle, collapsed by default", () => {
  const html = renderToStaticMarkup(
    <ThemeProvider>
      <MotionStudioSection />
    </ThemeProvider>,
  );
  expect(html.includes('data-testid="motion-studio-section"')).toBe(true);
  expect(html.includes('data-testid="motion-studio-toggle"')).toBe(true);
  expect(html.includes("动效预览")).toBe(true);
  expect(html.includes("查看预览")).toBe(true);
  expect(html.includes('aria-expanded="false"')).toBe(true);
  // 默认折叠：分类标签与演示面板在展开前不挂载。
  expect(html.includes('data-testid="motion-studio-tabs"')).toBe(false);
  // 已下线的「实验室 / 56 项」文案与装饰性星标图标不得回流。
  expect(html.includes("实验室")).toBe(false);
  expect(html.includes("56 项")).toBe(false);
  expect(html.includes("lucide-sparkles")).toBe(false);
  expect(html.includes("-gradient(")).toBe(false);
});

test("MotionStudioSection headless controlled mode renders body only when expanded without duplicate toggle", () => {
  const collapsed = renderToStaticMarkup(
    <ThemeProvider>
      <MotionStudioSection headless expanded={false} />
    </ThemeProvider>,
  );
  expect(collapsed).toBe("");

  const expanded = renderToStaticMarkup(
    <ThemeProvider>
      <MotionStudioSection headless expanded={true} />
    </ThemeProvider>,
  );
  expect(expanded.includes('data-testid="motion-studio-tabs"')).toBe(true);
  expect(expanded.includes('data-testid="motion-studio-toggle"')).toBe(false);
  expect(expanded.includes('data-testid="motion-studio-section"')).toBe(false);
});
