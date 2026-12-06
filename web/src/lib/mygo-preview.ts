// 浏览器预览垫片：只在「不是 MyGo 窗口」时安装（bun run dev:web、截图）。
// 回放 Go 快照，并在当前浏览器会话内模拟账本写入与年报。界面在顶栏标「浏览器预览」。
import { isMyGo } from "mygo-runtime";
import { createPreviewV2Handlers } from "@/lib/mygo-preview-v2";
import { Workspace } from "@/mygo";
import type {
  AnnualCategoryRank,
  AnnualMerchantRank,
  AnnualReviewPNGExport,
  AnnualReviewReport,
  BudgetItem,
  BudgetProgress,
  BudgetStatusReport,
  BudgetUpsertRequest,
  CopyMonthBudgetsRequest,
  CopyMonthBudgetsResult,
  ProfileRecord,
  ProfilesState,
  AgentAccessPolicy,
  AgentKeySummary,
  AssetCreateRequest,
  AssetUpdateRequest,
  AssetValuation,
  AssetWriteResult,
  AuditChainReport,
  AuditEntry,
  AuditListQuery,
  AttachRequest,
  AttachmentDataURL,
  AttachmentItem,
  BalanceSheetScreen,
  CacheIconURLRequest,
  CacheIconURLResult,
  CreateAgentKeyRequest,
  CurrencyExposureItem,
  EntityAppearance,
  EntityAppearanceUpsertRequest,
  InitializeAgentVaultRequest,
  IssuedKeyResult,
  RevokeAgentKeyRequest,
  RotateAgentKeyRequest,
  SetAgentKeyEnabledRequest,
  UpdateAgentPolicyRequest,
  VaultStatus,
  Liability,
  LiabilityCreateRequest,
  LiabilityUpdateRequest,
  LiabilityWriteResult,
  ValuationCheckinRequest,
  ValuationCheckinResult,
  ValuationHistoryItem,
  ClassificationRuleApplyRequest,
  ClassificationRuleApplyResult,
  ClassificationRuleConflictPeer,
  ClassificationRulePreviewRequest,
  ClassificationRulePreviewResult,
  ClassificationRulePreviewSample,
  ClassificationRuleSnapshot,
  ClassificationRuleWriteRequest,
  ClassificationRuleWriteResult,
  ClientLogEvent,
  CashflowDay,
  CashflowEvent,
  ConflictFieldChoice,
  ConflictRecord,
  CoordinateInput,
  CreateVentureInput,
  DiagnosticsStatus,
  EntityMemo,
  EntityMemoUpsertRequest,
  EntriesPage,
  EntryRow,
  LedgerPageQuery,
  EntrySettlement,
  EntrySettlementInput,
  EntrySettlementWriteRequest,
  EntrySettlementWriteResult,
  EntrySnapshot,
  EnvelopeCashflowResult,
  EnvelopeFXConversionReport,
  EnvelopeReimbursementBasisResult,
  FXConversionItem,
  FXConversionReport,
  FXDateRateResult,
  FXDefaultRate,
  FXDefaultRateUpsertRequest,
  FXRateSnapshot,
  FXSnapshotWriteRequest,
  FXSnapshotWriteResult,
  Goal,
  GoalSnapshot,
  GoalsScreen,
  HubDevice,
  HubHealthProbe,
  HubSession,
  HubStatus,
  ImportDraft,
  ImportPairSuggestion,
  LinkSubjectInput,
  ListClassificationRulesQuery,
  ListGoalsPayload,
  ListGoalsQuery,
  ListPlanningTasksQuery,
  ListReimbursementClaimsPayload,
  ListReimbursementClaimsQuery,
  LogEntry,
  LogFilter,
  MtdExpense,
  OverrideConflictResult,
  PendingQueue,
  PairingInfo,
  PairingPayload,
  PairingQRCode,
  PairingCodeSession,
  PendingConfirmationItem,
  PendingPairingRequest,
  PersonalBrief,
  PlanningSubtask,
  PlanningSubtaskCreateRequest,
  PlanningTask,
  PlanningTaskCreateRequest,
  PlanningTaskUpdateRequest,
  ProxyConfigView,
  ProxyProfileView,
  ProxyTestResult,
  ProxyType,
  QuickCaptureDraft,
  ReceiptOCRResult,
  ReimbursementBasisQuery,
  ReimbursementClaimCreateRequest,
  ReimbursementClaimSnapshot,
  ReimbursementItemAddRequest,
  ReimbursementItemRemoveRequest,
  ReimbursementSettlementRequest,
  ReimbursementTransitionRequest,
  ReimbursementWriteResult,
  RelayRequest,
  RelayResponse,
  RenderChartExport,
  RealtimeStatus,
  SaveProxyProfileRequest,
  ScanLANRequest,
  ScanLANResult,
  ShockInput,
  StoreArchiveListItem,
  StoreArchiveRestoreResult,
  StoreArchiveResult,
  StoreArchiveVerifyResult,
  StoreBackupRecord,
  StoreRestoreResult,
  StoreVerifyResult,
  TestProxyRequest,
  TodayScreen,
  UpdateProxySettingsRequest,
  UpdateVentureInput,
  ViewSpec,
  VentureLifetimeSummary,
  VentureLinkItem,
  VentureLinkRecord,
  VentureMonthSlice,
  VentureMonthlyOutput,
  VentureMonthlyPoint,
  VenturePnL,
  VenturePortfolioAnalytics,
  VenturePortfolioMonth,
  VentureRecord,
  WorkspaceInfo,
  WriteRequest,
  WriteResult,
} from "@/mygo";
import { previewCoordinateEnvelope } from "./coordinate-preview";
import { money, percent } from "./format";
import { getManagedCategoryById } from "./categories";
import { deriveDemoVenturePortfolioAnalytics } from "./ventures";
import { previewShockEnvelope } from "./shock-preview";
import { computeEffectiveRational, convertMinorBigInt, isValidFxCurrency } from "./fx";
import { detectCsvTemplateLocal, sessionImportedRows } from "./import-preview";
import { applyCategoryProjections } from "./categories";
import { mergeSessionEntryRows, resolveAccountIdFromName } from "@/components/yunshu/entry/entry-service";
import { previewAccountId } from "@/components/yunshu/account/account-service";
import { filterPreviewLedger, previewEntriesPage, previewEntriesSummary } from "./preview-ledger-page";
import { CONFLICT_ACK_STORAGE_KEY, parseConflictAcks } from "@/components/yunshu/sync/conflict-store";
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

type Dataset = "real" | "demo";
type PreviewHandlers = Record<string, (args: unknown[]) => Json>;

const validBudgetMonth = (month: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
const basisPoints = (part: number, total: number) => total > 0 ? Math.trunc(part * 10_000 / total) : 0;
const pairingPrefix = "yunshu-sync://v1?data=";

function buildPreviewPairingQRMatrix(uri: string): boolean[][] {
  const size = 21;
  const modules = Array.from({ length: size }, () => Array.from({ length: size }, () => false));
  const drawFinder = (top: number, left: number) => {
    for (let dr = 0; dr < 7; dr++) {
      for (let dc = 0; dc < 7; dc++) {
        const dark =
          dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
        modules[top + dr]![left + dc] = dark;
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);
  for (let i = 8; i <= size - 9; i++) {
    modules[6]![i] = i % 2 === 0;
    modules[i]![6] = i % 2 === 0;
  }
  modules[size - 8]![8] = true;
  let hash = 2166136261;
  for (let i = 0; i < uri.length; i++) {
    hash ^= uri.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const inFinder =
        (r < 8 && c < 8) || (r < 8 && c >= size - 8) || (r >= size - 8 && c < 8) || r === 6 || c === 6;
      if (inFinder) continue;
      hash = (Math.imul(hash, 1664525) + 1013904223) >>> 0;
      modules[r]![c] = ((hash >>> 31) & 1) === 1;
    }
  }
  return modules;
}

function parsePreviewPairingURI(raw: string): PairingPayload {
  const uri = raw.trim();
  if (!uri.startsWith(pairingPrefix)) throw new Error("配对串须以 yunshu-sync://v1?data= 开头");
  const data = uri.slice(pairingPrefix.length);
  try {
    if (!/^[\w-]+$/.test(data)) throw new Error();
    const binary = atob(data.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (payload?.v !== 1 || typeof payload.hub_url !== "string") throw new Error();
    const url = new URL(payload.hub_url);
    if (!["https:", "http:"].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash) {
      throw new Error();
    }
    return payload;
  } catch {
    throw new Error("配对串数据无效，请重新复制主机上的完整配对串");
  }
}

type ReviewEntry = Pick<EntryRow, "business_date" | "status" | "direction" | "category_id" | "category_name" |
  "merchant_name" | "currency" | "amount_minor" | "settlement_currency" | "settlement_amount_minor">;

const previewViews: ViewSpec[] = [
  {
    view: "monthly_overview", title: "月度收支总览", subtitle: "Monthly Income, Expense & Net Balance",
    description: "总收入、总支出、净结余 KPI 卡 + Top 5 分类占比条 + 数据口径与未确认笔数提醒",
    supports_period: true, supports_months: false, supports_account_filter: true,
  },
  {
    view: "category_breakdown", title: "分类构成分析", subtitle: "Category Allocation & Top Merchants",
    description: "SVG 环形图 Donut + 图例占比排行 + Top 3 商户",
    supports_period: true, supports_months: false, supports_account_filter: true,
  },
  {
    view: "cashflow_trend", title: "近 N 月现金流趋势", subtitle: "Multi-Month Cashflow & Net Trend",
    description: "月度收入/支出双柱 + 结余折线（缺失月份严格断线不补零）",
    supports_period: true, supports_months: true, supports_account_filter: true,
  },
  {
    view: "balance_sheet", title: "资产负债全景", subtitle: "Net Worth, Asset Mix & Currency Exposure",
    description: "净值/总资产/总负债 KPI + 资产分类堆叠条 + 币种敞口 + 账户摘要",
    supports_period: false, supports_months: false, supports_account_filter: true,
  },
  {
    view: "shock_runway", title: "现金流压力测试", subtitle: "Liquidity Runway & Stress Scenario",
    description: "Runway 月数大字 KPI + 资金耗尽曲线 + 可削减分类与顺延目标",
    supports_period: false, supports_months: false, supports_account_filter: false,
  },
  {
    view: "goals_progress", title: "人生目标进度板", subtitle: "Life Goals Progress & Projected Dates",
    description: "各目标名称、进度条、已存与目标金额及预计达成日",
    supports_period: false, supports_months: false, supports_account_filter: false,
  },
  {
    view: "subscriptions_calendar", title: "订阅续费概览", subtitle: "Recurring Fixed Costs & Upcoming Renewals",
    description: "月均/年化固定成本 KPI + 近期续费列表与周期徽章",
    supports_period: false, supports_months: false, supports_account_filter: true,
  },
  {
    view: "ventures_overview", title: "事业收入与经营总览", subtitle: "Ventures Revenue, Monthly Trend & Net Ranking",
    description: "全部事业总收入/本月事业收入/累计净收益 KPI + 近 N 月事业收入柱状图 + 各事业累计收入与净收益排行",
    supports_period: true, supports_months: true, supports_account_filter: false,
  },
  {
    view: "budget_health", title: "月度预算健康度", subtitle: "Monthly Category Budgets",
    description: "月度总预算与分类预算的已用金额、剩余额度和预警",
    supports_period: true, supports_months: false, supports_account_filter: false,
  },
  {
    view: "annual_review", title: "年度财务年鉴", subtitle: "Annual Financial Review",
    description: "全年收支、月度趋势、支出分类与事业收入",
    supports_period: true, supports_months: false, supports_account_filter: false,
  },
];

function reviewMarkdown(r: AnnualReviewReport, demo: boolean): string {
  const rate = r.total_income_minor > 0 ? percent(r.savings_rate_bp / 10_000, 2) : "无收入基数";
  const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
  return [
    `# ${r.year} 年度财务年鉴`, "",
    demo ? "数据来源：浏览器演示账本。" : "数据来源：当前账本。",
    `本年度有 ${r.active_months} 个月记录了已确认收支，退款已冲抵支出。`, "",
    "| 全年总收入 | 全年总支出 | 全年净结余 | 储蓄率 |", "| ---: | ---: | ---: | ---: |",
    `| ${money(r.total_income_minor)} | ${money(r.total_expense_minor)} | ${money(r.net_savings_minor)} | ${rate} |`, "",
    "## 月度收支", "", "| 月份 | 收入 | 支出 | 净结余 |", "| --- | ---: | ---: | ---: |",
    ...r.monthly_series.map(m => `| ${m.month} | ${money(m.income_minor)} | ${money(m.expense_minor)} | ${money(m.net_minor)} |`), "",
    "## 消费分类 Top 10", "", "| 分类 | 支出 | 占比 |", "| --- | ---: | ---: |",
    ...r.top_categories.map(c => `| ${cell(c.category_name)} | ${money(c.expense_minor)} | ${percent(c.share_bp / 10_000)} |`), "",
    "## 品牌商户 Top 10", "", "| 商户 | 支出 | 笔数 |", "| --- | ---: | ---: |",
    ...r.top_merchants.map(m => `| ${cell(m.merchant)} | ${money(m.expense_minor)} | ${m.entry_count} |`), "",
    "## 事业与资产", "",
    `全年事业总收入 ${money(r.ventures.total_revenue_minor)}，成本 ${money(r.ventures.total_cost_minor)}，净收益 ${money(r.ventures.total_net_minor)}。`,
    `净资产 ${money(r.net_worth_minor)}（截至 ${r.as_of.slice(0, 10)}）。`,
    ...(r.estimated_fx_count ? [`其中 ${r.estimated_fx_count} 笔外币流水按预设汇率估算。`] : []), "",
    "## 年度已达成目标", "", ...(r.achieved_goals.length ? r.achieved_goals.map(g => `- ${g}`) : ["暂无达成记录。"]), "",
  ].join("\n");
}

function previewProfiles(asOf: string) {
  const state: ProfilesState = {
    active_profile_id: "default",
    profiles: [{ profile_id: "default", name: "默认个人账本", icon: "", is_default: true,
      db_path: "/preview/yunshu.db", created_at: asOf, archived_at: "", share_mode: "private", share_role: "owner" }],
  };
  const available = (id: unknown) => {
    const profile = state.profiles.find(p => p.profile_id === id && !p.archived_at);
    if (!profile) throw new Error("YUNSHU_NOT_FOUND: 账本不存在或已归档");
    return profile;
  };
  const nameFor = (raw: unknown, exceptID?: string) => {
    const name = String(raw ?? "").trim();
    if (!name || Array.from(name).length > 60) throw new Error("YUNSHU_INVALID_ARGUMENT: 账本名称须为 1 到 60 个字符");
    if (state.profiles.some(p => !p.archived_at && p.profile_id !== exceptID && p.name.toLowerCase() === name.toLowerCase())) {
      throw new Error("YUNSHU_INVALID_ARGUMENT: 账本名称已被使用");
    }
    return name;
  };
  const bound = {
    "Profiles.ListProfiles": () => state,
    "Profiles.CreateProfile": ([rawName, icon]): ProfileRecord => {
      const name = nameFor(rawName);
      const id = `prf_${state.profiles.length.toString(16)}`;
      const profile: ProfileRecord = { profile_id: id, name, icon: String(icon ?? ""), is_default: false,
        db_path: `/preview/profiles/${id}/yunshu.db`, created_at: new Date().toISOString(), archived_at: "", share_mode: "private", share_role: "owner" };
      state.profiles.push(profile);
      return profile;
    },
    "Profiles.RenameProfile": ([id, rawName, icon]) => {
      const profile = available(id);
      profile.name = nameFor(rawName, profile.profile_id);
      profile.icon = String(icon ?? "");
      return profile;
    },
    "Profiles.SwitchProfile": ([id]) => {
      const profile = available(id);
      state.active_profile_id = profile.profile_id;
      return profile;
    },
    "Profiles.ArchiveProfile": ([id]) => {
      const profile = available(id);
      if (profile.is_default || id === state.active_profile_id) throw new Error("YUNSHU_FAILED_PRECONDITION: 无法归档默认或当前账本");
      profile.archived_at = new Date().toISOString();
      return profile;
    },
    "Profiles.UpdateProfileSharing": ([id, rawMode, rawRole]): ProfileRecord => {
      const profile = available(id);
      const mode = String(rawMode ?? "").trim();
      const role = String(rawRole ?? "").trim();
      if (!["private", "shared_owner", "shared_member"].includes(mode)) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: share_mode 无效");
      }
      if (!["owner", "editor", "viewer"].includes(role)) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: share_role 无效");
      }
      if (profile.is_default && role === "viewer") throw new Error("YUNSHU_INVALID_ARGUMENT: 默认账本不能设为仅查看");
      profile.share_mode = mode;
      profile.share_role = mode === "shared_member" ? role : "owner";
      if (mode === "shared_owner") profile.share_group_id ??= "grp_" + crypto.randomUUID().replaceAll("-", "");
      if (mode === "private") delete profile.share_group_id;
      return profile;
    },
  } satisfies PreviewHandlers;
  // Support both the generated desktop method names and the short preview RPCs.
  const handlers: PreviewHandlers = {
    ...bound,
    "Profiles.List": bound["Profiles.ListProfiles"],
    "Profiles.Create": bound["Profiles.CreateProfile"],
    "Profiles.Rename": bound["Profiles.RenameProfile"],
    "Profiles.Switch": bound["Profiles.SwitchProfile"],
    "Profiles.Archive": bound["Profiles.ArchiveProfile"],
  };
  return { state, handlers };
}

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
  const profiles = previewProfiles((snap.demo["Workspace.Info"] as WorkspaceInfo).as_of);
  const primary = createPreviewHandlers(params, structuredClone(snap), "demo");
  const ledgers = new Map<string, PreviewHandlers>([["default", primary]]);
  let dataset: Dataset = "demo";
  const dispatch = (method: string, args: unknown[]) => {
    if (profiles.handlers[method]) return profiles.handlers[method](args);
    if (method === "Workspace.SetDataset") {
      const info = primary[method]!(args) as WorkspaceInfo;
      dataset = info.dataset as Dataset;
      return info;
    }
    // Demo samples and shell services are shared. Real ledgers have independent stores.
    let handlers = primary;
    if (dataset === "real" && !/^(Workspace|Diagnostics|SyncHub|SyncProxy)\./.test(method)) {
      const id = profiles.state.active_profile_id;
      if (!ledgers.has(id)) ledgers.set(id, createPreviewHandlers(params, structuredClone(snap), "real"));
      handlers = ledgers.get(id)!;
    }
    if (!handlers[method]) throw new Error(`preview: ${method} was not recorded`);
    return handlers[method](args);
  };
  const callWith = (method: string, args: unknown[]) =>
    new Promise((resolve, reject) => {
      setTimeout(() => {
        try {
          resolve(structuredClone(dispatch(method, args)));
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

function createPreviewHandlers(params: URLSearchParams, snap: Snapshot, initialDataset: Dataset): PreviewHandlers {
  const visualKey = params.get("visual");
  const visual = visualKey === "partial_no_data"
    ? partialNoDataSnapshot
    : visualKey && visualKey in visualSnapshots
      ? visualSnapshots[visualKey as keyof typeof visualSnapshots]
      : null;
  let dataset = initialDataset;
  const visualInfo = visual ? { dataset: "visual", datasets: [{ key: "visual", label: visualKey === "empty" ? "空库" : visualKey === "partial" || visualKey === "partial_no_data" ? "有缺口" : visualKey === "error" ? "错误" : "有数据", description: "来自真实 Go envelope 的截图状态", entry_count: visual.data?.recent_entries?.length ?? 0 }], as_of: visual.as_of, timezone: visual.timezone, go_version: "go1.27.4", platform: "darwin/arm64" } : null;
  const todayEnvelope = (): Json => {
    if (visualKey === "currency_mixed") {
      const baseAsOf = (snap[dataset]["Workspace.Info"] as WorkspaceInfo | undefined)?.as_of ?? "2026-11-29T10:00:00+08:00";
      return {
        request_id: `req_today_mixed_${++previewSeq}`,
        state: "error",
        data: null,
        as_of: baseAsOf,
        timezone: "Asia/Shanghai",
        data_scope: `today; dataset=${dataset}; preview_mixed`,
        coverage: { covered_days: 0, missing_ranges: [], sources: [] },
        formula: "agg-v1",
        refs: [],
        warnings: [],
        error: {
          code: "YUNSHU_CURRENCY_MIXED",
          message: "YUNSHU_CURRENCY_MIXED: 本月已确认账目包含多种币种（CNY、USD），请显式指定折算币种",
          retryable: false,
        },
      };
    }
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
  const demoAsOf = (snap.demo["Workspace.Info"] as WorkspaceInfo | undefined)?.as_of ?? "2026-11-30T23:59:00+08:00";
  const fxState: Record<Dataset, FXRateSnapshot[]> = {
    real: [],
    demo: [
      {
        snapshot_id: "fx_demo_usd_cny",
        base_currency: "USD",
        quote_currency: "CNY",
        rate_num: 725,
        rate_den: 100,
        rate_ref: "演示参考汇率",
        rate_timestamp: demoAsOf,
        stale_after_seconds: 86400,
        rounding_mode: "half_away_from_zero",
        confirmed_by: "demo",
        audit_id: "aud_fx_demo_1",
        created_at: demoAsOf,
      },
    ],
  };
  const createSeedDefaultFxRates = (): FXDefaultRate[] => [
    { base_currency: "USD", quote_currency: "CNY", rate_num: 720, rate_den: 100, enabled: true, updated_at: demoAsOf },
    { base_currency: "HKD", quote_currency: "CNY", rate_num: 92, rate_den: 100, enabled: true, updated_at: demoAsOf },
    { base_currency: "EUR", quote_currency: "CNY", rate_num: 780, rate_den: 100, enabled: true, updated_at: demoAsOf },
    { base_currency: "GBP", quote_currency: "CNY", rate_num: 910, rate_den: 100, enabled: true, updated_at: demoAsOf },
    { base_currency: "JPY", quote_currency: "CNY", rate_num: 48, rate_den: 1000, enabled: true, updated_at: demoAsOf },
    { base_currency: "SGD", quote_currency: "CNY", rate_num: 535, rate_den: 100, enabled: true, updated_at: demoAsOf },
    { base_currency: "AUD", quote_currency: "CNY", rate_num: 470, rate_den: 100, enabled: true, updated_at: demoAsOf },
    { base_currency: "CAD", quote_currency: "CNY", rate_num: 520, rate_den: 100, enabled: true, updated_at: demoAsOf },
  ];
  const defaultFxRateState: Record<Dataset, FXDefaultRate[]> = {
    real: createSeedDefaultFxRates(),
    demo: createSeedDefaultFxRates(),
  };
  const previewConflicts = structuredClone(syncConflictsPreview["Sync.Conflicts"]) as unknown as ConflictRecord[];
  const overriddenConflictIds = new Set<string>();
  const previewSelfStatus = syncConflictsPreview["Sync.Status"];
  const previewHubDevices: HubDevice[] = [
    {
      device_id: previewSelfStatus.device_id,
      device_name: previewSelfStatus.device_name,
      platform: "macos",
      status: "active",
      created_at: "2026-11-20T08:00:00Z",
      last_seen_at: "2026-11-26T09:22:00Z",
      current: true,
    },
    {
      device_id: "dev_67c846ce865b09120904e46f8e2f7576",
      device_name: "iPhone 15",
      platform: "ios",
      status: "active",
      created_at: "2026-11-21T10:15:00Z",
      last_seen_at: "2026-11-26T08:42:00Z",
      current: false,
    },
  ];
  const previewHubSessions: HubSession[] = [
    {
      session_id: "ses_preview_macbook",
      device_id: previewSelfStatus.device_id,
      device_name: previewSelfStatus.device_name,
      status: "active",
      created_at: "2026-11-25T09:00:00Z",
      expires_at: "2026-12-25T09:00:00Z",
      current: true,
    },
    {
      session_id: "ses_preview_iphone",
      device_id: "dev_67c846ce865b09120904e46f8e2f7576",
      device_name: "iPhone 15",
      status: "active",
      created_at: "2026-11-25T11:30:00Z",
      expires_at: "2026-12-25T11:30:00Z",
      current: false,
    },
  ];
  let previewConflictStorageOk = true;
  const readPreviewConflictAcks = (): Record<string, string> => {
    try {
      const storage = typeof window !== "undefined" ? window.localStorage : null;
      return storage ? parseConflictAcks(storage.getItem(CONFLICT_ACK_STORAGE_KEY)) : {};
    } catch {
      return {};
    }
  };
  const writePreviewConflictAcks = (acks: Record<string, string>): void => {
    try {
      const storage = typeof window !== "undefined" ? window.localStorage : null;
      storage?.setItem(CONFLICT_ACK_STORAGE_KEY, JSON.stringify({ v: 1, accepted: acks }));
    } catch {
      previewConflictStorageOk = false;
    }
  };
  const syncPreviewConflictsFromStorage = (): ConflictRecord[] => {
    if (!previewConflictStorageOk) return previewConflicts;
    try {
      const storage = typeof window !== "undefined" ? window.localStorage : null;
      if (storage) {
        const acks = parseConflictAcks(storage.getItem(CONFLICT_ACK_STORAGE_KEY));
        for (const rec of previewConflicts) {
          if (overriddenConflictIds.has(rec.conflict_id)) {
            rec.status = "overridden";
          } else {
            rec.status = acks[rec.conflict_id] ? "accepted" : "recorded";
          }
        }
      }
    } catch {
      previewConflictStorageOk = false;
    }
    return previewConflicts;
  };
  const syncHubState: HubStatus = {
    running: false,
    listen_addr: "0.0.0.0:8787",
    bound_addr: "",
    hub_db_path: "/preview/.yunshu/synchub.db",
    auto_start: false,
    reachable_urls: [],
    device_count: 0,
    user_count: 0,
    push_count: 0,
    pull_count: 0,
    started_at: "",
  };
  let pairingCodeSession: PairingCodeSession | null = null;
  let nextPairingCode = 482917;
  const pendingPairings: PendingPairingRequest[] = [];
  const realtimeState: RealtimeStatus = {
    running: false,
    connected: false,
    last_cursor: 0,
    reconnect_attempts: 0,
    auto_push_enabled: true,
  };
  const decidePairing = (id: unknown, state: "approved" | "rejected") => {
    const item = pendingPairings.find(request => request.request_id === id && request.state === "pending");
    if (!item || Date.parse(item.expires_at) <= Date.now()) throw new Error("YUNSHU_NOT_FOUND: 找不到待审批的接入请求");
    item.state = state;
    return item;
  };
  const inboxCreatedAt = Date.now();
  const pendingConfirmations: PendingConfirmationItem[] = [{
    token_id: "confirm_demo_01",
    action: "ledger.create",
    target_id: "entry_draft_01",
    summary: "记录餐饮支出 ¥68.00 · 蓝瓶咖啡",
    state: "pending",
    digest_sha256: "46484ddf0daf4c331dfeffd01b1e3fcdc616d78a2c9885ddd570877949000629",
    created_at: new Date(inboxCreatedAt).toISOString(),
    expires_at: new Date(inboxCreatedAt + 300_000).toISOString(),
  }];
  const cloneSyncHubStatus = (): HubStatus => ({
    ...syncHubState,
    reachable_urls: [...syncHubState.reachable_urls],
  });
  const buildPreviewHubUrls = (addr: string): string[] => {
    const trimmed = addr.trim() || "0.0.0.0:8787";
    const lastColon = trimmed.lastIndexOf(":");
    const port = lastColon >= 0 ? trimmed.slice(lastColon + 1).trim() || "8787" : "8787";
    return [`http://127.0.0.1:${port}`];
  };
  interface PreviewProxyProfile extends ProxyProfileView {
    password?: string;
  }
  const syncProxyState: {
    enabled: boolean;
    active_profile_id: string;
    bypass_private_lan: boolean;
    bypass_hosts: string[];
    proxy_for_lan_hub: boolean;
    profiles: PreviewProxyProfile[];
    updated_at: string;
  } = {
    enabled: false,
    active_profile_id: "",
    bypass_private_lan: true,
    bypass_hosts: [],
    proxy_for_lan_hub: false,
    profiles: [],
    updated_at: "",
  };
  const toProxyProfileView = (p: PreviewProxyProfile): ProxyProfileView => ({
    id: p.id,
    name: p.name,
    type: p.type,
    host: p.host,
    port: p.port,
    ...(p.username ? { username: p.username } : {}),
    has_password: Boolean(p.password),
    created_at: p.created_at,
    updated_at: p.updated_at,
  });
  const toProxyConfigView = (): ProxyConfigView => ({
    enabled: syncProxyState.enabled,
    active_profile_id: syncProxyState.active_profile_id,
    bypass_private_lan: syncProxyState.bypass_private_lan,
    bypass_hosts: [...syncProxyState.bypass_hosts],
    proxy_for_lan_hub: syncProxyState.proxy_for_lan_hub,
    profiles: syncProxyState.profiles.map(toProxyProfileView),
    updated_at: syncProxyState.updated_at,
  });
  const formatProxySummary = (p: ProxyProfileView): string => {
    if (p.type === "direct") return "direct";
    if (!p.host || p.port <= 0) return p.type;
    const host = p.host.includes(":") ? `[${p.host}]` : p.host;
    return `${p.type}://${host}:${p.port}`;
  };
  const parseIPv4Int = (host: string): number | null => {
    const parts = host.split(".");
    if (parts.length !== 4) return null;
    let out = 0;
    for (const part of parts) {
      if (!/^\d{1,3}$/.test(part)) return null;
      const n = Number(part);
      if (n < 0 || n > 255) return null;
      out = (out * 256) + n;
    }
    return out >>> 0;
  };
  const isPrivateOrLanIPv4 = (ip: number): boolean => {
    const b0 = (ip >>> 24) & 0xff;
    const b1 = (ip >>> 16) & 0xff;
    if (b0 === 0 || b0 === 10 || b0 === 127) return true;
    if (b0 === 169 && b1 === 254) return true;
    if (b0 === 172 && b1 >= 16 && b1 <= 31) return true;
    if (b0 === 192 && b1 === 168) return true;
    if (b0 === 100 && b1 >= 64 && b1 <= 127) return true;
    return false;
  };
  function scanPreviewLAN(req: ScanLANRequest): ScanLANResult {
    const ports = req.ports?.length ? req.ports : [8787];
    if (ports.length > 4 || ports.some(p => !Number.isInteger(p) || p < 1 || p > 65535)) {
      throw new Error("YUNSHU_INVALID_ARGUMENT: 最多可扫描 4 个端口，范围为 1–65535");
    }
    const result: ScanLANResult = { scanned_hosts: 0, scanned_ports: [...new Set(ports)], subnets: [], duration_ms: 420, hubs: [] };
    const networks = new Map<string, { start: number; count: number }>();
    for (const raw of req.subnets?.length ? req.subnets : ["10.10.31.0/24"]) {
      const [host, prefix = "32", extra] = raw.trim().split("/");
      const ip = parseIPv4Int(host ?? "");
      const bits = Number(prefix);
      if (ip === null || extra !== undefined || /(?:^|\.)0\d/.test(host!) || !/^\d{2}$/.test(prefix) || bits < 24 || bits > 32 ||
        !isPrivateOrLanIPv4(ip) || ip >>> 24 === 0 || ip >>> 16 === 0xa9fe) {
        (result.rejected_cidrs ??= []).push(raw);
        continue;
      }
      const count = 2 ** (32 - bits);
      const start = ip - ip % count;
      const network = [24, 16, 8, 0].map(shift => (start >>> shift) & 255).join(".") + "/" + bits;
      networks.set(network, { start, count });
    }
    const sampleIP = parseIPv4Int("10.10.31.37")!;
    let lastEnd = -1;
    for (const [network, { start, count }] of [...networks].sort(([, a], [, b]) => a.start - b.start || b.count - a.count)) {
      if (start <= lastEnd) continue;
      lastEnd = start + count - 1;
      result.subnets.push(network);
      result.scanned_hosts += count === 256 ? 254 : count;
      if (sampleIP >= start && sampleIP <= lastEnd && ports.includes(8787)) {
        result.hubs.push({ hub_url: "http://10.10.31.37:8787", host_name: "MacBook-Air.local", ip: "10.10.31.37", port: 8787,
          version: "1.4.0", fingerprint: "9f2a1c8e", latency_ms: 3, network_kind: "lan", source: "scan" });
      }
    }
    return result;
  }
  const isPrivateOrLanIPv6 = (raw: string): boolean => {
    const norm = raw.toLowerCase().split("%")[0] ?? "";
    if (!norm.includes(":")) return false;
    if (norm === "::1" || norm === "::") return true;
    const head = norm.split(":")[0] ?? "";
    if (/^fe[89ab][0-9a-f]?$/i.test(head)) return true;
    if (/^f[cd][0-9a-f]{2}$/i.test(head)) return true;
    return false;
  };
  const normalizePreviewProxyHost = (raw: string): string => {
    let host = raw.trim();
    if (!host) return "";
    if (host.includes("://")) throw new Error("YUNSHU_INVALID_ARGUMENT: proxy host must not include a URL scheme");
    if (/[\s]/.test(host)) throw new Error("YUNSHU_INVALID_ARGUMENT: proxy host must not contain whitespace");
    if (/[/?#@\\]/.test(host)) throw new Error("YUNSHU_INVALID_ARGUMENT: proxy host must not contain path, query, fragment, or userinfo");
    if (host.startsWith("[") && host.endsWith("]")) {
      const inner = host.slice(1, -1);
      if (!inner.includes(":")) throw new Error("YUNSHU_INVALID_ARGUMENT: invalid bracketed proxy host");
      host = inner;
    }
    if (!host.includes("::") && parseIPv4Int(host) === null && host.includes(":")) {
      throw new Error("YUNSHU_INVALID_ARGUMENT: proxy host must not include a port");
    }
    return host;
  };
  const normalizePreviewBypassHosts = (rawHosts: unknown): string[] => {
    if (!Array.isArray(rawHosts) || rawHosts.length === 0) return [];
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of rawHosts) {
      const rule = String(item ?? "").trim();
      if (!rule) continue;
      if (rule.includes("://")) throw new Error(`YUNSHU_INVALID_ARGUMENT: bypass rule "${rule}" must not include a URL scheme`);
      if (/[\s?#@\\]/.test(rule)) throw new Error(`YUNSHU_INVALID_ARGUMENT: bypass rule "${rule}" contains invalid characters`);
      if (rule.includes("/")) {
        const [cidrHost, prefixStr] = rule.split("/");
        const prefix = Number(prefixStr);
        if (!cidrHost || !/^\d+$/.test(prefixStr ?? "") || parseIPv4Int(cidrHost) === null || prefix < 0 || prefix > 32) {
          if (!cidrHost?.includes(":") || !/^\d+$/.test(prefixStr ?? "") || prefix < 0 || prefix > 128) {
            throw new Error(`YUNSHU_INVALID_ARGUMENT: invalid bypass CIDR "${rule}"`);
          }
        }
      } else if (rule.startsWith("*.")) {
        const suffix = rule.slice(2).trim();
        if (!suffix || suffix.includes("*") || suffix.includes("/")) {
          throw new Error(`YUNSHU_INVALID_ARGUMENT: invalid wildcard bypass rule "${rule}"`);
        }
      } else if (rule.includes("*")) {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: wildcard bypass rule "${rule}" must use *.domain form`);
      }
      const canonical = rule.toLowerCase();
      if (seen.has(canonical)) continue;
      seen.add(canonical);
      out.push(canonical);
    }
    return out;
  };
  const matchPreviewBypassHost = (rawHost: string, bypassHosts: string[], bypassPrivateLAN: boolean): boolean => {
    let norm = rawHost.trim().toLowerCase();
    if (norm.startsWith("[") && norm.endsWith("]")) norm = norm.slice(1, -1);
    norm = norm.replace(/\.+$/, "");
    if (!norm) return false;
    const ipv4 = parseIPv4Int(norm);
    const ipv6 = norm.includes(":") && isPrivateOrLanIPv6(norm);
    if (bypassPrivateLAN) {
      if (norm === "localhost" || norm.endsWith(".localhost") || norm.endsWith(".local") || norm.endsWith(".internal") || norm.endsWith(".lan")) {
        return true;
      }
      if (ipv4 !== null && isPrivateOrLanIPv4(ipv4)) return true;
      if (ipv6) return true;
      if (ipv4 === null && !norm.includes(".") && !norm.includes(":")) return true;
    }
    for (const rawRule of bypassHosts) {
      const rule = rawRule.trim().toLowerCase();
      if (!rule) continue;
      if (rule.includes("/") && ipv4 !== null) {
        const [cidrHost, prefixStr] = rule.split("/");
        const base = parseIPv4Int(cidrHost ?? "");
        const prefix = Number(prefixStr);
        if (base !== null && Number.isInteger(prefix) && prefix >= 0 && prefix <= 32) {
          const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
          if ((ipv4 & mask) === (base & mask)) return true;
        }
        continue;
      }
      if (rule.startsWith("*.")) {
        const suffix = rule.slice(2).replace(/\.+$/, "");
        if (suffix && norm.endsWith(`.${suffix}`)) return true;
        continue;
      }
      if (rule.startsWith(".")) {
        const suffix = rule.slice(1).replace(/\.+$/, "");
        if (suffix && norm.endsWith(`.${suffix}`)) return true;
        continue;
      }
      if (norm === rule.replace(/\.+$/, "")) return true;
    }
    return false;
  };
  const ventureState: Record<
    Dataset,
    { records: VentureRecord[]; links: VentureLinkRecord[]; outputs: Record<string, VentureMonthlyOutput[]> }
  > = {
    real: { records: [], links: [], outputs: {} },
    demo: { records: [], links: [], outputs: {} },
  };
  const ruleState: Record<Dataset, ClassificationRuleSnapshot[]> = {
    real: [],
    demo: [],
  };
  const ruleIdempotency: Record<Dataset, Map<string, unknown>> = {
    real: new Map(),
    demo: new Map(),
  };
  const settlementState: Record<Dataset, Record<string, EntrySettlement[]>> = {
    real: {},
    demo: {},
  };
  const previewCreatedEntries: Record<Dataset, EntryRow[]> = {
    real: [],
    demo: [],
  };
  const entryWriteIdempotency: Record<Dataset, Map<string, { fp: string; result: unknown }>> = {
    real: new Map(),
    demo: new Map(),
  };
  const vaultAttachmentState: Record<Dataset, Array<{ item: AttachmentItem; dataUrl: string }>> = {
    real: [],
    demo: [],
  };
  const vaultMemoState: Record<Dataset, Map<string, EntityMemo>> = {
    real: new Map(),
    demo: new Map(),
  };
  const appearanceState: Record<Dataset, Map<string, EntityAppearance>> = {
    real: new Map(),
    demo: new Map(),
  };
  const agentAuthState: {
    initialized: boolean;
    passphrase: string;
    policy: AgentAccessPolicy;
    keys: AgentKeySummary[];
    auditEvents: AuditEntry[];
    seq: number;
  } = {
    initialized: false,
    passphrase: "",
    policy: {
      vault_initialized: false,
      require_mcp_key: true,
      require_cli_key: false,
      kill_switch: false,
    },
    keys: [],
    auditEvents: [],
    seq: 0,
  };
  const recordPreviewAgentAudit = (action: string, resourceRef: string) => {
    const idx = ++agentAuthState.seq;
    const nowIso = new Date().toISOString();
    agentAuthState.auditEvents.unshift({
      audit_id: `aud_agent_prev_${String(idx).padStart(4, "0")}`,
      trace_id: `trace_agent_prev_${idx}`,
      actor_id: "local-owner",
      actor_type: "user",
      entrypoint: "webview",
      action,
      permission_used: "C",
      resource_refs: [resourceRef],
      evidence_refs: [],
      event_hash: `sha256:agent_chain_${idx}`,
      occurred_at: nowIso,
    });
  };
  const makePreviewKeyToken = (channel: string): { plaintext: string; prefix: string } => {
    const ch = channel.trim().toLowerCase();
    const basePrefix = ch === "cli" ? "ys_cli_" : ch === "both" ? "ys_agt_" : "ys_mcp_";
    const rnd = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 14)}${Math.random().toString(36).slice(2, 14)}`.slice(0, 28);
    const plaintext = `${basePrefix}${rnd}`;
    return { plaintext, prefix: `${plaintext.slice(0, basePrefix.length + 6)}…` };
  };
  const buildPreviewVaultStatus = (): VaultStatus => ({
    vault_dir: "/preview/.yunshu/agent-vault",
    vault_initialized: agentAuthState.initialized,
    policy: { ...agentAuthState.policy, vault_initialized: agentAuthState.initialized },
    verify_pub_b64: agentAuthState.initialized ? "preview-ed25519-pub-v2" : undefined,
    keys: agentAuthState.keys.map((k) => ({ ...k })),
    active_key_count: agentAuthState.keys.filter((k) => k.status === "active").length,
    legacy_token_count: 0,
    index_valid: true,
    read_only: false,
  });

  const baseDemoBs = structuredClone(snap["BalanceSheet.Snapshot"] as BalanceSheetScreen);
  const emptyRealBs: BalanceSheetScreen = {
    ...structuredClone(baseDemoBs),
    meta: {
      ...baseDemoBs.meta,
      data_scope: "plan.balance_sheet; dataset=real",
      coverage_state: "empty",
      source_refs: [],
      warnings: [],
    },
    assumption_set_id: "asm_real_sqlite",
    data_note: "真实账本暂未录入资产与负债",
    assets: [],
    liabilities: [],
    net_worth_series: [],
    net_worth_change: { delta_minor: 0, savings_minor: 0, market_minor: 0, depreciation_minor: 0 },
    health: [
      {
        key: "now",
        label: "当前",
        d: baseDemoBs.meta.as_of.slice(0, 10),
        metrics: {
          assets_minor: 0,
          liabilities_minor: 0,
          net_worth_minor: 0,
          liquid_minor: 0,
          short_term_minor: 0,
          debt_service_minor: 0,
          income_minor: 0,
          outflow_minor: 0,
          debt_ratio: { value: null, tier: "unavailable" },
          dti: { value: null, tier: "unavailable" },
          emergency_months: { value: null, tier: "unavailable" },
          liquidity_ratio: { value: null, tier: "unavailable" },
          worst: "unavailable",
        },
      },
    ],
    currency_exposure: [],
    wealth_bridge: undefined,
  };

  const recomputePreviewBalance = (ds: Dataset) => {
    const sc = balanceState[ds].screen;
    const fxList = fxState[ds];
    const expMap = new Map<string, CurrencyExposureItem>();
    const ensureExp = (cur: string): CurrencyExposureItem => {
      const c = (cur || "CNY").toUpperCase();
      let item = expMap.get(c);
      if (!item) {
        const fx = c === "CNY" ? null : fxList.find((f) => f.base_currency === c && f.quote_currency === "CNY");
        item = {
          currency: c,
          asset_count: 0,
          liability_count: 0,
          original_assets_minor: 0,
          original_liabilities_minor: 0,
          cny_assets_minor: 0,
          cny_liabilities_minor: 0,
          cny_net_minor: 0,
          ...(fx ? { fx_rate_num: fx.rate_num, fx_rate_den: fx.rate_den, fx_snapshot_id: fx.snapshot_id, fx_stale: false, fx_missing: false } : c === "CNY" ? { fx_missing: false } : { fx_missing: true }),
        };
        expMap.set(c, item);
      }
      return item;
    };

    let totalAssets = 0n;
    let cashMinor = 0n;
    let fixedMinor = 0n;
    let equityMinor = 0n;
    let lockedMinor = 0n;
    let selfUseMinor = 0n;
    let liquidMinor = 0n;

    for (const a of sc.assets) {
      const cur = (a.currency || "CNY").toUpperCase();
      const exp = ensureExp(cur);
      exp.asset_count += 1;
      const orig = a.original_value_minor ?? a.market_value_minor;
      exp.original_assets_minor = Number(BigInt(exp.original_assets_minor) + BigInt(orig));
      if (cur === "CNY" || (a.fx_rate_num && a.fx_rate_den && a.valuation_status !== "unavailable")) {
        const val = BigInt(a.market_value_minor);
        exp.cny_assets_minor = Number(BigInt(exp.cny_assets_minor) + val);
        totalAssets += val;
        if (a.asset_class === "cash") {
          cashMinor += val;
          if (!a.goal_id) liquidMinor += val;
        } else if (a.asset_class === "fixed_income") fixedMinor += val;
        else if (a.asset_class === "equity" || a.asset_class === "mixed") equityMinor += val;
        else if (a.asset_class === "locked") lockedMinor += val;
        else if (a.asset_class === "self_use") selfUseMinor += val;
      }
    }

    let totalLiab = 0n;
    let shortTermLiab = 0n;
    for (const l of sc.liabilities) {
      const cur = (l.currency || "CNY").toUpperCase();
      const exp = ensureExp(cur);
      exp.liability_count += 1;
      if (l.link_status === "unlinked") continue;
      const orig = l.original_balance_minor ?? l.balance_minor ?? 0;
      exp.original_liabilities_minor = Number(BigInt(exp.original_liabilities_minor) + BigInt(orig));
      if (l.balance_minor != null) {
        exp.cny_liabilities_minor = Number(BigInt(exp.cny_liabilities_minor) + BigInt(l.balance_minor));
        totalLiab += BigInt(l.balance_minor);
      }
      if (l.short_term_minor != null) {
        shortTermLiab += BigInt(l.short_term_minor);
      }
    }

    const exposures: CurrencyExposureItem[] = [];
    for (const item of expMap.values()) {
      item.cny_net_minor = Number(BigInt(item.cny_assets_minor) - BigInt(item.cny_liabilities_minor));
      if (totalAssets > 0n && !item.fx_missing) {
        item.share_ratio = Number((BigInt(item.cny_assets_minor) * 10000n) / totalAssets) / 10000;
      }
      exposures.push(item);
    }
    exposures.sort((a, b) => (a.currency === "CNY" ? -1 : b.currency === "CNY" ? 1 : a.currency.localeCompare(b.currency)));
    sc.currency_exposure = exposures;

    if (sc.net_worth_series.length > 0) {
      const last = sc.net_worth_series[sc.net_worth_series.length - 1]!;
      last.assets_minor = Number(totalAssets);
      last.liabilities_minor = Number(totalLiab);
      last.cash_minor = Number(cashMinor);
      last.fixed_minor = Number(fixedMinor);
      last.equity_minor = Number(equityMinor);
      last.locked_minor = Number(lockedMinor);
      last.self_use_minor = Number(selfUseMinor);
      last.nw_minor = Number(totalAssets - totalLiab);
    } else if (sc.assets.length > 0 || sc.liabilities.length > 0) {
      sc.net_worth_series = [
        {
          d: sc.meta.as_of.slice(0, 10),
          nw_minor: Number(totalAssets - totalLiab),
          assets_minor: Number(totalAssets),
          liabilities_minor: Number(totalLiab),
          cash_minor: Number(cashMinor),
          fixed_minor: Number(fixedMinor),
          equity_minor: Number(equityMinor),
          locked_minor: Number(lockedMinor),
          self_use_minor: Number(selfUseMinor),
          flags: [],
        },
      ];
    }

    if (sc.health[0]) {
      const m = sc.health[0].metrics;
      const assetsNum = Number(totalAssets);
      const liabNum = Number(totalLiab);
      const liquidNum = Number(liquidMinor);
      const shortNum = Number(shortTermLiab);
      m.assets_minor = assetsNum;
      m.liabilities_minor = liabNum;
      m.net_worth_minor = Number(totalAssets - totalLiab);
      m.liquid_minor = liquidNum;
      m.short_term_minor = shortNum;

      if (ds === "real") {
        const debtVal = assetsNum > 0 ? liabNum / assetsNum : liabNum > 0 ? null : 0;
        const debtTier =
          debtVal == null ? "red" : debtVal < 0.5 ? "green" : debtVal >= 0.7 ? "red" : "yellow";
        const dtiTier = m.debt_service_minor > 0 && m.income_minor <= 0 ? "red" : "green";
        const emgVal = m.outflow_minor > 0 ? liquidNum / m.outflow_minor : null;
        const emgTier =
          emgVal == null ? "green" : emgVal >= 6 ? "green" : emgVal < 3 ? "red" : "yellow";
        const liqVal = shortNum > 0 ? liquidNum / shortNum : null;
        const liqTier =
          liqVal == null ? "green" : liqVal >= 2 ? "green" : liqVal < 1 ? "red" : "yellow";
        const rank = (t: string) => (t === "red" ? 2 : t === "yellow" ? 1 : 0);
        const worst = [debtTier, dtiTier, emgTier, liqTier].reduce((a, b) =>
          rank(b) > rank(a) ? b : a,
        );
        m.debt_ratio = { value: debtVal, tier: debtTier };
        m.dti = { value: m.income_minor > 0 ? m.debt_service_minor / m.income_minor : 0, tier: dtiTier };
        m.emergency_months = { value: emgVal, tier: emgTier };
        m.liquidity_ratio = { value: liqVal, tier: liqTier };
        m.worst = worst;
      }
    }

    if (sc.net_worth_series.length >= 2) {
      const first = sc.net_worth_series[0]!;
      const last = sc.net_worth_series[sc.net_worth_series.length - 1]!;
      const delta = BigInt(last.nw_minor) - BigInt(first.nw_minor);
      const savings = BigInt(sc.net_worth_change.savings_minor);
      const market = BigInt(sc.net_worth_change.market_minor);
      const dep = BigInt(sc.net_worth_change.depreciation_minor);
      const liabDelta = savings + market - dep - delta;
      sc.wealth_bridge = {
        start_date: first.d,
        end_date: last.d,
        opening_minor: first.nw_minor,
        savings_minor: Number(savings),
        market_delta_minor: Number(market),
        depreciation_minor: Number(dep),
        liabilities_delta_minor: Number(liabDelta),
        closing_minor: last.nw_minor,
        delta_minor: Number(delta),
        basis_note: "期初至期末净值变动归因（含储蓄、估值波动、折旧与负债变化）",
      };
    } else if (sc.net_worth_series.length === 1) {
      const only = sc.net_worth_series[0]!;
      sc.wealth_bridge = {
        start_date: only.d,
        end_date: only.d,
        opening_minor: only.nw_minor,
        savings_minor: 0,
        market_delta_minor: 0,
        depreciation_minor: 0,
        liabilities_delta_minor: 0,
        closing_minor: only.nw_minor,
        delta_minor: 0,
        basis_note: "首期净值基准快照",
      };
    } else {
      sc.wealth_bridge = undefined;
    }
  };

  const balanceState: Record<
    Dataset,
    { screen: BalanceSheetScreen; history: Record<string, ValuationHistoryItem[]> }
  > = {
    real: { screen: emptyRealBs, history: {} },
    demo: {
      screen: baseDemoBs,
      history: {
        ast_a1: [
          {
            valuation_id: "val_demo_ast_a1_1",
            asset_id: "ast_a1",
            market_value_minor: 2130000,
            currency: "CNY",
            cny_equivalent_minor: 2130000,
            valuation_at: "2026-11-20",
            valuation_source: "statement",
            note: "11 月对账单余额",
            recorded_at: "2026-11-20T18:00:00+08:00",
          },
        ],
      },
    },
  };
  recomputePreviewBalance("demo");
  recomputePreviewBalance("real");
  const storeArchiveState: Record<Dataset, StoreArchiveResult[]> = {
    real: [],
    demo: [
      {
        archive_file: "yunshu-archive-20261130-080000.ysarchive.zip",
        archive_path: "/preview/demo/archives/yunshu-archive-20261130-080000.ysarchive.zip",
        created_at: "2026-11-30T08:00:00+08:00",
        archive_bytes: 524288,
        archive_sha256: "b1c2d3e4f5a60718293a4b5c6d7e8f90112233445566778899aabbccddeeff11",
        db_bytes: 311296,
        db_sha256: "a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff00",
        schema_version: 12,
        attachment_count: 2,
        row_counts: {
          ledger_entries: 477,
          ledger_accounts: 5,
          attachment_blob: 2,
          entity_memo: 1,
          audit_events: 15,
        },
        audit_head_hash: "sha256:chain_0",
      },
    ],
  };
  const storeBackupState: Record<Dataset, StoreBackupRecord[]> = {
    real: [
      {
        file: "yunshu-v6-20261128T093000.db",
        path: "/Users/demo/Library/Application Support/Yunshu/backups/yunshu-v6-20261128T093000.db",
        created_at: "2026-11-28T09:30:00+08:00",
        bytes: 196608,
        schema_version: 6,
        sha256: "7f4e9c2b1a8d0e5f6c3b2a1908f7e6d5c4b3a29180f7e6d5c4b3a29180f7e6d5",
        app_version: "0.1.0",
        kind: "manual",
        row_counts: {
          ledger_entries: 42,
          ledger_accounts: 4,
          classification_rule: 6,
          audit_events: 48,
        },
        audit_head_hash: "sha256:9d8c7b6a5f4e3d2c1b0a",
      },
      {
        file: "yunshu-v5-20261120T141500.db",
        path: "/Users/demo/Library/Application Support/Yunshu/backups/yunshu-v5-20261120T141500.db",
        created_at: "2026-11-20T14:15:00+08:00",
        bytes: 184320,
        schema_version: 5,
        sha256: "3a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f9a8b7c6d5e4f3a2b",
        app_version: "0.1.0",
        kind: "migration",
        row_counts: {
          ledger_entries: 35,
          ledger_accounts: 4,
          audit_events: 39,
        },
        audit_head_hash: "sha256:4a3b2c1d0e9f8a7b6c5d",
      },
    ],
    demo: [
      {
        file: "yunshu-v6-20261130T080000.db",
        path: "/preview/demo/backups/yunshu-v6-20261130T080000.db",
        created_at: "2026-11-30T08:00:00+08:00",
        bytes: 311296,
        schema_version: 6,
        sha256: "a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff00",
        app_version: "0.1.0",
        kind: "manual",
        row_counts: {
          ledger_entries: 477,
          ledger_accounts: 5,
          audit_events: 12,
        },
        audit_head_hash: "sha256:chain_0",
      },
    ],
  };
  const PREVIEW_CATEGORY_NAMES: Record<string, string> = {
    cat_housing: "居住",
    cat_food: "餐饮",
    cat_transport: "交通",
    cat_subscription: "订阅",
    cat_cloud: "云服务",
    cat_software: "软件",
    cat_shopping: "购物",
    cat_health: "健康",
    cat_family: "家庭",
    cat_other: "其他",
  };
  const VALID_MATCHERS = new Set(["merchant_exact", "merchant_contains", "source_exact"]);
  const normalizeMatcherValue = (matcherType: string, raw: string): string => {
    const nfkc = String(raw ?? "").normalize("NFKC").trim();
    if (matcherType === "merchant_exact" || matcherType === "merchant_contains") {
      return nfkc.split(/\s+/).filter(Boolean).join(" ");
    }
    return nfkc;
  };
  const normalizeMerchantFold = (raw: string | null | undefined): string =>
    String(raw ?? "").normalize("NFKC").toLowerCase().trim().split(/\s+/).filter(Boolean).join(" ");
  const matcherSpecificity = (matcherType: string): number =>
    matcherType === "merchant_exact" ? 0 : matcherType === "source_exact" ? 1 : matcherType === "merchant_contains" ? 2 : 99;
  const ruleMatchesRow = (rule: ClassificationRuleSnapshot, merchant: string | null | undefined, sourceId: string): boolean => {
    if (rule.matcher_type === "merchant_exact") {
      const m = normalizeMerchantFold(merchant);
      const v = normalizeMerchantFold(rule.matcher_value);
      return Boolean(m && v && m === v);
    }
    if (rule.matcher_type === "merchant_contains") {
      const m = normalizeMerchantFold(merchant);
      const v = normalizeMerchantFold(rule.matcher_value);
      return Boolean(m && v && m.includes(v));
    }
    if (rule.matcher_type === "source_exact") {
      const s = sourceId.normalize("NFKC").trim();
      const v = rule.matcher_value.normalize("NFKC").trim();
      return Boolean(s && v && s === v);
    }
    return false;
  };
  const matchPreviewRules = (
    rules: ClassificationRuleSnapshot[],
    merchant: string | null | undefined,
    sourceId: string,
  ): { matched: boolean; conflict: boolean; rule?: ClassificationRuleSnapshot; conflict_rule_ids: string[] } => {
    const matched = rules
      .filter((r) => r.enabled && ruleMatchesRow(r, merchant, sourceId))
      .sort((a, b) => {
        if (a.priority !== b.priority) return a.priority - b.priority;
        const sa = matcherSpecificity(a.matcher_type);
        const sb = matcherSpecificity(b.matcher_type);
        if (sa !== sb) return sa - sb;
        if (a.created_at !== b.created_at) return a.created_at.localeCompare(b.created_at);
        return a.rule_id.localeCompare(b.rule_id);
      });
    if (matched.length === 0) return { matched: false, conflict: false, conflict_rule_ids: [] };
    const topPriority = matched[0]!.priority;
    const topSpec = matcherSpecificity(matched[0]!.matcher_type);
    const topTier = matched.filter((r) => r.priority === topPriority && matcherSpecificity(r.matcher_type) === topSpec);
    const cats = new Set(topTier.map((r) => r.category_id));
    if (cats.size > 1) {
      return { matched: false, conflict: true, conflict_rule_ids: topTier.map((r) => r.rule_id) };
    }
    return { matched: true, conflict: false, rule: matched[0], conflict_rule_ids: [] };
  };
  const sortRules = (list: ClassificationRuleSnapshot[]): ClassificationRuleSnapshot[] =>
    [...list].sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      if (a.priority !== b.priority) return a.priority - b.priority;
      const sa = matcherSpecificity(a.matcher_type);
      const sb = matcherSpecificity(b.matcher_type);
      if (sa !== sb) return sa - sb;
      if (a.created_at !== b.created_at) return a.created_at.localeCompare(b.created_at);
      return a.rule_id.localeCompare(b.rule_id);
    });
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
      estimated_fx_count: 0,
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

  const lookupDateRateFor = (
    curDataset: Dataset,
    rawBase: string,
    rawQuote: string,
    rawDate: string,
  ): FXDateRateResult => {
    const base = String(rawBase ?? "").trim().toUpperCase();
    const quote = String(rawQuote ?? "").trim().toUpperCase();
    const businessDate = String(rawDate ?? "").trim();
    if (!isValidFxCurrency(base) || !isValidFxCurrency(quote) || base === quote) {
      throw new Error("YUNSHU_INVALID_ARGUMENT: base_currency 与 quote_currency 必须为不同的有效 ISO 4217 币种");
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
      throw new Error(`YUNSHU_INVALID_ARGUMENT: business_date 必须是 YYYY-MM-DD 日期: "${rawDate}"`);
    }
    const cutoffMs = Date.parse(`${businessDate}T23:59:59.999+08:00`);
    const candidates = fxState[curDataset]
      .filter((item) => {
        if (item.base_currency !== base || item.quote_currency !== quote) return false;
        const ts = Date.parse(item.rate_timestamp);
        return Number.isFinite(ts) && ts <= cutoffMs;
      })
      .sort((a, b) => Date.parse(b.rate_timestamp) - Date.parse(a.rate_timestamp));
    const match = candidates[0];
    if (!match) {
      return {
        found: false,
        stale: false,
        warning: `fx_missing:${base}/${quote}`,
        business_date: businessDate,
      };
    }
    const matchTs = Date.parse(match.rate_timestamp);
    const stale = match.stale_after_seconds > 0 && cutoffMs - matchTs > match.stale_after_seconds * 1000;
    return {
      found: true,
      stale,
      ...(stale ? { warning: `fx_stale:${match.snapshot_id}` } : {}),
      business_date: businessDate,
      snapshot: match,
    };
  };

  const applyPreviewEntrySettlement = (
    curDataset: Dataset,
    entryId: string,
    entryAmountMinor: number,
    entryCurrency: string,
    entryBusinessDate: string,
    input: EntrySettlementInput,
    nowIso: string,
  ): { settlement: EntrySettlement; snapshot?: FXRateSnapshot } => {
    const mode = String(input.settlement_mode ?? "").trim().toLowerCase();
    if (mode !== "actual_billed" && mode !== "fx_snapshot") {
      throw new Error(`YUNSHU_INVALID_ARGUMENT: 不支持的 settlement_mode "${input.settlement_mode}"`);
    }
    const settlementCurrency = String(input.settlement_currency ?? "CNY").trim().toUpperCase() || "CNY";
    if (!isValidFxCurrency(settlementCurrency)) {
      throw new Error(`YUNSHU_INVALID_ARGUMENT: 不支持的结算币种 "${settlementCurrency}"`);
    }
    const settlementDate = String(input.settlement_date ?? "").trim() || entryBusinessDate;
    const lookupDate = String(input.business_date ?? "").trim() || settlementDate;
    const seq = ++previewSeq;
    const settlementId = `stl_prev_${seq}`;
    const auditId = `aud_stl_${seq}`;
    let settledAmount = 0;
    let effNum = 1;
    let effDen = 1;
    let fxSnapshotId: string | undefined;
    let rateRef = input.rate_ref?.trim() || undefined;
    let createdSnapshot: FXRateSnapshot | undefined;

    if (mode === "actual_billed") {
      const amt = Number(input.settlement_amount_minor);
      if (!Number.isSafeInteger(amt) || amt <= 0) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: actual_billed 模式必须提供正整数 settlement_amount_minor");
      }
      settledAmount = amt;
      const rat = computeEffectiveRational(entryAmountMinor, entryCurrency, settledAmount, settlementCurrency);
      if (!rat) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: 无法计算有效汇率");
      }
      effNum = rat.rateNum;
      effDen = rat.rateDen;
      rateRef = rateRef ?? "银行入账实付";
    } else {
      if (entryCurrency === settlementCurrency) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: fx_snapshot 模式要求结算币种与原账目币种不同");
      }
      let snapMatch: FXRateSnapshot | undefined;
      if (input.fx_snapshot_id) {
        snapMatch = fxState[curDataset].find((s) => s.snapshot_id === input.fx_snapshot_id);
        if (!snapMatch) {
          throw new Error(`YUNSHU_NOT_FOUND: 找不到汇率快照 ${input.fx_snapshot_id}`);
        }
      } else if (input.rate_num && input.rate_den) {
        if (!Number.isSafeInteger(input.rate_num) || !Number.isSafeInteger(input.rate_den) || input.rate_num <= 0 || input.rate_den <= 0) {
          throw new Error("YUNSHU_INVALID_ARGUMENT: rate_num 与 rate_den 必须同为正整数");
        }
        if (!rateRef) {
          throw new Error("YUNSHU_INVALID_ARGUMENT: 内联汇率快照必须提供 rate_ref");
        }
        const staleAfter = input.stale_after_seconds && input.stale_after_seconds > 0 ? input.stale_after_seconds : 86400;
        const rateTs = input.rate_timestamp?.trim() || `${lookupDate}T12:00:00+08:00`;
        const fxSeq = ++previewSeq;
        snapMatch = {
          snapshot_id: `fx_preview_${fxSeq}`,
          base_currency: entryCurrency,
          quote_currency: settlementCurrency,
          rate_num: input.rate_num,
          rate_den: input.rate_den,
          rate_ref: rateRef,
          rate_timestamp: rateTs,
          stale_after_seconds: staleAfter,
          rounding_mode: "half_away_from_zero",
          confirmed_by: "preview-user",
          audit_id: `aud_fx_${fxSeq}`,
          created_at: nowIso,
        };
        fxState[curDataset].unshift(snapMatch);
        createdSnapshot = snapMatch;
      } else {
        const lookedUp = lookupDateRateFor(curDataset, entryCurrency, settlementCurrency, lookupDate);
        if (!lookedUp.found || lookedUp.stale || !lookedUp.snapshot) {
          throw new Error(`YUNSHU_NOT_FOUND: ${lookedUp.warning ?? `fx_missing:${entryCurrency}/${settlementCurrency}`}`);
        }
        snapMatch = lookedUp.snapshot;
      }
      const converted = convertMinorBigInt(entryAmountMinor, entryCurrency, settlementCurrency, snapMatch.rate_num, snapMatch.rate_den);
      if (converted == null || converted <= 0) {
        throw new Error("YUNSHU_AMOUNT_OVERFLOW: 折算金额无效或溢出");
      }
      settledAmount = converted;
      effNum = snapMatch.rate_num;
      effDen = snapMatch.rate_den;
      fxSnapshotId = snapMatch.snapshot_id;
      rateRef = rateRef ?? snapMatch.rate_ref;
    }

    const existingList = settlementState[curDataset][entryId] ?? [];
    const updatedPrev = existingList.map((item) =>
      item.settlement_currency === settlementCurrency && !item.superseded_at
        ? { ...item, superseded_at: nowIso, superseded_by: settlementId }
        : item,
    );
    const settlement: EntrySettlement = {
      settlement_id: settlementId,
      entry_id: entryId,
      settlement_currency: settlementCurrency,
      settlement_amount_minor: settledAmount,
      settlement_mode: mode,
      settlement_date: settlementDate,
      ...(fxSnapshotId ? { fx_snapshot_id: fxSnapshotId } : {}),
      effective_rate_num: effNum,
      effective_rate_den: effDen,
      ...(rateRef ? { rate_ref: rateRef } : {}),
      ...(input.source_ref ? { source_ref: input.source_ref } : {}),
      audit_id: auditId,
      created_at: nowIso,
    };
    settlementState[curDataset][entryId] = [settlement, ...updatedPrev];
    return { settlement, ...(createdSnapshot ? { snapshot: createdSnapshot } : {}) };
  };

  // Replay the snapshot's twelve seasonal months for each showcase year. Live entries
  // keep their actual dates. Both reports price and aggregate the same cash flows.
  const demoYear = Number(demoAsOf.slice(0, 4));
  const demoScale = (year: number) => 1 - (demoYear - year) * 0.05;
  const isDemoYear = (year: number) => dataset === "demo" && year >= demoYear - 2 && year <= demoYear;
  const reportRows = (period: string) => {
    const year = Number(period.slice(0, 4));
    const rows: ReviewEntry[] = [...previewCreatedEntries[dataset]];
    if (isDemoYear(year)) {
      const sample = (snap.demo["Ledger.Entries"] as EntriesPage).rows;
      for (const r of sample) {
        rows.push({ ...r, business_date: period.slice(0, 4) + r.business_date.slice(4),
          amount_minor: Math.round(r.amount_minor * demoScale(year)) });
      }
      // A quarterly USD software subscription exercises the preset exchange-rate disclosure.
      for (const month of ["03", "06", "09", "12"]) {
        rows.push({ business_date: `${year}-${month}-01`, category_id: "cat_software",
          category_name: "软件", merchant_name: "Adobe", status: "confirmed", direction: "expense", currency: "USD", amount_minor: 2999 });
      }
    } else if (dataset === "real") {
      rows.push(...((snap.real["Ledger.Entries"] as EntriesPage).rows ?? []));
    }
    return rows.filter(r => r.status === "confirmed" && r.business_date.startsWith(period) && ["expense", "refund", "income"].includes(r.direction));
  };
  const priceRow = (r: ReviewEntry) => {
    if (r.currency === "CNY") return { minor: r.amount_minor, estimated: false };
    if (r.settlement_currency === "CNY" && r.settlement_amount_minor != null) return { minor: r.settlement_amount_minor, estimated: false };
    const snapshot = lookupDateRateFor(dataset, r.currency, "CNY", r.business_date).snapshot;
    const rate = snapshot ?? defaultFxRateState[dataset].find(f => f.enabled && f.base_currency === r.currency);
    if (!rate) throw new Error(`YUNSHU_CURRENCY_MIXED: ${r.currency} 流水缺少人民币折算汇率`);
    const minor = convertMinorBigInt(r.amount_minor, r.currency, "CNY", rate.rate_num, rate.rate_den);
    if (minor == null) throw new Error("YUNSHU_AMOUNT_OVERFLOW: 折算金额超出范围");
    return { minor, estimated: !snapshot };
  };
  const seededBudget = (category: string, limit: number): BudgetItem => ({
    budget_id: `bdg_demo_${category || "overall"}`, category_id: category, scope: category ? "category" : "overall",
    currency: "CNY", rollover_mode: "none", limit_minor: limit, warn_pct: 80, enabled: true, month: "default", updated_at: demoAsOf,
  });
  const budgets: Record<Dataset, BudgetItem[]> = {
    demo: [seededBudget("", 900_000), seededBudget("cat_food", 38_000), seededBudget("cat_shopping", 110_000)], real: [],
  };
  const planningTasks: Record<Dataset, PlanningTask[]> = { real: [], demo: [] };
  const validTaskSubjectKinds = new Set(["goal", "venture", "subscription", "budget", "standalone"]);
  const validTaskPriorities = new Set(["high", "normal", "low"]);
  const parsePreviewDueDate = (raw?: string | null): string | null => {
    if (raw == null) return null;
    const trimmed = String(raw).trim();
    if (!trimmed) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      throw new Error(`YUNSHU_INVALID_ARGUMENT: due_date 日期格式无效（需 YYYY-MM-DD）: "${raw}"`);
    }
    const [y, m, d] = trimmed.split("-").map(Number);
    const dt = new Date(Date.UTC(y!, m! - 1, d!));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) {
      throw new Error(`YUNSHU_INVALID_ARGUMENT: due_date 日期格式无效（需 YYYY-MM-DD）: "${raw}"`);
    }
    return trimmed;
  };
  const requireRealTasksDataset = () => {
    if (dataset === "demo") {
      throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据模式为只读，请切换到真实数据后再执行写操作");
    }
  };
  const categoryName = (id: string) => getManagedCategoryById(id, dataset)?.name ?? PREVIEW_CATEGORY_NAMES[id];
  const budgetStatus = (month: string): BudgetStatusReport => {
    if (!validBudgetMonth(month)) throw new Error("YUNSHU_INVALID_ARGUMENT: 月份必须为 YYYY-MM");
    const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" }).format(new Date());
    const endOfMonth = new Date(`${month}-01T00:00:00Z`);
    endOfMonth.setUTCMonth(endOfMonth.getUTCMonth() + 1, 0);
    const days = endOfMonth.getUTCDate();
    const elapsed = month === today.slice(0, 7) ? Number(today.slice(8)) : month < today ? days : 0;
    const report: BudgetStatusReport = { month, days_in_month: days, days_elapsed: elapsed, days_remaining: days - elapsed,
      estimated_fx_count: 0, overall: null, categories: [], exceeded_count: 0, warning_count: 0 };
    const spent = new Map<string, number>();
    let total = 0;
    for (const row of reportRows(month)) {
      if (row.direction === "income") continue;
      const { minor, estimated } = priceRow(row);
      const amount = row.direction === "refund" ? -minor : minor;
      total += amount;
      const id = row.category_id ?? "uncategorized";
      spent.set(id, (spent.get(id) ?? 0) + amount);
      if (estimated) report.estimated_fx_count++;
    }
    const effective = new Map<string, BudgetItem>();
    for (const b of budgets[dataset]) {
      if (b.month === month || (b.month === "default" && !effective.has(b.category_id))) effective.set(b.category_id, b);
    }
    for (const b of effective.values()) {
      if (!b.enabled) continue;
      const amount = b.scope === "overall" ? total : spent.get(b.category_id) ?? 0;
      const remaining = b.limit_minor - amount;
      const usage = basisPoints(amount, b.limit_minor);
      const status = amount > b.limit_minor ? "exceeded" : usage >= b.warn_pct * 100 ? "warning" : "ok";
      const item: BudgetProgress = { ...b, month, category_name: categoryName(b.category_id) ?? b.category_id,
        carryover_minor: 0, effective_limit_minor: b.limit_minor,
        spent_minor: amount, remaining_minor: remaining, daily_remaining_minor: Math.trunc(Math.max(0, remaining) / Math.max(1, days - elapsed)),
        usage_bp: usage, status };
      if (b.scope === "overall") report.overall = item;
      else report.categories.push(item);
      if (status === "warning") report.warning_count++;
      if (status === "exceeded") report.exceeded_count++;
    }
    report.categories.sort((a, b) => a.category_id.localeCompare(b.category_id));
    return report;
  };

  function ledgerView(q: LedgerPageQuery) {
    const base = snap[dataset]["Ledger.Entries"] as EntriesPage;
    const asOf = q.as_of || base.meta.as_of;
    const combined = [...sessionImportedRows(dataset), ...previewCreatedEntries[dataset], ...base.rows];
    const ids = new Set<string>();
    const unique = combined.filter(row => { if (ids.has(row.entry_id)) return false; ids.add(row.entry_id); return true; });
    const rows = applyCategoryProjections(mergeSessionEntryRows(unique, dataset), dataset);
    const filtered = filterPreviewLedger(rows, q, asOf, name => previewAccountId(name, dataset) ?? resolveAccountIdFromName(name));
    return { filtered, asOf, base };
  }

  const handlers: PreviewHandlers = {
    "Budgets.ListBudgets": () => [...budgets[dataset]].sort((a, b) =>
      b.scope.localeCompare(a.scope) || a.category_id.localeCompare(b.category_id) || a.month.localeCompare(b.month)),
    "Budgets.UpsertBudget": ([raw]): BudgetItem => {
      const req = raw as BudgetUpsertRequest;
      const { scope, category_id: id, month, limit_minor: limit } = req;
      const warn = req.warn_pct === 0 ? 80 : req.warn_pct;
      if (!((scope === "overall" && id === "") || (scope === "category" && id)) ||
        (month !== "default" && !validBudgetMonth(month)) || !Number.isSafeInteger(limit) || limit <= 0 ||
        !Number.isInteger(warn) || warn < 1 || warn > 100) throw new Error("YUNSHU_INVALID_ARGUMENT: 请检查预算范围、月份、限额和提醒阈值");
      if (id && !categoryName(id)) throw new Error("YUNSHU_NOT_FOUND: 找不到指定分类");
      const list = budgets[dataset];
      const existing = list.find(b => b.scope === scope && b.category_id === id && b.month === month);
      const item: BudgetItem = { scope, category_id: id, month, currency: req.currency || "CNY", rollover_mode: req.rollover_mode || "none", limit_minor: limit, warn_pct: warn,
        budget_id: existing?.budget_id ?? `bdg_prev_${++previewSeq}`, enabled: req.enabled ?? existing?.enabled ?? true,
        updated_at: new Date().toISOString() };
      if (existing) Object.assign(existing, item);
      else list.push(item);
      return item;
    },
    "Budgets.DisableBudget": ([id]) => {
      const item = budgets[dataset].find(b => b.budget_id === id);
      if (!item) throw new Error("YUNSHU_NOT_FOUND: 找不到指定预算");
      item.enabled = false;
      item.updated_at = new Date().toISOString();
    },
    "Budgets.BudgetStatus": ([month]) => budgetStatus(String(month)),
    "Budgets.CopyMonthBudgets": ([raw]): CopyMonthBudgetsResult => {
      const { from_month, to_month } = raw as CopyMonthBudgetsRequest;
      return { from_month, to_month, copied_count: 0, skipped_count: 0, items: [] };
    },
    "Tasks.ListTasks": ([rawQuery]): PlanningTask[] => {
      if (dataset === "demo") return [];
      const q = (rawQuery ?? {}) as ListPlanningTasksQuery;
      const kind = String(q.subject_kind ?? "").trim().toLowerCase();
      if (kind && !validTaskSubjectKinds.has(kind)) {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: 不支持的 subject_kind: "${q.subject_kind}"`);
      }
      const sid = String(q.subject_id ?? "").trim();
      const includeArchived = Boolean(q.include_archived);
      return planningTasks[dataset]
        .filter((t) => (includeArchived || t.status === "active") && (!kind || t.subject_kind === kind) && (!sid || t.subject_id === sid))
        .map((t) => ({
          ...t,
          subtasks: t.subtasks.filter((s) => includeArchived || s.status === "active").map((s) => ({ ...s })),
        }));
    },
    "Tasks.CreateTask": ([rawReq]): PlanningTask => {
      requireRealTasksDataset();
      const req = (rawReq ?? {}) as PlanningTaskCreateRequest;
      const kind = String(req.subject_kind ?? "").trim().toLowerCase();
      if (!validTaskSubjectKinds.has(kind)) {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: 不支持的 subject_kind: "${req.subject_kind}"`);
      }
      const title = String(req.title ?? "").trim();
      if (!title || Array.from(title).length > 160) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: 任务标题须为 1 到 160 个字符");
      }
      const priority = String(req.priority ?? "normal").trim().toLowerCase() || "normal";
      if (!validTaskPriorities.has(priority)) {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: 不支持的 priority: "${req.priority}"`);
      }
      const dueDate = parsePreviewDueDate(req.due_date);
      const target = req.target_amount_minor ?? null;
      if (target != null && (!Number.isSafeInteger(target) || target < 0)) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: 目标金额不能为负数");
      }
      const nowIso = new Date().toISOString();
      const sid = String(req.subject_id ?? "").trim();
      const maxOrder = planningTasks[dataset]
        .filter((t) => t.status === "active" && t.subject_kind === kind && t.subject_id === sid)
        .reduce((acc, t) => Math.max(acc, t.sort_order), -1);
      const created: PlanningTask = {
        task_id: `tsk_prev_${++previewSeq}`,
        subject_kind: kind,
        subject_id: sid,
        title,
        notes: String(req.notes ?? "").trim(),
        due_date: dueDate,
        priority,
        starred: Boolean(req.starred),
        done: false,
        completed_at: null,
        target_amount_minor: target,
        status: "active",
        sort_order: maxOrder + 1,
        created_at: nowIso,
        updated_at: nowIso,
        subtasks: [],
      };
      planningTasks[dataset].push(created);
      return created;
    },
    "Tasks.UpdateTask": ([rawTaskID, rawReq]): PlanningTask => {
      requireRealTasksDataset();
      const taskID = String(rawTaskID ?? "").trim();
      const task = planningTasks[dataset].find((t) => t.task_id === taskID);
      if (!task) throw new Error("YUNSHU_NOT_FOUND: 找不到指定任务");
      if (task.status === "archived") throw new Error("YUNSHU_INVALID_ARGUMENT: 已归档的任务不可编辑");
      const req = (rawReq ?? {}) as PlanningTaskUpdateRequest;
      if (req.title != null) {
        const title = String(req.title).trim();
        if (!title || Array.from(title).length > 160) {
          throw new Error("YUNSHU_INVALID_ARGUMENT: 任务标题须为 1 到 160 个字符");
        }
        task.title = title;
      }
      if (req.notes != null) task.notes = String(req.notes).trim();
      if (req.clear_due_date) task.due_date = null;
      else if (req.due_date != null) task.due_date = parsePreviewDueDate(req.due_date);
      if (req.priority != null) {
        const p = String(req.priority).trim().toLowerCase();
        if (!validTaskPriorities.has(p)) throw new Error(`YUNSHU_INVALID_ARGUMENT: 不支持的 priority: "${req.priority}"`);
        task.priority = p;
      }
      if (req.starred != null) task.starred = Boolean(req.starred);
      const nowIso = new Date().toISOString();
      if (req.done != null) {
        if (req.done) {
          if (!task.done || !task.completed_at) task.completed_at = nowIso;
          task.done = true;
        } else {
          task.done = false;
          task.completed_at = null;
        }
      }
      if (req.clear_target) task.target_amount_minor = null;
      else if (req.target_amount_minor != null) {
        if (!Number.isSafeInteger(req.target_amount_minor) || req.target_amount_minor < 0) {
          throw new Error("YUNSHU_INVALID_ARGUMENT: 目标金额不能为负数");
        }
        task.target_amount_minor = req.target_amount_minor;
      }
      task.updated_at = nowIso;
      return { ...task, subtasks: task.subtasks.filter((s) => s.status === "active").map((s) => ({ ...s })) };
    },
    "Tasks.ArchiveTask": ([rawTaskID]) => {
      requireRealTasksDataset();
      const taskID = String(rawTaskID ?? "").trim();
      const task = planningTasks[dataset].find((t) => t.task_id === taskID);
      if (!task) throw new Error("YUNSHU_NOT_FOUND: 找不到指定任务");
      task.status = "archived";
      task.updated_at = new Date().toISOString();
    },
    "Tasks.ClearCompletedTasks": ([rawKind, rawSubjectID]): number => {
      requireRealTasksDataset();
      const kind = String(rawKind ?? "").trim().toLowerCase();
      if (kind && !validTaskSubjectKinds.has(kind)) {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: 不支持的 subject_kind: "${rawKind}"`);
      }
      const sid = String(rawSubjectID ?? "").trim();
      const nowIso = new Date().toISOString();
      let count = 0;
      for (const task of planningTasks[dataset]) {
        if (task.status === "active" && task.done && (!kind || task.subject_kind === kind) && (!sid || task.subject_id === sid)) {
          task.status = "archived";
          task.updated_at = nowIso;
          count++;
        }
      }
      return count;
    },
    "Tasks.AddSubtask": ([rawTaskID, rawReq]): PlanningSubtask => {
      requireRealTasksDataset();
      const taskID = String(rawTaskID ?? "").trim();
      const task = planningTasks[dataset].find((t) => t.task_id === taskID);
      if (!task) throw new Error("YUNSHU_NOT_FOUND: 找不到指定任务");
      if (task.status === "archived") throw new Error("YUNSHU_INVALID_ARGUMENT: 已归档的任务不能新增子任务");
      const req = (rawReq ?? {}) as PlanningSubtaskCreateRequest;
      const title = String(req.title ?? "").trim();
      if (!title || Array.from(title).length > 160) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: 子任务标题须为 1 到 160 个字符");
      }
      const nowIso = new Date().toISOString();
      const maxOrder = task.subtasks.filter((s) => s.status === "active").reduce((acc, s) => Math.max(acc, s.sort_order), -1);
      const sub: PlanningSubtask = {
        subtask_id: `subt_prev_${++previewSeq}`,
        task_id: task.task_id,
        title,
        done: false,
        status: "active",
        sort_order: maxOrder + 1,
        created_at: nowIso,
        updated_at: nowIso,
      };
      task.subtasks.push(sub);
      return sub;
    },
    "Tasks.ToggleSubtask": ([rawTaskID, rawSubID]): PlanningSubtask => {
      requireRealTasksDataset();
      const taskID = String(rawTaskID ?? "").trim();
      const subID = String(rawSubID ?? "").trim();
      const task = planningTasks[dataset].find((t) => t.task_id === taskID);
      if (!task) throw new Error("YUNSHU_NOT_FOUND: 找不到指定任务");
      if (task.status === "archived") throw new Error("YUNSHU_INVALID_ARGUMENT: 已归档的任务不能切换子任务状态");
      const sub = task.subtasks.find((s) => s.subtask_id === subID);
      if (!sub) throw new Error("YUNSHU_NOT_FOUND: 找不到指定子任务");
      if (sub.status === "archived") throw new Error("YUNSHU_INVALID_ARGUMENT: 已归档的子任务不可切换状态");
      sub.done = !sub.done;
      sub.updated_at = new Date().toISOString();
      return { ...sub };
    },
    "Tasks.ArchiveSubtask": ([rawTaskID, rawSubID]) => {
      requireRealTasksDataset();
      const taskID = String(rawTaskID ?? "").trim();
      const subID = String(rawSubID ?? "").trim();
      const task = planningTasks[dataset].find((t) => t.task_id === taskID);
      const sub = task?.subtasks.find((s) => s.subtask_id === subID);
      if (!sub) throw new Error("YUNSHU_NOT_FOUND: 找不到指定子任务");
      sub.status = "archived";
      sub.updated_at = new Date().toISOString();
    },
    "AnnualReview.ExportPNG": ([rawYear, rawTheme]): AnnualReviewPNGExport => {
      const year = Number(rawYear);
      const theme = String(rawTheme);
      return {
        year, theme, filename: "yunshu-annual-review-" + year + "-" + theme + ".png", mime_type: "image/png",
        width: 1080, height: 984, byte_size: 68,
        data_base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        warnings: ["预览模式示例图片"],
      };
    },
    "AnnualReview.Build": ([rawYear]): AnnualReviewReport => {
      const year = Number(rawYear);
      if (!Number.isInteger(year) || year < 1 || year > 9999) throw new Error("YUNSHU_INVALID_ARGUMENT: 年份必须在 1 至 9999 之间");
      const yyyy = String(year).padStart(4, "0");
      const demo = isDemoYear(year);
      const sheet = balanceState[dataset].screen;
      const r: AnnualReviewReport = {
        year, as_of: demo ? `${yyyy}-12-31T23:59:59+08:00` : sheet.meta.as_of,
        total_income_minor: 0, total_expense_minor: 0, reimbursed_minor: 0, net_expense_after_reimb_minor: 0,
        side_venture_tax_rate_bp: 0, estimated_side_tax_minor: 0, net_savings_minor: 0, savings_rate_bp: 0,
        active_months: 0, estimated_fx_count: 0,
        net_worth_minor: sheet.health.find(h => h.key === "now")?.metrics.net_worth_minor ?? 0,
        achieved_goals: [], top_categories: [], top_merchants: [], markdown: "",
        monthly_series: Array.from({ length: 12 }, (_, i) => ({ month: `${yyyy}-${String(i + 1).padStart(2, "0")}`,
          income_minor: 0, expense_minor: 0, net_minor: 0, savings_rate_bp: 0 })),
        ventures: { venture_count: 0, total_revenue_minor: 0, total_cost_minor: 0, total_net_minor: 0,
          top_venture_name: "", top_venture_revenue_minor: 0 },
      };
      const categories = new Map<string, AnnualCategoryRank>();
      const merchants = new Map<string, AnnualMerchantRank>();
      const activeMonths = new Set<string>();
      for (const row of reportRows(yyyy)) {
        const month = r.monthly_series[Number(row.business_date.slice(5, 7)) - 1]!;
        activeMonths.add(month.month);
        const { minor, estimated } = priceRow(row);
        if (estimated) r.estimated_fx_count++;
        if (row.direction === "income") {
          month.income_minor += minor;
          continue;
        }
        const amount = row.direction === "refund" ? -minor : minor;
        month.expense_minor += amount;
        const id = row.category_id || "uncategorized";
        const cat = categories.get(id) ?? { category_id: id, category_name: row.category_name, expense_minor: 0, share_bp: 0, entry_count: 0 };
        cat.expense_minor += amount;
        cat.entry_count++;
        categories.set(id, cat);
        const name = row.merchant_name?.trim();
        if (name) {
          const merchant = merchants.get(name) ?? { merchant: name, expense_minor: 0, entry_count: 0 };
          merchant.expense_minor += amount;
          merchant.entry_count++;
          merchants.set(name, merchant);
        }
      }
      for (const m of r.monthly_series) {
        m.net_minor = m.income_minor - m.expense_minor;
        m.savings_rate_bp = basisPoints(m.net_minor, m.income_minor);
        r.total_income_minor += m.income_minor;
        r.total_expense_minor += m.expense_minor;
      }
      r.active_months = activeMonths.size;
      r.net_savings_minor = r.total_income_minor - r.total_expense_minor;
      r.savings_rate_bp = basisPoints(r.net_savings_minor, r.total_income_minor);
      r.top_categories = [...categories.values()].filter(c => c.expense_minor > 0)
        .sort((a, b) => b.expense_minor - a.expense_minor || a.category_id.localeCompare(b.category_id)).slice(0, 10);
      for (const cat of r.top_categories) cat.share_bp = basisPoints(cat.expense_minor, r.total_expense_minor);
      r.top_merchants = [...merchants.values()].filter(m => m.expense_minor > 0)
        .sort((a, b) => b.expense_minor - a.expense_minor || a.merchant.localeCompare(b.merchant)).slice(0, 10);

      const ventureItems: Pick<VenturePnL, "venture_name" | "revenue_minor" | "cost_minor">[] =
        ventureState[dataset].records.map(v => computePreviewVenturePnL(v, `${yyyy}-01-01`, `${yyyy}-12-31`));
      if (demo) {
        const scale = demoScale(year);
        r.net_worth_minor = Math.round(r.net_worth_minor * scale);
        r.achieved_goals = year === demoYear ? (snap["Planner.Goals"] as GoalsScreen).achieved.map(g => g.name)
          : [year === demoYear - 1 ? "储足六个月应急金" : "攒下旅行基金"];
        const example = deriveDemoVenturePortfolioAnalytics(12, `${demoYear}-12`);
        for (const v of example.venture_totals) {
          const months = example.monthly_series.flatMap(m => m.by_venture.filter(item => item.venture_id === v.venture_id));
          const revenue = Math.round(months.reduce((sum, m) => sum + m.revenue_minor, 0) * scale);
          const cost = Math.round(months.reduce((sum, m) => sum + m.cost_minor, 0) * scale);
          ventureItems.push({ venture_name: v.name, revenue_minor: revenue, cost_minor: cost });
        }
      }
      r.ventures.venture_count = ventureItems.length;
      for (const v of ventureItems) {
        r.ventures.total_revenue_minor += v.revenue_minor;
        r.ventures.total_cost_minor += v.cost_minor;
        if (v.revenue_minor > r.ventures.top_venture_revenue_minor) {
          r.ventures.top_venture_revenue_minor = v.revenue_minor;
          r.ventures.top_venture_name = v.venture_name;
        }
      }
      r.ventures.total_net_minor = r.ventures.total_revenue_minor - r.ventures.total_cost_minor;
      r.markdown = reviewMarkdown(r, dataset === "demo");
      return r;
    },
    "AnnualReview.ListViews": () => previewViews,
    "AnnualReview.RenderChart": ([rawView, rawPeriod, rawTheme, rawFormat, redact]): RenderChartExport => {
      const view = String(rawView).trim().toLowerCase();
      const spec = previewViews.find(item => item.view === view);
      const theme = String(rawTheme ?? "").trim().toLowerCase() || "light";
      const format = String(rawFormat ?? "").trim().toLowerCase() || "png";
      const period = String(rawPeriod ?? "").trim() || demoAsOf.slice(0, 7);
      const annualYear = view === "annual_review" && /^\d{4}$/.test(period);
      if (!spec || !["light", "dark"].includes(theme) || !["svg", "png"].includes(format) || !(annualYear || validBudgetMonth(period))) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: 请检查视图、期间、主题和导出格式");
      }
      const meta = { view, period, theme, format, filename: ["yunshu", view, theme].join("-") + "." + format };
      if (format === "png") {
        const data_base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMwy8wCAAHiAQolu7lWAAAAAElFTkSuQmCC";
        return { ...meta, mime_type: "image/png", width: 1, height: 1, byte_size: atob(data_base64).length,
          data_base64, warnings: ["浏览器预览提供 1×1 PNG 示例图"] };
      }
      const dark = theme === "dark";
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="240" viewBox="0 0 720 240">
        <title>${spec.title}</title><rect width="720" height="240" fill="${dark ? "black" : "white"}"/>
        <g font-family="sans-serif" fill="${dark ? "white" : "black"}">
          <text x="32" y="74" font-size="32">${spec.title}</text>
          <text x="32" y="128" font-size="22">${period} · ${theme}</text>
          <rect x="32" y="160" width="104" height="40" rx="20" opacity="0.15"/>
          <text x="84" y="187" text-anchor="middle" font-size="18">${redact ? "已脱敏" : "未脱敏"}</text>
        </g></svg>`;
      const bytes = new TextEncoder().encode(svg);
      return { ...meta, mime_type: "image/svg+xml", width: 720, height: 240, byte_size: bytes.length,
        data_base64: btoa(String.fromCharCode(...bytes)), warnings: [] };
    },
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
    "Sync.RealtimeStatus": () => realtimeState,
    "Sync.StartRealtime": () => {
      if (realtimeState.running) return realtimeState;
      realtimeState.running = true;
      realtimeState.connected = true;
      realtimeState.last_event_at = new Date().toISOString();
      realtimeState.last_cursor += 1;
      realtimeState.reconnect_attempts = 0;
      return realtimeState;
    },
    "Sync.StopRealtime": () => {
      realtimeState.running = false;
      realtimeState.connected = false;
      return realtimeState;
    },
    "Sync.Conflicts": () => (dataset === "demo" ? [] : syncPreviewConflictsFromStorage()),
    "Sync.AcceptConflicts": ([rawIds]): number => {
      if (dataset === "demo") {
        throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据集不参与同步");
      }
      const list = Array.isArray(rawIds) ? rawIds : [];
      if (list.length === 0) return 0;
      const cleaned: string[] = [];
      const seen = new Set<string>();
      for (const raw of list) {
        const id = String(raw ?? "").trim();
        if (!id) throw new Error("YUNSHU_INVALID_ARGUMENT: conflict_id 不能为空");
        if (seen.has(id)) continue;
        seen.add(id);
        cleaned.push(id);
      }
      const records = syncPreviewConflictsFromStorage();
      const acks = readPreviewConflictAcks();
      const nowIso = new Date().toISOString();
      let updated = 0;
      for (const id of cleaned) {
        const rec = records.find((r) => r.conflict_id === id);
        if (!rec) throw new Error(`YUNSHU_NOT_FOUND: 找不到冲突记录: ${id}`);
        if (rec.status === "accepted") continue;
        if (rec.status !== "recorded") {
          throw new Error(`YUNSHU_INVALID_ARGUMENT: 冲突 ${id} 当前状态为 ${rec.status}，无法变更为 accepted`);
        }
        rec.status = "accepted";
        if (!acks[id]) acks[id] = nowIso;
        updated++;
      }
      if (updated > 0) writePreviewConflictAcks(acks);
      return updated;
    },
    "Sync.ReopenConflicts": ([rawIds]): number => {
      if (dataset === "demo") {
        throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据集不参与同步");
      }
      const list = Array.isArray(rawIds) ? rawIds : [];
      if (list.length === 0) return 0;
      const cleaned: string[] = [];
      const seen = new Set<string>();
      for (const raw of list) {
        const id = String(raw ?? "").trim();
        if (!id) throw new Error("YUNSHU_INVALID_ARGUMENT: conflict_id 不能为空");
        if (seen.has(id)) continue;
        seen.add(id);
        cleaned.push(id);
      }
      const records = syncPreviewConflictsFromStorage();
      const acks = readPreviewConflictAcks();
      let updated = 0;
      for (const id of cleaned) {
        const rec = records.find((r) => r.conflict_id === id);
        if (!rec) throw new Error(`YUNSHU_NOT_FOUND: 找不到冲突记录: ${id}`);
        if (rec.status === "recorded") continue;
        if (rec.status !== "accepted") {
          throw new Error(`YUNSHU_INVALID_ARGUMENT: 冲突 ${id} 当前状态为 ${rec.status}，无法变更为 recorded`);
        }
        rec.status = "recorded";
        delete acks[id];
        updated++;
      }
      if (updated > 0) writePreviewConflictAcks(acks);
      return updated;
    },
    "Sync.OverrideConflictFields": ([rawConflictId, rawChoices]): OverrideConflictResult => {
      if (dataset === "demo") {
        throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据集不参与同步");
      }
      const conflictID = String(rawConflictId ?? "").trim();
      if (!conflictID) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: conflict_id 不能为空");
      }
      const choices = Array.isArray(rawChoices) ? (rawChoices as ConflictFieldChoice[]) : [];
      if (choices.length === 0) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: choices 不能为空");
      }
      const records = syncPreviewConflictsFromStorage();
      const rec = records.find((r) => r.conflict_id === conflictID);
      if (!rec) {
        throw new Error(`YUNSHU_NOT_FOUND: 找不到冲突记录: ${conflictID}`);
      }
      const localMap =
        rec.local_snapshot && typeof rec.local_snapshot === "object" && !Array.isArray(rec.local_snapshot)
          ? ({ ...(rec.local_snapshot as Record<string, unknown>) })
          : {};
      const remoteMap =
        rec.remote_snapshot && typeof rec.remote_snapshot === "object" && !Array.isArray(rec.remote_snapshot)
          ? ({ ...(rec.remote_snapshot as Record<string, unknown>) })
          : {};
      const mergedMap =
        rec.merged_snapshot && typeof rec.merged_snapshot === "object" && !Array.isArray(rec.merged_snapshot)
          ? ({ ...(rec.merged_snapshot as Record<string, unknown>) })
          : {};
      for (const ch of choices) {
        const field = String(ch?.field ?? "").trim();
        const side = String(ch?.side ?? "").trim().toLowerCase();
        if (!field || (side !== "local" && side !== "remote")) {
          throw new Error("YUNSHU_INVALID_ARGUMENT: 无效的字段覆盖参数");
        }
        const sourceMap = side === "local" ? localMap : remoteMap;
        if (field in sourceMap) {
          mergedMap[field] = sourceMap[field];
        } else {
          delete mergedMap[field];
        }
        const fc = rec.conflicting_fields.find((item) => item.field === field);
        if (fc) {
          fc.winner = side;
          if (side === "local") {
            fc.winning_value = fc.local_value;
            fc.losing_value = fc.remote_value;
          } else {
            fc.winning_value = fc.remote_value;
            fc.losing_value = fc.local_value;
          }
        }
      }
      const nextRev = Math.max(rec.resolved_revision, rec.server_revision) + 1;
      rec.resolved_revision = nextRev;
      mergedMap.revision = nextRev;
      rec.merged_snapshot = mergedMap;
      rec.status = "overridden";
      rec.audit_id = `aud_sync_override_${++previewSeq}`;
      overriddenConflictIds.add(conflictID);
      const acks = readPreviewConflictAcks();
      if (acks[conflictID]) {
        delete acks[conflictID];
        writePreviewConflictAcks(acks);
      }
      return {
        conflict_id: rec.conflict_id,
        entity_type: rec.entity_type,
        entity_id: rec.entity_id,
        resolved_revision: rec.resolved_revision,
        status: "overridden",
        audit_id: rec.audit_id,
        conflict: structuredClone(rec),
      };
    },
    "Sync.ListDevices": (): HubDevice[] => (dataset === "demo" ? [] : structuredClone(previewHubDevices)),
    "Sync.RevokeDevice": ([rawDeviceId]): void => {
      if (dataset === "demo") {
        throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据集不参与同步");
      }
      const id = String(rawDeviceId ?? "").trim();
      if (!id || id === "." || id === ".." || id.includes("/") || id.includes("\\") || id.includes("..")) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: device_id 无效");
      }
      const dev = previewHubDevices.find((d) => d.device_id === id);
      if (!dev) {
        throw new Error(`YUNSHU_NOT_FOUND: device not found: ${id}`);
      }
      const nowIso = new Date().toISOString();
      dev.status = "revoked";
      dev.revoked_at = nowIso;
      for (const s of previewHubSessions) {
        if (s.device_id === id && s.status === "active") {
          s.status = "revoked";
          s.revoked_at = nowIso;
        }
      }
    },
    "Sync.ListSessions": (): HubSession[] => (dataset === "demo" ? [] : structuredClone(previewHubSessions)),
    "Sync.RevokeSession": ([rawSessionId]): void => {
      if (dataset === "demo") {
        throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据集不参与同步");
      }
      const id = String(rawSessionId ?? "").trim();
      if (!id) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: session_id 不能为空");
      }
      const sess = previewHubSessions.find((s) => s.session_id === id);
      if (!sess) {
        throw new Error(`YUNSHU_NOT_FOUND: session not found: ${id}`);
      }
      sess.status = "revoked";
      sess.revoked_at = new Date().toISOString();
    },
    "SyncHub.Status": (): HubStatus => cloneSyncHubStatus(),
    "SyncHub.PairingURI": (): PairingInfo => {
      const payload = { v: 1, hub_url: "http://127.0.0.1:8787", hub_name: "Yunshu LAN Hub" };
      const data = btoa(JSON.stringify(payload)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
      return { running: syncHubState.running, uri: pairingPrefix + data, payload };
    },
    "SyncHub.PairingQR": ([rawUri]): PairingQRCode => {
      const trimmed = String(rawUri ?? "").trim();
      if (!trimmed) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: pairing URI must not be empty");
      }
      const lower = trimmed.toLowerCase();
      if (lower.startsWith("tg:") || lower.startsWith("yunshu-proxy:")) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: proxy URI schemes are not permitted for sync pairing QR");
      }
      parsePreviewPairingURI(trimmed);
      const modules = buildPreviewPairingQRMatrix(trimmed);
      return {
        uri: trimmed,
        size: modules.length,
        modules,
      };
    },
    "SyncHub.ParsePairingURI": ([raw]) => parsePreviewPairingURI(String(raw)),
    "SyncHub.TestConnection": ([url]): HubHealthProbe => ({
      reachable: true, hub_url: String(url), version: "1.5.0", latency_ms: 4,
    }),
    "SyncHub.ScanLAN": ([req]) => scanPreviewLAN((req ?? {}) as ScanLANRequest),
    "SyncHub.CreatePairingCode": (): PairingCodeSession => {
      const now = Date.now();
      const code = String(nextPairingCode++ % 1_000_000).padStart(6, "0");
      pairingCodeSession = {
        code, formatted: code.slice(0, 3) + "-" + code.slice(3),
        hub_url: syncHubState.reachable_urls.at(-1) ?? "http://10.10.31.37:8787", fingerprint: "9f2a1c8e",
        created_at: new Date(now).toISOString(), expires_at: new Date(now + 300_000).toISOString(), used: false,
      };
      return pairingCodeSession;
    },
    "SyncHub.SubmitPairingCode": ([rawCode, deviceName, clientIP]): PendingPairingRequest => {
      const code = String(rawCode ?? "").replace(/[\s-]/g, "");
      if (!pairingCodeSession || pairingCodeSession.used || Date.parse(pairingCodeSession.expires_at) <= Date.now() || code !== pairingCodeSession.code) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: 配对码无效、已使用或已过期");
      }
      const request: PendingPairingRequest = {
        request_id: "pair_prev_" + ++previewSeq, code, device_name: String(deviceName ?? "").trim(), client_ip: String(clientIP ?? "").trim(),
        fingerprint: pairingCodeSession.fingerprint, state: "pending",
        created_at: new Date().toISOString(), expires_at: pairingCodeSession.expires_at,
      };
      pairingCodeSession.used = true;
      pendingPairings.unshift(request);
      return request;
    },
    "SyncHub.ListPendingPairings": () => pendingPairings.filter(item => Date.parse(item.expires_at) > Date.now()),
    "SyncHub.ApprovePairing": ([id]) => decidePairing(id, "approved"),
    "SyncHub.RejectPairing": ([id]) => decidePairing(id, "rejected"),
    "SyncHub.Start": ([rawAddr]): HubStatus => {
      const addr = String(rawAddr ?? "").trim() || syncHubState.listen_addr || "0.0.0.0:8787";
      syncHubState.running = true;
      syncHubState.listen_addr = addr;
      syncHubState.bound_addr = addr;
      syncHubState.reachable_urls = buildPreviewHubUrls(addr);
      syncHubState.started_at = new Date().toISOString();
      syncHubState.device_count = Math.max(syncHubState.device_count, 1);
      syncHubState.user_count = Math.max(syncHubState.user_count, 1);
      syncHubState.last_error = undefined;
      return cloneSyncHubStatus();
    },
    "SyncHub.Stop": (): HubStatus => {
      syncHubState.running = false;
      syncHubState.bound_addr = "";
      syncHubState.reachable_urls = [];
      syncHubState.started_at = "";
      syncHubState.last_error = undefined;
      return cloneSyncHubStatus();
    },
    "SyncHub.SetAutoStart": ([rawEnabled, rawAddr]): HubStatus => {
      syncHubState.auto_start = Boolean(rawEnabled);
      const addr = String(rawAddr ?? "").trim();
      if (addr) {
        syncHubState.listen_addr = addr;
      }
      return cloneSyncHubStatus();
    },
    "SyncProxy.Config": (): ProxyConfigView => toProxyConfigView(),
    "SyncProxy.UpdateSettings": ([rawReq]): ProxyConfigView => {
      const req = (rawReq ?? {}) as UpdateProxySettingsRequest;
      const activeID = String(req.active_profile_id ?? "").trim();
      if (activeID && !syncProxyState.profiles.some((p) => p.id === activeID)) {
        throw new Error("YUNSHU_NOT_FOUND: proxy profile not found");
      }
      const bypass = normalizePreviewBypassHosts(req.bypass_hosts);
      syncProxyState.enabled = Boolean(req.enabled);
      syncProxyState.active_profile_id = activeID;
      syncProxyState.bypass_private_lan = Boolean(req.bypass_private_lan);
      syncProxyState.bypass_hosts = bypass;
      syncProxyState.proxy_for_lan_hub = Boolean(req.proxy_for_lan_hub);
      syncProxyState.updated_at = new Date().toISOString();
      return toProxyConfigView();
    },
    "SyncProxy.SaveProfile": ([rawReq]): ProxyConfigView => {
      const req = (rawReq ?? {}) as SaveProxyProfileRequest;
      const name = String(req.name ?? "").trim();
      if (!name) throw new Error("YUNSHU_INVALID_ARGUMENT: proxy profile name is required");
      if (Array.from(name).length > 64) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: proxy profile name exceeds 64 characters");
      }
      const type = String(req.type ?? "").trim().toLowerCase() as ProxyType;
      if (!["direct", "socks5", "http", "https"].includes(type)) {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: unsupported proxy type "${type}"`);
      }
      const host = normalizePreviewProxyHost(String(req.host ?? ""));
      const port = Number(req.port ?? 0);
      if (type === "direct") {
        if (!Number.isInteger(port) || port < 0 || port > 65535) {
          throw new Error("YUNSHU_INVALID_ARGUMENT: proxy port must be between 1 and 65535");
        }
      } else {
        if (!host) throw new Error("YUNSHU_INVALID_ARGUMENT: proxy host is required");
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
          throw new Error("YUNSHU_INVALID_ARGUMENT: proxy port must be between 1 and 65535");
        }
      }
      const nowIso = new Date().toISOString();
      const reqID = String(req.id ?? "").trim();
      const idx = reqID ? syncProxyState.profiles.findIndex((p) => p.id === reqID) : -1;
      const existing = idx >= 0 ? syncProxyState.profiles[idx]! : null;
      const id = existing?.id ?? (reqID || `px_prev_${++previewSeq}`);
      let nextPassword = existing?.password ?? "";
      if (req.clear_password) nextPassword = "";
      else if (req.password) nextPassword = String(req.password);
      const saved: PreviewProxyProfile = {
        id,
        name,
        type,
        host,
        port,
        username: String(req.username ?? "").trim() || undefined,
        has_password: Boolean(nextPassword),
        password: nextPassword,
        created_at: existing?.created_at ?? nowIso,
        updated_at: nowIso,
      };
      if (idx >= 0) {
        syncProxyState.profiles[idx] = saved;
      } else {
        syncProxyState.profiles.push(saved);
      }
      if (req.set_active || !syncProxyState.active_profile_id) {
        syncProxyState.active_profile_id = saved.id;
      }
      syncProxyState.updated_at = nowIso;
      return toProxyConfigView();
    },
    "SyncProxy.DeleteProfile": ([rawID]): ProxyConfigView => {
      const targetID = String(rawID ?? "").trim();
      if (!targetID) throw new Error("YUNSHU_NOT_FOUND: proxy profile not found");
      const idx = syncProxyState.profiles.findIndex((p) => p.id === targetID);
      if (idx < 0) throw new Error("YUNSHU_NOT_FOUND: proxy profile not found");
      syncProxyState.profiles.splice(idx, 1);
      if (syncProxyState.active_profile_id === targetID) {
        syncProxyState.active_profile_id = "";
        syncProxyState.enabled = false;
      }
      syncProxyState.updated_at = new Date().toISOString();
      return toProxyConfigView();
    },
    "SyncProxy.TestConnection": ([rawReq]): ProxyTestResult => {
      const req = (rawReq ?? {}) as TestProxyRequest;
      let enabled = syncProxyState.enabled;
      let activeID = syncProxyState.active_profile_id;
      const reqID = String(req.profile_id ?? "").trim();
      if (reqID) {
        if (!syncProxyState.profiles.some((p) => p.id === reqID)) {
          throw new Error("YUNSHU_NOT_FOUND: proxy profile not found");
        }
        enabled = true;
        activeID = reqID;
      }
      const active = syncProxyState.profiles.find((p) => p.id === activeID);
      const targetURL = String(req.target_url ?? "").trim();
      if (!targetURL) {
        if (enabled && active) {
          if (active.type === "direct") {
            return {
              ok: true,
              route_decision: "direct",
              target_host: "",
              proxy_summary: "direct",
              latency_ms: 4,
            };
          }
          const portOffset = Number.isFinite(active.port) && active.port > 0 ? active.port % 17 : 0;
          return {
            ok: true,
            route_decision: "proxy",
            target_host: active.host,
            proxy_summary: formatProxySummary(active),
            latency_ms: 12 + portOffset,
          };
        }
        return {
          ok: false,
          route_decision: "direct",
          target_host: "",
          latency_ms: 0,
          error: "请配置同步服务器地址或输入测试目标 URL",
        };
      }
      let parsed: URL;
      try {
        parsed = new URL(targetURL);
      } catch {
        return {
          ok: false,
          route_decision: "",
          target_host: "",
          latency_ms: 0,
          error: "target URL must be a valid http:// or https:// URL",
        };
      }
      if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname) {
        return {
          ok: false,
          route_decision: "",
          target_host: "",
          latency_ms: 0,
          error: "target URL must be a valid http:// or https:// URL",
        };
      }
      const targetHost = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
      if (req.for_lan_hub && !syncProxyState.proxy_for_lan_hub) {
        return {
          ok: true,
          route_decision: "direct_bypass",
          target_host: targetHost,
          status_code: 200,
          latency_ms: 4,
        };
      }
      if (!enabled || !active || active.type === "direct") {
        return {
          ok: true,
          route_decision: "direct",
          target_host: targetHost,
          ...(active ? { proxy_summary: formatProxySummary(active) } : {}),
          status_code: 200,
          latency_ms: 12,
        };
      }
      const proxySummary = formatProxySummary(active);
      if (matchPreviewBypassHost(parsed.hostname, syncProxyState.bypass_hosts, syncProxyState.bypass_private_lan)) {
        return {
          ok: true,
          route_decision: "direct_bypass",
          target_host: targetHost,
          proxy_summary: proxySummary,
          status_code: 200,
          latency_ms: 4,
        };
      }
      return {
        ok: true,
        route_decision: "proxy",
        target_host: targetHost,
        proxy_summary: proxySummary,
        status_code: 200,
        latency_ms: 28,
      };
    },
    "SyncProxy.RelayAuthRequest": ([rawReq]): RelayResponse => {
      const req = (rawReq ?? {}) as RelayRequest;
      const method = String(req.method ?? "").trim().toUpperCase();
      if (method !== "GET" && method !== "POST") {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: relay method "${req.method ?? ""}" is not allowed`);
      }
      const rawURL = String(req.url ?? "").trim();
      if (!rawURL) throw new Error("YUNSHU_INVALID_ARGUMENT: relay URL is required");
      let parsed: URL;
      try {
        parsed = new URL(rawURL);
      } catch {
        throw new Error("YUNSHU_INVALID_ARGUMENT: invalid relay URL");
      }
      if (!["http:", "https:"].includes(parsed.protocol) || !parsed.hostname) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: relay URL scheme or hostname is not allowed");
      }
      if (parsed.username || parsed.password) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: relay URL must not embed credentials");
      }
      if (parsed.pathname.includes("..")) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: relay URL path must not contain traversal segments");
      }
      if (!parsed.pathname.startsWith("/v1/auth/") && parsed.pathname !== "/v1/sync/state") {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: relay URL path "${parsed.pathname}" is outside the allowlist`);
      }
      const bodyStr = String(req.body ?? "");
      if (new TextEncoder().encode(bodyStr).length > 65536) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: relay request body exceeds 65536 bytes");
      }
      return {
        status_code: 200,
        content_type: "application/json",
        body: parsed.pathname === "/v1/sync/state"
          ? JSON.stringify({ server_seq: 0, preview: true })
          : JSON.stringify({ ok: true, preview: true }),
      };
    },
    "Ledger.Today": () => snap[dataset]["Ledger.Today"],
    "LedgerEnvelope.Today": todayEnvelope,
    "Ledger.QueryEntriesPage": ([query]) => {
      const q = (query ?? {}) as LedgerPageQuery;
      const { filtered, asOf } = ledgerView(q);
      return previewEntriesPage(filtered, q, asOf);
    },
    "Ledger.EntriesSummary": ([query]) => {
      const q = (query ?? {}) as LedgerPageQuery;
      const { filtered, asOf, base } = ledgerView(q);
      const screen = snap[dataset]["Ledger.Today"] as TodayScreen;
      const loadedFrom = base.rows.length && base.rows.length <= 60 ? base.rows.map(r => r.business_date).sort()[0] ?? null : null;
      return previewEntriesSummary(filtered, q, asOf, screen.data.source_coverage.sources, loadedFrom);
    },
    "Ledger.Entries": () => {
      const base = snap[dataset]["Ledger.Entries"] as EntriesPage;
      if (previewCreatedEntries[dataset].length === 0) return base;
      return { ...base, rows: [...previewCreatedEntries[dataset], ...(base?.rows ?? [])] };
    },
    "Ledger.CreateEntry": ([rawReq]): WriteResult => {
      const req = (rawReq ?? {}) as WriteRequest;
      const key = String(req.idempotency_key ?? "").trim();
      if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");
      if (!req.amount_minor || !Number.isSafeInteger(req.amount_minor) || req.amount_minor <= 0) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: 金额必须为正整数");
      }
      const fp = JSON.stringify({ ...req, idempotency_key: "" });
      const hit = entryWriteIdempotency[dataset].get(`create:${key}`);
      if (hit) {
        if (hit.fp !== fp) {
          throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已被用于另一笔不同请求");
        }
        return { ...(hit.result as WriteResult), idempotent_replay: true };
      }
      const seq = ++previewSeq;
      const nowIso = new Date().toISOString();
      const currency = String(req.currency ?? "CNY").trim().toUpperCase() || "CNY";
      if (!isValidFxCurrency(currency)) {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: 不支持的币种 "${currency}"`);
      }
      const businessDate = String(req.occurred_at ?? nowIso).slice(0, 10);
      const occurredAt = req.occurred_at?.includes("T") ? req.occurred_at : `${businessDate}T12:00:00+08:00`;
      const entryId = `led_prev_${seq}`;
      const direction = req.direction || (req.is_refund ? "refund" : "expense");
      const categoryId = req.category_id?.trim() || null;

      let stlFields: Partial<EntryRow> = {};
      if (req.settlement) {
        const applied = applyPreviewEntrySettlement(
          dataset,
          entryId,
          req.amount_minor,
          currency,
          businessDate,
          req.settlement,
          nowIso,
        );
        stlFields = {
          settlement_currency: applied.settlement.settlement_currency,
          settlement_amount_minor: applied.settlement.settlement_amount_minor,
          settlement_mode: applied.settlement.settlement_mode,
          settlement_date: applied.settlement.settlement_date,
          effective_rate_num: applied.settlement.effective_rate_num,
          effective_rate_den: applied.settlement.effective_rate_den,
          ...(applied.settlement.fx_snapshot_id ? { fx_snapshot_id: applied.settlement.fx_snapshot_id } : {}),
          ...(applied.settlement.rate_ref ? { settlement_rate_ref: applied.settlement.rate_ref } : {}),
        };
      }

      const row: EntryRow = {
        entry_id: entryId,
        business_date: businessDate,
        occurred_at: occurredAt,
        merchant_name: req.merchant_name?.trim() || null,
        category_id: categoryId,
        category_name: categoryId ? (PREVIEW_CATEGORY_NAMES[categoryId] ?? categoryId) : "未归类",
        account_name: req.account_id || `手工记账账户 (${currency})`,
        amount_minor: req.amount_minor,
        currency,
        direction,
        status: req.status || "pending",
        pending_reason: req.pending_reason || "missing_evidence",
        source_ref_count: 1 + (req.evidence_refs?.length ?? 0),
        revision: 1,
        ...stlFields,
      };
      previewCreatedEntries[dataset].unshift(row);

      const entrySnap: EntrySnapshot = {
        entry_id: entryId,
        occurred_at: occurredAt,
        business_date: businessDate,
        amount_minor: row.amount_minor,
        currency,
        direction,
        account_id: req.account_id || "acct_manual_cny",
        category_id: categoryId,
        merchant_name: row.merchant_name,
        note: req.note?.trim() || null,
        status: row.status,
        pending_reason: row.pending_reason,
        confirmed_at: null,
        excluded_reason: null,
        voided_at: null,
        void_reason: null,
        dedupe_key: `dedupe_${seq}`,
        import_batch_id: null,
        lineage_id: `lin_${seq}`,
        external_ref: req.external_ref ?? null,
        source_id: `src_manual_${businessDate}`,
        revision: 1,
        source_refs: [`src_manual_${businessDate}`],
        updated_at: nowIso,
        ...stlFields,
      };
      const result: WriteResult = {
        entry_id: entryId,
        status: row.status,
        revision: 1,
        audit_id: `aud_ent_${seq}`,
        after_hash: `sha256:ent_${seq}`,
        event_hash: `sha256:ent_ev_${seq}`,
        change_id: `chg_ent_${seq}`,
        change_seq: seq,
        occurred_at: nowIso,
        idempotent_replay: false,
        entry: entrySnap,
      };
      entryWriteIdempotency[dataset].set(`create:${key}`, { fp, result });
      return result;
    },
    "Ledger.ListEntrySettlements": ([rawEntryId]): EntrySettlement[] => {
      const entryId = String(rawEntryId ?? "").trim();
      return settlementState[dataset][entryId] ?? [];
    },
    "Ledger.RecordEntrySettlement": ([rawEntryId, rawReq]): EntrySettlementWriteResult => {
      if (dataset === "demo") {
        throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据模式为只读，请切换到真实数据后再录入人民币结算");
      }
      const entryId = String(rawEntryId ?? "").trim();
      const req = (rawReq ?? {}) as EntrySettlementWriteRequest;
      const key = String(req.idempotency_key ?? "").trim();
      if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: 写操作必须提供 idempotency_key");
      const fp = JSON.stringify({ entryId, ...req, idempotency_key: "" });
      const hit = entryWriteIdempotency[dataset].get(`settle:${key}`);
      if (hit) {
        if (hit.fp !== fp) {
          throw new Error("YUNSHU_IDEMPOTENCY_CONFLICT: 相同 idempotency_key 已被用于另一笔不同请求");
        }
        return { ...(hit.result as EntrySettlementWriteResult), idempotent_replay: true };
      }
      const baseRows = (snap[dataset]["Ledger.Entries"] as EntriesPage | undefined)?.rows ?? [];
      const row = previewCreatedEntries[dataset].find((r) => r.entry_id === entryId)
        ?? baseRows.find((r) => r.entry_id === entryId);
      if (!row) {
        throw new Error(`YUNSHU_NOT_FOUND: 找不到账目 ${entryId}`);
      }
      if (row.status === "voided") {
        throw new Error("YUNSHU_INVALID_ARGUMENT: 已作废账目不能登记结算");
      }
      const nowIso = new Date().toISOString();
      const applied = applyPreviewEntrySettlement(
        dataset,
        entryId,
        row.amount_minor,
        row.currency,
        row.business_date,
        req,
        nowIso,
      );
      row.settlement_currency = applied.settlement.settlement_currency;
      row.settlement_amount_minor = applied.settlement.settlement_amount_minor;
      row.settlement_mode = applied.settlement.settlement_mode;
      row.settlement_date = applied.settlement.settlement_date;
      row.effective_rate_num = applied.settlement.effective_rate_num;
      row.effective_rate_den = applied.settlement.effective_rate_den;
      row.fx_snapshot_id = applied.settlement.fx_snapshot_id;
      row.settlement_rate_ref = applied.settlement.rate_ref;
      const seq = ++previewSeq;
      const result: EntrySettlementWriteResult = {
        settlement_id: applied.settlement.settlement_id,
        entry_id: entryId,
        audit_id: applied.settlement.audit_id,
        after_hash: `sha256:stl_${seq}`,
        event_hash: `sha256:stl_ev_${seq}`,
        change_id: `chg_stl_${seq}`,
        change_seq: seq,
        occurred_at: nowIso,
        idempotent_replay: false,
        settlement: applied.settlement,
        ...(applied.snapshot ? { snapshot: applied.snapshot } : {}),
      };
      entryWriteIdempotency[dataset].set(`settle:${key}`, { fp, result });
      return result;
    },
    "Planner.Goals": () => snap["Planner.Goals"],
    "Goals.ListGoals": ([rawQuery]): ListGoalsPayload => {
      const q = (rawQuery ?? {}) as ListGoalsQuery;
      const goalStatus = (q.status ?? "all").trim();
      const limit = q.limit && q.limit > 0 ? Math.trunc(q.limit) : 200;
      const rawGoals =
        dataset === "demo"
          ? ((snap["Planner.Goals"] as { goals?: Goal[] } | undefined)?.goals ?? [])
          : [];
      const items: GoalSnapshot[] = rawGoals.map((g) => ({
        goal_id: g.goal_id,
        name: g.name,
        currency: g.currency || "CNY",
        target_date: g.target_date,
        funds_needed_by: g.funds_needed_by,
        funds_needed_reason: g.lead_reason || null,
        target_amount_minor: g.target_amount_minor ?? null,
        priority_rank: g.priority_rank,
        status: "active",
        source_id: null,
        revision: 1,
        updated_at: null,
      }));
      const filtered =
        goalStatus && goalStatus !== "all" ? items.filter((g) => g.status === goalStatus) : items;
      return {
        items: filtered.slice(0, limit),
        total: filtered.length,
      };
    },
    "BalanceSheet.Snapshot": () => {
      recomputePreviewBalance(dataset);
      return balanceState[dataset].screen;
    },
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
      const demoEvents: AuditEntry[] = [
        ...agentAuthState.auditEvents,
        ...sampleRows.map((r, idx) => ({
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
        })),
      ];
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
    "Importer.DetectCSV": ([rawContent]) => detectCsvTemplateLocal(String(rawContent ?? "")),
    "Importer.DetectBase64Spreadsheet": ([rawName, rawBase64]) => {
      const name = String(rawName ?? "").trim();
      const b64 = String(rawBase64 ?? "").trim();
      if (!b64) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: base64 数据不能为空");
      }
      throw new Error(
        `YUNSHU_UNSUPPORTED: 浏览器预览模式暂不可解析原生 .xlsx 表格${name ? `（${name}）` : ""}，请在 macOS 桌面端「云枢.app」使用离线 Excel 导入，或先导出为 .csv。`,
      );
    },
    "Importer.ParseXLSXToCSVBase64": () => {
      throw new Error(
        "YUNSHU_UNSUPPORTED: 浏览器预览模式暂不可解析原生 .xlsx 工作簿，请在 macOS 桌面端「云枢.app」中使用，或先导出为 .csv。",
      );
    },
    "Importer.RecognizeReceiptBase64": () => {
      const res: ReceiptOCRResult = {
        supported: false,
        engine: "unsupported",
        raw_text: "",
        lines: [],
        amount_minor: null,
        currency: "",
        merchant_name: "",
        occurred_date: "",
        confidence: 0,
        warnings: [
          "浏览器预览模式暂不可调用本机 Apple Vision OCR，请在 macOS 桌面端「云枢.app」使用离线票据识别。",
        ],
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
      const bs = balanceState[dataset].screen;
      const targetId = String(assetId);
      const nextVal = Math.max(0, Math.trunc(Number(marketValueMinor) || 0));
      const nextDate = String(valuationAt || bs.meta.as_of.slice(0, 10));
      const nextSource = String(source || "manual_checkin");
      let updatedAsset = bs.assets[0];
      bs.assets = bs.assets.map((a) => {
        if (a.asset_id !== targetId) return a;
        const cur = (a.currency || "CNY").toUpperCase();
        const fx = cur === "CNY" ? null : fxState[dataset].find((f) => f.base_currency === cur && f.quote_currency === "CNY");
        const cnyVal = cur === "CNY" ? nextVal : fx ? (convertMinorBigInt(nextVal, cur, "CNY", fx.rate_num, fx.rate_den) ?? 0) : 0;
        updatedAsset = {
          ...a,
          market_value_minor: cnyVal,
          ...(cur !== "CNY" ? { original_value_minor: nextVal } : {}),
          valuation_at: nextDate,
          valuation_source: nextSource,
          valuation_status: cur !== "CNY" && !fx ? "unavailable" : "observed",
          stale_days: 0,
        };
        return updatedAsset;
      });
      recomputePreviewBalance(dataset);
      return updatedAsset;
    },
    "BalanceSheet.RecordValuationCheckin": ([rawReq]) => {
      const req = rawReq as ValuationCheckinRequest;
      const bs = balanceState[dataset].screen;
      const targetId = String(req.asset_id);
      const existing = bs.assets.find((a) => a.asset_id === targetId);
      if (!existing) throw new Error(`YUNSHU_NOT_FOUND: 找不到资产 ${targetId}`);
      const nextVal = Math.max(0, Math.trunc(Number(req.market_value_minor) || 0));
      const nextDate = String(req.valuation_at || bs.meta.as_of.slice(0, 10));
      const nextSource = String(req.valuation_source || "manual_checkin");
      const cur = (existing.currency || "CNY").toUpperCase();
      const fx = cur === "CNY" ? null : fxState[dataset].find((f) => f.base_currency === cur && f.quote_currency === "CNY");
      const cnyVal = cur === "CNY" ? nextVal : fx ? (convertMinorBigInt(nextVal, cur, "CNY", fx.rate_num, fx.rate_den) ?? 0) : 0;
      const updatedAsset: AssetValuation = {
        ...existing,
        market_value_minor: cnyVal,
        ...(cur !== "CNY" ? { original_value_minor: nextVal, fx_rate_num: fx?.rate_num, fx_rate_den: fx?.rate_den } : {}),
        valuation_at: nextDate,
        valuation_source: nextSource,
        valuation_status: cur !== "CNY" && !fx ? "unavailable" : "observed",
        stale_days: 0,
      };
      bs.assets = bs.assets.map((a) => (a.asset_id === targetId ? updatedAsset : a));
      const seq = ++previewSeq;
      const valuationId = `val_prev_${seq}`;
      const histItem: ValuationHistoryItem = {
        valuation_id: valuationId,
        asset_id: targetId,
        market_value_minor: nextVal,
        currency: cur,
        ...(cur === "CNY" || fx ? { cny_equivalent_minor: cnyVal } : {}),
        ...(fx ? { fx_rate_num: fx.rate_num, fx_rate_den: fx.rate_den } : {}),
        valuation_at: nextDate,
        valuation_source: nextSource,
        note: req.note ?? "",
        recorded_at: new Date().toISOString(),
      };
      balanceState[dataset].history[targetId] = [histItem, ...(balanceState[dataset].history[targetId] ?? [])];
      if (bs.net_worth_series.length > 0) {
        const last = bs.net_worth_series[bs.net_worth_series.length - 1]!;
        last.checkin_ids = [...(last.checkin_ids ?? []), valuationId];
      }
      recomputePreviewBalance(dataset);
      const res: ValuationCheckinResult = {
        asset: updatedAsset,
        valuation_id: valuationId,
        audit_id: `aud_val_${seq}`,
      };
      return res;
    },
    "BalanceSheet.ListValuationHistory": ([assetId]) => {
      const id = String(assetId || "");
      if (!id) {
        return Object.values(balanceState[dataset].history).flat();
      }
      return balanceState[dataset].history[id] ?? [];
    },
    "BalanceSheet.CreateAsset": ([rawReq]) => {
      const req = rawReq as AssetCreateRequest;
      const bs = balanceState[dataset].screen;
      const seq = ++previewSeq;
      const assetId = `ast_prev_${seq}`;
      const valuationId = `val_prev_${seq}`;
      const cur = (req.currency || "CNY").toUpperCase();
      const origVal = Math.max(0, Math.trunc(Number(req.market_value_minor) || 0));
      const fx = cur === "CNY" ? null : fxState[dataset].find((f) => f.base_currency === cur && f.quote_currency === "CNY");
      const cnyVal = cur === "CNY" ? origVal : fx ? (convertMinorBigInt(origVal, cur, "CNY", fx.rate_num, fx.rate_den) ?? 0) : 0;
      const origCost = req.cost_minor ?? undefined;
      const cnyCost =
        origCost == null
          ? null
          : cur === "CNY"
            ? origCost
            : fx
              ? convertMinorBigInt(origCost, cur, "CNY", fx.rate_num, fx.rate_den)
              : null;
      const valDate = req.valuation_at || bs.meta.as_of.slice(0, 10);
      const asset: AssetValuation = {
        asset_id: assetId,
        name: req.name.trim(),
        ...(req.asset_type ? { asset_type: req.asset_type } : {}),
        ...(req.account_id ? { account_id: req.account_id } : {}),
        asset_class: req.asset_class,
        liquidity: req.liquidity || "T+1",
        market_value_minor: cnyVal,
        cost_minor: cnyCost,
        ...(origCost != null ? { original_cost_minor: origCost } : {}),
        valuation_source: req.valuation_source || "statement",
        valuation_at: valDate,
        stale_after_days: req.stale_after_days ?? null,
        stale_days: 0,
        valuation_status: cur !== "CNY" && !fx ? "unavailable" : "observed",
        goal_id: req.goal_id ?? null,
        auto_inflow_minor: req.auto_inflow_minor ?? null,
        currency: cur,
        ...(cur !== "CNY" ? { original_value_minor: origVal, fx_rate_num: fx?.rate_num, fx_rate_den: fx?.rate_den } : {}),
        ...(req.note ? { note: req.note } : {}),
      };
      bs.assets = [...bs.assets, asset];
      balanceState[dataset].history[assetId] = [
        {
          valuation_id: valuationId,
          asset_id: assetId,
          market_value_minor: origVal,
          currency: cur,
          ...(cur === "CNY" || fx ? { cny_equivalent_minor: cnyVal } : {}),
          ...(fx ? { fx_rate_num: fx.rate_num, fx_rate_den: fx.rate_den } : {}),
          valuation_at: valDate,
          valuation_source: asset.valuation_source,
          note: req.note ?? "",
          recorded_at: new Date().toISOString(),
        },
      ];
      recomputePreviewBalance(dataset);
      const res: AssetWriteResult = {
        asset,
        valuation_id: valuationId,
        audit_id: `aud_ast_${seq}`,
        change_id: `chg_ast_${seq}`,
      };
      return res;
    },
    "BalanceSheet.UpdateAsset": ([rawReq]) => {
      const req = rawReq as AssetUpdateRequest;
      const bs = balanceState[dataset].screen;
      const existing = bs.assets.find((a) => a.asset_id === req.asset_id);
      if (!existing) throw new Error(`YUNSHU_NOT_FOUND: 找不到资产 ${req.asset_id}`);
      const seq = ++previewSeq;
      const clearFields = new Set(req.clear_fields ?? []);
      const cur = (req.currency ?? existing.currency ?? "CNY").toUpperCase();
      const origVal =
        req.market_value_minor != null
          ? Math.max(0, Math.trunc(req.market_value_minor))
          : cur !== "CNY" && existing.original_value_minor != null
            ? existing.original_value_minor
            : existing.market_value_minor;
      const fx = cur === "CNY" ? null : fxState[dataset].find((f) => f.base_currency === cur && f.quote_currency === "CNY");
      const cnyVal = cur === "CNY" ? origVal : fx ? (convertMinorBigInt(origVal, cur, "CNY", fx.rate_num, fx.rate_den) ?? 0) : 0;
      const origCost = clearFields.has("cost_minor")
        ? undefined
        : req.cost_minor !== undefined
          ? req.cost_minor
          : existing.original_cost_minor ?? existing.cost_minor ?? undefined;
      const cnyCost =
        origCost == null
          ? null
          : cur === "CNY"
            ? origCost
            : fx
              ? convertMinorBigInt(origCost, cur, "CNY", fx.rate_num, fx.rate_den)
              : null;
      const updated: AssetValuation = {
        ...existing,
        ...(req.name !== undefined ? { name: req.name.trim() } : {}),
        ...(req.asset_type !== undefined ? { asset_type: req.asset_type } : {}),
        ...(req.account_id !== undefined ? { account_id: req.account_id || undefined } : {}),
        ...(req.asset_class !== undefined ? { asset_class: req.asset_class } : {}),
        ...(req.liquidity !== undefined ? { liquidity: req.liquidity } : {}),
        cost_minor: cnyCost,
        ...(origCost != null ? { original_cost_minor: origCost } : { original_cost_minor: undefined }),
        ...(req.valuation_source !== undefined ? { valuation_source: req.valuation_source } : {}),
        ...(req.valuation_at !== undefined ? { valuation_at: req.valuation_at } : {}),
        ...(req.clear_stale_days || clearFields.has("stale_after_days")
          ? { stale_after_days: null }
          : req.stale_after_days !== undefined
            ? { stale_after_days: req.stale_after_days }
            : {}),
        ...(req.clear_goal_id || clearFields.has("goal_id")
          ? { goal_id: null }
          : req.goal_id !== undefined
            ? { goal_id: req.goal_id }
            : {}),
        ...(clearFields.has("auto_inflow_minor")
          ? { auto_inflow_minor: null }
          : req.auto_inflow_minor !== undefined
            ? { auto_inflow_minor: req.auto_inflow_minor }
            : {}),
        ...(req.note !== undefined ? { note: req.note } : {}),
        currency: cur,
        market_value_minor: cnyVal,
        ...(cur !== "CNY" ? { original_value_minor: origVal, fx_rate_num: fx?.rate_num, fx_rate_den: fx?.rate_den } : { original_value_minor: undefined, fx_rate_num: undefined, fx_rate_den: undefined }),
        valuation_status: cur !== "CNY" && !fx ? "unavailable" : "observed",
      };
      bs.assets = bs.assets.map((a) => (a.asset_id === req.asset_id ? updated : a));
      recomputePreviewBalance(dataset);
      const res: AssetWriteResult = {
        asset: updated,
        audit_id: `aud_ast_${seq}`,
        change_id: `chg_ast_${seq}`,
      };
      return res;
    },
    "BalanceSheet.ArchiveAsset": ([assetId]) => {
      const bs = balanceState[dataset].screen;
      const targetId = String(assetId);
      const existing = bs.assets.find((a) => a.asset_id === targetId);
      if (!existing) throw new Error(`YUNSHU_NOT_FOUND: 找不到资产 ${targetId}`);
      bs.assets = bs.assets.filter((a) => a.asset_id !== targetId);
      recomputePreviewBalance(dataset);
      const seq = ++previewSeq;
      return {
        asset: existing,
        audit_id: `aud_ast_arch_${seq}`,
        change_id: `chg_ast_arch_${seq}`,
      } satisfies AssetWriteResult;
    },
    "BalanceSheet.CreateLiability": ([rawReq]) => {
      const req = rawReq as LiabilityCreateRequest;
      const bs = balanceState[dataset].screen;
      const seq = ++previewSeq;
      const linkStatus = req.link_status || "manual";
      const cur = (req.currency || "CNY").toUpperCase();
      const fx = cur === "CNY" ? null : fxState[dataset].find((f) => f.base_currency === cur && f.quote_currency === "CNY");
      const rawOrig =
        linkStatus === "unlinked"
          ? null
          : req.principal_minor ??
            req.balance_minor ??
            (req.billed_minor != null || req.unbilled_minor != null
              ? (req.billed_minor ?? 0) + (req.unbilled_known !== false ? req.unbilled_minor ?? 0 : 0)
              : null);
      const cnyBal =
        rawOrig == null
          ? null
          : cur === "CNY"
            ? rawOrig
            : fx
              ? convertMinorBigInt(rawOrig, cur, "CNY", fx.rate_num, fx.rate_den)
              : null;
      const origShort =
        linkStatus === "unlinked"
          ? undefined
          : req.short_term_minor ?? undefined;
      const cnyShort =
        linkStatus === "unlinked"
          ? null
          : origShort != null
            ? cur === "CNY"
              ? origShort
              : fx
                ? convertMinorBigInt(origShort, cur, "CNY", fx.rate_num, fx.rate_den)
                : null
            : cnyBal;
      const fxMissing = cur !== "CNY" && linkStatus !== "unlinked" && !fx && (rawOrig != null || origShort != null);
      const liab: Liability = {
        liability_id: `lia_prev_${seq}`,
        ...(req.account_id ? { account_id: req.account_id } : {}),
        name: req.name.trim(),
        type: req.type,
        link_status: linkStatus,
        balance_minor: cnyBal,
        billed_minor: linkStatus === "unlinked" ? null : req.billed_minor ?? null,
        unbilled_minor: linkStatus === "unlinked" || req.unbilled_known === false ? null : req.unbilled_minor ?? null,
        unbilled_known: linkStatus === "unlinked" ? false : req.unbilled_known ?? false,
        short_term_minor: cnyShort,
        ...(origShort != null ? { original_short_term_minor: origShort } : {}),
        annual_rate: req.annual_rate_bps != null ? req.annual_rate_bps / 10000 : req.annual_rate ?? null,
        apr: req.apr_bps != null ? req.apr_bps / 10000 : req.apr ?? null,
        installment: req.installment ?? null,
        due_on: req.due_on ?? null,
        note: req.note ?? "",
        currency: cur,
        ...(rawOrig != null && cur !== "CNY" ? { original_balance_minor: rawOrig, fx_rate_num: fx?.rate_num, fx_rate_den: fx?.rate_den } : {}),
        fx_missing: fxMissing,
      };
      bs.liabilities = [...bs.liabilities, liab];
      recomputePreviewBalance(dataset);
      return {
        liability: liab,
        audit_id: `aud_lia_${seq}`,
        change_id: `chg_lia_${seq}`,
      } satisfies LiabilityWriteResult;
    },
    "BalanceSheet.UpdateLiability": ([rawReq]) => {
      const req = rawReq as LiabilityUpdateRequest;
      const bs = balanceState[dataset].screen;
      const existing = bs.liabilities.find((l) => l.liability_id === req.liability_id);
      if (!existing) throw new Error(`YUNSHU_NOT_FOUND: 找不到负债 ${req.liability_id}`);
      const seq = ++previewSeq;
      const clearFields = new Set(req.clear_fields ?? []);
      const linkStatus = req.link_status ?? existing.link_status;
      const cur = (req.currency ?? existing.currency ?? "CNY").toUpperCase();
      const fx = cur === "CNY" ? null : fxState[dataset].find((f) => f.base_currency === cur && f.quote_currency === "CNY");
      const billed =
        linkStatus === "unlinked" || clearFields.has("billed_minor")
          ? null
          : req.billed_minor !== undefined
            ? req.billed_minor
            : existing.billed_minor;
      const unbilledKnown = linkStatus === "unlinked" ? false : req.unbilled_known !== undefined ? req.unbilled_known : existing.unbilled_known;
      const unbilled = linkStatus === "unlinked" || !unbilledKnown ? null : req.unbilled_minor !== undefined ? req.unbilled_minor : existing.unbilled_minor;
      const rawOrig =
        linkStatus === "unlinked" || clearFields.has("principal_minor")
          ? billed != null || unbilled != null
            ? (billed ?? 0) + (unbilled ?? 0)
            : null
          : req.principal_minor ??
            req.balance_minor ??
            (billed != null || unbilled != null ? (billed ?? 0) + (unbilled ?? 0) : existing.original_balance_minor ?? existing.balance_minor);
      const cnyBal =
        rawOrig == null
          ? null
          : cur === "CNY"
            ? rawOrig
            : fx
              ? convertMinorBigInt(rawOrig, cur, "CNY", fx.rate_num, fx.rate_den)
              : null;
      const origShort =
        linkStatus === "unlinked" || clearFields.has("short_term_minor")
          ? undefined
          : req.short_term_minor !== undefined
            ? req.short_term_minor
            : existing.original_short_term_minor ?? existing.short_term_minor ?? undefined;
      const cnyShort =
        origShort == null
          ? null
          : cur === "CNY"
            ? origShort
            : fx
              ? convertMinorBigInt(origShort, cur, "CNY", fx.rate_num, fx.rate_den)
              : null;
      const fxMissing = cur !== "CNY" && linkStatus !== "unlinked" && !fx && (rawOrig != null || origShort != null);
      const updated: Liability = {
        ...existing,
        ...(req.account_id !== undefined ? { account_id: req.account_id || undefined } : {}),
        ...(req.name !== undefined ? { name: req.name.trim() } : {}),
        ...(req.type !== undefined ? { type: req.type } : {}),
        link_status: linkStatus,
        currency: cur,
        balance_minor: cnyBal,
        billed_minor: billed,
        unbilled_minor: unbilled,
        unbilled_known: unbilledKnown,
        short_term_minor: cnyShort,
        ...(origShort != null ? { original_short_term_minor: origShort } : { original_short_term_minor: undefined }),
        annual_rate: clearFields.has("annual_rate_bps")
          ? null
          : req.annual_rate_bps != null
            ? req.annual_rate_bps / 10000
            : existing.annual_rate,
        apr: clearFields.has("apr_bps")
          ? null
          : req.apr_bps != null
            ? req.apr_bps / 10000
            : existing.apr,
        ...(req.clear_due_on || clearFields.has("due_on") ? { due_on: null } : req.due_on !== undefined ? { due_on: req.due_on } : {}),
        ...(req.note !== undefined ? { note: req.note } : {}),
        ...(rawOrig != null && cur !== "CNY"
          ? { original_balance_minor: rawOrig, fx_rate_num: fx?.rate_num, fx_rate_den: fx?.rate_den }
          : { original_balance_minor: undefined, fx_rate_num: undefined, fx_rate_den: undefined }),
        fx_missing: fxMissing,
      };
      bs.liabilities = bs.liabilities.map((l) => (l.liability_id === req.liability_id ? updated : l));
      recomputePreviewBalance(dataset);
      return {
        liability: updated,
        audit_id: `aud_lia_${seq}`,
        change_id: `chg_lia_${seq}`,
      } satisfies LiabilityWriteResult;
    },
    "BalanceSheet.ArchiveLiability": ([liabilityId]) => {
      const bs = balanceState[dataset].screen;
      const targetId = String(liabilityId);
      const existing = bs.liabilities.find((l) => l.liability_id === targetId);
      if (!existing) throw new Error(`YUNSHU_NOT_FOUND: 找不到负债 ${targetId}`);
      bs.liabilities = bs.liabilities.filter((l) => l.liability_id !== targetId);
      recomputePreviewBalance(dataset);
      const seq = ++previewSeq;
      return {
        liability: existing,
        audit_id: `aud_lia_arch_${seq}`,
        change_id: `chg_lia_arch_${seq}`,
      } satisfies LiabilityWriteResult;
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
    "Ventures.VenturePortfolioAnalytics": ([monthsRaw, anchorMonthRaw]): VenturePortfolioAnalytics => {
      const count = Math.max(1, Math.min(24, Number(monthsRaw) || 6));
      const anchor = String(anchorMonthRaw || "2026-11");
      const [ay, am] = anchor.split("-").map(Number);
      const records = ventureState[dataset].records;

      const trailMonths: string[] = [];
      for (let i = count - 1; i >= 0; i--) {
        const dt = new Date(Date.UTC(ay || 2026, (am || 11) - 1 - i, 1));
        trailMonths.push(`${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`);
      }
      const prevDt = new Date(Date.UTC(ay || 2026, (am || 11) - 2, 1));
      const prevMonth = `${prevDt.getUTCFullYear()}-${String(prevDt.getUTCMonth() + 1).padStart(2, "0")}`;

      const monthBounds = (ym: string) => {
        const y = Number(ym.slice(0, 4)) || 2026;
        const m = Number(ym.slice(5, 7)) || 1;
        const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
        return { from: `${ym}-01`, to: `${ym}-${String(lastDay).padStart(2, "0")}` };
      };
      const anchorBounds = monthBounds(anchor);
      const prevBounds = monthBounds(prevMonth);

      let grandRev = 0;
      let grandCost = 0;
      let curMonthRev = 0;
      let prvMonthRev = 0;
      let estimatedFxCount = 0;
      const monthRevTotals = new Map<string, number>();

      let cumRev = 0;
      let cumNet = 0;
      const monthly_series: VenturePortfolioMonth[] = trailMonths.map((m) => {
        const { from, to } = monthBounds(m);
        let mRev = 0;
        let mCost = 0;
        const by_venture: VentureMonthSlice[] = records.map((v) => {
          const outputs = ventureState[dataset].outputs[v.venture_id] ?? [];
          const outRec = outputs.find((o) => o.month === m);
          const outCount = outRec?.output_count ?? 0;
          const p = computePreviewVenturePnL(v, from, to, outCount);
          mRev += p.revenue_minor;
          mCost += p.cost_minor;
          return {
            venture_id: v.venture_id,
            name: v.name,
            kind: v.kind,
            revenue_minor: p.revenue_minor,
            cost_minor: p.cost_minor,
            net_minor: p.net_minor,
            output_count: outCount,
            unit_label: outRec?.unit_label ?? "期",
          };
        });
        monthRevTotals.set(m, mRev);
        const mNet = mRev - mCost;
        cumRev += mRev;
        cumNet += mNet;
        return {
          month: m,
          total_revenue_minor: mRev,
          total_cost_minor: mCost,
          total_net_minor: mNet,
          cumulative_revenue_minor: cumRev,
          cumulative_net_minor: cumNet,
          by_venture,
        };
      });

      const lifetimeRaw = records.map((v) => {
        const life = computePreviewVenturePnL(v, "2000-01-01", anchorBounds.to, 0);
        const cur = computePreviewVenturePnL(v, anchorBounds.from, anchorBounds.to, 0);
        const prv = computePreviewVenturePnL(v, prevBounds.from, prevBounds.to, 0);
        grandRev += life.revenue_minor;
        grandCost += life.cost_minor;
        curMonthRev += cur.revenue_minor;
        prvMonthRev += prv.revenue_minor;
        estimatedFxCount += life.estimated_fx_count ?? 0;

        let bestM = "";
        let bestRev = 0;
        for (const pt of monthly_series) {
          const slice = pt.by_venture.find((s) => s.venture_id === v.venture_id);
          const r = slice?.revenue_minor ?? 0;
          if (r > bestRev || (r === bestRev && r > 0 && pt.month > bestM)) {
            bestRev = r;
            bestM = pt.month;
          }
        }
        const sy = Number(v.started_on.slice(0, 4)) || 2026;
        const sm = Number(v.started_on.slice(5, 7)) || 1;
        const span = Math.max(1, ((ay || 2026) - sy) * 12 + ((am || 11) - sm) + 1);
        return { v, life, cur, prv, bestM, bestRev, avgMonthly: Math.round(life.revenue_minor / span) };
      });

      let bestMonth = "";
      let bestMonthRev = 0;
      for (const [m, rev] of monthRevTotals.entries()) {
        if (rev > bestMonthRev || (rev === bestMonthRev && rev > 0 && m > bestMonth)) {
          bestMonthRev = rev;
          bestMonth = m;
        }
      }

      const venture_totals: VentureLifetimeSummary[] = lifetimeRaw
        .map(({ v, life, cur, prv, bestM, bestRev, avgMonthly }) => ({
          venture_id: v.venture_id,
          name: v.name,
          kind: v.kind,
          status: v.status,
          started_on: v.started_on,
          total_revenue_minor: life.revenue_minor,
          total_cost_minor: life.cost_minor,
          total_net_minor: life.net_minor,
          current_month_revenue_minor: cur.revenue_minor,
          prev_month_revenue_minor: prv.revenue_minor,
          avg_monthly_revenue_minor: avgMonthly,
          best_month: bestM,
          best_month_revenue_minor: bestRev,
          share_bp: grandRev > 0 ? Math.round((life.revenue_minor * 10000) / grandRev) : 0,
          margin_bp: life.revenue_minor > 0 ? Math.round((life.net_minor * 10000) / life.revenue_minor) : 0,
          revenue_target_minor: v.revenue_target_minor,
          target_progress_bp:
            v.revenue_target_minor && v.revenue_target_minor > 0
              ? Math.round((life.revenue_minor * 10000) / v.revenue_target_minor)
              : 0,
          paid_back: life.cost_minor > 0 && life.revenue_minor >= life.cost_minor,
        }))
        .sort((a, b) => b.total_revenue_minor - a.total_revenue_minor || a.name.localeCompare(b.name, "zh-CN"));

      return {
        anchor_month: anchor,
        months: count,
        grand_total_revenue_minor: grandRev,
        grand_total_cost_minor: grandCost,
        grand_total_net_minor: grandRev - grandCost,
        current_month_revenue_minor: curMonthRev,
        prev_month_revenue_minor: prvMonthRev,
        best_month: bestMonth,
        best_month_revenue_minor: bestMonthRev,
        estimated_fx_count: estimatedFxCount,
        monthly_series,
        venture_totals,
      };
    },
    "Rules.ListRules": ([rawQuery]) => {
      const q = (rawQuery ?? {}) as ListClassificationRulesQuery;
      const mt = (q.matcher_type ?? "").trim();
      if (mt && mt !== "all" && !VALID_MATCHERS.has(mt)) {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: 不支持的匹配类型 matcher_type: ${mt}`);
      }
      const cid = (q.category_id ?? "").trim();
      const filtered = sortRules(ruleState[dataset]).filter((r) => {
        if (!q.include_disabled && !r.enabled) return false;
        if (mt && mt !== "all" && r.matcher_type !== mt) return false;
        if (cid && r.category_id !== cid) return false;
        return true;
      });
      const limit = q.limit && q.limit > 0 ? q.limit : 200;
      return { items: filtered.slice(0, limit), total: filtered.length };
    },
    "Rules.CreateRule": ([rawReq]) => {
      const req = (rawReq ?? {}) as ClassificationRuleWriteRequest;
      const key = (req.idempotency_key ?? "").trim();
      if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: idempotency_key 必填");
      const cacheKey = `create:${key}`;
      const cached = ruleIdempotency[dataset].get(cacheKey) as ClassificationRuleWriteResult | undefined;
      if (cached) return { ...cached, idempotent_replay: true };

      const matcherType = (req.matcher_type ?? "").trim();
      if (!VALID_MATCHERS.has(matcherType)) {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: 不支持的匹配类型 matcher_type: ${matcherType}`);
      }
      const matcherValue = normalizeMatcherValue(matcherType, req.matcher_value ?? "");
      if (!matcherValue) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: matcher_value 不能为空");
      }
      const categoryId = (req.category_id ?? "").trim();
      if (!categoryId) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: category_id 必填");
      }
      const priority = req.priority ?? 100;
      if (priority < 0) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: priority 不能为负数");
      }
      const now = new Date().toISOString();
      const seq = ++previewSeq;
      const ruleId = `rule_prev_${seq}`;
      const snap: ClassificationRuleSnapshot = {
        rule_id: ruleId,
        matcher_type: matcherType,
        matcher_value: matcherValue,
        category_id: categoryId,
        category_name: PREVIEW_CATEGORY_NAMES[categoryId] ?? categoryId,
        category_kind: "expense",
        priority,
        enabled: req.enabled ?? true,
        confirmed_count: 0,
        created_by: req.created_by === "system" ? "system" : "user",
        revision: 1,
        created_at: now,
        updated_at: now,
      };
      ruleState[dataset].push(snap);
      const res: ClassificationRuleWriteResult = {
        rule_id: ruleId,
        revision: 1,
        audit_id: `aud_prev_rule_${seq}`,
        after_hash: `sha256:prev_rule_${seq}`,
        event_hash: `sha256:prev_ev_${seq}`,
        change_id: `chg_prev_rule_${seq}`,
        change_seq: seq,
        occurred_at: now,
        idempotent_replay: false,
        rule: snap,
      };
      ruleIdempotency[dataset].set(cacheKey, res);
      return res;
    },
    "Rules.UpdateRule": ([rawRuleId, rawReq]) => {
      const ruleId = String(rawRuleId ?? "").trim();
      const req = (rawReq ?? {}) as ClassificationRuleWriteRequest;
      const key = (req.idempotency_key ?? "").trim();
      if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: idempotency_key 必填");
      const cacheKey = `update:${ruleId}:${key}`;
      const cached = ruleIdempotency[dataset].get(cacheKey) as ClassificationRuleWriteResult | undefined;
      if (cached) return { ...cached, idempotent_replay: true };

      if (!req.expected_revision || req.expected_revision <= 0) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: expected_revision 必须为正整数");
      }
      const idx = ruleState[dataset].findIndex((r) => r.rule_id === ruleId);
      const cur = idx >= 0 ? ruleState[dataset][idx] : undefined;
      if (!cur) throw new Error(`YUNSHU_NOT_FOUND: 找不到归类规则 ${ruleId}`);
      if (cur.revision !== req.expected_revision) {
        throw new Error(`YUNSHU_REVISION_CONFLICT: 期望 revision=${req.expected_revision}，当前 revision=${cur.revision}`);
      }
      const nextType = (req.matcher_type ?? "").trim() || cur.matcher_type;
      if (!VALID_MATCHERS.has(nextType)) {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: 不支持的匹配类型 matcher_type: ${nextType}`);
      }
      const nextValue = normalizeMatcherValue(nextType, req.matcher_value ?? cur.matcher_value);
      if (!nextValue) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: matcher_value 不能为空");
      }
      const nextCat = (req.category_id ?? "").trim() || cur.category_id;
      const nextPriority = req.priority ?? cur.priority;
      if (nextPriority < 0) throw new Error("YUNSHU_INVALID_ARGUMENT: priority 不能为负数");
      const now = new Date().toISOString();
      const next: ClassificationRuleSnapshot = {
        ...cur,
        matcher_type: nextType,
        matcher_value: nextValue,
        category_id: nextCat,
        category_name: PREVIEW_CATEGORY_NAMES[nextCat] ?? nextCat,
        priority: nextPriority,
        enabled: req.enabled ?? cur.enabled,
        revision: cur.revision + 1,
        updated_at: now,
      };
      ruleState[dataset][idx] = next;
      const seq = ++previewSeq;
      const res: ClassificationRuleWriteResult = {
        rule_id: ruleId,
        revision: next.revision,
        audit_id: `aud_prev_rule_${seq}`,
        before_hash: `sha256:prev_rule_before_${seq}`,
        after_hash: `sha256:prev_rule_${seq}`,
        event_hash: `sha256:prev_ev_${seq}`,
        change_id: `chg_prev_rule_${seq}`,
        change_seq: seq,
        occurred_at: now,
        idempotent_replay: false,
        rule: next,
      };
      ruleIdempotency[dataset].set(cacheKey, res);
      return res;
    },
    "Rules.PreviewRule": ([rawReq]) => {
      const req = (rawReq ?? {}) as ClassificationRulePreviewRequest;
      const ruleId = (req.rule_id ?? "").trim();
      const existing = ruleId ? ruleState[dataset].find((r) => r.rule_id === ruleId) : undefined;
      if (ruleId && !existing) {
        throw new Error(`YUNSHU_NOT_FOUND: 找不到归类规则 ${ruleId}`);
      }
      const matcherType = (req.matcher_type ?? "").trim() || existing?.matcher_type || "";
      if (!VALID_MATCHERS.has(matcherType)) {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: 不支持的匹配类型 matcher_type: ${matcherType}`);
      }
      const matcherValue = normalizeMatcherValue(matcherType, req.matcher_value ?? existing?.matcher_value ?? "");
      if (!matcherValue) throw new Error("YUNSHU_INVALID_ARGUMENT: matcher_value 不能为空");
      const categoryId = (req.category_id ?? "").trim() || existing?.category_id || "";
      if (!categoryId) throw new Error("YUNSHU_INVALID_ARGUMENT: category_id 必填");
      const priority = req.priority ?? existing?.priority ?? 100;
      if (priority < 0) throw new Error("YUNSHU_INVALID_ARGUMENT: priority 不能为负数");

      const candidate: ClassificationRuleSnapshot = {
        rule_id: ruleId || "rule_preview_draft",
        matcher_type: matcherType,
        matcher_value: matcherValue,
        category_id: categoryId,
        category_name: PREVIEW_CATEGORY_NAMES[categoryId] ?? categoryId,
        category_kind: "expense",
        priority,
        enabled: true,
        confirmed_count: existing?.confirmed_count ?? 0,
        created_by: existing?.created_by ?? "user",
        revision: existing?.revision ?? 1,
        created_at: existing?.created_at ?? new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      const evalRules = ruleState[dataset]
        .filter((r) => r.enabled && r.rule_id !== candidate.rule_id)
        .concat([candidate]);
      const conflictPeerIds = new Set<string>();
      const entriesPage = snap[dataset]["Ledger.Entries"] as EntriesPage | undefined;
      const rows = entriesPage?.rows ?? [];
      let matchedTotal = 0;
      let pendingRewrite = 0;
      let conflictEntryCount = 0;
      const samples: ClassificationRulePreviewSample[] = [];
      for (const row of rows) {
        const sourceId = `src_${dataset}`;
        if (!ruleMatchesRow(candidate, row.merchant_name, sourceId)) continue;
        matchedTotal += 1;
        const m = matchPreviewRules(evalRules, row.merchant_name, sourceId);
        if (m.conflict) {
          conflictEntryCount += 1;
          for (const cid of m.conflict_rule_ids) {
            if (cid !== candidate.rule_id) conflictPeerIds.add(cid);
          }
        }
        const uncategorized = !row.category_id || row.category_id === "uncategorized";
        const eligible = row.status !== "excluded" && (row.status === "pending" || uncategorized) && row.category_id !== candidate.category_id;
        const willRewrite = eligible && !m.conflict && m.matched && m.rule?.rule_id === candidate.rule_id;
        if (willRewrite) pendingRewrite += 1;
        if (samples.length < 8) {
          samples.push({
            entry_id: row.entry_id,
            business_date: row.business_date,
            merchant_name: row.merchant_name ?? "",
            source_id: sourceId,
            amount_minor: row.amount_minor,
            currency: row.currency,
            direction: row.direction,
            status: row.status,
            current_category_id: row.category_id,
            current_category_name: row.category_name || "未归类",
            target_category_id: candidate.category_id,
            will_rewrite: willRewrite,
            conflict: m.conflict,
            conflict_rule_ids: m.conflict_rule_ids.length > 0 ? m.conflict_rule_ids : undefined,
          });
        }
      }
      const conflictRules: ClassificationRuleConflictPeer[] = [...conflictPeerIds]
        .map((id) => ruleState[dataset].find((r) => r.rule_id === id))
        .filter((r): r is ClassificationRuleSnapshot => Boolean(r))
        .map((r) => ({
          rule_id: r.rule_id,
          matcher_type: r.matcher_type,
          matcher_value: r.matcher_value,
          category_id: r.category_id,
          category_name: r.category_name,
          priority: r.priority,
        }));
      const res: ClassificationRulePreviewResult = {
        rule_id: ruleId || undefined,
        matcher_type: candidate.matcher_type,
        matcher_value: candidate.matcher_value,
        category_id: candidate.category_id,
        category_name: candidate.category_name,
        priority: candidate.priority,
        matched_total: matchedTotal,
        pending_rewrite: pendingRewrite,
        conflict_entry_count: conflictEntryCount,
        conflict_rules: conflictRules,
        samples,
      };
      return res;
    },
    "Rules.ApplyRule": ([rawRuleId, rawReq]) => {
      const ruleId = String(rawRuleId ?? "").trim();
      const req = (rawReq ?? {}) as ClassificationRuleApplyRequest;
      const key = (req.idempotency_key ?? "").trim();
      if (!key) throw new Error("YUNSHU_INVALID_ARGUMENT: idempotency_key 必填");
      const cacheKey = `apply:${ruleId}:${key}`;
      const cached = ruleIdempotency[dataset].get(cacheKey) as ClassificationRuleApplyResult | undefined;
      if (cached) return { ...cached, idempotent_replay: true };

      const idx = ruleState[dataset].findIndex((r) => r.rule_id === ruleId);
      const cur = idx >= 0 ? ruleState[dataset][idx] : undefined;
      if (!cur) throw new Error(`YUNSHU_NOT_FOUND: 找不到归类规则 ${ruleId}`);
      if (!cur.enabled) throw new Error(`YUNSHU_INVALID_ARGUMENT: 规则 ${ruleId} 已禁用`);
      if (req.expected_revision && cur.revision !== req.expected_revision) {
        throw new Error(`YUNSHU_REVISION_CONFLICT: 期望 revision=${req.expected_revision}，当前 revision=${cur.revision}`);
      }

      const enabledRules = ruleState[dataset].filter((r) => r.enabled);
      const entriesPage = snap[dataset]["Ledger.Entries"] as EntriesPage | undefined;
      const rows = entriesPage?.rows ?? [];
      const updatedEntryIds: string[] = [];
      const conflictEntryIds: string[] = [];
      const auditIds: string[] = [];
      const changeIds: string[] = [];
      for (const row of rows) {
        const sourceId = `src_${dataset}`;
        if (!ruleMatchesRow(cur, row.merchant_name, sourceId)) continue;
        const uncategorized = !row.category_id || row.category_id === "uncategorized";
        if (row.status === "excluded" || (row.status !== "pending" && !uncategorized) || row.category_id === cur.category_id) {
          continue;
        }
        const m = matchPreviewRules(enabledRules, row.merchant_name, sourceId);
        if (m.conflict) {
          conflictEntryIds.push(row.entry_id);
          continue;
        }
        if (!m.matched || m.rule?.rule_id !== ruleId) continue;
        row.category_id = cur.category_id;
        row.category_name = cur.category_name;
        row.revision += 1;
        const seq = ++previewSeq;
        updatedEntryIds.push(row.entry_id);
        auditIds.push(`aud_prev_apply_${seq}`);
        changeIds.push(`chg_prev_apply_${seq}`);
      }
      const now = new Date().toISOString();
      const updatedRule: ClassificationRuleSnapshot = {
        ...cur,
        confirmed_count: cur.confirmed_count + updatedEntryIds.length,
        updated_at: updatedEntryIds.length > 0 ? now : cur.updated_at,
      };
      ruleState[dataset][idx] = updatedRule;
      const res: ClassificationRuleApplyResult = {
        rule_id: ruleId,
        category_id: cur.category_id,
        updated_count: updatedEntryIds.length,
        skipped_conflict: conflictEntryIds.length,
        updated_entry_ids: updatedEntryIds,
        conflict_entry_ids: conflictEntryIds,
        audit_ids: auditIds,
        change_ids: changeIds,
        confirmed_count: updatedRule.confirmed_count,
        occurred_at: now,
        idempotent_replay: false,
        rule: updatedRule,
      };
      ruleIdempotency[dataset].set(cacheKey, res);
      return res;
    },
    "Store.ListBackups": () => storeBackupState[dataset],
    "Store.Backup": () => {
      if (dataset === "demo") {
        throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据模式为只读，请切换到真实数据后再执行备份");
      }
      const seq = ++previewSeq;
      const now = new Date();
      const stamp = now.toISOString().replace(/[-:]/g, "").slice(0, 15);
      const file = `yunshu-v6-${stamp}-${seq}.db`;
      const path = `/Users/demo/Library/Application Support/Yunshu/backups/${file}`;
      const sha256 = `${seq.toString(16).padStart(8, "0")}e9c2b1a8d0e5f6c3b2a1908f7e6d5c4b3a29180f7e6d5c4b3a29180f7e6d5`;
      const entriesPage = snap.real["Ledger.Entries"] as EntriesPage | undefined;
      const rec: StoreBackupRecord = {
        file,
        path,
        created_at: now.toISOString(),
        bytes: 204800 + seq * 64,
        schema_version: 6,
        sha256,
        app_version: "0.1.0",
        kind: "manual",
        row_counts: {
          ledger_entries: entriesPage?.rows?.length ?? 42,
          ledger_accounts: 4,
          classification_rule: ruleState.real.length || 6,
          audit_events: 48 + seq,
        },
        audit_head_hash: `sha256:prev_backup_${seq}`,
      };
      storeBackupState.real.unshift(rec);
      return rec;
    },
    "Store.Verify": ([rawBackupPath]) => {
      const targetPath = String(rawBackupPath ?? "").trim();
      if (!targetPath) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: backup path is required");
      }
      const found = storeBackupState[dataset].find((item) => item.path === targetPath);
      if (!found) {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: backup not found: ${targetPath}`);
      }
      const res: StoreVerifyResult = {
        file: found.file,
        path: found.path,
        ok: true,
        integrity_check: "ok",
        foreign_key_check: "ok",
        sha256: found.sha256,
        sha256_prefix: found.sha256.slice(0, 8),
        bytes: found.bytes,
        schema_version: found.schema_version,
        row_counts: { ...found.row_counts },
        checked_at: new Date().toISOString(),
        simulated: true,
      };
      return res;
    },
    "Store.Restore": ([rawBackupPath]) => {
      if (dataset === "demo") {
        throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据模式为只读，请切换到真实数据后再执行恢复");
      }
      const targetPath = String(rawBackupPath ?? "").trim();
      if (!targetPath) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: backup path is required");
      }
      const found = storeBackupState.real.find((item) => item.path === targetPath);
      if (!found) {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: backup not found: ${targetPath}`);
      }
      const seq = ++previewSeq;
      const now = new Date();
      const stamp = now.toISOString().replace(/[-:]/g, "").slice(0, 15);
      const preRestoreDir = "/Users/demo/Library/Application Support/Yunshu/yunshu.db.pre-restore";
      const checkpointFile = `yunshu-v6-${stamp}-${seq}.db`;
      const checkpoint: StoreBackupRecord = {
        file: checkpointFile,
        path: `${preRestoreDir}/${checkpointFile}`,
        created_at: now.toISOString(),
        bytes: 204800 + seq * 64,
        schema_version: 6,
        sha256: `${seq.toString(16).padStart(8, "0")}f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2`,
        app_version: "0.1.0",
        kind: "pre_restore",
        row_counts: { ...found.row_counts },
        audit_head_hash: `sha256:pre_restore_${seq}`,
      };
      storeBackupState.real.unshift(checkpoint);
      const res: StoreRestoreResult = {
        restored_file: found.file,
        restored_path: found.path,
        pre_restore_dir: preRestoreDir,
        restored_at: now.toISOString(),
      };
      return res;
    },
    "Store.ListArchiveBundles": (): StoreArchiveListItem[] =>
      storeArchiveState[dataset].map((item) => ({
        archive_file: item.archive_file,
        archive_path: item.archive_path,
        bytes: item.archive_bytes,
        mod_time: item.created_at,
      })),
    "Store.ExportArchiveBundle": ([rawDestDir]): StoreArchiveResult => {
      if (dataset === "demo") {
        throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据模式为只读，请切换到真实数据后再导出完整档案包");
      }
      const destDir = String(rawDestDir ?? "").trim();
      if (destDir.includes("..")) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: 归档导出目录不允许包含路径穿越片段");
      }
      const seq = ++previewSeq;
      const now = new Date();
      const stamp = now.toISOString().replace(/[-:]/g, "").slice(0, 15).replace("T", "-");
      const file = `yunshu-archive-${stamp}.ysarchive.zip`;
      const baseDir = destDir || "/Users/demo/Library/Application Support/Yunshu/archives";
      const entriesPage = snap.real["Ledger.Entries"] as EntriesPage | undefined;
      const activeAttachments = vaultAttachmentState.real.filter((x) => !x.item.removed_at).length;
      const archive: StoreArchiveResult = {
        archive_file: file,
        archive_path: `${baseDir}/${file}`,
        created_at: now.toISOString(),
        archive_bytes: 245760 + activeAttachments * 4096 + seq * 128,
        archive_sha256: `${seq.toString(16).padStart(8, "0")}a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90`,
        db_bytes: 204800 + seq * 64,
        db_sha256: `${seq.toString(16).padStart(8, "0")}9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c8b7a6f5e4d3c2b1a0f9e8d`,
        schema_version: 12,
        attachment_count: activeAttachments,
        row_counts: {
          ledger_entries: entriesPage?.rows?.length ?? 42,
          ledger_accounts: 4,
          attachment_blob: activeAttachments,
          entity_memo: vaultMemoState.real.size,
          audit_events: 48 + seq,
        },
        audit_head_hash: `sha256:archive_${seq}`,
      };
      storeArchiveState.real.unshift(archive);
      return archive;
    },
    "Store.VerifyArchiveBundle": ([rawArchivePath]): StoreArchiveVerifyResult => {
      const archivePath = String(rawArchivePath ?? "").trim();
      if (!archivePath) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: 归档文件路径不能为空");
      }
      if (archivePath.includes("..")) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: 归档文件路径不允许包含路径穿越片段");
      }
      const found =
        storeArchiveState[dataset].find((item) => item.archive_path === archivePath) ??
        storeArchiveState.demo.find((item) => item.archive_path === archivePath);
      if (!found && !archivePath.endsWith(".ysarchive.zip")) {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: 归档文件不存在或扩展名不是 .ysarchive.zip (${archivePath})`);
      }
      const target = found ?? {
        archive_file: archivePath.split("/").pop() || "archive.ysarchive.zip",
        archive_path: archivePath,
        db_sha256: "7f4e9c2b1a8d0e5f6c3b2a1908f7e6d5c4b3a29180f7e6d5c4b3a29180f7e6d5",
        db_bytes: 196608,
        schema_version: 12,
        attachment_count: vaultAttachmentState[dataset].filter((x) => !x.item.removed_at).length,
        row_counts: {
          ledger_entries: 42,
          ledger_accounts: 4,
          attachment_blob: vaultAttachmentState[dataset].filter((x) => !x.item.removed_at).length,
          entity_memo: vaultMemoState[dataset].size,
          audit_events: 48,
        },
        audit_head_hash: "sha256:9d8c7b6a5f4e3d2c1b0a",
      };
      return {
        archive_file: target.archive_file,
        archive_path: target.archive_path,
        ok: true,
        integrity_check: "ok",
        foreign_key_check: "ok",
        audit_chain_valid: true,
        audit_event_count: target.row_counts.audit_events ?? 48,
        audit_head_hash: target.audit_head_hash,
        db_sha256: target.db_sha256,
        db_bytes: target.db_bytes,
        schema_version: target.schema_version,
        attachment_count: target.attachment_count,
        row_counts: { ...target.row_counts },
        checked_at: new Date().toISOString(),
      };
    },
    "Store.RestoreArchiveBundle": ([rawArchivePath]): StoreArchiveRestoreResult => {
      if (dataset === "demo") {
        throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据模式为只读，请切换到真实数据后再从档案包恢复");
      }
      const archivePath = String(rawArchivePath ?? "").trim();
      if (!archivePath) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: 归档文件路径不能为空");
      }
      if (archivePath.includes("..") || !archivePath.endsWith(".ysarchive.zip")) {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: 归档文件路径无效或不是 .ysarchive.zip (${archivePath})`);
      }
      const found = storeArchiveState.real.find((item) => item.archive_path === archivePath);
      if (!found) {
        throw new Error(`YUNSHU_NOT_FOUND: 找不到档案包 ${archivePath}`);
      }
      return {
        archive_file: found.archive_file,
        archive_path: found.archive_path,
        pre_restore_dir: "/Users/demo/Library/Application Support/Yunshu/yunshu.db.pre-restore",
        schema_version: found.schema_version,
        attachment_count: found.attachment_count,
        audit_event_count: found.row_counts.audit_events ?? 0,
        row_counts: { ...found.row_counts },
        restored_at: new Date().toISOString(),
      };
    },
    "Attachments.List": ([rawEntityType, rawEntityID]): AttachmentItem[] => {
      if (dataset === "demo") return [];
      const et = String(rawEntityType ?? "").trim();
      const eid = String(rawEntityID ?? "").trim();
      return vaultAttachmentState.real
        .filter((x) => !x.item.removed_at && x.item.entity_type === et && x.item.entity_id === eid)
        .map((x) => x.item);
    },
    "Attachments.Attach": ([rawReq]): AttachmentItem => {
      if (dataset === "demo") {
        throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据模式为只读，切换到真实数据后可上传附件");
      }
      const req = (rawReq ?? {}) as AttachRequest;
      const rawB64 = String(req.data_base64 ?? "").trim();
      if (!rawB64) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: data_base64 不能为空");
      }
      const seq = ++previewSeq;
      const b64Body = rawB64.includes(",") ? rawB64.slice(rawB64.indexOf(",") + 1) : rawB64;
      const mime = (req.mime_type || "image/png").trim().toLowerCase();
      const ext = mime === "application/pdf" ? "pdf" : mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : "png";
      const approxBytes = Math.max(1, Math.floor((b64Body.length * 3) / 4));
      const item: AttachmentItem = {
        link_id: `att_preview_${seq}`,
        blob_id: `blb_preview_${seq}`,
        entity_type: req.entity_type,
        entity_id: req.entity_id,
        role: req.role || "other",
        caption: (req.caption ?? "").trim(),
        sort_order: req.sort_order ?? 0,
        created_at: new Date().toISOString(),
        sha256: `${seq.toString(16).padStart(8, "0")}e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6`,
        mime_type: mime,
        ext,
        byte_size: approxBytes,
        width: mime === "application/pdf" ? null : 1200,
        height: mime === "application/pdf" ? null : 900,
        orig_filename: req.orig_filename || `attachment-${seq}.${ext}`,
        exif_stripped: mime !== "application/pdf",
        has_thumb: mime === "image/png" || mime === "image/jpeg",
        audit_id: `aud_att_${seq}`,
      };
      const dataUrl = rawB64.startsWith("data:") ? rawB64 : `data:${mime};base64,${b64Body}`;
      vaultAttachmentState.real.push({ item, dataUrl });
      return item;
    },
    "Attachments.ReadDataURL": ([rawLinkID, rawThumb]): AttachmentDataURL => {
      if (dataset === "demo") {
        throw new Error("YUNSHU_NOT_FOUND: 演示数据模式不包含本地附件文件");
      }
      const linkID = String(rawLinkID ?? "").trim();
      const found = vaultAttachmentState.real.find((x) => x.item.link_id === linkID && !x.item.removed_at);
      if (!found) {
        throw new Error("YUNSHU_NOT_FOUND: attachment link not found");
      }
      return {
        link_id: found.item.link_id,
        blob_id: found.item.blob_id,
        mime_type: found.item.mime_type,
        orig_filename: found.item.orig_filename,
        sha256: found.item.sha256,
        byte_size: found.item.byte_size,
        exif_stripped: found.item.exif_stripped,
        is_thumb: Boolean(rawThumb) && found.item.has_thumb,
        data_url: found.dataUrl,
      };
    },
    "Attachments.Remove": ([rawLinkID]): AttachmentItem => {
      if (dataset === "demo") {
        throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据模式为只读，切换到真实数据后可移除附件");
      }
      const linkID = String(rawLinkID ?? "").trim();
      const idx = vaultAttachmentState.real.findIndex((x) => x.item.link_id === linkID && !x.item.removed_at);
      if (idx < 0) {
        throw new Error("YUNSHU_NOT_FOUND: attachment link not found");
      }
      const updated: AttachmentItem = {
        ...vaultAttachmentState.real[idx]!.item,
        removed_at: new Date().toISOString(),
        audit_id: `aud_att_rm_${++previewSeq}`,
      };
      vaultAttachmentState.real[idx] = { ...vaultAttachmentState.real[idx]!, item: updated };
      return updated;
    },
    "Attachments.GetMemo": ([rawEntityType, rawEntityID]): EntityMemo | null => {
      if (dataset === "demo") return null;
      const key = `${String(rawEntityType ?? "").trim()}:${String(rawEntityID ?? "").trim()}`;
      return vaultMemoState.real.get(key) ?? null;
    },
    "Attachments.UpsertMemo": ([rawReq]): EntityMemo => {
      if (dataset === "demo") {
        throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据模式为只读，切换到真实数据后可保存备注");
      }
      const req = (rawReq ?? {}) as EntityMemoUpsertRequest;
      const key = `${req.entity_type.trim()}:${req.entity_id.trim()}`;
      const existing = vaultMemoState.real.get(key);
      const seq = ++previewSeq;
      const memo: EntityMemo = {
        memo_id: existing?.memo_id ?? `mem_preview_${seq}`,
        entity_type: req.entity_type.trim(),
        entity_id: req.entity_id.trim(),
        tags: req.tags ?? [],
        order_no: (req.order_no ?? "").trim(),
        warranty_until: req.warranty_until?.trim() ? req.warranty_until.trim() : null,
        companion: (req.companion ?? "").trim(),
        location: (req.location ?? "").trim(),
        external_url: (req.external_url ?? "").trim(),
        vision_story: (req.vision_story ?? "").trim(),
        memo_markdown: (req.memo_markdown ?? "").trim(),
        updated_at: new Date().toISOString(),
        audit_id: `aud_mem_${seq}`,
      };
      vaultMemoState.real.set(key, memo);
      return memo;
    },
    "Attachments.SearchMemos": ([rawQuery]): EntityMemo[] => {
      if (dataset === "demo") return [];
      const q = String(rawQuery ?? "").trim().toLowerCase();
      if (!q) return [];
      const out: EntityMemo[] = [];
      for (const memo of vaultMemoState.real.values()) {
        const hay = [
          ...memo.tags,
          memo.order_no,
          memo.warranty_until ?? "",
          memo.companion,
          memo.location,
          memo.external_url,
          memo.vision_story,
          memo.memo_markdown,
        ]
          .join(" ")
          .toLowerCase();
        if (hay.includes(q)) out.push(memo);
      }
      return out;
    },
    "Planner.ForecastCashflow": ([rawHorizon]) => {
      const horizon = Math.max(7, Math.min(365, Number(rawHorizon ?? 30) || 30));
      const baseAsOf = visualInfo?.as_of ?? (snap[dataset]["Workspace.Info"] as WorkspaceInfo | undefined)?.as_of ?? "2026-11-29T10:00:00+08:00";
      const baseDate = baseAsOf.slice(0, 10);
      if (visualKey === "empty" || visualKey === "error") {
        const emptyEnv: EnvelopeCashflowResult = {
          request_id: `req_cf_preview_${++previewSeq}`,
          state: visualKey === "error" ? "error" : "empty",
          data: {
            currency: "CNY",
            horizon_days: horizon,
            starting_balance_minor: null,
            days: [],
            events: [],
            safe_to_spend: {
              state: "unavailable",
              amount_minor: null,
              currency: "CNY",
              until: null,
              lowest_on: null,
              unavailable_cause: "missing_anchor",
            },
          },
          as_of: baseAsOf,
          timezone: "Asia/Shanghai",
          data_scope: `cashflow; dataset=${dataset}; preview`,
          coverage: { covered_days: 0, missing_ranges: [], sources: [] },
          formula: "cashflow-forecast-v1",
          refs: [],
          warnings: ["尚未确认账户余额快照，暂不可计算 Safe-to-Spend"],
          error: null,
        };
        return emptyEnv;
      }
      const addDays = (ymd: string, offset: number) => {
        const dt = new Date(`${ymd}T00:00:00Z`);
        dt.setUTCDate(dt.getUTCDate() + offset);
        return dt.toISOString().slice(0, 10);
      };
      let balance = 1485000;
      const events: CashflowEvent[] = [];
      const days: CashflowDay[] = [];
      let minBal = balance;
      let minDate = baseDate;
      for (let i = 0; i < horizon; i++) {
        const d = addDays(baseDate, i);
        let inflow = 0;
        let outflow = 0;
        if (i > 0 && (i % 30 === 5)) {
          outflow += 420000;
          events.push({ event_date: d, source_kind: "recurring", source_id: "rcf_demo_rent", direction: "outflow", label: "房租", amount_minor: 420000, currency: "CNY" });
        }
        if (i > 0 && (i % 14 === 2)) {
          outflow += 85000;
          events.push({ event_date: d, source_kind: "recurring", source_id: "rcf_demo_dining", direction: "outflow", label: "通勤餐饮预留", amount_minor: 85000, currency: "CNY" });
        }
        if (i > 0 && (i % 30 === 7)) {
          outflow += 3800;
          events.push({ event_date: d, source_kind: "subscription", source_id: "sub_demo_icloud", direction: "outflow", label: "iCloud+", amount_minor: 3800, currency: "CNY" });
        }
        if (i > 0 && (i % 30 === 11)) {
          inflow += 1850000;
          events.push({ event_date: d, source_kind: "recurring", source_id: "rcf_demo_salary", direction: "inflow", label: "工资入账", amount_minor: 1850000, currency: "CNY" });
        }
        balance = balance + inflow - outflow;
        if (balance < minBal) {
          minBal = balance;
          minDate = d;
        }
        days.push({
          business_date: d,
          inflow_minor: inflow,
          outflow_minor: outflow,
          closing_minor: balance,
          state: i === 0 ? "observed" : "projected",
        });
      }
      const partial = visualKey === "partial" || visualKey === "partial_no_data";
      const env: EnvelopeCashflowResult = {
        request_id: `req_cf_preview_${++previewSeq}`,
        state: partial ? "partial" : "complete",
        data: {
          currency: "CNY",
          horizon_days: horizon,
          starting_balance_minor: 1485000,
          days,
          events,
          safe_to_spend: {
            state: partial ? "partial" : "observed",
            amount_minor: minBal,
            currency: "CNY",
            until: addDays(baseDate, horizon - 1),
            lowest_on: minDate,
          },
        },
        as_of: baseAsOf,
        timezone: "Asia/Shanghai",
        data_scope: `cashflow; dataset=${dataset}; preview`,
        coverage: { covered_days: 1, missing_ranges: [], sources: [] },
        formula: "cashflow-forecast-v1",
        refs: ["abs_demo_checking", "rcf_demo_rent", "rcf_demo_salary"],
        warnings: partial ? ["部分订阅周期未知，已按保守口径估算"] : [],
        error: null,
      };
      return env;
    },
    "Importer.ParseQuickCapture": ([rawText, rawAsOf]) => {
      const text = String(rawText ?? "").trim();
      const asOf = String(rawAsOf ?? "2026-11-29T10:00:00+08:00");
      const baseDay = asOf.slice(0, 10) || "2026-11-29";
      const shiftDay = (offset: number) => {
        const dt = new Date(`${baseDay}T00:00:00Z`);
        dt.setUTCDate(dt.getUTCDate() + offset);
        return dt.toISOString().slice(0, 10);
      };
      let businessDate = baseDay;
      if (text.includes("昨天")) businessDate = shiftDay(-1);
      else if (text.includes("大前天")) businessDate = shiftDay(-3);
      else if (text.includes("前天")) businessDate = shiftDay(-2);

      const amountMatch = text.match(/([+-]?)(\d+(?:\.\d{1,2})?)\s*(?:元|块|rmb|cny)?/i);
      const amountMinor = amountMatch?.[2] ? Math.round(Number.parseFloat(amountMatch[2]) * 100) : 0;
      const isIncome = amountMatch?.[1] === "+" || /(?:工资|奖金|报销|收款|转入|收入)/.test(text);
      const isRefund = /(?:退款|退货|返现)/.test(text);
      const direction = isRefund ? "refund" : isIncome ? "income" : "expense";
      const cleaned = text
        .replace(/昨天|今天|前天|大前天/g, " ")
        .replace(/[+-]?\d+(?:\.\d{1,2})?\s*(?:元|块|rmb|cny)?/gi, " ")
        .replace(/\s+/g, " ")
        .trim();
      const merchant = cleaned || null;
      const categoryId = /星巴克|咖啡|餐|饭|外卖|奶茶/.test(text) ? "cat_food" : /地铁|滴滴|打车|高铁|航空/.test(text) ? "cat_transport" : null;
      const draft: QuickCaptureDraft = {
        input: text,
        tokens: amountMinor > 0 ? [{ kind: "amount", text: amountMatch?.[0] ?? "", start: 0, end: 0 }] : [],
        business_date: businessDate,
        occurred_at: `${businessDate}T12:00:00+08:00`,
        amount_minor: amountMinor,
        currency: "CNY",
        direction,
        merchant_name: merchant,
        category_id: categoryId,
        rule_id: categoryId ? "rule_preview_local" : null,
        note: text,
        warnings: amountMinor <= 0 ? ["未识别到明确金额"] : [],
      };
      return draft;
    },
    "Reimbursements.ListClaims": ([rawQuery]) => {
      const q = (rawQuery ?? {}) as ListReimbursementClaimsQuery;
      const items: ReimbursementClaimSnapshot[] = [
        {
          claim_id: "rc_demo_travel",
          title: "北京差旅高铁与住宿",
          counterparty: "云舒科技",
          currency: "CNY",
          status: "partially_settled",
          submitted_on: "2026-11-23",
          revision: 3,
          created_at: "2026-11-23T10:00:00+08:00",
          updated_at: "2026-11-27T14:00:00+08:00",
          claimed_minor: 175300,
          settled_minor: 120000,
          remaining_minor: 55300,
          items: [
            { claim_id: "rc_demo_travel", entry_id: "led_demo_hotel", claimed_minor: 120000, added_at: "2026-11-23T10:01:00+08:00", audit_id: "aud_1", entry_currency: "CNY", entry_merchant: "全季酒店", entry_business_date: "2026-11-22" },
            { claim_id: "rc_demo_travel", entry_id: "led_demo_train", claimed_minor: 55300, added_at: "2026-11-23T10:02:00+08:00", audit_id: "aud_2", entry_currency: "CNY", entry_merchant: "铁路12306", entry_business_date: "2026-11-22" },
          ],
          settlements: [
            { settlement_id: "rs_demo_1", claim_id: "rc_demo_travel", entry_id: "led_demo_reimb", settled_minor: 120000, settled_on: "2026-11-27", audit_id: "aud_3", created_at: "2026-11-27T14:00:00+08:00", entry_direction: "income", entry_currency: "CNY" },
          ],
        },
        {
          claim_id: "rc_demo_office",
          title: "客户招待与办公耗材",
          counterparty: "云舒科技",
          currency: "CNY",
          status: "draft",
          revision: 1,
          created_at: "2026-11-27T09:00:00+08:00",
          updated_at: "2026-11-27T09:00:00+08:00",
          claimed_minor: 32800,
          settled_minor: 0,
          remaining_minor: 32800,
          items: [
            { claim_id: "rc_demo_office", entry_id: "led_demo_coffee", claimed_minor: 32800, added_at: "2026-11-27T09:01:00+08:00", audit_id: "aud_4", entry_currency: "CNY", entry_merchant: "星巴克", entry_business_date: "2026-11-27" },
          ],
          settlements: [],
        },
      ];
      const status = (q.status ?? "all").trim() || "all";
      const filtered = items.filter((c) => status === "all" || (status === "in_transit" ? c.status === "submitted" || c.status === "partially_settled" : c.status === status));
      const payload: ListReimbursementClaimsPayload = {
        items: filtered,
        total: filtered.length,
        in_transit_receivable_minor: 55300,
        currency: "CNY",
      };
      return payload;
    },
    "Reimbursements.GetClaim": () => {
      throw new Error("YUNSHU_NOT_FOUND: preview mode single-claim lookup unavailable");
    },
    "Reimbursements.BasisSummary": ([rawQuery]) => {
      const q = (rawQuery ?? {}) as ReimbursementBasisQuery;
      const basis = q.basis === "net_of_reimbursement" ? "net_of_reimbursement" : "gross";
      const grossSpend = 825600;
      const reimbursable = 208100;
      const env: EnvelopeReimbursementBasisResult = {
        request_id: `req_reimb_${++previewSeq}`,
        state: "complete",
        data: {
          period: q.period || "2026-11",
          basis,
          currency: "CNY",
          gross_spend_minor: grossSpend,
          reimbursable_minor: reimbursable,
          net_personal_spend_minor: basis === "net_of_reimbursement" ? grossSpend - reimbursable : grossSpend,
          gross_income_minor: 1970000,
          settled_income_excluded_minor: 120000,
          net_personal_income_minor: basis === "net_of_reimbursement" ? 1850000 : 1970000,
          in_transit_receivable_minor: 55300,
          active_claim_count: 2,
          settled_claim_count: 0,
          refluxed_claim_count: 0,
          confirmed_expense_count: 12,
        },
        as_of: "2026-11-29T10:00:00+08:00",
        timezone: "Asia/Shanghai",
        data_scope: `reimbursement; dataset=${dataset}; basis=${basis}`,
        coverage: { covered_days: 24, missing_ranges: [], sources: [] },
        formula: basis === "net_of_reimbursement" ? "agg-net-reimb-v1" : "agg-v1",
        refs: ["rc_demo_travel", "rc_demo_office"],
        warnings: [],
        error: null,
      };
      return env;
    },
    "Reimbursements.CreateClaim": ([rawReq]): ReimbursementWriteResult => {
      void (rawReq as ReimbursementClaimCreateRequest);
      throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据模式为只读，切换到真实数据后可新建报销单");
    },
    "Reimbursements.AddItem": ([rawId, rawReq]): ReimbursementWriteResult => {
      void rawId;
      void (rawReq as ReimbursementItemAddRequest);
      throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据模式为只读，切换到真实数据后可添加报销项");
    },
    "Reimbursements.RemoveItem": ([rawId, rawReq]): ReimbursementWriteResult => {
      void rawId;
      void (rawReq as ReimbursementItemRemoveRequest);
      throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据模式为只读，切换到真实数据后可移除报销项");
    },
    "Reimbursements.TransitionClaim": ([rawId, rawReq]): ReimbursementWriteResult => {
      void rawId;
      void (rawReq as ReimbursementTransitionRequest);
      throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据模式为只读，切换到真实数据后可变更报销状态");
    },
    "Reimbursements.RecordSettlement": ([rawId, rawReq]): ReimbursementWriteResult => {
      void rawId;
      void (rawReq as ReimbursementSettlementRequest);
      throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据模式为只读，切换到真实数据后可登记结清");
    },
    "FX.ListDefaultRates": (): FXDefaultRate[] =>
      defaultFxRateState[dataset].map((item) => ({ ...item })),
    "FX.UpsertDefaultRate": ([rawReq]): FXDefaultRate => {
      const req = (rawReq ?? {}) as FXDefaultRateUpsertRequest;
      const base = String(req.base_currency ?? "").trim().toUpperCase();
      if (!isValidFxCurrency(base) || base === "CNY") {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: base_currency 必须为非 CNY 的有效 ISO 4217 币种 "${req.base_currency ?? ""}"`);
      }
      if (!Number.isSafeInteger(req.rate_num) || !Number.isSafeInteger(req.rate_den) || req.rate_num <= 0 || req.rate_den <= 0) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: rate_num 与 rate_den 必须为正整数");
      }
      const nowIso = new Date().toISOString();
      const list = defaultFxRateState[dataset];
      const idx = list.findIndex((item) => item.base_currency === base);
      const next: FXDefaultRate = {
        base_currency: base,
        quote_currency: "CNY",
        rate_num: req.rate_num,
        rate_den: req.rate_den,
        enabled: req.enabled ?? (idx >= 0 ? list[idx]!.enabled : true),
        updated_at: nowIso,
      };
      if (idx >= 0) {
        list[idx] = next;
      } else {
        list.push(next);
      }
      return { ...next };
    },
    "FX.SetDefaultRateEnabled": ([rawBase, rawEnabled]): FXDefaultRate => {
      const base = String(rawBase ?? "").trim().toUpperCase();
      const list = defaultFxRateState[dataset];
      const idx = list.findIndex((item) => item.base_currency === base);
      if (idx < 0) {
        throw new Error(`YUNSHU_NOT_FOUND: 未找到币种 "${base}" 的默认固定汇率`);
      }
      const updated: FXDefaultRate = {
        ...list[idx]!,
        enabled: Boolean(rawEnabled),
        updated_at: new Date().toISOString(),
      };
      list[idx] = updated;
      return { ...updated };
    },
    "FX.ListSnapshots": ([rawBase, rawQuote]): FXRateSnapshot[] => {
      const base = String(rawBase ?? "").trim().toUpperCase();
      const quote = String(rawQuote ?? "").trim().toUpperCase();
      if (base && !isValidFxCurrency(base)) {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: base_currency 无效或不支持的币种 "${rawBase}"`);
      }
      if (quote && !isValidFxCurrency(quote)) {
        throw new Error(`YUNSHU_INVALID_ARGUMENT: quote_currency 无效或不支持的币种 "${rawQuote}"`);
      }
      return fxState[dataset].filter(
        (item) => (!base || item.base_currency === base) && (!quote || item.quote_currency === quote),
      );
    },
    "FX.RecordSnapshot": ([rawReq]): FXSnapshotWriteResult => {
      if (dataset === "demo") {
        throw new Error("YUNSHU_PERMISSION_DENIED: 演示数据模式为只读，请切换到真实数据后再录入汇率快照");
      }
      const req = (rawReq ?? {}) as FXSnapshotWriteRequest;
      const base = String(req.base_currency ?? "").trim().toUpperCase();
      const quote = String(req.quote_currency ?? "").trim().toUpperCase();
      if (!isValidFxCurrency(base) || !isValidFxCurrency(quote) || base === quote) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: 源币种与目标币种必须为不同的有效 ISO 4217 币种");
      }
      if (!Number.isSafeInteger(req.rate_num) || !Number.isSafeInteger(req.rate_den) || req.rate_num <= 0 || req.rate_den <= 0) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: rate_num 与 rate_den 必须为正整数");
      }
      const rateRef = String(req.rate_ref ?? "").trim();
      if (!rateRef) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: rate_ref 必填");
      }
      const staleAfter = Number(req.stale_after_seconds);
      if (!Number.isSafeInteger(staleAfter) || staleAfter <= 0) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: stale_after_seconds 必须大于 0");
      }
      const seq = ++previewSeq;
      const nowIso = new Date().toISOString();
      const snapshot: FXRateSnapshot = {
        snapshot_id: `fx_preview_${seq}`,
        base_currency: base,
        quote_currency: quote,
        rate_num: req.rate_num,
        rate_den: req.rate_den,
        rate_ref: rateRef,
        rate_timestamp: String(req.rate_timestamp ?? "").trim() || nowIso,
        stale_after_seconds: staleAfter,
        rounding_mode: "half_away_from_zero",
        confirmed_by: "preview-user",
        audit_id: `aud_fx_${seq}`,
        created_at: nowIso,
      };
      fxState[dataset].unshift(snapshot);
      return {
        snapshot_id: snapshot.snapshot_id,
        audit_id: snapshot.audit_id,
        after_hash: `sha256:fx_${seq}`,
        event_hash: `sha256:fx_ev_${seq}`,
        change_id: `chg_fx_${seq}`,
        change_seq: seq,
        occurred_at: nowIso,
        idempotent_replay: false,
        snapshot,
      };
    },
    "FX.LookupDateRate": ([rawBase, rawQuote, rawDate]): FXDateRateResult =>
      lookupDateRateFor(dataset, String(rawBase ?? ""), String(rawQuote ?? ""), String(rawDate ?? "")),
    "FX.ConvertCurrentMonth": ([rawReporting]): EnvelopeFXConversionReport => {
      const reporting = String(rawReporting ?? "CNY").trim().toUpperCase() || "CNY";
      const baseAsOf = visualInfo?.as_of ?? (snap[dataset]["Workspace.Info"] as WorkspaceInfo | undefined)?.as_of ?? "2026-11-29T10:00:00+08:00";
      if (!isValidFxCurrency(reporting)) {
        return {
          request_id: `req_fx_preview_${++previewSeq}`,
          state: "error",
          data: null,
          as_of: baseAsOf,
          timezone: "Asia/Shanghai",
          data_scope: `fx.convert_current_month; dataset=${dataset}; preview`,
          coverage: { covered_days: 0, missing_ranges: [], sources: [] },
          formula: "fx-v1",
          refs: [],
          warnings: [],
          error: {
            code: "YUNSHU_INVALID_ARGUMENT",
            message: `reporting_currency 无效或不支持的币种 "${reporting}"`,
            retryable: false,
          },
        };
      }
      const entriesPage = snap[dataset]["Ledger.Entries"] as EntriesPage | undefined;
      const monthPrefix = baseAsOf.slice(0, 7);
      const confirmedRows = (entriesPage?.rows ?? []).filter(
        (r) => r.status === "confirmed" && r.business_date.startsWith(monthPrefix) && (r.direction === "expense" || r.direction === "refund"),
      );
      const sourceRows =
        visualKey === "currency_mixed"
          ? [
              ...confirmedRows.slice(0, 2),
              { entry_id: "led_preview_usd_1", amount_minor: 9900, currency: "USD", direction: "expense" },
            ]
          : confirmedRows;

      const items: FXConversionItem[] = [];
      const refs: string[] = [];
      const warnings: string[] = [];
      const pushUnique = (arr: string[], val: string) => {
        if (!arr.includes(val)) arr.push(val);
      };

      let sum = 0;
      let convertedCount = 0;
      let unconvertedCount = 0;
      for (const row of sourceRows) {
        const signedSource = row.direction === "refund" ? -row.amount_minor : row.amount_minor;
        if (row.currency === reporting) {
          sum += signedSource;
          convertedCount += 1;
          items.push({
            ref: row.entry_id,
            source_minor: signedSource,
            source_currency: row.currency,
            target_minor: signedSource,
            target_currency: reporting,
            converted: true,
          });
          continue;
        }
        const match = fxState[dataset].find((s) => s.base_currency === row.currency && s.quote_currency === reporting);
        if (!match) {
          const warn = `fx_missing:${row.currency}/${reporting}`;
          pushUnique(warnings, warn);
          unconvertedCount += 1;
          items.push({
            ref: row.entry_id,
            source_minor: signedSource,
            source_currency: row.currency,
            target_minor: null,
            target_currency: reporting,
            warning: warn,
            converted: false,
          });
          continue;
        }
        const convertedMinor = convertMinorBigInt(signedSource, row.currency, reporting, match.rate_num, match.rate_den);
        if (convertedMinor == null) {
          const warn = "YUNSHU_AMOUNT_OVERFLOW";
          pushUnique(warnings, warn);
          unconvertedCount += 1;
          items.push({
            ref: row.entry_id,
            source_minor: signedSource,
            source_currency: row.currency,
            target_minor: null,
            target_currency: reporting,
            warning: warn,
            converted: false,
          });
          continue;
        }
        sum += convertedMinor;
        convertedCount += 1;
        pushUnique(refs, match.snapshot_id);
        pushUnique(refs, `rate_ref:${match.rate_ref}`);
        items.push({
          ref: row.entry_id,
          source_minor: signedSource,
          source_currency: row.currency,
          target_minor: convertedMinor,
          target_currency: reporting,
          snapshot_id: match.snapshot_id,
          rate_ref: match.rate_ref,
          converted: true,
        });
      }

      const reportState = unconvertedCount === 0 ? "complete" : convertedCount > 0 ? "partial" : "error";
      const report: FXConversionReport = {
        state: reportState,
        reporting_currency: reporting,
        conversion_as_of: baseAsOf,
        total_minor: unconvertedCount === 0 ? sum : null,
        converted_count: convertedCount,
        unconverted_count: unconvertedCount,
        items,
        refs,
        warnings,
      };
      return {
        request_id: `req_fx_preview_${++previewSeq}`,
        state: reportState,
        data: report,
        as_of: baseAsOf,
        timezone: "Asia/Shanghai",
        data_scope: `fx.convert_current_month; dataset=${dataset}; period=${monthPrefix}; confirmed_only`,
        coverage: { covered_days: 0, missing_ranges: [], sources: [] },
        formula: "fx-v1",
        refs,
        warnings,
        error: null,
      };
    },
    "Appearance.Get": ([entityType, entityID]): EntityAppearance | null => {
      const et = String(entityType ?? "").trim();
      const eid = String(entityID ?? "").trim();
      if (!et || !eid) return null;
      return appearanceState[dataset].get(`${et}:${eid}`) ?? null;
    },
    "Appearance.List": ([entityType]): EntityAppearance[] => {
      const et = String(entityType ?? "").trim();
      const items = Array.from(appearanceState[dataset].values());
      if (!et) return items;
      return items.filter((item) => item.entity_type === et);
    },
    "Appearance.Upsert": ([rawReq]): EntityAppearance => {
      const req = (rawReq ?? {}) as EntityAppearanceUpsertRequest;
      const et = String(req.entity_type ?? "").trim();
      const eid = String(req.entity_id ?? "").trim();
      if (!et || !eid) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: entity_type 和 entity_id 不能为空");
      }
      const key = `${et}:${eid}`;
      const existing = appearanceState[dataset].get(key);
      const next: EntityAppearance = {
        appearance_id: existing?.appearance_id ?? `apr_prev_${++previewSeq}`,
        entity_type: et,
        entity_id: eid,
        icon_mode: String(req.icon_mode ?? "brand").trim() || "brand",
        icon_value: String(req.icon_value ?? "").trim(),
        card_style: String(req.card_style ?? "default").trim() || "default",
        updated_at: new Date().toISOString(),
        audit_id: `aud_apr_prev_${++previewSeq}`,
      };
      appearanceState[dataset].set(key, next);
      return next;
    },
    "Appearance.CacheIconURL": ([rawReq]): CacheIconURLResult => {
      const req = (rawReq ?? {}) as CacheIconURLRequest;
      const rawUrl = String(req.url ?? "").trim();
      if (!/^https:\/\/.+/i.test(rawUrl)) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: 仅支持 https:// 开头的图标链接");
      }
      const seq = ++previewSeq;
      const svg = encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="currentColor" opacity="0.12"/><text x="32" y="39" font-size="24" text-anchor="middle" fill="currentColor">Y</text></svg>`,
      );
      return {
        blob_id: `blob_icon_prev_${seq}`,
        link_id: `lnk_icon_prev_${seq}`,
        data_url: `data:image/svg+xml;utf8,${svg}`,
        mime_type: "image/svg+xml",
      };
    },
    "AgentAuth.Status": (): VaultStatus => buildPreviewVaultStatus(),
    "AgentAuth.ListPendingConfirmations": () => pendingConfirmations.map(item => ({
      ...item, state: Date.now() >= Date.parse(item.expires_at) ? "expired" : "pending",
    })),
    "AgentAuth.RejectPendingConfirmation": ([tokenID]) => {
      const index = pendingConfirmations.findIndex(item => item.token_id === tokenID);
      if (index < 0) throw new Error("YUNSHU_NOT_FOUND: 确认请求不存在");
      pendingConfirmations.splice(index, 1);
      recordPreviewAgentAudit("confirmation.rejected", "confirmation:" + tokenID);
    },
    "AgentAuth.InitializeVault": ([rawReq]): VaultStatus => {
      const req = (rawReq ?? {}) as InitializeAgentVaultRequest;
      if (agentAuthState.initialized) {
        throw new Error("YUNSHU_CONFLICT: 密钥保险箱已初始化");
      }
      const pass = String(req.passphrase ?? "");
      if (pass.length < 8) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: 主密码长度至少为 8 位");
      }
      agentAuthState.initialized = true;
      agentAuthState.passphrase = pass;
      agentAuthState.policy = {
        vault_initialized: true,
        require_mcp_key: Boolean(req.require_mcp_key),
        require_cli_key: Boolean(req.require_cli_key),
        kill_switch: Boolean(req.kill_switch),
        updated_at: new Date().toISOString(),
      };
      recordPreviewAgentAudit("agent_auth.init", "agent_vault");
      return buildPreviewVaultStatus();
    },
    "AgentAuth.UpdatePolicy": ([rawReq]): AgentAccessPolicy => {
      const req = (rawReq ?? {}) as UpdateAgentPolicyRequest;
      if (!agentAuthState.initialized) {
        throw new Error("YUNSHU_FAILED_PRECONDITION: 请先初始化密钥保险箱");
      }
      if (String(req.passphrase ?? "") !== agentAuthState.passphrase) {
        throw new Error("YUNSHU_AUTH_FAILED: 主密码校验失败");
      }
      agentAuthState.policy = {
        vault_initialized: true,
        require_mcp_key: Boolean(req.require_mcp_key),
        require_cli_key: Boolean(req.require_cli_key),
        kill_switch: Boolean(req.kill_switch),
        updated_at: new Date().toISOString(),
      };
      recordPreviewAgentAudit("agent_auth.policy", "agent_vault");
      return { ...agentAuthState.policy };
    },
    "AgentAuth.CreateKey": ([rawReq]): IssuedKeyResult => {
      const req = (rawReq ?? {}) as CreateAgentKeyRequest;
      if (!agentAuthState.initialized) {
        throw new Error("YUNSHU_FAILED_PRECONDITION: 请先初始化密钥保险箱");
      }
      if (String(req.passphrase ?? "") !== agentAuthState.passphrase) {
        throw new Error("YUNSHU_AUTH_FAILED: 主密码校验失败");
      }
      const name = String(req.name ?? "").trim();
      if (!name) {
        throw new Error("YUNSHU_INVALID_ARGUMENT: Key 名称不能为空");
      }
      const channel = (String(req.channel ?? "mcp").trim().toLowerCase() || "mcp") as "mcp" | "cli" | "both";
      const scopes = Array.isArray(req.scopes) && req.scopes.length > 0 ? [...req.scopes] : ["R"];
      const { plaintext, prefix } = makePreviewKeyToken(channel);
      const keyId = `agk_prev_${++agentAuthState.seq}`;
      const summary: AgentKeySummary = {
        key_id: keyId,
        name,
        key_prefix: prefix,
        channel,
        scopes,
        allowed_tools: req.allowed_tools && req.allowed_tools.length > 0 ? [...req.allowed_tools] : undefined,
        allowed_commands: req.allowed_commands && req.allowed_commands.length > 0 ? [...req.allowed_commands] : undefined,
        account_ids: req.account_ids && req.account_ids.length > 0 ? [...req.account_ids] : undefined,
        allow_sensitive: Boolean(req.allow_sensitive),
        allow_render: Boolean(req.allow_render),
        enabled: true,
        status: "active",
        created_at: new Date().toISOString(),
        expires_at: req.expires_at ? String(req.expires_at) : undefined,
        use_count: 0,
      };
      agentAuthState.keys.unshift(summary);
      recordPreviewAgentAudit("agent_auth.key.create", `agent_key:${keyId}`);
      return { key: { ...summary }, plaintext_key: plaintext };
    },
    "AgentAuth.SetKeyEnabled": ([rawReq]): AgentKeySummary => {
      const req = (rawReq ?? {}) as SetAgentKeyEnabledRequest;
      if (!agentAuthState.initialized) {
        throw new Error("YUNSHU_FAILED_PRECONDITION: 请先初始化密钥保险箱");
      }
      if (String(req.passphrase ?? "") !== agentAuthState.passphrase) {
        throw new Error("YUNSHU_AUTH_FAILED: 主密码校验失败");
      }
      const found = agentAuthState.keys.find((k) => k.key_id === req.key_id);
      if (!found) {
        throw new Error("YUNSHU_NOT_FOUND: 未找到指定 Agent Key");
      }
      if (found.status === "revoked") {
        throw new Error("YUNSHU_CONFLICT: 已吊销的 Key 无法重新启用");
      }
      found.enabled = Boolean(req.enabled);
      found.status = found.enabled ? "active" : "paused";
      recordPreviewAgentAudit("agent_auth.key.toggle", `agent_key:${found.key_id}`);
      return { ...found };
    },
    "AgentAuth.RotateKey": ([rawReq]): IssuedKeyResult => {
      const req = (rawReq ?? {}) as RotateAgentKeyRequest;
      if (!agentAuthState.initialized) {
        throw new Error("YUNSHU_FAILED_PRECONDITION: 请先初始化密钥保险箱");
      }
      if (String(req.passphrase ?? "") !== agentAuthState.passphrase) {
        throw new Error("YUNSHU_AUTH_FAILED: 主密码校验失败");
      }
      const found = agentAuthState.keys.find((k) => k.key_id === req.key_id);
      if (!found) {
        throw new Error("YUNSHU_NOT_FOUND: 未找到指定 Agent Key");
      }
      if (found.status === "revoked") {
        throw new Error("YUNSHU_CONFLICT: 已吊销的 Key 无法轮换");
      }
      const { plaintext, prefix } = makePreviewKeyToken(found.channel);
      found.key_prefix = prefix;
      recordPreviewAgentAudit("agent_auth.key.rotate", `agent_key:${found.key_id}`);
      return { key: { ...found }, plaintext_key: plaintext };
    },
    "AgentAuth.RevokeKey": ([rawReq]): AgentKeySummary => {
      const req = (rawReq ?? {}) as RevokeAgentKeyRequest;
      if (!agentAuthState.initialized) {
        throw new Error("YUNSHU_FAILED_PRECONDITION: 请先初始化密钥保险箱");
      }
      if (String(req.passphrase ?? "") !== agentAuthState.passphrase) {
        throw new Error("YUNSHU_AUTH_FAILED: 主密码校验失败");
      }
      const found = agentAuthState.keys.find((k) => k.key_id === req.key_id);
      if (!found) {
        throw new Error("YUNSHU_NOT_FOUND: 未找到指定 Agent Key");
      }
      found.enabled = false;
      found.status = "revoked";
      found.revoked_at = new Date().toISOString();
      recordPreviewAgentAudit("agent_auth.key.revoke", `agent_key:${found.key_id}`);
      return { ...found };
    },
    ...createPreviewV2Handlers(),
  };
  return handlers;
}
