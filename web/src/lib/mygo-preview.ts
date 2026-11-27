// 浏览器预览垫片：只在「不是 MyGo 窗口」时安装（bun run dev:web、截图）。
// 应用里每个调用都走 window.mygo → Go；这里回放的是同一批 Go 服务真实跑出的响应（go run . snapshot），
// 不是手写数据。界面会在顶栏标「浏览器预览」。
import { isMyGo } from "mygo-runtime";
import { Workspace } from "@/mygo";
import type {
  AuditChainReport,
  AuditEntry,
  AuditListQuery,
  BalanceSheetScreen,
  ClientLogEvent,
  CoordinateInput,
  CreateVentureInput,
  CSVDetectionResult,
  DiagnosticsStatus,
  EntriesPage,
  GoalsScreen,
  ImportDraft,
  ImportPairSuggestion,
  LinkSubjectInput,
  LogEntry,
  LogFilter,
  MtdExpense,
  PendingQueue,
  PersonalBrief,
  ShockInput,
  TodayScreen,
  UpdateVentureInput,
  VentureLinkItem,
  VentureLinkRecord,
  VentureMonthlyOutput,
  VentureMonthlyPoint,
  VenturePnL,
  VentureRecord,
  WorkspaceInfo,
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
  const ventureState: Record<
    Dataset,
    { records: VentureRecord[]; links: VentureLinkRecord[]; outputs: Record<string, VentureMonthlyOutput[]> }
  > = {
    real: { records: [], links: [], outputs: {} },
    demo: { records: [], links: [], outputs: {} },
  };
  let previewSeq = 100;
  let previewLogLevel = "INFO";
  const previewLogs: LogEntry[] = [
    {
      ts: "2026-11-30T08:00:00+08:00",
      level: "INFO",
      component: "runtime",
      event: "preview_ready",
      msg: "浏览器预览运行时已挂载（回放 Go 快照）",
    },
  ];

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
    "Audit.ListEvents": ([query]) => {
      const q = (query ?? {}) as AuditListQuery;
      const entriesPage = snap[dataset]["Ledger.Entries"] as EntriesPage | undefined;
      const sampleRows = (entriesPage?.rows ?? []).slice(0, 12);
      const demoEvents: AuditEntry[] = sampleRows.map((r, idx) => ({
        audit_id: `aud_prev_${String(sampleRows.length - idx).padStart(4, "0")}`,
        trace_id: `trace_prev_${r.entry_id}`,
        actor_id: "local-user",
        actor_type: "user",
        entrypoint: idx % 4 === 1 ? "import" : "webview",
        action: r.status === "confirmed" ? "entry.confirm" : r.status === "excluded" ? "entry.void" : "entry.record",
        permission_used: r.status === "confirmed" ? "C" : "D",
        resource_refs: [r.entry_id],
        evidence_refs: r.source_ref_count > 0 ? [`src_${r.entry_id.slice(-6)}`] : [],
        expected_revision: Math.max(1, r.revision),
        before_hash: `sha256:prev_${r.entry_id.slice(-8)}`,
        after_hash: `sha256:next_${r.entry_id.slice(-8)}`,
        prev_event_hash: idx === sampleRows.length - 1 ? "" : `sha256:chain_${idx + 1}`,
        event_hash: `sha256:chain_${idx}`,
        occurred_at: r.occurred_at,
      }));
      const ep = (q.entrypoint ?? "").trim().toLowerCase();
      const ap = (q.action_prefix ?? "").trim().toLowerCase();
      const kw = (q.keyword ?? "").trim().toLowerCase();
      const filtered = demoEvents.filter((ev) => {
        if (ep && ep !== "all" && ev.entrypoint.toLowerCase() !== ep) return false;
        if (ap && ap !== "all" && !ev.action.toLowerCase().startsWith(ap)) return false;
        if (kw && !`${ev.audit_id} ${ev.trace_id} ${ev.action} ${ev.resource_refs.join(" ")}`.toLowerCase().includes(kw)) return false;
        return true;
      });
      const limit = q.limit && q.limit > 0 ? q.limit : 50;
      return { items: filtered.slice(0, limit), total: filtered.length };
    },
    "Audit.VerifyChain": () => {
      const entriesPage = snap[dataset]["Ledger.Entries"] as EntriesPage | undefined;
      const count = Math.min(12, entriesPage?.rows?.length ?? 0);
      const report: AuditChainReport = {
        valid: true,
        count,
        head_hash: count > 0 ? "sha256:chain_0" : "",
      };
      return report;
    },
    "Diagnostics.GetStatus": () => {
      const st: DiagnosticsStatus = {
        level: previewLogLevel,
        log_file_path: "浏览器预览 · 未挂载本地文件系统",
        log_file_size: 0,
        ring_count: previewLogs.length,
        platform: "browser/preview",
        go_version: "preview",
      };
      return st;
    },
    "Diagnostics.SetLogLevel": ([lvl]) => {
      const normalized = String(lvl ?? "INFO").toUpperCase();
      if (["DEBUG", "INFO", "WARN", "ERROR"].includes(normalized)) {
        previewLogLevel = normalized;
      }
      return handlers["Diagnostics.GetStatus"]!([]);
    },
    "Diagnostics.ListLogs": ([filter]) => {
      const f = (filter ?? {}) as LogFilter;
      const lvl = (f.level ?? "").toUpperCase();
      const comp = (f.component ?? "").toLowerCase();
      const kw = (f.keyword ?? "").toLowerCase();
      const matched = previewLogs.filter((it) => {
        if (lvl && lvl !== "ALL" && it.level !== lvl) return false;
        if (comp && comp !== "all" && it.component.toLowerCase() !== comp) return false;
        if (kw && !`${it.msg} ${it.event} ${it.component} ${it.error_code ?? ""}`.toLowerCase().includes(kw)) return false;
        return true;
      });
      const limit = f.limit && f.limit > 0 ? f.limit : 200;
      return { items: matched.slice(0, limit), total: matched.length };
    },
    "Diagnostics.LogClientEvent": ([evt]) => {
      const e = (evt ?? {}) as ClientLogEvent;
      previewLogs.unshift({
        ts: new Date().toISOString(),
        level: (e.level || "ERROR").toUpperCase(),
        component: e.component || "ui",
        event: e.event || "client_event",
        msg: e.msg || "",
        error_code: e.error_code,
        attrs: e.attrs,
      });
      if (previewLogs.length > 200) previewLogs.length = 200;
      return null;
    },
    "Diagnostics.ExportBundle": () => ({
      exported_at: new Date().toISOString(),
      dataset,
      status: handlers["Diagnostics.GetStatus"]!([]),
      audit_chain: handlers["Audit.VerifyChain"]!([]),
      entry_count: (snap[dataset]["Ledger.Entries"] as EntriesPage | undefined)?.rows?.length ?? 0,
      logs: previewLogs.slice(0, 50),
    }),
    "Workspace.PersonalBrief": () => {
      const wsInfo = (visualInfo ?? snap[dataset]["Workspace.Info"]) as WorkspaceInfo;
      const todayEnv = todayEnvelope() as { warnings?: string[]; refs?: string[] };
      const todayScreen = snap[dataset]["Ledger.Today"] as TodayScreen;
      const legacy = snap[dataset]["Ledger.Today"] as LegacyToday;
      const mtd = legacy.data.mtd as MtdExpense;
      const pending = legacy.data.pending as PendingQueue | undefined;
      const pendingCount = pending?.count ?? 0;
      const warnings = visual ? [] : [...(todayEnv.warnings ?? [])];
      const topAttention: string[] = [];
      if (!visual) {
        if (pendingCount > 0) {
          topAttention.push(`${pendingCount} 笔待确认账目等待核对（不计入统计）`);
        }
        const staleCount = ((snap["BalanceSheet.Snapshot"] as BalanceSheetScreen | undefined)?.assets ?? [])
          .filter((a) => a.valuation_status === "stale").length;
        if (staleCount > 0 && dataset === "demo") {
          topAttention.push(`${staleCount} 项资产估值已过期，建议盘点更新`);
        }
      }
      const brief: PersonalBrief = {
        workspace: wsInfo,
        today: todayScreen,
        confirmed_spend: mtd,
        pending_count: pendingCount,
        top_attention: topAttention,
        warnings,
        refs: [...(todayEnv.refs ?? [])],
        formula: "agg-v1",
        data_scope: wsInfo.dataset,
      };
      return brief;
    },
    "Importer.DetectCSV": ([rawContent]) => {
      const text = String(rawContent ?? "").replace(/^\uFEFF/, "");
      const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
      const emptyMap = {
        date: "",
        amount: "",
        merchant: "",
        note: "",
        currency: "",
        direction: "",
        status: "",
        account: "",
        external_ref: "",
      };
      let headerIdx = -1;
      let template = "generic";
      let label = "通用 CSV 账单";
      let confidence = 0.4;
      for (let i = 0; i < Math.min(lines.length, 30); i++) {
        const line = (lines[i] ?? "").trim();
        if (!line) continue;
        if (line.includes("交易时间") && line.includes("交易对方") && line.includes("金额")) {
          headerIdx = i;
          template = "wechat";
          label = "微信支付账单";
          confidence = 0.96;
          break;
        }
        if (line.includes("交易时间") && (line.includes("商品说明") || line.includes("商家订单号"))) {
          headerIdx = i;
          template = "alipay";
          label = "支付宝账单";
          confidence = 0.95;
          break;
        }
        if (line.includes("记账日期") && line.includes("交易摘要")) {
          headerIdx = i;
          template = "cmb";
          label = "招商银行账单";
          confidence = 0.93;
          break;
        }
      }
      if (headerIdx < 0) {
        headerIdx = lines.findIndex((l) => l.trim().includes(","));
        if (headerIdx < 0) headerIdx = 0;
      }
      const headerLine = lines[headerIdx] ?? "";
      const cols = headerLine.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
      const pick = (...aliases: string[]) => cols.find((c) => aliases.some((a) => c.includes(a))) ?? "";
      const suggested_mapping = {
        ...emptyMap,
        date: pick("交易时间", "记账日期", "交易日期", "日期", "date"),
        amount: pick("金额(元)", "金额（元）", "交易金额", "支出", "金额", "amount"),
        merchant: pick("交易对方", "商品说明", "交易摘要", "商户名称", "商户", "merchant"),
        direction: pick("收/支", "收支", "交易类型", "direction"),
        note: pick("商品", "交易摘要", "备注", "note"),
        account: pick("支付方式", "收/付款方式", "账户", "account"),
        status: pick("当前状态", "交易状态", "状态", "status"),
        external_ref: pick("交易单号", "交易号", "商户单号", "商家订单号", "流水号", "external_ref"),
        currency: pick("币种", "currency"),
      };
      const cleaned_csv = lines.slice(headerIdx).join("\n");
      const res: CSVDetectionResult = {
        template,
        label,
        confidence,
        header_row_index: headerIdx,
        skipped_lines: headerIdx,
        suggested_mapping,
        cleaned_csv,
      };
      return res;
    },
    "Importer.SuggestPairs": ([rawDrafts]) => {
      const drafts = Array.isArray(rawDrafts) ? (rawDrafts as ImportDraft[]) : [];
      const suggestions: ImportPairSuggestion[] = [];
      const used = new Set<number>();
      for (let i = 0; i < drafts.length; i++) {
        if (used.has(i)) continue;
        const a = drafts[i]!;
        for (let j = i + 1; j < drafts.length; j++) {
          if (used.has(j)) continue;
          const b = drafts[j]!;
          if (a.entry.amount_minor !== b.entry.amount_minor || a.entry.amount_minor <= 0) continue;
          const da = Date.parse(a.entry.business_date + "T00:00:00Z");
          const db = Date.parse(b.entry.business_date + "T00:00:00Z");
          if (Number.isFinite(da) && Number.isFinite(db) && Math.abs(da - db) > 2 * 86400000) continue;
          const dirA = a.entry.direction;
          const dirB = b.entry.direction;
          const isRefundPair =
            ((dirA === "expense" && (dirB === "refund" || dirB === "income")) ||
              (dirB === "expense" && (dirA === "refund" || dirA === "income"))) &&
            Boolean(a.entry.merchant_name) &&
            a.entry.merchant_name === b.entry.merchant_name;
          const isTransferPair =
            (dirA === "transfer" && dirB === "transfer") ||
            (dirA === "expense" && dirB === "income") ||
            (dirA === "income" && dirB === "expense");
          if (!isRefundPair && !isTransferPair) continue;
          used.add(i);
          used.add(j);
          suggestions.push({
            kind: isRefundPair ? "refund_pair" : "internal_transfer",
            first_row: a.row,
            second_row: b.row,
            amount_minor: a.entry.amount_minor,
            merchant: a.entry.merchant_name ?? b.entry.merchant_name ?? "未知商户",
            reason: isRefundPair
              ? `同商户同金额支出与退款（第 ${a.row} 行 ↔ 第 ${b.row} 行），建议核对后抵消`
              : `两天内等额双向流水（第 ${a.row} 行 ↔ 第 ${b.row} 行），疑似账户间内部转账`,
          });
          break;
        }
      }
      return suggestions;
    },
    "BalanceSheet.RecordValuation": ([assetId, marketValueMinor, valuationAt, source]) => {
      const bs = snap["BalanceSheet.Snapshot"] as BalanceSheetScreen;
      const targetId = String(assetId);
      const nextVal = Math.max(0, Math.round(Number(marketValueMinor) || 0));
      const nextDate = String(valuationAt || new Date().toISOString().slice(0, 10));
      const nextSource = String(source || "manual_checkin");
      let updatedAsset = bs.assets[0];
      bs.assets = bs.assets.map((a) => {
        if (a.asset_id !== targetId) return a;
        updatedAsset = {
          ...a,
          market_value_minor: nextVal,
          valuation_at: nextDate,
          valuation_source: nextSource,
          valuation_status: "fresh",
          stale_days: 0,
        };
        return updatedAsset;
      });
      return updatedAsset;
    },
    "Ventures.ListMonthlyOutputs": ([ventureId]) => {
      return ventureState[dataset].outputs[String(ventureId)] ?? [];
    },
    "Ventures.SetMonthlyOutput": ([ventureId, month, outputCount, unitLabel, note]) => {
      const vid = String(ventureId);
      const m = String(month);
      const list = [...(ventureState[dataset].outputs[vid] ?? [])];
      const rec: VentureMonthlyOutput = {
        venture_id: vid,
        month: m,
        output_count: Math.max(0, Math.floor(Number(outputCount) || 0)),
        unit_label: String(unitLabel || "期"),
        note: note ? String(note) : null,
        updated_at: new Date().toISOString(),
      };
      const idx = list.findIndex((item) => item.month === m);
      if (idx >= 0) list[idx] = rec;
      else list.push(rec);
      list.sort((a, b) => a.month.localeCompare(b.month));
      ventureState[dataset].outputs[vid] = list;
      return rec;
    },
    "Ventures.VentureMonthlyPnL": ([ventureId, monthsRaw, anchorMonthRaw]) => {
      const vid = String(ventureId);
      const v = ventureState[dataset].records.find((x) => x.venture_id === vid);
      if (!v) return [];
      const count = Math.max(1, Math.min(24, Number(monthsRaw) || 6));
      const anchor = String(anchorMonthRaw || "2026-11");
      const [ay, am] = anchor.split("-").map(Number);
      const outputs = ventureState[dataset].outputs[vid] ?? [];
      const outputByMonth = new Map(outputs.map((o) => [o.month, o]));
      let cumNet = 0;
      const series: VentureMonthlyPoint[] = [];
      for (let i = count - 1; i >= 0; i--) {
        const dt = new Date(Date.UTC(ay || 2026, (am || 11) - 1 - i, 1));
        const m = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
        const lastDay = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
        const from = `${m}-01`;
        const to = `${m}-${String(lastDay).padStart(2, "0")}`;
        const outRec = outputByMonth.get(m);
        const outCount = outRec?.output_count ?? 0;
        const p = computePreviewVenturePnL(v, from, to, outCount);
        cumNet += p.net_minor;
        series.push({
          month: m,
          revenue_minor: p.revenue_minor,
          cost_minor: p.cost_minor,
          net_minor: p.net_minor,
          cumulative_net_minor: cumNet,
          output_count: outCount,
          unit_label: outRec?.unit_label ?? "期",
          cost_per_output_minor: p.unit_cost_minor ?? null,
        });
      }
      return series;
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
