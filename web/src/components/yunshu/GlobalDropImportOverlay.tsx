import { useEffect, useRef, useState } from "react";
import { FileUp } from "lucide-react";
import { EVENT_OPEN_IMPORT, stashDroppedCsv } from "@/lib/shortcuts";

function isFileDrag(e: DragEvent): boolean {
  const types = e.dataTransfer?.types;
  if (!types) return false;
  return Array.from(types).includes("Files");
}

/**
 * 全局窗口 .csv 拖放覆盖层：在任意页面拖入 CSV 账单时呼出静默提示层，
 * 松手后读取文件并跳转 / 唤起账本导入向导。
 */
export function GlobalDropImportOverlay() {
  const [dragging, setDragging] = useState(false);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    const onDragEnter = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setDragging(true);
    };

    const onDragOver = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };

    const onDragLeave = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setDragging(false);
      }
    };

    const onDrop = async (e: DragEvent) => {
      dragDepthRef.current = 0;
      setDragging(false);
      if (!isFileDrag(e)) return;
      const files = Array.from(e.dataTransfer?.files ?? []);
      const csvFile = files.find((f) => /\.csv$/i.test(f.name) || f.type === "text/csv");
      if (!csvFile) return;
      e.preventDefault();
      try {
        const content = await csvFile.text();
        const payload = {
          fileName: csvFile.name,
          fileSize: csvFile.size,
          content,
        };
        stashDroppedCsv(payload);
        sessionStorage.setItem("yunshu.openImport", "1");
        window.dispatchEvent(new CustomEvent(EVENT_OPEN_IMPORT, { detail: payload }));
        if (location.hash.replace(/^#/, "") !== "/ledger") {
          location.hash = "/ledger";
        }
      } catch {
        // ignore read error
      }
    };

    const onWindowBlur = () => {
      dragDepthRef.current = 0;
      setDragging(false);
    };

    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, []);

  if (!dragging) return null;

  return (
    <div
      data-testid="global-drop-import-overlay"
      className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-background/85 p-6 backdrop-blur-sm"
    >
      <div className="flex max-w-md flex-col items-center gap-3 rounded-xl border border-dashed border-primary/60 bg-card px-8 py-8 text-center">
        <div className="grid size-12 place-items-center rounded-full bg-muted text-primary">
          <FileUp className="size-6" strokeWidth={1.75} aria-hidden="true" />
        </div>
        <div className="flex flex-col gap-1">
          <p className="text-base font-semibold text-foreground">松手导入 CSV 账单</p>
          <p className="text-xs text-muted-foreground">
            自动识别微信、支付宝、招行等账单表头；导入后先进入待确认队列，不会直接改统计。
          </p>
        </div>
      </div>
    </div>
  );
}
