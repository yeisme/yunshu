import { useMemo, useState, type FormEvent } from "react";
import { ArrowRightLeft, Check, CircleCheck, Coins, Pencil, Plus, RefreshCw, X } from "lucide-react";
import { FX, type FXDefaultRate, type FXRateSnapshot } from "@/mygo";
import { useGo, useWorkspace } from "@/lib/go";
import {
  SUPPORTED_FX_CURRENCIES,
  formatRate,
  formatRationalDecimal,
  formatStaleWindow,
  isSnapshotStale,
  parseDecimalRate,
} from "@/lib/fx";
import { mmdd, timeHM } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { EmptyState, formatUserError } from "@/components/yunshu/EmptyState";
import { FxSnapshotDialog } from "@/components/yunshu/FxSnapshotDialog";
import { cn } from "@/lib/utils";

export interface FxSnapshotsSectionProps {
  asOf?: string;
  onAnnounce?: (msg: string) => void;
}

export type DefaultFxRateParseResult =
  | { ok: true; rate_num: number; rate_den: number }
  | { ok: false; error: string };

/**
 * 将十进制汇率字符串精确解析为有理数整数分子/分母（零浮点漂移）。
 * 例："7.25" -> { ok: true, rate_num: 725, rate_den: 100 }
 *     "0.048" -> { ok: true, rate_num: 48, rate_den: 1000 }
 */
export function parseDefaultFxRateDecimal(raw: string): DefaultFxRateParseResult {
  const parsed = parseDecimalRate(raw);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }
  return {
    ok: true,
    rate_num: parsed.rateNum,
    rate_den: parsed.rateDen,
  };
}

/** 将默认固定汇率的 rate_num / rate_den 格式化为精确十进制小数文本。 */
export function formatDefaultFxRateDecimal(rateNum: number, rateDen: number): string {
  return formatRationalDecimal(rateNum, rateDen).text;
}

const CURRENCY_LABEL_MAP = new Map(SUPPORTED_FX_CURRENCIES.map((c) => [c.code, c.label]));

/**
 * 设置页「汇率快照」区块：
 * - 顶部：默认预设固定汇率卡（支持行内编辑、启用/停用切换、添加币种，保存后立即刷新工作区统计）
 * - 下方：已确认的不可变汇率快照清单，支持按币种筛选、手动刷新与录入新快照
 */
export function FxSnapshotsSection({ asOf, onAnnounce }: FxSnapshotsSectionProps) {
  const { info, version, refresh } = useWorkspace();
  const [reloadTick, setReloadTick] = useState(0);
  const [currencyFilter, setCurrencyFilter] = useState<string>("all");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [defaultError, setDefaultError] = useState<string | null>(null);

  // 默认固定汇率行内编辑状态
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [editingDraft, setEditingDraft] = useState("");
  const [editingError, setEditingError] = useState<string | null>(null);
  const [busyCode, setBusyCode] = useState<string | null>(null);

  // 添加新币种默认汇率表单状态
  const [addingOpen, setAddingOpen] = useState(false);
  const [addCode, setAddCode] = useState("");
  const [addRateDraft, setAddRateDraft] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [addSubmitting, setAddSubmitting] = useState(false);

  const defaultRatesState = useGo<FXDefaultRate[]>(
    () => FX.listDefaultRates(),
    [info?.dataset, version, reloadTick],
  );

  const snapshotsState = useGo<FXRateSnapshot[]>(
    () => FX.listSnapshots("", ""),
    [info?.dataset, version, reloadTick],
  );

  const defaultRates = defaultRatesState.data ?? [];
  const snapshots = snapshotsState.data ?? [];

  const availableAddCurrencies = useMemo(() => {
    const existing = new Set(defaultRates.map((r) => r.base_currency.toUpperCase()));
    return SUPPORTED_FX_CURRENCIES.filter((c) => c.code !== "CNY" && !existing.has(c.code));
  }, [defaultRates]);

  const enabledDefaultCount = useMemo(
    () => defaultRates.filter((r) => r.enabled).length,
    [defaultRates],
  );

  const referenceMs = useMemo(() => {
    const parsed = asOf ? Date.parse(asOf) : NaN;
    return Number.isFinite(parsed) ? parsed : Date.now();
  }, [asOf]);

  const currencyOptions = useMemo(() => {
    const codes = new Set<string>();
    for (const s of snapshots) {
      codes.add(s.base_currency);
      codes.add(s.quote_currency);
    }
    return [...codes].sort();
  }, [snapshots]);

  const visible = useMemo(() => {
    if (currencyFilter === "all") return snapshots;
    return snapshots.filter(
      (s) => s.base_currency === currencyFilter || s.quote_currency === currencyFilter,
    );
  }, [snapshots, currencyFilter]);

  const handleRefresh = () => {
    setReloadTick((n) => n + 1);
    defaultRatesState.reload();
    snapshotsState.reload();
    const msg = "已刷新默认固定汇率与汇率快照列表";
    setFeedback(msg);
    onAnnounce?.(msg);
  };

  const startInlineEdit = (rate: FXDefaultRate) => {
    setEditingCode(rate.base_currency);
    setEditingDraft(formatDefaultFxRateDecimal(rate.rate_num, rate.rate_den));
    setEditingError(null);
    setDefaultError(null);
  };

  const cancelInlineEdit = () => {
    setEditingCode(null);
    setEditingDraft("");
    setEditingError(null);
  };

  const handleSaveInlineEdit = async (e: FormEvent, rate: FXDefaultRate) => {
    e.preventDefault();
    const parsed = parseDefaultFxRateDecimal(editingDraft);
    if (!parsed.ok) {
      setEditingError(parsed.error);
      return;
    }
    setBusyCode(rate.base_currency);
    setEditingError(null);
    setDefaultError(null);
    try {
      await FX.upsertDefaultRate({
        base_currency: rate.base_currency,
        rate_num: parsed.rate_num,
        rate_den: parsed.rate_den,
        enabled: rate.enabled,
      });
      setEditingCode(null);
      setEditingDraft("");
      setReloadTick((n) => n + 1);
      defaultRatesState.reload();
      await refresh();
      const msg = `已更新 ${rate.base_currency} 默认固定汇率为 1 ${rate.base_currency} = ${formatDefaultFxRateDecimal(parsed.rate_num, parsed.rate_den)} CNY`;
      setFeedback(msg);
      onAnnounce?.(msg);
    } catch (err) {
      setEditingError(formatUserError(err, "保存默认固定汇率").description);
    } finally {
      setBusyCode(null);
    }
  };

  const handleToggleDefaultRate = async (baseCurrency: string, enabled: boolean) => {
    setBusyCode(baseCurrency);
    setDefaultError(null);
    try {
      await FX.setDefaultRateEnabled(baseCurrency, enabled);
      setReloadTick((n) => n + 1);
      defaultRatesState.reload();
      await refresh();
      const msg = enabled
        ? `已启用 ${baseCurrency} 默认固定汇率`
        : `已停用 ${baseCurrency} 默认固定汇率`;
      setFeedback(msg);
      onAnnounce?.(msg);
    } catch (err) {
      setDefaultError(formatUserError(err, "切换默认固定汇率状态").description);
    } finally {
      setBusyCode(null);
    }
  };

  const openAddForm = () => {
    const first = availableAddCurrencies[0]?.code ?? "";
    setAddCode(first);
    setAddRateDraft("");
    setAddError(null);
    setDefaultError(null);
    setAddingOpen(true);
  };

  const handleAddCurrency = async (e: FormEvent) => {
    e.preventDefault();
    const code = addCode.trim().toUpperCase();
    if (!code || code === "CNY") {
      setAddError("请选择一个非 CNY 的外币币种");
      return;
    }
    const parsed = parseDefaultFxRateDecimal(addRateDraft);
    if (!parsed.ok) {
      setAddError(parsed.error);
      return;
    }
    setAddSubmitting(true);
    setAddError(null);
    setDefaultError(null);
    try {
      await FX.upsertDefaultRate({
        base_currency: code,
        rate_num: parsed.rate_num,
        rate_den: parsed.rate_den,
        enabled: true,
      });
      setAddingOpen(false);
      setAddRateDraft("");
      setReloadTick((n) => n + 1);
      defaultRatesState.reload();
      await refresh();
      const msg = `已添加 ${code} 默认固定汇率：1 ${code} = ${formatDefaultFxRateDecimal(parsed.rate_num, parsed.rate_den)} CNY`;
      setFeedback(msg);
      onAnnounce?.(msg);
    } catch (err) {
      setAddError(formatUserError(err, "添加默认固定汇率").description);
    } finally {
      setAddSubmitting(false);
    }
  };

  return (
    <section id="settings-fx" className="pt-6" data-testid="settings-fx-section">
      {/* 默认预设固定汇率卡 */}
      <div
        data-testid="fx-default-rates-card"
        className="mb-6 rounded-xl border border-border bg-card p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 pb-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                <Coins className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                默认预设固定汇率
              </h3>
              {defaultRates.length > 0 && (
                <span className="num inline-flex items-center rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                  已启用 {enabledDefaultCount}/{defaultRates.length}
                </span>
              )}
            </div>
            <p className="text-xs leading-5 text-muted-foreground">
              当外币消费尚未填写实付人民币或当日汇率快照时，全站统计默认按以下固定汇率自动折算人民币。
            </p>
          </div>
          {availableAddCurrencies.length > 0 && !addingOpen && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={openAddForm}
              data-testid="fx-default-add-btn"
            >
              <Plus className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              添加币种
            </Button>
          )}
        </div>

        {defaultError && (
          <div
            role="alert"
            data-testid="fx-default-rates-error"
            className="mb-3 rounded-lg border border-negative/30 bg-negative-bg px-3 py-2 text-xs text-negative"
          >
            {defaultError}
          </div>
        )}

        {addingOpen && (
          <form
            onSubmit={(e) => void handleAddCurrency(e)}
            data-testid="fx-default-add-form"
            className="mb-3 flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3"
          >
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="fx-default-add-currency" className="sr-only">
                选择外币币种
              </label>
              <select
                id="fx-default-add-currency"
                value={addCode}
                onChange={(e) => {
                  setAddCode(e.target.value);
                  if (addError) setAddError(null);
                }}
                data-testid="fx-default-add-currency-select"
                className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                {availableAddCurrencies.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
              </select>
              <span className="text-xs text-muted-foreground">1 {addCode || "外币"} =</span>
              <Input
                type="text"
                inputMode="decimal"
                placeholder="例如 7.25"
                value={addRateDraft}
                onChange={(e) => {
                  setAddRateDraft(e.target.value);
                  if (addError) setAddError(null);
                }}
                aria-label="对人民币汇率"
                data-testid="fx-default-add-rate-input"
                className="h-8 w-28 font-mono text-xs"
              />
              <span className="text-xs text-muted-foreground">CNY</span>
              <Button
                type="submit"
                size="sm"
                disabled={addSubmitting}
                data-testid="fx-default-add-submit-btn"
              >
                {addSubmitting ? "保存中…" : "保存"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={addSubmitting}
                onClick={() => {
                  setAddingOpen(false);
                  setAddError(null);
                }}
              >
                取消
              </Button>
            </div>
            {addError && (
              <p role="alert" className="text-xs text-negative">
                {addError}
              </p>
            )}
          </form>
        )}

        {defaultRatesState.loading && !defaultRatesState.data ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" aria-busy="true">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : defaultRatesState.error ? (
          <EmptyState
            variant="sync_failed"
            layout="banner"
            title={formatUserError(defaultRatesState.error, "读取默认固定汇率").title}
            description={formatUserError(defaultRatesState.error, "读取默认固定汇率").description}
            onAction={() => defaultRatesState.reload()}
          />
        ) : defaultRates.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
            暂无默认预设固定汇率，点击右上角「+ 添加币种」即可配置。
          </div>
        ) : (
          <ul
            data-testid="fx-default-rates-list"
            className="grid grid-cols-1 gap-2 sm:grid-cols-2"
          >
            {defaultRates.map((rate) => {
              const isEditing = editingCode === rate.base_currency;
              const isBusy = busyCode === rate.base_currency;
              const decimalText = formatDefaultFxRateDecimal(rate.rate_num, rate.rate_den);
              const label = CURRENCY_LABEL_MAP.get(rate.base_currency);
              return (
                <li
                  key={rate.base_currency}
                  data-testid={`fx-default-rate-row-${rate.base_currency}`}
                  className={cn(
                    "flex flex-col gap-1.5 rounded-lg border border-border px-3 py-2.5 transition-colors",
                    rate.enabled ? "bg-background" : "bg-muted/30 opacity-75",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-baseline gap-2">
                      <span className="num text-sm font-semibold text-foreground">
                        {rate.base_currency}
                      </span>
                      {label && (
                        <span className="truncate text-xs text-muted-foreground">
                          {label.replace(/\s*\([A-Z]+\)$/, "")}
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {!isEditing && (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={isBusy}
                          onClick={() => startInlineEdit(rate)}
                          data-testid={`fx-default-edit-btn-${rate.base_currency}`}
                          aria-label={`编辑 ${rate.base_currency} 默认汇率`}
                        >
                          <Pencil className="size-3" strokeWidth={1.75} aria-hidden="true" />
                          编辑
                        </Button>
                      )}
                      <Switch
                        size="sm"
                        checked={rate.enabled}
                        disabled={isBusy}
                        aria-label={`${rate.enabled ? "停用" : "启用"} ${rate.base_currency} 默认固定汇率`}
                        data-testid={`fx-default-toggle-${rate.base_currency}`}
                        onCheckedChange={(checked) =>
                          void handleToggleDefaultRate(rate.base_currency, checked)
                        }
                      />
                    </div>
                  </div>

                  {isEditing ? (
                    <form
                      onSubmit={(e) => void handleSaveInlineEdit(e, rate)}
                      className="flex flex-col gap-1.5"
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="num shrink-0 text-xs text-muted-foreground">
                          1 {rate.base_currency} =
                        </span>
                        <Input
                          type="text"
                          inputMode="decimal"
                          value={editingDraft}
                          onChange={(e) => {
                            setEditingDraft(e.target.value);
                            if (editingError) setEditingError(null);
                          }}
                          aria-label={`${rate.base_currency} 对人民币汇率`}
                          data-testid={`fx-default-edit-input-${rate.base_currency}`}
                          className="h-8 min-w-0 flex-1 font-mono text-xs"
                        />
                        <span className="shrink-0 text-xs text-muted-foreground">CNY</span>
                        <Button
                          type="submit"
                          size="xs"
                          disabled={isBusy}
                          data-testid={`fx-default-save-btn-${rate.base_currency}`}
                        >
                          <Check className="size-3" strokeWidth={1.75} aria-hidden="true" />
                          保存
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={isBusy}
                          onClick={cancelInlineEdit}
                          aria-label="取消编辑"
                        >
                          <X className="size-3" strokeWidth={1.75} aria-hidden="true" />
                        </Button>
                      </div>
                      {editingError && (
                        <p role="alert" className="text-xs text-negative">
                          {editingError}
                        </p>
                      )}
                    </form>
                  ) : (
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span
                        data-testid={`fx-default-rate-value-${rate.base_currency}`}
                        className="num font-mono font-medium text-foreground"
                      >
                        1 {rate.base_currency} = {decimalText} {rate.quote_currency}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {rate.enabled ? "自动折算" : "已停用"}
                      </span>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="flex flex-wrap items-start justify-between gap-3 pb-4">
        <div className="flex flex-col gap-0.5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
            <ArrowRightLeft className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            汇率快照
          </h2>
          <p className="text-xs text-muted-foreground">
            记录经人工确认的不可变汇率，仅用于多币种折算展示；原账目币种与金额保持不变
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="max-md:h-10"
            onClick={handleRefresh}
            data-testid="fx-snapshots-refresh-btn"
          >
            <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
            刷新
          </Button>
          <Button
            type="button"
            size="sm"
            className="max-md:h-10"
            onClick={() => setDialogOpen(true)}
            data-testid="fx-snapshots-create-btn"
          >
            <Plus className="size-4" strokeWidth={1.75} aria-hidden="true" />
            录入汇率快照
          </Button>
        </div>
      </div>

      <div aria-live="polite" aria-atomic="true" className={feedback ? "mb-3" : "sr-only"}>
        {feedback && (
          <div
            role="status"
            data-testid="fx-snapshots-feedback"
            className="flex items-center gap-2 rounded-lg border border-positive/30 bg-positive-bg px-3 py-2 text-xs text-positive"
          >
            <CircleCheck className="size-4 shrink-0" aria-hidden="true" />
            <span>{feedback}</span>
          </div>
        )}
      </div>

      {snapshots.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="inline-flex flex-wrap items-center gap-0.5 rounded-md bg-muted p-0.5" role="group" aria-label="按币种筛选汇率快照">
            <button
              type="button"
              aria-pressed={currencyFilter === "all"}
              onClick={() => setCurrencyFilter("all")}
              className={cn(
                "num rounded-sm px-2.5 py-1 text-xs font-medium transition-colors max-md:min-h-9",
                currencyFilter === "all"
                  ? "bg-background text-foreground shadow-sm dark:bg-foreground/15"
                  : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
              )}
            >
              全部 {snapshots.length}
            </button>
            {currencyOptions.map((code) => (
              <button
                key={code}
                type="button"
                aria-pressed={currencyFilter === code}
                onClick={() => setCurrencyFilter(code)}
                className={cn(
                  "num rounded-sm px-2.5 py-1 text-xs font-medium transition-colors max-md:min-h-9",
                  currencyFilter === code
                    ? "bg-background text-foreground shadow-sm dark:bg-foreground/15"
                    : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
                )}
              >
                {code}
              </button>
            ))}
          </div>
          <span className="num text-xs text-muted-foreground">共 {visible.length} 条快照</span>
        </div>
      )}

      {snapshotsState.loading && !snapshotsState.data ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : snapshotsState.error ? (
        <EmptyState
          variant="sync_failed"
          layout="banner"
          title={formatUserError(snapshotsState.error, "读取汇率快照").title}
          description={formatUserError(snapshotsState.error, "读取汇率快照").description}
          onAction={handleRefresh}
        />
      ) : visible.length === 0 ? (
        <div
          data-testid="fx-snapshots-empty"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-border px-4 py-3.5 text-xs text-muted-foreground"
        >
          <span>
            {snapshots.length === 0
              ? "暂无已确认汇率快照。账本出现多种币种时，可在此录入参考汇率用于折算视图。"
              : `当前筛选（${currencyFilter}）下暂无汇率快照。`}
          </span>
          {snapshots.length > 0 && (
            <Button type="button" size="xs" variant="outline" onClick={() => setCurrencyFilter("all")}>
              查看全部
            </Button>
          )}
        </div>
      ) : (
        <ul className="divide-y divide-border border-t border-border" data-testid="fx-snapshots-list">
          {visible.map((s) => {
            const stale = isSnapshotStale(s, referenceMs);
            const datePart = s.rate_timestamp ? mmdd(s.rate_timestamp) : "—";
            const timePart = s.rate_timestamp ? timeHM(s.rate_timestamp) : "";
            return (
              <li
                key={s.snapshot_id}
                data-testid={`fx-snapshot-row-${s.snapshot_id}`}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="num text-sm font-semibold text-foreground">
                      {formatRate(s.base_currency, s.quote_currency, s.rate_num, s.rate_den)}
                    </span>
                    <span className="num text-xs text-muted-foreground">
                      ({s.rate_num}/{s.rate_den})
                    </span>
                    <span
                      className={cn(
                        "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium",
                        stale
                          ? "border-warning/40 bg-warning-bg text-warning"
                          : "border-positive/35 bg-positive-bg text-positive",
                      )}
                    >
                      {stale ? "已超过有效期" : "有效"}
                    </span>
                  </div>
                  <p className="num mt-1 truncate text-xs text-muted-foreground">
                    来源：{s.rate_ref} · 确认于 {datePart} {timePart} · 有效期 {formatStaleWindow(s.stale_after_seconds)}
                    {s.confirmed_by ? ` · 确认人 ${s.confirmed_by}` : ""}
                  </p>
                </div>
                <div className="num flex shrink-0 flex-col items-end gap-0.5 text-right text-xs text-muted-foreground">
                  <span>{s.snapshot_id}</span>
                  {s.audit_id && <span className="text-[11px]">审计 {s.audit_id}</span>}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <FxSnapshotDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        onSuccess={(_res, summary) => {
          setFeedback(summary);
          onAnnounce?.(summary);
          setReloadTick((n) => n + 1);
          snapshotsState.reload();
        }}
      />
    </section>
  );
}
