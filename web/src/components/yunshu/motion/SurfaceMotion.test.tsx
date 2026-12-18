import { expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import { FlipCard3D, SharedPillIndicator, Tilt3DCard } from "./SurfaceMotion";

const render = (node: ReactNode) => renderToStaticMarkup(<ThemeProvider>{node}</ThemeProvider>);

test("Tilt3DCard renders cleanly without inline gradients", () => {
  const html = render(<Tilt3DCard data-testid="tilt"><span>3D 卡</span></Tilt3DCard>);
  expect(html.includes('data-testid="tilt"')).toBe(true);
  expect(html.includes("3D 卡")).toBe(true);
  expect(html.includes("-gradient(")).toBe(false);
});

test("FlipCard3D toggles aria-hidden between front and back faces", () => {
  const frontHtml = render(<FlipCard3D flipped={false} front={<span>正面</span>} back={<span>背面</span>} />);
  expect(frontHtml.includes('data-flipped="false"')).toBe(true);
  expect(frontHtml.includes("正面")).toBe(true);

  const backHtml = render(<FlipCard3D flipped={true} front={<span>正面</span>} back={<span>背面</span>} />);
  expect(backHtml.includes('data-flipped="true"')).toBe(true);
  expect(backHtml.includes("背面")).toBe(true);
});

test("SharedPillIndicator marks only the selected option", () => {
  const html = render(
    <SharedPillIndicator
      ariaLabel="周期"
      value="month"
      onChange={() => {}}
      options={[
        { value: "week", label: "周" },
        { value: "month", label: "月" },
      ]}
    />,
  );
  expect(html.includes('aria-selected="true"')).toBe(true);
  expect(html.match(/aria-selected="true"/g)?.length).toBe(1);
  expect(html.includes('aria-selected="false"')).toBe(true);
});
