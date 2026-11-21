import { Building2, ChartLine, HeartPulse, Landmark, Plug, Wallet } from "lucide-react";
import { BalanceSheet, type HealthMetrics, type Indicator } from "@/lib/api";
import { useApi } from "@/lib/use-api";
import { money, percent } from "@/lib/format";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { KpiCard } from "@/components/yunshu/KpiCard";
import { DeltaBadge } from "@/components/yunshu/DeltaBadge";
import { HealthGauge, type Tier } from "@/components/yunshu/HealthGauge";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { StatusBadge } from "@/components/yunshu/StatusBadge";
import { EmptyState } from "@/components/yunshu/EmptyState";
import { NetWorthChart } from "@/components/yunshu/charts/NetWorthChart";

const CLASS_LABEL: Record<string, string> = { cash: "现金类", fixed_income: "固收", equity: "权益", mixed: "混合", locked: "锁定", self_use: "自用" };
const SOURCE_LABEL: Record<string, string> = { statement: "对账单", nav: "基金净值", amortized: "摊销余额（不是二手价）", market: "行情", self_estimate: "自估", broker_quote: "中介报价", appraisal: "评估报告" };
const LIAB_LABEL: Record<string, string> = { credit_card: "信用卡", bnpl: "先买后付", consumer_loan: "消费贷", mortgage: "房贷", auto_loan: "车贷", other: "其他" };

const pick = (m: HealthMetrics, k: "debt_ratio" | "dti" | "emergency_months" | "liquidity_ratio"): Indicator => m[k];

export default function AssetsLiabilitiesPage() {
  const sheet = useApi(() => BalanceSheet.snapshot(), []);
  if (sheet.loading && !sheet.data) return <div className="grid gap-4"><Skeleton className="h-36" /><Skeleton className="h-80" /></div>;
  if (sheet.error || !sheet.data) return <EmptyState variant="unavailable" onAction={sheet.reload} />;
  const s = sheet.data;
  const now = s.health[0]!.metrics;
  const first = s.net_worth_series[0]!;
  const unlinked = s.liabilities.filter((l) => l.link_status === "unlinked");
  const ch = s.net_worth_change;
  const gauge = (key: "debt_ratio" | "dti" | "emergency_months" | "liquidity_ratio") =>
    s.health.map((h) => ({ label: h.label, date: h.key === "now" ? undefined : h.d, value: pick(h.metrics, key).value, tier: pick(h.metrics, key).tier as Tier }));
  return (
    <div className="grid gap-4">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="净值"
          icon={<Landmark className="size-4" strokeWidth={1.5} />}
          value={money(now.net_worth_minor, "CNY", { whole: true })}
          badge={<DeltaBadge state={ch.delta_minor >= 0 ? "up" : "down"} ratio={ch.delta_minor / first.nw_minor} upIsGood />}
          conclusion={`近 12 个月：结余 ${money(ch.savings_minor, "CNY", { whole: true, sign: true })} · 市值 ${money(ch.market_minor, "CNY", { whole: true, sign: true })}`}
          footnote={`折旧 ${money(-ch.depreciation_minor, "CNY", { whole: true })} · 资产 − 负债，自用资产计入净值`}
        />
        <KpiCard label="资产" icon={<Wallet className="size-4" strokeWidth={1.5} />} value={money(now.assets_minor, "CNY", { whole: true })} conclusion={`其中可随时动用 ${money(now.liquid_minor, "CNY", { whole: true })}`} footnote="每项都标估值来源与时间" />
        <KpiCard
          label="负债"
          icon={<Building2 className="size-4" strokeWidth={1.5} />}
          value={money(now.liabilities_minor, "CNY", { whole: true })}
          badge={unlinked.length ? <StatusBadge status="anomaly" reason={null} /> : undefined}
          conclusion={unlinked.length ? `${unlinked.map((l) => l.name).join("、")}未接入：不知道 ≠ 0` : "全部已接入"}
          footnote={`短期负债 ${money(now.short_term_minor, "CNY", { whole: true })} · 月供 ${money(now.debt_service_minor)}`}
        />
        <KpiCard
          label="四项健康指标"
          icon={<HeartPulse className="size-4" strokeWidth={1.5} />}
          value={now.worst === "green" ? "全绿" : now.worst === "yellow" ? "有黄" : "有红"}
          conclusion={`买车后 ${s.health[1]?.metrics.worst === "yellow" ? "进黄区" : "仍健康"} · 买房后 ${s.health[2]?.metrics.worst === "yellow" ? "进黄区" : "仍健康"}`}
          footnote={s.data_note}
        />
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base font-medium"><ChartLine className="size-4" strokeWidth={1.5} />净值曲线</CardTitle>
          <CardDescription>资产按类别叠在 0 上方，负债画在下方；空心点 = 那个月末有估值缺项（悬停看是哪一项）</CardDescription>
        </CardHeader>
        <CardContent>
          <NetWorthChart points={s.net_worth_series} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base font-medium"><HeartPulse className="size-4" strokeWidth={1.5} />健康指标 · 现在 / 买车后 / 买房后</CardTitle>
          <CardDescription>阈值是教材参考值与监管上限的组合，不是为你定制的最优解；推演按当前优先级，不含收益与市值变动</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-6 md:grid-cols-2">
          <HealthGauge title="负债率" formula="负债 ÷ 资产" format={(v) => percent(v, 1)} green={0.5} red={0.7} max={1} points={gauge("debt_ratio")} />
          <HealthGauge title="月供收入比" formula="每月要还 ÷ 税后到手" format={(v) => percent(v, 1)} green={0.3} red={0.5} max={0.8} points={gauge("dti")} />
          <HealthGauge title="应急金" formula="未划拨现金 ÷ (月支出 + 月供)" format={(v) => `${v.toFixed(1)} 个月`} green={6} red={3} higherIsBetter max={12} points={gauge("emergency_months")} />
          <HealthGauge title="流动性比例" formula="未划拨现金 ÷ 短期负债" format={(v) => `${v.toFixed(1)} 倍`} green={2} red={1} higherIsBetter max={10} points={gauge("liquidity_ratio")} />
        </CardContent>
      </Card>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base font-medium">资产 · {s.assets.length} 项</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>名称</TableHead>
                  <TableHead>类别</TableHead>
                  <TableHead>估值来源</TableHead>
                  <TableHead className="text-right">估值</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {s.assets.map((a) => (
                  <TableRow key={a.asset_id} className="h-11">
                    <TableCell className="font-medium">{a.name}<div className="text-[11px] font-normal text-muted-foreground">{a.liquidity}</div></TableCell>
                    <TableCell className="text-muted-foreground">{CLASS_LABEL[a.asset_class] ?? a.asset_class}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {SOURCE_LABEL[a.valuation_source] ?? a.valuation_source}
                      {a.valuation_at && <span className="num"> · {a.valuation_at.slice(5)}</span>}
                      {a.valuation_status === "stale" && <Badge variant="outline" className="ml-1.5 border-warning/50 text-warning">过期 {a.stale_days} 天</Badge>}
                    </TableCell>
                    <TableCell className="text-right"><MoneyCell minor={a.market_value_minor} whole /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base font-medium">负债 · {s.liabilities.length} 项</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>名称</TableHead>
                  <TableHead>类型</TableHead>
                  <TableHead>实际年化</TableHead>
                  <TableHead className="text-right">余额</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {s.liabilities.map((l) => (
                  <TableRow key={l.liability_id} className="h-11">
                    <TableCell className="font-medium">{l.name}<div className="text-[11px] font-normal text-muted-foreground">{l.note}</div></TableCell>
                    <TableCell className="text-muted-foreground">{LIAB_LABEL[l.type] ?? l.type}</TableCell>
                    <TableCell className="num text-muted-foreground">{l.apr == null ? (l.type === "credit_card" ? "免息" : "—") : percent(l.apr, 2)}</TableCell>
                    <TableCell className="text-right">
                      {l.link_status === "unlinked" ? (
                        <span className="inline-flex items-center gap-1 text-xs text-warning"><Plug className="size-3.5" strokeWidth={1.5} />未接入</span>
                      ) : (
                        <span className="flex flex-col items-end">
                          <MoneyCell minor={l.balance_minor} />
                          {!l.unbilled_known && <span className="text-[11px] text-warning">不含未出账</span>}
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
