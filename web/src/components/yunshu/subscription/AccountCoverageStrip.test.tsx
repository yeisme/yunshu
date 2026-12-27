import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@/lib/theme";
import type { AccountCoverage } from "@/lib/derive/subscription-deck";
import { resolveDecisionAccountCue } from "@/pages/Subs";
import { AccountCoverageStrip } from "./AccountCoverageStrip";

function render(state: AccountCoverage["state"], status: "ready" | "loading" | "error" = "ready", variable_count = 0) {
  const row: AccountCoverage = {
    account_id: "bank",
    account_name: "招行",
    currency: "CNY",
    due_minor: 300,
    balance_minor: 200,
    state,
    shortfall_date: state === "stale" || state === "short" ? "2026-12-10" : null,
    shortfall_minor: 100,
    stale_days: 9,
    variable_count,
    fx_dates: [],
  };
  return renderToStaticMarkup(
    <ThemeProvider>
      <AccountCoverageStrip coverage={{ rows: [row], unlinkedCount: 2, unlinkedByCurrency: {} }} status={status} />
    </ThemeProvider>,
  );
}
test("coverage distinguishes stale shortfall, insufficient data, variable dues and foreign exchange", () => {
  expect(render("stale").includes("余额估值过期 9 天 · 按上次估值：12月10日前缺 ¥1.00")).toBe(true);
  expect(render("covered").includes("足够覆盖")).toBe(true);
  expect(render("covered", "ready", 1).includes("足够覆盖")).toBe(false);
  expect(render("unknown_balance").includes("暂无关联资产估值")).toBe(true);
  expect(render("fx_missing").includes("外币缺汇率，未比较")).toBe(true);
  expect(render("short").includes("2 项订阅未关联扣款账户")).toBe(true);
  for (const status of ["error", "loading"] as const) {
    const html = render("covered", status);
    expect(html.includes(status === "error" ? "暂时读不到账户余额" : "正在读取扣款账户")).toBe(true);
    expect(html.includes("足够覆盖")).toBe(false);
  }
});

test("ART1-01 & ART1-12: decision rows distinguish bound vs historical account cues and keep RowPrint unwrapped", () => {
  expect(resolveDecisionAccountCue("招商银行信用卡", "支付宝")).toEqual({
    kind: "bound",
    label: "招商银行信用卡",
  });
  expect(resolveDecisionAccountCue(null, "支付宝")).toEqual({
    kind: "observed",
    label: "上次 · 支付宝",
  });
  expect(resolveDecisionAccountCue(undefined, "  ")).toEqual({
    kind: "none",
    label: "未关联扣款账户",
  });

  const subsSrc = readFileSync(
    fileURLToPath(new URL("../../../pages/Subs.tsx", import.meta.url)),
    "utf8",
  );
  // RowPrint must sit directly in the flex row, never collapsed inside a shrink-0 wrapper
  expect(/<span[^>]*shrink-0[^>]*>\s*<RowPrint/.test(subsSrc)).toBe(false);
  expect(subsSrc.includes("<RowPrint merchant={s.merchant_name} categoryId={s.category_id} />")).toBe(true);
  expect(subsSrc.includes('data-testid="subs-decisions-scroll-hint"')).toBe(true);
});
