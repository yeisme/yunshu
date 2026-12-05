import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  ArrowDownRight,
  ArrowUpRight,
  Briefcase,
  CalendarRange,
  ChevronRight,
  CircleCheck,
  Ellipsis,
  Hourglass,
  Link2,
  PenLine,
  Plus,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import {
  Ventures as VenturesApi,
  type VentureLinkRecord,
  type VentureMonthlyOutput,
  type VentureMonthlyPoint,
  type VenturePnL as GoVenturePnL,
  type VenturePortfolioAnalytics,
  type VentureRecord,
  type VentureSnapshot,
} from "@/mygo";
import { useEntityAppearances } from "@/lib/appearance-service";
import { useWorkspace } from "@/lib/go";
import { usePageAnchors, type PageAnchorItem } from "@/lib/page-anchors";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import {
  formatMomDelta,
  VentureAnalyticsCharts,
  type VentureMonthsWindow,
} from "@/components/yunshu/charts/VentureAnalyticsCharts";
import { SvgSparkline } from "@/components/yunshu/charts/InteractiveSvgPrimitives";
import { EmptyState, formatUserError } from "@/components/yunshu/EmptyState";
import { navigateToPlanningTimeline } from "@/lib/timeline-events";
import { EntityAvatar } from "@/components/yunshu/EntityAvatar";
import { PageToolbar } from "@/components/yunshu/PageToolbar";
import { AnimatedAmount, RubberStamp, TicketSplitBar } from "@/components/yunshu/motion/MotionPrimitives";
import { PaybackProgressBar, VentureDetailSheet } from "@/components/yunshu/VentureDetailSheet";
import { VentureLinkDialog, type CrossVentureLinkRef } from "@/components/yunshu/VentureLinkDialog";
import {
  listVentureSnapshots,
  updateVentureRecord,
  VentureArchiveDialog,
  VentureFormDialog,
  VentureQuickRecordDialog,
  type VenturePreset,
} from "@/components/yunshu/venture";
import { generateDomainIdempotencyKey } from "@/components/yunshu/shared/form-utils";
import { money } from "@/lib/format";
import { ICONS } from "@/lib/icons";
import { cn } from "@/lib/utils";
import {
  deriveAllVenturesOverview,
  deriveDemoVenturePortfolioAnalytics,
  derivePaybackBarLayout,
  formatShareBp,
  invalidateRealVenturesCache,
  monthDateRange,
  useVentures,
  VENTURE_KIND_LABEL,
  VENTURE_STATUS_META,
  type Venture,
  type VentureKind,
  type VentureLink,
  type VentureLinkRole,
  type VenturePnl,
  type VentureStatus,
  type VentureSubjectKind,
} from "@/lib/ventures";

interface VentureStarterPreset extends VenturePreset {
  id: string;
  exampleCostNote: string;
}

const VENTURE_STARTER_PRESETS: VentureStarterPreset[] = [
  {
    id: "video",
    name: "视频创作",
    kind: "content",
    outputUnit: "期视频",
    exampleCostNote: "B站大会员 ¥25/月按 60% 计入（40% 个人追番）+ 麦克风摊销",
    notes: "B站数码与效率频道；大会员与网盘按比例分摊进成本，对照创作激励与商单收入。",
  },
  {
    id: "indie",
    name: "独立开发工具",
    kind: "product",
    outputUnit: "个版本",
    exampleCostNote: "云服务器、JetBrains、域名按 70%–100% 计入开发成本",
    notes: "个人桌面工具或插件开发，独立核算订阅/服务器投入与授权收入的回本进度。",
  },
  {
    id: "writing",
    name: "技术专栏连载",
    kind: "content",
    outputUnit: "篇专栏",
    exampleCostNote: "Notion 按 40% 计入 + 域名与封面约稿，按篇计算单期成本",
    notes: "长文专栏与电子书连载，持续跟踪净收益并导出每月对账 Markdown。",
  },
];

function adaptGoVenturePnl(
  record: VentureRecord & { revision?: number },
  goPnl: GoVenturePnL | undefined,
  monthPnl: GoVenturePnL | undefined,
  rawLinks: VentureLinkRecord[] | undefined,
  asOfMonth: string,
  monthlyOutputs: Record<string, number | null>,
  monthlySeries?: VentureMonthlyPoint[],
  outputUnit?: string | null,
): VenturePnl {
  const rev = goPnl?.revenue_minor ?? 0;
  const cost = goPnl?.cost_minor ?? 0;
  const net = goPnl?.net_minor ?? (rev - cost);
  const monthRev = monthPnl?.revenue_minor ?? 0;
  const monthCost = monthPnl?.cost_minor ?? 0;
  const monthNet = monthPnl?.net_minor ?? (monthRev - monthCost);
  const paybackRatio = goPnl?.payback_bp != null ? goPnl.payback_bp / 10000 : cost > 0 ? rev / cost : null;
  const paidBack = cost > 0 && rev >= cost;
  const pnlItemMap = new Map((goPnl?.links ?? []).map((item) => [item.link_id, item]));
  const linkSource = rawLinks && rawLinks.length > 0 ? rawLinks : null;
  const links: VentureLink[] = linkSource
    ? linkSource.map((raw) => {
        const enriched = pnlItemMap.get(raw.link_id);
        return {
          link_id: raw.link_id,
          venture_id: record.venture_id,
          subject_kind: (["entry", "subscription", "asset"].includes(raw.subject_kind) ? raw.subject_kind : "entry") as VentureSubjectKind,
          subject_id: raw.subject_id,
          subject_label: enriched?.label ?? raw.subject_id,
          category_id: null,
          role: (["cost", "revenue", "both", "shared"].includes(raw.role) ? raw.role : "cost") as VentureLinkRole,
          share_bp: raw.share_bp,
          attribution: raw.attribution === "direct" ? "direct" : "allocated",
          cost_bucket: raw.role === "revenue" ? null : raw.subject_kind === "subscription" ? "subscription" : raw.subject_kind === "asset" ? "amortization" : "one_time",
          revenue_source: raw.role === "revenue" ? (enriched?.label ?? raw.subject_id) : null,
          amount_minor: enriched?.source_amount_minor ?? 0,
          business_date: record.started_on,
          note: raw.note,
        };
      })
    : (goPnl?.links ?? []).map((item) => ({
        link_id: item.link_id,
        venture_id: record.venture_id,
        subject_kind: (["entry", "subscription", "asset"].includes(item.subject_kind) ? item.subject_kind : "entry") as VentureSubjectKind,
        subject_id: item.subject_id,
        subject_label: item.label,
        category_id: null,
        role: (["cost", "revenue", "both", "shared"].includes(item.role) ? item.role : "cost") as VentureLinkRole,
        share_bp: item.share_bp,
        attribution: item.attribution === "direct" ? "direct" : "allocated",
        cost_bucket: item.role === "revenue" ? null : item.subject_kind === "subscription" ? "subscription" : item.subject_kind === "asset" ? "amortization" : "one_time",
        revenue_source: item.role === "revenue" ? item.label : null,
        amount_minor: item.source_amount_minor,
        business_date: record.started_on,
        note: item.note,
      }));
  const costLinks = links.filter((l) => l.role !== "revenue");
  const minBp = costLinks.length ? Math.min(...costLinks.map((l) => l.share_bp)) : null;
  const maxBp = costLinks.length ? Math.max(...costLinks.map((l) => l.share_bp)) : null;
  const subCost = goPnl?.subscription_cost_minor ?? 0;
  const amortCost = goPnl?.asset_amort_minor ?? 0;
  const oneTimeCost = goPnl?.entry_cost_minor ?? 0;
  const curOutput = monthlyOutputs[asOfMonth] ?? (monthPnl && monthPnl.output_count > 0 ? monthPnl.output_count : null);
  const validCurOutput = curOutput != null && curOutput > 0 ? curOutput : null;
  const monthly =
    monthlySeries && monthlySeries.length > 0
      ? monthlySeries.map((pt) => ({
          month: pt.month,
          revenue_minor: pt.revenue_minor,
          cost_minor: pt.cost_minor,
          net_minor: pt.net_minor,
          output_count: pt.output_count > 0 ? pt.output_count : (monthlyOutputs[pt.month] ?? null),
        }))
      : [{ month: asOfMonth, revenue_minor: monthRev, cost_minor: monthCost, net_minor: monthNet, output_count: validCurOutput }];

  return {
    venture: {
      venture_id: record.venture_id,
      name: record.name,
      kind: (["content", "service", "product", "other"].includes(record.kind) ? record.kind : "other") as VentureKind,
      started_on: record.started_on,
      ended_on: record.ended_on,
      status: (["active", "paused", "ended"].includes(record.status) ? record.status : "active") as VentureStatus,
      revenue_target_minor: record.revenue_target_minor,
      notes: record.notes,
      created_at: record.created_at,
      revision: record.revision ?? 1,
      output_unit: outputUnit ?? null,
      monthly_outputs: monthlyOutputs,
    },
    links,
    as_of_month: asOfMonth,
    total_revenue_minor: rev,
    total_cost_minor: cost,
    total_net_minor: net,
    month_revenue_minor: monthRev,
    month_cost_minor: monthCost,
    month_net_minor: monthNet,
    payback_ratio: paybackRatio,
    paid_back: paidBack,
    projected_payback_month: paidBack ? asOfMonth : null,
    projected_payback_reason: paidBack ? "累计收入已覆盖累计成本" : cost <= 0 ? "暂无已归属成本" : "尚未达成回本，需更多月度记录推算",
    monthly,
    cost_breakdown: [
      { bucket: "subscription", label: "订阅", amount_minor: subCost, ratio: cost > 0 ? subCost / cost : 0 },
      { bucket: "amortization", label: "设备摊销", amount_minor: amortCost, ratio: cost > 0 ? amortCost / cost : 0 },
      { bucket: "one_time", label: "一次性", amount_minor: oneTimeCost, ratio: cost > 0 ? oneTimeCost / cost : 0 },
    ],
    revenue_sources: rev > 0 ? [{ source: "已归属收入", amount_minor: rev, ratio: 1 }] : [],
    current_output_count: validCurOutput,
    unit_cost_minor: validCurOutput != null ? Math.round(monthCost / validCurOutput) : null,
    unit_revenue_minor: validCurOutput != null ? Math.round(monthRev / validCurOutput) : null,
    cost_share_range: minBp != null && maxBp != null ? { min_bp: minBp, max_bp: maxBp } : null,
  };
}

/**
 * 事业损益总览页：
 * - real 数据集直连 Go SQLite 事务绑定（Ventures.*Record / LinkVentureSubject / UnlinkVentureSubject）
 * - demo 数据集展示固定演示事业与跨页分摊示例（由 App 顶栏统一标识「演示数据 · 非真实」）
 */
export default function VenturesPage() {
  const { info, version } = useWorkspace();
  const isReal = info?.dataset === "real";
  const asOfYmd = info?.as_of.slice(0, 10) ?? "2026-11-30";
  const asOfMonth = asOfYmd.slice(0, 7);

  // 预加载事业实体自定义图标缓存
  useEntityAppearances("venture", version);

  const demoStore = useVentures();
  const [realItems, setRealItems] = useState<VenturePnl[] | null>(null);
  const [realAllLinks, setRealAllLinks] = useState<CrossVentureLinkRef[]>([]);
  const [realOutputsByVenture, setRealOutputsByVenture] = useState<Record<string, Record<string, number | null>>>({});
  const [realAnalytics, setRealAnalytics] = useState<VenturePortfolioAnalytics | null>(null);
  const [analyticsMonths, setAnalyticsMonths] = useState<VentureMonthsWindow>(6);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [realLoading, setRealLoading] = useState(false);
  const [realError, setRealError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [formMode, setFormMode] = useState<"create" | "edit">("create");
  const [editingVenture, setEditingVenture] = useState<Venture | null>(null);
  const [createPreset, setCreatePreset] = useState<VentureStarterPreset | null>(null);
  const [archivingVenture, setArchivingVenture] = useState<Venture | null>(null);
  const [linkingVenture, setLinkingVenture] = useState<Venture | null>(null);
  const [quickRecordOpen, setQuickRecordOpen] = useState(false);
  const [quickRecordVentureId, setQuickRecordVentureId] = useState<string | null>(null);
  const [quickRecordDirection, setQuickRecordDirection] = useState<"income" | "expense">("income");
  const [liveStatus, setLiveStatus] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | VentureStatus>("all");
  const [sortBy, setSortBy] = useState<"net" | "revenue" | "payback">("net");

  const openQuickRecord = useCallback(
    (ventureId: string | null = null, direction: "income" | "expense" = "income") => {
      setQuickRecordVentureId(ventureId);
      setQuickRecordDirection(direction);
      setQuickRecordOpen(true);
    },
    [],
  );

  const openCreateDialog = useCallback((preset: VentureStarterPreset | null = null) => {
    setFormMode("create");
    setEditingVenture(null);
    setCreatePreset(preset);
    setFormOpen(true);
  }, []);

  useEffect(() => {
    const handleOpenQuickRecord = (event: Event) => {
      const detail = (
        event as CustomEvent<{ direction?: "income" | "expense"; ventureId?: string } | undefined>
      ).detail;
      const dir = detail?.direction === "expense" ? "expense" : "income";
      const vId = typeof detail?.ventureId === "string" && detail.ventureId ? detail.ventureId : null;
      openQuickRecord(vId, dir);
    };
    const handleOpenCreateVenture = () => {
      openCreateDialog(null);
    };
    window.addEventListener("yunshu:open-venture-quick-record", handleOpenQuickRecord);
    window.addEventListener("yunshu:open-create-venture", handleOpenCreateVenture);
    return () => {
      window.removeEventListener("yunshu:open-venture-quick-record", handleOpenQuickRecord);
      window.removeEventListener("yunshu:open-create-venture", handleOpenCreateVenture);
    };
  }, [openQuickRecord, openCreateDialog]);

  const openEditDialog = (venture: Venture) => {
    setFormMode("edit");
    setEditingVenture(venture);
    setCreatePreset(null);
    setFormOpen(true);
  };

  const loadRealVentures = useCallback(async () => {
    setRealLoading(true);
    setRealError(null);
    try {
      const { from: monthFrom, to: monthTo } = monthDateRange(asOfMonth);
      const [snapshots, summary, monthSummary] = await Promise.all([
        listVentureSnapshots().catch(async (): Promise<VentureSnapshot[]> => {
          const legacy = await VenturesApi.listVentures();
          return (legacy ?? []).map((r) => ({ ...r, revision: 1, updated_at: null }));
        }),
        VenturesApi.venturePnLAll("2000-01-01", asOfYmd),
        VenturesApi.venturePnLAll(monthFrom, monthTo),
      ]);
      const list = snapshots ?? [];
      const [linkLists, seriesLists, outputLists] = await Promise.all([
        Promise.all(list.map((r) => VenturesApi.listVentureLinks(r.venture_id).catch(() => [] as VentureLinkRecord[]))),
        Promise.all(list.map((r) => VenturesApi.ventureMonthlyPnL(r.venture_id, 6, asOfMonth).catch(() => [] as VentureMonthlyPoint[]))),
        Promise.all(list.map((r) => VenturesApi.listMonthlyOutputs(r.venture_id).catch(() => [] as VentureMonthlyOutput[]))),
      ]);
      const linksByVenture = new Map<string, VentureLinkRecord[]>();
      const seriesByVenture = new Map<string, VentureMonthlyPoint[]>();
      const outputsMapByVenture: Record<string, Record<string, number | null>> = {};
      const unitByVenture = new Map<string, string | null>();
      const flattened: CrossVentureLinkRef[] = [];
      list.forEach((r, idx) => {
        const rows = linkLists[idx] ?? [];
        linksByVenture.set(r.venture_id, rows);
        seriesByVenture.set(r.venture_id, seriesLists[idx] ?? []);
        const outRows = outputLists[idx] ?? [];
        const outMap: Record<string, number | null> = {};
        let unitLabel: string | null = null;
        for (const o of outRows) {
          outMap[o.month] = o.output_count > 0 ? o.output_count : null;
          if (o.unit_label) unitLabel = o.unit_label;
        }
        outputsMapByVenture[r.venture_id] = outMap;
        unitByVenture.set(r.venture_id, unitLabel);
        for (const row of rows) {
          flattened.push({
            link_id: row.link_id,
            venture_id: row.venture_id,
            subject_kind: row.subject_kind,
            subject_id: row.subject_id,
            share_bp: row.share_bp,
          });
        }
      });
      setRealAllLinks(flattened);
      setRealOutputsByVenture(outputsMapByVenture);

      const pnlMap = new Map((summary?.items ?? []).map((item) => [item.venture_id, item]));
      const monthMap = new Map((monthSummary?.items ?? []).map((item) => [item.venture_id, item]));
      setRealItems(
        list.map((r) =>
          adaptGoVenturePnl(
            r,
            pnlMap.get(r.venture_id),
            monthMap.get(r.venture_id),
            linksByVenture.get(r.venture_id),
            asOfMonth,
            outputsMapByVenture[r.venture_id] ?? {},
            seriesByVenture.get(r.venture_id),
            unitByVenture.get(r.venture_id),
          ),
        ),
      );
    } catch (e) {
      setRealError(formatUserError(e, "读取事业记录").inlineText);
      setRealItems([]);
      setRealAllLinks([]);
    } finally {
      setRealLoading(false);
    }
  }, [asOfYmd, asOfMonth]);

  const loadRealAnalytics = useCallback(async (monthsWin: VentureMonthsWindow) => {
    setAnalyticsLoading(true);
    try {
      const res = await VenturesApi.venturePortfolioAnalytics(monthsWin, asOfMonth);
      setRealAnalytics(res);
    } catch {
      setRealAnalytics(null);
    } finally {
      setAnalyticsLoading(false);
    }
  }, [asOfMonth]);

  useEffect(() => {
    if (isReal) void loadRealVentures();
  }, [isReal, version, loadRealVentures]);

  useEffect(() => {
    if (isReal) void loadRealAnalytics(analyticsMonths);
  }, [isReal, version, analyticsMonths, loadRealAnalytics]);

  const demoOverview = useMemo(
    () => deriveAllVenturesOverview(demoStore.ventures, demoStore.links),
    [demoStore.ventures, demoStore.links],
  );

  const overview = useMemo(() => {
    if (!isReal) return demoOverview;
    const items = realItems ?? [];
    const total_revenue_minor = items.reduce((s, i) => s + i.total_revenue_minor, 0);
    const total_cost_minor = items.reduce((s, i) => s + i.total_cost_minor, 0);
    return {
      items,
      total_revenue_minor,
      total_cost_minor,
      total_net_minor: total_revenue_minor - total_cost_minor,
      paid_back_count: items.filter((i) => i.paid_back).length,
      investing_count: items.filter((i) => !i.paid_back && i.total_cost_minor > 0).length,
    };
  }, [isReal, realItems, demoOverview]);

  const demoPortfolioAnalytics = useMemo(
    () =>
      deriveDemoVenturePortfolioAnalytics(analyticsMonths, asOfMonth, {
        ventures: demoStore.ventures,
        links: demoStore.links,
      }),
    [analyticsMonths, asOfMonth, demoStore.ventures, demoStore.links],
  );

  const portfolioAnalytics: VenturePortfolioAnalytics = useMemo(() => {
    if (!isReal) return demoPortfolioAnalytics;
    if (realAnalytics) return realAnalytics;
    return {
      anchor_month: asOfMonth,
      months: analyticsMonths,
      grand_total_revenue_minor: overview.total_revenue_minor,
      grand_total_cost_minor: overview.total_cost_minor,
      grand_total_net_minor: overview.total_net_minor,
      current_month_revenue_minor: overview.items.reduce((s, i) => s + i.month_revenue_minor, 0),
      prev_month_revenue_minor: 0,
      best_month: "",
      best_month_revenue_minor: 0,
      estimated_fx_count: 0,
      monthly_series: [],
      venture_totals: overview.items.map((i) => ({
        venture_id: i.venture.venture_id,
        name: i.venture.name,
        kind: i.venture.kind,
        status: i.venture.status,
        started_on: i.venture.started_on,
        total_revenue_minor: i.total_revenue_minor,
        total_cost_minor: i.total_cost_minor,
        total_net_minor: i.total_net_minor,
        current_month_revenue_minor: i.month_revenue_minor,
        prev_month_revenue_minor: 0,
        avg_monthly_revenue_minor: i.month_revenue_minor,
        best_month: i.as_of_month,
        best_month_revenue_minor: i.month_revenue_minor,
        share_bp:
          overview.total_revenue_minor > 0
            ? Math.round((i.total_revenue_minor * 10000) / overview.total_revenue_minor)
            : 0,
        margin_bp:
          i.total_revenue_minor > 0
            ? Math.round((i.total_net_minor * 10000) / i.total_revenue_minor)
            : 0,
        revenue_target_minor: i.venture.revenue_target_minor,
        target_progress_bp:
          i.venture.revenue_target_minor && i.venture.revenue_target_minor > 0
            ? Math.round((i.total_revenue_minor * 10000) / i.venture.revenue_target_minor)
            : 0,
        paid_back: i.paid_back,
      })),
    };
  }, [isReal, demoPortfolioAnalytics, realAnalytics, asOfMonth, analyticsMonths, overview]);

  const ventureAnchors = useMemo<PageAnchorItem[]>(
    () =>
      overview.items.length === 0
        ? []
        : [
            { id: "ventures-kpi", label: "总览 KPI" },
            { id: "ventures-monthly-trend", label: "月度收支趋势" },
            { id: "ventures-totals", label: "各事业累计收支" },
            { id: "ventures-matrix", label: "月度明细矩阵" },
            { id: "ventures-cards", label: "全部事业" },
          ],
    [overview.items.length],
  );
  usePageAnchors(ventureAnchors, "ventures");

  const activeVentureCount = useMemo(
    () => overview.items.filter((i) => i.venture.status === "active").length,
    [overview.items],
  );
  const currentMonthCostMinor = useMemo(() => {
    const lastPt = portfolioAnalytics.monthly_series[portfolioAnalytics.monthly_series.length - 1];
    if (lastPt && lastPt.month === asOfMonth) return lastPt.total_cost_minor;
    return overview.items.reduce((s, i) => s + i.month_cost_minor, 0);
  }, [portfolioAnalytics.monthly_series, asOfMonth, overview.items]);
  const currentMonthNetMinor = portfolioAnalytics.current_month_revenue_minor - currentMonthCostMinor;
  const kpiMom = useMemo(
    () =>
      formatMomDelta(
        portfolioAnalytics.current_month_revenue_minor,
        portfolioAnalytics.prev_month_revenue_minor,
      ),
    [portfolioAnalytics.current_month_revenue_minor, portfolioAnalytics.prev_month_revenue_minor],
  );
  const overallMarginText = useMemo(() => {
    if (portfolioAnalytics.grand_total_revenue_minor <= 0) return "—";
    const pct = Math.round(
      (portfolioAnalytics.grand_total_net_minor * 100) / portfolioAnalytics.grand_total_revenue_minor,
    );
    return `${pct}%`;
  }, [portfolioAnalytics.grand_total_net_minor, portfolioAnalytics.grand_total_revenue_minor]);

  const refreshAllReal = useCallback(async () => {
    await Promise.all([loadRealVentures(), loadRealAnalytics(analyticsMonths)]);
  }, [loadRealVentures, loadRealAnalytics, analyticsMonths]);

  const selectedPnl = useMemo(
    () => overview.items.find((item) => item.venture.venture_id === selectedId) ?? null,
    [overview.items, selectedId],
  );

  const statusCounts = useMemo(() => {
    const counts = { all: overview.items.length, active: 0, paused: 0, ended: 0 };
    for (const item of overview.items) {
      if (item.venture.status === "active") counts.active += 1;
      else if (item.venture.status === "paused") counts.paused += 1;
      else if (item.venture.status === "ended") counts.ended += 1;
    }
    return counts;
  }, [overview.items]);

  const filteredSortedItems = useMemo(() => {
    const base =
      statusFilter === "all"
        ? overview.items
        : overview.items.filter((i) => i.venture.status === statusFilter);
    return base.slice().sort((a, b) => {
      if (sortBy === "revenue") {
        return b.total_revenue_minor - a.total_revenue_minor || b.total_net_minor - a.total_net_minor;
      }
      if (sortBy === "payback") {
        const ra = a.payback_ratio ?? -1;
        const rb = b.payback_ratio ?? -1;
        return rb - ra || b.total_net_minor - a.total_net_minor;
      }
      return b.total_net_minor - a.total_net_minor || b.total_revenue_minor - a.total_revenue_minor;
    });
  }, [overview.items, statusFilter, sortBy]);

  const allVentureLinksForValidation = useMemo<CrossVentureLinkRef[]>(() => {
    if (isReal) return realAllLinks;
    return demoStore.links.map((l) => ({
      link_id: l.link_id,
      venture_id: l.venture_id,
      subject_kind: l.subject_kind,
      subject_id: l.subject_id,
      share_bp: l.share_bp,
    }));
  }, [isReal, realAllLinks, demoStore.links]);

  const handleRealRecordOutput = async (ventureId: string, month: string, count: number | null) => {
    const existing = realItems?.find((i) => i.venture.venture_id === ventureId);
    const unitLabel = existing?.venture.output_unit ?? "期";
    await VenturesApi.setMonthlyOutput(ventureId, month, count ?? 0, unitLabel, "");
    setLiveStatus(
      count != null && count > 0
        ? `已持久化记录 ${month} 产出 ${count} ${unitLabel}`
        : `已清空 ${month} 产出记录`,
    );
    await loadRealVentures();
  };

  const handleRealStatusChange = async (ventureId: string, nextStatus: VentureStatus) => {
    const target = overview.items.find((i) => i.venture.venture_id === ventureId)?.venture;
    if (!target) return;
    if (nextStatus === "ended") {
      setArchivingVenture(target);
      return;
    }
    await updateVentureRecord(
      ventureId,
      {
        idempotency_key: generateDomainIdempotencyKey("venture", "status"),
        expected_revision: target.revision ?? 1,
        status: nextStatus,
        reason: `切换状态为 ${VENTURE_STATUS_META[nextStatus].label}`,
      },
      { isReal: true },
    );
    invalidateRealVenturesCache();
    setLiveStatus(`已更新「${target.name}」状态为${VENTURE_STATUS_META[nextStatus].label}`);
    await loadRealVentures();
  };

  if (isReal && realLoading && realItems === null) {
    return (
      <div className="grid gap-4" aria-busy="true">
        <Skeleton className="h-28" />
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-64" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4" data-testid="ventures-page">
      {/* 精简页顶工具条（唯一 h1 与演示胶囊收敛于 App 顶栏） */}
      <PageToolbar
        lead="独立核算每个副业与项目的收入、支出、净盈亏与回本进度，不改动原有账本分类。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {overview.items.length > 0 && (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="max-md:h-10 border-negative/30 text-negative hover:bg-negative-bg hover:text-negative"
                  onClick={() => openQuickRecord(null, "expense")}
                  data-testid="ventures-quick-expense-btn"
                >
                  <ArrowDownRight className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  记支出
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="max-md:h-10"
                  onClick={() => openQuickRecord(null, "income")}
                  data-testid="ventures-quick-record-btn"
                >
                  <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  记事业收支
                </Button>
              </>
            )}
            <Button
              type="button"
              size="sm"
              className="max-md:h-10"
              onClick={() => openCreateDialog(null)}
              data-testid="ventures-create-btn"
            >
              <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
              新建事业
            </Button>
          </div>
        }
      />

      {/* 常驻 aria-live 行内播报区 */}
      <div aria-live="polite" aria-atomic="true" className={liveStatus ? undefined : "sr-only"}>
        {liveStatus && (
          <div
            role="status"
            data-testid="ventures-live-feedback"
            className="flex items-center gap-2 rounded-lg border border-positive/30 bg-positive-bg px-3 py-2 text-xs text-positive"
          >
            <CircleCheck className="size-4 shrink-0" aria-hidden="true" />
            <span>{liveStatus}</span>
          </div>
        )}
      </div>

      {isReal && realError && (
        <div className="rounded-lg border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative" role="alert">
          {realError}
        </div>
      )}

      {overview.items.length === 0 ? (
        <VenturesEmptyGuide
          isReal={isReal}
          onCreateBlank={() => openCreateDialog(null)}
          onCreatePreset={(preset) => openCreateDialog(preset)}
        />
      ) : (
        <>
          {/* 顶部 4 卡 KPI 总览条：总收入 / 总支出 / 净盈亏 / 回本进度对称展示 */}
          <section
            id="ventures-kpi"
            data-testid="ventures-summary-strip"
            className="scroll-mt-24 grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
          >
            {/* 1. 总收入 */}
            <div className="flex flex-col justify-between gap-1.5 rounded-xl border border-border bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">总收入（累计）</span>
                {kpiMom && (
                  <span
                    className={cn(
                      "num inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[11px] font-medium",
                      kpiMom.tone === "positive" && "bg-positive-bg text-positive",
                      kpiMom.tone === "negative" && "bg-negative-bg text-negative",
                      kpiMom.tone === "neutral" && "bg-muted text-muted-foreground",
                    )}
                  >
                    {kpiMom.tone === "positive" ? (
                      <ArrowUpRight className="size-3" aria-hidden="true" />
                    ) : kpiMom.tone === "negative" ? (
                      <ArrowDownRight className="size-3" aria-hidden="true" />
                    ) : null}
                    {kpiMom.text}
                  </span>
                )}
              </div>
              <span className="num text-3xl leading-tight font-semibold tracking-tight text-positive">
                +{money(portfolioAnalytics.grand_total_revenue_minor)}
              </span>
              <span className="num text-[11px] text-muted-foreground">
                本月（{asOfMonth.slice(5)}月）+{money(portfolioAnalytics.current_month_revenue_minor)}
                {portfolioAnalytics.estimated_fx_count > 0 ? ` · 含 ${portfolioAnalytics.estimated_fx_count} 笔折算` : ""}
              </span>
            </div>

            {/* 2. 总支出 */}
            <div className="flex flex-col justify-between gap-1.5 rounded-xl border border-border bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">总支出（累计）</span>
                <span className="num rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                  按 share_bp
                </span>
              </div>
              <span className="num text-3xl leading-tight font-semibold tracking-tight text-negative">
                −{money(portfolioAnalytics.grand_total_cost_minor)}
              </span>
              <span className="num text-[11px] text-muted-foreground">
                本月（{asOfMonth.slice(5)}月）支出 −{money(currentMonthCostMinor)}
              </span>
            </div>

            {/* 3. 净盈亏 */}
            <div className="flex flex-col justify-between gap-1.5 rounded-xl border border-border bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">净盈亏（累计）</span>
                <span className="num rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                  毛利率 {overallMarginText}
                </span>
              </div>
              <span
                className={cn(
                  "num flex items-center gap-1.5 text-3xl leading-tight font-semibold tracking-tight",
                  portfolioAnalytics.grand_total_net_minor >= 0 ? "text-positive" : "text-negative",
                )}
              >
                {portfolioAnalytics.grand_total_net_minor >= 0 ? (
                  <TrendingUp className="size-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <TrendingDown className="size-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                )}
                <AnimatedAmount minor={portfolioAnalytics.grand_total_net_minor} sign />
              </span>
              <span
                className={cn(
                  "num text-[11px]",
                  currentMonthNetMinor >= 0 ? "text-positive" : "text-negative",
                )}
              >
                本月净盈亏 {money(currentMonthNetMinor, "CNY", { sign: true })}
              </span>
            </div>

            {/* 4. 已回本 / 进行中（含历史最高月） */}
            <div className="flex flex-col justify-between gap-1.5 rounded-xl border border-border bg-card p-4">
              <span className="text-xs text-muted-foreground">已回本 / 进行中</span>
              <div className="num flex items-baseline gap-2">
                <span className="text-3xl leading-tight font-semibold tracking-tight text-positive">
                  {overview.paid_back_count}
                </span>
                <span className="text-sm text-muted-foreground">/ {activeVentureCount} 进行中</span>
              </div>
              <div className="num flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span className="truncate">
                  {portfolioAnalytics.best_month
                    ? `峰值 ${portfolioAnalytics.best_month} · ${money(portfolioAnalytics.best_month_revenue_minor)}`
                    : `覆盖 ${overview.items.length} 个事业`}
                </span>
                {overview.investing_count > 0 && (
                  <span className="inline-flex shrink-0 items-center gap-1">
                    <Hourglass className="size-3" aria-hidden="true" />
                    {overview.investing_count} 投入期
                  </span>
                )}
              </div>
            </div>
          </section>

          {/* 事业收入趋势 + 累计总收入与占比 + 月度收入明细矩阵 */}
          <VentureAnalyticsCharts
            analytics={portfolioAnalytics}
            months={analyticsMonths}
            onMonthsChange={setAnalyticsMonths}
            onSelectVenture={(id) => setSelectedId(id)}
            loading={analyticsLoading}
          />

          {/* 全部事业卡片总览网格 */}
          <section id="ventures-cards" className="scroll-mt-24 flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-baseline gap-2">
                <h2 className="text-base font-semibold text-foreground">全部事业</h2>
                <span className="num text-xs text-muted-foreground">
                  {statusFilter === "all"
                    ? `共 ${overview.items.length} 个事业`
                    : `筛选出 ${filteredSortedItems.length} / ${overview.items.length} 个`}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2" data-testid="ventures-filter-toolbar">
                {/* 状态筛选 */}
                <div
                  role="group"
                  aria-label="按事业状态筛选"
                  className="flex max-w-full flex-wrap items-center rounded-lg border border-border bg-muted/40 p-0.5"
                >
                  {(
                    [
                      { value: "all", label: "全部", count: statusCounts.all },
                      { value: "active", label: "进行中", count: statusCounts.active },
                      { value: "paused", label: "已暂停", count: statusCounts.paused },
                      { value: "ended", label: "已归档", count: statusCounts.ended },
                    ] as const
                  ).map((opt) => {
                    const active = statusFilter === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={active}
                        data-testid={`ventures-filter-${opt.value}`}
                        onClick={() => setStatusFilter(opt.value)}
                        className={cn(
                          "inline-flex h-8 max-md:min-h-9 items-center gap-1 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          active
                            ? "bg-background text-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <span>{opt.label}</span>
                        <span className="num text-[11px] text-muted-foreground">{opt.count}</span>
                      </button>
                    );
                  })}
                </div>

                {/* 排序 */}
                <div
                  role="group"
                  aria-label="事业排序方式"
                  className="flex max-w-full flex-wrap items-center rounded-lg border border-border bg-muted/40 p-0.5"
                >
                  {(
                    [
                      { value: "net", label: "净收益" },
                      { value: "revenue", label: "总收入" },
                      { value: "payback", label: "回本进度" },
                    ] as const
                  ).map((opt) => {
                    const active = sortBy === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={active}
                        data-testid={`ventures-sort-${opt.value}`}
                        onClick={() => setSortBy(opt.value)}
                        className={cn(
                          "inline-flex h-8 max-md:min-h-9 items-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          active
                            ? "bg-background text-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                {/* 跳转规划时间轴 */}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="max-md:min-h-9"
                  data-testid="ventures-open-timeline-btn"
                  onClick={() => navigateToPlanningTimeline()}
                >
                  <CalendarRange className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                  在时间轴查看
                </Button>
              </div>
            </div>

            {filteredSortedItems.length === 0 ? (
              <EmptyState
                variant="zero"
                layout="compact"
                title="当前状态下暂无事业"
                description="切换上方状态筛选或新建一个事业。"
                actionLabel="显示全部事业"
                onAction={() => setStatusFilter("all")}
              />
            ) : (
              <div className="overflow-hidden rounded-xl border border-border bg-card" data-testid="ventures-grid">
                <div className="-mr-px -mb-px grid md:grid-cols-2 xl:grid-cols-3">
                  {filteredSortedItems.map((pnl) => (
                    <VentureCard
                      key={`${info?.dataset}:${pnl.venture.venture_id}`}
                      pnl={pnl}
                      onOpen={() => setSelectedId(pnl.venture.venture_id)}
                      onEdit={() => openEditDialog(pnl.venture)}
                      onLink={() => setLinkingVenture(pnl.venture)}
                      onQuickRecord={(direction) => openQuickRecord(pnl.venture.venture_id, direction)}
                      onArchive={() => setArchivingVenture(pnl.venture)}
                    />
                  ))}
                </div>
              </div>
            )}
          </section>
        </>
      )}

      <VentureDetailSheet
        pnl={selectedPnl}
        isRealMode={isReal}
        asOfYmd={asOfYmd}
        allVentureLinks={allVentureLinksForValidation}
        realMonthlyOutputs={selectedPnl ? realOutputsByVenture[selectedPnl.venture.venture_id] : undefined}
        onChangeStatus={isReal ? handleRealStatusChange : undefined}
        onRecordOutput={isReal ? handleRealRecordOutput : undefined}
        onEditVenture={(v) => openEditDialog(v)}
        onArchiveVenture={(v) => setArchivingVenture(v)}
        onQuickRecord={(vId, direction) => openQuickRecord(vId, direction)}
        onRefresh={isReal ? refreshAllReal : undefined}
        onClose={() => setSelectedId(null)}
      />

      <VentureQuickRecordDialog
        open={quickRecordOpen}
        isReal={isReal}
        ventures={overview.items.map((i) => i.venture)}
        defaultVentureId={quickRecordVentureId}
        defaultDate={asOfYmd}
        defaultDirection={quickRecordDirection}
        onClose={() => {
          setQuickRecordOpen(false);
          setQuickRecordVentureId(null);
        }}
        onSuccess={async (summary) => {
          setLiveStatus(summary);
          if (isReal) {
            invalidateRealVenturesCache();
            await refreshAllReal();
          }
        }}
      />

      <VentureFormDialog
        mode={formMode}
        open={formOpen}
        isReal={isReal}
        venture={editingVenture}
        preset={createPreset}
        onClose={() => {
          setFormOpen(false);
          setCreatePreset(null);
        }}
        onSuccess={async (res, summary) => {
          setLiveStatus(summary);
          if (isReal) {
            invalidateRealVenturesCache();
            await refreshAllReal();
          }
          if (formMode === "create") {
            setSelectedId(res.venture_id);
          }
        }}
        onRefreshRequested={isReal ? () => void refreshAllReal() : undefined}
      />

      <VentureArchiveDialog
        open={archivingVenture != null}
        venture={archivingVenture}
        isReal={isReal}
        onClose={() => setArchivingVenture(null)}
        onArchived={async (_res, summary) => {
          setLiveStatus(summary);
          if (isReal) {
            invalidateRealVenturesCache();
            await refreshAllReal();
          }
        }}
        onRefreshRequested={isReal ? () => void refreshAllReal() : undefined}
      />

      {linkingVenture && (
        <VentureLinkDialog
          open={linkingVenture != null}
          onClose={() => setLinkingVenture(null)}
          ventureId={linkingVenture.venture_id}
          ventureName={linkingVenture.name}
          ventureRevision={linkingVenture.revision}
          asOfYmd={asOfYmd}
          isRealMode={isReal}
          allVentureLinks={allVentureLinksForValidation}
          onSuccess={async () => {
            if (isReal) {
              invalidateRealVenturesCache();
              await refreshAllReal();
            }
          }}
          onAnnounce={setLiveStatus}
          onRefreshRequested={isReal ? () => void refreshAllReal() : undefined}
        />
      )}
    </div>
  );
}

/** 没有任何事业时的具体创建引导：讲清横切维度价值与 B站大会员等真实分摊例子，并提供一键模板 */
function VenturesEmptyGuide({
  isReal,
  onCreateBlank,
  onCreatePreset,
}: {
  isReal: boolean;
  onCreateBlank: () => void;
  onCreatePreset: (preset: VentureStarterPreset) => void;
}) {
  return (
    <Card className="p-6 max-md:p-4" data-testid="ventures-empty-state">
      <div className="flex flex-col gap-6" role="status">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b pb-5">
          <div className="flex max-w-2xl items-start gap-3.5">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
              <Briefcase className="size-5" strokeWidth={1.75} aria-hidden="true" />
            </span>
            <div className="flex flex-col gap-1.5">
              <h2 className="text-base font-semibold text-foreground">
                还没有事业 · 创建第一个开始核算
              </h2>
              <p className="text-sm leading-relaxed text-muted-foreground">
                账本分类只回答「钱花在哪一类」，回答不了「这件事值不值得继续投」。
                创建事业后，可以把 <strong className="font-medium text-foreground">B站大会员（60% 归视频创作、40% 个人追番）</strong>、设备摊销与创作收入按显式比例（share_bp）挂进来，独立看清净收益、还差多少回本，以及每期内容的真实成本，完全不改动原有账本分类。
              </p>
              {isReal && (
                <p className="text-xs text-muted-foreground">
                  当前为本地真实账本（SQLite），新建事业后可直接挂载账本流水、订阅或资产。
                </p>
              )}
            </div>
          </div>
          <Button type="button" size="sm" className="max-md:h-10 max-md:w-full" onClick={onCreateBlank} data-testid="empty-create-venture-btn">
            <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
            新建第一个事业
          </Button>
        </div>

        <div className="flex flex-col gap-3">
          <h3 className="text-xs font-medium text-muted-foreground">
            常见建账示例（点击可预填名称与产出单位，创建后可再微调）
          </h3>
          <div className="grid gap-3 md:grid-cols-3">
            {VENTURE_STARTER_PRESETS.map((preset) => (
              <div
                key={preset.id}
                className="flex flex-col justify-between gap-3 rounded-lg border bg-muted/15 p-4"
              >
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-foreground">{preset.name}</span>
                    <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">
                      {VENTURE_KIND_LABEL[preset.kind]}
                    </Badge>
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {preset.exampleCostNote}
                  </p>
                </div>
                <div className="flex items-center justify-between gap-2 border-t pt-2.5">
                  <span className="text-[11px] text-muted-foreground">单位：{preset.outputUnit}</span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="max-md:h-10"
                    data-testid={`empty-preset-${preset.id}`}
                    onClick={() => onCreatePreset(preset)}
                  >
                    按此示例新建
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Card>
  );
}

/**
 * 事业卡：外层使用语义 <article>，左侧独立 <button data-testid="venture-card-*"> 触发详情抽屉，
 * 右侧同级键盘可达操作菜单（编辑 / 挂账 / 归档），保证零嵌套按钮且焦点可精确回收。
 */
function VentureCard({
  pnl,
  onOpen,
  onEdit,
  onLink,
  onQuickRecord,
  onArchive,
}: {
  pnl: VenturePnl;
  onOpen: () => void;
  onEdit: () => void;
  onLink: () => void;
  onQuickRecord: (direction: "income" | "expense") => void;
  onArchive: () => void;
}) {
  const { venture } = pnl;
  const payback = derivePaybackBarLayout(pnl);
  const paidBack = pnl.paid_back && pnl.total_cost_minor > 0;
  const [seenUnpaid, setSeenUnpaid] = useState(!paidBack);
  useEffect(() => {
    if (!paidBack) setSeenUnpaid(true);
  }, [paidBack]);
  const recoveredMinor = Math.min(pnl.total_cost_minor, Math.max(0, pnl.total_revenue_minor));
  const remainingMinor = pnl.total_cost_minor - recoveredMinor;
  const recoveryText = !paidBack && payback.pct >= 100 ? "接近 100%" : `${payback.pct}%`;
  const statusMeta = VENTURE_STATUS_META[venture.status];
  const isEnded = venture.status === "ended";
  const KindIcon = ICONS.venture[venture.kind] ?? Briefcase;
  const costLinkCount = pnl.links.filter((l) => l.role !== "revenue").length;
  const shareSummary = pnl.cost_share_range
    ? pnl.cost_share_range.min_bp === pnl.cost_share_range.max_bp
      ? `${costLinkCount} 项成本按 ${formatShareBp(pnl.cost_share_range.max_bp)} 计入`
      : `${costLinkCount} 项成本按 ${formatShareBp(pnl.cost_share_range.min_bp)}–${formatShareBp(pnl.cost_share_range.max_bp)} 计入`
    : "尚未挂载成本";
  const recentMonthly = pnl.monthly.slice(-6);
  const recentNetValues = recentMonthly.map((m) => m.net_minor);
  const hasSparkline = recentMonthly.length >= 2;

  return (
    <article className="group flex h-full flex-col border-r border-b border-border transition-colors hover:bg-muted/40">
      <div className="flex items-start justify-between gap-2 px-4 pt-4">
        <button
          type="button"
          onClick={onOpen}
          data-testid={`venture-card-${venture.venture_id}`}
          data-audit-trigger="venture-card"
          aria-label={`查看事业「${venture.name}」损益详情`}
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md text-left text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <EntityAvatar
            entityType="venture"
            entityId={venture.venture_id}
            fallbackQuery={venture.name}
            fallbackIcon={KindIcon}
            size="md"
          />
          <span className="flex min-w-0 flex-col">
            <span className="truncate max-md:line-clamp-2 max-md:whitespace-normal">{venture.name}</span>
            <span className="text-xs font-normal text-muted-foreground">
              {VENTURE_KIND_LABEL[venture.kind]} · 始于 {venture.started_on}
            </span>
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-1">
          <Badge
            variant="outline"
            className={cn(
              "shrink-0 rounded-full",
              statusMeta.tone === "positive" && "border-positive/30 bg-positive-bg text-positive",
              statusMeta.tone === "warning" && "border-warning/30 bg-[var(--state-warning-bg)] text-warning",
              statusMeta.tone === "neutral" && "bg-muted text-muted-foreground",
            )}
          >
            {statusMeta.label}
          </Badge>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                className="max-md:size-10 max-md:px-0"
                aria-label={`操作事业 ${venture.name}`}
                data-testid={`venture-card-actions-${venture.venture_id}`}
              >
                <Ellipsis className="size-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                data-testid={`venture-card-detail-${venture.venture_id}`}
                onSelect={onOpen}
              >
                <ChevronRight className="size-3.5" aria-hidden="true" />
                查看损益详情
              </DropdownMenuItem>
              {!isEnded && (
                <>
                  <DropdownMenuItem
                    data-testid={`venture-card-quick-expense-${venture.venture_id}`}
                    onSelect={() => onQuickRecord("expense")}
                  >
                    <ArrowDownRight className="size-3.5 text-negative" aria-hidden="true" />
                    记事业支出
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    data-testid={`venture-card-quick-record-${venture.venture_id}`}
                    onSelect={() => onQuickRecord("income")}
                  >
                    <ArrowUpRight className="size-3.5 text-positive" aria-hidden="true" />
                    记事业收入
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    data-testid={`venture-card-edit-${venture.venture_id}`}
                    onSelect={onEdit}
                  >
                    <PenLine className="size-3.5" aria-hidden="true" />
                    编辑事业
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    data-testid={`venture-card-link-${venture.venture_id}`}
                    onSelect={onLink}
                  >
                    <Link2 className="size-3.5" aria-hidden="true" />
                    挂载账目 / 订阅
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    data-testid={`venture-card-archive-${venture.venture_id}`}
                    onSelect={onArchive}
                  >
                    <Archive className="size-3.5" aria-hidden="true" />
                    归档事业
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* 卡片主体区：点击同样打开详情抽屉（不包含嵌套按钮） */}
      <div
        onClick={onOpen}
        className="flex flex-1 cursor-pointer flex-col gap-4 px-4 pt-3 pb-3"
      >
        {/* 累计净收益 + 近 6 月轨迹迷你图 */}
        <div className="flex w-full items-end justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-xs text-muted-foreground">累计净收益</span>
            <div
              className={cn(
                "num flex items-center gap-1.5 text-xl leading-none font-semibold tracking-tight",
                pnl.total_net_minor >= 0 ? "text-positive" : "text-negative",
              )}
            >
              {pnl.total_net_minor >= 0 ? (
                <TrendingUp className="size-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <TrendingDown className="size-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              )}
              {money(pnl.total_net_minor, "CNY", { sign: true })}
            </div>
          </div>

          <div className="flex shrink-0 flex-col items-end gap-0.5">
            {hasSparkline ? (
              <>
                <SvgSparkline
                  decorative
                  values={recentNetValues}
                  color={pnl.total_net_minor >= 0 ? "var(--state-positive)" : "var(--state-negative)"}
                  width={104}
                  height={28}
                  showZeroBaseline
                  className="w-24"
                />
                <span className="num text-[11px] text-muted-foreground">近 {recentMonthly.length} 月净收益</span>
              </>
            ) : (
              <span className="text-[11px] text-muted-foreground">月度记录不足 2 期</span>
            )}
          </div>
        </div>

        {/* 回本进度条 */}
        {payback.applicable ? (
          <div className="flex w-full items-start gap-2" data-testid="payback-progress-bar">
            <div className="min-w-0 flex-1">
              <p className="mb-1.5 text-xs text-muted-foreground">
                {paidBack ? "已回本" : "已回收"} · {recoveryText}
              </p>
              <TicketSplitBar
                size="sm"
                role="progressbar"
                ariaLabel={`${venture.name}回本进度`}
                progress={{
                  now: recoveredMinor / pnl.total_cost_minor * 100,
                  text: `${recoveryText}，${paidBack ? "已回本" : "待回本"}`,
                }}
                doneMinor={recoveredMinor}
                restMinor={remainingMinor}
                labels={{ done: "已回收", rest: "待回收" }}
                tone={paidBack ? "positive" : "accent"}
              />
              {paidBack && payback.gapOrSurplusMinor > 0 && (
                <p className="text-xs text-positive">超出 <AnimatedAmount minor={payback.gapOrSurplusMinor} /></p>
              )}
            </div>
            {paidBack && (
              <RubberStamp
                label="已回本"
                size={56}
                decorative
                animate={seenUnpaid}
                className="pointer-events-none"
                data-testid={`venture-payback-stamp-${venture.venture_id}`}
              />
            )}
          </div>
        ) : (
          <PaybackProgressBar pnl={pnl} ventureName={venture.name} compact />
        )}

        {/* 本月收入 / 本月成本 */}
        <div
          className="ys-ticket ys-ticket-horizontal grid w-full grid-cols-2 py-3 text-xs"
          data-testid={`venture-flow-ticket-${venture.venture_id}`}
        >
          <span aria-hidden="true" className="ys-perf-v absolute inset-y-2 left-1/2" />
          <div className="flex min-w-0 flex-col gap-0.5 px-3">
            <span className="flex items-center gap-1 text-muted-foreground">
              <ArrowUpRight className="size-3 text-positive" aria-hidden="true" />
              本月收入（{pnl.as_of_month.slice(5)}月）
            </span>
            <span className="num text-sm font-semibold text-positive">+{money(pnl.month_revenue_minor)}</span>
          </div>
          <div className="flex min-w-0 flex-col gap-0.5 px-3">
            <span className="flex items-center gap-1 text-muted-foreground">
              <ArrowDownRight className="size-3 text-negative" aria-hidden="true" />
              本月支出
            </span>
            <span className="num text-sm font-semibold text-negative">−{money(pnl.month_cost_minor)}</span>
          </div>
        </div>
      </div>

      {/* 分摊透明度 + 单位经济诚实性 + 快捷记收支（独立于主体点击区，零嵌套交互元素） */}
      <div className="mt-auto flex w-full flex-col gap-1.5 border-t px-4 pt-3 pb-4 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="num truncate">{shareSummary}</span>
          <div className="flex shrink-0 items-center gap-1.5">
            {!isEnded && (
              <>
                <button
                  type="button"
                  data-testid={`venture-card-expense-btn-${venture.venture_id}`}
                  onClick={() => onQuickRecord("expense")}
                  className="inline-flex min-h-7 max-md:min-h-9 items-center gap-1 rounded-md border border-negative/30 bg-background px-2 text-[11px] font-medium text-negative transition-colors hover:bg-negative-bg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ArrowDownRight className="size-3" aria-hidden="true" />
                  记支出
                </button>
                <button
                  type="button"
                  data-testid={`venture-card-record-btn-${venture.venture_id}`}
                  onClick={() => onQuickRecord("income")}
                  className="inline-flex min-h-7 max-md:min-h-9 items-center gap-1 rounded-md border border-positive/30 bg-background px-2 text-[11px] font-medium text-positive transition-colors hover:bg-positive-bg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ArrowUpRight className="size-3" aria-hidden="true" />
                  记收入
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onOpen}
              className="inline-flex min-h-7 max-md:min-h-9 shrink-0 items-center gap-0.5 rounded-md px-1 font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              明细
              <ChevronRight className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
        <p className="num text-[11px]">
          {pnl.current_output_count != null && pnl.unit_cost_minor != null
            ? `本月 ${pnl.current_output_count} ${venture.output_unit ?? "期"} · 单期成本 ${money(pnl.unit_cost_minor)}`
            : "未记录产出数，无法计算单期成本"}
        </p>
      </div>
    </article>
  );
}
