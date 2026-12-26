import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, X } from "@/lib/ink-icons";
import { Ledger } from "@/mygo";
import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import {
  DIRECTION_OPTIONS,
  SYSTEM_CATEGORIES,
  parseYuanToMinor,
  todayInShanghai,
  type EntryDirection,
} from "@/components/yunshu/entry/entry-service";
import { SpatialAmountInput } from "@/components/yunshu/spatial";
import { useWorkspace } from "@/lib/go";
import { cn } from "@/lib/utils";

export interface MobileQuickEntryPrefill {
  direction?: EntryDirection;
  categoryId?: string;
  amountStr?: string;
  merchant?: string;
}

function makeIdempotencyKey(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 移动端单手快速记一笔底部抽屉：
 * - 经典大号金额输入 + 交易方向 + 高频分类网格
 * - 监听 `visualViewport` 确保提交按钮不被软键盘遮挡
 */
export function MobileQuickEntrySheet({
  open,
  onOpenChange,
  onClosed,
  prefill,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onClosed?: () => void;
  prefill?: MobileQuickEntryPrefill | null;
  /** 提供时由当前页面在原位刷新账目，避免重开整个工作区。 */
  onCreated?: (entryId: string) => void;
}) {
  const { info, refresh } = useWorkspace();
  const [direction, setDirection] = useState<EntryDirection>("expense");
  const [amountStr, setAmountStr] = useState("");
  const [merchant, setMerchant] = useState("");
  const [categoryId, setCategoryId] = useState<string>("cat_food");
  const [note, setNote] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [savedFeedback, setSavedFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSubmitError(null);
    setSavedFeedback(null);
    if (prefill) {
      if (prefill.direction) setDirection(prefill.direction);
      if (prefill.categoryId) setCategoryId(prefill.categoryId);
      if (prefill.amountStr) setAmountStr(prefill.amountStr);
      if (prefill.merchant) setMerchant(prefill.merchant);
    }
  }, [open, prefill]);

  const quickCategories = useMemo(() => SYSTEM_CATEGORIES.slice(0, 8), []);

  const resetForm = useCallback(() => {
    setAmountStr("");
    setMerchant("");
    setNote("");
    setSubmitError(null);
  }, []);

  const handleSubmit = useCallback(
    async (keepOpen: boolean) => {
      setSubmitError(null);
      setSavedFeedback(null);

      const parsed = parseYuanToMinor(amountStr);
      if (!parsed.ok) {
        setSubmitError(parsed.error);
        return;
      }
      setSubmitting(true);
      try {
        const ymd = info?.as_of?.slice(0, 10) || todayInShanghai();
        const res = await Ledger.createEntry({
          idempotency_key: makeIdempotencyKey("mke"),
          entrypoint: "ui",
          occurred_at: `${ymd}T12:00:00.000+08:00`,
          amount_minor: parsed.minor,
          currency: "CNY",
          direction,
          is_refund: direction === "refund",
          merchant_name: merchant.trim() || undefined,
          category_id: direction === "expense" ? categoryId : undefined,
          note: note.trim() || undefined,
          status: "pending",
          pending_reason: "missing_evidence",
        });
        if (onCreated) onCreated(res.entry_id);
        else void refresh();
        if (keepOpen) {
          resetForm();
          setSavedFeedback("已记录至待确认队列，可继续记下一笔");
        } else {
          onOpenChange(false);
        }
      } catch (err) {
        setSubmitError(err instanceof Error ? err.message : String(err));
      } finally {
        setSubmitting(false);
      }
    },
    [amountStr, direction, merchant, categoryId, note, info?.as_of, refresh, onCreated, onOpenChange, resetForm],
  );

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent
        data-testid="mobile-quick-entry-sheet"
        inert={!open}
        onCloseAutoFocus={() => {
          resetForm();
          onClosed?.();
        }}
        className="max-h-[min(92dvh,var(--vv-height,92dvh))]"
      >
        <DrawerHeader className="flex flex-row items-center justify-between gap-2 px-4 pt-3 pb-2 text-left">
          <div className="min-w-0 text-left">
            <DrawerTitle className="text-left text-base font-semibold">快速记一笔</DrawerTitle>
            <DrawerDescription className="text-left text-xs">
              保存后先待核对，确认后按交易日期入账。
            </DrawerDescription>
          </div>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            aria-label="关闭快速记一笔"
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </DrawerHeader>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          <div className="flex flex-col gap-3">
            {/* 方向切换 */}
            <div className="grid grid-cols-4 gap-1.5" role="radiogroup" aria-label="交易方向">
              {DIRECTION_OPTIONS.map((opt) => {
                const active = direction === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setDirection(opt.value)}
                    className={cn(
                      "min-h-9 rounded-lg border text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      active
                        ? "border-primary/60 bg-primary/10 text-foreground"
                        : "border-border bg-background text-muted-foreground",
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <SpatialAmountInput
              id="mqe-amount"
              label="金额"
              value={amountStr}
              onChange={setAmountStr}
              currency="CNY"
              data-testid="mqe-amount-input"
            />

            <div className="grid grid-cols-1 gap-2.5 min-[380px]:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor="mqe-merchant" className="text-xs font-medium text-muted-foreground">
                  商户 / 对方
                </label>
                <Input
                  id="mqe-merchant"
                  data-testid="mqe-merchant-input"
                  value={merchant}
                  onChange={(e) => setMerchant(e.target.value)}
                  placeholder="如 瑞幸、盒马"
                />
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor="mqe-note" className="text-xs font-medium text-muted-foreground">
                  备注（可选）
                </label>
                <Input
                  id="mqe-note"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="补充说明"
                />
              </div>
            </div>

            {direction === "expense" && (
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">常用分类</span>
                <div className="grid grid-cols-4 gap-1.5">
                  {quickCategories.map((cat) => {
                    const Icon = cat.icon;
                    const active = categoryId === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setCategoryId(cat.id)}
                        className={cn(
                          "flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl border px-1 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                          active
                            ? "border-primary/60 bg-primary/10 font-medium text-foreground"
                            : "border-border bg-background text-muted-foreground",
                        )}
                      >
                        <Icon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                        <span className="max-w-full truncate">{cat.name}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {submitError && (
            <p role="alert" className="mt-3 rounded-lg border border-negative/30 bg-negative-bg px-3 py-2 text-xs text-negative">
              {submitError}
            </p>
          )}
          {savedFeedback && (
            <p role="status" className="mt-3 flex items-center gap-1.5 rounded-lg border border-positive/30 bg-positive-bg px-3 py-2 text-xs text-positive">
              <Check className="size-3.5 shrink-0" aria-hidden="true" />
              {savedFeedback}
            </p>
          )}

          <div className="mt-4 grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              data-testid="mqe-save-continue"
              onClick={() => void handleSubmit(true)}
              className="min-h-11"
            >
              再记一笔
            </Button>
            <Button
              type="button"
              disabled={submitting}
              data-testid="mqe-submit"
              onClick={() => void handleSubmit(false)}
              className="min-h-11"
            >
              {submitting ? "保存中…" : "保存"}
            </Button>
          </div>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
