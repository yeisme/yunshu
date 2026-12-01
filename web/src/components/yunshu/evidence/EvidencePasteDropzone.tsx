import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
} from "react";
import { AlertCircle, CheckCircle2, Paperclip, Upload } from "lucide-react";
import type { AttachmentItem } from "@/mygo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  attachEntityEvidence,
  DROPZONE_EVIDENCE_ROLES,
  EVIDENCE_ACCEPT_ATTR,
  EVIDENCE_MAX_BYTES,
  evidenceRoleLabel,
  extractEvidenceFiles,
  fileToBase64,
  formatEvidenceError,
  isRealDataset,
  validateEvidenceFile,
  type EvidenceMimeType,
  type EvidenceRole,
} from "./evidence-service";

const HEIC_EXT_RE = /\.(heic|heif)$/i;
const HEIC_MIME_SET = new Set(["image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence"]);

export const EVIDENCE_DROPZONE_ACCEPT = `${EVIDENCE_ACCEPT_ATTR},.heic,.heif,image/heic,image/heif`;

export function resolveHeicMimeType(file: { type?: string | null; name?: string | null }): string | null {
  const rawMime = (file.type ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (HEIC_MIME_SET.has(rawMime)) {
    return rawMime === "image/heif" || rawMime === "image/heif-sequence" ? "image/heif" : "image/heic";
  }
  const name = (file.name ?? "").trim();
  if (HEIC_EXT_RE.test(name)) {
    return /\.heif$/i.test(name) ? "image/heif" : "image/heic";
  }
  return null;
}

export function validateDropzoneEvidenceFile(file: {
  size: number;
  type?: string | null;
  name?: string | null;
}): { ok: true; mimeType: EvidenceMimeType; uploadMimeType: string } | { ok: false; error: string } {
  const heicMime = resolveHeicMimeType(file);
  if (heicMime) {
    if (!Number.isFinite(file.size) || file.size <= 0) {
      return { ok: false, error: "文件内容为空，无法上传" };
    }
    if (file.size > EVIDENCE_MAX_BYTES) {
      return { ok: false, error: "文件超过 20 MiB 上限，请压缩后再试" };
    }
    return { ok: true, mimeType: "image/jpeg", uploadMimeType: heicMime };
  }
  const res = validateEvidenceFile(file);
  if (!res.ok) return res;
  return { ok: true, mimeType: res.mimeType, uploadMimeType: res.mimeType };
}

export interface QueuedEvidenceInput {
  file: File;
  mimeType: EvidenceMimeType;
  role: EvidenceRole;
  caption: string;
}

export interface EvidencePasteDropzoneProps {
  /** 实模式或演示内存中直接上传的目标实体（与 onQueueFiles 二选一） */
  entityType?: string;
  entityID?: string;
  dataset?: string | null;
  onAttached?: (item: AttachmentItem) => void;
  /** 新建表单尚未生成实体 ID 时，将校验通过的文件推入本地暂存队列 */
  onQueueFiles?: (files: QueuedEvidenceInput[]) => void;
  defaultRole?: EvidenceRole;
  roles?: readonly EvidenceRole[];
  showRoleSelector?: boolean;
  showCaptionInput?: boolean;
  /** 处于激活表单/抽屉时监听容器级全局粘贴（仅当剪贴板含图片或 PDF 时拦截） */
  listenWindowPaste?: boolean;
  disabled?: boolean;
  compact?: boolean;
  className?: string;
  testId?: string;
}

/**
 * 凭证上传与剪贴板粘贴区：
 * - 支持 ⌘V / Ctrl+V 剪贴板图片或 PDF 粘贴（聚焦区域及可选激活容器监听）
 * - 支持拖拽文件高亮与传统文件选择器（≤ 20 MiB，PNG/JPG/WebP/HEIC/HEIF/PDF）
 * - 支持可选凭证角色与一句话说明
 * - 状态与错误通过 aria-live 播报
 */
export function EvidencePasteDropzone({
  entityType,
  entityID,
  dataset,
  onAttached,
  onQueueFiles,
  defaultRole = "receipt",
  roles = DROPZONE_EVIDENCE_ROLES,
  showRoleSelector = true,
  showCaptionInput = true,
  listenWindowPaste = false,
  disabled = false,
  compact = false,
  className,
  testId = "evidence-paste-dropzone",
}: EvidencePasteDropzoneProps) {
  const roleSelectId = useId();
  const captionInputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [role, setRole] = useState<EvidenceRole>(defaultRole);
  const [caption, setCaption] = useState("");
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isQueueMode = typeof onQueueFiles === "function" && (!entityType || !entityID);

  const processFiles = useCallback(
    async (rawFiles: File[]) => {
      if (disabled || busy || rawFiles.length === 0) return;
      setErrorMessage(null);
      setStatusMessage(null);

      const validated: Array<{ queue: QueuedEvidenceInput; uploadMimeType: string }> = [];
      const errors: string[] = [];
      for (const file of rawFiles) {
        const res = validateDropzoneEvidenceFile(file);
        if (!res.ok) {
          errors.push(`${file.name || "文件"}：${res.error}`);
        } else {
          validated.push({
            queue: {
              file,
              mimeType: res.mimeType,
              role,
              caption: caption.trim(),
            },
            uploadMimeType: res.uploadMimeType,
          });
        }
      }

      if (errors.length > 0 && validated.length === 0) {
        setErrorMessage(errors[0]!);
        return;
      }

      if (isQueueMode && onQueueFiles) {
        onQueueFiles(validated.map((v) => v.queue));
        setCaption("");
        setStatusMessage(
          errors.length > 0
            ? `已暂存 ${validated.length} 份凭证，另有 ${errors.length} 份未通过校验`
            : `已暂存 ${validated.length} 份凭证，保存账目时将自动归档`,
        );
        if (errors.length > 0) setErrorMessage(errors[0]!);
        return;
      }

      if (!entityType || !entityID) {
        setErrorMessage("缺少实体标识，无法上传凭证");
        return;
      }

      setBusy(true);
      let attachedCount = 0;
      try {
        for (let i = 0; i < validated.length; i += 1) {
          const entry = validated[i]!;
          const dataBase64 = await fileToBase64(entry.queue.file);
          const item = await attachEntityEvidence(
            {
              entity_type: entityType,
              entity_id: entityID,
              role: entry.queue.role,
              caption: entry.queue.caption || undefined,
              orig_filename: entry.queue.file.name || undefined,
              mime_type: entry.uploadMimeType,
              data_base64: dataBase64,
            },
            dataset,
          );
          attachedCount += 1;
          onAttached?.(item);
        }
        setCaption("");
        const modeNote = isRealDataset(dataset) ? "已脱敏存入凭证库" : "已存入演示内存预览";
        setStatusMessage(
          attachedCount === 1
            ? `凭证已上传（${modeNote}）`
            : `已上传 ${attachedCount} 份凭证（${modeNote}）`,
        );
        if (errors.length > 0) {
          setErrorMessage(errors[0]!);
        }
      } catch (err) {
        setErrorMessage(formatEvidenceError(err, "上传凭证"));
      } finally {
        setBusy(false);
      }
    },
    [disabled, busy, role, caption, isQueueMode, onQueueFiles, entityType, entityID, dataset, onAttached],
  );

  useEffect(() => {
    if (!listenWindowPaste || disabled) return;
    const onWindowPaste = (e: globalThis.ClipboardEvent) => {
      const files = extractEvidenceFiles(e.clipboardData);
      if (files.length === 0) return;
      const active = document.activeElement;
      const root = containerRef.current;
      // 仅当焦点位于同一弹窗/抽屉或文档根部时拦截图片/PDF 粘贴，不干扰其他页面输入
      const dialogRoot = root?.closest("[role='dialog']");
      if (dialogRoot && active && !dialogRoot.contains(active)) return;
      e.preventDefault();
      void processFiles(files);
    };
    window.addEventListener("paste", onWindowPaste);
    return () => window.removeEventListener("paste", onWindowPaste);
  }, [listenWindowPaste, disabled, processFiles]);

  const handleContainerPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const files = extractEvidenceFiles(e.clipboardData);
    if (files.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    void processFiles(files);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (disabled) return;
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    void processFiles(files);
  };

  const realMode = isRealDataset(dataset);

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      role="region"
      aria-label="凭证上传与粘贴区域"
      data-testid={testId}
      onPaste={handleContainerPaste}
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled) setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
      className={cn(
        "flex flex-col gap-2.5 rounded-lg border border-dashed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        compact ? "p-2.5" : "p-3",
        dragging ? "border-primary bg-accent/60" : "border-border bg-muted/25",
        disabled && "cursor-not-allowed opacity-60",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-xs text-foreground">
          <Upload className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
          <span className="font-medium">
            按 ⌘V 粘贴截图，或拖入 / 选择 PNG · JPG · WebP · HEIC/HEIF · PDF（≤ 20 MiB）
          </span>
        </div>
        <span className="shrink-0 text-[11px] text-muted-foreground">
          {realMode ? "自动清除 EXIF/GPS · macOS 自动将 HEIC 转为无 EXIF 的 JPEG" : "演示内存预览"}
        </span>
      </div>

      {(showRoleSelector || showCaptionInput) && (
        <div className="flex flex-wrap items-center gap-2">
          {showRoleSelector && (
            <div className="w-28 shrink-0 max-sm:w-32">
              <label htmlFor={roleSelectId} className="sr-only">
                凭证类型
              </label>
              <Select
                value={role}
                onValueChange={(next) => setRole(next as EvidenceRole)}
                disabled={disabled || busy}
              >
                <SelectTrigger
                  id={roleSelectId}
                  size="sm"
                  data-testid={`${testId}-role`}
                  className="h-8 w-full bg-background text-base sm:text-xs max-md:h-9"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {roles.map((r) => (
                    <SelectItem key={r} value={r} className="text-xs">
                      {evidenceRoleLabel(r)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {showCaptionInput && (
            <div className="min-w-[140px] flex-1">
              <label htmlFor={captionInputId} className="sr-only">
                凭证说明
              </label>
              <Input
                id={captionInputId}
                type="text"
                value={caption}
                maxLength={120}
                disabled={disabled || busy}
                placeholder="凭证说明（可选，如 京东电子发票）"
                data-testid={`${testId}-caption`}
                className="h-8 bg-background text-base sm:text-xs max-md:h-9"
                onChange={(e) => setCaption(e.target.value)}
              />
            </div>
          )}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={EVIDENCE_DROPZONE_ACCEPT}
            disabled={disabled || busy}
            className="sr-only"
            data-testid={`${testId}-file-input`}
            onChange={(e) => {
              const selected = Array.from(e.target.files ?? []);
              e.target.value = "";
              if (selected.length > 0) void processFiles(selected);
            }}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || busy}
            data-testid={`${testId}-pick-btn`}
            className="h-8 shrink-0 text-xs max-md:h-9"
            onClick={() => fileInputRef.current?.click()}
          >
            <Paperclip className="size-3.5" aria-hidden="true" />
            {busy ? "正在处理…" : "选择文件"}
          </Button>
        </div>
      )}

      {!showRoleSelector && !showCaptionInput && (
        <div className="flex items-center justify-end">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={EVIDENCE_DROPZONE_ACCEPT}
            disabled={disabled || busy}
            className="sr-only"
            data-testid={`${testId}-file-input`}
            onChange={(e) => {
              const selected = Array.from(e.target.files ?? []);
              e.target.value = "";
              if (selected.length > 0) void processFiles(selected);
            }}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || busy}
            data-testid={`${testId}-pick-btn`}
            className="h-8 text-xs max-md:h-9"
            onClick={() => fileInputRef.current?.click()}
          >
            <Paperclip className="size-3.5" aria-hidden="true" />
            {busy ? "正在处理…" : "选择文件"}
          </Button>
        </div>
      )}

      <div aria-live="polite" aria-atomic="true" className="empty:hidden">
        {errorMessage && (
          <p
            role="alert"
            data-testid={`${testId}-error`}
            className="flex items-center gap-1.5 rounded-md border border-negative/40 bg-negative-bg px-2.5 py-1.5 text-xs text-negative"
          >
            <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{errorMessage}</span>
          </p>
        )}
        {!errorMessage && statusMessage && (
          <p
            role="status"
            data-testid={`${testId}-status`}
            className="flex items-center gap-1.5 rounded-md border border-positive/30 bg-positive-bg px-2.5 py-1.5 text-xs text-positive"
          >
            <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{statusMessage}</span>
          </p>
        )}
      </div>
    </div>
  );
}
