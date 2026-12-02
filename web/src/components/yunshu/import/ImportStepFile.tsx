import { useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { FileSpreadsheet, FileUp, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { MAX_CSV_BYTES } from "@/lib/import-preview";
import { useIsMobile } from "@/lib/use-mobile";

export interface ImportStepFileProps {
  busy: boolean;
  onSelectFile: (file: File | null) => void | Promise<void>;
  onUseSampleCsv: () => void;
}

/** Step 1：选文件（拖放区 + 点击 + 键盘 Enter/Space 打开文件选择） */
export function ImportStepFile({ busy, onSelectFile, onUseSampleCsv }: ImportStepFileProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  // 手机没有「拖放 / 回车」：文案只说点按；拖放区缩矮、按钮 40px
  const isMobile = useIsMobile();

  const openPicker = () => {
    if (busy) return;
    if (inputRef.current) {
      inputRef.current.value = "";
      inputRef.current.click();
    }
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    void onSelectFile(event.target.files?.[0] ?? null);
  };

  const handleDragOver = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (!dragging) setDragging(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setDragging(false);
    if (busy) return;
    const dropped = event.dataTransfer.files?.[0] ?? null;
    void onSelectFile(dropped);
  };

  return (
    <div className="flex flex-col gap-4" data-testid="import-step-1">
      {/* 隐藏原生 file input，置于 button 之外防止嵌套交互元素 */}
      <input
        ref={inputRef}
        type="file"
        accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        tabIndex={-1}
        aria-hidden="true"
        className="sr-only"
        data-testid="import-file-input"
        onChange={handleFileChange}
      />

      <button
        type="button"
        disabled={busy}
        data-testid="import-dropzone"
        aria-label="拖入或点击选择 CSV 或微信 Excel (.xlsx) 账单文件，按回车或空格键打开文件选择"
        onClick={openPicker}
        onDragEnter={handleDragOver}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          "flex min-h-60 w-full flex-col items-center justify-center gap-3 rounded-xl border border-dashed px-6 py-8 text-center transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 max-md:min-h-48 max-md:px-4 max-md:py-6",
          dragging
            ? "border-info bg-info-bg text-foreground"
            : "border-border bg-muted/20 hover:border-foreground/30 hover:bg-muted/35",
        )}
      >
        <span
          className={cn(
            "grid size-11 place-items-center rounded-full",
            dragging ? "bg-info-bg text-info-text" : "bg-muted text-muted-foreground",
          )}
        >
          <FileUp className="size-5" strokeWidth={1.75} aria-hidden="true" />
        </span>

        <div className="flex flex-col gap-1">
          <span className="text-sm font-semibold text-foreground">
            {dragging
              ? "松开以读取账单文件"
              : isMobile
                ? "点按选择 CSV 或 Excel 账单文件"
                : "拖入 CSV 或微信 Excel (.xlsx) 账单，或按 Enter / 点击选择"}
          </span>
          <span className="num text-xs text-muted-foreground">
            支持微信(.csv/.xlsx)、支付宝、招行/工行/建行/中行、Apple Card、Wise、Stripe；单文件上限 {Math.round(MAX_CSV_BYTES / (1024 * 1024))} MiB
          </span>
        </div>

        <span className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground max-md:h-10 max-md:px-4">
          <Upload className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          选择 CSV / Excel 文件
        </span>
      </button>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-4 py-3 text-xs">
        <div className="flex flex-col gap-0.5">
          <span className="font-medium text-foreground">导入规则说明</span>
          <span className="text-muted-foreground">
            必需列：交易日期、金额、商户；导入的账会先进入待确认队列，不会直接计入合计。
          </span>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="max-md:h-10 max-md:w-full"
          disabled={busy}
          data-testid="import-use-sample-btn"
          onClick={onUseSampleCsv}
        >
          <FileSpreadsheet className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
          载入示例账单 CSV
        </Button>
      </div>
    </div>
  );
}
