import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { summarizeCoverage } from "@/lib/coverage-summary";
import { readSettingsLocation } from "@/lib/settings-navigation";
import type { AssetValuation, CoverageSource } from "@/mygo";
import { sourceSettingsHref, todayAlertKeys, TodayAlerts } from "./TodayAlerts";

const asset: AssetValuation = {
  asset_id: "one", name: "住房公积金", asset_class: "locked", liquidity: "locked",
  market_value_minor: 8800000, cost_minor: null, valuation_source: "manual",
  valuation_status: "stale", valuation_at: "2026-09-30", stale_days: 61, stale_after_days: 30,
  goal_id: null, auto_inflow_minor: null,
};
const source: CoverageSource = {
  source_id: "wechat", name: "微信账单（最近同步不完整）", status: "stale",
  coverage_start: "2026-11-01", coverage_end: "2026-11-25", last_success_at: null,
};
function summary(sources = [source], gap = false) {
  return summarizeCoverage({
    asOf: "2026-11-30",
    coverage: { sources, covered_days: gap ? 29 : 30,
      missing_ranges: gap ? [{ from: "2026-11-30", to: "2026-11-30", reason: "unavailable" }] : [] },
    daily: [{ business_date: "2026-11-30", state: gap ? "unavailable" : "observed" }],
  });
}

describe("总览异常提醒", () => {
  test("两种异常各有动作与关闭按钮，来源带截止日并直达设置里的来源分区", () => {
    const html = renderToStaticMarkup(
      <TodayAlerts scope="one" summary={summary()} stale={[asset]} onUpdated={() => {}} />,
    );
    expect(html.includes("更新估值")).toBe(true);
    expect(html.includes("查看来源")).toBe(true);
    expect(html.includes("today-valuation-alert-dismiss")).toBe(true);
    expect(html.includes("today-sync-alert-dismiss")).toBe(true);
    expect(html.includes(">微信账单</span>")).toBe(true);
    expect(html.includes("截至 11-25")).toBe(true);
    expect(html.includes("settings-sources")).toBe(true);
    expect(readSettingsLocation(sourceSettingsHref)).toEqual({ category: "accounts", anchor: "settings-sources" });
    expect(html.includes("待核对")).toBe(false);
  });

  test("同一天关闭只关联原异常，换资产、重估或来源推进会触发对应的新提醒", () => {
    const original = todayAlertKeys("one", summary(), [asset]);
    const revalued = todayAlertKeys("one", summary(), [{ ...asset, valuation_at: "2026-10-01" }]);
    expect(revalued.sync).toBe(original.sync);
    expect(revalued.valuation === original.valuation).toBe(false);
    expect(todayAlertKeys("one", summary(), [{ ...asset, asset_id: "other" }]).valuation === original.valuation).toBe(false);
    const synced = todayAlertKeys("one", summary([{ ...source, coverage_end: "2026-11-26" }]), [asset]);
    expect(synced.valuation).toBe(original.valuation);
    expect(synced.sync === original.sync).toBe(false);
    expect(todayAlertKeys("one", summary([{ ...source, source_id: "other" }]), [asset]).sync === original.sync).toBe(false);
    expect(todayAlertKeys("one", summary([source], true), [asset]).sync === original.sync).toBe(false);
  });

  test("顺序变化不重报，跨日或切换账本不复用关闭状态", () => {
    const assets = [asset, { ...asset, asset_id: "two" }];
    const coverage = summary([source, { ...source, source_id: "other" }]);
    const keys = todayAlertKeys("one", coverage, assets);
    expect(todayAlertKeys("one", { ...coverage, lagging: [...coverage.lagging].reverse() }, [...assets].reverse())).toEqual(keys);
    for (const changed of [todayAlertKeys("two", coverage, assets),
      todayAlertKeys("one", { ...coverage, asOfDate: "2026-12-01" }, assets)]) {
      expect(changed.valuation === keys.valuation).toBe(false);
      expect(changed.sync === keys.sync).toBe(false);
    }
  });

  test("手工账本空白日不报同步故障，外部来源有缺口可单独处理", () => {
    const manual = { ...source, source_id: "src_manual_one" };
    const feed = { ...source, coverage_end: "2026-11-30" };
    const render = (item: CoverageSource) => renderToStaticMarkup(
      <TodayAlerts scope="one" summary={summary([item], true)} stale={[]} onUpdated={() => {}} />,
    );
    expect(render(manual)).toBe("");
    expect(render(feed).includes("更新估值")).toBe(false);
    expect(render(feed).includes("11-30 未覆盖")).toBe(true);
    expect(render(feed).includes("查看来源")).toBe(true);
    const other = { ...feed, source_id: "new", name: "微信账单（出行卡）" };
    const key = (item: CoverageSource) => todayAlertKeys("one", summary([item], true), []).sync;
    expect(key(feed) === key(other)).toBe(false);
    expect(render({ ...other, coverage_end: "2026-11-28" }).includes(">微信账单（出行卡）</span>")).toBe(true);
  });
});
