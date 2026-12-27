import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { CategoryIconBadge } from "./CategoryIconBadge";
import { InspectorCollectorCard } from "./InspectorCollectorCard";

describe("InspectorCollectorCard", () => {
  test("renders backwards-compatible card with recessed emblem, clip wrapper, and front/back faces", () => {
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
    expect(html.includes("ys-collector-clip")).toBe(true);
    expect(html.includes("ys-collector-front")).toBe(true);
    expect(html.includes("ys-collector-back")).toBe(true);
    expect(html.includes("餐饮")).toBe(true);
    expect(html.includes("口径核验 · 来源覆盖完整")).toBe(true);
    expect(html.includes('aria-pressed="false"')).toBe(true);
  });

  test("renders archival specimen layout with primary value, facts, and hairline back specification table", () => {
    const html = renderToStaticMarkup(
      <InspectorCollectorCard
        cardKey="cat_cloud::3m"
        emblem={<CategoryIconBadge categoryId="cat_cloud" iconKey="cloud" size="lg" />}
        kicker="支出分类 · 排名 #5"
        title="云服务"
        primaryValue="¥332.00"
        primarySub="占总额 5.0% · 1 笔已确认"
        facts={[
          { label: "覆盖月均", value: "¥165.83" },
          { label: "较上期", value: "无上期对照", tone: "muted" },
        ]}
        accentColor="var(--cat-4)"
        backSpecs={[
          { label: "口径版本", value: "第 1 版 · 仅已确认" },
          { label: "统计范围", value: "2026-09-01 至 2026-11-27", mono: true },
          { label: "已确认笔数", value: "1 笔" },
          { label: "来源覆盖", value: "2 / 6 个月覆盖" },
        ]}
      />,
    );

    expect(html.includes('data-slot="collector-primary-value"')).toBe(true);
    expect(html.includes("¥332.00")).toBe(true);
    expect(html.includes("支出分类 · 排名 #5")).toBe(true);
    expect(html.includes("占总额 5.0% · 1 笔已确认")).toBe(true);
    expect(html.includes('data-slot="collector-back-specs"')).toBe(true);
    expect(html.includes("2026-09-01 至 2026-11-27")).toBe(true);
    expect(html.includes("2 / 6 个月覆盖")).toBe(true);
  });

  test("falls back cleanly to the default lucide emblem when emblem prop is omitted", () => {
    const html = renderToStaticMarkup(
      <InspectorCollectorCard cardKey="summary::default" title="收支明细" />,
    );
    expect(html.includes('data-slot="collector-emblem"')).toBe(true);
    expect(html.includes("<svg")).toBe(true);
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

  test("CSS flip stages uphold single perspective, translateZ plane separation, and visibility culling", () => {
    const styleCss = readFileSync(
      fileURLToPath(new URL("../../style.css", import.meta.url)),
      "utf8",
    );
    const objectsCss = readFileSync(
      fileURLToPath(new URL("../../styles/objects.css", import.meta.url)),
      "utf8",
    );

    // .ys-collector-stage must NOT duplicate perspective
    const stageBlock = styleCss.match(/\.ys-collector-stage\s*\{[^}]*\}/)?.[0] ?? "";
    expect(stageBlock.includes("perspective")).toBe(false);

    // .ys-collector-float must NOT use preserve-3d (nested preserve-3d slices cards in WKWebView)
    const floatBlock = styleCss.match(/\.ys-collector-float\s*\{[^}]*\}/)?.[0] ?? "";
    expect(floatBlock.includes("preserve-3d")).toBe(false);

    // .ys-collector-face must NOT use overflow: hidden (breaks WebKit backface-visibility)
    const faceBlock = styleCss.match(/\.ys-collector-face\s*\{[^}]*\}/)?.[0] ?? "";
    expect(faceBlock.includes("overflow: hidden")).toBe(false);

    // Both collector and FlipCard separate front/back by translateZ(1px) and cull hidden faces
    expect(styleCss.includes("transform: rotateY(0deg) translateZ(1px)")).toBe(true);
    expect(styleCss.includes("transform: rotateY(180deg) translateZ(1px)")).toBe(true);
    expect(objectsCss.includes("transform: rotateY(0deg) translateZ(1px)")).toBe(true);
    expect(objectsCss.includes("transform: rotateY(180deg) translateZ(1px)")).toBe(true);
    // CSS backface culling follows the actual angle through fast reversals.
    expect(objectsCss.includes("backface-visibility: hidden")).toBe(true);
    expect(objectsCss.includes(".ys-flip-face[inert] { visibility: hidden; }")).toBe(true);
    expect(objectsCss.includes("transition: visibility 0s linear")).toBe(false);
    expect(faceBlock.includes("visibility 0s linear")).toBe(false);
  });
});
