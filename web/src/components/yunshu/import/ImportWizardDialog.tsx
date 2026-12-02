import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, ChevronLeft, ChevronRight, Clock } from "lucide-react";
import {
  Importer,
  type CSVDetectionResult,
  type EntryRow,
  type ImportMapping,
  type ImportPairSuggestion,
  type ImportPreview,
  type ImportResult,
} from "@/mygo";
import { useWorkspace } from "@/lib/go";
import type { DroppedCsvPayload } from "@/lib/shortcuts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  detectCsvTemplateLocal,
  executeImportCommit,
  executeImportPreview,
  fileToRawBase64,
  formatImporterError,
  guessImportMapping,
  isSpreadsheetXlsxFile,
  MAX_XLSX_BYTES,
  SAMPLE_IMPORT_CSV,
  summarizePreviewCounts,
  validateCsvFile,
  validateCsvText,
  validateMappingSelection,
  validateXlsxFile,
  type CsvFileValidation,
  type ParsedCsvTable,
} from "@/lib/import-preview";
import { ImportStepFile } from "@/components/yunshu/import/ImportStepFile";
import { ImportStepMapping } from "@/components/yunshu/import/ImportStepMapping";
import { ImportStepPreview } from "@/components/yunshu/import/ImportStepPreview";
import { ImportStepResult } from "@/components/yunshu/import/ImportStepResult";

type Step = 1 | 2 | 3 | 4;

const STEP_LABELS: { step: Step; label: string }[] = [
  { step: 1, label: "选文件" },
  { step: 2, label: "列映射" },
  { step: 3, label: "预览" },
  { step: 4, label: "提交结果" },
];

export interface ImportWizardDialogProps {
  open: boolean;
  onClose: () => void;
  existingEntries: EntryRow[];
  initialDroppedFile?: DroppedCsvPayload | null;
  onConsumedDroppedFile?: () => void;
  onImported?: (result: ImportResult) => void;
  onGoToPending?: (result: ImportResult | null) => void;
}

export function mergeDetectedMapping(
  headers: string[],
  guessed: ImportMapping,
  detected: CSVDetectionResult | null,
): ImportMapping {
  const nextMapping: ImportMapping = { ...guessed };
  if (!detected || detected.template === "generic") {
    return nextMapping;
  }
  const headerSet = new Set(headers);
  const used = new Set<string>();
  const fromDetected: Partial<ImportMapping> = {};
  for (const [k, v] of Object.entries(detected.suggested_mapping)) {
    if (typeof v === "string" && v && headerSet.has(v) && !used.has(v)) {
      fromDetected[k as keyof ImportMapping] = v;
      used.add(v);
    }
  }
  for (const k of Object.keys(nextMapping) as Array<keyof ImportMapping>) {
    if (fromDetected[k]) {
      nextMapping[k] = fromDetected[k]!;
    } else if (nextMapping[k] && used.has(nextMapping[k])) {
      nextMapping[k] = "";
    } else if (nextMapping[k]) {
      used.add(nextMapping[k]);
    }
  }
  return nextMapping;
}

export type SpreadsheetImportResolution =
  | {
      ok: true;
      detection: CSVDetectionResult | null;
      validation: Extract<CsvFileValidation, { ok: true }>;
      mapping: ImportMapping;
    }
  | {
      ok: false;
      error: string;
    };

export async function resolveSpreadsheetImportInput(input: {
  fileName: string;
  fileSize: number;
  rawText?: string;
  spreadsheetBase64?: string;
}): Promise<SpreadsheetImportResolution> {
  const isXlsx = isSpreadsheetXlsxFile(input.fileName) || Boolean(input.spreadsheetBase64);
  if (isXlsx) {
    const xlsxCheck = validateXlsxFile({
      name: input.fileName,
      size: input.fileSize,
    });
    if (!xlsxCheck.ok) {
      return { ok: false, error: xlsxCheck.error };
    }
    if (input.fileSize > MAX_XLSX_BYTES) {
      return { ok: false, error: "文件超过 16 MiB 上限，请拆分后分批导入。" };
    }
    if (!input.spreadsheetBase64) {
      return { ok: false, error: "未能读取 .xlsx 工作簿内容，请重新选择文件。" };
    }
    try {
      const detected = await Importer.detectBase64Spreadsheet(
        input.fileName,
        input.spreadsheetBase64,
      );
      const check = validateCsvText(detected.cleaned_csv, input.fileName);
      if (!check.ok) {
        return { ok: false, error: check.error };
      }
      return {
        ok: true,
        detection: detected,
        validation: check,
        mapping: mergeDetectedMapping(check.table.headers, check.guessedMapping, detected),
      };
    } catch (e) {
      return { ok: false, error: formatImporterError(e) };
    }
  }

  const rawText = input.rawText ?? "";
  const detected = await Importer.detectCSV(rawText).catch(() => detectCsvTemplateLocal(rawText));
  const cleanedText = detected?.cleaned_csv || rawText;
  const check = validateCsvText(cleanedText, input.fileName);
  if (!check.ok) {
    return { ok: false, error: check.error };
  }
  return {
    ok: true,
    detection: detected,
    validation: check,
    mapping: mergeDetectedMapping(check.table.headers, check.guessedMapping, detected),
  };
}

/**
 * 四步账单导入向导（选文件 → 列映射 → 预览 → 提交结果）：
 * - 支持 .csv（微信/支付宝/招行/工行/建行/中行/Apple Card/Wise/Stripe）及微信 .xlsx 工作簿
 * - 全程使用 Radix Dialog（聚焦管理、Esc 关闭、焦点回收）
 * - 全部导入账目强制进 pending，不会直接计入合计
 * - 失败行与重复跳过明细全程可见，绝不静默丢弃
 */
export function ImportWizardDialog({
  open,
  onClose,
  existingEntries,
  initialDroppedFile,
  onConsumedDroppedFile,
  onImported,
  onGoToPending,
}: ImportWizardDialogProps) {
  const { info } = useWorkspace();
  const [step, setStep] = useState<Step>(1);
  const [fileName, setFileName] = useState("");
  const [fileSizeBytes, setFileSizeBytes] = useState(0);
  const [csvText, setCsvText] = useState("");
  const [table, setTable] = useState<ParsedCsvTable | null>(null);
  const [mapping, setMapping] = useState<ImportMapping>(() => guessImportMapping([]));
  const [detection, setDetection] = useState<CSVDetectionResult | null>(null);
  const [pairSuggestions, setPairSuggestions] = useState<ImportPairSuggestion[]>([]);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [liveMessage, setLiveMessage] = useState("");
  const bodyRef = useRef<HTMLDivElement | null>(null);

  // 换步后主内容区回到顶部：页脚按钮常驻，用户可能滚到中途就点「生成预览」，新步骤不该从页底开始
  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 });
  }, [step]);

  const resetState = useCallback(() => {
    setStep(1);
    setFileName("");
    setFileSizeBytes(0);
    setCsvText("");
    setTable(null);
    setMapping(guessImportMapping([]));
    setDetection(null);
    setPairSuggestions([]);
    setPreview(null);
    setResult(null);
    setError("");
    setLiveMessage("");
  }, []);

  useEffect(() => {
    if (!open) return;
    setLiveMessage("已打开账单导入向导，第 1 步：选择或拖放 CSV / Excel (.xlsx) 文件");
  }, [open]);

  const handleClose = () => {
    if (busy) return;
    resetState();
    onClose();
  };

  const applyResolution = useCallback(
    (name: string, sizeBytes: number, res: SpreadsheetImportResolution) => {
      if (!res.ok) {
        setDetection(null);
        setError(res.error);
        setLiveMessage(`文件校验未通过：${res.error}`);
        return;
      }
      setDetection(res.detection);
      setError("");
      setFileName(name);
      setFileSizeBytes(sizeBytes);
      setCsvText(res.validation.text);
      setTable(res.validation.table);
      setMapping(res.mapping);
      setPreview(null);
      setPairSuggestions([]);
      setResult(null);
      setStep(2);
      setLiveMessage(
        `已读取「${name}」，共 ${res.validation.table.rows.length} 条数据行，进入第 2 步：列映射`,
      );
    },
    [],
  );

  const processCsvTextWithDetection = useCallback(
    async (name: string, sizeBytes: number, rawText: string) => {
      const res = await resolveSpreadsheetImportInput({
        fileName: name,
        fileSize: sizeBytes,
        rawText,
      });
      applyResolution(name, sizeBytes, res);
    },
    [applyResolution],
  );

  useEffect(() => {
    if (!open || !initialDroppedFile) return;
    setBusy(true);
    void resolveSpreadsheetImportInput({
      fileName: initialDroppedFile.fileName,
      fileSize: initialDroppedFile.fileSize,
      rawText: initialDroppedFile.content,
      spreadsheetBase64: initialDroppedFile.spreadsheetBase64,
    })
      .then((res) => {
        applyResolution(initialDroppedFile.fileName, initialDroppedFile.fileSize, res);
      })
      .finally(() => {
        setBusy(false);
        onConsumedDroppedFile?.();
      });
  }, [open, initialDroppedFile, applyResolution, onConsumedDroppedFile]);

  const handleSelectFile = async (candidate: File | null) => {
    if (!candidate) return;
    setError("");
    setBusy(true);
    try {
      if (isSpreadsheetXlsxFile(candidate)) {
        const xlsxCheck = validateXlsxFile(candidate);
        if (!xlsxCheck.ok) {
          setDetection(null);
          setError(xlsxCheck.error);
          setLiveMessage(`文件校验未通过：${xlsxCheck.error}`);
          return;
        }
        const spreadsheetBase64 = await fileToRawBase64(candidate);
        const res = await resolveSpreadsheetImportInput({
          fileName: candidate.name,
          fileSize: candidate.size,
          spreadsheetBase64,
        });
        applyResolution(candidate.name, candidate.size, res);
        return;
      }

      const check = await validateCsvFile(candidate);
      if (!check.ok) {
        setDetection(null);
        setError(check.error);
        setLiveMessage(`文件校验未通过：${check.error}`);
        return;
      }
      await processCsvTextWithDetection(candidate.name, candidate.size, check.text);
    } catch (e) {
      const msg = formatImporterError(e);
      setError(msg);
      setLiveMessage(msg);
    } finally {
      setBusy(false);
    }
  };

  const handleUseSample = () => {
    void processCsvTextWithDetection("示例账单-2026-11.csv", SAMPLE_IMPORT_CSV.length, SAMPLE_IMPORT_CSV);
  };

  const handleGeneratePreview = async () => {
    const mappingErr = validateMappingSelection(mapping);
    if (mappingErr) {
      setError(mappingErr);
      setLiveMessage(mappingErr);
      return;
    }
    setBusy(true);
    setError("");
    setLiveMessage("正在校验数据行并生成导入预览…");
    try {
      const nextPreview = await executeImportPreview({
        csvText,
        mapping,
        existingEntries,
        dataset: info?.dataset,
      });
      const pairs = nextPreview.drafts.length > 1
        ? await Importer.suggestPairs(nextPreview.drafts).catch(() => [])
        : [];
      setPreview(nextPreview);
      setPairSuggestions(pairs ?? []);
      setStep(3);
      const counts = summarizePreviewCounts(nextPreview);
      setLiveMessage(
        `预览已生成：可导入 ${counts.importableCount} 笔待确认，失败 ${counts.failureCount} 行，将跳过 ${counts.duplicateCount} 条重复`,
      );
    } catch (e) {
      const msg = formatImporterError(e);
      setError(msg);
      setLiveMessage(`生成预览失败：${msg}`);
    } finally {
      setBusy(false);
    }
  };

  const handleCommit = async () => {
    if (!preview || busy) return;
    setBusy(true);
    setError("");
    setLiveMessage("正在将预览批次提交至待确认队列…");
    try {
      const nextResult = await executeImportCommit({
        preview,
        dataset: info?.dataset,
      });
      setResult(nextResult);
      setStep(4);
      setLiveMessage(
        `导入已提交：新增 ${nextResult.imported} 笔待确认，已跳过 ${nextResult.duplicates} 条重复`,
      );
      onImported?.(nextResult);
    } catch (e) {
      const msg = formatImporterError(e);
      setError(msg);
      setLiveMessage(`提交导入失败：${msg}`);
    } finally {
      setBusy(false);
    }
  };

  const mappingInvalid = step === 2 && validateMappingSelection(mapping) != null;
  const noDraftsToCommit = step === 3 && (!preview || preview.drafts.length === 0);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && handleClose()}>
      <DialogContent
        size="lg"
        preventOutsideClose={step === 2 || step === 3 || busy}
        className="flex max-h-[min(780px,calc(100vh-2rem))] w-full flex-col gap-0 overflow-hidden p-0 max-sm:pb-0"
        data-testid="import-wizard-dialog"
      >
        <div className="sr-only" aria-live="polite" aria-atomic="true" data-testid="import-wizard-live">
          {liveMessage}
        </div>

        <DialogHeader className="shrink-0 border-b px-5 py-4 pr-12 max-md:px-4 max-md:py-3 max-md:pr-12">
          <DialogTitle className="text-base font-semibold">导入 CSV / Excel 账单</DialogTitle>
          <DialogDescription className="text-xs">
            <span className="max-md:hidden">四步核对流程：选文件 → 列映射 → 预览 → 提交结果。</span>
            导入的账全部进入待确认队列，不会直接计入合计。
          </DialogDescription>
        </DialogHeader>

        {/* 四步进度导航条 */}
        <nav aria-label="导入步骤" className="shrink-0 border-b bg-muted/15 px-5 py-2.5 max-md:px-4">
          <ol className="flex flex-wrap items-center gap-2 text-xs">
            {STEP_LABELS.map((item, idx) => {
              const active = step === item.step;
              const completed = step > item.step;
              return (
                <li
                  key={item.step}
                  aria-current={active ? "step" : undefined}
                  className={cn(
                    "flex items-center gap-1.5",
                    active ? "font-semibold text-foreground" : completed ? "text-positive" : "text-muted-foreground",
                  )}
                >
                  <span
                    className={cn(
                      "num grid size-5 place-items-center rounded-full border text-[11px]",
                      active && "border-info bg-info-bg text-info-text",
                      completed && "border-positive/40 bg-positive-bg text-positive",
                    )}
                  >
                    {item.step}
                  </span>
                  <span className={cn(!active && "max-md:sr-only")}>{item.label}</span>
                  {idx < STEP_LABELS.length - 1 && (
                    <ChevronRight className="size-3 text-muted-foreground" aria-hidden="true" />
                  )}
                </li>
              );
            })}
          </ol>
        </nav>

        {/* 主内容区 */}
        <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto p-5 max-md:overscroll-contain max-md:p-4">
          {error && (
            <div
              className="mb-4 flex items-start gap-2 rounded-lg border border-negative/40 bg-negative-bg px-3.5 py-2.5 text-xs text-negative"
              role="alert"
              data-testid="import-error-alert"
            >
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {step === 1 && (
            <ImportStepFile
              busy={busy}
              onSelectFile={handleSelectFile}
              onUseSampleCsv={handleUseSample}
            />
          )}

          {step === 2 && table && (
            <ImportStepMapping
              fileName={fileName}
              fileSizeBytes={fileSizeBytes}
              table={table}
              mapping={mapping}
              detection={detection}
              onChangeMapping={(next) => {
                setMapping(next);
                setError("");
              }}
              onResetFile={() => {
                resetState();
                setLiveMessage("已返回第 1 步，请重新选择 CSV 文件");
              }}
            />
          )}

          {step === 3 && preview && (
            <ImportStepPreview preview={preview} pairSuggestions={pairSuggestions} />
          )}

          {step === 4 && result && (
            <ImportStepResult
              result={result}
              onImportAnother={() => {
                resetState();
                setLiveMessage("已重置向导，可继续选择下一个 CSV 文件");
              }}
              onGoToPending={() => {
                const committed = result;
                resetState();
                onGoToPending?.(committed);
              }}
            />
          )}
        </div>

        {/* 底部操作栏（第 4 步动作已收口在结果页内） */}
        {step !== 4 && (
          <DialogFooter className="shrink-0 flex-row items-center justify-between border-t bg-popover px-5 py-3 max-md:flex-wrap max-md:gap-2 max-md:px-4 max-md:pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:justify-between">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="max-md:order-2 max-md:h-10 max-md:flex-1"
              disabled={busy || step === 1}
              data-testid="import-prev-btn"
              onClick={() => {
                setError("");
                const prev = Math.max(1, step - 1) as Step;
                setStep(prev);
                setLiveMessage(`已返回第 ${prev} 步`);
              }}
            >
              <ChevronLeft className="size-4" aria-hidden="true" />
              上一步
            </Button>

            <div className="flex items-center gap-2 max-md:contents">
              <Button type="button" variant="outline" size="sm" className="max-md:order-3 max-md:h-10 max-md:flex-1" disabled={busy} onClick={handleClose}>
                取消
              </Button>
              {step === 2 && (
                <Button
                  type="button"
                  size="sm"
                  className="max-md:order-1 max-md:h-10 max-md:basis-full"
                  disabled={busy || mappingInvalid}
                  aria-busy={busy}
                  data-testid="import-generate-preview-btn"
                  onClick={() => void handleGeneratePreview()}
                >
                  {busy && <Clock className="size-3.5" aria-hidden="true" />}
                  {busy ? "正在生成预览…" : "生成预览"}
                </Button>
              )}
              {step === 3 && (
                <Button
                  type="button"
                  size="sm"
                  className="max-md:order-1 max-md:h-10 max-md:basis-full"
                  disabled={busy || noDraftsToCommit}
                  aria-busy={busy}
                  data-testid="import-commit-btn"
                  onClick={() => void handleCommit()}
                >
                  {busy && <Clock className="size-3.5" aria-hidden="true" />}
                  {busy ? "正在提交…" : "提交导入（全部入待确认）"}
                </Button>
              )}
            </div>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
