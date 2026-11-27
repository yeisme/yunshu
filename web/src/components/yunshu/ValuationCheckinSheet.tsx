import { useEffect, useMemo, useState } from "react";
import { Check, TriangleAlert } from "lucide-react";
import { BalanceSheet, type AssetValuation, type BalanceSheetScreen } from "@/mygo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import { recognizeBrand } from "@/lib/brands";
import { ICONS } from "@/lib/icons";
import { cn } from "@/lib/utils";

export interface ValuationCheckinSheetProps {
  open: boolean;
  onClose: () => void;
  assets: AssetValuation[];
  asOfDate: string;
  onUpdated: (screenOrAsset: BalanceSheetScreen | AssetValuation) => void;
}

export function ValuationCheckinSheet({
  open,
  onClose,
  assets,
  asOfDate,
  onUpdated,
}: ValuationCheckinSheetProps) {
  const sortedAssets = useMemo(
    () =>
      [...assets].sort((a, b) => {
        const aStale = a.valuation_status === "stale" ? 1 : 0;
        const bStale = b.valuation_status === "stale" ? 1 : 0;
        if (aStale !== bStale) return bStale - aStale;
        return (b.stale_days ?? 0) - (a.stale_days ?? 0);
      }),
    [assets],
  );

  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savedIds, setSavedIds] = useState<Record<string, boolean>>({});
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    const init: Record<string, string> = {};
    for (const a of assets) {
      init[a.asset_id] = (a.market_value_minor / 100).toFixed(2);
    }
    setDrafts(init);
    setSavedIds({});
    setError("");
  }, [open, assets]);

  const handleSaveOne = async (asset: AssetValuation) => {
    const raw = (drafts[asset.asset_id] ?? "").trim();
    const num = Number(raw);
    if (!raw || !Number.isFinite(num) || num < 0) {
      setError(`「${asset.name}」请输入不小于 0 的合法金额`);
      return;
    }
    setError("");
    setSavingId(asset.asset_id);
    try {
      const minor = Math.round(num * 100);
      const updated = await BalanceSheet.recordValuation(asset.asset_id, minor, asOfDate, "manual_checkin");
      setSavedIds((prev) => ({ ...prev, [asset.asset_id]: true }));
      onUpdated(updated);
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存估值失败");
    } finally {
      setSavingId(null);
    }
  };

  const handleSaveAll = async () => {
    setError("");
    setSavingId("__all__");
    try {
      for (const asset of sortedAssets) {
        const raw = (drafts[asset.asset_id] ?? "").trim();
        const num = Number(raw);
        if (!raw || !Number.isFinite(num) || num < 0) {
          setError(`「${asset.name}」请输入不小于 0 的合法金额`);
          setSavingId(null);
          return;
        }
        const minor = Math.round(num * 100);
        const unchanged = minor === asset.market_value_minor && asset.valuation_status !== "stale";
        if (unchanged) continue;
        const updated = await BalanceSheet.recordValuation(asset.asset_id, minor, asOfDate, "manual_checkin");
        setSavedIds((prev) => ({ ...prev, [asset.asset_id]: true }));
        onUpdated(updated);
      }
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "批量更新估值失败");
    } finally {
      setSavingId(null);
    }
  };

  const staleCount = assets.filter((a) => a.valuation_status === "stale").length;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent size="md" data-testid="valuation-checkin-dialog">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold">资产快速盘点与估值更新</DialogTitle>
          <DialogDescription className="text-xs">
            {staleCount > 0
              ? `共 ${staleCount} 项资产估值已过期，已优先置顶；确认或填入最新市值后将以「手工盘点」记录。`
              : "逐项核对最新市值，修改金额后按保存或一次性提交全部变更。"}
          </DialogDescription>
        </DialogHeader>

        {error && (
          <div className="rounded-lg border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative" role="alert">
            {error}
          </div>
        )}

        <div className="flex max-h-[55vh] flex-col divide-y overflow-y-auto pr-1">
          {sortedAssets.map((asset) => {
            const brandMatch = recognizeBrand(asset.name);
            const Icon =
              (asset.asset_class === "cash"
                ? ICONS.asset.cash
                : asset.asset_class === "equity"
                  ? ICONS.asset.equity
                  : asset.asset_class === "fixed"
                    ? ICONS.asset.fixed
                    : asset.asset_class === "locked"
                      ? ICONS.asset.locked
                      : ICONS.asset.selfUse);
            const isStale = asset.valuation_status === "stale";
            const isSaved = Boolean(savedIds[asset.asset_id]);

            return (
              <div
                key={asset.asset_id}
                data-testid={`checkin-row-${asset.asset_id}`}
                className={cn("flex flex-wrap items-center justify-between gap-3 py-3", isStale && "bg-warning-bg/20 px-2 rounded-md")}
              >
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                  {brandMatch.brand ? (
                    <BrandIcon merchant={asset.name} match={brandMatch} size="xs" decorative />
                  ) : (
                    <span className="grid size-5 shrink-0 place-items-center rounded bg-muted text-muted-foreground">
                      <Icon className="size-3" strokeWidth={1.75} aria-hidden="true" />
                    </span>
                  )}
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-medium text-foreground">{asset.name}</span>
                      {isStale && !isSaved && (
                        <Badge variant="outline" className="h-5 border-warning/50 px-1.5 text-[11px] text-warning">
                          <TriangleAlert className="mr-0.5 size-3" strokeWidth={1.75} aria-hidden="true" />
                          过期 {asset.stale_days} 天
                        </Badge>
                      )}
                      {isSaved && (
                        <Badge variant="outline" className="h-5 border-positive/40 bg-positive-bg px-1.5 text-[11px] text-positive">
                          <Check className="mr-0.5 size-3" strokeWidth={1.75} aria-hidden="true" />
                          已更新
                        </Badge>
                      )}
                    </div>
                    <p className="num text-xs text-muted-foreground">
                      原估值 <MoneyCell minor={asset.market_value_minor} whole /> · {asset.valuation_at ?? "未知日期"}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <div className="relative">
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      value={drafts[asset.asset_id] ?? ""}
                      onChange={(e) => setDrafts((prev) => ({ ...prev, [asset.asset_id]: e.target.value }))}
                      aria-label={`${asset.name} 最新估值（元）`}
                      className="num h-8 w-32 text-right text-xs"
                    />
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={savingId != null}
                    onClick={() => void handleSaveOne(asset)}
                  >
                    {savingId === asset.asset_id ? "保存中…" : "确认"}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            完成关闭
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={savingId != null || sortedAssets.length === 0}
            onClick={() => void handleSaveAll()}
            data-testid="valuation-checkin-save-all"
          >
            {savingId === "__all__" ? "正在更新…" : "确认过期项并保存全部"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
