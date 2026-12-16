import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { EntryRow } from "@/mygo";
import {
  buildCsv,
  buildJsonExport,
  buildMarkdownReport,
  csvEscape,
  ExportSection,
  formatMinorExact,
  formatShanghaiISO,
  mdCell,
} from "./ExportSection";

function makeEntry(overrides: Partial<EntryRow> = {}): EntryRow {
  return {
    entry_id: overrides.entry_id ?? "ent_1",
    occurred_at: overrides.occurred_at ?? "2026-11-12T10:30:00+08:00",
    business_date: overrides.business_date ?? "2026-11-12",
    amount_minor: overrides.amount_minor ?? 4500,
    currency: overrides.currency ?? "CNY",
    direction: overrides.direction ?? "expense",
    account_name: overrides.account_name ?? "招行储蓄卡",
    category_id: overrides.category_id ?? "cat_food",
    category_name: overrides.category_name ?? "餐饮|外卖\r\n测试",
    merchant_name: overrides.merchant_name ?? "星巴克|旗舰店\n上海",
    status: overrides.status ?? "confirmed",
    pending_reason: overrides.pending_reason ?? null,
    source_ref_count: overrides.source_ref_count ?? 1,
    revision: overrides.revision ?? 1,
  };
}

describe("ExportSection R3 polish", () => {
  test("csvEscape neutralizes formula prefixes including tab and carriage return", () => {
    expect(csvEscape("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(csvEscape("+123")).toBe("'+123");
    expect(csvEscape("-123")).toBe("'-123");
    expect(csvEscape("@cmd")).toBe("'@cmd");
    expect(csvEscape("\tcmd")).toBe("'\tcmd");
    expect(csvEscape("\rcmd")).toBe(`"'\rcmd"`);
    expect(csvEscape("普通商户")).toBe("普通商户");
  });

  test("mdCell and buildMarkdownReport escape pipes and newlines in table cells", () => {
    expect(mdCell("餐饮|外卖\r\n备注")).toBe("餐饮\\|外卖 备注");
    const res = buildMarkdownReport({
      rows: [makeEntry()],
      range: { from: "2026-11-01", to: "2026-11-30" },
      asOf: "2026-11-24T12:00:00+08:00",
      includePending: false,
      categories: [],
      sources: [
        {
          source_id: "src_1",
          name: "微信|账单\n导入",
          kind: "csv",
          status: "active|ok",
          coverage_start: "2026-11-01",
          coverage_end: "2026-11-24",
        } as never,
      ],
      dataset: "demo",
    });

    expect(res.content.includes("| 餐饮\\|外卖 测试 | 1 | ¥45.00 | 100.0% |")).toBe(true);
    expect(res.content.includes("| 星巴克\\|旗舰店 上海 | 1 | ¥45.00 |")).toBe(true);
    expect(res.content.includes("| 微信\\|账单 导入 | active\\|ok | 2026-11-01 至 2026-11-24 |")).toBe(true);
  });

  test("buildJsonExport formats exported_at in Asia/Shanghai +08:00", () => {
    const fixed = formatShanghaiISO(new Date("2026-12-03T10:00:00Z"));
    expect(fixed).toBe("2026-12-03T18:00:00+08:00");

    const jsonRes = buildJsonExport({
      rows: [makeEntry()],
      range: { from: "2026-11-01", to: "2026-11-30" },
      asOf: "2026-11-24T12:00:00+08:00",
      includePending: false,
      dataset: "real",
    });
    const parsed = JSON.parse(jsonRes.content) as { exported_at: string; schema: string };
    expect(parsed.schema).toBe("yunshu-export-v1");
    expect(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(parsed.exported_at)).toBe(true);
  });

  test("ExportSection renders mobile-stacking estimate bar without clipping", () => {
    const html = renderToStaticMarkup(
      <ExportSection
        rows={[makeEntry()]}
        asOf="2026-11-24T12:00:00+08:00"
        categories={[]}
        sources={[]}
        dataset="demo"
      />,
    );
    expect(html.includes('data-testid="export-estimate-bar"')).toBe(true);
    expect(html.includes('data-testid="export-copy-btn"')).toBe(true);
    expect(html.includes("grid-cols-1 divide-y rounded-lg border bg-card sm:grid-cols-3 sm:divide-x sm:divide-y-0")).toBe(true);
  });

  test("buildCsv and buildMarkdownReport respect currency precision (JPY=0, KWD=3) and multi-currency totals", () => {
    expect(formatMinorExact(1500, "JPY")).toBe("1500");
    expect(formatMinorExact(4500, "CNY")).toBe("45.00");
    expect(formatMinorExact(1250, "KWD")).toBe("1.250");

    const jpyRow = makeEntry({ entry_id: "ent_jpy", currency: "JPY", amount_minor: 1500, merchant_name: "拉面" });
    const cnyRow = makeEntry({ entry_id: "ent_cny", currency: "CNY", amount_minor: 4500, merchant_name: "咖啡" });

    const csv = buildCsv([jpyRow, cnyRow]);
    expect(csv.content.includes(",1500,JPY,")).toBe(true);
    expect(csv.content.includes(",45.00,CNY,")).toBe(true);

    const md = buildMarkdownReport({
      rows: [jpyRow, cnyRow],
      range: { from: "2026-11-01", to: "2026-11-30" },
      asOf: "2026-11-24T12:00:00+08:00",
      includePending: false,
      categories: [],
      sources: [],
      dataset: "real",
    });
    expect(md.content.includes("¥45.00 + JP¥1,500") || md.content.includes("¥45.00 + JPY") || md.content.includes("1,500")).toBe(true);

    const json = JSON.parse(
      buildJsonExport({
        rows: [jpyRow, cnyRow],
        range: { from: "2026-11-01", to: "2026-11-30" },
        asOf: "2026-11-24T12:00:00+08:00",
        includePending: false,
        dataset: "real",
      }).content,
    ) as { summary: { confirmed_expense_minor: number | null; confirmed_expense_by_currency: Record<string, number> } };
    expect(json.summary.confirmed_expense_minor).toBe(null);
    expect(json.summary.confirmed_expense_by_currency).toEqual({ CNY: 4500, JPY: 1500 });
  });
});
