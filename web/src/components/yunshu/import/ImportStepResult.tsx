import { CheckCircle2, RotateCcw, ArrowRight } from "@/lib/ink-icons";
import { FileWarning } from "lucide-react";
import type { ImportResult } from "@/mygo";
import { Button } from "@/components/ui/button";
import { FailureReasonTable, PreviewCountCard } from "@/components/yunshu/import/ImportStepPreview";

export interface ImportStepResultProps {
  result: ImportResult;
  onGoToPending: () => void;
  onImportAnother: () => void;
}

/** Step 4：提交结果（三类计数 + 「已跳过 N 条重复」+ 失败行保留 + 「去处理待确认」跳转） */
export function ImportStepResult({ result, onGoToPending, onImportAnother }: ImportStepResultProps) {
  return (
    <div className="flex flex-col gap-5 py-2" data-testid="import-step-4">
      <div className="flex flex-col items-center gap-2 text-center">
        <span className="grid size-11 place-items-center rounded-full bg-positive-bg text-positive">
          <CheckCircle2 className="size-6" strokeWidth={1.75} aria-hidden="true" />
        </span>
        <h3 className="text-base font-semibold text-foreground">导入已提交至待确认队列</h3>
        <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
          本次新导入 <strong className="num font-semibold text-foreground">{result.imported}</strong> 笔待确认账目；
          <strong className="num font-semibold text-foreground">已跳过 {result.duplicates} 条重复</strong>。
          导入的账不会直接计入合计，请在待确认队列核对后确认。
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <PreviewCountCard
          label="已导入（待确认）"
          value={result.imported}
          tone={result.imported > 0 ? "positive" : "neutral"}
          hint="已进入待确认队列"
          testId="result-count-imported"
        />
        <PreviewCountCard
          label="已跳过重复"
          value={result.duplicates}
          tone={result.duplicates > 0 ? "warning" : "neutral"}
          hint={`已跳过 ${result.duplicates} 条重复`}
          testId="result-count-duplicates"
        />
        <PreviewCountCard
          label="失败未导入"
          value={result.failure_report.length}
          tone={result.failure_report.length > 0 ? "negative" : "neutral"}
          hint={result.failure_report.length > 0 ? "请修正原行后重导" : "无失败行"}
          testId="result-count-failures"
        />
      </div>

      {result.failure_report.length > 0 && (
        <section aria-label="未导入失败行" className="flex flex-col gap-2">
          <h4 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <FileWarning className="size-3.5 text-negative" aria-hidden="true" />
            以下 {result.failure_report.length} 行未导入（可修改原文件后重新导入）
          </h4>
          <FailureReasonTable failures={result.failure_report} />
        </section>
      )}

      {/* 手机：两个按钮整行堆叠，主操作「去处理待确认」在上（flex-col-reverse） */}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-4 max-md:flex-col-reverse max-md:items-stretch">
        <Button type="button" variant="outline" size="sm" className="max-md:h-10" onClick={onImportAnother} data-testid="import-another-btn">
          <RotateCcw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          继续导入其他 CSV
        </Button>
        <Button type="button" size="sm" className="max-md:h-10" onClick={onGoToPending} data-testid="import-go-to-pending-btn">
          去处理待确认
          <ArrowRight className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
