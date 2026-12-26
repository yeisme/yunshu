import { useId } from "react";
import { CheckCircle2, ChevronDown, ChevronUp, ClockAlert } from "@/lib/ink-icons";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";

/** 只显示与当前笔数同口径的合计。混合币种或方向没有可相加的单一金额。 */
export function LedgerPendingSummary({
  count, amount, expanded, onToggle,
}: {
  count: number;
  amount: string | null;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { masked } = usePrivacy();
  const detailId = useId();
  if (!count) {
    return (
      <span data-testid="ledger-pending-pill" className="inline-flex min-h-8 items-center gap-1.5 text-xs text-muted-foreground">
        <CheckCircle2 className="size-3.5" aria-hidden="true" />
        暂无待确认账目
      </span>
    );
  }
  const Chevron = expanded ? ChevronUp : ChevronDown;
  return (
    <button
      type="button"
      data-testid="ledger-pending-pill"
      aria-label={`待确认 ${count} 笔，${expanded ? "收起核对队列" : "展开核对队列"}`}
      aria-describedby={detailId}
      aria-expanded={expanded}
      aria-controls={expanded ? "ledger-pending-section" : undefined}
      onClick={onToggle}
      className="num inline-flex min-h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-left text-sm font-medium transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-10"
    >
      <ClockAlert className="size-4 shrink-0 text-warning" aria-hidden="true" />
      <span>
        待确认 {count} 笔
        <span id={detailId} className="font-normal text-muted-foreground">
          {" · "}{amount ? `${masked ? PRIVACY_MASK_TEXT : amount} 未计入` : "含不同币种或方向，分别核对"}
        </span>
      </span>
      <Chevron className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
  );
}
