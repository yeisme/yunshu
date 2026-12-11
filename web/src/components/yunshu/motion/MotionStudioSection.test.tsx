import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import { MotionStudioSection } from "./MotionStudioSection";

test("MotionStudioSection renders header, badge, and toggle cleanly", () => {
  const html = renderToStaticMarkup(
    <ThemeProvider>
      <MotionStudioSection />
    </ThemeProvider>,
  );
  expect(html.includes('data-testid="motion-studio-section"')).toBe(true);
  expect(html.includes('data-testid="motion-studio-toggle"')).toBe(true);
  expect(html.includes("56 项动效原语")).toBe(true);
  expect(html.includes("-gradient(")).toBe(false);
});
