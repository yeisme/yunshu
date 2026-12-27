import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import {
  parseEditorialMarkdown,
  sanitizeEditorialUrl,
  type EditorialBlock,
} from "./editorial-markdown";
import {
  EditorialBlocks,
  EditorialBlockView,
  EditorialColophonPage,
  EditorialTitlePage,
} from "./EditorialMarkdown";

describe("sanitizeEditorialUrl", () => {
  test("allows only https:// URLs and safe root-relative /... asset paths", () => {
    expect(sanitizeEditorialUrl("https://yunshu.example.com/docs/v4")).toBe(
      "https://yunshu.example.com/docs/v4",
    );
    expect(sanitizeEditorialUrl("HTTPS://Yunshu.Example.com/report?month=12#kpi")).toBe(
      "https://Yunshu.Example.com/report?month=12#kpi",
    );
    expect(sanitizeEditorialUrl("/assets/charts/monthly-2026-12.png")).toBe(
      "/assets/charts/monthly-2026-12.png",
    );
    expect(sanitizeEditorialUrl("  /api/attachments/att_1?v=2  ")).toBe(
      "/api/attachments/att_1?v=2",
    );
  });

  test("strictly rejects dangerous schemes, insecure http, traversal, and protocol-relative URLs", () => {
    const rejected = [
      "",
      "   ",
      "javascript:alert(1)",
      "  JaVaScRiPt:alert(document.cookie)",
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      "vbscript:msgbox(1)",
      "data:text/html,<script>alert(1)</script>",
      "data:image/svg+xml,<svg onload=alert(1)>",
      "file:///etc/passwd",
      "http://example.com/insecure.png",
      "//evil.example.com/payload.png",
      "/\\evil.example.com/payload.png",
      "/assets/../secret.json",
      "/assets/%2e%2e/secret.json",
      "/assets\\windows\\path.png",
      "relative/without-leading-slash.png",
      "https://",
      "https://example.com/has space.png",
    ];

    for (const candidate of rejected) {
      expect(sanitizeEditorialUrl(candidate)).toBe(null);
    }
  });
});

describe("parseEditorialMarkdown", () => {
  test("parses frontmatter, chapters, inline links, tables, checklists, code, and all directives", () => {
    const md = [
      "---",
      "title: 二〇二六 · 十二月家庭财务复盘",
      "kind: 财务报告",
      "issue: VOL.12 · 2026.12.18",
      "summary: 本月支出较上月收敛 11.8%。",
      "refs: 招行储蓄卡••2381, 支付宝账单，中信悦卡••7706",
      "updated_at: 2026-12-18",
      "---",
      "",
      "## 卷一 · 本月收支总览",
      "",
      "本月前十八日整体消费节奏平稳，查看[明细口径](https://yunshu.example/spec)与~~旧口径~~及*补充说明*。",
      "",
      ":::kpi",
      "本月已核支出 | ¥8,420.50 | 较上月 −11.8% | pos",
      "未来 30 天待扣 | ¥1,964.00 | 含 2 笔年付 | warn",
      "账目覆盖率 | 94.4% | 缺 1 日 | neutral",
      ":::",
      "",
      ":::pullquote",
      "把账本做成可翻阅的器物，让每一次复盘都慢下来。",
      ":::",
      "",
      "### 分类支出结构",
      "",
      "#### 细项核对说明",
      "",
      "| 分类 | 本月实支 | 占总支出 | 较上月 |",
      "| --- | ---: | ---: | ---: |",
      "| 居住与水电 | ¥3,200.00 | 38.0% | 0.0% |",
      "| 餐饮与茶歇 | **¥1,735.50** | 20.6% | −14.2% |",
      "| 其他 | — | 1.2% | +2.0% |",
      "",
      ":::figure",
      "src: /assets/trend-2026-12.png",
      "alt: 近六个月支出趋势",
      "caption: 单位：千元（含目标储蓄线）",
      ":::",
      "",
      ":::callout 口径提示",
      "仅统计已确认流水。",
      ":::",
      "",
      "---",
      "",
      "## 卷二 · 续费与规则建议",
      "",
      "- [x] **iCloud+ 2TB**：每月 12 日扣费 ¥68.00",
      "- [ ] **Figma 年付**：预计 01-03 扣费 USD 144",
      "",
      "1. 启用扣费前 7 日提醒",
      "2. 核对年付席位利用率",
      "",
      "> 超过 ¥200 的年度订阅建议提前一周复核。",
      "",
      "***",
      "",
      "```yaml",
      "rules:",
      "  - auto_confirm: true",
      "```",
      "",
      ":::pagebreak",
      "",
      ":::stamp",
      "已核对 · 2026.12.18 | 云枢 Agent 财务简报 · 溯源哈希 8a31f4c0",
      ":::",
    ].join("\n");

    const doc = parseEditorialMarkdown(md, { title: "Fallback Title", kind: "Fallback Kind" });

    expect(doc.meta).toEqual({
      title: "二〇二六 · 十二月家庭财务复盘",
      kind: "财务报告",
      issue: "VOL.12 · 2026.12.18",
      summary: "本月支出较上月收敛 11.8%。",
      refs: ["招行储蓄卡••2381", "支付宝账单", "中信悦卡••7706"],
      updatedAt: "2026-12-18",
    });

    expect(doc.chapters).toEqual([
      { id: "ch-01", num: "01", title: "卷一 · 本月收支总览" },
      { id: "ch-02", num: "02", title: "卷二 · 续费与规则建议" },
    ]);

    const types = doc.blocks.map((b) => b.type);
    expect(types).toEqual([
      "h2",
      "p",
      "kpi",
      "pullquote",
      "h3",
      "h4",
      "table",
      "figure",
      "callout",
      "pagebreak",
      "h2",
      "checklist",
      "list",
      "blockquote",
      "hr",
      "code",
      "pagebreak",
      "stamp",
    ]);

    // First qualifying paragraph gets dropcap
    const pBlock = doc.blocks.find((b) => b.type === "p");
    expect(pBlock?.type === "p" && pBlock.dropcap).toBe(true);

    // Table detects numeric columns accurately (col 0 text, cols 1..3 numeric)
    const tableBlock = doc.blocks.find((b) => b.type === "table");
    expect(tableBlock?.type).toBe("table");
    if (tableBlock?.type === "table") {
      expect(tableBlock.numericCols).toEqual([false, true, true, true]);
      expect(tableBlock.rows.length).toBe(3);
    }

    // KPI items parsed with tones
    const kpiBlock = doc.blocks.find((b) => b.type === "kpi");
    expect(kpiBlock?.type).toBe("kpi");
    if (kpiBlock?.type === "kpi") {
      expect(kpiBlock.items).toEqual([
        { label: "本月已核支出", value: "¥8,420.50", delta: "较上月 −11.8%", tone: "pos" },
        { label: "未来 30 天待扣", value: "¥1,964.00", delta: "含 2 笔年付", tone: "warn" },
        { label: "账目覆盖率", value: "94.4%", delta: "缺 1 日", tone: "neutral" },
      ]);
    }

    // Figure directive keeps safe src and caption
    const figBlock = doc.blocks.find((b) => b.type === "figure");
    expect(figBlock?.type).toBe("figure");
    if (figBlock?.type === "figure") {
      expect(figBlock.src).toBe("/assets/trend-2026-12.png");
      expect(figBlock.alt).toBe("近六个月支出趋势");
      expect(figBlock.caption).toBe("单位：千元（含目标储蓄线）");
    }

    // Code block captures lang
    const codeBlock = doc.blocks.find((b) => b.type === "code");
    expect(codeBlock?.type).toBe("code");
    if (codeBlock?.type === "code") {
      expect(codeBlock.lang).toBe("yaml");
      expect(codeBlock.text.includes("auto_confirm: true")).toBe(true);
    }

    // Stamp directive parses label, arc, note
    const stampBlock = doc.blocks.find((b) => b.type === "stamp");
    expect(stampBlock?.type).toBe("stamp");
    if (stampBlock?.type === "stamp") {
      expect(stampBlock.label).toBe("已核对");
      expect(stampBlock.arc).toBe("2026.12.18");
      expect(stampBlock.note).toBe("云枢 Agent 财务简报 · 溯源哈希 8a31f4c0");
    }

    // Every block has a unique non-empty id and chapter
    const ids = new Set(doc.blocks.map((b) => b.id));
    expect(ids.size).toBe(doc.blocks.length);
    for (const block of doc.blocks) {
      expect(block.id.length > 0).toBe(true);
      expect(block.chapter.length > 0).toBe(true);
    }
  });

  test("parses plain Markdown without frontmatter or directives cleanly", () => {
    const plain = [
      "# 2026年11月财务复盘",
      "",
      "本月支出 **¥7,728.71**，共 `467` 笔，含 `<script>alert(1)</script>` 商户名。",
      "",
      "| 分类 | 金额 |",
      "| --- | --- |",
      "| 住房 | ¥3,800.00 |",
      "| 餐饮 | ¥1,240.50 |",
      "",
      "- 核对 25 笔待确认账目",
      "- 检查微信来源覆盖缺口",
    ].join("\n");

    const doc = parseEditorialMarkdown(plain);
    expect(doc.meta.title).toBe("2026年11月财务复盘");
    expect(doc.meta.kind).toBe("成果文档");
    expect(doc.chapters).toEqual([{ id: "ch-01", num: "01", title: "2026年11月财务复盘" }]);
    expect(doc.blocks.map((b) => b.type)).toEqual(["h2", "p", "table", "list"]);

    const listBlock = doc.blocks[3];
    expect(listBlock?.type).toBe("list");
    if (listBlock?.type === "list") {
      expect(listBlock.ordered).toBe(false);
      expect(listBlock.items).toEqual(["核对 25 笔待确认账目", "检查微信来源覆盖缺口"]);
    }
  });

  test("strips unsafe image URLs during parsing and does not drop body on stray leading ---", () => {
    const md = [
      "---",
      "第一段正文并非 frontmatter",
      "---",
      "",
      "![恶意图](javascript:alert(1) \"不应该有src\")",
      "![不安全HTTP](http://evil.com/x.png)",
      "![安全插图](https://cdn.yunshu.example/img.png \"月度趋势\")",
    ].join("\n");

    const doc = parseEditorialMarkdown(md, { title: "安全测试" });
    const figures = doc.blocks.filter(
      (b): b is Extract<EditorialBlock, { type: "figure" }> => b.type === "figure",
    );
    expect(figures.length).toBe(3);
    expect(figures[0]?.src).toBe(undefined);
    expect(figures[1]?.src).toBe(undefined);
    expect(figures[2]?.src).toBe("https://cdn.yunshu.example/img.png");
    expect(figures[2]?.caption).toBe("月度趋势");
    expect(doc.blocks.some((b) => b.type === "p" && b.text.includes("并非 frontmatter"))).toBe(
      true,
    );
  });

  test("does not apply dropcap when opening paragraph starts with markup or punctuation", () => {
    const doc = parseEditorialMarkdown("**加粗开头** 的第一段。\n\n普通汉字开头的第二段。");
    const paras = doc.blocks.filter(
      (b): b is Extract<EditorialBlock, { type: "p" }> => b.type === "p",
    );
    expect(paras.length).toBe(2);
    expect(paras[0]?.dropcap).toBe(undefined);
    expect(paras[1]?.dropcap).toBe(undefined);
  });
});

describe("EditorialMarkdown pure-React SSR rendering & XSS safety", () => {
  test("escapes script/HTML tags, strips javascript:/http: links & images, and never emits h1", () => {
    const md = [
      "# 安全基线测试",
      "",
      "正文含 <script>alert(1)</script> 与 `<img src=x onerror=alert(1)>`。",
      "",
      "测试链接：[危险脚本](javascript:alert(1))、[明文HTTP](http://evil.example/a)、[安全外链](https://yunshu.example/guide)、[站内路径](/assets/report.pdf)。",
      "",
      "测试内联图：![恶意内联](javascript:alert(2)) 与 ![安全内联](/assets/seal.png)。",
      "",
      "![独立恶意图](data:image/svg+xml,<svg onload=alert(3)>)",
    ].join("\n");

    const doc = parseEditorialMarkdown(md);
    const html = renderToStaticMarkup(createElement(EditorialBlocks, { blocks: doc.blocks }));

    // Topbar remains sole <h1>
    expect(html.includes("<h1")).toBe(false);
    expect(html.includes("<h2")).toBe(true);

    // Zero raw script/HTML injection
    expect(html.includes("<script>")).toBe(false);
    expect(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;")).toBe(true);
    expect(html.includes("<img src=x")).toBe(false);
    expect(html.includes("&lt;img src=x onerror=alert(1)&gt;")).toBe(true);

    // Dangerous links stripped to plain text (no href / no javascript: / no http:// / no stray parens)
    expect(html.includes("javascript:")).toBe(false);
    expect(html.includes("http://evil.example")).toBe(false);
    expect(html.includes("data:image/svg+xml")).toBe(false);
    expect(html.includes("危险脚本)")).toBe(false);
    expect(html.includes("恶意内联)")).toBe(false);
    expect(html.includes("危险脚本")).toBe(true);
    expect(html.includes("明文HTTP")).toBe(true);

    // Safe links & images preserved with expected classes and security attributes
    expect(
      html.includes(
        'class="ys-ed-link" href="https://yunshu.example/guide" target="_blank" rel="noopener noreferrer"',
      ),
    ).toBe(true);
    expect(html.includes('class="ys-ed-link" href="/assets/report.pdf"')).toBe(true);
    expect(html.includes('src="/assets/seal.png"')).toBe(true);
    expect(html.includes("恶意内联")).toBe(true);
  });

  test("defensively blocks unsafe figure src even if EditorialBlock is constructed manually", () => {
    const forgedFigure: EditorialBlock = {
      id: "forged-1",
      chapter: "测试",
      type: "figure",
      src: "javascript:alert(9)",
      alt: "伪造图",
    };

    const html = renderToStaticMarkup(
      createElement(EditorialBlockView, { block: forgedFigure }),
    );
    expect(html.includes("<img")).toBe(false);
    expect(html.includes("javascript:")).toBe(false);
    expect(html.includes("伪造图")).toBe(true);
  });

  test("renders editorial TitlePage, ColophonPage, continued tables, checklists, KPIs, and Stamp cleanly", () => {
    const md = [
      "---",
      "title: 十二月财务月报",
      "kind: 财务报告",
      "issue: VOL.12",
      "summary: 现金流稳健，储蓄率提升。",
      "refs: 招行储蓄卡, 支付宝",
      "updated_at: 2026-12-18",
      "---",
      "",
      "## 卷一 · 核心指标",
      "",
      "本月支出稳定，详见 *附表* 与 ~~旧预算~~。",
      "",
      ":::kpi",
      "支出 | ¥8,420 | −11.8% | pos",
      "待扣 | ¥1,964 | 2 笔年付 | warn",
      ":::",
      "",
      ":::pullquote",
      "让每一次复盘都慢下来。",
      ":::",
      "",
      ":::callout 口径提示",
      "含已确认流水。",
      ":::",
      "",
      "- [x] 核对招行账单",
      "- [ ] 核对年付订阅",
      "",
      "```ts",
      "const ok = true;",
      "```",
      "",
      ":::stamp",
      "已核对 · 2026.12.18 | 云枢 Agent 复核",
      ":::",
    ].join("\n");

    const doc = parseEditorialMarkdown(md);
    const continuedTable: EditorialBlock = {
      id: "tbl-cont",
      chapter: "卷一",
      type: "table",
      headers: ["项目", "金额"],
      rows: [["餐饮", "¥1,200.00"]],
      numericCols: [false, true],
      continued: true,
    };

    // Render without external ThemeProvider (must still render Stamp safely!)
    const blocksHtml = renderToStaticMarkup(
      createElement(EditorialBlocks, { blocks: [...doc.blocks, continuedTable] }),
    );
    // Also render inside ThemeProvider
    const themedHtml = renderToStaticMarkup(
      createElement(
        ThemeProvider,
        null,
        createElement(EditorialTitlePage, { meta: doc.meta }),
        createElement(EditorialBlocks, { blocks: doc.blocks }),
        createElement(EditorialColophonPage, { totalPages: 4, meta: doc.meta }),
      ),
    );

    const expectedClasses = [
      "ys-ed-title-page",
      "ys-double-frame",
      "ys-double-frame-inner",
      "ys-ed-issue-row",
      "ys-ed-seal-square",
      "ys-ed-cover-title",
      "ys-ed-cover-summary",
      "ys-ed-cover-meta",
      "ys-ed-ref-pills",
      "ys-ed-ref-pill",
      "ys-ed-colophon",
      "ys-ed-h2",
      "ys-ed-h2-num",
      "ys-ed-p is-dropcap",
      "ys-ed-kpi-strip",
      "ys-ed-kpi-cell",
      "ys-ed-kpi-delta is-pos",
      "ys-ed-kpi-delta is-warn",
      "ys-ed-pullquote",
      "ys-ed-callout",
      "ys-ed-callout-tag",
      "ys-ed-callout-body",
      "ys-ed-checklist",
      "ys-ed-check-box is-checked",
      "ys-ed-pre",
      "ys-ed-pre-lang",
      "ys-ed-stamp-bar",
      "ys-stamp",
    ];

    for (const cls of expectedClasses) {
      expect(themedHtml.includes(cls)).toBe(true);
    }

    expect(blocksHtml.includes("ys-ed-table-continued")).toBe(true);
    expect(blocksHtml.includes("续表")).toBe(true);
    expect(blocksHtml.includes('class="col-num"')).toBe(true);
    expect(blocksHtml.includes("ys-stamp")).toBe(true);
    expect(blocksHtml.includes("2026.12.18")).toBe(true);
    expect(blocksHtml.includes("已核对")).toBe(true);
    expect(themedHtml.includes("共 4 页")).toBe(true);
  });
});
