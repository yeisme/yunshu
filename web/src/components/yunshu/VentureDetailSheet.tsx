import { useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  CalendarClock,
  ChartBarBig,
  FileText,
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
import { Ventures as VenturesApi } from "@/mygo";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { VenturePnlChart } from "@/components/yunshu/charts/VenturePnlChart";
import {
  UnlinkConfirmDialog,
  VentureLinkDialog,
  type CrossVentureLinkRef,
} from "@/components/yunshu/VentureLinkDialog";
import { VentureMonthlyReportPanel } from "@/components/yunshu/VentureMonthlyReportPanel";
import { money, percent } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  allocatedMinor,
  COST_BUCKET_LABEL,
  formatShareBp,
  LINK_ROLE_LABEL,
  paybackStatusText,
  shareDisclosureText,
  SUBJECT_KIND_LABEL,
  validateCrossVentureShare,
  VENTURE_KIND_LABEL,
  VENTURE_STATUS_META,
  ventureActions,
  type VentureCostBucket,
  type VentureLink,
  type VenturePnl,
  type VentureStatus,
} from "@/lib/ventures";

const BUCKET_BAR_COLOR: Record<VentureCostBucket, string> = {
  subscription: "bg-[var(--series-1)]",
  amortization: "bg-[var(--series-2)]",
  one_time: "bg-[var(--series-3)]",
};

const QUICK_SHARES = [0, 2000, 4000, 5000, 6000, 8000, 10000];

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
  /** 真实挂账/改比例/取消挂载成功后刷新事业 P&L */
  onRefresh?: () => void | Promise<void>;
}

/** 事业详情抽屉：复用 ChartDetailSheet，提供「损益概览」（四区）与「事业月报」（spec §4.3）双视图，以及真实/演示挂账与取消挂载操作。 */
export function VentureDetailSheet({
  pnl,
  onClose,
  isRealMode = false,
  asOfYmd = "2026-11-30",
  allVentureLinks = [],
  realMonthlyOutputs,
  onChangeStatus,
  onRecordOutput,
  onRefresh,
}: VentureDetailSheetProps) {
  const [activeTab, setActiveTab] = useState<"overview" | "report">("overview");
  const [editingLinkId, setEditingLinkId] = useState<string | null>(null);
  const [editPct, setEditPct] = useState("60");
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [unlinkTarget, setUnlinkTarget] = useState<VentureLink | null>(null);
  const [outputEditing, setOutputEditing] = useState(false);
  const [outputDraft, setOutputDraft] = useState("");
  const [liveMsg, setLiveMsg] = useState("");

  const startEditShare = (link: VentureLink) => {
    setEditingLinkId(link.link_id);
    setEditPct(String(link.share_bp / 100));
    setEditError(null);
  };

  const commitEditShare = async (link: VentureLink) => {
    const pct = Number(editPct);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      setEditError("请输入 0 到 100 之间的比例");
      return;
    }
    const nextBp = Math.round(pct * 100);
    const check = validateCrossVentureShare(allVentureLinks, {
      venture_id: link.venture_id,
      subject_kind: link.subject_kind,
      subject_id: link.subject_id,
      share_bp: nextBp,
      exclude_link_id: link.link_id,
      upsertSameVenture: isRealMode,
    });
    if (!check.ok) {
      setEditError(check.error ?? "跨事业分摊超过 100%");
      return;
    }

    if (isRealMode) {
      setSavingEdit(true);
      setEditError(null);
      try {
        if (link.note) {
          await VenturesApi.linkSubjectDetail({
            venture_id: link.venture_id,
            subject_kind: link.subject_kind,
            subject_id: link.subject_id,
            role: link.role,
            share_bp: nextBp,
            attribution: nextBp === 10000 ? "direct" : "allocated",
            note: link.note,
          });
        } else {
          await VenturesApi.linkSubject(
            link.venture_id,
            link.subject_kind,
            link.subject_id,
            link.role,
            nextBp,
          );
        }
        setLiveMsg(`已将「${link.subject_label}」分摊比例更新为 ${formatShareBp(nextBp)}`);
        setEditingLinkId(null);
        await onRefresh?.();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setEditError(`更新失败：${msg}`);
        setLiveMsg(`更新分摊比例失败：${msg}`);
      } finally {
        setSavingEdit(false);
      }
      return;
    }

    const res = ventureActions.updateLinkShare(link.link_id, nextBp);
    if (!res.ok) {
      setEditError(res.error);
      return;
    }
    setLiveMsg(`已将「${link.subject_label}」分摊比例更新为 ${formatShareBp(nextBp)}`);
    setEditingLinkId(null);
    setEditError(null);
  };

  const statusMeta = pnl ? VENTURE_STATUS_META[pnl.venture.status] : null;
  const paybackBarPct = pnl?.payback_ratio != null ? Math.min(100, Math.max(0, Math.round(pnl.payback_ratio * 100))) : 0;

  return (
    <>
      <ChartDetailSheet
        open={pnl != null}
        onClose={() => {
          setEditingLinkId(null);
          setEditError(null);
          setActiveTab("overview");
          setOutputEditing(false);
          setUnlinkTarget(null);
          onClose();
        }}
        className="sm:max-w-xl"
        title={pnl?.venture.name ?? ""}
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
                    <FlaskConical className="size-3" aria-hidden />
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
            <div className="flex w-full items-center justify-between gap-2">
              <Button size="sm" onClick={() => setAttachOpen(true)} data-testid="open-venture-link-dialog-btn">
                <Plus className="size-4" strokeWidth={1.75} aria-hidden />
                挂一笔账到事业
              </Button>
              <Button
                size="sm"
                variant="outline"
                data-testid="toggle-venture-report-btn"
                onClick={() => {
                  const next = activeTab === "report" ? "overview" : "report";
                  setActiveTab(next);
                  setLiveMsg(next === "report" ? "已切换到事业月报视图" : "已返回损益概览视图");
                }}
              >
                <FileText className="size-4" strokeWidth={1.75} aria-hidden />
                {activeTab === "report" ? "返回概览" : "事业月报"}
              </Button>
            </div>
          ) : undefined
        }
      >
        {pnl && (
          <div className="flex flex-col gap-5">
            <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="venture-sheet-live">
              {liveMsg}
            </div>

            <Tabs
              value={activeTab}
              onValueChange={(v) => setActiveTab(v as "overview" | "report")}
              className="flex flex-col gap-5"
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
                {/* 一、顶部大数字：累计净收益 + 回本进度 + 预计回本日期 + 单位经济 */}
                <section aria-label="核心损益指标" className="flex flex-col gap-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex flex-col gap-1">
                      <span className="text-xs text-muted-foreground">累计净收益（截至 {pnl.as_of_month}）</span>
                      <div
                        className={cn(
                          "num flex items-center gap-1.5 text-3xl leading-none font-semibold tracking-tight",
                          pnl.total_net_minor >= 0 ? "text-positive" : "text-negative",
                        )}
                      >
                        {pnl.total_net_minor >= 0 ? (
                          <TrendingUp className="size-5 shrink-0" strokeWidth={1.75} aria-hidden />
                        ) : (
                          <TrendingDown className="size-5 shrink-0" strokeWidth={1.75} aria-hidden />
                        )}
                        {money(pnl.total_net_minor, "CNY", { sign: true })}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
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
                      <Select
                        value={pnl.venture.status}
                        onValueChange={(v) => {
                          const next = v as VentureStatus;
                          if (onChangeStatus) void onChangeStatus(pnl.venture.venture_id, next);
                          else ventureActions.updateVentureStatus(pnl.venture.venture_id, next);
                          setLiveMsg(`事业状态已切换为 ${VENTURE_STATUS_META[next].label}`);
                        }}
                      >
                        <SelectTrigger size="sm" aria-label="切换事业状态" className="h-7 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="active">进行中</SelectItem>
                          <SelectItem value="paused">已暂停</SelectItem>
                          <SelectItem value="ended">已结束</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3 rounded-lg border p-3">
                    <div className="flex flex-col gap-0.5">
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        <ArrowUpRight className="size-3.5 text-positive" aria-hidden />
                        累计收入
                      </span>
                      <span className="num text-base font-semibold text-positive">+{money(pnl.total_revenue_minor)}</span>
                      <span className="num text-[11px] text-muted-foreground">本月 +{money(pnl.month_revenue_minor)}</span>
                    </div>
                    <div className="flex flex-col gap-0.5 border-l pl-3">
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        <ArrowDownRight className="size-3.5 text-negative" aria-hidden />
                        累计成本（按 share_bp 折算）
                      </span>
                      <span className="num text-base font-semibold text-negative">−{money(pnl.total_cost_minor)}</span>
                      <span className="num text-[11px] text-muted-foreground">本月 −{money(pnl.month_cost_minor)}</span>
                    </div>
                  </div>

                  {/* 回本进度条与预计回本日期 */}
                  <div className="flex flex-col gap-2 rounded-lg border bg-muted/20 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className={cn("font-medium", pnl.paid_back ? "text-positive" : "text-foreground")}>
                        {paybackStatusText(pnl)}
                      </span>
                      <span className="num flex items-center gap-1 text-muted-foreground">
                        <CalendarClock className="size-3.5" strokeWidth={1.75} aria-hidden />
                        预计回本：{pnl.projected_payback_month ?? "暂无法推算"}
                      </span>
                    </div>
                    {pnl.payback_ratio == null ? (
                      <div
                        className="h-2 w-full rounded-full border border-dashed border-muted-foreground/45 bg-transparent"
                        aria-label="本期成本为 0，回本进度不适用"
                      />
                    ) : (
                      <div
                        className="h-2 w-full overflow-hidden rounded-full bg-muted"
                        role="progressbar"
                        aria-label="回本进度"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={paybackBarPct}
                      >
                        <div
                          className={cn(
                            "h-full rounded-full transition-all",
                            pnl.paid_back ? "bg-[var(--state-positive)]" : "bg-[var(--series-accent)]",
                          )}
                          style={{ width: `${paybackBarPct}%` }}
                        />
                      </div>
                    )}
                    <p className="text-[11px] text-muted-foreground">{pnl.projected_payback_reason}</p>
                  </div>

                  {/* 单位经济（诚实性：缺失产出数时绝不估算） */}
                  <div className="flex flex-col gap-2 rounded-lg border border-dashed px-3.5 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-foreground">本月单位经济（{pnl.as_of_month}）</span>
                      {!outputEditing ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => {
                            setOutputDraft(pnl.current_output_count != null ? String(pnl.current_output_count) : "");
                            setOutputEditing(true);
                          }}
                        >
                          <Pencil className="size-3" aria-hidden />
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
                          className="h-7 w-36 text-xs"
                          aria-label="本月产出数"
                        />
                        <span className="text-muted-foreground">{pnl.venture.output_unit ?? "期"}</span>
                        <Button
                          size="xs"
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
                        <Button size="xs" variant="ghost" onClick={() => setOutputEditing(false)}>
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
                      <ChartBarBig className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />
                      月度损益
                    </h3>
                    <span className="num text-xs text-muted-foreground">
                      本月净收益{" "}
                      <strong className={cn("font-medium", pnl.month_net_minor >= 0 ? "text-positive" : "text-negative")}>
                        {money(pnl.month_net_minor, "CNY", { sign: true })}
                      </strong>
                    </span>
                  </div>
                  <VenturePnlChart points={pnl.monthly} outputUnit={pnl.venture.output_unit} height={210} />
                </section>

                {/* 三、成本构成（订阅 / 设备摊销 / 一次性）+ 收入来源 */}
                <section aria-label="成本构成" className="flex flex-col gap-3 border-t pt-5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                      <PieChart className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />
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
                        <Layers className="size-3.5" strokeWidth={1.75} aria-hidden />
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

                {/* 四、关联清单（每行显式显示 share_bp，支持改比例与二次确认取消挂载） */}
                <section aria-label="关联清单" className="flex flex-col gap-3 border-t pt-5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-sm font-semibold">
                      <Link2 className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />
                      关联清单
                    </h3>
                    <span className="num text-xs text-muted-foreground">{pnl.links.length} 项</span>
                  </div>
                  {pnl.links.length === 0 ? (
                    <p className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
                      还没有挂载订阅或账目。点击下方「挂一笔账到事业」建立关联。
                    </p>
                  ) : (
                    <ul className="divide-y rounded-lg border">
                      {pnl.links.map((link) => {
                        const isRev = link.role === "revenue";
                        const alloc = allocatedMinor(link.amount_minor, link.share_bp);
                        const isEditing = editingLinkId === link.link_id;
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

                            {isEditing ? (
                              <div className="flex flex-col gap-2 rounded-md border bg-muted/30 p-2.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {QUICK_SHARES.map((bp) => (
                                    <Button
                                      key={bp}
                                      size="xs"
                                      variant={Number(editPct) * 100 === bp ? "secondary" : "outline"}
                                      onClick={() => setEditPct(String(bp / 100))}
                                    >
                                      {formatShareBp(bp)}
                                    </Button>
                                  ))}
                                  <div className="flex items-center gap-1">
                                    <Input
                                      type="number"
                                      min={0}
                                      max={100}
                                      step={5}
                                      value={editPct}
                                      onChange={(e) => setEditPct(e.target.value)}
                                      className="num h-6 w-16 px-2 text-xs"
                                      aria-label="自定义分摊百分比"
                                    />
                                    <span className="text-xs text-muted-foreground">%</span>
                                  </div>
                                </div>
                                {editError && (
                                  <p className="text-xs text-negative" role="alert">
                                    {editError}
                                  </p>
                                )}
                                <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                                  <span className="num">
                                    调整后按 {editPct || 0}% 计入：
                                    {money(allocatedMinor(link.amount_minor, Math.round((Number(editPct) || 0) * 100)))}
                                  </span>
                                  <div className="flex items-center gap-1.5">
                                    <Button
                                      size="xs"
                                      disabled={savingEdit}
                                      onClick={() => void commitEditShare(link)}
                                    >
                                      {savingEdit ? "保存中…" : "保存比例"}
                                    </Button>
                                    <Button
                                      size="xs"
                                      variant="ghost"
                                      disabled={savingEdit}
                                      onClick={() => setEditingLinkId(null)}
                                    >
                                      取消
                                    </Button>
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                                <span className="num">
                                  {link.business_date}
                                  {link.recurring_months?.length ? ` · 覆盖 ${link.recurring_months.length} 个月` : ""}
                                  {link.cost_bucket ? ` · ${COST_BUCKET_LABEL[link.cost_bucket]}` : ""}
                                </span>
                                <div className="flex items-center gap-1">
                                  <Button size="xs" variant="ghost" onClick={() => startEditShare(link)}>
                                    改比例
                                  </Button>
                                  <Button
                                    size="xs"
                                    variant="ghost"
                                    className="text-negative hover:text-negative"
                                    data-testid={`unlink-btn-${link.link_id}`}
                                    onClick={() => setUnlinkTarget(link)}
                                  >
                                    <Trash2 className="size-3" aria-hidden />
                                    取消挂载
                                  </Button>
                                </div>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              </TabsContent>

              <TabsContent value="report" className="mt-0">
                <VentureMonthlyReportPanel
                  pnl={pnl}
                  isRealMode={isRealMode}
                  realMonthlyOutputs={realMonthlyOutputs}
                  onRecordOutput={async (month, count) => {
                    if (onRecordOutput) {
                      await onRecordOutput(pnl.venture.venture_id, month, count);
                    } else {
                      ventureActions.setMonthlyOutput(pnl.venture.venture_id, month, count);
                    }
                  }}
                  onAnnounce={setLiveMsg}
                />
              </TabsContent>
            </Tabs>
          </div>
        )}
      </ChartDetailSheet>

      {pnl && (
        <VentureLinkDialog
          open={attachOpen}
          onClose={() => setAttachOpen(false)}
          ventureId={pnl.venture.venture_id}
          ventureName={pnl.venture.name}
          asOfYmd={asOfYmd}
          isRealMode={isRealMode}
          allVentureLinks={allVentureLinks}
          onSuccess={async () => {
            await onRefresh?.();
          }}
          onAnnounce={setLiveMsg}
        />
      )}

      {pnl && (
        <UnlinkConfirmDialog
          link={unlinkTarget}
          ventureName={pnl.venture.name}
          isRealMode={isRealMode}
          onClose={() => setUnlinkTarget(null)}
          onConfirmed={async () => {
            await onRefresh?.();
          }}
          onAnnounce={setLiveMsg}
        />
      )}
    </>
  );
}
