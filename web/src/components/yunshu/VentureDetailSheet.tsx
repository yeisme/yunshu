import { useMemo, useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  CalendarClock,
  ChartBarBig,
  Copy,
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
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { VenturePnlChart } from "@/components/yunshu/charts/VenturePnlChart";
import { money, percent } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  allocatedMinor,
  COST_BUCKET_LABEL,
  formatMonthlyReport,
  formatShareBp,
  LINK_ROLE_LABEL,
  paybackStatusText,
  shareDisclosureText,
  SUBJECT_KIND_LABEL,
  VENTURE_KIND_LABEL,
  VENTURE_STATUS_META,
  ventureActions,
  type VentureCostBucket,
  type VentureLink,
  type VentureLinkRole,
  type VenturePnl,
  type VentureStatus,
  type VentureSubjectKind,
} from "@/lib/ventures";

const BUCKET_BAR_COLOR: Record<VentureCostBucket, string> = {
  subscription: "bg-[var(--series-1)]",
  amortization: "bg-[var(--series-2)]",
  one_time: "bg-[var(--series-3)]",
};

const QUICK_SHARES = [2000, 4000, 5000, 6000, 8000, 10000];

export interface VentureDetailSheetProps {
  pnl: VenturePnl | null;
  onClose: () => void;
  /** true 表示真实 SQLite 绑定模式（非演示会话） */
  isRealMode?: boolean;
  onChangeStatus?: (ventureId: string, status: VentureStatus) => void | Promise<void>;
  onRecordOutput?: (ventureId: string, month: string, count: number | null) => void | Promise<void>;
}

/** 事业详情抽屉：复用 ChartDetailSheet，完整呈现四区（大数字 / 月度损益图 / 成本构成 / 关联清单）与挂载操作。 */
export function VentureDetailSheet({ pnl, onClose, isRealMode = false, onChangeStatus, onRecordOutput }: VentureDetailSheetProps) {
  const [editingLinkId, setEditingLinkId] = useState<string | null>(null);
  const [editPct, setEditPct] = useState("60");
  const [editError, setEditError] = useState<string | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [outputEditing, setOutputEditing] = useState(false);
  const [outputDraft, setOutputDraft] = useState("");
  const [liveMsg, setLiveMsg] = useState("");

  const reportText = useMemo(() => (pnl ? formatMonthlyReport(pnl) : ""), [pnl]);

  const startEditShare = (link: VentureLink) => {
    setEditingLinkId(link.link_id);
    setEditPct(String(link.share_bp / 100));
    setEditError(null);
  };

  const commitEditShare = (linkId: string) => {
    const pct = Number(editPct);
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
      setEditError("请输入 1 到 100 之间的比例");
      return;
    }
    const res = ventureActions.updateLinkShare(linkId, Math.round(pct * 100));
    if (!res.ok) {
      setEditError(res.error);
      return;
    }
    setLiveMsg(`已将分摊比例更新为 ${pct}%`);
    setEditingLinkId(null);
    setEditError(null);
  };

  const handleCopyReport = async () => {
    try {
      await navigator.clipboard.writeText(reportText);
      setCopied(true);
      setLiveMsg("已复制事业月报文本");
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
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
          setReportOpen(false);
          setOutputEditing(false);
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
              <Button size="sm" onClick={() => setAttachOpen(true)}>
                <Plus className="size-4" strokeWidth={1.75} aria-hidden />
                挂一笔账到事业
              </Button>
              <Button size="sm" variant="outline" onClick={() => setReportOpen((v) => !v)}>
                <FileText className="size-4" strokeWidth={1.75} aria-hidden />
                {reportOpen ? "收起月报" : "月报预览"}
              </Button>
            </div>
          ) : undefined
        }
      >
        {pnl && (
          <div className="flex flex-col gap-6">
            <div className="sr-only" aria-live="polite" aria-atomic="true">
              {liveMsg}
            </div>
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

              {reportOpen && (
                <div className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium">事业月报预览（{pnl.as_of_month}）</span>
                    <Button size="xs" variant="outline" onClick={() => void handleCopyReport()}>
                      <Copy className="size-3" aria-hidden />
                      {copied ? "已复制" : "复制文本"}
                    </Button>
                  </div>
                  <pre className="num overflow-x-auto whitespace-pre-wrap font-mono text-xs leading-5 text-foreground">
                    {reportText}
                  </pre>
                </div>
              )}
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

            {/* 四、关联清单（每行显式显示 share_bp，支持改比例与取消挂载） */}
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
                      <li key={link.link_id} className="flex flex-col gap-2 p-3">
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
                                  min={1}
                                  max={100}
                                  value={editPct}
                                  onChange={(e) => setEditPct(e.target.value)}
                                  className="num h-6 w-16 px-2 text-xs"
                                  aria-label="自定义分摊百分比"
                                />
                                <span className="text-xs text-muted-foreground">%</span>
                              </div>
                            </div>
                            {editError && <p className="text-xs text-negative">{editError}</p>}
                            <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                              <span className="num">
                                调整后按 {editPct || 0}% 计入：
                                {money(allocatedMinor(link.amount_minor, Math.round((Number(editPct) || 0) * 100)))}
                              </span>
                              <div className="flex items-center gap-1.5">
                                <Button size="xs" onClick={() => commitEditShare(link.link_id)}>
                                  保存比例
                                </Button>
                                <Button size="xs" variant="ghost" onClick={() => setEditingLinkId(null)}>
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
                                onClick={() => ventureActions.removeLink(link.link_id)}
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
          </div>
        )}
      </ChartDetailSheet>

      {pnl && (
        <AttachLinkDialog
          open={attachOpen}
          onClose={() => setAttachOpen(false)}
          ventureId={pnl.venture.venture_id}
          ventureName={pnl.venture.name}
          asOfMonth={pnl.as_of_month}
        />
      )}
    </>
  );
}

function AttachLinkDialog({
  open,
  onClose,
  ventureId,
  ventureName,
  asOfMonth,
}: {
  open: boolean;
  onClose: () => void;
  ventureId: string;
  ventureName: string;
  asOfMonth: string;
}) {
  const [subjectKind, setSubjectKind] = useState<VentureSubjectKind>("entry");
  const [role, setRole] = useState<VentureLinkRole>("cost");
  const [costBucket, setCostBucket] = useState<VentureCostBucket>("one_time");
  const [label, setLabel] = useState("");
  const [amountYuan, setAmountYuan] = useState("");
  const [sharePct, setSharePct] = useState("60");
  const [revenueSource, setRevenueSource] = useState("创作激励");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  const amountMinor = Math.round((Number(amountYuan) || 0) * 100);
  const shareBp = Math.round((Number(sharePct) || 0) * 100);
  const previewAlloc = allocatedMinor(amountMinor, Math.min(10000, Math.max(0, shareBp)));

  const handleSubmit = () => {
    if (!label.trim()) {
      setError("请填写账目或订阅名称");
      return;
    }
    if (!Number.isFinite(amountMinor) || amountMinor <= 0) {
      setError("请输入大于 0 的金额");
      return;
    }
    if (!Number.isFinite(shareBp) || shareBp <= 0 || shareBp > 10000) {
      setError("分摊比例需在 1% 到 100% 之间");
      return;
    }
    const res = ventureActions.addLink({
      venture_id: ventureId,
      subject_kind: subjectKind,
      subject_id: subjectKind === "subscription" ? label.trim() : `manual_${Date.now()}`,
      subject_label: label.trim(),
      category_id: subjectKind === "subscription" ? "cat_subscription" : "cat_other",
      role,
      share_bp: shareBp,
      cost_bucket: role === "revenue" ? null : subjectKind === "subscription" ? "subscription" : subjectKind === "asset" ? "amortization" : costBucket,
      revenue_source: role === "revenue" ? revenueSource : null,
      amount_minor: amountMinor,
      business_date: `${asOfMonth}-23`,
      recurring_months: subjectKind === "subscription" ? [asOfMonth] : undefined,
      note: note.trim() || null,
    });
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setLabel("");
    setAmountYuan("");
    setSharePct("60");
    setNote("");
    setError(null);
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>挂一笔账到「{ventureName}」</DialogTitle>
          <DialogDescription>
            必须显式指定分摊比例（share_bp），不会静默按 100% 计入。当前为本地演示模式。
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              关联类型
              <Select value={subjectKind} onValueChange={(v) => setSubjectKind(v as VentureSubjectKind)}>
                <SelectTrigger className="w-full" size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="entry">账目流水</SelectItem>
                  <SelectItem value="subscription">订阅服务</SelectItem>
                  <SelectItem value="asset">设备资产摊销</SelectItem>
                </SelectContent>
              </Select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              收支角色
              <Select value={role} onValueChange={(v) => setRole(v as VentureLinkRole)}>
                <SelectTrigger className="w-full" size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="cost">成本</SelectItem>
                  <SelectItem value="revenue">收入</SelectItem>
                </SelectContent>
              </Select>
            </label>
          </div>

          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            商户 / 事项名称
            <Input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={role === "revenue" ? "例如：B站充电打赏" : "例如：剪映专业版会员"}
              className="h-8 text-sm"
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              原始金额（元）
              <Input
                type="number"
                min={0}
                step="0.01"
                value={amountYuan}
                onChange={(e) => setAmountYuan(e.target.value)}
                placeholder="例如：48"
                className="num h-8 text-sm"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              分摊比例（share_bp %）
              <Input
                type="number"
                min={1}
                max={100}
                value={sharePct}
                onChange={(e) => setSharePct(e.target.value)}
                className="num h-8 text-sm"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {QUICK_SHARES.map((bp) => (
              <Button
                key={bp}
                type="button"
                size="xs"
                variant={Number(sharePct) * 100 === bp ? "secondary" : "outline"}
                onClick={() => setSharePct(String(bp / 100))}
              >
                {bp === 10000 ? "全额 100%" : `按 ${formatShareBp(bp)}`}
              </Button>
            ))}
          </div>

          {role === "cost" && subjectKind === "entry" && (
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              成本归类
              <Select value={costBucket} onValueChange={(v) => setCostBucket(v as VentureCostBucket)}>
                <SelectTrigger className="w-full" size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="one_time">一次性支出</SelectItem>
                  <SelectItem value="subscription">订阅</SelectItem>
                  <SelectItem value="amortization">设备摊销</SelectItem>
                </SelectContent>
              </Select>
            </label>
          )}

          {role === "revenue" && (
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              收入来源
              <Input
                value={revenueSource}
                onChange={(e) => setRevenueSource(e.target.value)}
                placeholder="创作激励 / 充电 / 商单"
                className="h-8 text-sm"
              />
            </label>
          )}

          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            备注（可选）
            <Input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="例如：60% 用于剪辑投稿，40% 个人使用"
              className="h-8 text-sm"
            />
          </label>

          <div className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
            将显示为：<strong className="font-medium text-foreground">按 {sharePct || 0}% 计入事业{role === "revenue" ? "收入" : "成本"}</strong>
            {amountMinor > 0 ? <span className="num">（折算 {money(previewAlloc)}）</span> : null}
          </div>

          {error && <p className="text-xs text-negative">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button onClick={handleSubmit}>确认挂载</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
