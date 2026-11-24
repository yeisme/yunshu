import { useState, type ReactNode } from "react";
import { Building2, ChartLine, ChartNoAxesCombined, HeartPulse, Landmark, Plug, TriangleAlert, Wallet } from "lucide-react";
import { BalanceSheet, type HealthMetrics, type Indicator } from "@/mygo";
import { useGo, useWorkspace } from "@/lib/go";
import { money, percent } from "@/lib/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { KpiCell, KpiStrip } from "@/components/yunshu/KpiCard";
import { DeltaBadge } from "@/components/yunshu/DeltaBadge";
import { HealthGauge, type Tier } from "@/components/yunshu/HealthGauge";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { StatusBadge } from "@/components/yunshu/StatusBadge";
import { LoadError } from "@/components/yunshu/EmptyState";
import { NetWorthChart } from "@/components/yunshu/charts/NetWorthChart";
import { AllocationCompare } from "@/components/yunshu/charts/BalanceCharts";
import { Section } from "@/components/yunshu/Section";
import { ChartDetailSheet } from "@/components/yunshu/ChartDetailSheet";

const CLASS_LABEL: Record<string, string> = { cash: "现金类", fixed_income: "固收", equity: "权益", mixed: "混合", locked: "锁定", self_use: "自用" };
const SOURCE_LABEL: Record<string, string> = { statement: "对账单", nav: "基金净值", amortized: "摊销余额（不是二手价）", market: "行情", self_estimate: "自估", broker_quote: "中介报价", appraisal: "评估报告" };
const LIAB_LABEL: Record<string, string> = { credit_card: "信用卡", bnpl: "先买后付", consumer_loan: "消费贷", mortgage: "房贷", auto_loan: "车贷", other: "其他" };

const pick = (m: HealthMetrics, k: "debt_ratio" | "dti" | "emergency_months" | "liquidity_ratio"): Indicator => m[k];

export default function AssetsLiabilitiesPage() {
  const { version } = useWorkspace();
  const sheet = useGo(() => BalanceSheet.snapshot(), [version]);
  const [drill, setDrill] = useState<{ title: string; subtitle: string; body: ReactNode; evidence?: ReactNode } | null>(null);
  if (sheet.loading && !sheet.data) return <div className="grid gap-4" aria-busy="true"><Skeleton className="h-36" /><Skeleton className="h-80" /></div>;
  if (sheet.error || !sheet.data) return <LoadError error={sheet.error} onRetry={sheet.reload} />;
  const s = sheet.data;
  const now = s.health[0]!.metrics;
  const first = s.net_worth_series[0]!;
  const unlinked = s.liabilities.filter((l) => l.link_status === "unlinked");
  const ch = s.net_worth_change;
  const gauge = (key: "debt_ratio" | "dti" | "emergency_months" | "liquidity_ratio") =>
    s.health.map((h) => ({ label: h.label, date: h.key === "now" ? undefined : h.d, value: pick(h.metrics, key).value, tier: pick(h.metrics, key).tier as Tier }));
  const staleAssets = s.assets.filter((x) => x.valuation_status === "stale");

  const openAssetDetail = (asset: (typeof s.assets)[number]) =>
    setDrill({
      title: `资产估值 · ${asset.name}`,
      subtitle: `${CLASS_LABEL[asset.asset_class] ?? asset.asset_class} · ${asset.liquidity}`,
      body: (
        <dl className="grid grid-cols-[auto_1fr] gap-2 text-sm">
          <dt className="text-muted-foreground">当前估值</dt>
          <dd className="num text-right font-medium">{money(asset.market_value_minor)}</dd>
          <dt className="text-muted-foreground">估值来源</dt>
          <dd className="text-right">{SOURCE_LABEL[asset.valuation_source] ?? asset.valuation_source}</dd>
          <dt className="text-muted-foreground">估值时间</dt>
          <dd className="num text-right">{asset.valuation_at ?? "无数据"}</dd>
          <dt className="text-muted-foreground">新鲜度</dt>
          <dd className="num text-right">
            {asset.valuation_status === "stale" ? `已过期 ${asset.stale_days ?? "—"} 天` : asset.stale_days == null ? "有效" : `${asset.stale_days} 天内有效`}
          </dd>
        </dl>
      ),
      evidence: <p className="text-xs text-muted-foreground">BalanceSheet.Snapshot.assets · asset_id={asset.asset_id}</p>,
    });

  const openLiabilityDetail = (liab: (typeof s.liabilities)[number]) =>
    setDrill({
      title: `负债明细 · ${liab.name}`,
      subtitle: LIAB_LABEL[liab.type] ?? liab.type,
      body: (
        <dl className="grid grid-cols-[auto_1fr] gap-2 text-sm">
          <dt className="text-muted-foreground">接入状态</dt>
          <dd className="text-right font-medium">{liab.link_status === "unlinked" ? "未接入（不知道 ≠ 0）" : "已接入"}</dd>
          <dt className="text-muted-foreground">当前余额</dt>
          <dd className="num text-right font-medium">
            {liab.link_status === "unlinked" ? "未接入" : money(liab.balance_minor)}
          </dd>
          <dt className="text-muted-foreground">实际年化</dt>
          <dd className="num text-right">{liab.apr == null ? (liab.type === "credit_card" ? "免息" : "—") : percent(liab.apr, 2)}</dd>
          <dt className="text-muted-foreground">未出账状态</dt>
          <dd className="text-right">{liab.unbilled_known ? "已含未出账" : "不含未出账"}</dd>
          {liab.note && (
            <>
              <dt className="text-muted-foreground">说明</dt>
              <dd className="text-right text-xs text-muted-foreground">{liab.note}</dd>
            </>
          )}
        </dl>
      ),
      evidence: <p className="text-xs text-muted-foreground">BalanceSheet.Snapshot.liabilities · liability_id={liab.liability_id}</p>,
    });

  return (
    <div className="grid gap-4" data-testid="balance-page">
      <KpiStrip columns={4} data-testid="balance-kpi-strip">
        <KpiCell
          className="border-b sm:border-r xl:border-b-0"
          label="净值"
          icon={<Landmark className="size-4" strokeWidth={1.75} aria-hidden />}
          value={money(now.net_worth_minor, "CNY", { whole: true })}
          badge={<DeltaBadge state={ch.delta_minor >= 0 ? "up" : "down"} ratio={ch.delta_minor / first.nw_minor} upIsGood />}
          conclusion={`近 12 个月：结余 ${money(ch.savings_minor, "CNY", { whole: true, sign: true })} · 市值 ${money(ch.market_minor, "CNY", { whole: true, sign: true })}`}
          footnote={`折旧 ${money(-ch.depreciation_minor, "CNY", { whole: true })} · 资产 − 负债，自用资产计入净值`}
        />
        <KpiCell
          className="border-b xl:border-r xl:border-b-0"
          label="资产"
          icon={<Wallet className="size-4" strokeWidth={1.75} aria-hidden />}
          value={money(now.assets_minor, "CNY", { whole: true })}
          badge={
            staleAssets.length > 0 ? (
              <Badge variant="outline" className="border-warning/50 text-warning">
                {staleAssets.length} 项估值过期
              </Badge>
            ) : undefined
          }
          conclusion={`其中可随时动用 ${money(now.liquid_minor, "CNY", { whole: true })}`}
          footnote={
            staleAssets.length > 0
              ? `${staleAssets.map((x) => `${x.name}过期 ${x.stale_days} 天`).join("、")}，按最后一次估值算`
              : "每项都标估值来源与时间"
          }
        />
        <KpiCell
          className="border-b sm:border-r sm:border-b-0"
          label="负债"
          icon={<Building2 className="size-4" strokeWidth={1.75} aria-hidden />}
          value={money(now.liabilities_minor, "CNY", { whole: true })}
          badge={unlinked.length ? <StatusBadge status="anomaly" reason={null} /> : undefined}
          conclusion={unlinked.length ? `${unlinked.map((l) => l.name).join("、")}未接入：不知道 ≠ 0` : "全部已接入"}
          footnote={`短期负债 ${money(now.short_term_minor, "CNY", { whole: true })} · 月供 ${money(now.debt_service_minor)}`}
        />
        <KpiCell
          label="四项健康指标"
          icon={<HeartPulse className="size-4" strokeWidth={1.75} aria-hidden />}
          value={now.worst === "green" ? "全绿" : now.worst === "yellow" ? "有黄" : "有红"}
          conclusion={`买车后 ${s.health[1]?.metrics.worst === "yellow" ? "进黄区" : "仍健康"} · 买房后 ${s.health[2]?.metrics.worst === "yellow" ? "进黄区" : "仍健康"}`}
          footnote="按当前优先级推演，不含收益与市值变动"
        />
      </KpiStrip>
      <div className="grid gap-4 xl:grid-cols-3">
        <Section
          className="xl:col-span-2"
          title="净值曲线"
          icon={ChartLine}
          description="资产按类别叠在 0 上方，负债画在下方；空心点 = 那个月末有估值缺项（悬停看是哪一项）"
          action={
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                const point = s.net_worth_series.at(-1);
                const prev = s.net_worth_series.at(-2);
                setDrill({
                  title: `净值快照 · ${point?.d ?? "未知月份"}`,
                  subtitle: "资产负债快照与环比归因",
                  body: point ? (
                    <dl className="grid grid-cols-[auto_1fr] gap-2 text-sm">
                      <dt>净值</dt>
                      <dd className="num text-right">{money(point.nw_minor)}</dd>
                      <dt>资产</dt>
                      <dd className="num text-right">{money(point.assets_minor)}</dd>
                      <dt>负债</dt>
                      <dd className="num text-right">{money(point.liabilities_minor)}</dd>
                      <dt>环比</dt>
                      <dd className="num text-right">{prev ? money(point.nw_minor - prev.nw_minor, "CNY", { sign: true }) : "无数据"}</dd>
                    </dl>
                  ) : (
                    <p className="text-sm text-muted-foreground">无数据</p>
                  ),
                  evidence: (
                    <p className="text-xs text-muted-foreground">
                      BalanceSheet.Snapshot · {point?.flags?.length ? point.flags.join("、") : "来源快照"}
                    </p>
                  ),
                });
              }}
            >
              看快照
            </Button>
          }
        >
          <NetWorthChart points={s.net_worth_series} />
        </Section>
        <Section
          title="资产构成 · 现在 vs 12 个月前"
          icon={ChartNoAxesCombined}
          description="粗条现在、细条 12 个月前；右侧是变化额与占比变化（自用资产按摊销余额，不是二手价）"
          action={
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                const asset = s.assets[0];
                if (asset) openAssetDetail(asset);
              }}
            >
              看估值
            </Button>
          }
        >
          <AllocationCompare series={s.net_worth_series} />
        </Section>
      </div>
      <Section
        title="健康指标 · 现在 / 买车后 / 买房后"
        icon={HeartPulse}
        description="阈值是教材参考值与监管上限的组合，不是为你定制的最优解；推演按当前优先级，不含收益与市值变动"
        contentClassName="grid gap-x-8 gap-y-6 md:grid-cols-2"
      >
          <HealthGauge title="负债率" formula="负债 ÷ 资产" format={(v) => percent(v, 1)} green={0.5} red={0.7} max={1} points={gauge("debt_ratio")} />
          <HealthGauge title="月供收入比" formula="每月要还 ÷ 税后到手" format={(v) => percent(v, 1)} green={0.3} red={0.5} max={0.8} points={gauge("dti")} />
          <HealthGauge title="应急金" formula="未划拨现金 ÷ (月支出 + 月供)" format={(v) => `${v.toFixed(1)} 个月`} green={6} red={3} higherIsBetter max={12} points={gauge("emergency_months")} />
          <HealthGauge title="流动性比例" formula="未划拨现金 ÷ 短期负债" format={(v) => `${v.toFixed(1)} 倍`} green={2} red={1} higherIsBetter max={10} points={gauge("liquidity_ratio")} />
      </Section>
      <ChartDetailSheet open={drill != null} onClose={() => setDrill(null)} title={drill?.title ?? ""} subtitle={drill?.subtitle} evidence={drill?.evidence}>{drill?.body ?? <p className="text-sm text-muted-foreground">无数据</p>}</ChartDetailSheet>
      <div className="grid gap-4 xl:grid-cols-2">
        <Section title={`资产 · ${s.assets.length} 项`} icon={Wallet} description="每一项都带估值来源与时间；过期的标出来，不悄悄当最新 · 点按或回车看估值明细">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-xs text-muted-foreground">名称</TableHead>
                  <TableHead className="text-xs text-muted-foreground">类别</TableHead>
                  <TableHead className="text-xs text-muted-foreground">估值来源</TableHead>
                  <TableHead className="text-right text-xs text-muted-foreground">估值</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {s.assets.map((a) => (
                  <TableRow
                    key={a.asset_id}
                    tabIndex={0}
                    onClick={() => openAssetDetail(a)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openAssetDetail(a);
                      }
                    }}
                    className="h-11 cursor-pointer transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
                  >
                    <TableCell className="max-w-44 font-medium whitespace-normal">{a.name}<div className="text-xs font-normal text-muted-foreground">{a.liquidity}</div></TableCell>
                    <TableCell className="text-muted-foreground">{CLASS_LABEL[a.asset_class] ?? a.asset_class}</TableCell>
                    <TableCell className="text-xs whitespace-normal text-muted-foreground">
                      {SOURCE_LABEL[a.valuation_source] ?? a.valuation_source}
                      {a.valuation_at && <span className="num"> · {a.valuation_at.slice(5)}</span>}
                      {a.valuation_status === "stale" && (
                        <Badge variant="outline" className="mt-1 flex w-fit border-warning/50 text-warning">
                          <TriangleAlert className="size-3" strokeWidth={1.75} aria-hidden />过期 {a.stale_days} 天
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-right"><MoneyCell minor={a.market_value_minor} whole /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
        </Section>
        <Section title={`负债 · ${s.liabilities.length} 项`} icon={Building2} description="信用卡标是否含未出账；没接入的写「未接入」，不当 0 · 点按或回车看详情">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-xs text-muted-foreground">名称</TableHead>
                  <TableHead className="text-xs text-muted-foreground">类型</TableHead>
                  <TableHead className="text-right text-xs text-muted-foreground">实际年化</TableHead>
                  <TableHead className="text-right text-xs text-muted-foreground">余额</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {s.liabilities.map((l) => (
                  <TableRow
                    key={l.liability_id}
                    tabIndex={0}
                    onClick={() => openLiabilityDetail(l)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openLiabilityDetail(l);
                      }
                    }}
                    className="h-11 cursor-pointer transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
                  >
                    <TableCell className="max-w-48 font-medium whitespace-normal">{l.name}<div className="text-xs font-normal text-muted-foreground">{l.note}</div></TableCell>
                    <TableCell className="text-muted-foreground">{LIAB_LABEL[l.type] ?? l.type}</TableCell>
                    <TableCell className="num text-right text-muted-foreground">{l.apr == null ? (l.type === "credit_card" ? "免息" : "—") : percent(l.apr, 2)}</TableCell>
                    <TableCell className="text-right">
                      {l.link_status === "unlinked" ? (
                        <span className="inline-flex items-center gap-1 text-xs text-warning"><Plug className="size-3.5" strokeWidth={1.75} aria-hidden />未接入</span>
                      ) : (
                        <span className="flex flex-col items-end">
                          <MoneyCell minor={l.balance_minor} />
                          {!l.unbilled_known && <span className="text-xs text-warning">不含未出账</span>}
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
        </Section>
      </div>
    </div>
  );
}
