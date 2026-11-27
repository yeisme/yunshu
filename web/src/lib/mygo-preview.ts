// 浏览器预览垫片：只在「不是 MyGo 窗口」时安装（bun run dev:web、截图）。
// 应用里每个调用都走 window.mygo → Go；这里回放的是同一批 Go 服务真实跑出的响应（go run . snapshot），
// 不是手写数据。界面会在顶栏标「浏览器预览」。
import { isMyGo } from "mygo-runtime";
import { Workspace } from "@/mygo";
import type {
  BalanceSheetScreen,
  CoordinateInput,
  CreateVentureInput,
  EntriesPage,
  GoalsScreen,
  LinkSubjectInput,
  ShockInput,
  TodayScreen,
  UpdateVentureInput,
  VentureLinkItem,
  VentureLinkRecord,
  VenturePnL,
  VentureRecord,
} from "@/mygo";
import { previewCoordinateEnvelope } from "./coordinate-preview";
import { previewShockEnvelope } from "./shock-preview";
import visualSnapshots from "./go-visual-v28.json";
import partialNoDataSnapshot from "./partial_no_data.json";
import syncConflictsPreview from "./sync-conflicts-preview.json";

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
  const params = new URLSearchParams(location.search);
  if (isMyGo()) {
    if (!params.has("dataset")) {
      // 先选真实账本再挂载页面。若真实库不可读，沿用 Go 返回的数据集及其警示。
      await Workspace.setDataset("real").catch(() => undefined);
    }
    return;
  }
  const snap = (await import("./go-snapshot.json")).default as unknown as Snapshot;
  type Dataset = "real" | "demo";
  const visualKey = params.get("visual");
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
  const ventureState: Record<Dataset, { records: VentureRecord[]; links: VentureLinkRecord[] }> = {
    real: { records: [], links: [] },
    demo: { records: [], links: [] },
  };
  let previewSeq = 100;

  const computePreviewVenturePnL = (
    v: VentureRecord,
    from: string,
    to: string,
    outputCount = 0,
  ): VenturePnL => {
    const entriesPage = snap[dataset]["Ledger.Entries"] as EntriesPage;
    const balance = dataset === "demo" ? snap["BalanceSheet.Snapshot"] as BalanceSheetScreen : null;
    const rows = entriesPage?.rows ?? [];
    const entryMap = new Map(rows.map((e) => [e.entry_id, e]));
    const assetMap = new Map((balance?.assets ?? []).map((a) => [a.asset_id, a]));
    const vLinks = ventureState[dataset].links.filter((l) => l.venture_id === v.venture_id);

    let revenueMinor = 0;
    let entryCostMinor = 0;
    let subscriptionCostMinor = 0;
    let assetAmortMinor = 0;
    const items: VentureLinkItem[] = [];

    for (const l of vLinks) {
      let label = l.subject_id;
      let sourceAmount = 0;
      let inRange = true;
      if (l.subject_kind === "entry") {
        const ent = entryMap.get(l.subject_id);
        if (ent) {
          label = ent.merchant_name ?? ent.entry_id;
          sourceAmount = ent.amount_minor;
          inRange = ent.business_date >= from && ent.business_date <= to;
        }
      } else if (l.subject_kind === "asset") {
        const ast = assetMap.get(l.subject_id);
        if (ast) {
          label = ast.name;
          sourceAmount = Math.round(ast.market_value_minor / 24);
        }
      } else if (l.subject_kind === "subscription") {
        const subEntry = rows.find(
          (e) => (e.merchant_name ?? "").toLowerCase().replace(/\s+/g, "-") === l.subject_id.toLowerCase(),
        );
        label = subEntry?.merchant_name ?? l.subject_id;
        sourceAmount = subEntry?.amount_minor ?? 2500;
      }
      if (!inRange) continue;
      const allocated = Math.round((sourceAmount * l.share_bp) / 10000);
      const contribution = l.role === "revenue" ? "revenue" : l.role === "both" ? "both" : "cost";
      if (contribution === "revenue" || contribution === "both") {
        revenueMinor += allocated;
      }
      if (contribution !== "revenue") {
        if (l.subject_kind === "subscription") subscriptionCostMinor += allocated;
        else if (l.subject_kind === "asset") assetAmortMinor += allocated;
        else entryCostMinor += allocated;
      }
      items.push({
        link_id: l.link_id,
        subject_kind: l.subject_kind,
        subject_id: l.subject_id,
        label,
        role: l.role,
        share_bp: l.share_bp,
        attribution: l.attribution,
        source_amount_minor: sourceAmount,
        allocated_minor: allocated,
        contribution,
        disclosure: `按 ${l.share_bp / 100}% 计入`,
        note: l.note,
      });
    }

    const costMinor = entryCostMinor + subscriptionCostMinor + assetAmortMinor;
    const netMinor = revenueMinor - costMinor;
    const paybackBp = costMinor > 0 ? Math.round((revenueMinor * 10000) / costMinor) : null;
    const validOut = outputCount > 0 ? outputCount : 0;

    return {
      venture_id: v.venture_id,
      venture_name: v.name,
      kind: v.kind,
      status: v.status,
      from,
      to,
      currency: "CNY",
      revenue_minor: revenueMinor,
      cost_minor: costMinor,
      entry_cost_minor: entryCostMinor,
      subscription_cost_minor: subscriptionCostMinor,
      asset_amort_minor: assetAmortMinor,
      net_minor: netMinor,
      payback_bp: paybackBp,
      revenue_target_minor: v.revenue_target_minor,
      target_progress_bp:
        v.revenue_target_minor && v.revenue_target_minor > 0
          ? Math.round((revenueMinor * 10000) / v.revenue_target_minor)
          : null,
      output_count: validOut,
      unit_cost_minor: validOut > 0 ? Math.round(costMinor / validOut) : null,
      unit_revenue_minor: validOut > 0 ? Math.round(revenueMinor / validOut) : null,
      links: items,
      assumptions: validOut > 0 ? [] : ["未记录产出数，无法计算单期成本"],
    };
  };

  const upsertPreviewLink = (input: LinkSubjectInput): VentureLinkRecord => {
    const previewLinks = ventureState[dataset].links;
    const bp = Math.round(input.share_bp);
    if (bp < 0 || bp > 10000) throw new Error(`share_bp ${bp} out of range [0, 10000]`);
    const usedElsewhere = previewLinks
      .filter(
        (l) =>
          l.subject_kind === input.subject_kind &&
          l.subject_id === input.subject_id &&
          l.venture_id !== input.venture_id,
      )
      .reduce((s, l) => s + l.share_bp, 0);
    if (usedElsewhere + bp > 10000) {
      throw new Error(`cross-venture share_bp sum ${usedElsewhere + bp} exceeds 10000`);
    }
    const existingIdx = previewLinks.findIndex(
      (l) =>
        l.venture_id === input.venture_id &&
        l.subject_kind === input.subject_kind &&
        l.subject_id === input.subject_id,
    );
    const existing = existingIdx >= 0 ? previewLinks[existingIdx] : undefined;
    const rec: VentureLinkRecord = {
      link_id: existing ? existing.link_id : `vln_prev_${++previewSeq}`,
      venture_id: input.venture_id,
      subject_kind: input.subject_kind,
      subject_id: input.subject_id,
      role: input.role,
      share_bp: bp,
      attribution: input.attribution || (bp === 10000 ? "direct" : "allocated"),
      note: input.note ?? null,
    };
    if (existingIdx >= 0) previewLinks[existingIdx] = rec;
    else previewLinks.unshift(rec);
    return rec;
  };

  const handlers: Record<string, (args: unknown[]) => Json> = {
    "Workspace.Info": () => visualInfo ?? snap[dataset]["Workspace.Info"],
    "Workspace.SetDataset": ([key]) => {
      if (key !== "real" && key !== "demo") throw new Error(`unknown dataset "${String(key)}"`);
      dataset = key;
      return snap[dataset]["Workspace.Info"];
    },
    // 同步：与 web/sync_bindings.go 同口径——演示数据集不参与同步（Status 未配置、Conflicts 为空）；
    // 真实数据集回放真实 Go 两设备往返跑出的 Status / Conflicts（见 sync-conflicts-preview.json 的 _comment）。
    "Sync.Status": () =>
      dataset === "demo"
        ? { configured: false, authenticated: false, e2e_unlocked: false, server_url: "", user_id: "", email: "", device_id: "", device_name: "", cursor_seq: 0, server_seq: 0, pending_changes: 0, conflict_count: 0, last_synced_at: null, token_custody: "keychain" }
        : syncConflictsPreview["Sync.Status"],
    "Sync.Conflicts": () => (dataset === "demo" ? [] : syncConflictsPreview["Sync.Conflicts"]),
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
    "Ventures.ListVentures": () => ventureState[dataset].records,
    "Ventures.CreateVenture": ([input]) => {
      const inp = input as CreateVentureInput;
      const now = new Date().toISOString();
      const rec: VentureRecord = {
        venture_id: `vn_prev_${++previewSeq}`,
        name: inp.name,
        kind: inp.kind,
        started_on: inp.started_on,
        ended_on: inp.ended_on ?? null,
        status: inp.status || "active",
        revenue_target_minor: inp.revenue_target_minor ?? null,
        notes: inp.notes ?? null,
        created_at: now,
      };
      ventureState[dataset].records.unshift(rec);
      return rec;
    },
    "Ventures.UpdateVenture": ([input]) => {
      const previewVentures = ventureState[dataset].records;
      const inp = input as UpdateVentureInput;
      const idx = previewVentures.findIndex((v) => v.venture_id === inp.venture_id);
      const cur = idx >= 0 ? previewVentures[idx] : undefined;
      if (!cur) throw new Error(`venture not found: ${inp.venture_id}`);
      const next: VentureRecord = {
        ...cur,
        name: inp.name,
        kind: inp.kind,
        started_on: inp.started_on,
        ended_on: inp.ended_on ?? null,
        status: inp.status,
        revenue_target_minor: inp.revenue_target_minor ?? null,
        notes: inp.notes ?? null,
      };
      previewVentures[idx] = next;
      return next;
    },
    "Ventures.ArchiveVenture": ([ventureId]) => {
      const previewVentures = ventureState[dataset].records;
      const id = String(ventureId);
      const idx = previewVentures.findIndex((v) => v.venture_id === id);
      const cur = idx >= 0 ? previewVentures[idx] : undefined;
      if (!cur) throw new Error(`venture not found: ${id}`);
      const next: VentureRecord = {
        ...cur,
        status: "ended",
        ended_on: cur.ended_on ?? "2026-11-30",
      };
      previewVentures[idx] = next;
      return next;
    },
    "Ventures.ListVentureLinks": ([ventureId]) =>
      ventureState[dataset].links.filter((l) => l.venture_id === String(ventureId)),
    "Ventures.LinkSubject": ([ventureId, subjectKind, subjectId, role, shareBp]) =>
      upsertPreviewLink({
        venture_id: String(ventureId),
        subject_kind: String(subjectKind),
        subject_id: String(subjectId),
        role: String(role),
        share_bp: Number(shareBp),
        attribution: Number(shareBp) === 10000 ? "direct" : "allocated",
        note: null,
      }),
    "Ventures.LinkSubjectDetail": ([input]) => upsertPreviewLink(input as LinkSubjectInput),
    "Ventures.UnlinkSubject": ([ventureId, subjectKind, subjectId]) => {
      const previewLinks = ventureState[dataset].links;
      const idx = previewLinks.findIndex(
        (l) =>
          l.venture_id === String(ventureId) &&
          l.subject_kind === String(subjectKind) &&
          l.subject_id === String(subjectId),
      );
      if (idx >= 0) previewLinks.splice(idx, 1);
      return null;
    },
    "Ventures.VenturePnLOf": ([ventureId, from, to]) => {
      const v = ventureState[dataset].records.find((x) => x.venture_id === String(ventureId));
      if (!v) throw new Error(`venture not found: ${String(ventureId)}`);
      return computePreviewVenturePnL(v, String(from), String(to), 0);
    },
    "Ventures.VenturePnLOfWithOutput": ([ventureId, from, to, outputCount]) => {
      const v = ventureState[dataset].records.find((x) => x.venture_id === String(ventureId));
      if (!v) throw new Error(`venture not found: ${String(ventureId)}`);
      return computePreviewVenturePnL(v, String(from), String(to), Number(outputCount) || 0);
    },
    "Ventures.VenturePnLAll": ([from, to]) => {
      const f = String(from ?? "2000-01-01");
      const t = String(to ?? "2026-11-30");
      const items = ventureState[dataset].records.map((v) => computePreviewVenturePnL(v, f, t, 0));
      const totalRev = items.reduce((s, i) => s + i.revenue_minor, 0);
      const totalCost = items.reduce((s, i) => s + i.cost_minor, 0);
      return {
        from: f,
        to: t,
        currency: "CNY",
        total_revenue_minor: totalRev,
        total_cost_minor: totalCost,
        total_net_minor: totalRev - totalCost,
        paid_back_count: items.filter((i) => i.payback_bp != null && i.payback_bp >= 10000).length,
        venture_count: items.length,
        items,
      };
    },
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
