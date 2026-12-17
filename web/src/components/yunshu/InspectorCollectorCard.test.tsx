import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { CategoryIconBadge } from "./CategoryIconBadge";
import { InspectorCollectorCard } from "./InspectorCollectorCard";

describe("InspectorCollectorCard", () => {
  test("renders gacha floating card stage with large hand-drawn emblem and front/back faces", () => {
    const html = renderToStaticMarkup(
      <InspectorCollectorCard
        cardKey="cat_food::本月"
        emblem={<CategoryIconBadge categoryId="cat_food" iconKey="food" size="lg" />}
        title="餐饮"
        subtitle="本月已确认 18 笔 · 合计 ¥2,480.00"
        accentColor="var(--series-1)"
        backSummary="口径核验 · 来源覆盖完整"
        backMeta="cat_food"
      />,
    );

    expect(html.includes('data-testid="inspector-collector-card"')).toBe(true);
    expect(html.includes('data-slot="collector-emblem"')).toBe(true);
    expect(html.includes("ys-collector-card-enter")).toBe(true);
    expect(html.includes("ys-collector-front")).toBe(true);
    expect(html.includes("ys-collector-back")).toBe(true);
    expect(html.includes("餐饮")).toBe(true);
    expect(html.includes("口径核验 · 来源覆盖完整")).toBe(true);
    expect(html.includes('aria-pressed="false"')).toBe(true);
  });

  test("falls back cleanly to default hand-drawn emblem when emblem prop is omitted", () => {
    const html = renderToStaticMarkup(
      <InspectorCollectorCard cardKey="summary::default" title="收支明细" />,
    );
    expect(html.includes('data-slot="collector-emblem"')).toBe(true);
    expect(html.includes("ys-handdrawn-glyph")).toBe(true);
  });

  test("source satisfies hex, gradient, and glow static contracts", () => {
    const src = readFileSync(
      fileURLToPath(new URL("./InspectorCollectorCard.tsx", import.meta.url)),
      "utf8",
    );
    expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
    const forbiddenGradient = new RegExp(["bg", "gradient"].join("-"), "i");
    const forbiddenLinear = new RegExp(["linear", "gradient"].join("-"), "i");
    const forbiddenGlow = new RegExp(["shadow", "glow"].join("-"), "i");
    expect(forbiddenGradient.test(src)).toBe(false);
    expect(forbiddenLinear.test(src)).toBe(false);
    expect(forbiddenGlow.test(src)).toBe(false);
  });
});
