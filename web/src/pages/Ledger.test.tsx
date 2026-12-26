import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  LEDGER_EMPTY_DESCRIPTION,
  LEDGER_EXPAND_PENDING_ANNOUNCEMENT,
  LedgerEvidenceFilter,
  LedgerTools,
  resolveLedgerEvidenceCount,
  resolveLedgerEvidenceState,
} from "./Ledger";

describe("流水筛选和工具", () => {
  test("有凭证以流水笔数为单位，零笔也可读、加载态显示占位、失败态不卡加载且不闪报 0", () => {
    for (const count of [0, 1, 25]) {
      const active = count === 1;
      const html = renderToStaticMarkup(<LedgerEvidenceFilter count={count} active={active} onToggle={() => {}} />);
      expect(html.includes("有凭证 " + count + " 笔")).toBe(true);
      expect(html.includes('aria-pressed="' + active + '"')).toBe(true);
      expect(html.includes("仅看有凭证")).toBe(false);
    }
    const loadingHtml = renderToStaticMarkup(<LedgerEvidenceFilter count={null} loading active={false} onToggle={() => {}} />);
    expect(loadingHtml.includes("有凭证 …")).toBe(true);
    expect(loadingHtml.includes("有凭证 0 笔")).toBe(false);
    expect(loadingHtml.includes('aria-busy="true"')).toBe(true);

    const errorHtml = renderToStaticMarkup(
      <LedgerEvidenceFilter count={null} loading={false} error errorId="ledger-scoped-summary-error" active={false} onToggle={() => {}} />,
    );
    expect(errorHtml.includes(">有凭证<")).toBe(true);
    expect(errorHtml.includes("有凭证 …")).toBe(false);
    expect(errorHtml.includes("有凭证 0 笔")).toBe(false);
    expect(errorHtml.includes('aria-busy="true"')).toBe(false);
    expect(errorHtml.includes('aria-describedby="ledger-scoped-summary-error"')).toBe(true);
  });

  test("有凭证笔数严格跟随筛选口径：覆盖失败→重试→真实零笔→清空筛选序列，全程不闪报 0", () => {
    const full = { evidence_count: 1 };
    // 1. 请求失败
    expect(resolveLedgerEvidenceState({
      scoped: true, summary: full, scopedSummary: undefined, scopedLoading: false, scopedError: new Error("timeout"),
    })).toEqual({ count: null, loading: false, error: true });
    // 2. 重试加载中
    expect(resolveLedgerEvidenceState({
      scoped: true, summary: full, scopedSummary: undefined, scopedLoading: true, scopedError: undefined,
    })).toEqual({ count: null, loading: true, error: false });
    // 3. 真实零笔
    expect(resolveLedgerEvidenceState({
      scoped: true, summary: full, scopedSummary: { evidence_count: 0 }, scopedLoading: false, scopedError: undefined,
    })).toEqual({ count: 0, loading: false, error: false });
    // 4. 有凭证账户
    expect(resolveLedgerEvidenceCount({ scoped: true, summary: full, scopedSummary: { evidence_count: 1 } })).toBe(1);
    // 5. 清空筛选恢复全账本口径
    expect(resolveLedgerEvidenceState({
      scoped: false, summary: full, scopedSummary: { evidence_count: 0 }, scopedLoading: false, scopedError: new Error("stale"),
    })).toEqual({ count: 1, loading: false, error: false });
  });

  test("空账本说明与日历跳转读屏播报统一使用「待确认」且无 AI 味词", () => {
    expect(LEDGER_EXPAND_PENDING_ANNOUNCEMENT).toBe("已展开核对队列，待确认账目未计入合计");
    expect(LEDGER_EMPTY_DESCRIPTION.includes("人类复核确认")).toBe(false);
    expect(LEDGER_EMPTY_DESCRIPTION.includes("确认后计入合计")).toBe(true);
  });

  test("有无账户图表都只在菜单触发器上保留一个工具入口", () => {
    for (const onCharts of [undefined, () => {}]) {
      const html = renderToStaticMarkup(<LedgerTools onCharts={onCharts} />);
      expect(html.includes('aria-label="流水工具"')).toBe(true);
      expect(html.includes('aria-haspopup="menu"')).toBe(true);
      expect(html.includes('aria-expanded="false"')).toBe(true);
      expect(html.match(/<button\b/g)?.length).toBe(1);
    }
  });
});
