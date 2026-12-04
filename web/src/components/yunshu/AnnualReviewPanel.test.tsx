import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { call } from "mygo-runtime";
import { AnnualReview, Budgets, Ledger, Profiles, SyncHub, Workspace, type ProfileRecord } from "@/mygo";
import { installPreviewRuntime } from "@/lib/mygo-preview";
import { money } from "@/lib/format";
import { ThemeProvider } from "@/lib/theme";
import { AnnualReviewContent, AnnualReviewPanel, downloadAnnualReview, exportAnnualReviewPNG } from "./AnnualReviewPanel";

const globals = globalThis as Record<string, unknown>;
function restore(key: string, original: unknown) {
  if (original === undefined) delete globals[key];
  else globals[key] = original;
}
async function withPreview(run: () => Promise<void>) {
  const { mygo, location } = globals;
  delete globals.mygo;
  globals.location = { search: "" };
  try {
    await installPreviewRuntime();
    await run();
  } finally {
    restore("mygo", mygo);
    restore("location", location);
  }
}
async function rejected(call: Promise<unknown>, code: string) {
  const message = await call.then(() => "", (error: Error) => error.message);
  expect(message.includes(code)).toBe(true);
}

describe("v1 browser preview through the generated bindings", () => {
  test("profile edits preserve the active selection and each real ledger's data", () => withPreview(async () => {
    await Workspace.setDataset("real");
    const before = await Profiles.listProfiles();
    expect(before.profiles.map(p => p.name)).toEqual(["默认个人账本"]);
    const original = before.active_profile_id;
    const saved = await Budgets.upsertBudget({ scope: "overall", category_id: "", month: "default", currency: "CNY", rollover_mode: "none", limit_minor: 50000, warn_pct: 80 });
    const p = await Profiles.createProfile("  旅行  ", "compass");
    expect(p.name).toBe("旅行");
    expect((await Profiles.listProfiles()).active_profile_id).toBe(original);
    await rejected(Profiles.createProfile("旅行", ""), "YUNSHU_INVALID_ARGUMENT");
    expect((await Profiles.renameProfile(p.profile_id, "家庭", "house")).icon).toBe("house");
    expect((await Profiles.switchProfile(p.profile_id)).name).toBe("家庭");
    expect(await Budgets.listBudgets()).toEqual([]);
    expect((await Profiles.listProfiles()).active_profile_id).toBe(p.profile_id);
    await rejected(Profiles.archiveProfile(p.profile_id), "YUNSHU_FAILED_PRECONDITION");
    await rejected(Profiles.archiveProfile(original), "YUNSHU_FAILED_PRECONDITION");
    await Profiles.switchProfile(original);
    expect(await Budgets.listBudgets()).toEqual([saved]);
    const archived = await Profiles.archiveProfile(p.profile_id);
    expect(Boolean(archived.archived_at)).toBe(true);
    await rejected(Profiles.switchProfile(p.profile_id), "YUNSHU_NOT_FOUND");
    expect((await Profiles.listProfiles()).profiles[1]).toEqual(archived);
    const alias = await call<ProfileRecord>("Profiles.Create", "备用", "");
    await call("Profiles.Rename", alias.profile_id, "备用账本", "");
    await call("Profiles.Switch", alias.profile_id);
    expect(await call("Profiles.List")).toEqual(await Profiles.listProfiles());
    expect((await Profiles.listProfiles()).active_profile_id).toBe(alias.profile_id);
    await call("Profiles.Switch", original);
    expect((await call<ProfileRecord>("Profiles.Archive", alias.profile_id)).name).toBe("备用账本");
  }));

  test("recurring budgets, monthly overrides, disabling and re-enabling", () => withPreview(async () => {
    const month = "2024-02";
    const seed = await Budgets.budgetStatus(month);
    expect(seed.days_in_month).toBe(29);
    expect(seed.categories.map(b => b.category_id)).toEqual(["cat_food", "cat_shopping"]);
    expect([seed.overall!, ...seed.categories].every(b => b.spent_minor > 0 && b.usage_bp > 0)).toBe(true);
    const spent = seed.overall!.spent_minor;
    const req = { scope: "overall", category_id: "", month, currency: "CNY", rollover_mode: "none", limit_minor: spent, warn_pct: 0 };
    const monthly = await Budgets.upsertBudget(req);
    expect(monthly.warn_pct).toBe(80);
    expect((await Budgets.budgetStatus(month)).overall?.status).toBe("warning");
    expect((await Budgets.upsertBudget({ ...req, limit_minor: spent - 1 })).budget_id).toBe(monthly.budget_id);
    const exceeded = await Budgets.budgetStatus(month);
    expect(exceeded.overall?.status).toBe("exceeded");
    expect(exceeded.overall?.remaining_minor).toBe(-1);
    expect(exceeded.overall?.daily_remaining_minor).toBe(0);
    expect(exceeded.exceeded_count).toBe([exceeded.overall!, ...exceeded.categories].filter(b => b.status === "exceeded").length);
    await Budgets.disableBudget(monthly.budget_id);
    expect((await Budgets.budgetStatus(month)).overall).toBe(null);
    expect((await Budgets.budgetStatus("2024-03")).overall?.budget_id).toBe(seed.overall!.budget_id);
    expect((await Budgets.listBudgets()).find(b => b.budget_id === monthly.budget_id)?.enabled).toBe(false);
    expect((await Budgets.upsertBudget(req)).enabled).toBe(false);
    await Budgets.upsertBudget({ ...req, enabled: true });
    expect((await Budgets.budgetStatus(month)).overall?.budget_id).toBe(monthly.budget_id);
    await rejected(Budgets.upsertBudget({ ...req, limit_minor: 0 }), "YUNSHU_INVALID_ARGUMENT");
    await rejected(Budgets.budgetStatus("2026-13"), "YUNSHU_INVALID_ARGUMENT");
    await Workspace.setDataset("real");
    expect(await Budgets.listBudgets()).toEqual([]);
  }));

  test("all showcase years reconcile across months, budgets, rankings and Markdown", () => withPreview(async () => {
    const incomes = new Set<number>();
    for (const year of [2024, 2025, 2026]) {
      const r = await AnnualReview.build(year);
      incomes.add(r.total_income_minor);
      expect(r.year).toBe(year);
      expect(r.active_months).toBe(12);
      expect(r.monthly_series.map(m => m.month)).toEqual(Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`));
      expect(r.monthly_series.reduce((s, m) => s + m.income_minor, 0)).toBe(r.total_income_minor);
      expect(r.monthly_series.reduce((s, m) => s + m.expense_minor, 0)).toBe(r.total_expense_minor);
      expect(r.net_savings_minor).toBe(r.total_income_minor - r.total_expense_minor);
      expect(r.savings_rate_bp).toBe(Math.trunc(r.net_savings_minor * 10_000 / r.total_income_minor));
      for (const ranking of [r.top_categories, r.top_merchants]) {
        expect(ranking.length).toBe(10);
        expect(ranking.every((v, i) => i === 0 || ranking[i - 1]!.expense_minor >= v.expense_minor)).toBe(true);
      }
      expect(r.top_categories[0]!.share_bp).toBe(Math.trunc(r.top_categories[0]!.expense_minor * 10_000 / r.total_expense_minor));
      expect((await Budgets.budgetStatus(`${year}-03`)).overall?.spent_minor).toBe(r.monthly_series[2]!.expense_minor);
      expect(r.estimated_fx_count > 0 && r.net_worth_minor > 0 && r.ventures.total_revenue_minor > 0).toBe(true);
      expect(r.ventures.total_net_minor).toBe(r.ventures.total_revenue_minor - r.ventures.total_cost_minor);
      for (const text of [String(year), money(r.net_savings_minor), r.top_merchants[0]!.merchant, r.achieved_goals[0]!]) {
        expect(r.markdown.includes(text)).toBe(true);
      }
    }
    expect(incomes.size).toBe(3);
    await rejected(AnnualReview.build(0), "YUNSHU_INVALID_ARGUMENT");
  }));

  test("copying a month in preview leaves the budget list intact", () => withPreview(async () => {
    const before = await Budgets.listBudgets();
    const months = { from_month: "2026-10", to_month: "2026-11" };
    expect(await Budgets.copyMonthBudgets({ ...months, overwrite: true })).toEqual({
      ...months, copied_count: 0, skipped_count: 0, items: [],
    });
    expect(await Budgets.listBudgets()).toEqual(before);
  }));

  test("hub pairing round-trips and rejects invalid input through the preview bindings", () => withPreview(async () => {
    expect((await SyncHub.pairingURI()).running).toBe(false);
    await SyncHub.start("0.0.0.0:8787");
    const { running, uri, payload } = await SyncHub.pairingURI();
    expect(running).toBe(true);
    expect(payload).toEqual({ v: 1, hub_url: "http://127.0.0.1:8787", hub_name: "Yunshu LAN Hub" });
    expect(await SyncHub.parsePairingURI(uri)).toEqual(payload);
    expect(await SyncHub.testConnection(payload.hub_url)).toEqual({
      reachable: true, hub_url: payload.hub_url, version: "1.2.0", latency_ms: 4,
    });
    for (const raw of ["https://example.com", "yunshu-sync://v1?data=!", "yunshu-sync://v1?data=e30"]) {
      await rejected(SyncHub.parsePairingURI(raw), "配对串");
    }
  }));

  test("a real preview report includes only its year's confirmed income and net expenses", () => withPreview(async () => {
    await Workspace.setDataset("real");
    const entry = { occurred_at: "2025-02-02", category_id: "cat_food", merchant_name: "店铺", status: "confirmed" };
    for (const [direction, amount] of [["expense", 500], ["refund", 100], ["income", 2000], ["transfer", 300]] as const) {
      await Ledger.createEntry({ ...entry, idempotency_key: direction, direction, amount_minor: amount });
    }
    await Ledger.createEntry({ ...entry, idempotency_key: "pending", direction: "expense", status: "pending", amount_minor: 1000 });
    const r = await AnnualReview.build(2025);
    expect(r.active_months).toBe(1);
    expect(r.monthly_series[1]!.net_minor).toBe(1600);
    expect(r.top_merchants).toEqual([{ merchant: "店铺", expense_minor: 400, entry_count: 2 }]);
    expect(r.estimated_fx_count).toBe(0);
    expect((await AnnualReview.build(2024)).active_months).toBe(0);
  }));
});

describe("AnnualReviewPanel", () => {
  test("shows reimbursement and tax amounts at basis-point precision only when applicable", () => withPreview(async () => {
    const base = await AnnualReview.build(2026);
    const report = { ...base, reimbursed_minor: 12345, net_expense_after_reimb_minor: 765432,
      estimated_side_tax_minor: 6543, side_venture_tax_rate_bp: 1275 };
    const original = globals.window;
    globals.window = { matchMedia: () => ({ matches: false }) };
    try {
      const render = (r: typeof report) => renderToStaticMarkup(<ThemeProvider><AnnualReviewContent report={r} /></ThemeProvider>).replace(/<[^>]+>/g, "");
      const both = render(report);
      for (const text of ["报销冲减与副业税负测算", "已报销抵扣¥123.45", "净自费支出¥7,654.32", "副业预估税负¥65.43（税率 12.75%）"]) {
        expect(both.includes(text)).toBe(true);
      }
      const taxOnly = render({ ...report, reimbursed_minor: 0 });
      expect(taxOnly.includes("副业预估税负¥65.43")).toBe(true);
      const reimbursementOnly = render({ ...report, estimated_side_tax_minor: 0, ventures: { ...report.ventures, total_net_minor: 0 } });
      expect(reimbursementOnly.includes("净自费支出¥7,654.32")).toBe(true);
      expect(reimbursementOnly.includes("副业预估税负")).toBe(false);
      for (const r of [{ ...report, active_months: 0 }, { ...report, reimbursed_minor: 0, estimated_side_tax_minor: 0 }]) {
        const text = render(r);
        expect(text.includes("报销冲减与副业税负测算")).toBe(false);
        expect(text.includes("NaN")).toBe(false);
      }
    } finally {
      restore("window", original);
    }
  }));

  test("server renders the year selector, populated sections and export actions", () => withPreview(async () => {
    const shell = renderToStaticMarkup(<AnnualReviewPanel />);
    expect(shell.includes("年度财务年鉴")).toBe(true);
    for (const year of [2024, 2025, 2026]) expect(shell.includes(`value="${year}"`)).toBe(true);
    expect(shell.includes(`正在读取 ${new Date().getFullYear()} 年报`)).toBe(true);
    const report = await AnnualReview.build(2026);
    const original = globals.window;
    globals.window = { matchMedia: () => ({ matches: false }) };
    try {
      const body = renderToStaticMarkup(<ThemeProvider><AnnualReviewContent report={report} /></ThemeProvider>);
      expect(/<button\b[^>]*>(?:<svg\b[^]*?<\/svg>)?导出长图 PNG<\/button>/.test(body)).toBe(true);
      for (const text of ["全年总收入", "全年总支出", "全年净结余", "储蓄率", "年终净资产", "预设汇率", "月度收支趋势",
        "Top 10 消费分类占比", "Top 10 品牌商户排行", "全年事业收支", "年度已达成目标", "复制 Markdown 年报", "下载 .md 年报",
        money(report.net_savings_minor), report.top_merchants[0]!.merchant, report.achieved_goals[0]!]) expect(body.includes(text)).toBe(true);
    } finally {
      restore("window", original);
    }
  }));

  test("download clicks a local Markdown Blob, preserving the exact UTF-8 report", async () => {
    const original = globals.document;
    const report = { year: 2025, markdown: "# 2025 年度财务年鉴\n\n| 净结余 |\n| ---: |\n| ¥1.20 |\n" };
    let response: Promise<Response> | undefined;
    let attached = false;
    const link = { href: "", download: "", click() {
      expect(attached && this.href.startsWith("blob:")).toBe(true);
      response = fetch(this.href);
    }, remove() { attached = false; } };
    globals.document = { createElement: () => link, body: { appendChild: () => { attached = true; } } };
    try {
      downloadAnnualReview(report);
      expect(link.download).toBe("yunshu-annual-review-2025.md");
      expect(attached).toBe(false);
      const blob = await (await response)!.blob();
      expect(blob.type).toBe("text/markdown;charset=utf-8");
      expect(await blob.text()).toBe(report.markdown);
    } finally {
      restore("document", original);
    }
  });

  test("PNG export uses the selected year and theme and downloads the exact decoded bytes", () => withPreview(async () => {
    const originalDocument = globals.document;
    let theme = "light";
    let download: Promise<Response> | undefined;
    let attached = false;
    const link = { href: "", download: "", click() {
      expect(attached).toBe(true);
      download = fetch(this.href);
    }, remove() { attached = false; } };
    globals.document = {
      documentElement: { classList: { contains: (name: string) => name === theme } },
      createElement: () => link, body: { appendChild: () => { attached = true; } },
    };
    try {
      for (theme of ["light", "dark"]) {
        const res = await exportAnnualReviewPNG(2025);
        expect(link.download).toBe(`yunshu-annual-review-2025-${theme}.png`);
        expect(attached).toBe(false);
        const blob = await (await download)!.blob();
        expect(blob.type).toBe("image/png");
        const bytes = new Uint8Array(await blob.arrayBuffer());
        expect(bytes).toEqual(Uint8Array.from(atob(res.data_base64), c => c.charCodeAt(0)));
        expect(Array.from(bytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
        expect([res.width, res.height, res.byte_size]).toEqual([1080, 984, 68]);
        expect(res.warnings).toEqual(["预览模式示例图片"]);
      }
    } finally {
      restore("document", originalDocument);
    }
  }));

  test("invalid base64 and non-PNG responses fail before creating a download", async () => {
    const { document, mygo } = globals;
    let created = false;
    globals.document = {
      documentElement: { classList: { contains: () => false } },
      createElement: () => { created = true; },
    };
    try {
      for (const data_base64 of ["!", btoa("invalid image")]) {
        globals.mygo = { callWith: async () => ({ data_base64 }) };
        const failed = await exportAnnualReviewPNG(2026).then(() => false, () => true);
        expect(failed).toBe(true);
        expect(created).toBe(false);
      }
    } finally {
      restore("document", document);
      restore("mygo", mygo);
    }
  });

  test("panel, settings and stub use tokenized colors and approved loading and dialog styles", async () => {
    const bun = globals.Bun as { file(url: URL): { text(): Promise<string> } };
    for (const path of ["./AnnualReviewPanel.tsx", "../../pages/Settings.tsx", "../../lib/mygo-preview.ts"]) {
      const src = await bun.file(new URL(path, import.meta.url)).text();
      expect(/#[\da-f]{3,8}\b/i.test(src)).toBe(false);
      expect(/<DialogContent\b[^>]*sm:max-w-/.test(src)).toBe(false);
      for (const token of [["animate", "spin"].join("-"), ["Loader", "2"].join("")]) expect(src.includes(token)).toBe(false);
    }
  });
});
