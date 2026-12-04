import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { RenderChartExport, ViewSpec } from "@/mygo";
import { defaultRenderPeriod, GalleryContent, GalleryViews, RenderPreview } from "./RenderGalleryDialog";

const views: ViewSpec[] = ["monthly_overview", "category_breakdown", "cashflow_trend", "balance_sheet", "shock_runway", "goals_progress",
  "subscriptions_calendar", "ventures_overview", "budget_health", "annual_review"].map((view) => ({
    view, title: `标题 ${view}`, subtitle: `英文 ${view}`, description: `说明 ${view}`,
    supports_period: !["balance_sheet", "shock_runway", "goals_progress", "subscriptions_calendar"].includes(view),
    supports_months: false, supports_account_filter: false,
  }));

describe("offline render gallery", () => {
  test("renders every view's title, subtitle and description, plus render controls", () => {
    const html = renderToStaticMarkup(<GalleryViews views={views} />);
    for (const view of views) {
      for (const value of [view.title, view.subtitle, view.description]) expect(html.includes(value)).toBe(true);
    }
    for (const label of ["浅色", "深色", "高清长图", "矢量图", "隐私脱敏", "生成预览"]) expect(html.includes(label)).toBe(true);
    expect(html.includes('type="month"')).toBe(true);
    expect(/<input[^>]*type="checkbox"[^>]*checked/.test(html)).toBe(true);
    expect(renderToStaticMarkup(<GalleryViews views={[]} />).includes("暂无可用视图")).toBe(true);
    expect(renderToStaticMarkup(<GalleryViews views={views.filter((view) => view.view === "balance_sheet")} />).includes('type="month"')).toBe(false);
  });

  test("uses calendar year for annual review and a zero-padded local month otherwise", () => {
    const january = new Date(2026, 0, 1);
    expect(defaultRenderPeriod("monthly_overview", january)).toBe("2026-01");
    expect(defaultRenderPeriod("annual_review", january)).toBe("2026");
    const html = renderToStaticMarkup(<GalleryViews views={views.filter((view) => view.view === "annual_review")} />);
    expect(html.includes(`value="${new Date().getFullYear()}"`)).toBe(true);
  });

  test("embeds both image formats in img, preserving the renderer filename, size and warnings", () => {
    for (const [format, mime, payload] of [["svg", "image/svg+xml", btoa('<svg xmlns="http://www.w3.org/2000/svg"/>')], ["png", "image/png", "iVBORw0KGgo="]] as const) {
      const result: RenderChartExport = { view: "annual_review", theme: "light", period: "2026", format,
        width: 1080, height: 2400, byte_size: 1536, filename: `年度回顾.${format}`, mime_type: mime,
        data_base64: payload, warnings: ["汇率使用估算值"] };
      const html = renderToStaticMarkup(<RenderPreview title="年度回顾" result={result} />);
      const src = `data:${mime};base64,${payload}`;
      expect(html.includes(`<img src="${src}"`)).toBe(true);
      expect(html.includes(`href="${src}"`)).toBe(true);
      for (const text of [`download="${result.filename}"`, "1080 × 2400", "1.5 KB", "汇率使用估算值", "下载长图"]) expect(html.includes(text)).toBe(true);
      expect(html.includes("<svg")).toBe(false);
    }
  });

  test("initial load is a static status message", () => {
    const html = renderToStaticMarkup(<GalleryContent />);
    expect(html.includes('role="status"')).toBe(true);
    expect(html.includes("加载中…")).toBe(true);
    expect(html.includes("<svg")).toBe(false);
  });
});
