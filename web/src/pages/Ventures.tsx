import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowDownRight,
  ArrowUpRight,
  Briefcase,
  ChevronRight,
  CircleCheck,
  Hourglass,
  Plus,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { Ventures as VenturesApi, type VentureLinkRecord, type VenturePnL as GoVenturePnL, type VentureRecord } from "@/mygo";
import { useWorkspace } from "@/lib/go";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { PaybackProgressBar, VentureDetailSheet } from "@/components/yunshu/VentureDetailSheet";
import type { CrossVentureLinkRef } from "@/components/yunshu/VentureLinkDialog";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";
import {
  deriveAllVenturesOverview,
  formatShareBp,
  invalidateRealVenturesCache,
  monthDateRange,
  useVentures,
  VENTURE_KIND_LABEL,
  VENTURE_STATUS_META,
  ventureActions,
  type VentureKind,
  type VentureLink,
  type VentureLinkRole,
  type VenturePnl,
  type VentureStatus,
  type VentureSubjectKind,
} from "@/lib/ventures";

interface VentureStarterPreset {
  id: string;
  name: string;
  kind: VentureKind;
  outputUnit: string;
  exampleCostNote: string;
  notes: string;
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
  record: VentureRecord,
  goPnl: GoVenturePnL | undefined,
  monthPnl: GoVenturePnL | undefined,
  rawLinks: VentureLinkRecord[] | undefined,
  asOfMonth: string,
  monthlyOutputs: Record<string, number | null>,
): VenturePnl {
  const rev = goPnl?.revenue_minor ?? 0;
  const cost = goPnl?.cost_minor ?? 0;
  const net = goPnl?.net_minor ?? (rev - cost);
  const monthRev = monthPnl?.revenue_minor ?? 0;
  const monthCost = monthPnl?.cost_minor ?? 0;
  const monthNet = monthPnl?.net_minor ?? (monthRev - monthCost);
  const paybackRatio = goPnl?.payback_bp != null ? goPnl.payback_bp / 10000 : cost > 0 ? rev / cost : null;
  const paidBack = paybackRatio != null && paybackRatio >= 1;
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
      output_unit: null,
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
    monthly: [{ month: asOfMonth, revenue_minor: monthRev, cost_minor: monthCost, net_minor: monthNet, output_count: validCurOutput }],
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
 * - real 数据集直连 Go SQLite 绑定（Ventures.listVentures / Ventures.venturePnLAll）
 * - demo 数据集展示固定演示事业与跨页分摊示例（由 App 顶栏统一标识「演示数据 · 非真实」）
 */
export default function VenturesPage() {
  const { info, version } = useWorkspace();
  const isReal = info?.dataset === "real";
  const asOfYmd = info?.as_of.slice(0, 10) ?? "2026-11-30";
  const asOfMonth = asOfYmd.slice(0, 7);

  const demoStore = useVentures();
  const [realItems, setRealItems] = useState<VenturePnl[] | null>(null);
  const [realAllLinks, setRealAllLinks] = useState<CrossVentureLinkRef[]>([]);
  const [realOutputsByVenture, setRealOutputsByVenture] = useState<Record<string, Record<string, number | null>>>({});
  const [realLoading, setRealLoading] = useState(false);
  const [realError, setRealError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [createPreset, setCreatePreset] = useState<VentureStarterPreset | null>(null);
  const [liveStatus, setLiveStatus] = useState("");

  const openCreateDialog = (preset: VentureStarterPreset | null = null) => {
    setCreatePreset(preset);
    setCreateOpen(true);
  };

  const loadRealVentures = useCallback(async () => {
    setRealLoading(true);
    setRealError(null);
    try {
      const { from: monthFrom, to: monthTo } = monthDateRange(asOfMonth);
      const [records, summary, monthSummary] = await Promise.all([
        VenturesApi.listVentures(),
        VenturesApi.venturePnLAll("2000-01-01", asOfYmd),
        VenturesApi.venturePnLAll(monthFrom, monthTo),
      ]);
      const list = records ?? [];
      const linkLists = await Promise.all(
        list.map((r) => VenturesApi.listVentureLinks(r.venture_id).catch(() => [] as VentureLinkRecord[])),
      );
      const linksByVenture = new Map<string, VentureLinkRecord[]>();
      const flattened: CrossVentureLinkRef[] = [];
      list.forEach((r, idx) => {
        const rows = linkLists[idx] ?? [];
        linksByVenture.set(r.venture_id, rows);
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
            realOutputsByVenture[r.venture_id] ?? {},
          ),
        ),
      );
    } catch (e) {
      setRealError(e instanceof Error ? e.message : String(e));
      setRealItems([]);
      setRealAllLinks([]);
    } finally {
      setRealLoading(false);
    }
  }, [asOfYmd, asOfMonth, realOutputsByVenture]);

  useEffect(() => {
    if (isReal) void loadRealVentures();
  }, [isReal, version, loadRealVentures]);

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

  const selectedPnl = useMemo(
    () => overview.items.find((item) => item.venture.venture_id === selectedId) ?? null,
    [overview.items, selectedId],
  );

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

  const handleRealRecordOutput = (ventureId: string, month: string, count: number | null) => {
    setRealOutputsByVenture((prev) => ({
      ...prev,
      [ventureId]: {
        ...(prev[ventureId] ?? {}),
        [month]: count,
      },
    }));
  };

  const handleRealStatusChange = async (ventureId: string, nextStatus: VentureStatus) => {
    const target = overview.items.find((i) => i.venture.venture_id === ventureId)?.venture;
    if (!target) return;
    if (nextStatus === "ended") {
      await VenturesApi.archiveVenture(ventureId);
    } else {
      await VenturesApi.updateVenture({
        venture_id: target.venture_id,
        name: target.name,
        kind: target.kind,
        started_on: target.started_on,
        ended_on: null,
        status: nextStatus,
        revenue_target_minor: target.revenue_target_minor,
        notes: target.notes,
      });
    }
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
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveStatus}
      </div>

      {/* 精简页顶工具条（唯一 h1 与演示胶囊收敛于 App 顶栏） */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
        <p className="text-xs text-muted-foreground">
          {isReal
            ? "读取本地 SQLite 事业与分摊记录（share_bp），独立核算投入与回报，不改动原有分类。"
            : "把订阅、设备摊销与账目按显式比例（share_bp）挂到具体事业，独立核算投入与回报。"}
        </p>
        <Button type="button" size="sm" onClick={() => openCreateDialog(null)}>
          <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
          新建事业
        </Button>
      </div>

      {isReal && realError && (
        <div className="rounded-lg border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative" role="alert">
          读取事业记录失败：{realError}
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
          {/* 顶部汇总条：全部事业合计净收益 + 单次计数徽章 */}
          <Card className="flex-row flex-wrap items-center justify-between gap-4 p-5">
            <div className="flex flex-col gap-1">
              <span className="text-sm text-muted-foreground">全部事业合计净收益（累计）</span>
              <span
                className={cn(
                  "num flex items-center gap-2 text-3xl leading-tight font-semibold tracking-tight",
                  overview.total_net_minor >= 0 ? "text-positive" : "text-negative",
                )}
              >
                {overview.total_net_minor >= 0 ? (
                  <TrendingUp className="size-6 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                ) : (
                  <TrendingDown className="size-6 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                )}
                {money(overview.total_net_minor, "CNY", { sign: true })}
              </span>
              <span className="num text-xs text-muted-foreground">
                累计收入 +{money(overview.total_revenue_minor)} − 累计成本 {money(overview.total_cost_minor)}（按各条目 share_bp 折算）
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="num inline-flex items-center gap-1.5 rounded-full bg-positive-bg px-3 py-1 text-xs font-medium text-positive">
                <CircleCheck className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                {overview.paid_back_count} 个事业已回本
              </span>
              <span className="num inline-flex items-center gap-1.5 rounded-full bg-muted px-3 py-1 text-xs font-medium text-foreground">
                <Hourglass className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                {overview.investing_count} 个还在投入期
              </span>
            </div>
          </Card>

          {/* 事业总览卡网格 */}
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {overview.items.map((pnl) => (
              <VentureCard key={pnl.venture.venture_id} pnl={pnl} onOpen={() => setSelectedId(pnl.venture.venture_id)} />
            ))}
          </div>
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
        onRefresh={isReal ? loadRealVentures : undefined}
        onClose={() => setSelectedId(null)}
      />
      <CreateVentureDialog
        open={createOpen}
        isReal={isReal}
        preset={createPreset}
        onClose={() => {
          setCreateOpen(false);
          setCreatePreset(null);
        }}
        onCreated={async (id, name) => {
          setLiveStatus(`已创建事业「${name}」`);
          if (isReal) {
            invalidateRealVenturesCache();
            await loadRealVentures();
          }
          setSelectedId(id);
        }}
      />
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
    <Card className="p-6 md:p-7" data-testid="ventures-empty-state">
      <div className="flex flex-col gap-6" role="status">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b pb-5">
          <div className="flex max-w-2xl items-start gap-3.5">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground">
              <Briefcase className="size-5" strokeWidth={1.75} aria-hidden="true" />
            </span>
            <div className="flex flex-col gap-1.5">
              <h2 className="text-base font-semibold text-foreground">
                还没有建立任何事业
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
          <Button type="button" size="sm" onClick={onCreateBlank} data-testid="empty-create-venture-btn">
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
                    size="xs"
                    variant="outline"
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

function VentureCard({ pnl, onOpen }: { pnl: VenturePnl; onOpen: () => void }) {
  const { venture } = pnl;
  const statusMeta = VENTURE_STATUS_META[venture.status];
  const costLinkCount = pnl.links.filter((l) => l.role !== "revenue").length;
  const shareSummary = pnl.cost_share_range
    ? pnl.cost_share_range.min_bp === pnl.cost_share_range.max_bp
      ? `${costLinkCount} 项成本按 ${formatShareBp(pnl.cost_share_range.max_bp)} 计入`
      : `${costLinkCount} 项成本按 ${formatShareBp(pnl.cost_share_range.min_bp)}–${formatShareBp(pnl.cost_share_range.max_bp)} 计入`
    : "尚未挂载成本";

  return (
    <Card className="gap-4 transition-colors hover:border-foreground/25">
      <button
        type="button"
        onClick={onOpen}
        data-testid={`venture-card-${venture.venture_id}`}
        className="flex flex-1 flex-col gap-4 rounded-xl text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
        aria-label={`查看事业「${venture.name}」损益详情`}
      >
        <CardHeader className="w-full gap-2 pb-0">
          <div className="flex items-start justify-between gap-2">
            <CardTitle className="flex min-w-0 items-center gap-2.5 text-base font-semibold">
              <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted">
                <Briefcase className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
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
                <TrendingUp className="size-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <TrendingDown className="size-5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
              )}
              {money(pnl.total_net_minor, "CNY", { sign: true })}
            </div>
          </div>

          {/* 回本进度条：含 100% 基准线、超额不同色阶及「已回本 / 还差 ¥X」 */}
          <PaybackProgressBar pnl={pnl} ventureName={venture.name} compact />

          {/* 本月收入 / 本月成本 */}
          <div className="grid grid-cols-2 gap-2 rounded-lg border p-2.5 text-xs">
            <div className="flex flex-col gap-0.5">
              <span className="flex items-center gap-1 text-muted-foreground">
                <ArrowUpRight className="size-3 text-positive" aria-hidden="true" />
                本月收入（{pnl.as_of_month.slice(5)}月）
              </span>
              <span className="num text-sm font-semibold text-positive">+{money(pnl.month_revenue_minor)}</span>
            </div>
            <div className="flex flex-col gap-0.5 border-l pl-2.5">
              <span className="flex items-center gap-1 text-muted-foreground">
                <ArrowDownRight className="size-3 text-negative" aria-hidden="true" />
                本月成本
              </span>
              <span className="num text-sm font-semibold text-negative">−{money(pnl.month_cost_minor)}</span>
            </div>
          </div>

          {/* 分摊透明度 + 单位经济诚实性 */}
          <div className="mt-auto flex flex-col gap-1 border-t pt-3 text-xs text-muted-foreground">
            <div className="flex items-center justify-between gap-2">
              <span className="num">{shareSummary}</span>
              <span className="inline-flex shrink-0 items-center gap-0.5 font-medium text-foreground">
                明细
                <ChevronRight className="size-3.5" aria-hidden="true" />
              </span>
            </div>
            <p className="num text-[11px]">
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
  isReal,
  preset,
  onClose,
  onCreated,
}: {
  open: boolean;
  isReal: boolean;
  preset: VentureStarterPreset | null;
  onClose: () => void;
  onCreated: (ventureId: string, name: string) => void | Promise<void>;
}) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<VentureKind>("content");
  const [startedOn, setStartedOn] = useState("2026-11-01");
  const [targetYuan, setTargetYuan] = useState("");
  const [outputUnit, setOutputUnit] = useState("期视频");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (preset) {
      setName(preset.name);
      setKind(preset.kind);
      setOutputUnit(preset.outputUnit);
      setNotes(preset.notes);
    } else {
      setName("");
      setKind("content");
      setOutputUnit("期视频");
      setNotes("");
    }
    setTargetYuan("");
    setError(null);
  }, [open, preset]);

  const submit = async () => {
    if (!name.trim()) {
      setError("请填写事业名称，例如「视频创作」或「接私活」");
      return;
    }
    const targetMinor = targetYuan.trim() ? Math.round(Number(targetYuan) * 100) : null;
    if (targetMinor != null && (!Number.isFinite(targetMinor) || targetMinor <= 0)) {
      setError("目标收入需要是大于 0 的数字，或留空");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      let createdId: string;
      const trimmed = name.trim();
      if (isReal) {
        const rec = await VenturesApi.createVenture({
          name: trimmed,
          kind,
          started_on: startedOn || "2026-11-01",
          ended_on: null,
          status: "active",
          revenue_target_minor: targetMinor,
          notes: notes.trim() || null,
        });
        createdId = rec.venture_id;
      } else {
        const created = ventureActions.createVenture({
          name: trimmed,
          kind,
          started_on: startedOn || "2026-11-01",
          revenue_target_minor: targetMinor,
          output_unit: outputUnit.trim() || null,
          notes: notes.trim() || null,
        });
        createdId = created.venture_id;
      }
      setName("");
      setTargetYuan("");
      setNotes("");
      onClose();
      await onCreated(createdId, trimmed);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="create-venture-dialog">
        <DialogHeader>
          <DialogTitle>新建事业</DialogTitle>
          <DialogDescription>
            事业是独立的横切维度，创建后可以把 B站大会员、设备摊销与账目按显式比例挂进来核算损益。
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
          {error && (
            <p className="text-xs text-negative" role="alert">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={submitting}>
            {submitting ? "创建中…" : "创建并打开"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
