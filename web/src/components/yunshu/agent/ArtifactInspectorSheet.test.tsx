import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import type { ArtifactRecord } from "@/mygo";
import { FolioBook, FolioFullscreenDialog } from "@/components/yunshu/folio";
import { ObjectsShowcase } from "@/components/yunshu/objects/ObjectsShowcase";
import { ThemeProvider } from "@/lib/theme";
import { ArtifactInspectorSheet } from "./ArtifactInspectorSheet";

const SAMPLE_ARTIFACT: ArtifactRecord = {
  artifact_id: "aga_folio_1",
  session_id: "ags_folio_1",
  run_id: "agr_folio_1",
  kind: "report",
  title: "十二月家庭现金流复盘",
  summary: "支出收敛 11.8%，储蓄率回升至 62.9%",
  content_md: [
    "## 卷一 · 支出总览",
    "",
    "本月实支 **¥8,420.50**，含 `<script>alert(1)</script>` 校验。",
    "",
    ":::kpi",
    "本月支出 | ¥8,420.50 | −11.8% | pos",
    "净结余 | +¥14,280.00 | 62.9% | pos",
    ":::",
    "",
    "| 分类 | 实支 |",
    "| --- | --- |",
    "| 居住 | ¥3,200.00 |",
    "| 餐饮 | ¥1,735.50 |",
    "",
    "- [x] 核对招行账单",
    "- [ ] 复核年度订阅",
  ].join("\n"),
  data_json: "{}",
  refs: ["workspace:2026-12", "account:cmb-2381"],
  pinned: true,
  created_at: "2026-12-18T10:00:00+08:00",
  updated_at: "2026-12-18T10:05:00+08:00",
};

describe("ArtifactInspectorSheet V4 FolioBook integration", () => {
  test("returns empty markup when artifact is null and mounts cleanly when open", () => {
    const emptyHtml = renderToStaticMarkup(
      <ArtifactInspectorSheet
        artifact={null}
        open
        onOpenChange={() => undefined}
        onUpdated={() => undefined}
        onDeleted={() => undefined}
      />,
    );
    expect(emptyHtml).toBe("");

    // Opening with a real artifact must not throw in SSR
    const openHtml = renderToStaticMarkup(
      <ArtifactInspectorSheet
        artifact={SAMPLE_ARTIFACT}
        open
        onOpenChange={() => undefined}
        onUpdated={() => undefined}
        onDeleted={() => undefined}
      />,
    );
    expect(typeof openHtml).toBe("string");
  });

  test("preserves all legacy data-testids, wires compact FolioBook + FolioFullscreenDialog, and obeys V4 craft gates", () => {
    const src = readFileSync(
      fileURLToPath(new URL("./ArtifactInspectorSheet.tsx", import.meta.url)),
      "utf8",
    );

    // Preserved legacy testIds + new V4 folio testIds
    for (const id of [
      'data-testid="agent-artifact-sheet"',
      'data-testid="agent-artifact-edit-toggle"',
      'data-testid="agent-artifact-title-input"',
      'data-testid="agent-artifact-content-input"',
      'data-testid="agent-artifact-save-btn"',
      'data-testid="agent-artifact-fullscreen-btn"',
      'testId="agent-artifact-folio"',
      'testId="agent-artifact-fullscreen-dialog"',
    ]) {
      expect(src.includes(id)).toBe(true);
    }

    // Compact E-Ink default in right-hand sheet + fullscreen hardcover dialog
    expect(src.includes("<FolioBook")).toBe(true);
    expect(src.includes('defaultMedium="eink"')).toBe(true);
    expect(src.includes("compact")).toBe(true);
    expect(src.includes("allowFullscreen")).toBe(true);
    expect(src.includes("<FolioFullscreenDialog")).toBe(true);
    expect(src.includes("展开成册")).toBe(true);

    // Hard craft gate checks
    const bareOutline = ["outline", "none"].join("-");
    const gradToken = ["linear", "gradient"].join("-");
    const rawHtmlToken = ["dangerously", "SetInnerHTML"].join("");
    const spinToken = ["animate", "spin"].join("-");
    expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
    expect(src.includes(gradToken)).toBe(false);
    expect(src.includes(rawHtmlToken)).toBe(false);
    expect(src.includes(spinToken)).toBe(false);
    expect(src.includes("<h1")).toBe(false);
    expect(
      src.split(/\r?\n/).filter((line) => line.includes(bareOutline) && !line.includes("focus-visible:")),
    ).toEqual([]);
  });

  test("artifact payload renders safely in compact FolioBook and FolioFullscreenDialog", () => {
    const compactHtml = renderToStaticMarkup(
      <FolioBook
        content={SAMPLE_ARTIFACT.content_md}
        meta={{
          title: SAMPLE_ARTIFACT.title,
          kind: "财务报告",
          summary: SAMPLE_ARTIFACT.summary,
          refs: SAMPLE_ARTIFACT.refs,
          updatedAt: SAMPLE_ARTIFACT.updated_at,
        }}
        compact
        defaultMedium="eink"
        allowFullscreen
        onRequestFullscreen={() => undefined}
        testId="agent-artifact-folio"
      />,
    );
    expect(compactHtml.includes('data-testid="agent-artifact-folio"')).toBe(true);
    expect(compactHtml.includes('data-medium="eink"')).toBe(true);
    expect(compactHtml.includes("十二月家庭现金流复盘")).toBe(true);
    expect(compactHtml.includes("全屏精读")).toBe(true);
    expect(compactHtml.includes("<script>")).toBe(false);

    const dialogHtml = renderToStaticMarkup(
      <FolioFullscreenDialog
        open
        onOpenChange={() => undefined}
        content={SAMPLE_ARTIFACT.content_md}
        meta={{
          title: SAMPLE_ARTIFACT.title,
          kind: "财务报告",
          summary: SAMPLE_ARTIFACT.summary,
          refs: SAMPLE_ARTIFACT.refs,
        }}
        testId="agent-artifact-fullscreen-dialog"
      />,
    );
    expect(dialogHtml.includes('role="dialog"')).toBe(true);
    expect(dialogHtml.includes('aria-modal="true"')).toBe(true);
    expect(dialogHtml.includes('data-medium="book"')).toBe(true);
    expect(dialogHtml.includes("ys-folio-hardcover")).toBe(true);
    expect(dialogHtml.includes("十二月家庭现金流复盘")).toBe(true);
    expect(dialogHtml.includes("<script>")).toBe(false);
  });
});

describe("ObjectsShowcase interactive preview and sample gallery", () => {
  test("renders concise preview by default, plain-label 4-tab samples when expanded, and preserves legacy testIds", () => {
    const collapsedHtml = renderToStaticMarkup(
      <ThemeProvider>
        <ObjectsShowcase />
      </ThemeProvider>,
    );
    expect(collapsedHtml.includes('data-testid="objects-showcase"')).toBe(true);
    expect(collapsedHtml.includes('data-testid="objects-showcase-quick-preview"')).toBe(true);
    expect(collapsedHtml.includes('data-testid="objects-showcase-gallery-toggle"')).toBe(true);

    const html = renderToStaticMarkup(
      <ThemeProvider>
        <ObjectsShowcase defaultGalleryOpen />
      </ThemeProvider>,
    );
    expect(html.includes('data-testid="objects-showcase-nav"')).toBe(true);
    expect(html.includes("翻页")).toBe(true);
    expect(html.includes("材质")).toBe(true);
    expect(html.includes("卡片")).toBe(true);
    expect(html.includes("拖放与面板")).toBe(true);
    expect(html.includes('data-testid="objects-showcase-folio-book"')).toBe(true);
    expect(html.includes("二〇二六 · 十二月家庭财务复盘与现金流备忘")).toBe(true);
    expect(html.includes("演示")).toBe(true);
    expect(html.includes("<h1")).toBe(false);

    const showcaseSrc = readFileSync(
      fileURLToPath(new URL("../objects/ObjectsShowcase.tsx", import.meta.url)),
      "utf8",
    );
    for (const preserved of [
      "objects-showcase-wallet",
      "objects-showcase-holdings",
      "objects-showcase-ghost-portrait",
      "objects-showcase-ghost-landscape",
      "objects-showcase-notice",
    ]) {
      expect(showcaseSrc.includes(preserved)).toBe(true);
    }
    for (const mat of ["paper", "linen", "eink", "enamel", "porcelain", "brass"]) {
      expect(showcaseSrc.includes(`material: "${mat}"`)).toBe(true);
    }
  });
});
