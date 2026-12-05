import type { AccountSnapshot, AssetValuation, CurrencyExposureItem, FXRateSnapshot, Liability } from "@/mygo";

export interface WalletForeignValue {
  assetId: string;
  currency: string;
  originalMinor: number | null;
  converted: boolean;
  snapshotDate: string | null;
}

export interface WalletCard {
  account: AccountSnapshot;
  assets: AssetValuation[];
  balanceMinor: number | null;
  foreignValues: WalletForeignValue[];
  missingFx: boolean;
  missingValuation: boolean;
  staleDays: number | null;
  stale: boolean;
  statements: Liability[];
}

function byAccount<T extends { account_id?: string }>(rows: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    if (!row.account_id) continue;
    const group = groups.get(row.account_id);
    if (group) group.push(row);
    else groups.set(row.account_id, [row]);
  }
  return groups;
}

const businessDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Shanghai" });

function foreignSnapshotDate(asset: AssetValuation, snapshot?: FXRateSnapshot) {
  if (!snapshot || snapshot.base_currency !== asset.currency || snapshot.quote_currency !== "CNY" ||
      snapshot.rate_num !== asset.fx_rate_num || snapshot.rate_den !== asset.fx_rate_den) return null;
  const timestamp = Date.parse(snapshot.rate_timestamp);
  return Number.isFinite(timestamp) ? businessDay.format(timestamp) : null;
}

export function deriveWallet(
  accounts: readonly AccountSnapshot[], assets: readonly AssetValuation[], liabilities: readonly Liability[],
  exposures: readonly CurrencyExposureItem[] = [], snapshots: readonly FXRateSnapshot[] = [],
): WalletCard[] {
  const assetsByAccount = byAccount(assets);
  const statementsByAccount = byAccount(liabilities.filter((row) => row.type === "credit_card" && row.link_status !== "unlinked"));
  const exposureByCurrency = new Map(exposures.map((row) => [row.currency, row]));
  const snapshotById = new Map(snapshots.map((row) => [row.snapshot_id, row]));

  return accounts.filter((account) => account.status === "active").map((account) => {
    const linked = assetsByAccount.get(account.account_id) ?? [];
    const foreignValues: WalletForeignValue[] = [];
    let sum = 0n;
    let valued = 0;
    let missingFx = false;
    let missingValuation = false;
    let stale = false;
    let staleDays: number | null = null;
    for (const asset of linked) {
      if (asset.valuation_status === "stale") {
        stale = true;
        if (asset.stale_days != null && Number.isSafeInteger(asset.stale_days) && asset.stale_days >= 0) {
          staleDays = Math.max(staleDays ?? 0, asset.stale_days);
        }
      }
      const observed = asset.valuation_status === "observed" || asset.valuation_status === "stale";
      const currency = asset.currency || "CNY";
      let usable = observed && Number.isSafeInteger(asset.market_value_minor);
      if (currency !== "CNY") {
        const exposure = exposureByCurrency.get(currency);
        const hasRate = Number.isSafeInteger(asset.fx_rate_num) && (asset.fx_rate_num ?? 0) > 0 &&
          Number.isSafeInteger(asset.fx_rate_den) && (asset.fx_rate_den ?? 0) > 0;
        const fxUnavailable = exposure?.fx_missing || asset.valuation_status === "unavailable" || (observed && !hasRate);
        missingFx ||= Boolean(fxUnavailable);
        usable &&= hasRate && !fxUnavailable;
        const snapshot = snapshotById.get(exposure?.fx_snapshot_id ?? "");
        foreignValues.push({
          assetId: asset.asset_id,
          currency,
          originalMinor: Number.isSafeInteger(asset.original_value_minor) ? asset.original_value_minor! : null,
          converted: usable,
          snapshotDate: usable ? foreignSnapshotDate(asset, snapshot) : null,
        });
        if (fxUnavailable) continue;
      }
      if (usable) {
        sum += BigInt(asset.market_value_minor);
        valued++;
      } else {
        missingValuation = true;
      }
    }
    const total = Number(sum);
    return {
      account,
      assets: linked,
      balanceMinor: valued > 0 && Number.isSafeInteger(total) ? total : null,
      foreignValues,
      missingFx,
      missingValuation,
      stale,
      staleDays,
      statements: statementsByAccount.get(account.account_id) ?? [],
    };
  });
}
