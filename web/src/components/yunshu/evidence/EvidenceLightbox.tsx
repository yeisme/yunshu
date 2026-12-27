import { useCallback, useEffect, useState, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight, Download, FileText, ShieldCheck, Trash2 } from "@/lib/ink-icons";
import { ZoomIn, ZoomOut } from "lucide-react";
import type { AttachmentItem } from "@/mygo";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import {
  evidenceRoleLabel,
  formatEvidenceError,
  formatEvidenceSize,
  readEntityEvidenceDataURL,
  removeEntityEvidence,
  shortSha256Digest,
} from "./evidence-service";

export interface EvidenceLightboxProps {
  open: boolean;
  items: AttachmentItem[];
  index: number;
  dataset?: string | null;
  onIndexChange: (nextIndex: number) => void;
  onClose: () => void;
  onRemoved?: (removed: AttachmentItem) => void;
}

/**
 * 凭证全屏预览弹窗（Lightbox）：
 * - 支持 Esc 关闭、←/→ 上下张切换、1x / 2x 缩放切换
 * - 展示「已清除 EXIF/GPS」、SHA-256 摘要、文件大小、凭证类型与说明
 * - 软删墓碑确认流（Attachments.Remove）
 */
export function EvidenceLightbox({
  open,
  items,
  index,
  dataset,
  onIndexChange,
  onClose,
  onRemoved,
}: EvidenceLightboxProps) {
  const safeIndex = items.length > 0 ? Math.min(Math.max(0, index), items.length - 1) : 0;
  const item = items[safeIndex] ?? null;

  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  useEffect(() => {
    setZoomed(false);
    setConfirmingRemove(false);
    setRemoveError(null);
  }, [item?.link_id, open]);

  useEffect(() => {
    if (!open || !item) {
      setDataUrl(null);
      setLoadError(null);
      return;
    }
    let alive = true;
    setLoading(true);
    setLoadError(null);
    readEntityEvidenceDataURL(item.link_id, false, dataset).then(
      (res) => {
        if (alive) {
          setDataUrl(res.data_url);
          setLoading(false);
        }
      },
      (err) => {
        if (alive) {
          setDataUrl(null);
          setLoadError(formatEvidenceError(err, "读取凭证原图"));
          setLoading(false);
        }
      },
    );
    return () => {
      alive = false;
    };
  }, [open, item?.link_id, dataset]);

  const canPrev = items.length > 1 && safeIndex > 0;
  const canNext = items.length > 1 && safeIndex < items.length - 1;

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "ArrowLeft" && canPrev) {
        e.preventDefault();
        onIndexChange(safeIndex - 1);
      } else if (e.key === "ArrowRight" && canNext) {
        e.preventDefault();
        onIndexChange(safeIndex + 1);
      }
    },
    [canPrev, canNext, onIndexChange, safeIndex],
  );

  const handleConfirmRemove = async () => {
    if (!item || removing) return;
    setRemoving(true);
    setRemoveError(null);
    try {
      const removed = await removeEntityEvidence(item.link_id, dataset);
      setConfirmingRemove(false);
      onRemoved?.(removed);
      if (items.length <= 1) {
        onClose();
      } else if (safeIndex >= items.length - 1) {
        onIndexChange(Math.max(0, safeIndex - 1));
      }
    } catch (err) {
      setRemoveError(formatEvidenceError(err, "移除凭证"));
    } finally {
      setRemoving(false);
    }
  };

  if (!item) return null;

  const isPdf = item.mime_type === "application/pdf";

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        size="lg"
        onKeyDown={handleKeyDown}
        data-testid="evidence-lightbox-dialog"
        className="flex max-h-[calc(100vh-2rem)] flex-col gap-0 overflow-hidden p-0 max-sm:pb-[env(safe-area-inset-bottom)]"
      >
        <DialogHeader className="shrink-0 border-b px-5 py-3.5 pr-12">
          <DialogTitle className="flex min-w-0 items-center gap-2 text-sm font-semibold">
            <span className="truncate">{item.caption || item.orig_filename || "凭证预览"}</span>
            {items.length > 1 && (
              <span className="num shrink-0 text-xs font-normal text-muted-foreground">
                {safeIndex + 1} / {items.length}
              </span>
            )}
          </DialogTitle>
          <DialogDescription className="flex flex-wrap items-center gap-1.5 text-2xs">
            <span className="inline-flex items-center rounded border border-border bg-muted/50 px-1.5 py-0.5 font-medium text-foreground">
              {evidenceRoleLabel(item.role)}
            </span>
            <span className="num text-muted-foreground">{formatEvidenceSize(item.byte_size)}</span>
            {item.width && item.height && (
              <span className="num text-muted-foreground">
                {item.width} × {item.height}
              </span>
            )}
            <span className="num font-mono text-muted-foreground">
              SHA-256 {shortSha256Digest(item.sha256, 10)}
            </span>
            {item.exif_stripped && (
              <span className="inline-flex items-center gap-1 rounded border border-positive/30 bg-positive-bg px-1.5 py-0.5 text-positive">
                <ShieldCheck className="size-3" aria-hidden="true" />
                已清除 EXIF/GPS
              </span>
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4">
          {loading ? (
            <Skeleton className="h-64 w-full rounded-lg" />
          ) : loadError ? (
            <p role="alert" className="rounded-lg border border-negative/40 bg-negative-bg px-3 py-3 text-xs text-negative">
              {loadError}
            </p>
          ) : isPdf ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-border bg-muted/30 px-4 py-10 text-center">
              <div className="grid size-12 place-items-center rounded-xl border border-border bg-card text-foreground">
                <FileText className="size-6" strokeWidth={1.75} aria-hidden="true" />
              </div>
              <div className="flex flex-col gap-1">
                <p className="text-sm font-medium text-foreground">{item.orig_filename || "PDF 凭证文档"}</p>
                <p className="num text-xs text-muted-foreground">
                  PDF 文档 · {formatEvidenceSize(item.byte_size)} · SHA-256 {shortSha256Digest(item.sha256, 12)}
                </p>
              </div>
              {dataUrl && (
                <a
                  href={dataUrl}
                  download={item.orig_filename || "evidence.pdf"}
                  className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Download className="size-3.5" aria-hidden="true" />
                  下载 / 查看 PDF
                </a>
              )}
            </div>
          ) : dataUrl ? (
            <div className="overflow-auto rounded-lg border border-border bg-muted/40 p-2">
              <img
                src={dataUrl}
                alt={item.caption || item.orig_filename || "凭证图片"}
                className={
                  zoomed
                    ? "mx-auto max-w-none cursor-zoom-out rounded object-contain"
                    : "mx-auto max-h-[54vh] w-full cursor-zoom-in rounded object-contain"
                }
                style={zoomed ? { width: "160%" } : undefined}
                onClick={() => setZoomed((z) => !z)}
              />
            </div>
          ) : null}

          {removeError && (
            <p role="alert" className="rounded-md border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative">
              {removeError}
            </p>
          )}

          {confirmingRemove && (
            <div
              role="alertdialog"
              aria-label="确认移除凭证"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-negative/40 bg-negative-bg px-3 py-2.5 text-xs"
            >
              <span className="text-negative">
                移除后将标记为软删除（保留审计记录），确认移除该凭证？
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={removing}
                  onClick={() => setConfirmingRemove(false)}
                >
                  取消
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="destructive"
                  disabled={removing}
                  data-testid="evidence-remove-confirm"
                  onClick={() => void handleConfirmRemove()}
                >
                  {removing ? "正在移除…" : "确认移除"}
                </Button>
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="shrink-0 flex-row items-center justify-between gap-2 border-t bg-popover px-5 py-3">
          <div className="flex items-center gap-1.5">
            {items.length > 1 && (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!canPrev}
                  aria-label="上一张凭证"
                  onClick={() => onIndexChange(safeIndex - 1)}
                  className="max-md:h-9"
                >
                  <ChevronLeft className="size-4" aria-hidden="true" />
                  <span className="max-sm:sr-only">上一张</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!canNext}
                  aria-label="下一张凭证"
                  onClick={() => onIndexChange(safeIndex + 1)}
                  className="max-md:h-9"
                >
                  <span className="max-sm:sr-only">下一张</span>
                  <ChevronRight className="size-4" aria-hidden="true" />
                </Button>
              </>
            )}
            {!isPdf && dataUrl && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setZoomed((z) => !z)}
                aria-pressed={zoomed}
                className="max-md:h-9"
              >
                {zoomed ? <ZoomOut className="size-3.5" aria-hidden="true" /> : <ZoomIn className="size-3.5" aria-hidden="true" />}
                {zoomed ? "适应视图" : "放大"}
              </Button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={confirmingRemove || removing}
              data-testid="evidence-remove-trigger"
              onClick={() => setConfirmingRemove(true)}
              className="text-negative hover:text-negative max-md:h-9"
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
              移除凭证
            </Button>
            <Button type="button" size="sm" onClick={onClose} className="max-md:h-9">
              关闭
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
