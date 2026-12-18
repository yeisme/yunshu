import { describe, expect, test } from "bun:test";
import { parseEditorialMarkdown, type EditorialBlock } from "./editorial-markdown";
import {
  extractFolioToc,
  findPageIndexForBlock,
  paginateEditorialBlocks,
} from "./folio-paginator";

function createDeterministicMeasurer(heights?: Partial<Record<EditorialBlock["type"], number>>) {
  const gap = 10;
  return (blocks: EditorialBlock[]): number => {
    if (blocks.length === 0) return 0;
    let total = 0;
    for (let i = 0; i < blocks.length; i += 1) {
      const b = blocks[i]!;
      let h = heights?.[b.type];
      if (h === undefined) {
        switch (b.type) {
          case "h2":
            h = 36;
            break;
          case "h3":
          case "h4":
            h = 28;
            break;
          case "p":
            h = 64;
            break;
          case "kpi":
            h = 90;
            break;
          case "pullquote":
            h = 84;
            break;
          case "callout":
            h = 76;
            break;
          case "figure":
            h = 150;
            break;
          case "code":
            h = 120;
            break;
          case "stamp":
            h = 88;
            break;
          case "table":
            h = 34 + b.rows.length * 28 + (b.continued ? 18 : 0);
            break;
          default:
            h = 50;
            break;
        }
      }
      total += h;
      if (i > 0) total += gap;
    }
    return total;
  };
}

describe("paginateEditorialBlocks", () => {
  test("enforces widow/orphan heading protection for h2, h3, and h4", () => {
    const md = [
      "## 第一章",
      "",
      "第一段正文。",
      "",
      "第二段正文。",
      "",
      "### 紧随其后的三级标题",
      "",
      "三级标题下的正文。",
      "",
      "#### 四级标题",
      "",
      "四级标题下的正文。",
    ].join("\n");

    const doc = parseEditorialMarkdown(md, { title: "防孤行测试", kind: "报告" });
    // Page 1 fits h2 (36) + 10 + p1 (64) + 10 + p2 (64) = 184.
    // Adding h3 (28) alone would be 222 <= 230, BUT h3 + next p (64) = 296 > 230!
    // Widow/orphan protection MUST push h3 to page 2 together with its paragraph.
    const pages = paginateEditorialBlocks(doc, {
      includeTitlePage: false,
      ensureEvenPages: false,
      pageHeight: 230,
      measureBlocksHeight: createDeterministicMeasurer(),
    });

    const bodyPages = pages.filter((p) => p.kind === "body");
    expect(bodyPages.length >= 2).toBe(true);

    // No page should end with a stranded heading
    for (const page of bodyPages) {
      const lastBlock = page.blocks[page.blocks.length - 1];
      expect(lastBlock?.type === "h2").toBe(false);
      expect(lastBlock?.type === "h3").toBe(false);
      expect(lastBlock?.type === "h4").toBe(false);
    }

    // Verify h3 moved to the top of page 2 alongside its paragraph
    expect(bodyPages[1]?.blocks[0]?.type).toBe("h3");
    expect(bodyPages[1]?.blocks[1]?.type).toBe("p");
  });

  test("handles explicit pagebreak directives and --- without creating empty pages", () => {
    const md = [
      "## 卷一 · 概览",
      "",
      "第一页内容。",
      "",
      "---",
      "",
      ":::pagebreak",
      "",
      "## 卷二 · 细项",
      "",
      "第二页内容。",
    ].join("\n");

    const doc = parseEditorialMarkdown(md, { title: "换页测试" });
    const pages = paginateEditorialBlocks(doc, {
      includeTitlePage: true,
      ensureEvenPages: true,
      pageHeight: 500,
      measureBlocksHeight: createDeterministicMeasurer(),
    });

    // title (0) + body1 (1) + body2 (2) + colophon (3) = 4 (even)
    expect(pages.map((p) => p.kind)).toEqual(["title", "body", "body", "colophon"]);
    expect(pages.every((p) => p.blocks.every((b) => b.type !== "pagebreak"))).toBe(true);
    expect(pages[1]?.blocks[0]?.type).toBe("h2");
    expect(pages[2]?.blocks[0]?.type).toBe("h2");
  });

  test("preserves atomic blocks (kpi, pullquote, callout, figure, code, stamp) intact and handles tall blocks safely", () => {
    const md = [
      "## 卷一 · 原子块",
      "",
      "引导段落。",
      "",
      ":::kpi",
      "指标 A | ¥100 | +5% | pos",
      ":::",
      "",
      ":::figure",
      "趋势图注",
      ":::",
      "",
      "```ts",
      "export const a = 1;",
      "```",
      "",
      ":::stamp",
      "已确认 · 2026.12.18 | 核验完成",
      ":::",
    ].join("\n");

    const doc = parseEditorialMarkdown(md, { title: "原子块测试" });
    // Page height smaller than figure (150) when combined with preceding blocks,
    // and test even when an atomic figure (150) exceeds pageHeight (130)
    const pages = paginateEditorialBlocks(doc, {
      includeTitlePage: false,
      ensureEvenPages: false,
      pageHeight: 130,
      measureBlocksHeight: createDeterministicMeasurer(),
    });

    const allPlacedTypes = pages.flatMap((p) => p.blocks.map((b) => b.type));
    expect(allPlacedTypes).toEqual(["h2", "p", "kpi", "figure", "code", "stamp"]);
    // Figure gets its own page instead of being dropped or looping forever
    const figPage = pages.find((p) => p.blocks.some((b) => b.type === "figure"));
    expect(figPage?.blocks.length).toBe(1);
  });

  test("splits oversized tables across continuation pages with repeated headers and continued flag", () => {
    const rowLines = Array.from({ length: 16 }, (_, idx) => {
      const n = idx + 1;
      return `| 项目 ${n} | ¥${n * 100}.00 |`;
    });
    const md = [
      "## 卷一 · 全年明细表",
      "",
      "| 分类 | 金额 |",
      "| --- | ---: |",
      ...rowLines,
    ].join("\n");

    const doc = parseEditorialMarkdown(md, { title: "超长续表测试" });
    // Table height formula: 34 + rows*28 + (continued ? 18 : 0)
    // pageHeight = 200 -> first page has h2(36)+10 + table(34+4*28=146) = 192 <= 200 (4 rows)
    // continuation pages: 34 + 18 + 5*28 = 192 <= 200 (5 rows each)
    const pages = paginateEditorialBlocks(doc, {
      includeTitlePage: false,
      ensureEvenPages: false,
      pageHeight: 200,
      measureBlocksHeight: createDeterministicMeasurer(),
    });

    const tableChunks = pages.flatMap((p) =>
      p.blocks.filter((b): b is Extract<EditorialBlock, { type: "table" }> => b.type === "table"),
    );

    expect(tableChunks.length >= 3).toBe(true);
    // First chunk keeps original id and is NOT marked continued
    const originalTable = doc.blocks.find((b) => b.type === "table")!;
    expect(tableChunks[0]?.id).toBe(originalTable.id);
    expect(tableChunks[0]?.continued).toBe(undefined);
    // Heading stayed with the first table chunk on page 0
    expect(pages[0]?.blocks[0]?.type).toBe("h2");
    expect(pages[0]?.blocks[1]?.type).toBe("table");

    // Subsequent chunks repeat headers, preserve numericCols, and set continued: true
    for (let i = 1; i < tableChunks.length; i += 1) {
      const chunk = tableChunks[i]!;
      expect(chunk.continued).toBe(true);
      expect(chunk.headers).toEqual(["分类", "金额"]);
      expect(chunk.numericCols).toEqual([false, true]);
      expect(chunk.id === originalTable.id).toBe(false);
    }

    // All 16 rows preserved in exact order with zero loss or duplication
    const flattenedRows = tableChunks.flatMap((c) => c.rows);
    expect(flattenedRows.length).toBe(16);
    expect(flattenedRows[0]?.[0]).toBe("项目 1");
    expect(flattenedRows[15]?.[0]).toBe("项目 16");

    // Every page respects pageHeight
    const measure = createDeterministicMeasurer();
    for (const page of pages) {
      expect(measure(page.blocks) <= 200).toBe(true);
    }
  });

  test("keeps normal-sized tables intact on a fresh page without splitting", () => {
    const md = [
      "第一段占位。",
      "",
      "第二段占位。",
      "",
      "| 分类 | 金额 |",
      "| --- | --- |",
      "| 住房 | ¥3,000 |",
      "| 餐饮 | ¥1,200 |",
    ].join("\n");

    const doc = parseEditorialMarkdown(md, { title: "完整表测试" });
    // p1(64)+10+p2(64)=138; table(34+2*28=90); 138+10+90=238 > 180,
    // but table alone is 90 <= 180 so it moves intact to page 2 without splitting.
    const pages = paginateEditorialBlocks(doc, {
      includeTitlePage: false,
      ensureEvenPages: false,
      pageHeight: 180,
      measureBlocksHeight: createDeterministicMeasurer(),
    });

    expect(pages.length).toBe(2);
    const tbl = pages[1]?.blocks[0];
    expect(tbl?.type).toBe("table");
    if (tbl?.type === "table") {
      expect(tbl.continued).toBe(undefined);
      expect(tbl.rows.length).toBe(2);
    }
  });

  test("handles ensureEvenPages colophon padding and empty documents gracefully", () => {
    const emptyDoc = parseEditorialMarkdown("", { title: "空白册" });
    const withTitleEven = paginateEditorialBlocks(emptyDoc, {
      includeTitlePage: true,
      ensureEvenPages: true,
      pageHeight: 400,
      measureBlocksHeight: createDeterministicMeasurer(),
    });
    expect(withTitleEven.map((p) => p.kind)).toEqual(["title", "colophon"]);

    const withoutTitleOdd = paginateEditorialBlocks(emptyDoc, {
      includeTitlePage: false,
      ensureEvenPages: false,
      pageHeight: 400,
      measureBlocksHeight: createDeterministicMeasurer(),
    });
    expect(withoutTitleOdd.map((p) => p.kind)).toEqual(["body"]);
    expect(withoutTitleOdd[0]?.index).toBe(0);
  });
});

describe("findPageIndexForBlock & extractFolioToc", () => {
  test("anchors reading position accurately across viewport/font reflows and table continuation merges", () => {
    const rowLines = Array.from({ length: 12 }, (_, idx) => `| 项 ${idx + 1} | ¥${idx + 1}00 |`);
    const md = [
      "## 卷一 · 概览",
      "",
      "第一段内容。",
      "",
      "| 名称 | 金额 |",
      "| --- | ---: |",
      ...rowLines,
      "",
      "## 卷二 · 结论",
      "",
      "收尾结论段落。",
    ].join("\n");

    const doc = parseEditorialMarkdown(md, { title: "锚定测试" });
    const conclusionHeading = doc.blocks.find(
      (b) => b.type === "h2" && b.text === "卷二 · 结论",
    )!;

    const compactPages = paginateEditorialBlocks(doc, {
      includeTitlePage: true,
      ensureEvenPages: true,
      pageHeight: 200,
      measureBlocksHeight: createDeterministicMeasurer(),
    });

    const tallPages = paginateEditorialBlocks(doc, {
      includeTitlePage: true,
      ensureEvenPages: true,
      pageHeight: 700,
      measureBlocksHeight: createDeterministicMeasurer(),
    });

    const compactIdx = findPageIndexForBlock(compactPages, conclusionHeading.id);
    const tallIdx = findPageIndexForBlock(tallPages, conclusionHeading.id);

    expect(compactIdx > tallIdx).toBe(true);
    expect(compactPages[compactIdx]?.blocks.some((b) => b.id === conclusionHeading.id)).toBe(true);
    expect(tallPages[tallIdx]?.blocks.some((b) => b.id === conclusionHeading.id)).toBe(true);

    // Split continuation chunk anchor from compact layout resolves back to merged table on tall layout
    const contTable = compactPages
      .flatMap((p) => p.blocks)
      .find((b) => b.type === "table" && b.continued);
    expect(Boolean(contTable)).toBe(true);
    const resolvedAfterUnSplit = findPageIndexForBlock(tallPages, contTable!.id);
    expect(tallPages[resolvedAfterUnSplit]?.blocks.some((b) => b.type === "table")).toBe(true);

    // Null/undefined/unknown anchor safely returns 0
    expect(findPageIndexForBlock(tallPages, null)).toBe(0);
    expect(findPageIndexForBlock(tallPages, undefined)).toBe(0);
    expect(findPageIndexForBlock(tallPages, "non-existent-id")).toBe(0);
  });

  test("extractFolioToc emits title entry and chapter entries with exact 1-based pageNumber and spreadIndex", () => {
    const md = [
      "## 卷一 · 本月收支总览",
      "",
      "第一页正文。",
      "",
      "---",
      "",
      "## 卷二 · 分类结构明细",
      "",
      "第二页正文。",
      "",
      "---",
      "",
      "## 独立结语",
      "",
      "第三页正文。",
    ].join("\n");

    const doc = parseEditorialMarkdown(md, { title: "目录测试" });
    const pages = paginateEditorialBlocks(doc, {
      includeTitlePage: true,
      ensureEvenPages: true,
      pageHeight: 400,
      measureBlocksHeight: createDeterministicMeasurer(),
    });

    const toc = extractFolioToc(pages);
    expect(toc).toEqual([
      { id: "folio-title", label: "扉页 · 封面摘要", pageNumber: 1, spreadIndex: 0 },
      { id: "ch-01", label: "01 · 本月收支总览", pageNumber: 2, spreadIndex: 0 },
      { id: "ch-02", label: "02 · 分类结构明细", pageNumber: 3, spreadIndex: 1 },
      { id: "ch-03", label: "03 · 独立结语", pageNumber: 4, spreadIndex: 1 },
    ]);

    // Without title page, TOC omits the cover entry
    const noTitlePages = paginateEditorialBlocks(doc, {
      includeTitlePage: false,
      ensureEvenPages: false,
      pageHeight: 400,
      measureBlocksHeight: createDeterministicMeasurer(),
    });
    const noTitleToc = extractFolioToc(noTitlePages);
    expect(noTitleToc[0]).toEqual({
      id: "ch-01",
      label: "01 · 本月收支总览",
      pageNumber: 1,
      spreadIndex: 0,
    });
  });
});
