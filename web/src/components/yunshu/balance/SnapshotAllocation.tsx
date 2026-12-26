import { useState, type ReactNode } from "react";
import { addMonths, moneyLabel, percent } from "@/lib/format";
import { formatRate } from "@/lib/fx";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import type { AssetValuation, BalanceSheetScreen, NetWorthPoint } from "@/mygo";
import { ChevronDown } from "@/lib/ink-icons";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { applyNetWorthBasis, deriveCurrencyExposureFallback } from "./balance-service";
import { WalletAmount } from "./InteractiveCardWallet";

export function hasSnapshotHistory(series: readonly NetWorthPoint[]) {
  // 同日盘点只更新快照，不形成第二个可对比时点。
  return series.length > 1 && series[0]?.d !== series.at(-1)?.d;
}

// AllocationCompare 的图例固定为“12 个月前”，只传入真正相隔一年的两期快照。
export function annualPair(series: readonly NetWorthPoint[]) {
  const latest = series.at(-1);
  if (!latest || series.length < 2) return null;
  const month = addMonths(latest.d, -12).slice(0, 7);
  const previous = series.filter(point => point.d.slice(0, 7) === month).at(-1);
  return previous && previous.assets_minor > 0 ? [previous, latest] : null;
}

/** 首期没有历史趋势。默认净值已在页首显示，切换口径后才给出调整值。 */
export function SnapshotBasis({ point, action, note }: { point: NetWorthPoint; action?: ReactNode; note?: ReactNode }) {
  const [excluded, setExcluded] = useState<string[]>([]);
  const excludeSelfUse = excluded.includes("self");
  const excludeLocked = excluded.includes("locked");
  const [adjusted] = applyNetWorthBasis([point], { excludeSelfUse, excludeLocked });
  return (
    <section id="balance-trend" aria-labelledby="networth-basis-title" data-testid="networth-baseline"
      className="flex min-w-0 scroll-mt-28 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border-hairline py-2">
      <h2 id="networth-basis-title" className="text-sm font-semibold">净值口径</h2>
      <time className="num text-xs text-muted-foreground" dateTime={point.d}>{point.d}</time>
      {(point.self_use_minor > 0 || point.locked_minor > 0) && (
        <ToggleGroup type="multiple" rovingFocus={false} role="group" value={excluded} onValueChange={setExcluded} size="sm" variant="outline"
          aria-label="净值口径切换" className="flex-wrap max-sm:order-3 max-sm:w-full">
          {point.self_use_minor > 0 && (
            <ToggleGroupItem value="self" data-testid="networth-toggle-exclude-self-use">扣除自用资产</ToggleGroupItem>
          )}
          {point.locked_minor > 0 && (
            <ToggleGroupItem value="locked" data-testid="networth-toggle-exclude-locked">扣除锁定资产</ToggleGroupItem>
          )}
        </ToggleGroup>
      )}
      <output className="num text-xs text-muted-foreground empty:hidden max-sm:order-4" aria-live="polite">
        {excluded.length > 0 && adjusted
          ? <span className="text-sm font-medium text-foreground">调整后净值 <WalletAmount minor={adjusted.nw_minor} /></span>
          : note}
      </output>
      {action && <div className="ml-auto">{action}</div>}
    </section>
  );
}

const groups = [
  ["cash_minor", "现金类", "cash"], ["fixed_minor", "固收", "fixed_income"],
  ["equity_minor", "权益", "equity"], ["locked_minor", "锁定", "locked"], ["self_use_minor", "自用", "self_use"],
] as const;

type Snapshot = Pick<BalanceSheetScreen, "net_worth_series" | "currency_exposure" | "assets" | "liabilities">;

export type AllocationMode = "class" | "currency";

export function AllocationModeSwitch({ mode, onChange }: {
  mode: AllocationMode;
  onChange: (next: AllocationMode) => void;
}) {
  return (
    <ToggleGroup size="sm" variant="segmented" type="single" value={mode} aria-label="资产构成分析维度"
      onValueChange={next => { if (next === "class" || next === "currency") onChange(next); }}>
      <ToggleGroupItem value="class" data-testid="allocation-tab-class">按资产类别</ToggleGroupItem>
      <ToggleGroupItem value="currency" data-testid="allocation-tab-currency">按币种敞口</ToggleGroupItem>
    </ToggleGroup>
  );
}

export function SnapshotAllocation({ snapshot, mode: externalMode, onModeChange, onAsset, onCheckin }: {
  snapshot: Snapshot;
  /** 受控时可将切换器放在标题。提供 onModeChange 则在内容区显示切换器。 */
  mode?: AllocationMode;
  onModeChange?: (next: AllocationMode) => void;
  onAsset: (asset: AssetValuation) => void;
  onCheckin?: (id: string) => void;
}) {
  const { masked } = usePrivacy();
  const [localMode, setLocalMode] = useState<AllocationMode>("class");
  const mode = externalMode ?? localMode;
  const changeMode = externalMode == null ? setLocalMode : onModeChange;
  const point = snapshot.net_worth_series.at(-1);
  const exposure = snapshot.currency_exposure?.length ? snapshot.currency_exposure
    : deriveCurrencyExposureFallback(snapshot.assets, snapshot.liabilities);
  return (
    <div className="grid min-w-0 gap-3" data-testid="snapshot-allocation">
      {changeMode && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <AllocationModeSwitch mode={mode} onChange={changeMode} />
          {point && hasSnapshotHistory(snapshot.net_worth_series) && <span className="num text-xs text-muted-foreground">{point.d}</span>}
        </div>
      )}
      {mode === "class" ? point && point.assets_minor > 0 ? (
        <div className="divide-y divide-border-hairline">
          {groups.map(([key, label, kind]) => {
            const value = point[key];
            if (value <= 0) return null;
            const share = value / point.assets_minor;
            const assets = snapshot.assets.filter(asset => asset.asset_class === kind ||
              (kind === "equity" && asset.asset_class === "mixed"));
            return (
              <details key={key} className="group">
                <summary className="flex min-h-11 cursor-pointer items-center gap-3 rounded-sm text-sm focus-visible:ring-2 focus-visible:ring-ring">
                  <span className="flex w-16 items-center gap-1">{label}
                    <ChevronDown className="size-3 text-muted-foreground group-open:rotate-180" aria-hidden="true" />
                  </span>
                  <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
                    {!masked && <span className="block h-full rounded-full bg-[var(--ledger-green)]" style={{ width: share * 100 + "%" }} />}
                  </span>
                  <span className="num w-14 text-right text-xs text-muted-foreground">{masked ? PRIVACY_MASK_TEXT : percent(share, 1)}</span>
                  <span className="num min-w-20 text-right font-medium">{masked ? PRIVACY_MASK_TEXT : moneyLabel(value)}</span>
                </summary>
                {assets.map(asset => (
                  <div key={asset.asset_id} className="flex min-w-0 items-center gap-3 pl-2 text-xs">
                    <button type="button" onClick={() => onAsset(asset)}
                      className="flex min-h-10 min-w-0 flex-1 items-center justify-between gap-2 rounded-md px-2 text-left hover:bg-[var(--row-wash)] focus-visible:ring-2 focus-visible:ring-ring">
                      <span className="truncate">{asset.name}</span>
                      <WalletAmount minor={asset.valuation_status === "unavailable" ? null : asset.market_value_minor} />
                    </button>
                    {onCheckin && (
                      <button type="button" aria-haspopup="dialog" aria-label={"更新估值 · " + asset.name} onClick={() => onCheckin(asset.asset_id)}
                        className="min-h-10 shrink-0 rounded-sm px-1 text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                        更新估值
                      </button>
                    )}
                  </div>
                ))}
              </details>
            );
          })}
        </div>
      ) : <p className="text-xs text-muted-foreground">暂无资产构成估值快照</p> : (
        <div className="grid gap-3 text-xs">
          {!exposure.length && <p className="text-muted-foreground">暂无币种敞口</p>}
          {exposure.map(item => (
            <div key={item.currency} className="grid gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2 font-medium">
                <span>{item.currency} · 净敞口</span>
                {item.fx_missing ? <span className="text-warning">缺少汇率，待折算</span> : <WalletAmount minor={item.cny_net_minor} />}
              </div>
              <span className="text-muted-foreground">
                资产 <WalletAmount minor={item.original_assets_minor} currency={item.currency} />
                {" · "}负债 <WalletAmount minor={item.original_liabilities_minor} currency={item.currency} />
              </span>
              {item.currency !== "CNY" && item.fx_rate_num && item.fx_rate_den ? (
                <span className="num text-muted-foreground">
                  {formatRate(item.currency, "CNY", item.fx_rate_num, item.fx_rate_den)}
                  {item.fx_stale && <span className="text-warning"> · 汇率已过期</span>}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
