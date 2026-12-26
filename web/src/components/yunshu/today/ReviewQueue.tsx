import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronRight, X } from "@/lib/ink-icons";
import { mmdd } from "@/lib/format";
import { formatCurrencyAmount } from "@/lib/fx";
import { PRIVACY_MASK_TEXT, usePrivacy } from "@/lib/privacy";
import { pendingSummary } from "@/lib/today-pace";
import { Button } from "@/components/ui/button";
import { useExitGhosts } from "@/components/yunshu/motion";
import type { ReviewPayload } from "@/mygo";

export interface PendingPreviewRow {
  entry_id: string;
  merchant_name?: string | null;
  category_name?: string | null;
  amount_minor: number;
  currency?: string;
  direction?: string;
  occurred_on?: string;
}

export interface ReviewActions {
  pendingRows?: PendingPreviewRow[];
  onReview: () => void;
  onInspectPending?: (entryId: string) => void;
  onConfirmPending?: (entryId: string) => Promise<void> | void;
  confirmingId?: string | null;
  receiptStatus?: (entryId: string) => string | undefined;
}

function moveInQueue(event: KeyboardEvent<HTMLUListElement>) {
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-review-item]"));
  const index = buttons.findIndex(button => button.closest("li")?.contains(event.target as Node));
  if (index < 0) return;
  const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
    : event.key === "ArrowDown" || event.key === "ArrowRight" ? index + 1
      : event.key === "ArrowUp" || event.key === "ArrowLeft" ? index - 1 : null;
  if (next == null) return;
  event.preventDefault();
  buttons[Math.min(buttons.length - 1, Math.max(0, next))]?.focus();
}

export function ReviewQueue({
  pending, pendingRows = [], asOfDate, onReview, onInspectPending, onConfirmPending, confirmingId, receiptStatus, onClose,
}: ReviewActions & { pending: ReviewPayload; asOfDate: string; onClose: () => void }) {
  const { masked } = usePrivacy();
  const containerRef = useRef<HTMLElement>(null);
  const [submitting, setSubmitting] = useState<string | null>(null);
  const focusAfterSubmit = useRef<{ id: string; index: number } | null>(null);
  const busy = confirmingId ?? submitting;
  const rows = pendingRows.slice(0, 7);
  const ghosts = useExitGhosts({
    containerRef,
    ids: rows.map(row => row.entry_id),
    stampFor: id => receiptStatus?.(id) === "confirmed" ? "已确认" : null,
  });
  const mixedDirection = pending.warnings?.includes("pending_mixed_directions");
  const mixedCurrency = pending.warnings?.includes("pending_mixed_currencies");
  const note = pendingSummary(pending, true, {
    currency: pending.groups?.[0]?.currency || pending.items[0]?.currency, hideAmounts: masked,
  }).note.replace("待核对", "待确认");

  useEffect(() => {
    const target = containerRef.current?.querySelector<HTMLButtonElement>("[data-review-item]");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  }, []);

  // 提交后原行会从队列移除。若用户已自行移开焦点，刷新不能抢回焦点。
  useLayoutEffect(() => {
    const previous = focusAfterSubmit.current;
    if (!previous || rows.some(row => row.entry_id === previous.id)) return;
    focusAfterSubmit.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const buttons = containerRef.current?.querySelectorAll<HTMLButtonElement>("[data-review-item]");
    if (buttons?.length) buttons[Math.min(previous.index, buttons.length - 1)]?.focus();
  }, [rows]);

  async function confirm(id: string, index: number, button: HTMLButtonElement) {
    if (busy || !onConfirmPending || receiptStatus?.(id) === "confirmed") return;
    focusAfterSubmit.current = { id, index };
    button.closest("li")?.querySelector<HTMLButtonElement>("[data-review-item]")?.focus({ preventScroll: true });
    setSubmitting(id);
    try {
      await onConfirmPending(id);
    } finally {
      setSubmitting(null);
    }
  }

  return (
    <section ref={containerRef} id="today-queue" data-testid="today-pending" aria-label="逐笔核对"
      className="relative col-span-full min-w-0 rounded-lg border border-border-hairline bg-card px-4 py-2"
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border-hairline pb-1.5">
        <p className="num text-xs text-muted-foreground">
          {mixedDirection || mixedCurrency
            ? <span data-testid="today-pending-mixed-note">
                {mixedDirection && mixedCurrency ? "含多种方向与币种" : mixedCurrency ? "含多种币种" : "含多种方向"}，不合并总额
              </span>
            : note}
        </p>
        <div className="ml-auto flex items-center gap-1">
          <Button type="button" variant="ghost" size="sm" onClick={onReview}>
            查看全部待确认账目<ChevronRight className="size-3.5" aria-hidden="true" />
          </Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="收起逐笔核对" onClick={onClose}>
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </header>
      <ul className="divide-y divide-border-hairline" onKeyDown={moveInQueue} data-testid="today-review-preview">
        {rows.map((row, index) => {
          const date = row.occurred_on?.slice(0, 10);
          const stamp = !date ? "日期待核" : asOfDate && date.slice(0, 4) !== asOfDate.slice(0, 4) ? date : mmdd(date);
          const name = row.merchant_name?.trim() || row.category_name || "未知商户";
          const minor = row.direction === "expense" ? -Math.abs(row.amount_minor) : row.amount_minor;
          const amount = masked ? PRIVACY_MASK_TEXT : formatCurrencyAmount(minor, row.currency, {
            sign: row.direction === "income" || row.direction === "refund",
          });
          const label = [stamp, name, amount].join(" · ");
          return (
            <li key={row.entry_id} data-ghost-key={row.entry_id} className="flex min-w-0 items-center gap-2 py-1 sm:gap-4">
              <button type="button" data-review-item={row.entry_id} aria-label={`查看 ${label}`}
                className="flex min-h-11 min-w-0 flex-1 items-center gap-1.5 rounded-md text-left text-sm hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring sm:gap-3 sm:px-2 max-sm:flex-wrap max-sm:text-xs"
                onClick={() => onInspectPending ? onInspectPending(row.entry_id) : onReview()}>
                <span className="num shrink-0 text-muted-foreground sm:w-24">{stamp}</span>
                <span aria-hidden="true" className="text-muted-foreground">·</span>
                <span className="min-w-12 flex-1 truncate font-medium">{name}</span>
                <span aria-hidden="true" className="text-muted-foreground max-sm:hidden">·</span>
                <span className="num shrink-0 text-right font-medium max-sm:ml-auto">{amount}</span>
              </button>
              {onConfirmPending && (
                <Button type="button" size="sm" variant="outline" className="shrink-0 max-sm:min-h-10"
                  aria-label={`确认入账 ${label}`} disabled={Boolean(busy) || receiptStatus?.(row.entry_id) === "confirmed"}
                  onClick={event => void confirm(row.entry_id, index, event.currentTarget)}>
                  <Check className="size-3.5 max-sm:hidden" aria-hidden="true" />
                  {busy === row.entry_id ? "入账中…" : "确认入账"}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {ghosts}
    </section>
  );
}
