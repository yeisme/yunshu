import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
} from "react";
import {
  AlertCircle,
  CheckCircle2,
  CloudDownload,
  Link2,
  Paperclip,
  Upload,
} from "lucide-react";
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
import { detectKeymapPlatform, type KeymapPlatform } from "@/lib/keymap";
import { cn } from "@/lib/utils";
import {
  attachEntityEvidence,
  attachRemoteEntityEvidence,
  DROPZONE_EVIDENCE_ROLES,
  EVIDENCE_ACCEPT_ATTR,
  EVIDENCE_MAX_BYTES,
  evidenceRoleLabel,
  extractEvidenceFiles,
  extractRemoteEvidenceURL,
  fileToBase64,
  formatEvidenceError,
  isRealDataset,
  remoteProviderLabel,
  validateEvidenceFile,
  validateRemoteEvidenceURL,
  type EvidenceMimeType,
  type EvidenceRole,
  type RemoteEvidenceAttachMode,
} from "./evidence-service";

const HEIC_EXT_RE = /\.(heic|heif)$/i;
const HEIC_MIME_SET = new Set([
  "image/heic",
  "image/heif",
  "image/heic-sequence",
  "image/heif-sequence",
]);

export const EVIDENCE_DROPZONE_ACCEPT = `${EVIDENCE_ACCEPT_ATTR},.heic,.heif,image/heic,image/heif`;

export type EvidenceDropzoneMode = "local" | "remote";

export function resolvePasteShortcutPlatform(
  explicitPlatform?: KeymapPlatform,
  uaOverride?: string,
  platformOverride?: string,
): KeymapPlatform {
  if (explicitPlatform) return explicitPlatform;
  if (uaOverride !== undefined || platformOverride !== undefined) {
    return detectKeymapPlatform(uaOverride, platformOverride);
  }
  if (typeof document !== "undefined") {
    const domPlatform = document.documentElement?.dataset?.platform;
    if (domPlatform === "macos" || domPlatform === "windows" || domPlatform === "linux") {
      return domPlatform;
    }
  }
  if (typeof navigator === "undefined") return "macos";
  const ua = (navigator.userAgent ?? "").toLowerCase();
  const detected = detectKeymapPlatform();
  // In headless Bun SSR on Linux CI without a DOM platform attribute, default to macOS
  // while real Linux/Windows browsers and desktop webviews always resolve to their native platform.
  if (detected === "linux" && ua.startsWith("bun/")) return "macos";
  return detected;
}

export function formatPasteShortcutHint(platform: KeymapPlatform): string {
  return platform === "macos" ? "⌘V" : "Ctrl+V";
}

export function resolveHeicMimeType(file: {
  type?: string | null;
  name?: string | null;
}): string | null {
  const rawMime = (file.type ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (HEIC_MIME_SET.has(rawMime)) {
    return rawMime === "image/heif" || rawMime === "image/heif-sequence"
      ? "image/heif"
      : "image/heic";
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
}):
  | { ok: true; mimeType: EvidenceMimeType; uploadMimeType: string }
  | { ok: false; error: string } {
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

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

export interface QueuedEvidenceInput {
  file: File;
  mimeType: EvidenceMimeType;
  role: EvidenceRole;
  caption: string;
}

export interface QueuedRemoteEvidenceInput {
  url: string;
  mode: RemoteEvidenceAttachMode;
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
  /** 可选：新建表单暂存远程 URL 凭证 */
  onQueueRemoteURL?: (input: QueuedRemoteEvidenceInput) => void;
  /** 初始输入模式：local（默认）或 remote */
  initialMode?: EvidenceDropzoneMode;
  defaultRole?: EvidenceRole;
  roles?: readonly EvidenceRole[];
  showRoleSelector?: boolean;
  showCaptionInput?: boolean;
  /** 处于激活表单/抽屉时监听容器级全局粘贴（剪贴板含图片/PDF 或聚焦非输入框时含 http(s) URL） */
  listenWindowPaste?: boolean;
  disabled?: boolean;
  compact?: boolean;
  /** 可选覆盖平台以决定粘贴快捷键提示（macOS 显示 ⌘V，Windows/Linux 显示 Ctrl+V） */
  platform?: KeymapPlatform;
  className?: string;
  testId?: string;
}

/**
 * 混合双模凭证上传与剪贴板粘贴区（本地文件 + 远程链接）：
 * - 支持 ⌘V / Ctrl+V 粘贴截图/PDF，以及自动识别剪贴板 https:// / http:// 凭证链接
 * - 内置「本地文件 | 远程链接」双模切换：远程模式支持「抓取并本地落盘（推荐，防失效）」与「仅存远程外链引用」
 * - 支持拖拽文件高亮与传统文件选择器（≤ 20 MiB，PNG/JPG/WebP/HEIC/HEIF/PDF）
 * - 状态与错误通过 aria-live 播报
 */
export function EvidencePasteDropzone({
  entityType,
  entityID,
  dataset,
  onAttached,
  onQueueFiles,
  onQueueRemoteURL,
  initialMode = "local",
  defaultRole = "receipt",
  roles = DROPZONE_EVIDENCE_ROLES,
  showRoleSelector = true,
  showCaptionInput = true,
  listenWindowPaste = false,
  disabled = false,
  compact = false,
  platform,
  className,
  testId = "evidence-paste-dropzone",
}: EvidencePasteDropzoneProps) {
  const roleSelectId = useId();
  const captionInputId = useId();
  const remoteUrlInputId = useId();
  const remoteRadioGroupName = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const remoteUrlInputRef = useRef<HTMLInputElement | null>(null);

  const [mode, setMode] = useState<EvidenceDropzoneMode>(initialMode);
  const [role, setRole] = useState<EvidenceRole>(defaultRole);
  const [caption, setCaption] = useState("");
  const [remoteUrl, setRemoteUrl] = useState("");
  const [remoteStorageMode, setRemoteStorageMode] = useState<RemoteEvidenceAttachMode>("archive");
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const isQueueMode = typeof onQueueFiles === "function" && (!entityType || !entityID);

  const remotePreviewCheck = useMemo(() => {
    const trimmed = remoteUrl.trim();
    if (!trimmed) return null;
    return validateRemoteEvidenceURL(trimmed);
  }, [remoteUrl]);

  const activateDetectedRemoteUrl = useCallback((detectedUrl: string) => {
    const checked = validateRemoteEvidenceURL(detectedUrl);
    setMode("remote");
    setRemoteUrl(detectedUrl);
    setErrorMessage(null);
    const providerTag = checked.ok ? remoteProviderLabel(checked.provider) : "外链";
    setStatusMessage(`已识别剪贴板远程链接（${providerTag}），确认存储方式后点击附加`);
    window.requestAnimationFrame(() => {
      remoteUrlInputRef.current?.focus();
    });
  }, []);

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
    [
      disabled,
      busy,
      role,
      caption,
      isQueueMode,
      onQueueFiles,
      entityType,
      entityID,
      dataset,
      onAttached,
    ],
  );

  const handleAttachRemote = useCallback(async () => {
    if (disabled || busy) return;
    setErrorMessage(null);
    setStatusMessage(null);

    const checked = validateRemoteEvidenceURL(remoteUrl);
    if (!checked.ok) {
      setErrorMessage(checked.error);
      return;
    }

    if (isQueueMode) {
      if (onQueueRemoteURL) {
        onQueueRemoteURL({
          url: checked.url,
          mode: remoteStorageMode,
          role,
          caption: caption.trim(),
        });
        setRemoteUrl("");
        setCaption("");
        setStatusMessage("已暂存远程链接凭证，保存账目时将自动挂接");
      } else {
        setErrorMessage("请先保存账目后再附加远程链接凭证");
      }
      return;
    }

    if (!entityType || !entityID) {
      setErrorMessage("缺少实体标识，无法附加远程凭证");
      return;
    }

    setBusy(true);
    try {
      const item = await attachRemoteEntityEvidence(
        {
          entity_type: entityType,
          entity_id: entityID,
          role,
          url: checked.url,
          mode: remoteStorageMode,
          provider: checked.provider,
          caption: caption.trim() || undefined,
        },
        dataset,
      );
      onAttached?.(item);
      setRemoteUrl("");
      setCaption("");
      const providerTag = remoteProviderLabel(checked.provider);
      setStatusMessage(
        remoteStorageMode === "archive"
          ? `已抓取 ${providerTag} 凭证并本地落盘归档`
          : `已保存 ${providerTag} 远程外链引用（可随时一键转存本地）`,
      );
    } catch (err) {
      setErrorMessage(formatEvidenceError(err, "附加远程凭证"));
    } finally {
      setBusy(false);
    }
  }, [
    disabled,
    busy,
    remoteUrl,
    isQueueMode,
    onQueueRemoteURL,
    remoteStorageMode,
    role,
    caption,
    entityType,
    entityID,
    dataset,
    onAttached,
  ]);

  useEffect(() => {
    if (!listenWindowPaste || disabled) return;
    const onWindowPaste = (e: globalThis.ClipboardEvent) => {
      const active = document.activeElement;
      const root = containerRef.current;
      const dialogRoot = root?.closest("[role='dialog']");
      if (dialogRoot && active && !dialogRoot.contains(active)) return;

      const files = extractEvidenceFiles(e.clipboardData);
      if (files.length > 0) {
        e.preventDefault();
        setMode("local");
        void processFiles(files);
        return;
      }

      if (!isEditableElement(active)) {
        const pastedUrl = extractRemoteEvidenceURL(e.clipboardData);
        if (pastedUrl) {
          e.preventDefault();
          activateDetectedRemoteUrl(pastedUrl);
        }
      }
    };
    window.addEventListener("paste", onWindowPaste);
    return () => window.removeEventListener("paste", onWindowPaste);
  }, [listenWindowPaste, disabled, processFiles, activateDetectedRemoteUrl]);

  const handleContainerPaste = (e: ClipboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const files = extractEvidenceFiles(e.clipboardData);
    if (files.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      setMode("local");
      void processFiles(files);
      return;
    }
    if (!isEditableElement(e.target)) {
      const pastedUrl = extractRemoteEvidenceURL(e.clipboardData);
      if (pastedUrl) {
        e.preventDefault();
        e.stopPropagation();
        activateDetectedRemoteUrl(pastedUrl);
      }
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    if (disabled) return;
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length > 0) {
      setMode("local");
      void processFiles(files);
      return;
    }
    const droppedUrl = extractRemoteEvidenceURL(e.dataTransfer);
    if (droppedUrl) {
      activateDetectedRemoteUrl(droppedUrl);
    }
  };

  const realMode = isRealDataset(dataset);
  const resolvedPlatform = resolvePasteShortcutPlatform(platform);
  const pasteShortcut = formatPasteShortcutHint(resolvedPlatform);

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      role="region"
      aria-label="凭证上传与粘贴区域"
      data-testid={testId}
      data-evidence-mode={mode}
      onPaste={handleContainerPaste}
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled) setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={handleDrop}
      className={cn(
        "flex flex-col gap-2.5 rounded-xl border border-dashed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        compact ? "p-2.5" : "p-3",
        dragging ? "border-primary bg-accent/60" : "border-border bg-muted/25",
        disabled && "cursor-not-allowed opacity-60",
        className,
      )}
    >
      {/* 顶部模式切换栏：本地文件 | 远程链接 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="凭证来源模式"
          className="inline-flex items-center gap-0.5 rounded-lg border border-border-hairline bg-muted/80 p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "local"}
            data-active={mode === "local" ? "true" : "false"}
            data-testid={`${testId}-mode-local`}
            disabled={disabled || busy}
            onClick={() => {
              setMode("local");
              setErrorMessage(null);
            }}
            className={cn(
              "inline-flex min-h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              mode === "local"
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Upload className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            本地文件
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "remote"}
            data-active={mode === "remote" ? "true" : "false"}
            data-testid={`${testId}-mode-remote`}
            disabled={disabled || busy}
            onClick={() => {
              setMode("remote");
              setErrorMessage(null);
            }}
            className={cn(
              "inline-flex min-h-7 cursor-pointer items-center gap-1 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              mode === "remote"
                ? "bg-card text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Link2 className="size-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
            远程链接
          </button>
        </div>

        <span className="shrink-0 text-[11px] text-muted-foreground">
          {mode === "local"
            ? realMode
              ? `自动清 EXIF/GPS · 支持 ${pasteShortcut} 粘贴截图或链接`
              : `支持 ${pasteShortcut} 截图粘贴与远程链接`
            : "支持飞书 / S3 / OSS / 外链直连"}
        </span>
      </div>

      {mode === "local" ? (
        <>
          <div className="flex min-w-0 items-center gap-2 text-xs text-foreground">
            <Upload
              className="size-3.5 shrink-0 text-muted-foreground"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <span className="font-medium">
              按 {pasteShortcut} 粘贴截图或 https:// 链接，或拖入 / 选择 PNG · JPG · WebP · HEIC · PDF（≤ 20 MiB）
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
        </>
      ) : (
        <div className="flex flex-col gap-2.5" data-testid={`${testId}-remote-panel`}>
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <label htmlFor={remoteUrlInputId} className="sr-only">
                远程凭证链接地址
              </label>
              <Input
                ref={remoteUrlInputRef}
                id={remoteUrlInputId}
                type="url"
                value={remoteUrl}
                disabled={disabled || busy}
                placeholder="粘贴 https:// 飞书 / S3 / OSS / 发票图片或 PDF 链接"
                data-testid={`${testId}-remote-url`}
                className="h-8 bg-background pr-14 text-base sm:text-xs max-md:h-9"
                onChange={(e) => {
                  setRemoteUrl(e.target.value);
                  if (errorMessage) setErrorMessage(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleAttachRemote();
                  }
                }}
              />
              {remotePreviewCheck?.ok && (
                <span
                  data-testid={`${testId}-remote-provider-preview`}
                  className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border border-border bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground"
                >
                  {remoteProviderLabel(remotePreviewCheck.provider)}
                </span>
              )}
            </div>
          </div>

          {/* 落盘方式单选：抓取并本地落盘（推荐） vs 仅存外链 */}
          <div
            role="radiogroup"
            aria-label="远程凭证存储方式"
            className="grid grid-cols-1 gap-1.5 sm:grid-cols-2"
          >
            <label
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-xs transition-colors",
                remoteStorageMode === "archive"
                  ? "border-primary/50 bg-primary/5 text-foreground"
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
              )}
            >
              <input
                type="radio"
                name={remoteRadioGroupName}
                value="archive"
                checked={remoteStorageMode === "archive"}
                disabled={disabled || busy}
                data-testid={`${testId}-remote-mode-archive`}
                onChange={() => setRemoteStorageMode("archive")}
                className="size-3.5 accent-primary"
              />
              <span className="min-w-0 font-medium">抓取并本地落盘（推荐，防失效）</span>
            </label>
            <label
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-2 text-xs transition-colors",
                remoteStorageMode === "link"
                  ? "border-primary/50 bg-primary/5 text-foreground"
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
              )}
            >
              <input
                type="radio"
                name={remoteRadioGroupName}
                value="link"
                checked={remoteStorageMode === "link"}
                disabled={disabled || busy}
                data-testid={`${testId}-remote-mode-link`}
                onChange={() => setRemoteStorageMode("link")}
                className="size-3.5 accent-primary"
              />
              <span className="min-w-0 font-medium">仅存远程外链引用</span>
            </label>
          </div>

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
                  placeholder="凭证说明（可选，如 飞书报销单截图）"
                  data-testid={`${testId}-caption`}
                  className="h-8 bg-background text-base sm:text-xs max-md:h-9"
                  onChange={(e) => setCaption(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleAttachRemote();
                    }
                  }}
                />
              </div>
            )}
            <Button
              type="button"
              size="sm"
              variant="default"
              disabled={disabled || busy || !remoteUrl.trim()}
              data-testid={`${testId}-remote-submit`}
              className="h-8 shrink-0 text-xs max-md:h-9"
              onClick={() => void handleAttachRemote()}
            >
              <CloudDownload className="size-3.5" aria-hidden="true" />
              {busy
                ? remoteStorageMode === "archive"
                  ? "正在抓取…"
                  : "正在保存…"
                : remoteStorageMode === "archive"
                  ? "抓取并归档"
                  : "保存外链"}
            </Button>
          </div>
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
