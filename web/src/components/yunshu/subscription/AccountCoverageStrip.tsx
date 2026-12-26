import type { ReactNode } from "react";
import { RowPrint } from "@/components/yunshu/RowPrint";
import { CircleCheck, Landmark, TriangleAlert, CircleHelp } from "@/lib/ink-icons";
import { Clock3 } from "lucide-react";
import type { AccountCoverage, CoverageResult } from "@/lib/derive/subscription-deck";
import { formatCurrencyAmount } from "@/lib/fx";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";

function describe(row: AccountCoverage, masked: boolean) {
  if (row.state === "unknown_balance") return "暂无关联资产估值";
  if (row.state === "fx_missing") return "外币缺汇率，未比较";
  const short = row.shortfall_date && row.shortfall_minor != null;
  const comparison = short
    ? Number(row.shortfall_date!.slice(5, 7)) +
      "月" +
      Number(row.shortfall_date!.slice(8)) +
      "日前缺 " +
      (masked ? PRIVACY_MASK_TEXT : formatCurrencyAmount(row.shortfall_minor))
    : row.variable_count
      ? "仅比较已知金额"
      : "足够覆盖";
  return row.state === "stale"
    ? "余额估值过期" + (row.stale_days == null ? "" : " " + row.stale_days + " 天") + " · 按上次估值：" + comparison
    : comparison;
}
export function AccountCoverageStrip({
  coverage,
  status = "ready",
  unlinkedAction,
}: {
  coverage: CoverageResult;
  status?: "error" | "loading" | "ready";
  unlinkedAction?: ReactNode;
}) {
  const { masked } = usePrivacy();
  return (
    <div data-testid="subs-account-coverage" className="grid gap-1 text-xs" aria-label="扣款账户覆盖情况">
      {coverage.unlinkedCount > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p className="num text-warning" data-testid="subs-unlinked-accounts">{coverage.unlinkedCount} 项订阅未关联扣款账户</p>
          {unlinkedAction}
        </div>
      )}
      {status === "ready" ? (
        <>
          {coverage.rows.map((row) => {
            const Icon = {
              covered: row.variable_count ? CircleHelp : CircleCheck,
              short: TriangleAlert,
              stale: Clock3,
              unknown_balance: CircleHelp,
              fx_missing: CircleHelp,
            }[row.state];
            return (
              <div key={row.account_id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>{row.account_name}</span>
                <RowPrint merchant={row.account_name} icon={Landmark} />
                <span className="inline-flex items-center gap-1">
                  <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                  {describe(row, masked)}
                </span>
                {row.variable_count > 0 && <span>{row.variable_count} 笔金额不定</span>}
                {row.fx_dates.length > 0 && <span>汇率快照 {row.fx_dates.join("、")}</span>}
              </div>
            );
          })}
        </>
      ) : (
        <p>{status === "error" ? "暂时读不到账户余额" : "正在读取扣款账户…"}</p>
      )}
    </div>
  );
}
