import { useMemo, useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  Briefcase,
  ChevronRight,
  CircleCheck,
  FlaskConical,
  Hourglass,
  Plus,
  RotateCcw,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState } from "@/components/yunshu/EmptyState";
import { VentureDetailSheet } from "@/components/yunshu/VentureDetailSheet";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  deriveAllVenturesOverview,
  formatShareBp,
  paybackStatusText,
  useVentures,
  VENTURE_KIND_LABEL,
  VENTURE_STATUS_META,
  ventureActions,
  type VentureKind,
  type VenturePnl,
} from "@/lib/ventures";

/**
 * 事业损益总览页（spec/venture-pnl.md §4.1）：
 * 顶部汇总条 + 每个事业一张损益卡 + 详情抽屉（四区 + 月度损益柱状图）。
 * 后端 Venture 绑定合入 web/src/mygo.ts 前，以本地类型与演示数据驱动并明确标示「演示数据」。
 */
export default function VenturesPage() {
  const { ventures, links, isMock } = useVentures();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const overview = useMemo(() => deriveAllVenturesOverview(ventures, links), [ventures, links]);
  const selectedPnl = useMemo(
    () => overview.items.find((item) => item.venture.venture_id === selectedId) ?? null,
    [overview.items, selectedId],
  );

  return (
    <div className="flex flex-col gap-4">
      {isMock && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/50 bg-[var(--state-warning-bg)] px-3 py-2 text-sm text-warning"
          role="status"
          data-testid="venture-demo-banner"
        >
          <span className="flex items-center gap-2 font-medium">
            <FlaskConical className="size-4 shrink-0" aria-hidden />
            演示数据 · 后端 Venture 绑定待接入
            <span className="text-xs font-normal opacity-85">
              当前展示本地演示数据；新建事业、改分摊比例（share_bp）与挂载操作仅在当前会话生效
            </span>
          </span>
          <div className="flex items-center gap-1.5">
            {ventures.length > 0 ? (
              <Button size="xs" variant="outline" onClick={() => ventureActions.clearAllForEmptyPreview()}>
                预览空态
              </Button>
            ) : (
              <Button size="xs" variant="outline" onClick={() => ventureActions.resetDemoData()}>
                <RotateCcw className="size-3.5" aria-hidden />
                恢复演示数据
              </Button>
            )}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
        <div>
          <h1 className="text-xl font-semibold">事业</h1>
          <p className="mt-1 text-xs text-muted-foreground">
            把订阅、设备摊销与账目按显式比例（share_bp）挂到具体事业，独立核算投入与回报，不改动原有分类。
          </p>
        </div>
        <Button size="sm" onClick={() => setCreateOpen(true)}>
          <Plus className="size-4" strokeWidth={1.75} aria-hidden />
          新建事业
        </Button>
      </div>

      {overview.items.length === 0 ? (
        <Card className="p-6">
          <EmptyState
            variant="no_data"
            icon={Briefcase}
            title="还没有事业"
            description="还没有事业。把 B 站大会员这类费用挂到一个事业上，就能看到它赚没赚回来"
            actionLabel="创建第一个事业"
            onAction={() => setCreateOpen(true)}
          />
          {isMock && (
            <div className="mt-2 flex justify-center">
              <Button size="xs" variant="ghost" onClick={() => ventureActions.resetDemoData()}>
                <RotateCcw className="size-3.5" aria-hidden />
                载入演示事业数据
              </Button>
            </div>
          )}
        </Card>
      ) : (
        <>
          {/* 顶部汇总条：全部事业合计净收益 + 「N 个事业已回本 / M 个还在投入期」 */}
          <Card className="flex-row flex-wrap items-center justify-between gap-4 p-6">
            <div className="flex flex-col gap-1">
              <span className="text-sm text-muted-foreground">全部事业合计净收益（累计）</span>
              <span
                className={cn(
                  "num flex items-center gap-2 text-3xl leading-tight font-semibold tracking-tight",
                  overview.total_net_minor >= 0 ? "text-positive" : "text-negative",
                )}
              >
                {overview.total_net_minor >= 0 ? (
                  <TrendingUp className="size-6 shrink-0" strokeWidth={1.75} aria-hidden />
                ) : (
                  <TrendingDown className="size-6 shrink-0" strokeWidth={1.75} aria-hidden />
                )}
                {money(overview.total_net_minor, "CNY", { sign: true })}
              </span>
              <span className="num text-xs text-muted-foreground">
                累计收入 +{money(overview.total_revenue_minor)} − 累计成本 {money(overview.total_cost_minor)}（每笔成本均按显式 share_bp 比例计入）
              </span>
            </div>
            <div className="flex flex-col items-start gap-2 sm:items-end">
              <div className="flex flex-wrap items-center gap-2">
                <span className="num inline-flex items-center gap-1.5 rounded-full bg-positive-bg px-3 py-1 text-xs font-medium text-positive">
                  <CircleCheck className="size-3.5" strokeWidth={1.75} aria-hidden />
                  {overview.paid_back_count} 个事业已回本
                </span>
                <span className="num inline-flex items-center gap-1.5 rounded-full bg-muted px-3 py-1 text-xs font-medium text-foreground">
                  <Hourglass className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden />
                  {overview.investing_count} 个还在投入期
                </span>
              </div>
              <span className="text-xs text-muted-foreground">
                {overview.paid_back_count} 个事业已回本 / {overview.investing_count} 个还在投入期 · 点卡片看月度损益与关联清单
              </span>
            </div>
          </Card>

          {/* 事业总览卡网格 */}
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {overview.items.map((pnl) => (
              <VentureCard key={pnl.venture.venture_id} pnl={pnl} onOpen={() => setSelectedId(pnl.venture.venture_id)} />
            ))}
          </div>

          <p className="text-xs text-muted-foreground">
            诚实性原则：分摊比例（share_bp）在每处显式标出，不静默按 100% 计入；未记录产出数时不算单期成本；亏损与投入期如实呈现，不自动挪作个人消费。
          </p>
        </>
      )}

      <VentureDetailSheet pnl={selectedPnl} onClose={() => setSelectedId(null)} />
      <CreateVentureDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(id) => setSelectedId(id)}
      />
    </div>
  );
}

function VentureCard({ pnl, onOpen }: { pnl: VenturePnl; onOpen: () => void }) {
  const { venture } = pnl;
  const statusMeta = VENTURE_STATUS_META[venture.status];
  const barPct = pnl.payback_ratio != null ? Math.min(100, Math.max(0, Math.round(pnl.payback_ratio * 100))) : 0;
  const shareSummary = pnl.cost_share_range
    ? pnl.cost_share_range.min_bp === pnl.cost_share_range.max_bp
      ? `成本按 ${formatShareBp(pnl.cost_share_range.max_bp)} 计入`
      : `成本按 ${formatShareBp(pnl.cost_share_range.min_bp)}–${formatShareBp(pnl.cost_share_range.max_bp)} 计入`
    : "尚未挂载成本";

  return (
    <Card className="gap-4 transition-colors hover:border-foreground/25">
      <button
        type="button"
        onClick={onOpen}
        className="flex flex-1 flex-col gap-4 text-left outline-none"
        aria-label={`查看事业「${venture.name}」损益详情`}
      >
        <CardHeader className="w-full gap-2 pb-0">
          <div className="flex items-start justify-between gap-2">
            <CardTitle className="flex min-w-0 items-center gap-2.5 text-base font-semibold">
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted">
                <Briefcase className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden />
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{venture.name}</span>
                <span className="text-xs font-normal text-muted-foreground">
                  {VENTURE_KIND_LABEL[venture.kind]} · 始于 {venture.started_on}
                </span>
              </span>
            </CardTitle>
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
          </div>
        </CardHeader>

        <CardContent className="flex w-full flex-1 flex-col gap-4">
          {/* 累计净收益（正绿负红 + 方向图标） */}
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">累计净收益</span>
            <div
              className={cn(
                "num flex items-center gap-1.5 text-2xl leading-none font-semibold tracking-tight",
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

          {/* 回本进度条 + 理性文案 */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className={cn("font-medium", pnl.paid_back ? "text-positive" : "text-foreground")}>
                {paybackStatusText(pnl)}
              </span>
              {pnl.payback_ratio != null && (
                <span className="num text-muted-foreground">{Math.round(pnl.payback_ratio * 100)}%</span>
              )}
            </div>
            <div
              className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
              role="progressbar"
              aria-label={`${venture.name}回本进度`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={barPct}
            >
              <div
                className={cn(
                  "h-full rounded-full transition-all",
                  pnl.paid_back ? "bg-[var(--state-positive)]" : "bg-[var(--series-accent)]",
                )}
                style={{ width: `${barPct}%` }}
              />
            </div>
          </div>

          {/* 本月收入 / 本月成本 */}
          <div className="grid grid-cols-2 gap-2 rounded-lg border p-2.5 text-xs">
            <div className="flex flex-col gap-0.5">
              <span className="flex items-center gap-1 text-muted-foreground">
                <ArrowUpRight className="size-3 text-positive" aria-hidden />
                本月收入（{pnl.as_of_month.slice(5)}月）
              </span>
              <span className="num text-sm font-semibold text-positive">+{money(pnl.month_revenue_minor)}</span>
            </div>
            <div className="flex flex-col gap-0.5 border-l pl-2.5">
              <span className="flex items-center gap-1 text-muted-foreground">
                <ArrowDownRight className="size-3 text-negative" aria-hidden />
                本月成本
              </span>
              <span className="num text-sm font-semibold text-negative">−{money(pnl.month_cost_minor)}</span>
            </div>
          </div>

          {/* 分摊透明度 + 单位经济诚实性 */}
          <div className="mt-auto flex flex-col gap-1 border-t pt-3 text-xs text-muted-foreground">
            <div className="flex items-center justify-between gap-2">
              <span className="num truncate">{shareSummary}</span>
              <span className="inline-flex shrink-0 items-center gap-0.5 font-medium text-foreground">
                明细
                <ChevronRight className="size-3.5" aria-hidden />
              </span>
            </div>
            <p className="num truncate text-[11px]">
              {pnl.current_output_count != null && pnl.unit_cost_minor != null
                ? `本月 ${pnl.current_output_count} ${venture.output_unit ?? "期"} · 单期成本 ${money(pnl.unit_cost_minor)}`
                : "未记录产出数，无法计算单期成本"}
            </p>
          </div>
        </CardContent>
      </button>
    </Card>
  );
}

function CreateVentureDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (ventureId: string) => void;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<VentureKind>("content");
  const [startedOn, setStartedOn] = useState("2026-11-01");
  const [targetYuan, setTargetYuan] = useState("");
  const [outputUnit, setOutputUnit] = useState("期视频");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = () => {
    if (!name.trim()) {
      setError("请填写事业名称，例如「视频创作」或「接私活」");
      return;
    }
    const targetMinor = targetYuan.trim() ? Math.round(Number(targetYuan) * 100) : null;
    if (targetMinor != null && (!Number.isFinite(targetMinor) || targetMinor <= 0)) {
      setError("目标收入需要是大于 0 的数字，或留空");
      return;
    }
    const created = ventureActions.createVenture({
      name: name.trim(),
      kind,
      started_on: startedOn || "2026-11-01",
      revenue_target_minor: targetMinor,
      output_unit: outputUnit.trim() || null,
      notes: notes.trim() || null,
    });
    setName("");
    setTargetYuan("");
    setNotes("");
    setError(null);
    onClose();
    onCreated(created.venture_id);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>新建事业</DialogTitle>
          <DialogDescription>
            事业是独立的横切维度，创建后可以把订阅、设备摊销与账目按显式比例挂进来核算损益。
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            事业名称
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：视频创作、小说连载、独立开发"
              className="h-8 text-sm"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              类型
              <Select value={kind} onValueChange={(v) => setKind(v as VentureKind)}>
                <SelectTrigger className="w-full" size="sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="content">内容创作</SelectItem>
                  <SelectItem value="service">服务咨询</SelectItem>
                  <SelectItem value="product">产品开发</SelectItem>
                  <SelectItem value="other">其他事业</SelectItem>
                </SelectContent>
              </Select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              开始日期
              <Input
                type="date"
                value={startedOn}
                onChange={(e) => setStartedOn(e.target.value)}
                className="num h-8 text-sm"
              />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              目标收入（元，可选）
              <Input
                type="number"
                min={0}
                value={targetYuan}
                onChange={(e) => setTargetYuan(e.target.value)}
                placeholder="不设可留空"
                className="num h-8 text-sm"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              产出单位（可选）
              <Input
                value={outputUnit}
                onChange={(e) => setOutputUnit(e.target.value)}
                placeholder="期视频 / 章 / 单"
                className="h-8 text-sm"
              />
            </label>
          </div>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            备注（可选）
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="说明这个事业的主要投入与收入来源"
              className="min-h-16 text-sm"
            />
          </label>
          {error && <p className="text-xs text-negative">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button onClick={submit}>创建并打开</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
