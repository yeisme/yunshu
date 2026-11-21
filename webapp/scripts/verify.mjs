// pnpm verify —— 口径与字段名自检，不引新依赖：借 Vite 的 SSR 模块加载直接执行 src/lib 下的 TS。
//   1) mock 字段名 ⊆ spec/domain-model.md（账目还要求 §2.1 字段一个不少）
//   2) 今日页口径：两份数据集的关键数（与 web/ 里 Go 服务录下的响应逐字段一致过，这里固化成断言）
//   3) 目标规划：plan-v10-goals §11 验收向量（G4 每月需存 / G5 预计达成）与净值
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
const server = await createServer({ root, server: { middlewareMode: true }, appType: "custom", logLevel: "error" });
let pass = 0;
const fails = [];
const check = (name, ok, detail = "") => {
  if (ok) pass++;
  else fails.push(`${name}${detail ? ` — ${detail}` : ""}`);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? ` — ${detail}` : ""}`);
};

try {
  const { Ledger, Planner, BalanceSheet, Workspace } = await server.ssrLoadModule("/src/lib/api.ts");
  const { DATASETS } = await server.ssrLoadModule("/src/lib/mock.ts");

  // ---- 1) 字段名对齐 spec/domain-model.md ----
  const specPath = new URL("../../spec/domain-model.md", import.meta.url);
  if (!existsSync(specPath)) {
    console.log("SKIP  字段对照：找不到 ../spec/domain-model.md（webapp 单独拷出去时会这样）");
  } else {
    const spec = readFileSync(specPath, "utf8");
    const section = (from, to) => spec.slice(spec.indexOf(from), to ? spec.indexOf(to, spec.indexOf(from) + 1) : undefined);
    const tableFields = (text) => [...text.matchAll(/^\| ([a-z_0-9]+) \| [A-Z]+ \|/gm)].map((m) => m[1]);
    const common = tableFields(section("## 1. 公共约束", "## 2."));
    const ledger = tableFields(section("### 2.1 字段", "### 2.2"));
    const account = tableFields(section("## 3. 账户 account", "## 4."));
    const category = tableFields(section("## 4. 分类 category", "## 5."));
    const source = [...section("### source", "### lineage_record").matchAll(/([a-z_]+) (?:TEXT|TIMESTAMP|DATE|JSON|INTEGER|BOOLEAN)/g)].map((m) => m[1]);
    const subset = (name, objs, allowed) => {
      const extra = [...new Set(objs.flatMap((o) => Object.keys(o)))].filter((k) => !allowed.includes(k));
      check(`${name} 字段 ⊆ spec（${allowed.length} 个可用字段）`, extra.length === 0, `多出：${extra.join(", ")}`);
    };
    for (const d of Object.values(DATASETS)) {
      subset(`${d.key}.ledger_entry`, d.entries, [...ledger, ...common]);
      const missing = ledger.filter((f) => d.entries.some((e) => !(f in e)));
      check(`${d.key}.ledger_entry 含 §2.1 全部 ${ledger.length} 个字段`, missing.length === 0, `缺：${missing.join(", ")}`);
      subset(`${d.key}.account`, Object.values(d.accounts), [...account, ...common]);
      subset(`${d.key}.category`, d.categories, [...category, ...common]);
      subset(`${d.key}.source`, d.sources, [...source, ...common]);
      check(`${d.key} 金额全是非负整数分`, d.entries.every((e) => Number.isInteger(e.amount_minor) && e.amount_minor >= 0));
    }
  }

  // ---- 2) 今日页口径 ----
  let t = (await Ledger.today()).data;
  check("real 本月已确认 = 119750 分", t.mtd.total_minor === 119750, String(t.mtd.total_minor));
  check("real 上月无记录 → not_comparable 且不给百分比", t.comparison.state === "not_comparable" && t.comparison.ratio === null, t.comparison.state);
  check("real 待确认 1 笔 ¥21.50 不进合计", t.pending.count === 1 && t.pending.amount_minor === 2150);
  check("real 没有收入口径 → 占可支配 unavailable", t.budget.state === "unavailable" && t.budget.ratio === null);
  check("real 前 5 个月没有来源 → missing_coverage（null，不画成 0）", t.monthly_trend.slice(0, 5).every((m) => m.state === "missing_coverage" && m.total_minor === null));

  await Workspace.setDataset("demo");
  t = (await Ledger.today()).data;
  const demo = DATASETS.demo;
  const asOf = Date.parse(demo.as_of);
  const naive = demo.entries
    .filter((e) => e.status === "confirmed" && e.business_date >= "2026-11-01" && Date.parse(e.occurred_at) <= asOf)
    .reduce((s, e) => s + e.amount_minor, 0);
  check("demo 本月已确认 = 939076 分（= 朴素过滤重算）", t.mtd.total_minor === 939076 && naive === 939076, `${t.mtd.total_minor} / ${naive}`);
  check("demo 比上月同期 −10.41%（comparable）", t.comparison.state === "comparable" && t.comparison.ratio?.toFixed(4) === "-0.1041", String(t.comparison.ratio));
  check("demo 待确认 3 笔 ¥516.90", t.pending.count === 3 && t.pending.amount_minor === 51690);
  check("demo 来源覆盖 2/3 partial（微信只到 11-18）", t.source_coverage.state === "partial" && t.source_coverage.covered === 2 && t.source_coverage.required === 3);
  check("demo 11-22 起 9 天是 future", t.daily.filter((p) => p.state === "future").length === 9);
  check("demo 分类保留「未归类」虚拟行，占比合计 = 1", t.categories.some((c) => c.category_id === "uncategorized") && Math.abs(t.categories.reduce((s, c) => s + (c.share ?? 0), 0) - 1) < 1e-9);
  const excluded = demo.entries.filter((e) => e.status === "excluded" && e.business_date >= "2026-11-01");
  const withExcluded = naive + excluded.reduce((s, e) => s + e.amount_minor, 0);
  check("demo 本月 1 笔不计入（¥42.00）不进合计", excluded.length === 1 && excluded[0].amount_minor === 4200 && t.mtd.total_minor !== withExcluded, `${excluded.length} 笔`);
  const rows = (await Ledger.entries("", "", "all", 0)).rows;
  check("demo 账目行新的在前、晚于 as_of 的不出现", rows.every((r, i) => i === 0 || rows[i - 1].occurred_at >= r.occurred_at) && rows.every((r) => Date.parse(r.occurred_at) <= asOf), `${rows.length} 行`);

  // ---- 3) 目标规划验收向量 ----
  const v = async (goal, pace, want) => {
    const r = await Planner.simulate(goal, pace, 0);
    const ok = r.required_monthly_minor === want.req && r.projected_date === want.date && r.on_time === want.onTime && (want.late == null || r.late_months === want.late);
    check(`${goal} 每月需存 ${want.req} / 预计 ${want.date}${want.late != null ? ` / 晚 ${want.late} 月` : ""}`, ok, JSON.stringify(r));
  };
  await v("goal_trip", 200000, { req: 127000, date: "2027-01-10", onTime: true });
  await v("goal_house", 900000, { req: 1033200, date: "2030-03-10", onTime: false, late: 4.27 });
  await v("goal_car", 150000, { req: 371700, date: "2029-05-10", onTime: false, late: 17.54 });
  const never = await Planner.simulate("goal_trip", 0, 0);
  check("月存 0、无收益 → never（不编日期）", never.never === true && never.projected_date === null);
  let threw = false;
  await Planner.simulate("goal_trip", -1, 0).catch(() => (threw = true));
  check("负的月存被拒绝", threw);
  const bs = await BalanceSheet.snapshot();
  check("净值 = 46347635 分", bs.net_worth_series.at(-1).nw_minor === 46347635);
  check("未接入的负债余额是 null，不是 0", bs.liabilities.some((l) => l.balance_minor === null));
} finally {
  await server.close();
}
console.log(`\n${pass} passed, ${fails.length} failed`);
process.exit(fails.length ? 1 : 0);
