import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  ArrowDownRight,
  ArrowUpRight,
  CalendarClock,
  ChartBarBig,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Clock,
  Download,
  FlaskConical,
  Layers,
  Link2,
  Pencil,
  PieChart,
  Plus,
  Trash2,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import {
  BalanceSheet,
  Ledger,
  Ventures as VenturesApi,
  type AssetValuation,
  type EntryRow,
} from "@/mygo";
import {
  generateDomainIdempotencyKey,
  parseDomainApiError,
  type ParsedDomainError,
} from "@/components/yunshu/shared/form-utils";
import { AuditEditNotice, DomainApiErrorAlert } from "@/components/yunshu/shared/FormFeedback";
import { linkVentureSubject, resolveVentureRevision } from "@/components/yunshu/venture/venture-service";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { EmptyState, formatUserError } from "@/components/yunshu/EmptyState";
import { EntityAvatar } from "@/components/yunshu/EntityAvatar";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { VenturePnlChart } from "@/components/yunshu/charts/VenturePnlChart";
import {
  UnlinkConfirmDialog,
  VentureLinkDialog,
  type CrossVentureLinkRef,
} from "@/components/yunshu/VentureLinkDialog";
import { VentureMonthlyReportPanel } from "@/components/yunshu/VentureMonthlyReportPanel";
import { DEMO_PROFILES, deriveSubscriptions } from "@/lib/derive/subscriptions";
import { money, percent } from "@/lib/format";
import { ICONS } from "@/lib/icons";
import { cn } from "@/lib/utils";
import {
  allocatedMinor,
  COST_BUCKET_LABEL,
  deriveMonthlyReport,
  deriveMonthlyReportFromGoPnl,
  derivePaybackBarLayout,
  detectUnattributedCandidates,
  formatMonthlyReportMarkdown,
  formatShareBp,
  invalidateRealVenturesCache,
  LINK_ROLE_LABEL,
  monthDateRange,
  recentCompleteMonths,
  shareDisclosureText,
  SUBJECT_KIND_LABEL,
  type UnattributedCandidate,
  validateCrossVentureShare,
  VENTURE_KIND_LABEL,
  VENTURE_STATUS_META,
  ventureActions,
  type VentureCostBucket,
  type VentureLink,
  type VentureLinkRole,
  type VenturePnl,
  type VentureStatus,
} from "@/lib/ventures";

/** 手机（< md）滑杆：根容器 40px 高（整条都能按住拖），拇指 24px；桌面沿用 16px 拇指 */
const SLIDER_TOUCH = "max-md:h-10 max-md:[&_[data-slot=slider-thumb]]:size-6";

const BUCKET_BAR_COLOR: Record<VentureCostBucket, string> = {
  subscription: "bg-[var(--series-1)]",
  amortization: "bg-[var(--series-2)]",
  one_time: "bg-[var(--series-3)]",
};

const QUICK_SHARES = [0, 2000, 4000, 5000, 6000, 8000, 10000];

function safeFileSegment(name: string): string {
  return name.trim().replace(/[\\/:*?"<>|\s]+/g, "-") || "venture";
}

export interface PaybackProgressBarProps {
  pnl: Pick<VenturePnl, "payback_ratio" | "paid_back" | "total_cost_minor" | "total_revenue_minor">;
  ventureName: string;
  compact?: boolean;
}

/**
 * 带 100% 基准线与超额色阶的回本进度条（VentureCard 与 VentureDetailSheet 共用）：
 * - 无成本（payback_ratio == null）：显示中性虚线槽与「—」，不伪装 0%
 * - 未回本（<100%）：系统蓝进度条 + 右侧 100% 基准线 + 「还差 ¥X」
 * - 已回本（≥100%）：0–100% 浅绿基准段 + 100% 垂直基准线 + >100% 深绿超额段 + 「已回本 · 超出 ¥X」
 */
export function PaybackProgressBar({ pnl, ventureName, compact = false }: PaybackProgressBarProps) {
  const layout = derivePaybackBarLayout(pnl);
  if (!layout.applicable) {
    return (
      <div className="flex flex-col gap-1.5" data-testid="payback-progress-bar">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="font-medium text-muted-foreground">暂无成本 · 回本不适用</span>
          <span className="num text-muted-foreground">—</span>
        </div>
        <div
          className={cn(
            "w-full rounded-full border border-dashed border-muted-foreground/45 bg-transparent",
            compact ? "h-2" : "h-2.5",
          )}
          aria-label={`${ventureName}本期成本为 0，回本进度不适用`}
        />
      </div>
    );
  }

  const benchmarkAtEnd = layout.baselineLeftPct >= 100;

  return (
    <div className="flex flex-col gap-1.5" data-testid="payback-progress-bar">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className={cn("num font-medium", layout.paidBack ? "text-positive" : "text-foreground")}>
          {layout.gapLabel}
        </span>
        <span className="num text-muted-foreground">
          {layout.paidBack ? `累计回收 ${layout.pct}%` : `已回收 ${layout.pct}%`}
        </span>
      </div>

      <div
        className={cn("relative w-full rounded-full bg-muted", compact ? "h-2" : "h-2.5")}
        role="progressbar"
        aria-label={`${ventureName}回本进度`}
        aria-valuemin={0}
        aria-valuemax={Math.max(100, layout.pct)}
        aria-valuenow={layout.pct}
        aria-valuetext={`${layout.pct}%，${layout.gapLabel}`}
      >
        <div className="relative h-full w-full overflow-hidden rounded-full">
          {layout.paidBack ? (
            <>
              <div
                className={cn(
                  "absolute inset-y-0 left-0 transition-all",
                  layout.surplusWidthPct > 0
                    ? "bg-[color-mix(in_oklab,var(--state-positive)_52%,var(--background))]"
                    : "rounded-full bg-[var(--state-positive)]",
                )}
                style={{ width: `${layout.baseWidthPct}%` }}
              />
              {layout.surplusWidthPct > 0 && (
                <div
                  className="absolute inset-y-0 rounded-r-full bg-[var(--state-positive)] transition-all"
                  style={{
                    left: `${layout.baselineLeftPct}%`,
                    width: `${layout.surplusWidthPct}%`,
                  }}
                />
              )}
            </>
          ) : (
            <div
              className="h-full rounded-full bg-[var(--series-accent)] transition-all"
              style={{ width: `${layout.baseWidthPct}%` }}
            />
          )}
        </div>
        {/* 100% 回本基准线 */}
        <span
          className="pointer-events-none absolute -top-0.5 -bottom-0.5 w-0.5 rounded-full bg-foreground/70"
          style={{ left: benchmarkAtEnd ? "calc(100% - 2px)" : `${layout.baselineLeftPct}%` }}
          aria-hidden="true"
        />
      </div>

      <div className="num relative flex items-center justify-between text-[11px] text-muted-foreground">
        <span>0%</span>
        {!benchmarkAtEnd && layout.baselineLeftPct >= 18 && layout.baselineLeftPct <= 82 ? (
          <span
            className="absolute text-foreground/80"
            style={{ left: `${layout.baselineLeftPct}%`, transform: "translateX(-50%)" }}
          >
            100% 基准
          </span>
        ) : null}
        <span>
          {benchmarkAtEnd
            ? "100% 基准线"
            : layout.baselineLeftPct < 18 || layout.baselineLeftPct > 82
              ? `100% 基准 · 上限 ${layout.scaleMaxPct}%`
              : `${layout.scaleMaxPct}%`}
        </span>
      </div>
    </div>
  );
}

export interface VentureDetailSheetProps {
  pnl: VenturePnl | null;
  onClose: () => void;
  /** true 表示真实 SQLite 绑定模式（非演示会话） */
  isRealMode?: boolean;
  /** 当前业务基准日 YYYY-MM-DD */
  asOfYmd?: string;
  /** 全事业关联清单（用于前端跨事业 Σ share_bp <= 100% 校验） */
  allVentureLinks?: CrossVentureLinkRef[];
  /** real 模式下手动记录的月度产出数（YYYY-MM -> 数量） */
  realMonthlyOutputs?: Record<string, number | null>;
  onChangeStatus?: (ventureId: string, status: VentureStatus) => void | Promise<void>;
  onRecordOutput?: (ventureId: string, month: string, count: number | null) => void | Promise<void>;
  /** 点击抽屉内「编辑事业」时回调 */
  onEditVenture?: (venture: VenturePnl["venture"]) => void;
  /** 点击抽屉内「归档事业」或状态切换为已结束时触发二次确认弹窗 */
  onArchiveVenture?: (venture: VenturePnl["venture"]) => void;
  /** 点击抽屉内「记支出 / 记收入」时打开快捷记账弹窗 */
  onQuickRecord?: (ventureId: string, direction: "income" | "expense") => void;
  /** 真实挂账/改比例/取消挂载成功后刷新事业 P&L */
  onRefresh?: () => void | Promise<void>;
}

/** 事业详情抽屉：复用 ChartDetailSheet，提供「损益概览」（含待归因入口、回本基准线可视化、归因编辑弹窗）与「事业月报」（含 Markdown 导出）。 */
export function VentureDetailSheet({
  pnl,
  onClose,
  isRealMode = false,
  asOfYmd = "2026-11-30",
  allVentureLinks = [],
  realMonthlyOutputs,
  onChangeStatus,
  onRecordOutput,
  onEditVenture,
  onArchiveVenture,
  onQuickRecord,
  onRefresh,
}: VentureDetailSheetProps) {
  const [activeTab, setActiveTab] = useState<"overview" | "report">("overview");
  const [reportMonth, setReportMonth] = useState<string>(pnl?.as_of_month ?? asOfYmd.slice(0, 7));
  const [exportingMd, setExportingMd] = useState(false);
  const [exportedMd, setExportedMd] = useState(false);

  const [editingLink, setEditingLink] = useState<VentureLink | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [unlinkTarget, setUnlinkTarget] = useState<VentureLink | null>(null);
  const [outputEditing, setOutputEditing] = useState(false);
  const [outputDraft, setOutputDraft] = useState("");
  const [liveMsg, setLiveMsg] = useState("");

  // 待归因候选数据源与快速挂载面板状态
  const [unattributedOpen, setUnattributedOpen] = useState(false);
  const [workspaceEntries, setWorkspaceEntries] = useState<EntryRow[]>([]);
  const [workspaceAssets, setWorkspaceAssets] = useState<AssetValuation[]>([]);

  const ventureId = pnl?.venture.venture_id ?? null;
  const asOfMonth = pnl?.as_of_month ?? asOfYmd.slice(0, 7);

  useEffect(() => {
    const months = recentCompleteMonths(asOfMonth, 6);
    setReportMonth(months[0] ?? asOfMonth);
    setExportedMd(false);
    setUnattributedOpen(false);
  }, [ventureId, asOfMonth]);

  useEffect(() => {
    if (!ventureId) return;
    let cancelled = false;
    Promise.allSettled([
      Ledger.entries("2000-01-01", asOfYmd, "all", 150),
      BalanceSheet.snapshot(),
    ]).then(([entriesRes, balRes]) => {
      if (cancelled) return;
      setWorkspaceEntries(entriesRes.status === "fulfilled" ? (entriesRes.value?.rows ?? []) : []);
      setWorkspaceAssets(balRes.status === "fulfilled" ? (balRes.value?.assets ?? []) : []);
    });
    return () => {
      cancelled = true;
    };
  }, [ventureId, asOfYmd, isRealMode]);

  const workspaceSubs = useMemo(
    () =>
      deriveSubscriptions(workspaceEntries, {
        asOf: asOfYmd,
        earliest: null,
        profiles: !isRealMode ? DEMO_PROFILES : [],
      }).subs,
    [workspaceEntries, asOfYmd, isRealMode],
  );

  const unattributedCandidates = useMemo<UnattributedCandidate[]>(() => {
    if (!pnl) return [];
    return detectUnattributedCandidates({
      pnl,
      allVentureLinks,
      subscriptions: workspaceSubs,
      entries: workspaceEntries,
      assets: workspaceAssets,
      isRealMode,
      asOfYmd,
    });
  }, [pnl, allVentureLinks, workspaceSubs, workspaceEntries, workspaceAssets, isRealMode, asOfYmd]);

  const handlePanelAnnounce = (msg: string) => {
    setLiveMsg(msg);
  };

  const handleExportMarkdown = async () => {
    if (!pnl || exportingMd) return;
    setExportingMd(true);
    try {
      let report;
      if (isRealMode) {
        const { from, to } = monthDateRange(reportMonth);
        const recOut = realMonthlyOutputs?.[reportMonth] ?? pnl.venture.monthly_outputs[reportMonth] ?? null;
        const goMonthPnl =
          recOut != null && recOut > 0
            ? await VenturesApi.venturePnLOfWithOutput(pnl.venture.venture_id, from, to, recOut)
            : await VenturesApi.venturePnLOf(pnl.venture.venture_id, from, to);
        report = deriveMonthlyReportFromGoPnl(goMonthPnl, pnl, reportMonth);
      } else {
        report = deriveMonthlyReport(pnl, reportMonth, { isDemo: true });
      }
      const markdown = formatMonthlyReportMarkdown(report, pnl);
      const filename = `${safeFileSegment(pnl.venture.name)}-${reportMonth}-月报.md`;
      const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      anchor.style.display = "none";
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportedMd(true);
      setLiveMsg(`已导出 ${pnl.venture.name} ${reportMonth} 月报 Markdown（${filename}）`);
      setTimeout(() => setExportedMd(false), 2200);
    } catch (e) {
      setLiveMsg(formatUserError(e, "导出月报 Markdown").inlineText);
    } finally {
      setExportingMd(false);
    }
  };

  const statusMeta = pnl ? VENTURE_STATUS_META[pnl.venture.status] : null;

  return (
    <>
      <ChartDetailSheet
        open={pnl != null}
        onClose={() => {
          setEditingLink(null);
          setActiveTab("overview");
          setOutputEditing(false);
          setUnlinkTarget(null);
          setUnattributedOpen(false);
          onClose();
        }}
        size="lg"
        title={pnl?.venture.name ?? ""}
        headerLeading={
          pnl ? (
            <EntityAvatar
              entityType="venture"
              entityId={pnl.venture.venture_id}
              fallbackQuery={pnl.venture.name}
              fallbackIcon={ICONS.venture[pnl.venture.kind]}
              size="md"
            />
          ) : undefined
        }
        subtitle={
          pnl
            ? `${VENTURE_KIND_LABEL[pnl.venture.kind]} · 始于 ${pnl.venture.started_on}${isRealMode ? " · 本地账本" : " · 演示数据"}`
            : undefined
        }
        evidence={
          pnl ? (
            <div className="flex flex-col gap-1.5 text-xs text-muted-foreground">
              <div className="flex flex-wrap items-center gap-2">
                {!isRealMode && (
                  <span className="inline-flex items-center gap-1 rounded-md bg-[var(--state-warning-bg)] px-1.5 py-0.5 font-medium text-warning">
                    <FlaskConical className="size-3" aria-hidden="true" />
                    演示数据
                  </span>
                )}
                <span className="font-mono">{pnl.venture.venture_id}</span>
                <span>· {pnl.links.length} 条关联记录</span>
              </div>
              <p>
                口径依据 spec/venture-pnl.md §3：收入与成本均按各条目的 share_bp 折算计入，不静默按 100% 计入；同一笔费用跨事业分摊总和 ≤ 100%。
              </p>
            </div>
          ) : undefined
        }
        actions={
          pnl ? (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {onQuickRecord && pnl.venture.status !== "ended" && (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      className="max-md:h-10 border-negative/30 text-negative hover:bg-negative-bg hover:text-negative"
                      onClick={() => onQuickRecord(pnl.venture.venture_id, "expense")}
                      data-testid="venture-sheet-record-expense-btn"
                    >
                      <ArrowDownRight className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      记支出
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="max-md:h-10 border-positive/30 text-positive hover:bg-positive-bg hover:text-positive"
                      onClick={() => onQuickRecord(pnl.venture.venture_id, "income")}
                      data-testid="venture-sheet-record-income-btn"
                    >
                      <ArrowUpRight className="size-4" strokeWidth={1.75} aria-hidden="true" />
                      记收入
                    </Button>
                  </>
                )}
                <Button size="sm" className="max-md:h-10" onClick={() => setAttachOpen(true)} data-testid="open-venture-link-dialog-btn">
                  <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
                  挂一笔账到事业
                </Button>
              </div>
              <Button
                size="sm"
                variant="outline"
                className="max-md:h-10"
                data-testid="toggle-venture-report-btn"
                onClick={() => {
                  const next = activeTab === "report" ? "overview" : "report";
                  setActiveTab(next);
                  setLiveMsg(next === "report" ? "已切换到事业月报视图" : "已返回损益概览视图");
                }}
              >
                {activeTab === "report" ? "返回概览" : "事业月报"}
              </Button>
            </div>
          ) : undefined
        }
      >
        {pnl && (
          <div className="flex flex-col gap-4">
            <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="venture-sheet-live">
              {liveMsg}
            </div>

            {/* 顶部未归因提示入口：仅在存在「role 已设但 share_bp=0」或「明显相关未挂项」时出现 */}
            {unattributedCandidates.length > 0 && (
              <div className="flex flex-col gap-2" data-testid="unattributed-section">
                <button
                  type="button"
                  aria-expanded={unattributedOpen}
                  data-testid="unattributed-entry-btn"
                  onClick={() => setUnattributedOpen((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 rounded-lg border bg-muted/25 px-3 py-2 text-left text-xs transition-colors hover:bg-muted/45 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-11"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Badge
                      variant="outline"
                      className="num h-5 shrink-0 gap-1 rounded-full border-warning/35 bg-[var(--state-warning-bg)] px-2 text-[11px] font-medium text-warning"
                    >
                      <CircleAlert className="size-3" aria-hidden="true" />
                      {unattributedCandidates.length} 项待归因
                    </Badge>
                    <span className="truncate text-muted-foreground">
                      {unattributedCandidates
                        .slice(0, 2)
                        .map((c) => c.label)
                        .join("、")}
                      {unattributedCandidates.length > 2 ? " 等" : ""}
                    </span>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1 font-medium text-foreground">
                    {unattributedOpen ? "收起" : "快速挂载"}
                    {unattributedOpen ? (
                      <ChevronDown className="size-3.5" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="size-3.5" aria-hidden="true" />
                    )}
                  </span>
                </button>

                {unattributedOpen && (
                  <div
                    className="flex flex-col gap-2 rounded-lg border bg-muted/15 p-2.5"
                    data-testid="unattributed-panel"
                  >
                    <p className="text-[11px] text-muted-foreground">
                      以下为比例 0% 或尚未挂载的相关订阅/设备/账目，确认后才会计入事业损益：
                    </p>
                    <ul className="flex max-h-68 flex-col divide-y overflow-y-auto rounded-md border bg-background">
                      {unattributedCandidates.map((cand) => (
                        <QuickUnattributedRow
                          key={cand.candidate_id}
                          candidate={cand}
                          ventureId={pnl.venture.venture_id}
                          ventureName={pnl.venture.name}
                          asOfMonth={pnl.as_of_month}
                          isRealMode={isRealMode}
                          allVentureLinks={allVentureLinks}
                          onDone={async (msg) => {
                            setLiveMsg(msg);
                            await onRefresh?.();
                          }}
                        />
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            <Tabs
              value={activeTab}
              onValueChange={(v) => setActiveTab(v as "overview" | "report")}
              className="flex flex-col gap-4"
            >
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="overview" data-testid="venture-tab-overview">
                  损益概览
                </TabsTrigger>
                <TabsTrigger value="report" data-testid="venture-tab-report">
                  事业月报（近 6 月）
                </TabsTrigger>
              </TabsList>

              <TabsContent value="overview" className="mt-0 flex flex-col gap-6">
                {/* 一、顶部大数字：累计净收益 + 回本进度（带 100% 基准线）+ 预计回本日期 + 单位经济 */}
                <section aria-label="核心损益指标" className="flex flex-col gap-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex flex-col gap-1">
                      <span className="text-xs text-muted-foreground">累计净盈亏（截至 {pnl.as_of_month}）</span>
                      <div
                        className={cn(
                          "num flex items-center gap-1.5 text-3xl leading-none font-semibold tracking-tight",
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
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(() => {
                        const KindIcon = ICONS.venture[pnl.venture.kind];
                        return (
                          <Badge variant="outline" className="gap-1 rounded-full text-muted-foreground">
                            <KindIcon className="size-3" strokeWidth={1.75} aria-hidden="true" />
                            {VENTURE_KIND_LABEL[pnl.venture.kind]}
                          </Badge>
                        );
                      })()}
                      {statusMeta && (
                        <Badge
                          variant="outline"
                          className={cn(
                            "rounded-full",
                            statusMeta.tone === "positive" && "border-positive/30 bg-positive-bg text-positive",
                            statusMeta.tone === "warning" && "border-warning/30 bg-[var(--state-warning-bg)] text-warning",
                            statusMeta.tone === "neutral" && "bg-muted text-muted-foreground",
                          )}
                        >
                          {statusMeta.label}
                        </Badge>
                      )}
                      {onEditVenture && pnl.venture.status !== "ended" && (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          className="max-md:h-9 max-md:px-3"
                          data-testid="venture-sheet-edit-btn"
                          onClick={() => onEditVenture(pnl.venture)}
                        >
                          <Pencil className="size-3" aria-hidden="true" />
                          编辑
                        </Button>
                      )}
                      {onArchiveVenture && pnl.venture.status !== "ended" && (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          className="text-negative hover:text-negative max-md:h-9 max-md:px-3"
                          data-testid="venture-sheet-archive-btn"
                          onClick={() => onArchiveVenture(pnl.venture)}
                        >
                          <Archive className="size-3" aria-hidden="true" />
                          归档
                        </Button>
                      )}
                      {pnl.venture.status !== "ended" && (
                        <Select
                          value={pnl.venture.status}
                          onValueChange={(v) => {
                            const next = v as VentureStatus;
                            if (next === "ended" && onArchiveVenture) {
                              onArchiveVenture(pnl.venture);
                              return;
                            }
                            if (onChangeStatus) void onChangeStatus(pnl.venture.venture_id, next);
                            else ventureActions.updateVentureStatus(pnl.venture.venture_id, next);
                            setLiveMsg(`事业状态已切换为 ${VENTURE_STATUS_META[next].label}`);
                          }}
                        >
                          <SelectTrigger size="sm" aria-label="切换事业状态" className="h-7 text-xs max-md:data-[size=sm]:h-9">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="active">进行中</SelectItem>
                            <SelectItem value="paused">已暂停</SelectItem>
                            <SelectItem value="ended">已结束（需确认）</SelectItem>
                          </SelectContent>
                        </Select>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 rounded-lg border p-3 sm:grid-cols-3" data-testid="venture-sheet-kpi-strip">
                    <div className="flex flex-col gap-0.5">
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        <ArrowUpRight className="size-3.5 text-positive" aria-hidden="true" />
                        总收入
                      </span>
                      <span className="num text-base font-semibold text-positive">+{money(pnl.total_revenue_minor)}</span>
                      <span className="num text-[11px] text-muted-foreground">本月 +{money(pnl.month_revenue_minor)}</span>
                    </div>
                    <div className="flex flex-col gap-0.5 sm:border-l sm:pl-3 max-sm:border-t max-sm:pt-2.5">
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        <ArrowDownRight className="size-3.5 text-negative" aria-hidden="true" />
                        总支出（按 share_bp）
                      </span>
                      <span className="num text-base font-semibold text-negative">−{money(pnl.total_cost_minor)}</span>
                      <span className="num text-[11px] text-muted-foreground">本月 −{money(pnl.month_cost_minor)}</span>
                    </div>
                    <div className="flex flex-col gap-0.5 sm:border-l sm:pl-3 max-sm:border-t max-sm:pt-2.5">
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        {pnl.total_net_minor >= 0 ? (
                          <TrendingUp className="size-3.5 text-positive" aria-hidden="true" />
                        ) : (
                          <TrendingDown className="size-3.5 text-negative" aria-hidden="true" />
                        )}
                        净盈亏
                      </span>
                      <span
                        className={cn(
                          "num text-base font-semibold",
                          pnl.total_net_minor >= 0 ? "text-positive" : "text-negative",
                        )}
                      >
                        {money(pnl.total_net_minor, "CNY", { sign: true })}
                      </span>
                      <span
                        className={cn(
                          "num text-[11px]",
                          pnl.month_net_minor >= 0 ? "text-positive" : "text-negative",
                        )}
                      >
                        本月 {money(pnl.month_net_minor, "CNY", { sign: true })}
                      </span>
                    </div>
                  </div>

                  {/* 回本进度条（含 100% 基准线与超额色阶）与预计回本日期 */}
                  <div className="flex flex-col gap-2 rounded-lg border bg-muted/20 p-3.5">
                    <PaybackProgressBar pnl={pnl} ventureName={pnl.venture.name} />
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 text-[11px] text-muted-foreground">
                      <span>{pnl.projected_payback_reason}</span>
                      <span className="num flex items-center gap-1">
                        <CalendarClock className="size-3" strokeWidth={1.75} aria-hidden="true" />
                        预计回本：{pnl.projected_payback_month ?? "暂无法推算"}
                      </span>
                    </div>
                  </div>

                  {/* 单位经济（诚实性：缺失产出数时绝不估算） */}
                  <div className="flex flex-col gap-2 rounded-lg border border-dashed px-3.5 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-foreground">本月单位经济（{pnl.as_of_month}）</span>
                      {!outputEditing ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          className="max-md:h-9 max-md:px-3"
                          onClick={() => {
                            setOutputDraft(pnl.current_output_count != null ? String(pnl.current_output_count) : "");
                            setOutputEditing(true);
                          }}
                        >
                          <Pencil className="size-3" aria-hidden="true" />
                          {pnl.current_output_count != null ? "修改产出数" : "记录本月产出"}
                        </Button>
                      ) : null}
                    </div>
                    {outputEditing ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          type="number"
                          min={0}
                          step={1}
                          value={outputDraft}
                          onChange={(e) => setOutputDraft(e.target.value)}
                          placeholder="留空或 0 表示未记录"
                          className="h-7 w-36 text-xs max-md:h-10 max-md:text-base"
                          aria-label="本月产出数"
                        />
                        <span className="text-muted-foreground">{pnl.venture.output_unit ?? "期"}</span>
                        <Button
                          size="xs"
                          className="max-md:h-10 max-md:px-4"
                          onClick={() => {
                            const n = outputDraft.trim() === "" ? null : Number(outputDraft);
                            const val = n != null && Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
                            if (onRecordOutput) void onRecordOutput(pnl.venture.venture_id, pnl.as_of_month, val);
                            else ventureActions.setMonthlyOutput(pnl.venture.venture_id, pnl.as_of_month, val);
                            setLiveMsg(val != null ? `已记录本月产出 ${val} ${pnl.venture.output_unit ?? "期"}` : "已清空本月产出记录");
                            setOutputEditing(false);
                          }}
                        >
                          保存
                        </Button>
                        <Button size="xs" variant="ghost" className="max-md:h-10 max-md:px-4" onClick={() => setOutputEditing(false)}>
                          取消
                        </Button>
                      </div>
                    ) : pnl.current_output_count != null && pnl.unit_cost_minor != null ? (
                      <div className="num flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
                        <span>
                          本月产出 <strong className="font-medium text-foreground">{pnl.current_output_count}</strong>{" "}
                          {pnl.venture.output_unit ?? "期"}
                        </span>
                        <span>
                          单期成本 <strong className="font-medium text-foreground">{money(pnl.unit_cost_minor)}</strong>
                        </span>
                        {pnl.unit_revenue_minor != null && (
                          <span>
                            单期收入 <strong className="font-medium text-positive">{money(pnl.unit_revenue_minor)}</strong>
                          </span>
                        )}
                      </div>
                    ) : (
                      <p className="text-muted-foreground">
                        未记录产出数，无法计算单期成本（产出需手动填写，不自动猜测）。
                      </p>
                    )}
                  </div>
                </section>

                {/* 二、月度损益柱状图 */}
                <section aria-label="月度损益柱状图" className="flex flex-col gap-3 border-t pt-5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                      <ChartBarBig className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                      月度损益
                    </h3>
                    <span className="num text-xs text-muted-foreground">
                      本月净收益{" "}
                      <strong className={cn("font-medium", pnl.month_net_minor >= 0 ? "text-positive" : "text-negative")}>
                        {money(pnl.month_net_minor, "CNY", { sign: true })}
                      </strong>
                    </span>
                  </div>
                  <VenturePnlChart
                    points={pnl.monthly}
                    outputUnit={pnl.venture.output_unit}
                    costBreakdown={pnl.cost_breakdown}
                    paidBack={pnl.paid_back}
                    height={210}
                  />
                </section>

                {/* 三、成本构成（订阅 / 设备摊销 / 一次性）+ 收入来源 */}
                <section aria-label="成本构成" className="flex flex-col gap-3 border-t pt-5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                      <PieChart className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                      成本构成
                    </h3>
                    <span className="num text-xs text-muted-foreground">合计 {money(pnl.total_cost_minor)}</span>
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    以下金额均按各关联项的 share_bp 比例折算后汇总，不静默按 100% 计入。
                  </p>
                  {pnl.total_cost_minor === 0 ? (
                    <p className="text-xs text-muted-foreground">暂无已归属成本。</p>
                  ) : (
                    <div className="flex flex-col gap-2.5">
                      {pnl.cost_breakdown.map((item) => (
                        <div key={item.bucket} className="flex flex-col gap-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="font-medium text-foreground">{item.label}</span>
                            <span className="num text-muted-foreground">
                              <strong className="font-medium text-foreground">{money(item.amount_minor)}</strong> ·{" "}
                              {percent(item.ratio, 1)}
                            </span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                            <div
                              className={cn("h-full rounded-full", BUCKET_BAR_COLOR[item.bucket])}
                              style={{ width: `${item.amount_minor > 0 ? Math.max(2, Math.round(item.ratio * 100)) : 0}%` }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {pnl.revenue_sources.length > 0 && (
                    <div className="mt-2 flex flex-col gap-1.5 rounded-lg border bg-muted/20 p-3">
                      <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                        <Layers className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                        收入来源分布
                      </span>
                      <div className="flex flex-wrap gap-2">
                        {pnl.revenue_sources.map((src) => (
                          <span
                            key={src.source}
                            className="num inline-flex items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-xs"
                          >
                            <span>{src.source}</span>
                            <span className="font-medium text-positive">+{money(src.amount_minor, "CNY", { whole: true })}</span>
                            <span className="text-muted-foreground">{percent(src.ratio, 0)}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </section>

                {/* 四、关联清单（每行显式显示 share_bp，支持「编辑」弹窗改 role 与 share_bp，及二次确认取消挂载） */}
                <section aria-label="关联清单" className="flex flex-col gap-3 border-t pt-5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                      <Link2 className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                      关联清单
                    </h3>
                    <span className="num text-xs text-muted-foreground">{pnl.links.length} 项</span>
                  </div>
                  {pnl.links.length === 0 ? (
                    <EmptyState
                      variant="no_data"
                      layout="compact"
                      title="还没有挂载关联项 · 挂一笔账开始核算"
                      description="点击下方「挂一笔账到事业」，按显式比例把订阅、设备摊销或账目挂进来。"
                    />
                  ) : (
                    <ul className="divide-y rounded-lg border">
                      {pnl.links.map((link) => {
                        const isRev = link.role === "revenue";
                        const alloc = allocatedMinor(link.amount_minor, link.share_bp);
                        return (
                          <li key={link.link_id} className="flex flex-col gap-2 p-3" data-testid={`venture-link-row-${link.link_id}`}>
                            <div className="flex items-start justify-between gap-3">
                              <div className="flex min-w-0 items-start gap-2.5">
                                <BrandIcon merchant={link.subject_label} categoryId={link.category_id} size="sm" />
                                <div className="flex min-w-0 flex-col gap-0.5">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="truncate text-sm font-medium">{link.subject_label}</span>
                                    <Badge variant="outline" className="h-5 px-1.5 text-[11px]">
                                      {SUBJECT_KIND_LABEL[link.subject_kind]}
                                    </Badge>
                                    <Badge
                                      variant="outline"
                                      className={cn(
                                        "h-5 px-1.5 text-[11px]",
                                        isRev
                                          ? "border-positive/30 bg-positive-bg text-positive"
                                          : "border-border text-muted-foreground",
                                      )}
                                    >
                                      {LINK_ROLE_LABEL[link.role]}
                                    </Badge>
                                  </div>
                                  {/* 诚实性硬约束：每行必显式展示 share_bp */}
                                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                                    <span className="num font-medium text-foreground">
                                      {link.subject_label} · {formatShareBp(link.share_bp)} 计入
                                    </span>
                                    <span className="text-muted-foreground">
                                      （{shareDisclosureText(link.share_bp, link.role)}）
                                    </span>
                                  </div>
                                  {link.note && <p className="text-[11px] text-muted-foreground">{link.note}</p>}
                                </div>
                              </div>
                              <div className="flex shrink-0 flex-col items-end gap-0.5">
                                <span className={cn("num text-sm font-semibold", isRev ? "text-positive" : "text-negative")}>
                                  {isRev ? "+" : "−"}
                                  {money(alloc)}
                                </span>
                                <span className="num text-[11px] text-muted-foreground">
                                  原额 {money(link.amount_minor)}
                                  {link.recurring_months?.length ? `/月` : ""}
                                </span>
                              </div>
                            </div>

                            <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground max-md:flex-wrap">
                              <span className="num">
                                {link.business_date}
                                {link.recurring_months?.length ? ` · 覆盖 ${link.recurring_months.length} 个月` : ""}
                                {link.cost_bucket ? ` · ${COST_BUCKET_LABEL[link.cost_bucket]}` : ""}
                              </span>
                              <div className="flex items-center gap-1 max-md:ml-auto max-md:gap-2">
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="ghost"
                                  className="max-md:h-9 max-md:px-3"
                                  data-testid={`edit-link-btn-${link.link_id}`}
                                  aria-label={`编辑「${link.subject_label}」归因与比例`}
                                  onClick={() => setEditingLink(link)}
                                >
                                  <Pencil className="size-3" aria-hidden="true" />
                                  编辑
                                </Button>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="ghost"
                                  className="text-negative hover:text-negative max-md:h-9 max-md:px-3"
                                  data-testid={`unlink-btn-${link.link_id}`}
                                  onClick={() => setUnlinkTarget(link)}
                                >
                                  <Trash2 className="size-3" aria-hidden="true" />
                                  取消挂载
                                </Button>
                              </div>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              </TabsContent>

              <TabsContent value="report" className="mt-0 flex flex-col gap-4">
                {/* Markdown 导出动作栏：调用 Blob + a[download] 生成可归档月报，并以 aria-live 播报 */}
                <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/20 px-3.5 py-2.5">
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="num truncate text-xs font-medium text-foreground">
                      Markdown 月报归档 · {reportMonth}
                    </span>
                    <span className="truncate text-[11px] text-muted-foreground">
                      含收支明细、净收益与回本进度
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    className="shrink-0 max-md:h-9 max-md:px-3"
                    disabled={exportingMd}
                    data-testid="export-monthly-report-md-btn"
                    onClick={() => void handleExportMarkdown()}
                  >
                    {exportedMd ? (
                      <Check className="size-3 text-positive" aria-hidden="true" />
                    ) : (
                      <Download className="size-3" aria-hidden="true" />
                    )}
                    {exportingMd ? "生成中…" : exportedMd ? "已导出" : "导出 Markdown"}
                  </Button>
                </div>

                <VentureMonthlyReportPanel
                  pnl={pnl}
                  isRealMode={isRealMode}
                  realMonthlyOutputs={realMonthlyOutputs}
                  onMonthChange={(m) => {
                    setReportMonth(m);
                    setExportedMd(false);
                  }}
                  onRecordOutput={async (month, count) => {
                    if (onRecordOutput) {
                      await onRecordOutput(pnl.venture.venture_id, month, count);
                    } else {
                      ventureActions.setMonthlyOutput(pnl.venture.venture_id, month, count);
                    }
                  }}
                  onAnnounce={handlePanelAnnounce}
                />
              </TabsContent>
            </Tabs>
          </div>
        )}
      </ChartDetailSheet>

      {pnl && (
        <EditAttributionDialog
          link={editingLink}
          ventureName={pnl.venture.name}
          ventureRevision={pnl.venture.revision}
          isRealMode={isRealMode}
          allVentureLinks={allVentureLinks}
          onClose={() => setEditingLink(null)}
          onSaved={async (msg) => {
            setLiveMsg(msg);
            setEditingLink(null);
            await onRefresh?.();
          }}
          onRefreshRequested={onRefresh ? () => void onRefresh() : undefined}
        />
      )}

      {pnl && (
        <VentureLinkDialog
          open={attachOpen}
          onClose={() => setAttachOpen(false)}
          ventureId={pnl.venture.venture_id}
          ventureName={pnl.venture.name}
          ventureRevision={pnl.venture.revision}
          asOfYmd={asOfYmd}
          isRealMode={isRealMode}
          allVentureLinks={allVentureLinks}
          onSuccess={async () => {
            invalidateRealVenturesCache();
            await onRefresh?.();
          }}
          onAnnounce={setLiveMsg}
          onRefreshRequested={onRefresh ? () => void onRefresh() : undefined}
        />
      )}

      {pnl && (
        <UnlinkConfirmDialog
          link={unlinkTarget}
          ventureName={pnl.venture.name}
          ventureRevision={pnl.venture.revision}
          isRealMode={isRealMode}
          onClose={() => setUnlinkTarget(null)}
          onConfirmed={async () => {
            invalidateRealVenturesCache();
            await onRefresh?.();
          }}
          onAnnounce={setLiveMsg}
          onRefreshRequested={onRefresh ? () => void onRefresh() : undefined}
        />
      )}
    </>
  );
}

/** 快速挂载行：用于「N 项待归因」面板内的一键挂载与比例设置 */
function QuickUnattributedRow({
  candidate,
  ventureId,
  ventureName,
  asOfMonth,
  isRealMode,
  allVentureLinks,
  onDone,
}: {
  candidate: UnattributedCandidate;
  ventureId: string;
  ventureName: string;
  asOfMonth: string;
  isRealMode: boolean;
  allVentureLinks: CrossVentureLinkRef[];
  onDone: (msg: string) => void | Promise<void>;
}) {
  const [role, setRole] = useState<VentureLinkRole>(candidate.suggested_role);
  const [pctText, setPctText] = useState<string>(String(candidate.suggested_share_bp / 100));
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pctNum = Number(pctText);
  const shareBp = Number.isFinite(pctNum) ? Math.round(pctNum * 100) : -1;
  const check = validateCrossVentureShare(allVentureLinks, {
    venture_id: ventureId,
    subject_kind: candidate.subject_kind,
    subject_id: candidate.subject_id,
    share_bp: shareBp,
    exclude_link_id: candidate.existing_link?.link_id,
    upsertSameVenture: isRealMode,
  });

  const mountNow = async () => {
    if (!Number.isFinite(pctNum) || shareBp <= 0) {
      setErr("请输入大于 0% 的分摊比例");
      return;
    }
    if (!check.ok) {
      setErr(check.error ?? "跨事业分摊超过 100%");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const expectedRevision = await resolveVentureRevision(ventureId);
      const res = await linkVentureSubject(
        ventureId,
        {
          idempotency_key: generateDomainIdempotencyKey("venture", "quick_link"),
          expected_revision: expectedRevision,
          subject_kind: candidate.subject_kind,
          subject_id: candidate.subject_id,
          role,
          share_bp: shareBp,
          attribution: shareBp === 10000 ? "direct" : "allocated",
          note: candidate.existing_link?.note ?? "从待归因入口快速挂载",
        },
        {
          isReal: isRealMode,
          demoPayload: {
            subject_label: candidate.label,
            category_id: candidate.category_id,
            cost_bucket:
              role === "revenue"
                ? null
                : candidate.subject_kind === "subscription"
                  ? "subscription"
                  : candidate.subject_kind === "asset"
                    ? "amortization"
                    : "one_time",
            revenue_source: role === "revenue" ? candidate.label : null,
            amount_minor: candidate.amount_minor,
            business_date: candidate.business_date,
            recurring_months:
              candidate.subject_kind === "subscription" || candidate.subject_kind === "asset"
                ? [asOfMonth]
                : undefined,
            existingLinkId: candidate.existing_link?.link_id,
          },
        },
      );
      await onDone(`已将「${candidate.label}」按 ${formatShareBp(shareBp)}（${LINK_ROLE_LABEL[role]}）挂入「${ventureName}」（审计 ${res.audit_id}）`);
    } catch (e) {
      setErr(parseDomainApiError(e).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className="flex flex-col gap-2 p-2.5 text-xs" data-testid={`unattributed-row-${candidate.candidate_id}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2">
          <BrandIcon merchant={candidate.label} categoryId={candidate.category_id} size="sm" />
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="truncate font-medium text-foreground">{candidate.label}</span>
              <Badge variant="outline" className="h-5 px-1.5 text-[11px]">
                {SUBJECT_KIND_LABEL[candidate.subject_kind]}
              </Badge>
            </div>
            <span className="text-[11px] text-muted-foreground">{candidate.reason}</span>
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-0.5">
          <span className="num font-medium text-foreground">
            {candidate.amount_label ?? money(candidate.amount_minor)}
          </span>
          <span className="num text-[11px] text-muted-foreground">
            上限 {formatShareBp(candidate.remaining_bp)}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Select value={role} onValueChange={(v) => setRole(v as VentureLinkRole)}>
            <SelectTrigger size="sm" className="h-6 w-24 text-[11px] max-md:w-28 max-md:data-[size=sm]:h-10" aria-label={`选择「${candidate.label}」角色`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="cost">成本</SelectItem>
              <SelectItem value="revenue">收入</SelectItem>
              <SelectItem value="shared">分摊费用</SelectItem>
              <SelectItem value="both">收支共用</SelectItem>
            </SelectContent>
          </Select>

          <div className="flex items-center gap-1">
            <Input
              type="number"
              min={1}
              max={100}
              step={5}
              value={pctText}
              onChange={(e) => {
                setPctText(e.target.value);
                setErr(null);
              }}
              aria-invalid={err != null || !check.ok}
              className="num h-6 w-14 px-1.5 text-right text-xs max-md:h-10 max-md:w-16 max-md:text-base"
              aria-label={`「${candidate.label}」分摊比例百分比`}
            />
            <span className="text-muted-foreground">%</span>
          </div>
        </div>

        <Button
          type="button"
          size="xs"
          className="max-md:h-10 max-md:px-4"
          disabled={busy || !check.ok}
          data-testid={`quick-mount-btn-${candidate.candidate_id}`}
          onClick={() => void mountNow()}
        >
          {busy ? "挂载中…" : candidate.kind === "zero_share" ? "确认归因" : "快速挂载"}
        </Button>
      </div>

      {(err || !check.ok) && (
        <p className="text-[11px] text-negative" role="alert">
          {err ?? check.error}
        </p>
      )}
    </li>
  );
}

/** 归因编辑弹窗：支持修改收支角色（role）、分摊比例（share_bp）与备注，实时校验同一对象跨事业 Σshare_bp ≤ 100% */
function EditAttributionDialog({
  link,
  ventureName,
  ventureRevision,
  isRealMode,
  allVentureLinks,
  onClose,
  onSaved,
  onRefreshRequested,
}: {
  link: VentureLink | null;
  ventureName: string;
  ventureRevision?: number;
  isRealMode: boolean;
  allVentureLinks: CrossVentureLinkRef[];
  onClose: () => void;
  onSaved: (msg: string) => void | Promise<void>;
  onRefreshRequested?: () => void;
}) {
  const roleSelectId = useId();
  const pctInputId = useId();
  const noteInputId = useId();
  const errId = useId();
  const idempotencyKeyRef = useRef("");
  const busyRef = useRef(false);

  const [role, setRole] = useState<VentureLinkRole>("cost");
  const [pctText, setPctText] = useState("60");
  const [note, setNote] = useState("");
  const [submitErr, setSubmitErr] = useState<string | null>(null);
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!link) return;
    idempotencyKeyRef.current = generateDomainIdempotencyKey("venture", "link_edit");
    setRole(link.role);
    setPctText(String(link.share_bp / 100));
    setNote(link.note ?? "");
    setSubmitErr(null);
    setApiError(null);
    busyRef.current = false;
  }, [link]);

  const parsedPct = pctText.trim() === "" ? Number.NaN : Number(pctText);
  const nextBp = Number.isFinite(parsedPct) ? Math.round(parsedPct * 100) : Number.NaN;

  const check = useMemo(() => {
    if (!link) return { ok: true, usedElsewhereBp: 0, remainingBp: 10000 };
    if (!Number.isFinite(nextBp)) {
      return {
        ok: false,
        usedElsewhereBp: 0,
        remainingBp: 10000,
        error: "请输入有效的分摊百分比（0 到 100）",
      };
    }
    return validateCrossVentureShare(allVentureLinks, {
      venture_id: link.venture_id,
      subject_kind: link.subject_kind,
      subject_id: link.subject_id,
      share_bp: nextBp,
      exclude_link_id: link.link_id,
      upsertSameVenture: isRealMode,
    });
  }, [link, allVentureLinks, nextBp, isRealMode]);

  const activeError = !check.ok ? (check.error ?? "跨事业分摊超过 100%") : submitErr;
  const totalAcrossVenturesBp = Number.isFinite(nextBp) ? check.usedElsewhereBp + Math.max(0, nextBp) : check.usedElsewhereBp;
  const sliderPct = Number.isFinite(parsedPct) ? Math.min(100, Math.max(0, parsedPct)) : 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!link || busyRef.current || saving) return;
    if (!check.ok) {
      setSubmitErr(check.error ?? "跨事业分摊超限（Σshare_bp 不能超过 100%）");
      return;
    }
    setSaving(true);
    busyRef.current = true;
    setSubmitErr(null);
    setApiError(null);
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = generateDomainIdempotencyKey("venture", "link_edit");
    }
    try {
      const trimmedNote = note.trim() || undefined;
      const expectedRevision = await resolveVentureRevision(link.venture_id, ventureRevision);
      const res = await linkVentureSubject(
        link.venture_id,
        {
          idempotency_key: idempotencyKeyRef.current,
          expected_revision: expectedRevision,
          subject_kind: link.subject_kind,
          subject_id: link.subject_id,
          role,
          share_bp: nextBp,
          attribution: nextBp === 10000 ? "direct" : "allocated",
          ...(trimmedNote ? { note: trimmedNote } : {}),
        },
        {
          isReal: isRealMode,
          demoPayload: {
            subject_label: link.subject_label,
            category_id: link.category_id,
            cost_bucket: link.cost_bucket,
            revenue_source: link.revenue_source,
            amount_minor: link.amount_minor,
            business_date: link.business_date,
            recurring_months: link.recurring_months,
            existingLinkId: link.link_id,
          },
        },
      );
      await onSaved(
        `已更新「${link.subject_label}」归因：${LINK_ROLE_LABEL[role]} · ${formatShareBp(nextBp)}（审计 ${res.audit_id}）`,
      );
    } catch (err) {
      setApiError(parseDomainApiError(err));
    } finally {
      busyRef.current = false;
      setSaving(false);
    }
  };

  return (
    <Dialog open={link != null} onOpenChange={(next) => !next && !saving && onClose()}>
      <DialogContent
        size="md"
        preventOutsideClose={saving}
        data-testid="edit-attribution-dialog"
        onEscapeKeyDown={(e) => {
          if (saving) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>编辑归因与分摊</DialogTitle>
          <DialogDescription>
            {link
              ? `修改「${link.subject_label}」在「${ventureName}」中的收支角色与分摊比例（Σshare_bp ≤ 100%）。`
              : ""}
          </DialogDescription>
        </DialogHeader>

        {link && (
          <form onSubmit={(e) => void handleSubmit(e)} noValidate className="flex flex-col gap-3">
            <AuditEditNotice entityLabel="事业分摊" revision={ventureRevision} testId="edit-attribution-audit-notice" />

            <DomainApiErrorAlert
              error={apiError}
              testId="edit-attribution-api-error"
              onRefresh={
                onRefreshRequested
                  ? () => {
                      onRefreshRequested();
                      onClose();
                    }
                  : undefined
              }
            />

            <div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/20 px-3 py-2 text-xs">
              <div className="flex min-w-0 items-center gap-2">
                <BrandIcon merchant={link.subject_label} categoryId={link.category_id} size="sm" />
                <div className="flex min-w-0 flex-col">
                  <span className="truncate font-medium text-foreground">{link.subject_label}</span>
                  <span className="num text-[11px] text-muted-foreground">
                    {SUBJECT_KIND_LABEL[link.subject_kind]} · {link.subject_id}
                  </span>
                </div>
              </div>
              <span className="num shrink-0 font-medium text-foreground">原额 {money(link.amount_minor)}</span>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={roleSelectId} className="text-xs font-medium text-foreground">
                收支角色（role）
              </label>
              <Select
                value={role}
                disabled={saving}
                onValueChange={(v) => {
                  setRole(v as VentureLinkRole);
                  idempotencyKeyRef.current = generateDomainIdempotencyKey("venture", "link_edit");
                }}
              >
                <SelectTrigger id={roleSelectId} size="sm" className="w-full max-sm:data-[size=sm]:h-11" aria-label="收支角色" data-testid="edit-role-select">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="cost">成本（cost）</SelectItem>
                  <SelectItem value="revenue">收入（revenue）</SelectItem>
                  <SelectItem value="both">收支共用（both）</SelectItem>
                  <SelectItem value="shared">分摊费用（shared）</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex flex-col gap-2 rounded-lg border bg-muted/20 p-3">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor={pctInputId} className="text-xs font-medium text-foreground">
                  分摊比例（share_bp）
                </label>
                <div className="flex items-center gap-1">
                  <Input
                    id={pctInputId}
                    type="number"
                    min={0}
                    max={100}
                    step={1}
                    value={pctText}
                    disabled={saving}
                    onChange={(e) => {
                      setPctText(e.target.value);
                      setSubmitErr(null);
                      idempotencyKeyRef.current = generateDomainIdempotencyKey("venture", "link_edit");
                    }}
                    aria-invalid={activeError != null}
                    aria-describedby={activeError ? errId : undefined}
                    data-testid="edit-share-input"
                    className="num h-7 w-18 px-2 text-right text-xs max-sm:h-11 max-sm:w-20 max-md:text-base"
                  />
                  <span className="text-xs text-muted-foreground">%</span>
                </div>
              </div>

              <Slider
                value={[sliderPct]}
                min={0}
                max={100}
                step={5}
                disabled={saving}
                onValueChange={([v]) => {
                  setPctText(String(v ?? 0));
                  setSubmitErr(null);
                  idempotencyKeyRef.current = generateDomainIdempotencyKey("venture", "link_edit");
                }}
                aria-label="分摊比例滑杆"
                className={SLIDER_TOUCH}
              />

              <div className="flex flex-wrap items-center gap-1 max-sm:gap-1.5">
                {QUICK_SHARES.map((bp) => {
                  const pct = bp / 100;
                  return (
                    <Button
                      key={bp}
                      type="button"
                      size="xs"
                      className="max-sm:h-9 max-sm:min-w-14"
                      disabled={saving}
                      variant={nextBp === bp ? "secondary" : "outline"}
                      data-testid={`edit-share-quick-${pct}`}
                      onClick={() => {
                        setPctText(String(pct));
                        setSubmitErr(null);
                        idempotencyKeyRef.current = generateDomainIdempotencyKey("venture", "link_edit");
                      }}
                    >
                      {pct}%
                    </Button>
                  );
                })}
              </div>

              <div className="num flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
                <span className="font-medium text-foreground">
                  {Number.isFinite(nextBp) ? shareDisclosureText(Math.max(0, nextBp), role) : "请输入比例"}
                </span>
                <span className="text-muted-foreground">
                  折算 {Number.isFinite(nextBp) ? money(allocatedMinor(link.amount_minor, Math.max(0, nextBp))) : "—"}
                </span>
              </div>

              <p className="num text-[11px] text-muted-foreground">
                其他事业已占 {formatShareBp(check.usedElsewhereBp)} · 当前可分配上限 {formatShareBp(check.remainingBp)} · 全事业合计将达{" "}
                <strong className={cn("font-medium", totalAcrossVenturesBp > 10000 ? "text-negative" : "text-foreground")}>
                  {formatShareBp(totalAcrossVenturesBp)}
                </strong>
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={noteInputId} className="text-xs font-medium text-foreground">
                备注（可选）
              </label>
              <Input
                id={noteInputId}
                value={note}
                disabled={saving}
                onChange={(e) => {
                  setNote(e.target.value);
                  idempotencyKeyRef.current = generateDomainIdempotencyKey("venture", "link_edit");
                }}
                placeholder="说明分摊依据，例如：60% 用于投稿与素材，40% 个人使用"
                className="h-8 text-xs max-sm:h-11 max-md:text-base"
              />
            </div>

            {activeError && (
              <div
                id={errId}
                role="alert"
                data-testid="edit-attribution-error"
                className="flex items-start gap-2 rounded-md border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative"
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                <span>{activeError}</span>
              </div>
            )}

            <DialogFooter>
              <Button type="button" size="sm" variant="outline" className="max-sm:h-11" onClick={onClose} disabled={saving}>
                取消
              </Button>
              <Button
                type="submit"
                size="sm"
                className="max-sm:h-11"
                disabled={saving || !check.ok}
                aria-busy={saving}
                data-testid="edit-attribution-save-btn"
              >
                {saving && <Clock className="size-3.5" aria-hidden="true" />}
                {saving ? "正在保存…" : "保存并刷新 P&L"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
