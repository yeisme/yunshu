import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { ArrowDownRight, ArrowUpRight, Clock, PlusCircle } from "lucide-react";
import { Ledger } from "@/mygo";
import { useWorkspace } from "@/lib/go";
import { isPreview } from "@/lib/mygo-preview";
import { money } from "@/lib/format";
import {
  invalidateRealVenturesCache,
  VENTURE_KIND_LABEL,
  type Venture,
} from "@/lib/ventures";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AccountSelect, useAccounts } from "@/components/yunshu/account";
import {
  formatMinorForInput,
  formatYuanTyping,
  generateDomainIdempotencyKey,
  isValidYmd,
  parseDomainApiError,
  parseOptionalYuanToMinor,
  todayInShanghai,
  type ParsedDomainError,
} from "@/components/yunshu/shared/form-utils";
import { DomainApiErrorAlert } from "@/components/yunshu/shared/FormFeedback";
import { cn } from "@/lib/utils";
import { linkVentureSubject, resolveVentureRevision } from "./venture-service";

const SUPPORTED_CURRENCIES = ["CNY", "USD", "HKD", "EUR", "GBP", "JPY"] as const;
type QuickCurrency = (typeof SUPPORTED_CURRENCIES)[number];
type QuickDirection = "income" | "expense";

const NO_ACCOUNT_VALUE = "__none__";

export interface VentureQuickRecordDialogProps {
  open: boolean;
  isReal: boolean;
  ventures: Venture[];
  defaultVentureId?: string | null;
  defaultDate?: string;
  onClose: () => void;
  onSuccess: (summaryText: string) => void | Promise<void>;
}

interface FieldErrors {
  ventureId?: string;
  amount?: string;
  date?: string;
  source?: string;
  sharePct?: string;
}

/**
 * 事业快捷记一笔弹窗（收入默认 / 支出可选）：
 * - 真实模式：一次性完成「创建账本流水 → 确认入账 → 按显式 share_bp 挂载到选定事业」
 * - 演示模式：直接写入本地演示事业分摊 store，实时刷新图表与卡片
 */
export function VentureQuickRecordDialog({
  open,
  isReal,
  ventures,
  defaultVentureId,
  defaultDate,
  onClose,
  onSuccess,
}: VentureQuickRecordDialogProps) {
  const idPrefix = useId();
  const amountRef = useRef<HTMLInputElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const busyRef = useRef(false);

  const { info, version } = useWorkspace();
  const { activeAccounts } = useAccounts(info?.dataset, version);

  const selectableVentures = useMemo(() => {
    const nonEnded = ventures.filter((v) => v.status !== "ended");
    return nonEnded.length > 0 ? nonEnded : ventures;
  }, [ventures]);

  const [ventureId, setVentureId] = useState("");
  const [direction, setDirection] = useState<QuickDirection>("income");
  const [amountInput, setAmountInput] = useState("");
  const [currency, setCurrency] = useState<QuickCurrency>("CNY");
  const [date, setDate] = useState(() => defaultDate || todayInShanghai());
  const [accountValue, setAccountValue] = useState<string>(NO_ACCOUNT_VALUE);
  const [source, setSource] = useState("");
  const [sharePctInput, setSharePctInput] = useState("100");
  const [note, setNote] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [apiError, setApiError] = useState<ParsedDomainError | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const initialVenture =
        (defaultVentureId && selectableVentures.some((v) => v.venture_id === defaultVentureId)
          ? defaultVentureId
          : selectableVentures[0]?.venture_id) ?? "";
      setVentureId(initialVenture);
      setDirection("income");
      setAmountInput("");
      setCurrency("CNY");
      setDate(defaultDate || todayInShanghai());
      setAccountValue(NO_ACCOUNT_VALUE);
      setSource("");
      setSharePctInput("100");
      setNote("");
      setFieldErrors({});
      setApiError(null);
      setBusy(false);
      busyRef.current = false;
      setTimeout(() => amountRef.current?.focus(), 40);
    }
    wasOpenRef.current = open;
  }, [open, defaultVentureId, defaultDate, selectableVentures]);

  const parsedAmount = useMemo(
    () => parseOptionalYuanToMinor(amountInput, { fieldLabel: "金额" }),
    [amountInput],
  );

  const parsedSharePct = useMemo(() => {
    const trimmed = sharePctInput.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const n = Number(trimmed);
    if (!Number.isInteger(n) || n < 1 || n > 100) return null;
    return n;
  }, [sharePctInput]);

  const isDirty = amountInput.trim() !== "" || source.trim() !== "" || note.trim() !== "";

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  const validate = ():
    | { ok: true; venture: Venture; amountMinor: number; sharePct: number; source: string }
    | { ok: false; errors: FieldErrors } => {
    const errors: FieldErrors = {};
    const venture = selectableVentures.find((v) => v.venture_id === ventureId);
    if (!venture) {
      errors.ventureId = "请选择要记账的事业";
    }

    const amtCheck = parseOptionalYuanToMinor(amountInput, { fieldLabel: "金额" });
    if (!amtCheck.ok) {
      errors.amount = amtCheck.error;
    } else if (amtCheck.minor == null || amtCheck.minor <= 0) {
      errors.amount = "请输入大于 0 的金额";
    }

    const trimmedDate = date.trim();
    if (!trimmedDate || !isValidYmd(trimmedDate)) {
      errors.date = "请输入有效日期（YYYY-MM-DD）";
    }

    const trimmedSource = source.trim();
    if (!trimmedSource) {
      errors.source = direction === "income" ? "请填写收入来源或客户名称" : "请填写支出商户或用途";
    }

    if (parsedSharePct == null) {
      errors.sharePct = "归属比例须为 1–100 的整数百分比";
    }

    if (Object.keys(errors).length > 0 || !venture || !amtCheck.ok || amtCheck.minor == null || parsedSharePct == null) {
      return { ok: false, errors };
    }
    return {
      ok: true,
      venture,
      amountMinor: amtCheck.minor,
      sharePct: parsedSharePct,
      source: trimmedSource,
    };
  };

  const submit = async () => {
    if (busyRef.current || busy) return;
    setApiError(null);
    const check = validate();
    if (!check.ok) {
      setFieldErrors(check.errors);
      return;
    }
    setFieldErrors({});
    setBusy(true);
    busyRef.current = true;

    try {
      const { venture, amountMinor, sharePct, source: trimmedSource } = check;
      const shareBp = sharePct * 100;
      const role = direction === "income" ? "revenue" : "cost";
      const trimmedNote = note.trim();
      const trimmedDate = date.trim();
      const selectedAccountId = accountValue !== NO_ACCOUNT_VALUE ? accountValue : undefined;

      if (isReal && !isPreview()) {
        const entryKey = generateDomainIdempotencyKey("venture", "quick-entry");
        const entryRes = await Ledger.createEntry({
          idempotency_key: entryKey,
          occurred_at: `${trimmedDate}T12:00:00+08:00`,
          amount_minor: amountMinor,
          currency,
          direction,
          ...(selectedAccountId ? { account_id: selectedAccountId } : {}),
          category_id: "cat_other",
          merchant_name: trimmedSource,
          ...(trimmedNote ? { note: trimmedNote } : {}),
          status: "pending",
          reason: `事业快捷记账 · ${venture.name}`,
        });

        // 确认入账使其立即计入事业损益与组合分析
        try {
          await Ledger.confirmEntries([entryRes.entry_id], {
            idempotency_key: generateDomainIdempotencyKey("venture", "quick-confirm"),
            expected_revisions: { [entryRes.entry_id]: entryRes.revision },
            reason: `事业快捷记账确认 · ${venture.name}`,
          });
        } catch {
          // 若后端已自动确认或状态无需再次确认，不阻断后续挂账
        }

        const expectedRev = await resolveVentureRevision(venture.venture_id, venture.revision);
        await linkVentureSubject(
          venture.venture_id,
          {
            idempotency_key: generateDomainIdempotencyKey("venture", "link"),
            expected_revision: expectedRev,
            subject_kind: "entry",
            subject_id: entryRes.entry_id,
            role,
            share_bp: shareBp,
            attribution: "direct",
            ...(trimmedNote ? { note: trimmedNote } : {}),
            reason: `事业快捷记账 · ${trimmedSource}`,
          },
          { isReal: true },
        );
        invalidateRealVenturesCache();
      } else {
        const expectedRev = await resolveVentureRevision(venture.venture_id, venture.revision);
        const demoEntryId = `ent_vquick_${Date.now().toString(36)}`;
        await linkVentureSubject(
          venture.venture_id,
          {
            idempotency_key: generateDomainIdempotencyKey("venture", "link"),
            expected_revision: expectedRev,
            subject_kind: "entry",
            subject_id: demoEntryId,
            role,
            share_bp: shareBp,
            attribution: "direct",
            ...(trimmedNote ? { note: trimmedNote } : {}),
          },
          {
            isReal: false,
            demoPayload: {
              subject_label: trimmedSource,
              category_id: "cat_other",
              cost_bucket: direction === "income" ? null : "one_time",
              revenue_source: direction === "income" ? trimmedSource : null,
              amount_minor: amountMinor,
              business_date: trimmedDate,
            },
          },
        );
      }

      const dirLabel = direction === "income" ? "收入" : "支出";
      const summary = `已记入「${venture.name}」${dirLabel} ${money(amountMinor, currency)}（${trimmedSource} · ${sharePct}% 归属）`;
      await onSuccess(summary);
      onClose();
    } catch (err) {
      setApiError(parseDomainApiError(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submit();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      void submit();
    }
  };

  const ventureSelectId = `${idPrefix}-venture`;
  const amountId = `${idPrefix}-amount`;
  const currencyId = `${idPrefix}-currency`;
  const dateId = `${idPrefix}-date`;
  const accountId = `${idPrefix}-account`;
  const sourceId = `${idPrefix}-source`;
  const shareId = `${idPrefix}-share`;
  const noteId = `${idPrefix}-note`;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && handleClose()}>
      <DialogContent
        size="md"
        preventOutsideClose={busy || isDirty}
        data-testid="venture-quick-record-dialog"
        className="flex max-h-[calc(100vh-2rem)] flex-col gap-0 overflow-hidden p-0 max-sm:pb-[env(safe-area-inset-bottom)]"
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = openerRef.current;
          setTimeout(() => {
            if (target?.isConnected) target.focus();
            else document.getElementById("main")?.focus();
          }, 0);
        }}
      >
        <DialogHeader className="shrink-0 border-b px-6 py-4 pr-12">
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <PlusCircle className="size-4 text-positive" aria-hidden="true" />
            记事业收入 / 支出
          </DialogTitle>
          <DialogDescription className="text-xs">
            一步记录流水并归属到指定事业，不改动原有账本分类。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} onKeyDown={handleKeyDown} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-4">
            <DomainApiErrorAlert error={apiError} testId="venture-quick-api-error" />

            {/* 归属事业 + 收支方向 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1.3fr_1fr]">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={ventureSelectId} className="text-xs font-medium text-foreground">
                  归属事业<span className="text-negative" aria-hidden="true"> *</span>
                </label>
                <Select
                  value={ventureId}
                  disabled={busy}
                  onValueChange={(v) => {
                    setVentureId(v);
                    if (fieldErrors.ventureId) setFieldErrors((p) => ({ ...p, ventureId: undefined }));
                  }}
                >
                  <SelectTrigger
                    id={ventureSelectId}
                    size="sm"
                    className={cn("h-9 w-full text-sm max-sm:data-[size=sm]:h-11", fieldErrors.ventureId && "border-negative")}
                    data-testid="venture-quick-venture-select"
                  >
                    <SelectValue placeholder="选择事业" />
                  </SelectTrigger>
                  <SelectContent>
                    {selectableVentures.map((v) => (
                      <SelectItem key={v.venture_id} value={v.venture_id}>
                        {v.name} · {VENTURE_KIND_LABEL[v.kind]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {fieldErrors.ventureId && (
                  <p role="alert" className="text-xs text-negative">{fieldErrors.ventureId}</p>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-foreground">收支方向</span>
                <div
                  role="group"
                  aria-label="收支方向"
                  className="grid h-9 grid-cols-2 gap-1 rounded-lg border border-border bg-muted/40 p-0.5 max-sm:h-11"
                >
                  <button
                    type="button"
                    disabled={busy}
                    aria-pressed={direction === "income"}
                    data-testid="venture-quick-dir-income"
                    onClick={() => setDirection("income")}
                    className={cn(
                      "inline-flex h-8 items-center justify-center gap-1 rounded-md text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:h-10",
                      direction === "income"
                        ? "bg-positive-bg text-positive shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <ArrowUpRight className="size-3.5" aria-hidden="true" />
                    收入
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    aria-pressed={direction === "expense"}
                    data-testid="venture-quick-dir-expense"
                    onClick={() => setDirection("expense")}
                    className={cn(
                      "inline-flex h-8 items-center justify-center gap-1 rounded-md text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:h-10",
                      direction === "expense"
                        ? "bg-negative-bg text-negative shadow-xs"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    <ArrowDownRight className="size-3.5" aria-hidden="true" />
                    支出
                  </button>
                </div>
              </div>
            </div>

            {/* 金额 + 币种 */}
            <div className="grid grid-cols-[1.4fr_0.9fr] gap-3">
              <div className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <label htmlFor={amountId} className="text-xs font-medium text-foreground">
                    金额<span className="text-negative" aria-hidden="true"> *</span>
                  </label>
                  <span className="num text-[11px] text-muted-foreground">
                    {parsedAmount.ok && parsedAmount.minor != null ? `${parsedAmount.minor} 分` : "精确到分"}
                  </span>
                </div>
                <Input
                  ref={amountRef}
                  id={amountId}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  value={amountInput}
                  disabled={busy}
                  placeholder="0.00"
                  aria-required="true"
                  aria-invalid={Boolean(fieldErrors.amount)}
                  data-testid="venture-quick-amount-input"
                  className={cn(
                    "num h-9 max-sm:h-11 text-right text-sm focus-visible:ring-2 focus-visible:ring-ring",
                    fieldErrors.amount && "border-negative",
                  )}
                  onChange={(e) => {
                    setAmountInput(formatYuanTyping(e.target.value));
                    if (fieldErrors.amount) setFieldErrors((p) => ({ ...p, amount: undefined }));
                  }}
                  onBlur={() => {
                    if (parsedAmount.ok && parsedAmount.minor != null) {
                      setAmountInput(formatMinorForInput(parsedAmount.minor));
                    }
                  }}
                />
                {fieldErrors.amount && (
                  <p role="alert" data-testid="venture-quick-amount-error" className="text-xs text-negative">
                    {fieldErrors.amount}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={currencyId} className="text-xs font-medium text-foreground">
                  币种
                </label>
                <Select value={currency} disabled={busy} onValueChange={(v) => setCurrency(v as QuickCurrency)}>
                  <SelectTrigger
                    id={currencyId}
                    size="sm"
                    className="h-9 w-full text-sm max-sm:data-[size=sm]:h-11"
                    data-testid="venture-quick-currency-select"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SUPPORTED_CURRENCIES.map((cur) => (
                      <SelectItem key={cur} value={cur}>
                        {cur}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* 日期 + 账户 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={dateId} className="text-xs font-medium text-foreground">
                  发生日期<span className="text-negative" aria-hidden="true"> *</span>
                </label>
                <Input
                  id={dateId}
                  type="date"
                  value={date}
                  disabled={busy}
                  aria-required="true"
                  aria-invalid={Boolean(fieldErrors.date)}
                  data-testid="venture-quick-date-input"
                  className={cn(
                    "num h-9 max-sm:h-11 text-sm focus-visible:ring-2 focus-visible:ring-ring",
                    fieldErrors.date && "border-negative",
                  )}
                  onChange={(e) => {
                    setDate(e.target.value);
                    if (fieldErrors.date) setFieldErrors((p) => ({ ...p, date: undefined }));
                  }}
                />
                {fieldErrors.date && (
                  <p role="alert" className="text-xs text-negative">{fieldErrors.date}</p>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={accountId} className="text-xs font-medium text-foreground">
                  入账 / 付款账户（可选）
                </label>
                <AccountSelect
                  id={accountId}
                  value={accountValue}
                  accounts={activeAccounts}
                  noneValue={NO_ACCOUNT_VALUE}
                  noneLabel="不指定账户"
                  placeholder="不指定账户"
                  disabled={busy}
                  portal={false}
                  data-testid="venture-quick-account-select"
                  onValueChange={setAccountValue}
                />
              </div>
            </div>

            {/* 来源/客户 + 归属比例 */}
            <div className="grid grid-cols-[1.5fr_0.8fr] gap-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={sourceId} className="text-xs font-medium text-foreground">
                  {direction === "income" ? "收入来源 / 客户" : "支出商户 / 用途"}
                  <span className="text-negative" aria-hidden="true"> *</span>
                </label>
                <Input
                  id={sourceId}
                  type="text"
                  value={source}
                  disabled={busy}
                  maxLength={100}
                  placeholder={direction === "income" ? "例如：B站创作激励、商单客户、授权收入" : "例如：云主机续费、封面约稿、素材购买"}
                  aria-required="true"
                  aria-invalid={Boolean(fieldErrors.source)}
                  data-testid="venture-quick-source-input"
                  className={cn(
                    "h-9 max-sm:h-11 text-sm focus-visible:ring-2 focus-visible:ring-ring",
                    fieldErrors.source && "border-negative",
                  )}
                  onChange={(e) => {
                    setSource(e.target.value);
                    if (fieldErrors.source) setFieldErrors((p) => ({ ...p, source: undefined }));
                  }}
                />
                {fieldErrors.source && (
                  <p role="alert" data-testid="venture-quick-source-error" className="text-xs text-negative">
                    {fieldErrors.source}
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={shareId} className="text-xs font-medium text-foreground">
                  归属比例 (%)
                </label>
                <Input
                  id={shareId}
                  type="text"
                  inputMode="numeric"
                  value={sharePctInput}
                  disabled={busy}
                  placeholder="100"
                  aria-invalid={Boolean(fieldErrors.sharePct)}
                  data-testid="venture-quick-share-input"
                  className={cn(
                    "num h-9 max-sm:h-11 text-right text-sm focus-visible:ring-2 focus-visible:ring-ring",
                    fieldErrors.sharePct && "border-negative",
                  )}
                  onChange={(e) => {
                    setSharePctInput(e.target.value.replace(/[^\d]/g, "").slice(0, 3));
                    if (fieldErrors.sharePct) setFieldErrors((p) => ({ ...p, sharePct: undefined }));
                  }}
                />
                {fieldErrors.sharePct && (
                  <p role="alert" className="text-xs text-negative">{fieldErrors.sharePct}</p>
                )}
              </div>
            </div>

            {/* 备注 */}
            <div className="flex flex-col gap-1.5">
              <label htmlFor={noteId} className="text-xs font-medium text-foreground">
                备注（可选）
              </label>
              <Textarea
                id={noteId}
                rows={2}
                value={note}
                disabled={busy}
                placeholder="补充结算周期、合同单号或分摊依据"
                data-testid="venture-quick-note-input"
                className="text-sm"
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
          </div>

          <DialogFooter className="shrink-0 border-t bg-popover px-6 py-3">
            <Button type="button" variant="outline" size="sm" className="max-sm:h-11" disabled={busy} onClick={handleClose}>
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              className="max-sm:h-11"
              disabled={busy}
              aria-busy={busy}
              data-testid="venture-quick-submit"
            >
              {busy && <Clock className="size-3.5" aria-hidden="true" />}
              {busy ? "正在入账…" : direction === "income" ? "确认记收入" : "确认记支出"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
