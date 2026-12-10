import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Keyboard, Sparkles, X } from "lucide-react";
import { Importer, Ledger, type QuickCaptureDraft } from "@/mygo";
import { Button } from "@/components/ui/button";
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer";
import { Input } from "@/components/ui/input";
import {
  DIRECTION_OPTIONS,
  SYSTEM_CATEGORIES,
  categoryNameById,
  directionLabel,
  parseYuanToMinor,
  todayInShanghai,
  type EntryDirection,
} from "@/components/yunshu/entry/entry-service";
import { SpatialAmountInput } from "@/components/yunshu/spatial";
import { money } from "@/lib/format";
import { useWorkspace } from "@/lib/go";
import { cn } from "@/lib/utils";

export interface MobileQuickEntryPrefill {
  mode?: "quick" | "keypad";
  direction?: EntryDirection;
  categoryId?: string;
  amountStr?: string;
  merchant?: string;
  text?: string;
}

const TOKEN_BADGE_CLASS: Record<string, string> = {
  date: "bg-info-bg text-info-text",
  amount: "bg-primary/12 text-primary font-semibold",
  direction: "bg-warning-bg text-warning",
  currency: "bg-muted text-foreground",
  merchant: "bg-positive-bg text-positive",
  category: "bg-primary/10 text-primary",
  note: "bg-muted text-muted-foreground",
};

const QUICK_EXAMPLES = [
  "瑞幸 18.5 咖啡",
  "昨天 打车 32",
  "午餐 45 餐饮",
] as const;

function makeIdempotencyKey(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, "")}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 移动端单手极速记账底部抽屉：
 * - 一句话快记（离线确定性 `Importer.parseQuickCapture`，零模型）
 * - 经典大号金额键盘 + 高频分类网格
 * - 监听 `visualViewport` 确保提交按钮不被软键盘遮挡
 */
export function MobileQuickEntrySheet({
  open,
  onOpenChange,
  prefill,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  prefill?: MobileQuickEntryPrefill | null;
  onCreated?: (entryId: string) => void;
}) {
  const { info, refresh } = useWorkspace();
  const [mode, setMode] = useState<"quick" | "keypad">("quick");
  const [text, setText] = useState("");
  const [draft, setDraft] = useState<QuickCaptureDraft | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);

  const [direction, setDirection] = useState<EntryDirection>("expense");
  const [amountStr, setAmountStr] = useState("");
  const [merchant, setMerchant] = useState("");
  const [categoryId, setCategoryId] = useState<string>("cat_food");
  const [note, setNote] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [savedFeedback, setSavedFeedback] = useState<string | null>(null);
  const parseSeqRef = useRef(0);

  useEffect(() => {
    if (!open) return;
    setSubmitError(null);
    setSavedFeedback(null);
    if (prefill) {
      if (prefill.mode) setMode(prefill.mode);
      else if (prefill.categoryId || prefill.amountStr) setMode("keypad");
      if (prefill.direction) setDirection(prefill.direction);
      if (prefill.categoryId) setCategoryId(prefill.categoryId);
      if (prefill.amountStr) setAmountStr(prefill.amountStr);
      if (prefill.merchant) setMerchant(prefill.merchant);
      if (prefill.text) setText(prefill.text);
    }
  }, [open, prefill]);

  // 实时确定性解析一句话快记（防抖 120ms）
  useEffect(() => {
    if (!open || mode !== "quick") return;
    const trimmed = text.trim();
    if (!trimmed) {
      setDraft(null);
      setParseError(null);
      return;
    }
    const seq = ++parseSeqRef.current;
    const asOf = info?.as_of || `${todayInShanghai()}T12:00:00+08:00`;
    const timer = window.setTimeout(() => {
      Importer.parseQuickCapture(trimmed, asOf)
        .then((res) => {
          if (seq === parseSeqRef.current) {
            setDraft(res);
            setParseError(null);
          }
        })
        .catch((err) => {
          if (seq === parseSeqRef.current) {
            setDraft(null);
            setParseError(err instanceof Error ? err.message : String(err));
          }
        });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [open, mode, text, info?.as_of]);

  const quickCategories = useMemo(() => SYSTEM_CATEGORIES.slice(0, 8), []);

  const resetForm = useCallback(() => {
    setText("");
    setDraft(null);
    setParseError(null);
    setAmountStr("");
    setMerchant("");
    setNote("");
    setSubmitError(null);
  }, []);

  const handleSubmit = useCallback(
    async (keepOpen: boolean) => {
      setSubmitError(null);
      setSavedFeedback(null);

      if (mode === "quick") {
        if (!draft || draft.amount_minor <= 0) {
          setSubmitError(parseError || "请输入包含金额的一句话，例如「瑞幸 18.5 咖啡」");
          return;
        }
        setSubmitting(true);
        try {
          const res = await Ledger.createEntry({
            idempotency_key: makeIdempotencyKey("mqc"),
            entrypoint: "ui",
            occurred_at: draft.occurred_at,
            amount_minor: draft.amount_minor,
            currency: draft.currency || "CNY",
            direction: draft.direction || "expense",
            is_refund: draft.direction === "refund",
            merchant_name: draft.merchant_name || undefined,
            category_id: draft.category_id || undefined,
            note: draft.note || undefined,
            status: "pending",
            pending_reason: "missing_evidence",
          });
          refresh();
          onCreated?.(res.entry_id);
          if (keepOpen) {
            resetForm();
            setSavedFeedback("已加入待确认队列，可继续记下一笔");
          } else {
            resetForm();
            onOpenChange(false);
          }
        } catch (err) {
          setSubmitError(err instanceof Error ? err.message : String(err));
        } finally {
          setSubmitting(false);
        }
        return;
      }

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
        refresh();
        onCreated?.(res.entry_id);
        if (keepOpen) {
          resetForm();
          setSavedFeedback("已记录至待确认队列，可继续记下一笔");
        } else {
          resetForm();
          onOpenChange(false);
        }
      } catch (err) {
        setSubmitError(err instanceof Error ? err.message : String(err));
      } finally {
        setSubmitting(false);
      }
    },
    [mode, draft, parseError, amountStr, direction, merchant, categoryId, note, info?.as_of, refresh, onCreated, onOpenChange, resetForm],
  );

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent
        data-testid="mobile-quick-entry-sheet"
        className="max-h-[min(92dvh,var(--vv-height,92dvh))]"
      >
        <DrawerHeader className="flex flex-row items-center justify-between gap-2 px-4 pt-3 pb-2 text-left">
          <div className="min-w-0">
            <DrawerTitle className="text-base font-semibold">极速记账</DrawerTitle>
            <DrawerDescription className="text-xs">
              记入本机 SQLite 待确认队列，离线同样即时落盘
            </DrawerDescription>
          </div>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            aria-label="关闭极速记账"
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </DrawerHeader>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          {/* 模式切换 */}
          <div
            role="tablist"
            aria-label="快记输入模式"
            className="mb-3 grid grid-cols-2 gap-1 rounded-xl bg-muted p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === "quick"}
              data-testid="mqe-mode-quick"
              onClick={() => {
                setMode("quick");
                setSubmitError(null);
              }}
              className={cn(
                "flex min-h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-colors",
                mode === "quick"
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground",
              )}
            >
              <Sparkles className="size-3.5" aria-hidden="true" />
              一句话快记
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "keypad"}
              data-testid="mqe-mode-keypad"
              onClick={() => {
                setMode("keypad");
                setSubmitError(null);
              }}
              className={cn(
                "flex min-h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-colors",
                mode === "keypad"
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground",
              )}
            >
              <Keyboard className="size-3.5" aria-hidden="true" />
              金额与分类
            </button>
          </div>

          {mode === "quick" ? (
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="mqe-quick-input" className="text-xs font-medium text-muted-foreground">
                  输入时间、商户与金额（确定性离线解析）
                </label>
                <Input
                  id="mqe-quick-input"
                  data-testid="mqe-quick-input"
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleSubmit(false);
                    }
                  }}
                  placeholder="例如：昨天 瑞幸 18.5 咖啡"
                />
              </div>

              <div className="flex flex-wrap gap-1.5">
                {QUICK_EXAMPLES.map((ex) => (
                  <button
                    key={ex}
                    type="button"
                    onClick={() => setText(ex)}
                    className="min-h-8 rounded-full border border-border bg-background px-2.5 text-xs text-muted-foreground active:bg-muted"
                  >
                    {ex}
                  </button>
                ))}
              </div>

              {draft && (
                <div
                  data-testid="mqe-parse-preview"
                  className="ys-spatial-well flex flex-col gap-2 rounded-xl p-3 text-xs"
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="font-medium text-foreground">
                      {draft.merchant_name || "未指定商户"} · {directionLabel(draft.direction)}
                    </span>
                    <span className="num text-base font-semibold text-foreground">
                      {money(draft.amount_minor, draft.currency || "CNY")}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="num rounded-md bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                      {draft.business_date}
                    </span>
                    <span className="rounded-md bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                      {categoryNameById(draft.category_id)}
                    </span>
                    {(draft.tokens ?? []).map((tk, idx) => (
                      <span
                        key={`${tk.kind}-${idx}`}
                        className={cn(
                          "rounded-md px-1.5 py-0.5 text-[11px]",
                          TOKEN_BADGE_CLASS[tk.kind] ?? "bg-muted text-muted-foreground",
                        )}
                      >
                        {tk.text}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {parseError && text.trim().length > 0 && (
                <p role="alert" className="rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning">
                  {parseError}
                </p>
              )}
            </div>
          ) : (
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
                        "min-h-9 rounded-lg border text-xs font-medium transition-colors",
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
                          onClick={() => setCategoryId(cat.id)}
                          className={cn(
                            "flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl border px-1 text-xs transition-colors",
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
          )}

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
              保存并再记一笔
            </Button>
            <Button
              type="button"
              disabled={submitting}
              data-testid="mqe-submit"
              onClick={() => void handleSubmit(false)}
              className="min-h-11"
            >
              {submitting ? "写入中…" : "确认记一笔"}
            </Button>
          </div>
        </div>
      </DrawerContent>
    </Drawer>
  );
}
