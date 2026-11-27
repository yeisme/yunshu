import { useId } from "react";
import { AlertCircle, CheckCircle2, FileText } from "lucide-react";
import type { CSVDetectionResult, ImportMapping } from "@/mygo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  MAPPING_FIELDS,
  validateMappingSelection,
  type MappingKey,
  type ParsedCsvTable,
} from "@/lib/import-preview";

export interface ImportStepMappingProps {
  fileName: string;
  fileSizeBytes: number;
  table: ParsedCsvTable;
  mapping: ImportMapping;
  detection?: CSVDetectionResult | null;
  onChangeMapping: (next: ImportMapping) => void;
  onResetFile: () => void;
}

/** Step 2：列映射（自动猜测表头，可手动修改，含重复/缺列校验与前 5 行原文对照） */
export function ImportStepMapping({
  fileName,
  fileSizeBytes,
  table,
  mapping,
  detection,
  onChangeMapping,
  onResetFile,
}: ImportStepMappingProps) {
  const baseId = useId();
  const mappingError = validateMappingSelection(mapping);
  const sampleRows = table.rows.slice(0, 5);

  // 统计每个 CSV 列被映射到了哪些目标字段，便于高亮冲突与已映射列
  const mappedTargetsOfCol = new Map<string, string[]>();
  for (const field of MAPPING_FIELDS) {
    const col = mapping[field.key];
    if (!col) continue;
    mappedTargetsOfCol.set(col, [...(mappedTargetsOfCol.get(col) ?? []), field.label]);
  }

  const updateField = (key: MappingKey, value: string) => {
    onChangeMapping({
      ...mapping,
      [key]: value === "__none" ? "" : value,
    });
  };

  return (
    <div className="flex flex-col gap-5" data-testid="import-step-2">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/20 px-3.5 py-2.5 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <FileText className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
          <span className="truncate font-medium text-foreground">{fileName}</span>
          <span className="num shrink-0 text-muted-foreground">
            {fileSizeBytes > 0 ? `${Math.max(1, Math.ceil(fileSizeBytes / 1024))} KiB` : "示例文件"} · 共 {table.rows.length} 条数据行
          </span>
          {detection && detection.template !== "generic" && (
            <Badge variant="outline" className="h-5 border-info/35 bg-info-bg px-1.5 text-[11px] text-info-text">
              已识别：{detection.label}
              {detection.skipped_lines > 0 ? ` · 跳过 ${detection.skipped_lines} 行账单说明` : ""}
            </Badge>
          )}
        </div>
        <Button type="button" size="xs" variant="ghost" className="max-md:ml-auto max-md:h-8" onClick={onResetFile} data-testid="import-reselect-btn">
          重新选文件
        </Button>
      </div>

      {mappingError && (
        <div
          className="flex items-start gap-2 rounded-lg border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative"
          role="alert"
          data-testid="import-mapping-error"
        >
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>{mappingError}</span>
        </div>
      )}

      <section aria-label="字段映射配置" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">列映射（已按表头自动匹配）</h3>
          <span className="text-xs text-muted-foreground">带 * 为必需列；同一 CSV 列只能映射到一个字段</span>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          {MAPPING_FIELDS.map((field) => {
            const selectedCol = mapping[field.key];
            const selectId = `${baseId}-${field.key}`;
            const conflictCount = selectedCol ? (mappedTargetsOfCol.get(selectedCol)?.length ?? 0) : 0;
            const isDuplicate = conflictCount > 1;
            const isMissingRequired = field.required && !selectedCol;

            return (
              <div
                key={field.key}
                className={cn(
                  "flex flex-col gap-1.5 rounded-lg border p-2.5",
                  (isDuplicate || isMissingRequired) && "border-negative/50 bg-negative-bg/50",
                )}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <label htmlFor={selectId} className="text-xs font-medium text-foreground">
                    {field.label}
                    {field.required && <span className="text-negative"> *</span>}
                  </label>
                  {isDuplicate ? (
                    <Badge variant="outline" className="h-5 border-negative/40 px-1.5 text-[11px] text-negative">
                      重复映射
                    </Badge>
                  ) : selectedCol ? (
                    <Badge variant="outline" className="h-5 border-positive/30 bg-positive-bg px-1.5 text-[11px] text-positive">
                      <CheckCircle2 className="mr-0.5 size-3" aria-hidden="true" />
                      已匹配
                    </Badge>
                  ) : (
                    <span className="text-[11px] text-muted-foreground">{field.required ? "必选" : "可空"}</span>
                  )}
                </div>

                <Select value={selectedCol || "__none"} onValueChange={(v) => updateField(field.key, v)}>
                  <SelectTrigger
                    id={selectId}
                    size="sm"
                    className="h-8 w-full bg-background text-xs max-md:h-10"
                    aria-label={`${field.label}映射列`}
                    aria-invalid={isDuplicate || isMissingRequired}
                    data-testid={`mapping-select-${field.key}`}
                  >
                    <SelectValue placeholder="未映射" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none" className="text-xs text-muted-foreground">
                      未映射
                    </SelectItem>
                    {table.headers.map((header) => (
                      <SelectItem key={header} value={header} className="text-xs">
                        {header}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <span className="truncate text-[11px] text-muted-foreground" title={field.hint}>
                  {field.hint}
                </span>
              </div>
            );
          })}
        </div>
      </section>

      <section aria-label="原始 CSV 样本行" className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">原始文件样本（前 {sampleRows.length} 行）</h3>
          <span className="num text-xs text-muted-foreground">共 {table.headers.length} 列</span>
        </div>
        {/* 手机：原始 CSV 样本是列数不定的二维网格（表头下标注映射去向，要跨行对照），拆成卡片会丢掉对照关系，
            所以保留为设计过的横滑条（data-mobile-scroll）；滑条本体不超出视口，边缘露出半列暗示可滑 */}
        <div
          data-mobile-scroll="import-csv-sample"
          className="overflow-x-auto rounded-lg border max-md:overscroll-x-contain max-md:[scrollbar-width:none]"
        >
          <table className="w-full text-xs max-md:w-max max-md:min-w-full">
            <thead>
              <tr className="border-b bg-muted/40">
                <th className="w-12 px-2.5 py-2 text-left font-medium whitespace-nowrap text-muted-foreground">行</th>
                {table.headers.map((header) => {
                  const targets = mappedTargetsOfCol.get(header) ?? [];
                  return (
                    <th key={header} className="px-2.5 py-2 text-left font-medium whitespace-nowrap text-foreground">
                      <div className="flex flex-col gap-0.5">
                        <span>{header}</span>
                        <span className="text-[11px] font-normal text-muted-foreground">
                          {targets.length > 0 ? `→ ${targets.join(" / ")}` : "未映射"}
                        </span>
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y">
              {sampleRows.map((row, idx) => (
                <tr key={idx}>
                  <td className="num px-2.5 py-2 text-muted-foreground">{table.rowLineNumbers[idx] ?? idx + 2}</td>
                  {table.headers.map((_, colIdx) => (
                    <td key={colIdx} className="max-w-44 truncate px-2.5 py-2 text-foreground">
                      {row[colIdx] || "—"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
