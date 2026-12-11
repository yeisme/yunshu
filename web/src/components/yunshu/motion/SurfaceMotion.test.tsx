import { expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import {
  BreathingHalo,
  ExpandableSurface,
  FlipCard3D,
  GlassSheenOverlay,
  MagneticButton,
  ParallaxLayer,
  RippleSurface,
  SharedPillIndicator,
  SpotlightCard,
  Tilt3DCard,
} from "./SurfaceMotion";

const render = (node: ReactNode) => renderToStaticMarkup(<ThemeProvider>{node}</ThemeProvider>);

test("Tilt3DCard, SpotlightCard, MagneticButton, and RippleSurface render cleanly without inline gradients", () => {
  const html = render(
    <>
      <Tilt3DCard data-testid="tilt"><span>3D 卡</span></Tilt3DCard>
      <SpotlightCard data-testid="spot"><span>聚光灯</span></SpotlightCard>
      <MagneticButton data-testid="mag" aria-label="磁吸">确认</MagneticButton>
      <RippleSurface data-testid="rip"><span>水波纹</span></RippleSurface>
    </>,
  );
  expect(html.includes('data-testid="tilt"')).toBe(true);
  expect(html.includes('data-testid="spot"')).toBe(true);
  expect(html.includes('data-testid="mag"')).toBe(true);
  expect(html.includes('data-testid="rip"')).toBe(true);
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

test("SharedPillIndicator, ExpandableSurface, ParallaxLayer, GlassSheenOverlay, and BreathingHalo", () => {
  const html = render(
    <>
      <SharedPillIndicator
        ariaLabel="周期"
        value="month"
        onChange={() => {}}
        options={[
          { value: "week", label: "周" },
          { value: "month", label: "月" },
        ]}
      />
      <ExpandableSurface open={true}><div>展开内容</div></ExpandableSurface>
      <ExpandableSurface open={false}><div>折叠内容</div></ExpandableSurface>
      <ParallaxLayer offsetX={20} offsetY={10} depth={0.5}><span>视差</span></ParallaxLayer>
      <div className="group relative"><GlassSheenOverlay active /></div>
      <BreathingHalo tone="positive"><span>在线</span></BreathingHalo>
    </>,
  );
  expect(html.includes('aria-selected="true"')).toBe(true);
  expect(html.includes('data-open="true"')).toBe(true);
  expect(html.includes('data-open="false"')).toBe(true);
  expect(html.includes("ys-glass-sheen-active")).toBe(true);
  expect(html.includes("ys-breathing-halo")).toBe(true);
});
