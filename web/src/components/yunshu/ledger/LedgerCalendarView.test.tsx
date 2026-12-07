import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { computeHeatLevel, LedgerCalendarView } from "./LedgerCalendarView";

describe("LedgerCalendarView", () => {
  test("computes 0..4 heat intensity levels accurately without NaN", () => {
    expect(computeHeatLevel(0, 10000)).toBe(0);
    expect(computeHeatLevel(1500, 10000)).toBe(1);
    expect(computeHeatLevel(4000, 10000)).toBe(2);
    expect(computeHeatLevel(7000, 10000)).toBe(3);
    expect(computeHeatLevel(10000, 10000)).toBe(4);
    expect(computeHeatLevel(500, 0)).toBe(0);
  });

  test("renders month summary strip, zero-spend calm cells, today badge, selected ring, and pending dot", () => {
    const html = renderToStaticMarkup(
      <LedgerCalendarView
        month="2026-12"
        today="2026-12-07"
        selectedDate="2026-12-01"
        days={[
          { date: "2026-12-01", expense_minor: 12800, income_minor: 0, count: 2, pending_count: 1 },
          { date: "2026-12-07", expense_minor: 8800, income_minor: 500000, count: 3, pending_count: 0 },
        ]}
        onSelectDate={() => {}}
      />,
    );

    expect(html.includes('data-testid="ledger-calendar-view"')).toBe(true);
    expect(html.includes('data-testid="ledger-calendar-summary"')).toBe(true);
    expect(html.includes('data-testid="ledger-calendar-grid"')).toBe(true);
    expect(html.includes("待确认 1 笔")).toBe(true);
    expect(html.includes("零消费冷静日")).toBe(true);
    expect(html.includes("29 天")).toBe(true);
    expect(html.includes('data-testid="ledger-cal-day-2026-12-01"')).toBe(true);
    expect(html.includes('data-selected="true"')).toBe(true);
    expect(html.includes('data-today="true"')).toBe(true);
    expect(html.includes('data-zero-spend="true"')).toBe(true);
    expect(html.includes('data-testid="ledger-calendar-selected-info"')).toBe(true);
    expect(html.includes("<svg")).toBe(true);
    expect(html.includes("NaN")).toBe(false);
    expect(html.includes("undefined")).toBe(false);
  });

  test("obeys strict visual, hex, and accessibility contracts", () => {
    const src = readFileSync(fileURLToPath(new URL("./LedgerCalendarView.tsx", import.meta.url)), "utf8");
    expect(/#[0-9a-f]{3,8}\b/i.test(src)).toBe(false);
    expect(/\brgba?\s*\(/i.test(src)).toBe(false);
    expect(src.includes("<h1")).toBe(false);
    expect(src.includes("animate-" + "spin")).toBe(false);
    const bareFocusLines = src
      .split(/\r?\n/)
      .filter((line) => line.includes("outline-" + "none") && !line.includes("focus-visible:"));
    expect(bareFocusLines).toEqual([]);
  });
});
