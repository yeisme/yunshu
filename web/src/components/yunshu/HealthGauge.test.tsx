import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { percent } from "@/lib/format";
import { computeGaugeTickLayout, HealthGauge } from "./HealthGauge";

describe("HealthGauge 刻度定位与防碰撞", () => {
  const samplePoints = [{ label: "现在", value: 0.12, tier: "green" as const }];

  test("负债率与月供收入比的中间刻度按精确 value/max 居中定位，首尾向内对齐", () => {
    const debtHtml = renderToStaticMarkup(
      <HealthGauge
        title="负债率"
        formula="负债 ÷ 资产"
        format={(v) => percent(v, 1)}
        green={0.5}
        red={0.7}
        max={1}
        points={samplePoints}
      />,
    );
    expect(debtHtml.includes('data-gauge-tick="min" class="absolute top-0 left-0 whitespace-nowrap">0<')).toBe(true);
    expect(debtHtml.includes('data-gauge-tick="mid" style="left:50%" class="absolute top-0 -translate-x-1/2 whitespace-nowrap">50.0%<')).toBe(true);
    expect(debtHtml.includes('data-gauge-tick="high" style="left:70%" class="absolute top-0 -translate-x-1/2 whitespace-nowrap">70.0%<')).toBe(true);
    expect(debtHtml.includes('data-gauge-tick="max" class="absolute top-0 right-0 whitespace-nowrap">≥100.0%<')).toBe(true);
    expect(debtHtml.includes("max-sm:top-4")).toBe(false);

    const dtiHtml = renderToStaticMarkup(
      <HealthGauge
        title="月供收入比"
        formula="每月要还 ÷ 税后到手"
        format={(v) => percent(v, 1)}
        green={0.3}
        red={0.5}
        max={0.8}
        points={samplePoints}
      />,
    );
    expect(dtiHtml.includes('data-gauge-tick="mid" style="left:37.5%"')).toBe(true);
    expect(dtiHtml.includes('data-gauge-tick="high" style="left:62.5%"')).toBe(true);
    expect(dtiHtml.includes(">30.0%<")).toBe(true);
    expect(dtiHtml.includes(">50.0%<")).toBe(true);
    expect(dtiHtml.includes(">≥80.0%<")).toBe(true);
  });

  test("higherIsBetter 指标正确映射分界，间距过近（流动性比例 10%/20%）在窄屏优雅错行", () => {
    expect(computeGaugeTickLayout(25, 50).staggerHighOnNarrow).toBe(false);
    expect(computeGaugeTickLayout(10, 20).staggerHighOnNarrow).toBe(true);

    const emergencyHtml = renderToStaticMarkup(
      <HealthGauge
        title="应急金"
        formula="未划拨现金 ÷ (月支出 + 月供)"
        format={(v) => `${v.toFixed(1)} 个月`}
        green={6}
        red={3}
        higherIsBetter
        max={12}
        points={[{ label: "现在", value: 8, tier: "green" }]}
      />,
    );
    expect(emergencyHtml.includes('data-gauge-tick="mid" style="left:25%"')).toBe(true);
    expect(emergencyHtml.includes('data-gauge-tick="high" style="left:50%"')).toBe(true);
    expect(emergencyHtml.includes("max-sm:top-4")).toBe(false);

    const liquidityHtml = renderToStaticMarkup(
      <HealthGauge
        title="流动性比例"
        formula="未划拨现金 ÷ 短期负债"
        format={(v) => `${v.toFixed(1)} 倍`}
        green={2}
        red={1}
        higherIsBetter
        max={10}
        points={[{ label: "现在", value: 4, tier: "green" }]}
      />,
    );
    expect(liquidityHtml.includes('data-gauge-tick="mid" style="left:10%"')).toBe(true);
    expect(liquidityHtml.includes('data-gauge-tick="high" style="left:20%"')).toBe(true);
    expect(liquidityHtml.includes("max-sm:h-8")).toBe(true);
    expect(liquidityHtml.includes("max-sm:top-4")).toBe(true);
  });

  test("单场景合并为紧凑单行状态且端点游标文字向内收敛不探出左缘，多场景保留三列对比", () => {
    const zeroSingleHtml = renderToStaticMarkup(
      <HealthGauge
        title="负债率"
        formula="负债 ÷ 资产"
        format={(v) => percent(v, 1)}
        green={0.5}
        red={0.7}
        max={1}
        points={[{ label: "当前", value: 0, tier: "green" }]}
      />,
    );
    expect(zeroSingleHtml.includes('data-testid="health-gauge-single-row"')).toBe(true);
    expect(zeroSingleHtml.includes('data-testid="health-gauge-multi-grid"')).toBe(false);
    expect(zeroSingleHtml.includes('data-gauge-mark-align="start"')).toBe(true);
    expect(zeroSingleHtml.includes('data-gauge-mark-pin="当前"')).toBe(true);
    expect(zeroSingleHtml.includes('style="left:0%"')).toBe(true);
    // 四个中间刻度丝毫不受影响
    expect(zeroSingleHtml.includes('data-gauge-tick="mid" style="left:50%"')).toBe(true);
    expect(zeroSingleHtml.includes('data-gauge-tick="high" style="left:70%"')).toBe(true);

    const maxSingleHtml = renderToStaticMarkup(
      <HealthGauge
        title="应急金"
        formula="未划拨现金 ÷ (月支出 + 月供)"
        format={(v) => `${v.toFixed(1)} 个月`}
        green={6}
        red={3}
        higherIsBetter
        max={12}
        points={[{ label: "当前", value: 15, tier: "green" }]}
      />,
    );
    expect(maxSingleHtml.includes('data-gauge-mark-align="end"')).toBe(true);
    expect(maxSingleHtml.includes('style="right:0%"')).toBe(true);

    const multiHtml = renderToStaticMarkup(
      <HealthGauge
        title="负债率"
        formula="负债 ÷ 资产"
        format={(v) => percent(v, 1)}
        green={0.5}
        red={0.7}
        max={1}
        points={[
          { label: "现在", value: 0.2, tier: "green" },
          { label: "买车后", value: 0.45, tier: "green", date: "2027-06-01" },
          { label: "买房后", value: 0.72, tier: "red", date: "2028-10-01" },
        ]}
      />,
    );
    expect(multiHtml.includes('data-testid="health-gauge-multi-grid"')).toBe(true);
    expect(multiHtml.includes('data-testid="health-gauge-single-row"')).toBe(false);
  });
});
