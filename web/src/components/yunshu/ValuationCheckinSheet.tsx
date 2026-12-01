import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Camera,
  Check,
  FileText,
  History,
  Info,
  Paperclip,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import {
  BalanceSheet,
  type AssetValuation,
  type AttachmentItem,
  type BalanceSheetScreen,
  type ValuationHistoryItem,
} from "@/mygo";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { BrandIcon } from "@/components/yunshu/BrandIcon";
import { MoneyCell } from "@/components/yunshu/MoneyCell";
import {
  EntityMemoEditor,
  EvidenceGallery,
  EvidencePasteDropzone,
  attachEntityEvidence,
  evidenceRoleLabel,
  fileToBase64,
  formatEvidenceError,
  formatEvidenceSize,
  listEntityEvidence,
  type QueuedEvidenceInput,
} from "@/components/yunshu/evidence";
import {
  VALUATION_SOURCE_LABEL,
  VALUATION_SOURCE_OPTIONS,
  formatMinorForBalanceInput,
  getBalanceWriteNotice,
  isRealBalanceDataset,
  parseDisplayAmountToMinor,
} from "@/components/yunshu/balance";
import { recognizeBrand } from "@/lib/brands";
import { money } from "@/lib/format";
import { formatRate } from "@/lib/fx";
import { ICONS } from "@/lib/icons";
import { isPreview } from "@/lib/mygo-preview";
import { cn } from "@/lib/utils";

export interface ValuationCheckinSheetProps {
  open: boolean;
  onClose: () => void;
  assets: AssetValuation[];
  asOfDate: string;
  dataset?: string | null;
  initialAssetId?: string | null;
  onUpdated: (screenOrAsset: BalanceSheetScreen | AssetValuation) => void;
}

interface QueuedProofItem extends QueuedEvidenceInput {
  tempId: string;
  previewDataUrl: string | null;
}

function assetIconForClass(assetClass: string) {
  if (assetClass === "cash") return ICONS.asset.cash;
  if (assetClass === "equity" || assetClass === "mixed") return ICONS.asset.equity;
  if (assetClass === "fixed_income" || assetClass === "fixed") return ICONS.asset.fixed;
  if (assetClass === "locked") return ICONS.asset.locked;
  return ICONS.asset.selfUse;
}

function formatAssetDraftValue(asset: AssetValuation): string {
  const cur = (asset.currency || "CNY").toUpperCase();
  const rawMinor =
    cur !== "CNY" && asset.original_value_minor != null
      ? asset.original_value_minor
      : asset.market_value_minor;
  return formatMinorForBalanceInput(rawMinor, cur);
}

export function ValuationCheckinSheet({
  open,
  onClose,
  assets,
  asOfDate,
  dataset,
  initialAssetId = null,
  onUpdated,
}: ValuationCheckinSheetProps) {
  const idPrefix = useId();
  const wasOpenRef = useRef(false);
  const dirtyDraftIdsRef = useRef<Set<string>>(new Set());
  const previewMode = isPreview();
  const realMode = isRealBalanceDataset(dataset);
  const writeNotice = getBalanceWriteNotice(dataset, previewMode);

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

  // Batch quick check-in drafts
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savedIds, setSavedIds] = useState<Record<string, boolean>>({});
  const [error, setError] = useState("");
  const [liveStatus, setLiveStatus] = useState("");

  // Focused asset detail check-in + proof + history + memo
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [checkinValueStr, setCheckinValueStr] = useState("");
  const [checkinDate, setCheckinDate] = useState(asOfDate);
  const [checkinSource, setCheckinSource] = useState("manual_checkin");
  const [checkinNote, setCheckinNote] = useState("");
  const [queuedProofs, setQueuedProofs] = useState<QueuedProofItem[]>([]);
  const [submittingDetail, setSubmittingDetail] = useState(false);

  const [history, setHistory] = useState<ValuationHistoryItem[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [evidenceByValuation, setEvidenceByValuation] = useState<Record<string, AttachmentItem[]>>({});
  const [attachingHistoryId, setAttachingHistoryId] = useState<string | null>(null);

  const activeAsset = useMemo(
    () => (selectedAssetId ? assets.find((a) => a.asset_id === selectedAssetId) ?? null : null),
    [assets, selectedAssetId],
  );

  const populateDetailForm = useCallback(
    (asset: AssetValuation | null) => {
      if (!asset) return;
      const cur = (asset.currency || "CNY").toUpperCase();
      const rawMinor =
        cur !== "CNY" && asset.original_value_minor != null
          ? asset.original_value_minor
          : asset.market_value_minor;
      setCheckinValueStr(formatMinorForBalanceInput(rawMinor, cur));
      setCheckinDate(asOfDate);
      setCheckinSource(asset.valuation_source || "manual_checkin");
      setCheckinNote("");
      setQueuedProofs([]);
      setAttachingHistoryId(null);
    },
    [asOfDate],
  );

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      dirtyDraftIdsRef.current.clear();
      const init: Record<string, string> = {};
      for (const a of assets) {
        init[a.asset_id] = formatAssetDraftValue(a);
      }
      setDrafts(init);
      setSavedIds({});
      setError("");
      setLiveStatus("");
      setSelectedAssetId(initialAssetId ?? null);
      if (initialAssetId) {
        const found = assets.find((a) => a.asset_id === initialAssetId) ?? null;
        populateDetailForm(found);
      } else {
        setQueuedProofs([]);
      }
      return;
    }

    setDrafts((prev) => {
      const next: Record<string, string> = {};
      let changed = Object.keys(prev).length !== assets.length;
      for (const a of assets) {
        if (dirtyDraftIdsRef.current.has(a.asset_id) && prev[a.asset_id] !== undefined) {
          next[a.asset_id] = prev[a.asset_id]!;
        } else {
          const fresh = formatAssetDraftValue(a);
          next[a.asset_id] = fresh;
          if (prev[a.asset_id] !== fresh) changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [open, assets, initialAssetId, populateDetailForm]);

  const loadHistoryAndEvidence = useCallback(
    async (assetId: string) => {
      setHistoryLoading(true);
      try {
        const items = await BalanceSheet.listValuationHistory(assetId);
        setHistory(items);
        const entries = await Promise.all(
          items.map(async (item) => {
            const list = await listEntityEvidence("valuation", item.valuation_id, dataset).catch(() => []);
            return [item.valuation_id, list] as const;
          }),
        );
        const map: Record<string, AttachmentItem[]> = {};
        for (const [vid, list] of entries) {
          map[vid] = list;
        }
        setEvidenceByValuation(map);
      } catch {
        setHistory([]);
      } finally {
        setHistoryLoading(false);
      }
    },
    [dataset],
  );

  const activeAssetId = activeAsset?.asset_id ?? null;

  useEffect(() => {
    if (!open || !activeAssetId) return;
    void loadHistoryAndEvidence(activeAssetId);
  }, [open, activeAssetId, loadHistoryAndEvidence]);

  const performCheckin = async (
    asset: AssetValuation,
    minor: number,
    valuationAt: string,
    source: string,
    noteText: string,
  ): Promise<{ updatedAsset: AssetValuation; valuationId?: string }> => {
    if (realMode || previewMode) {
      const res = await BalanceSheet.recordValuationCheckin({
        asset_id: asset.asset_id,
        market_value_minor: minor,
        valuation_at: valuationAt,
        valuation_source: source,
        note: noteText,
      });
      return { updatedAsset: res.asset, valuationId: res.valuation_id };
    }
    const updatedAsset = await BalanceSheet.recordValuation(asset.asset_id, minor, valuationAt, source);
    return { updatedAsset };
  };

  const handleSaveOne = async (asset: AssetValuation) => {
    const cur = (asset.currency || "CNY").toUpperCase();
    const parsed = parseDisplayAmountToMinor(drafts[asset.asset_id] ?? "", cur, {
      allowZero: true,
      optional: false,
      fieldLabel: `「${asset.name}」估值`,
    });
    if (!parsed.ok || parsed.minor == null) {
      setError(parsed.ok ? "请输入合法金额" : parsed.error);
      return;
    }
    setError("");
    setSavingId(asset.asset_id);
    try {
      const { updatedAsset } = await performCheckin(asset, parsed.minor, asOfDate, "manual_checkin", "");
      dirtyDraftIdsRef.current.delete(asset.asset_id);
      setSavedIds((prev) => ({ ...prev, [asset.asset_id]: true }));
      setLiveStatus(`已更新「${asset.name}」最新估值`);
      onUpdated(updatedAsset);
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
        const cur = (asset.currency || "CNY").toUpperCase();
        const parsed = parseDisplayAmountToMinor(drafts[asset.asset_id] ?? "", cur, {
          allowZero: true,
          optional: false,
          fieldLabel: `「${asset.name}」估值`,
        });
        if (!parsed.ok || parsed.minor == null) {
          setError(parsed.ok ? "请输入合法金额" : parsed.error);
          setSavingId(null);
          return;
        }
        const rawOrig =
          cur !== "CNY" && asset.original_value_minor != null
            ? asset.original_value_minor
            : asset.market_value_minor;
        const unchanged = parsed.minor === rawOrig && asset.valuation_status !== "stale";
        if (unchanged) continue;
        const { updatedAsset } = await performCheckin(asset, parsed.minor, asOfDate, "manual_checkin", "");
        dirtyDraftIdsRef.current.delete(asset.asset_id);
        setSavedIds((prev) => ({ ...prev, [asset.asset_id]: true }));
        onUpdated(updatedAsset);
      }
      setLiveStatus("已完成全部待盘点资产估值确认");
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "批量更新估值失败");
    } finally {
      setSavingId(null);
    }
  };

  const handleQueueFiles = async (files: QueuedEvidenceInput[]) => {
    const built: QueuedProofItem[] = await Promise.all(
      files.map(async (f, idx) => {
        let previewDataUrl: string | null = null;
        if (f.mimeType !== "application/pdf") {
          try {
            const b64 = await fileToBase64(f.file);
            previewDataUrl = `data:${f.mimeType};base64,${b64}`;
          } catch {
            previewDataUrl = null;
          }
        }
        return {
          ...f,
          tempId: `q_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
          previewDataUrl,
        };
      }),
    );
    setQueuedProofs((prev) => [...prev, ...built]);
    setLiveStatus(`已暂存 ${built.length} 份估值截图，点击确认盘点后将自动关联`);
  };

  const handleSubmitDetailCheckin = async () => {
    if (!activeAsset || submittingDetail) return;
    const cur = (activeAsset.currency || "CNY").toUpperCase();
    const parsed = parseDisplayAmountToMinor(checkinValueStr, cur, {
      allowZero: true,
      optional: false,
      fieldLabel: "盘点估值",
    });
    if (!parsed.ok || parsed.minor == null) {
      setError(parsed.ok ? "请输入合法估值" : parsed.error);
      return;
    }

    setError("");
    setSubmittingDetail(true);
    try {
      const { updatedAsset, valuationId } = await performCheckin(
        activeAsset,
        parsed.minor,
        checkinDate || asOfDate,
        checkinSource || "manual_checkin",
        checkinNote.trim(),
      );

      let attachedCount = 0;
      if (valuationId && queuedProofs.length > 0) {
        for (const proof of queuedProofs) {
          const dataBase64 = await fileToBase64(proof.file);
          await attachEntityEvidence(
            {
              entity_type: "valuation",
              entity_id: valuationId,
              role: proof.role,
              caption: proof.caption || undefined,
              orig_filename: proof.file.name || undefined,
              mime_type: proof.mimeType,
              data_base64: dataBase64,
            },
            dataset,
          );
          attachedCount += 1;
        }
      }

      setQueuedProofs([]);
      setCheckinNote("");
      dirtyDraftIdsRef.current.delete(activeAsset.asset_id);
      setSavedIds((prev) => ({ ...prev, [activeAsset.asset_id]: true }));
      setDrafts((prev) => ({
        ...prev,
        [activeAsset.asset_id]: formatMinorForBalanceInput(parsed.minor, cur),
      }));
      const msg =
        attachedCount > 0
          ? `已记录「${activeAsset.name}」盘点并关联 ${attachedCount} 份截图凭据`
          : `已记录「${activeAsset.name}」估值盘点`;
      setLiveStatus(msg);
      onUpdated(updatedAsset);
      await loadHistoryAndEvidence(activeAsset.asset_id);
    } catch (e) {
      setError(formatEvidenceError(e, "提交盘点"));
    } finally {
      setSubmittingDetail(false);
    }
  };

  const staleCount = assets.filter((a) => a.valuation_status === "stale").length;
  const activeCurrency = (activeAsset?.currency || "CNY").toUpperCase();

  const valInputId = `${idPrefix}-detail-value`;
  const dateInputId = `${idPrefix}-detail-date`;
  const sourceSelectId = `${idPrefix}-detail-source`;
  const noteInputId = `${idPrefix}-detail-note`;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        size="lg"
        data-testid="valuation-checkin-dialog"
        className="max-sm:max-h-[92svh]"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            {activeAsset ? (
              <>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => {
                    setSelectedAssetId(null);
                    setError("");
                  }}
                  aria-label="返回批量盘点列表"
                  className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8"
                >
                  <ArrowLeft className="size-4" aria-hidden="true" />
                </Button>
                <span>估值盘点与凭据 · {activeAsset.name}</span>
              </>
            ) : (
              <span>资产快速盘点与估值更新</span>
            )}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {activeAsset
              ? `记录 ${activeAsset.name} 的最新盘点市值（支持先 ⌘V 粘贴/拖入对账截图，确认后自动绑定估值历史），也可为历史记录补传凭据或完善资产档案备注。`
              : staleCount > 0
                ? `共 ${staleCount} 项资产估值已过期，已优先置顶；可直接填数确认，或点击「凭据/历史」粘贴截图并查阅往期盘点。`
                : "逐项核对最新市值，或点开单项「凭据/历史」粘贴对账截图与查阅盘点历史。"}
          </DialogDescription>
        </DialogHeader>

        <div aria-live="polite" aria-atomic="true" className="sr-only">
          {liveStatus}
        </div>

        {writeNotice?.readOnly && (
          <div className="flex items-start gap-2 rounded-lg border border-warning/50 bg-warning-bg px-3 py-2 text-xs text-warning">
            <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>演示模式下快速更新仅作用于内存视图；切换至真实账本可持久化历史快照与截图凭证。</span>
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative" role="alert">
            {error}
          </div>
        )}

        {activeAsset ? (
          <div className="flex max-h-[64vh] flex-col gap-4 overflow-y-auto pr-1 max-sm:max-h-none max-sm:overflow-visible max-sm:pr-0">
            {/* 资产切换栏 */}
            {sortedAssets.length > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2">
                <span className="text-xs text-muted-foreground">当前盘点资产</span>
                <Select
                  value={activeAsset.asset_id}
                  onValueChange={(nextId) => {
                    const nextAsset = assets.find((a) => a.asset_id === nextId) ?? null;
                    setSelectedAssetId(nextId);
                    populateDetailForm(nextAsset);
                    setError("");
                  }}
                >
                  <SelectTrigger
                    aria-label="切换盘点资产"
                    className="h-11 w-full max-w-60 bg-background text-base sm:h-8 sm:text-xs"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {sortedAssets.map((a) => (
                      <SelectItem key={a.asset_id} value={a.asset_id} className="text-xs">
                        {a.name}（{a.currency || "CNY"}）
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {/* 盘点输入 + 截图队列 */}
            <section
              aria-label="新增估值盘点"
              className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3.5"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                  <Camera className="size-4 text-muted-foreground" aria-hidden="true" />
                  记录本次估值盘点
                </h3>
                <span className="num text-xs text-muted-foreground">
                  当前折算 {money(activeAsset.market_value_minor, "CNY", { whole: true })}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div className="flex flex-col gap-1">
                  <label htmlFor={valInputId} className="text-xs font-medium text-foreground">
                    最新估值（{activeCurrency}）
                  </label>
                  <Input
                    id={valInputId}
                    type="text"
                    inputMode="decimal"
                    value={checkinValueStr}
                    disabled={submittingDetail}
                    onChange={(e) => setCheckinValueStr(e.target.value)}
                    data-testid="checkin-detail-value"
                    className="num h-11 text-right text-base sm:h-9 sm:text-xs"
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <label htmlFor={dateInputId} className="text-xs font-medium text-foreground">
                    估值日期
                  </label>
                  <Input
                    id={dateInputId}
                    type="date"
                    value={checkinDate}
                    disabled={submittingDetail}
                    onChange={(e) => setCheckinDate(e.target.value)}
                    data-testid="checkin-detail-date"
                    className="num h-11 text-base sm:h-9 sm:text-xs"
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <label htmlFor={sourceSelectId} className="text-xs font-medium text-foreground">
                    估值来源
                  </label>
                  <Select
                    value={checkinSource}
                    onValueChange={setCheckinSource}
                    disabled={submittingDetail}
                  >
                    <SelectTrigger
                      id={sourceSelectId}
                      data-testid="checkin-detail-source"
                      className="h-11 w-full text-base sm:h-9 sm:text-xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {VALUATION_SOURCE_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value} className="text-xs">
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor={noteInputId} className="text-xs font-medium text-foreground">
                  盘点备注（可选）
                </label>
                <Input
                  id={noteInputId}
                  type="text"
                  value={checkinNote}
                  disabled={submittingDetail}
                  placeholder="如 月末App截图核对、分红后净值"
                  onChange={(e) => setCheckinNote(e.target.value)}
                  data-testid="checkin-detail-note"
                  className="h-11 text-base sm:h-9 sm:text-xs"
                />
              </div>

              {/* ⌘V 截图暂存区 */}
              <EvidencePasteDropzone
                dataset={dataset}
                onQueueFiles={(files) => void handleQueueFiles(files)}
                defaultRole="statement"
                roles={["statement", "payment_proof", "receipt", "contract", "other"]}
                listenWindowPaste={open}
                disabled={submittingDetail}
                compact
                testId="checkin-proof-dropzone"
              />

              {queuedProofs.length > 0 && (
                <div className="flex flex-col gap-2" data-testid="checkin-queued-proofs">
                  <p className="text-xs font-medium text-foreground">
                    待绑定截图凭据（{queuedProofs.length} 份 · 确认盘点后立即写入）
                  </p>
                  <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {queuedProofs.map((q) => (
                      <li
                        key={q.tempId}
                        className="flex items-center gap-2.5 rounded-lg border border-border bg-muted/25 p-2"
                      >
                        {q.previewDataUrl ? (
                          <img
                            src={q.previewDataUrl}
                            alt={q.caption || q.file.name || "待上传截图"}
                            className="size-10 shrink-0 rounded object-cover"
                          />
                        ) : (
                          <span className="grid size-10 shrink-0 place-items-center rounded bg-muted text-muted-foreground">
                            <FileText className="size-4" aria-hidden="true" />
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-medium text-foreground">
                            {q.caption || q.file.name || "剪贴板截图"}
                          </p>
                          <p className="num truncate text-[11px] text-muted-foreground">
                            {evidenceRoleLabel(q.role)} · {formatEvidenceSize(q.file.size)}
                          </p>
                        </div>
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          disabled={submittingDetail}
                          aria-label={`移除暂存截图 ${q.file.name || "截图"}`}
                          onClick={() =>
                            setQueuedProofs((prev) => prev.filter((item) => item.tempId !== q.tempId))
                          }
                          className="min-h-11 min-w-11 text-muted-foreground hover:text-negative sm:min-h-8 sm:min-w-8"
                        >
                          <Trash2 className="size-3.5" aria-hidden="true" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  disabled={submittingDetail}
                  onClick={() => void handleSubmitDetailCheckin()}
                  data-testid="checkin-detail-submit"
                  className="min-h-11 sm:min-h-9"
                >
                  {submittingDetail ? "提交中…" : "确认本次盘点"}
                </Button>
              </div>
            </section>

            {/* 历史估值盘点与关联凭据 */}
            <section aria-label="历史盘点与截图凭证" className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                  <History className="size-4 text-muted-foreground" aria-hidden="true" />
                  历史估值记录与凭据（{history.length} 条）
                </h3>
              </div>

              {historyLoading ? (
                <div className="flex flex-col gap-2" aria-busy="true">
                  <Skeleton className="h-16 w-full" />
                  <Skeleton className="h-16 w-full" />
                </div>
              ) : history.length === 0 ? (
                <p className="rounded-lg border border-border bg-muted/20 px-3 py-4 text-center text-xs text-muted-foreground">
                  暂无历史盘点流水；确认一次盘点后将在此沉淀不可变估值历史与截图凭证。
                </p>
              ) : (
                <ul className="flex flex-col gap-2.5" data-testid="checkin-history-list">
                  {history.map((item) => {
                    const items = evidenceByValuation[item.valuation_id] ?? [];
                    const isAttaching = attachingHistoryId === item.valuation_id;
                    return (
                      <li
                        key={item.valuation_id}
                        data-testid={`checkin-history-item-${item.valuation_id}`}
                        className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="num text-sm font-semibold text-foreground">
                                {money(item.market_value_minor, item.currency)}
                              </span>
                              {item.currency !== "CNY" && item.cny_equivalent_minor != null && (
                                <span className="num text-xs text-muted-foreground">
                                  ≈ {money(item.cny_equivalent_minor, "CNY", { whole: true })}
                                  {item.fx_rate_num && item.fx_rate_den
                                    ? `（${formatRate(item.currency, "CNY", item.fx_rate_num, item.fx_rate_den)}）`
                                    : ""}
                                </span>
                              )}
                            </div>
                            <p className="num mt-0.5 text-xs text-muted-foreground">
                              {item.valuation_at} · {VALUATION_SOURCE_LABEL[item.valuation_source] ?? item.valuation_source}
                              {item.note ? ` · ${item.note}` : ""}
                            </p>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() =>
                              setAttachingHistoryId(isAttaching ? null : item.valuation_id)
                            }
                            className="min-h-11 shrink-0 text-xs sm:min-h-8"
                          >
                            <Paperclip className="size-3.5" aria-hidden="true" />
                            {isAttaching ? "收起上传" : "补传截图"}
                          </Button>
                        </div>

                        {isAttaching && (
                          <EvidencePasteDropzone
                            entityType="valuation"
                            entityID={item.valuation_id}
                            dataset={dataset}
                            defaultRole="statement"
                            roles={["statement", "payment_proof", "receipt", "contract", "other"]}
                            compact
                            onAttached={(attached) => {
                              setEvidenceByValuation((prev) => ({
                                ...prev,
                                [item.valuation_id]: [...(prev[item.valuation_id] ?? []), attached],
                              }));
                              setAttachingHistoryId(null);
                            }}
                          />
                        )}

                        {items.length > 0 && (
                          <EvidenceGallery
                            items={items}
                            dataset={dataset}
                            compact
                            onRemoved={(removed) =>
                              setEvidenceByValuation((prev) => ({
                                ...prev,
                                [item.valuation_id]: (prev[item.valuation_id] ?? []).filter(
                                  (x) => x.link_id !== removed.link_id,
                                ),
                              }))
                            }
                          />
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {/* 资产档案备注 */}
            <section aria-label="资产档案与结构化备注" className="rounded-xl border border-border bg-card p-3.5">
              <h3 className="mb-2 text-sm font-medium text-foreground">资产结构化备注与档案</h3>
              <EntityMemoEditor
                entityType="asset"
                entityID={activeAsset.asset_id}
                dataset={dataset}
                compact
                testId="asset-memo-editor"
              />
            </section>
          </div>
        ) : (
          <div className="flex max-h-[55vh] flex-col divide-y overflow-y-auto pr-1">
            {sortedAssets.map((asset) => {
              const brandMatch = recognizeBrand(asset.name);
              const Icon = assetIconForClass(asset.asset_class);
              const isStale = asset.valuation_status === "stale";
              const isSaved = Boolean(savedIds[asset.asset_id]);
              const cur = (asset.currency || "CNY").toUpperCase();

              return (
                <div
                  key={asset.asset_id}
                  data-testid={`checkin-row-${asset.asset_id}`}
                  className={cn("flex flex-wrap items-center justify-between gap-3 py-3", isStale && "rounded-md bg-warning-bg/20 px-2")}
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
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-foreground">{asset.name}</span>
                        {cur !== "CNY" && (
                          <Badge variant="outline" className="h-5 px-1.5 font-mono text-[11px]">
                            {cur}
                          </Badge>
                        )}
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

                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      type="text"
                      inputMode="decimal"
                      value={drafts[asset.asset_id] ?? ""}
                      onChange={(e) => {
                        dirtyDraftIdsRef.current.add(asset.asset_id);
                        setDrafts((prev) => ({ ...prev, [asset.asset_id]: e.target.value }));
                      }}
                      aria-label={`${asset.name} 最新估值（${cur}）`}
                      className="num h-11 w-32 text-right text-base sm:h-8 sm:text-xs"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={savingId != null}
                      onClick={() => void handleSaveOne(asset)}
                      className="min-h-11 sm:min-h-8"
                    >
                      {savingId === asset.asset_id ? "保存中…" : "确认"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={savingId != null}
                      onClick={() => {
                        setSelectedAssetId(asset.asset_id);
                        populateDetailForm(asset);
                        setError("");
                      }}
                      data-testid={`checkin-detail-open-${asset.asset_id}`}
                      className="min-h-11 text-xs sm:min-h-8"
                    >
                      <Camera className="size-3.5" aria-hidden="true" />
                      凭据/历史
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        <DialogFooter className="gap-2 sm:justify-between">
          <Button type="button" size="sm" variant="ghost" onClick={onClose} className="min-h-11 sm:min-h-9">
            完成关闭
          </Button>
          {!activeAsset && (
            <Button
              type="button"
              size="sm"
              disabled={savingId != null || sortedAssets.length === 0}
              onClick={() => void handleSaveAll()}
              data-testid="valuation-checkin-save-all"
              className="min-h-11 sm:min-h-9"
            >
              {savingId === "__all__" ? "正在更新…" : "确认过期项并保存全部"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
