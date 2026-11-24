// 浏览器预览垫片：只在「不是 MyGo 窗口」时安装（bun run dev:web、截图）。
// 应用里每个调用都走 window.mygo → Go；这里回放的是同一批 Go 服务真实跑出的响应（go run . snapshot），
// 不是手写数据。界面会在顶栏标「浏览器预览」。
import { isMyGo } from "mygo-runtime";
import type { BalanceSheetScreen, CoordinateInput, EntriesPage, GoalsScreen, ShockInput, TodayScreen } from "@/mygo";
import { previewCoordinateEnvelope } from "./coordinate-preview";
import { previewShockEnvelope } from "./shock-preview";
import visualSnapshots from "./go-visual-v28.json";
import partialNoDataSnapshot from "./partial_no_data.json";

type Json = unknown;
type LegacyToday = {
  meta: { request_id: string; as_of: string; timezone: string; data_scope: string; formula_id: string; formula_version: string; source_refs: string[]; warnings: string[]; coverage_state: string };
  data: Record<string, Json>;
};
interface Snapshot {
  real: Record<string, Json>;
  demo: Record<string, Json>;
  "Planner.Goals": Json;
  "BalanceSheet.Snapshot": Json;
  "Planner.Simulate": Record<string, Record<string, Json>>;
}

export const isPreview = () => (globalThis as { mygo?: { preview?: boolean } }).mygo?.preview === true;

export async function installPreviewRuntime(): Promise<void> {
  if (isMyGo()) return;
  const snap = (await import("./go-snapshot.json")).default as unknown as Snapshot;
  type Dataset = "real" | "demo";
  const visualKey = new URLSearchParams(location.search).get("visual");
  const visual = visualKey === "partial_no_data"
    ? partialNoDataSnapshot
    : visualKey && visualKey in visualSnapshots
      ? visualSnapshots[visualKey as keyof typeof visualSnapshots]
      : null;
  let dataset: Dataset = "demo";
  const visualInfo = visual ? { dataset: "visual", datasets: [{ key: "visual", label: visualKey === "empty" ? "空库" : visualKey === "partial" || visualKey === "partial_no_data" ? "有缺口" : visualKey === "error" ? "错误" : "有数据", description: "来自真实 Go envelope 的截图状态", entry_count: visual.data?.recent_entries?.length ?? 0 }], as_of: visual.as_of, timezone: visual.timezone, go_version: "go1.27.4", platform: "darwin/arm64" } : null;
  const todayEnvelope = (): Json => {
    if (visual) return visual;
    const legacy = snap[dataset]["Ledger.Today"] as LegacyToday;
    const data = { ...legacy.data };
    delete data.source_coverage;
    delete data.budget;
    const sourceCoverage = legacy.data.source_coverage as { sources?: Array<Record<string, Json>> } | undefined;
    const sources = sourceCoverage?.sources ?? [];
    const asOfDate = legacy.meta.as_of.slice(0, 10);
    const coverageEnds = sources.map((source) => String(source.coverage_end ?? "")).filter(Boolean).sort();
    const lastCoverageDate = coverageEnds.at(-1) ?? asOfDate;
    const nextDate = new Date(Date.parse(lastCoverageDate + "T00:00:00Z") + 86400000).toISOString().slice(0, 10);
    const missingRanges = lastCoverageDate < asOfDate ? [{ from: nextDate, to: asOfDate, reason: "source_lag" }] : [];
    const coverage = {
      covered_days: sources.length > 0 ? Number((legacy.data.daily as Array<{ state: string }> | undefined)?.filter((point) => point.state === "observed").length ?? 0) : 0,
      missing_ranges: missingRanges,
      sources: sources.map((source) => ({
        source_id: source.source_id,
        name: source.name,
        status: source.status,
        coverage_start: source.coverage_start,
        coverage_end: source.coverage_end,
        last_success_at: source.last_success_at,
      })),
    };
    return {
      request_id: legacy.meta.request_id,
      state: legacy.meta.coverage_state === "empty" ? "empty" : legacy.meta.coverage_state === "partial" ? "partial" : "complete",
      data,
      as_of: legacy.meta.as_of,
      timezone: legacy.meta.timezone,
      data_scope: legacy.meta.data_scope,
      coverage,
      formula: "agg-v1",
      refs: legacy.meta.source_refs,
      warnings: legacy.meta.warnings,
      error: null,
    };
  };
  const handlers: Record<string, (args: unknown[]) => Json> = {
    "Workspace.Info": () => visualInfo ?? snap[dataset]["Workspace.Info"],
    "Workspace.SetDataset": ([key]) => {
      if (key !== "real" && key !== "demo") throw new Error(`unknown dataset "${String(key)}"`);
      dataset = key;
      return snap[dataset]["Workspace.Info"];
    },
    "Ledger.Today": () => snap[dataset]["Ledger.Today"],
    "LedgerEnvelope.Today": todayEnvelope,
    "Ledger.Entries": () => snap[dataset]["Ledger.Entries"],
    "Planner.Goals": () => snap["Planner.Goals"],
    "BalanceSheet.Snapshot": () => snap["BalanceSheet.Snapshot"],
    "Planner.Simulate": ([goal, pace]) => {
      const grid = snap["Planner.Simulate"][String(goal)] ?? {};
      const keys = Object.keys(grid).map(Number).sort((a, b) => a - b);
      const want = Number(pace);
      const near = keys.reduce((best, k) => (Math.abs(k - want) < Math.abs(best - want) ? k : best), keys[0] ?? 0);
      return grid[String(near)];
    },
    "PlannerEnvelope.PreviewShockRunway": ([input]) =>
      previewShockEnvelope((input ?? { income_stop_months: 0, one_off_minor: 0, fixed_cost_pct: 0 }) as ShockInput, {
        dataset,
        balance: snap["BalanceSheet.Snapshot"] as unknown as BalanceSheetScreen,
        goals: snap["Planner.Goals"] as unknown as GoalsScreen,
        entries: snap.demo["Ledger.Entries"] as unknown as EntriesPage,
        today: snap.demo["Ledger.Today"] as unknown as TodayScreen,
      }),
    "Planner.PreviewShockRunway": ([input]) => {
      const env = previewShockEnvelope((input ?? { income_stop_months: 0, one_off_minor: 0, fixed_cost_pct: 0 }) as ShockInput, {
        dataset,
        balance: snap["BalanceSheet.Snapshot"] as unknown as BalanceSheetScreen,
        goals: snap["Planner.Goals"] as unknown as GoalsScreen,
        entries: snap.demo["Ledger.Entries"] as unknown as EntriesPage,
        today: snap.demo["Ledger.Today"] as unknown as TodayScreen,
      });
      if (env.error || !env.data) throw new Error(env.error?.message ?? "shock preview failed");
      return env.data;
    },
    "PlannerEnvelope.Coordinate": ([input]) =>
      previewCoordinateEnvelope(input as CoordinateInput, {
        goals: snap["Planner.Goals"] as unknown as GoalsScreen,
        balance: snap["BalanceSheet.Snapshot"] as unknown as BalanceSheetScreen,
      }),
    "Planner.Coordinate": ([input]) => {
      const env = previewCoordinateEnvelope(input as CoordinateInput, {
        goals: snap["Planner.Goals"] as unknown as GoalsScreen,
        balance: snap["BalanceSheet.Snapshot"] as unknown as BalanceSheetScreen,
      });
      if (env.error || !env.data) throw new Error(env.error?.message ?? "coordinate preview failed");
      return env.data;
    },
    "Ventures.ListVentures": () => [],
    "Ventures.VenturePnLAll": ([from, to]) => ({
      from: String(from ?? ""),
      to: String(to ?? ""),
      currency: "CNY",
      total_revenue_minor: 0,
      total_cost_minor: 0,
      total_net_minor: 0,
      paid_back_count: 0,
      venture_count: 0,
      items: [],
    }),
  };
  const callWith = (method: string, args: unknown[]) =>
    new Promise((resolve, reject) => {
      const h = handlers[method];
      if (!h) return reject(new Error(`preview: ${method} was not recorded`));
      setTimeout(() => {
        try {
          resolve(structuredClone(h(args)));
        } catch (e) {
          reject(e);
        }
      }, 80);
    });
  const noop = () => () => {};
  Object.assign(globalThis, {
    mygo: {
      preview: true,
      callWith,
      call: (method: string, ...args: unknown[]) => callWith(method, args),
      on: noop,
      once: noop,
      platform: "browser",
      locale: "zh-CN",
      dir: "ltr",
      windowActive: true,
    },
  });
}
