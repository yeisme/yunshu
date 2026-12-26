import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LedgerViewSwitch } from "./LedgerViewSwitch";

describe("流水视图切换", () => {
  for (const view of ["list", "calendar", "day"] as const) {
    test(view + " 模式只标记一个当前视图，按日浏览可返回全部流水", () => {
      const html = renderToStaticMarkup(<LedgerViewSwitch view={view} onList={() => {}} onCalendar={() => {}} />);
      const buttons = html.match(/<button\b[^>]*>/g) ?? [];
      expect(buttons.length).toBe(2);
      expect(buttons.map(button => button.includes('aria-pressed="true"'))).toEqual([view !== "calendar", view === "calendar"]);
      expect(html.includes(view === "day" ? "全部流水" : "列表")).toBe(true);
      expect(html.includes("月历")).toBe(true);
      expect(buttons.every(button => button.includes("focus-visible:ring-2") && button.includes("--ledger-selected"))).toBe(true);
    });
  }
});
