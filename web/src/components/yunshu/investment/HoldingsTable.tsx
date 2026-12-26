import type { LucideIcon } from "lucide-react";
import { Coins, Landmark, PenLine, PieChart, ShieldCheck, TrendingUp } from "@/lib/ink-icons";
import { moneyLabel, percent } from "@/lib/format";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { cn } from "@/lib/utils";
import type { AssetValuation } from "@/mygo";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ASSET_CLASS_LABEL } from "@/components/yunshu/balance/balance-service";
import type { YunshuIconTone } from "@/components/yunshu/YunshuIcon";

export interface HoldingIconMeta {
  readonly kind: "deposit" | "fixed_income" | "equity" | "mixed" | "other";
  readonly icon: LucideIcon;
  readonly tone: YunshuIconTone;
}

const actionColumn = "pr-2 text-right max-md:hidden";
const DEPOSIT_NAME_RE = /定期|存款|存单|国债/i;

/** 在持仓名称旁区分存款、固收与权益。 */
export function resolveHoldingIconMeta(
  holding: Pick<AssetValuation, "asset_class" | "name">,
): HoldingIconMeta {
  if (DEPOSIT_NAME_RE.test(holding.name ?? "")) {
    return { kind: "deposit", icon: Landmark, tone: "info" };
  }
  switch (holding.asset_class) {
    case "fixed_income":
      return { kind: "fixed_income", icon: ShieldCheck, tone: "positive" };
    case "equity":
      return { kind: "equity", icon: TrendingUp, tone: "accent" };
    case "mixed":
      return { kind: "mixed", icon: PieChart, tone: "warning" };
    default:
      return { kind: "other", icon: Coins, tone: "neutral" };
  }
}

export function holdingValue(asset: AssetValuation): number | null {
  // 缺报价或缺汇率时，快照中的零占位不能当作真实市值。
  if (asset.valuation_status === "unavailable" || !Number.isSafeInteger(asset.market_value_minor)) return null;
  return asset.market_value_minor;
}

export function summarizeHoldings(holdings: readonly AssetValuation[]) {
  let value = 0;
  let cost = 0;
  let missingValues = 0;
  let missingCosts = 0;
  let staleCount = 0;
  const byClass = new Map<string, number>();
  for (const asset of holdings) {
    const minor = holdingValue(asset);
    if (minor == null) missingValues++;
    else {
      value += minor;
      byClass.set(asset.asset_class, (byClass.get(asset.asset_class) ?? 0) + minor);
    }
    if (asset.cost_minor == null) missingCosts++;
    else cost += asset.cost_minor;
    if (asset.valuation_status === "stale") staleCount++;
  }
  const totalValue = missingValues < holdings.length ? value : null;
  const totalCost = holdings.length > 0 && !missingCosts ? cost : null;
  const unrealized = !missingValues && totalValue != null && totalCost != null ? totalValue - totalCost : null;
  const costNote = missingCosts === 0 ? null
    : missingCosts < holdings.length ? missingCosts + " 项成本待补全"
    : holdings.some(asset => asset.original_cost_minor != null && asset.currency && asset.currency !== "CNY")
      ? "成本待补全或折算，暂不显示盈亏"
      : "成本未录入，暂不显示盈亏";
  const alloc = [...byClass.entries()]
    .map(([cls, minor]) => ({
      cls,
      label: ASSET_CLASS_LABEL[cls] ?? cls,
      minor,
      ratio: value > 0 ? minor / value : null,
    }))
    .sort((a, b) => b.minor - a.minor);
  return { totalValue, totalCost, missingValues, missingCosts, costNote, staleCount, unrealized, alloc };
}

export function HoldingsTable({ rows, totalValue, partial, onCheckin, onEnterCost }: {
  rows: readonly AssetValuation[];
  /** 组合市值始终来自所有持仓，不随明细筛选而变化。 */
  totalValue: number | null;
  partial: boolean;
  onCheckin: (asset: AssetValuation) => void;
  onEnterCost?: (asset: AssetValuation) => void;
}) {
  const { masked } = usePrivacy();
  const amount = (minor: number) => masked ? PRIVACY_MASK_TEXT : moneyLabel(minor);
  if (!rows.length) return <p className="py-4 text-sm text-muted-foreground">这一类暂无持仓</p>;
  return (
    <Table aria-label="持仓明细" data-testid="holdings-table" className="max-md:text-xs">
      <TableHeader>
        <TableRow className="text-xs">
          <TableHead scope="col" className="pl-0">持仓</TableHead>
          <TableHead scope="col" className="text-right">市值<span className="md:hidden"> / 占比</span></TableHead>
          <TableHead scope="col" className="text-right max-md:hidden">{partial ? "已估值占比" : "组合占比"}</TableHead>
          <TableHead scope="col" className="text-right max-md:pr-0">成本</TableHead>
          <TableHead scope="col" className={actionColumn}>操作</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(asset => {
          const { icon: Icon } = resolveHoldingIconMeta(asset);
          const value = holdingValue(asset);
          const cost = asset.cost_minor;
          const pnl = cost != null && value != null ? value - cost : null;
          const weight = value != null && totalValue != null && totalValue > 0 ? value / totalValue : null;
          const share = weight == null ? "—" : masked ? PRIVACY_MASK_TEXT : percent(weight, 1);
          const foreign = asset.currency && asset.currency !== "CNY";
          const classLabel = ASSET_CLASS_LABEL[asset.asset_class] ?? asset.asset_class;
          const date = asset.valuation_at?.slice(0, 10);
          const details = [
            classLabel, foreign && asset.currency, asset.liquidity, date,
          ].filter(Boolean).join(" · ");
          return (
            <TableRow key={asset.asset_id} data-holding-id={asset.asset_id}>
              <TableCell className="max-w-0 min-w-24 py-2 pl-0 md:w-[38%] md:py-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <Icon className="size-4 shrink-0 text-muted-foreground max-md:hidden" aria-hidden="true" />
                  <div className="relative min-w-0 max-md:flex max-md:min-h-11 max-md:flex-1 max-md:flex-col max-md:justify-center max-md:pr-5">
                    <div className="font-medium whitespace-normal break-words">{asset.name}</div>
                    <div className="mt-0.5 truncate text-xs text-muted-foreground" title={details}>
                      <span className="max-md:hidden">{details}</span>
                      <span className="md:hidden">{[classLabel, foreign ? asset.currency : date].filter(Boolean).join(" · ")}</span>
                    </div>
                    {asset.valuation_status === "stale" && <span className="text-xs text-warning">估值待更新</span>}
                    <button type="button" className="absolute inset-0 flex items-center justify-end rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:hidden"
                      aria-label={"更新" + asset.name + "净值"} onClick={() => onCheckin(asset)}>
                      <PenLine className="size-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </TableCell>
              <TableCell className="num text-right font-semibold">
                {value == null ? <span className="text-xs font-normal text-warning">{foreign ? "待折算" : "待估值"}</span> : amount(value)}
                <span className="mt-0.5 block text-xs font-normal text-muted-foreground md:hidden">{share}</span>
              </TableCell>
              <TableCell className="num text-right max-md:hidden">{share}</TableCell>
              <TableCell className="num text-right max-md:pr-0">
                {cost != null ? amount(cost) : asset.original_cost_minor != null ? (
                  <span className="text-xs text-muted-foreground">待折算</span>
                ) : onEnterCost ? (
                  <button type="button" aria-label={"录入成本 · " + asset.name} aria-haspopup="dialog"
                    data-testid="holding-enter-cost" onClick={() => onEnterCost(asset)}
                    className="min-h-8 cursor-pointer rounded-sm text-xs font-medium text-(--ledger-green) underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background max-md:min-h-11">
                    录入成本
                  </button>
                ) : <span className="text-xs text-muted-foreground">待录入</span>}
                {pnl != null && !masked && (
                  <span className={cn("mt-0.5 block text-xs", pnl > 0 ? "text-positive" : pnl < 0 ? "text-negative" : "text-muted-foreground")}>
                    浮盈亏 {pnl > 0 ? "+" : ""}{moneyLabel(pnl)}
                    {cost != null && cost > 0 && <span className="max-lg:hidden"> · {percent(pnl / cost, 1)}</span>}
                  </span>
                )}
              </TableCell>
              <TableCell className={actionColumn}>
                <button type="button" aria-label={"更新" + asset.name + "净值"} onClick={() => onCheckin(asset)}
                  className="min-h-8 cursor-pointer rounded-sm px-0 text-xs font-normal text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
                  更新净值
                </button>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
