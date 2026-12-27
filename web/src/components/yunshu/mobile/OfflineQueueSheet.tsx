import { useCallback, useEffect, useState } from "react";
import { Copy, RefreshCw, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  discardItem,
  listItems,
  openItemPayload,
  retryItemWithNewKey,
  retryNow,
  useOfflineQueueSummary,
  type QueueItemView,
  type QueueState,
  type QueueSummary,
} from "@/lib/offline-queue";
import { cn } from "@/lib/utils";

/**
 * 离线队列处理面板（§4.2.5 优先级 2 的「查看」落点）。
 *
 * 每一行只显示状态、方向/分类、时间与错误码：**不显示金额与商户**。
 * 「编辑后重试」换新幂等键并在新记录落库成功后删除旧记录；「丢弃」需要二次确认。
 */

const STATE_LABEL: Record<QueueState, string> = {
  queued: "等待回传",
  sending: "正在回传",
  retry_wait: "等待重试",
  blocked_auth: "需要重新连接",
  conflict: "需要处理",
  rejected: "已被拒绝",
  done: "已回传",
};

const DIRECTION_LABEL: Record<string, string> = {
  expense: "支出",
  income: "收入",
  refund: "退款",
};

/** 状态中文名，避免把内部枚举直接抛给用户。 */
export function queueStateLabel(state: QueueState): string {
  return STATE_LABEL[state] ?? state;
}

/** 不可用原因提示（§4.2.1）。 */
export function unavailableNotice(summary: QueueSummary): string | null {
  if (summary.available) return null;
  switch (summary.reasonUnavailable) {
    case "insecure_context":
      return "当前连接不是 HTTPS，离线暂存不可用。请按同步中心的说明改用 HTTPS 或 Tailscale 地址后重试。";
    case "no_indexeddb":
      return "当前浏览器禁用了本地存储（例如隐私模式），离线暂存不可用。";
    case "native_runtime":
      return "原生应用已本机离线优先，不需要离线暂存队列。";
    default:
      return "离线暂存当前不可用，请联网后直接提交。";
  }
}

/**
 * 「复制详情」的文本：只包含可公开的调度元数据。
 * 金额与商户始终留在密文里，永不出现在这里。
 */
export function formatItemDetails(item: QueueItemView): string {
  const lines = [
    `id: ${item.id}`,
    `method: ${item.method}`,
    `state: ${item.state}`,
    `direction: ${item.hint.direction}`,
    `attempts: ${item.attempts}`,
    `captured_at: ${item.captured_at}`,
  ];
  if (item.hint.category_id) lines.push(`category_id: ${item.hint.category_id}`);
  if (item.hint.account_id) lines.push(`account_id: ${item.hint.account_id}`);
  if (item.last_error_code) lines.push(`error: ${item.last_error_code}`);
  if (item.result_entry_id) lines.push(`entry_id: ${item.result_entry_id}`);
  return lines.join("\n");
}

function formatTime(epochMs: number): string {
  const date = new Date(epochMs);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export interface OfflineQueueSheetViewProps {
  summary: QueueSummary;
  items: QueueItemView[];
  /** 待二次确认丢弃的记录 id。 */
  pendingDiscardId?: string | null;
  notice?: string | null;
  onRetryNow?: () => void;
  onEditAndRetry?: (item: QueueItemView) => void;
  onRequestDiscard?: (item: QueueItemView) => void;
  onConfirmDiscard?: (item: QueueItemView) => void;
  onCancelDiscard?: () => void;
  onCopyDetails?: (item: QueueItemView) => void;
}

/** 纯展示层。 */
export function OfflineQueueSheetView({
  summary,
  items,
  pendingDiscardId = null,
  notice = null,
  onRetryNow,
  onEditAndRetry,
  onRequestDiscard,
  onConfirmDiscard,
  onCancelDiscard,
  onCopyDetails,
}: OfflineQueueSheetViewProps) {
  const blockedNotice = unavailableNotice(summary);

  return (
    <div data-testid="offline-queue-sheet" className="flex min-h-0 flex-1 flex-col gap-3 px-1 pb-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>共 {summary.total} 条</span>
        <span aria-hidden="true">·</span>
        <span>等待回传 {summary.queued}</span>
        <span aria-hidden="true">·</span>
        <span>需要处理 {summary.needsAttention + summary.blockedAuth}</span>
        {summary.retryWait > 0 ? (
          <>
            <span aria-hidden="true">·</span>
            <span>等待重试 {summary.retryWait}</span>
          </>
        ) : null}
        {onRetryNow && (summary.queued > 0 || summary.retryWait > 0) ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="ml-auto h-7 rounded-full px-2.5 text-[11px]"
            data-testid="offline-queue-sheet-retry"
            onClick={onRetryNow}
          >
            <RefreshCw className="size-3" aria-hidden="true" />
            立即重试
          </Button>
        ) : null}
      </div>

      {blockedNotice ? (
        <p
          data-testid="offline-queue-sheet-unavailable"
          className="rounded-xl border border-border bg-muted px-3 py-2 text-xs leading-relaxed text-muted-foreground"
        >
          {blockedNotice}
        </p>
      ) : null}

      {notice ? (
        <p
          role="status"
          aria-live="polite"
          data-testid="offline-queue-sheet-notice"
          className="rounded-xl border border-border bg-muted px-3 py-2 text-xs text-muted-foreground"
        >
          {notice}
        </p>
      ) : null}

      {items.length === 0 && !blockedNotice ? (
        <p
          data-testid="offline-queue-sheet-empty"
          className="rounded-xl border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground"
        >
          没有待回传的离线记录。
        </p>
      ) : (
        <ul className="flex min-h-0 flex-col gap-2 overflow-y-auto">
          {items.map((item) => {
            const confirming = pendingDiscardId === item.id;
            return (
              <li
                key={item.id}
                data-testid="offline-queue-item"
                data-state={item.state}
                className="rounded-xl border border-border bg-card px-3 py-2.5"
              >
                <div className="flex items-center gap-2">
                  <Badge
                    variant="outline"
                    className={cn(
                      "h-5 shrink-0 rounded-full px-2 text-[11px]",
                      item.state === "blocked_auth" || item.state === "conflict" || item.state === "rejected"
                        ? "border-warning/45 bg-warning-bg text-warning"
                        : "text-muted-foreground",
                    )}
                  >
                    {queueStateLabel(item.state)}
                  </Badge>
                  <span className="text-xs font-medium text-foreground">
                    {DIRECTION_LABEL[item.hint.direction] ?? item.hint.direction}
                  </span>
                  <span className="ml-auto text-[11px] tabular-nums text-muted-foreground">
                    {formatTime(item.created_at)}
                  </span>
                </div>

                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                  <span className="font-mono">{item.id.slice(0, 12)}</span>
                  <span>尝试 {item.attempts} 次</span>
                  {item.last_error_code ? <span className="font-mono">{item.last_error_code}</span> : null}
                </div>

                {item.state === "done" ? (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="text-[11px] text-positive">
                      已安全入账{item.result_entry_id ? ` · ${item.result_entry_id.slice(0, 12)}` : ""}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 rounded-full px-2.5 text-[11px]"
                      data-testid="offline-queue-item-copy"
                      onClick={() => onCopyDetails?.(item)}
                    >
                      <Copy className="size-3" aria-hidden="true" />
                      复制详情
                    </Button>
                  </div>
                ) : confirming ? (
                  <div className="mt-2 flex items-center gap-2">
                    <span className="text-[11px] text-warning">丢弃后无法恢复，确认丢弃？</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 rounded-full px-2.5 text-[11px]"
                      data-testid="offline-queue-item-cancel-discard"
                      onClick={onCancelDiscard}
                    >
                      取消
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      className="h-7 rounded-full px-2.5 text-[11px]"
                      data-testid="offline-queue-item-confirm-discard"
                      onClick={() => onConfirmDiscard?.(item)}
                    >
                      确认丢弃
                    </Button>
                  </div>
                ) : (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 rounded-full px-2.5 text-[11px]"
                      data-testid="offline-queue-item-retry"
                      onClick={() => onEditAndRetry?.(item)}
                    >
                      <RefreshCw className="size-3" aria-hidden="true" />
                      编辑后重试
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 rounded-full px-2.5 text-[11px]"
                      data-testid="offline-queue-item-discard"
                      onClick={() => onRequestDiscard?.(item)}
                    >
                      <Trash2 className="size-3" aria-hidden="true" />
                      丢弃
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 rounded-full px-2.5 text-[11px]"
                      data-testid="offline-queue-item-copy"
                      onClick={() => onCopyDetails?.(item)}
                    >
                      <Copy className="size-3" aria-hidden="true" />
                      复制详情
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export interface OfflineQueueSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** 容器：自己拉取明细并接好三个动作。 */
export function OfflineQueueSheet({ open, onOpenChange }: OfflineQueueSheetProps) {
  const summary = useOfflineQueueSummary();
  const [items, setItems] = useState<QueueItemView[]>([]);
  const [pendingDiscardId, setPendingDiscardId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setItems(await listItems());
  }, []);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void listItems().then((rows) => {
      if (alive) setItems(rows);
    });
    return () => {
      alive = false;
    };
  }, [open, summary.total, summary.needsAttention, summary.blockedAuth]);

  const handleEditAndRetry = (item: QueueItemView) => {
    void (async () => {
      if (item.state === "done") return;
      const payload = await openItemPayload(item.id);
      if (payload && typeof window !== "undefined") {
        onOpenChange(false);
        const rawDir = payload.direction === "income" || payload.direction === "refund" ? payload.direction : "expense";
        window.dispatchEvent(
          new CustomEvent("yunshu:open-mobile-quick-entry", {
            detail: {
              direction: rawDir,
              amountMinor: typeof payload.amount_minor === "number" ? payload.amount_minor : undefined,
              currency: payload.currency,
              categoryId: payload.category_id ?? undefined,
              accountId: payload.account_id ?? undefined,
              merchant: payload.merchant_name ?? undefined,
              note: payload.note ?? undefined,
              date: payload.occurred_at ? payload.occurred_at.slice(0, 10) : undefined,
              confirmOnSave: item.method === "Ledger.CreateEntryConfirmed",
              replaceQueueItemId: item.id,
            },
          }),
        );
        return;
      }
      const next = await retryItemWithNewKey(item.id);
      setNotice(next ? "已换用新的幂等键重新排队，可稍后自动回传。" : "该记录已不存在。");
      await reload();
    })();
  };

  const handleConfirmDiscard = (item: QueueItemView) => {
    void (async () => {
      await discardItem(item.id);
      setPendingDiscardId(null);
      setNotice("已丢弃该离线记录。");
      await reload();
    })();
  };

  const handleCopyDetails = (item: QueueItemView) => {
    void (async () => {
      const text = formatItemDetails(item);
      try {
        await navigator.clipboard?.writeText(text);
        setNotice("已复制可公开的调度详情（不含金额与商户）。");
      } catch {
        setNotice("浏览器拒绝写入剪贴板，请手动复制。");
      }
    })();
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" className="max-h-[86svh] gap-2 px-3 pt-3">
        <SheetHeader className="px-1">
          <SheetTitle className="text-sm">离线记录</SheetTitle>
        </SheetHeader>
        <OfflineQueueSheetView
          summary={summary}
          items={items}
          pendingDiscardId={pendingDiscardId}
          notice={notice}
          onRetryNow={() => {
            void (async () => {
              await retryNow();
              await reload();
            })();
          }}
          onEditAndRetry={handleEditAndRetry}
          onRequestDiscard={(item) => setPendingDiscardId(item.id)}
          onConfirmDiscard={handleConfirmDiscard}
          onCancelDiscard={() => setPendingDiscardId(null)}
          onCopyDetails={handleCopyDetails}
        />
      </SheetContent>
    </Sheet>
  );
}
