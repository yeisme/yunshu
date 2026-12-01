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
  Check,
  ChevronLeft,
  ImagePlus,
  Images,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Attachments, type AttachmentItem } from "@/mygo";
import { fileToBase64 } from "@/components/yunshu/evidence/evidence-service";
import {
  GOAL_VISION_ACCEPT,
  GOAL_VISION_DATA_URL_MAX,
  GOAL_VISION_GALLERY_MAX,
  GOAL_VISION_INPUT_MAX_BYTES,
  GOAL_VISION_MOTTO_MAX,
  GOAL_VISION_PRESETS,
  GoalVisionError,
  addInspirationPhoto,
  addRealGoalGalleryPhoto,
  clearRealGoalCoverPhoto,
  compressImageToDataUrl,
  extractImageFile,
  fitWithin,
  loadGoalVision,
  readCachedRealGoalVision,
  rehydrateRealGoalVision,
  removeInspirationPhoto,
  removeRealGoalGalleryPhoto,
  resolveGoalCover,
  saveRealGoalCoverPhoto,
  subscribeGoalVision,
  suggestGoalVisionPreset,
  syncRealGoalMemoFields,
  updateGoalVision,
  type GoalVision,
  type GoalVisionPhoto,
  type GoalVisionPresetId,
} from "@/lib/goal-vision-presets";

const HEIC_VISION_EXT_RE = /\.(heic|heif)$/i;
const HEIC_VISION_MIMES = new Set(["image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence"]);
export const GOAL_VISION_PICKER_ACCEPT = `${GOAL_VISION_ACCEPT},.heic,.heif,image/heic,image/heif`;

function resolveVisionHeicMime(file: { type?: string | null; name?: string | null }): string | null {
  const mime = (file.type ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (HEIC_VISION_MIMES.has(mime)) {
    return mime === "image/heif" || mime === "image/heif-sequence" ? "image/heif" : "image/heic";
  }
  const name = (file.name ?? "").trim();
  if (HEIC_VISION_EXT_RE.test(name)) {
    return /\.heif$/i.test(name) ? "image/heif" : "image/heic";
  }
  return null;
}

async function compressVisionFileToDataUrl(
  file: File,
  opts: { maxEdge: number; quality: number },
): Promise<string> {
  if (!resolveVisionHeicMime(file)) {
    return compressImageToDataUrl(file, opts);
  }
  if (file.size <= 0) {
    throw new GoalVisionError("invalid_image", "图片内容为空，无法读取");
  }
  if (file.size > GOAL_VISION_INPUT_MAX_BYTES) {
    throw new GoalVisionError("too_large", "图片超过 25 MB，换一张小一点的吧");
  }
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new GoalVisionError(
      "decode_failed",
      "当前环境无法直接预览该 HEIC 照片，请转存 JPG/PNG 后重试（macOS 真实账本支持自动转码为无 EXIF 的 JPEG）",
    );
  }
  try {
    const attempt = (maxEdge: number, quality: number) => {
      const size = fitWithin(bitmap!.width, bitmap!.height, maxEdge);
      const canvas = document.createElement("canvas");
      canvas.width = size.width;
      canvas.height = size.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new GoalVisionError("decode_failed", "浏览器无法处理这张图片");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap!, 0, 0, size.width, size.height);
      const webp = canvas.toDataURL("image/webp", quality);
      return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/jpeg", quality);
    };
    let url = attempt(opts.maxEdge, opts.quality);
    if (url.length > GOAL_VISION_DATA_URL_MAX) {
      url = attempt(Math.round(opts.maxEdge * 0.7), Math.max(0.6, opts.quality - 0.15));
    }
    if (url.length > GOAL_VISION_DATA_URL_MAX) {
      throw new GoalVisionError("too_large", "压缩后仍然太大，换一张小一点的吧");
    }
    return url;
  } finally {
    bitmap.close();
  }
}
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/* ─────────────────────────── React Hook ─────────────────────────── */

export function useGoalVision(dataset: string | null | undefined, goalId: string): GoalVision {
  const isReal = dataset === "real";
  const [vision, setVision] = useState<GoalVision>(() =>
    isReal ? readCachedRealGoalVision(goalId) : loadGoalVision(dataset, goalId),
  );

  useEffect(() => {
    setVision(isReal ? readCachedRealGoalVision(goalId) : loadGoalVision(dataset, goalId));
    const unsub = subscribeGoalVision((ds, id) => {
      if (ds === (dataset || "default") && id === goalId) {
        setVision(isReal ? readCachedRealGoalVision(goalId) : loadGoalVision(dataset, goalId));
      }
    });
    if (isReal && goalId) {
      void rehydrateRealGoalVision(goalId);
    }
    return unsub;
  }, [dataset, goalId, isReal]);

  return vision;
}

/* ─────────────────────────── 错误提示小工具 ─────────────────────────── */

function formatVisionError(err: unknown): string {
  if (err instanceof GoalVisionError) return err.message;
  if (err instanceof Error && err.message) return err.message;
  return "图片处理失败，换一张试试";
}

/* ─────────────────────────── 卡片顶部封面 ─────────────────────────── */

export interface GoalVisionCoverProps {
  dataset: string | null | undefined;
  goalId: string;
  goalName: string;
  category?: string | null;
}

/**
 * 16:10 愿景封面（Taste Skill 2.5.1）：
 * - 画面下方不叠说明条，画面上不堆毛玻璃药丸
 * - 悬停时在溢出裁切框内平缓放大到 1.025 倍（duration-200 ease-out，尊重减弱动态效果）
 * - 悬停或键盘聚焦时在右上角露出「更换画面 / 灵感图集」入口，打开编辑弹窗
 */
export function GoalVisionCover({ dataset, goalId, goalName, category }: GoalVisionCoverProps) {
  const vision = useGoalVision(dataset, goalId);
  const [dialogOpen, setDialogOpen] = useState(false);

  const cover = useMemo(
    () => resolveGoalCover(vision, { name: goalName, category, goalId }),
    [vision, goalName, category, goalId],
  );
  const galleryCount = vision.gallery?.length ?? 0;

  return (
    <>
      <div
        className="group/cover relative aspect-[16/10] w-full overflow-hidden rounded-lg border border-border/60 bg-muted"
        data-testid={`goal-vision-cover-${goalId}`}
      >
        <img
          src={cover.src}
          alt={cover.alt}
          loading="lazy"
          decoding="async"
          className="size-full object-cover transition-transform duration-200 ease-out group-hover/cover:scale-[1.025] motion-reduce:transition-none motion-reduce:group-hover/cover:scale-100"
        />
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => setDialogOpen(true)}
          data-testid={`goal-vision-trigger-${goalId}`}
          aria-label={`为「${goalName}」更换画面或打开灵感图集`}
          className={cn(
            "absolute top-2.5 right-2.5 h-8 gap-1.5 border-border bg-card px-2.5 text-xs font-medium text-foreground shadow-sm hover:bg-accent",
            "opacity-0 transition-opacity duration-150 group-hover/cover:opacity-100 group-focus-within/cover:opacity-100 focus-visible:opacity-100",
            "max-md:h-9 max-md:opacity-100 motion-reduce:transition-none",
          )}
        >
          <ImagePlus className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden="true" />
          <span>{galleryCount > 0 ? `更换画面 / 灵感图集 (${galleryCount})` : "更换画面 / 灵感图集"}</span>
        </Button>
      </div>

      <GoalVisionDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        dataset={dataset}
        goalId={goalId}
        goalName={goalName}
        category={category}
        vision={vision}
      />
    </>
  );
}

/* ─────────────────────────── 愿景编辑器弹窗 ─────────────────────────── */

interface GoalVisionDialogProps {
  open: boolean;
  onClose: () => void;
  dataset: string | null | undefined;
  goalId: string;
  goalName: string;
  category?: string | null;
  vision: GoalVision;
}

function GoalVisionDialog({
  open,
  onClose,
  dataset,
  goalId,
  goalName,
  category,
  vision,
}: GoalVisionDialogProps) {
  const mottoInputId = useId();
  const noteInputId = useId();
  const coverFileRef = useRef<HTMLInputElement | null>(null);
  const galleryFileRef = useRef<HTMLInputElement | null>(null);

  const [mottoDraft, setMottoDraft] = useState(vision.motto ?? "");
  const [mottoSavedHint, setMottoSavedHint] = useState(false);
  const [pasteTarget, setPasteTarget] = useState<"cover" | "gallery">("cover");
  const [galleryNote, setGalleryNote] = useState("");
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lightboxPhoto, setLightboxPhoto] = useState<GoalVisionPhoto | null>(null);

  useEffect(() => {
    if (open) {
      setMottoDraft(vision.motto ?? "");
      setMottoSavedHint(false);
      setErrorMsg(null);
      setLightboxPhoto(null);
      setGalleryNote("");
    }
  }, [open, vision.motto]);

  const cover = useMemo(
    () => resolveGoalCover(vision, { name: goalName, category, goalId }),
    [vision, goalName, category, goalId],
  );
  const suggestedPresetId = useMemo(
    () => suggestGoalVisionPreset({ name: goalName, category, goalId }),
    [goalName, category, goalId],
  );
  const gallery = vision.gallery ?? [];

  const isReal = dataset === "real";

  const commitMotto = useCallback(
    async (nextMotto: string) => {
      const cleaned = nextMotto.replace(/\s+/g, " ").trim();
      if (cleaned === (vision.motto ?? "")) return;
      try {
        if (isReal) {
          setBusy(true);
          await syncRealGoalMemoFields(goalId, { motto: cleaned || null });
          await rehydrateRealGoalVision(goalId);
        } else {
          updateGoalVision(dataset, goalId, { motto: cleaned || undefined });
        }
        setErrorMsg(null);
        setMottoSavedHint(true);
      } catch (err) {
        setErrorMsg(formatVisionError(err));
      } finally {
        if (isReal) setBusy(false);
      }
    },
    [dataset, goalId, isReal, vision.motto],
  );

  const handleSelectPreset = async (presetId: GoalVisionPresetId) => {
    try {
      setErrorMsg(null);
      if (isReal) {
        setBusy(true);
        await clearRealGoalCoverPhoto(goalId);
        await syncRealGoalMemoFields(goalId, { coverPresetId: presetId });
        await rehydrateRealGoalVision(goalId);
      } else {
        updateGoalVision(dataset, goalId, {
          coverPresetId: presetId,
          customCoverDataUrl: undefined,
        });
      }
    } catch (err) {
      setErrorMsg(formatVisionError(err));
    } finally {
      if (isReal) setBusy(false);
    }
  };

  const handleResetToSuggested = async () => {
    try {
      setErrorMsg(null);
      if (isReal) {
        setBusy(true);
        await clearRealGoalCoverPhoto(goalId);
        await syncRealGoalMemoFields(goalId, { coverPresetId: null });
        await rehydrateRealGoalVision(goalId);
      } else {
        updateGoalVision(dataset, goalId, {
          coverPresetId: undefined,
          customCoverDataUrl: undefined,
        });
      }
    } catch (err) {
      setErrorMsg(formatVisionError(err));
    } finally {
      if (isReal) setBusy(false);
    }
  };

  const ingestFile = useCallback(
    async (file: File, target: "cover" | "gallery") => {
      setBusy(true);
      setErrorMsg(null);
      try {
        const heicMime = resolveVisionHeicMime(file);
        let dataUrl: string | null = null;
        try {
          dataUrl = await compressVisionFileToDataUrl(file, {
            maxEdge: target === "cover" ? 1600 : 1280,
            quality: 0.82,
          });
        } catch (decodeErr) {
          if (heicMime && isReal && file.size > 0 && file.size <= 20 * 1024 * 1024) {
            const base64 = await fileToBase64(file);
            if (target === "cover") {
              const created = await Attachments.attach({
                entity_type: "goal",
                entity_id: goalId,
                role: "vision_cover",
                orig_filename: file.name || `goal-cover-${goalId}.heic`,
                mime_type: heicMime,
                data_base64: base64,
              });
              const atts = await Attachments.list("goal", goalId).catch(() => [] as AttachmentItem[]);
              for (const att of atts) {
                if (!att.removed_at && att.role === "vision_cover" && att.link_id !== created.link_id) {
                  await Attachments.remove(att.link_id).catch(() => undefined);
                }
              }
              await syncRealGoalMemoFields(goalId, { coverPresetId: null }).catch(() => undefined);
            } else {
              const existing = await Attachments.list("goal", goalId).catch(() => [] as AttachmentItem[]);
              const galleryCount = existing.filter((a) => !a.removed_at && a.role === "vision_gallery").length;
              if (galleryCount >= GOAL_VISION_GALLERY_MAX) {
                throw new GoalVisionError("gallery_full", `灵感图集最多 ${GOAL_VISION_GALLERY_MAX} 张，先移除一张再添加`);
              }
              await Attachments.attach({
                entity_type: "goal",
                entity_id: goalId,
                role: "vision_gallery",
                caption: galleryNote.trim() || undefined,
                sort_order: galleryCount,
                orig_filename: file.name || `goal-gallery-${Date.now()}.heic`,
                mime_type: heicMime,
                data_base64: base64,
              });
              setGalleryNote("");
            }
            await rehydrateRealGoalVision(goalId);
            return;
          }
          throw decodeErr;
        }
        if (isReal) {
          if (target === "cover") {
            await saveRealGoalCoverPhoto(goalId, dataUrl);
          } else {
            await addRealGoalGalleryPhoto(goalId, {
              dataUrl,
              note: galleryNote.trim() || undefined,
            });
            setGalleryNote("");
          }
        } else if (target === "cover") {
          updateGoalVision(dataset, goalId, {
            customCoverDataUrl: dataUrl,
            coverPresetId: undefined,
          });
        } else {
          addInspirationPhoto(dataset, goalId, {
            dataUrl,
            note: galleryNote.trim() || undefined,
          });
          setGalleryNote("");
        }
      } catch (err) {
        setErrorMsg(formatVisionError(err));
      } finally {
        setBusy(false);
      }
    },
    [dataset, goalId, galleryNote, isReal],
  );

  const handlePaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const file = extractImageFile(e.clipboardData);
    if (!file) return;
    e.preventDefault();
    void ingestFile(file, pasteTarget);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const file =
      extractImageFile(e.dataTransfer) ??
      Array.from(e.dataTransfer?.files ?? []).find((f) => Boolean(resolveVisionHeicMime(f))) ??
      null;
    if (!file) {
      setErrorMsg("请拖入 PNG、JPG、WebP 或 HEIC/HEIF 图片");
      return;
    }
    void ingestFile(file, pasteTarget);
  };

  const handleUseGalleryAsCover = async (photo: GoalVisionPhoto) => {
    try {
      setErrorMsg(null);
      if (isReal) {
        setBusy(true);
        await saveRealGoalCoverPhoto(goalId, photo.dataUrl);
      } else {
        updateGoalVision(dataset, goalId, {
          customCoverDataUrl: photo.dataUrl,
          coverPresetId: undefined,
        });
      }
      setLightboxPhoto(null);
    } catch (err) {
      setErrorMsg(formatVisionError(err));
    } finally {
      if (isReal) setBusy(false);
    }
  };

  const handleRemovePhoto = async (photoId: string) => {
    try {
      setErrorMsg(null);
      if (isReal) {
        setBusy(true);
        await removeRealGoalGalleryPhoto(goalId, photoId);
      } else {
        removeInspirationPhoto(dataset, goalId, photoId);
      }
      if (lightboxPhoto?.id === photoId) setLightboxPhoto(null);
    } catch (err) {
      setErrorMsg(formatVisionError(err));
    } finally {
      if (isReal) setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        size="lg"
        data-testid={`goal-vision-dialog-${goalId}`}
        onPaste={handlePaste}
        onEscapeKeyDown={(e) => {
          if (lightboxPhoto) {
            e.preventDefault();
            setLightboxPhoto(null);
          }
        }}
        className="flex max-h-[calc(100vh-2rem)] flex-col gap-0 overflow-hidden p-0 max-sm:pb-[env(safe-area-inset-bottom)]"
      >
        <DialogHeader className="shrink-0 border-b px-6 py-4 pr-12">
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <Images className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            {lightboxPhoto ? `灵感预览 · ${goalName}` : `愿景封面与灵感图集 · ${goalName}`}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {lightboxPhoto
              ? "查看完整参考画面，可设为目标封面或移出图集。"
              : "选一幅心动画面，或直接按 ⌘V 粘贴目的地、房子与装备截图；照片仅保存在本机。"}
          </DialogDescription>
        </DialogHeader>

        {lightboxPhoto ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-6 py-4">
            <div className="flex items-center justify-between gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={() => setLightboxPhoto(null)}>
                <ChevronLeft className="size-4" aria-hidden="true" />
                返回图集
              </Button>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => handleUseGalleryAsCover(lightboxPhoto)}
                >
                  设为封面
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => handleRemovePhoto(lightboxPhoto.id)}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  移除
                </Button>
              </div>
            </div>
            <div className="overflow-hidden rounded-lg border border-border bg-muted">
              <img
                src={lightboxPhoto.dataUrl}
                alt={lightboxPhoto.note || `${goalName}的灵感参考图`}
                className="max-h-[55vh] w-full object-contain"
              />
            </div>
            {lightboxPhoto.note && (
              <p className="text-sm text-foreground">{lightboxPhoto.note}</p>
            )}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-4">
            {errorMsg && (
              <p
                role="alert"
                data-testid="goal-vision-error"
                className="rounded-lg border border-negative/40 bg-negative-bg px-3 py-2 text-xs text-negative"
              >
                {errorMsg}
              </p>
            )}

            {/* 当前预览 + 一句话愿景宣言 */}
            <div className="grid gap-4 sm:grid-cols-[200px_1fr] sm:items-center">
              <div className="overflow-hidden rounded-lg border border-border bg-muted aspect-[16/10]">
                <img src={cover.src} alt={cover.alt} className="size-full object-cover" />
              </div>
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor={mottoInputId} className="text-xs font-medium text-foreground">
                    愿景宣言（一句话）
                  </label>
                  <span className="text-[11px] text-muted-foreground">
                    {mottoSavedHint ? "已保存" : `${Array.from(mottoDraft).length}/${GOAL_VISION_MOTTO_MAX}`}
                  </span>
                </div>
                <div className="flex gap-2">
                  <Input
                    id={mottoInputId}
                    value={mottoDraft}
                    maxLength={GOAL_VISION_MOTTO_MAX}
                    placeholder="例如：冬天去北海道看一次流冰"
                    data-testid="goal-vision-motto-input"
                    className="h-9 flex-1 text-base sm:text-sm max-sm:h-11"
                    onChange={(e) => {
                      setMottoDraft(e.target.value);
                      setMottoSavedHint(false);
                    }}
                    onBlur={() => commitMotto(mottoDraft)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitMotto(mottoDraft);
                      }
                    }}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-9 shrink-0 max-sm:h-11"
                    onClick={() => commitMotto(mottoDraft)}
                    data-testid="goal-vision-motto-save"
                  >
                    保存
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span>
                    当前：{cover.isCustom ? "自定义照片" : GOAL_VISION_PRESETS.find((p) => p.id === cover.presetId)?.title}
                    {cover.isSuggested && !cover.isCustom ? "（默认推荐）" : ""}
                  </span>
                  {(cover.isCustom || !cover.isSuggested) && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="h-6 px-2 text-xs"
                      onClick={handleResetToSuggested}
                    >
                      <RotateCcw className="size-3" aria-hidden="true" />
                      恢复默认推荐
                    </Button>
                  )}
                </div>
              </div>
            </div>

            {/* ⌘V 粘贴 / 拖放 / 上传区 */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={handleDrop}
              className={cn(
                "flex flex-col gap-3 rounded-lg border border-dashed p-3.5 transition-colors",
                dragging ? "border-primary bg-accent/60" : "border-border bg-muted/40",
              )}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-medium text-foreground">
                  <Upload className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                  <span>直接按 ⌘V 粘贴截图，或拖入 / 选择本地照片（PNG · JPG · WebP · HEIC/HEIF，macOS 自动转为无 EXIF 的 JPEG）</span>
                </div>
                <div className="flex items-center gap-1 rounded-md border border-border bg-background p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setPasteTarget("cover")}
                    className={cn(
                      "rounded px-2 py-1 text-xs transition-colors",
                      pasteTarget === "cover" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    设为封面
                  </button>
                  <button
                    type="button"
                    onClick={() => setPasteTarget("gallery")}
                    className={cn(
                      "rounded px-2 py-1 text-xs transition-colors",
                      pasteTarget === "gallery" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    加入图集
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {pasteTarget === "gallery" && (
                  <Input
                    id={noteInputId}
                    value={galleryNote}
                    maxLength={60}
                    placeholder="为这张灵感图加句小注（可选）"
                    className="h-8 flex-1 min-w-[180px] text-base sm:text-xs max-sm:h-10"
                    onChange={(e) => setGalleryNote(e.target.value)}
                  />
                )}
                <input
                  ref={coverFileRef}
                  type="file"
                  accept={GOAL_VISION_PICKER_ACCEPT}
                  className="sr-only"
                  data-testid="goal-vision-cover-file"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) void ingestFile(f, "cover");
                  }}
                />
                <input
                  ref={galleryFileRef}
                  type="file"
                  accept={GOAL_VISION_PICKER_ACCEPT}
                  className="sr-only"
                  data-testid="goal-vision-gallery-file"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) void ingestFile(f, "gallery");
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  className="h-8 text-xs max-sm:h-10"
                  onClick={() => coverFileRef.current?.click()}
                >
                  <ImagePlus className="size-3.5" aria-hidden="true" />
                  选照片作封面
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy || gallery.length >= GOAL_VISION_GALLERY_MAX}
                  className="h-8 text-xs max-sm:h-10"
                  onClick={() => galleryFileRef.current?.click()}
                >
                  <Images className="size-3.5" aria-hidden="true" />
                  添加到灵感图集
                </Button>
              </div>
            </div>

            {/* 6 套精选离线插画 */}
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Sparkles className="size-3.5 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                  精选场景画面
                </h3>
                <span className="text-[11px] text-muted-foreground">离线矢量 · 高清适配</span>
              </div>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                {GOAL_VISION_PRESETS.map((preset) => {
                  const active = !cover.isCustom && cover.presetId === preset.id;
                  const isRec = preset.id === suggestedPresetId;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      data-testid={`goal-vision-preset-${preset.id}`}
                      aria-pressed={active}
                      onClick={() => handleSelectPreset(preset.id)}
                      className={cn(
                        "group flex flex-col overflow-hidden rounded-lg border text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        active ? "border-primary ring-2 ring-primary/30" : "border-border hover:border-foreground/40",
                      )}
                    >
                      <div className="relative aspect-[16/10] w-full overflow-hidden bg-muted">
                        <img
                          src={preset.dataUrl}
                          alt=""
                          className="size-full object-cover transition-transform duration-200 ease-out group-hover:scale-[1.025] motion-reduce:transition-none"
                        />
                        {active && (
                          <span className="absolute top-1.5 right-1.5 grid size-5 place-items-center rounded-full bg-primary text-primary-foreground shadow-xs">
                            <Check className="size-3" strokeWidth={2.5} aria-hidden="true" />
                          </span>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-1 bg-card px-2.5 py-1.5">
                        <span className="truncate text-xs font-medium text-foreground">{preset.title}</span>
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          {isRec ? `推荐 · ${preset.theme}` : preset.theme}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 灵感图集 */}
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-foreground">
                  灵感图集（{gallery.length}/{GOAL_VISION_GALLERY_MAX}）
                </h3>
                <span className="text-[11px] text-muted-foreground">点击查看大图，可随时设为封面</span>
              </div>
              {gallery.length === 0 ? (
                <p className="rounded-lg border border-border bg-muted/30 px-3 py-4 text-center text-xs text-muted-foreground">
                  还没有灵感照片——切换上方「加入图集」后按 ⌘V 粘贴心仪的目的地、户型或装备截图吧。
                </p>
              ) : (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                  {gallery.map((photo) => (
                    <div
                      key={photo.id}
                      data-testid={`goal-vision-gallery-item-${photo.id}`}
                      className="flex flex-col overflow-hidden rounded-lg border border-border bg-card"
                    >
                      <button
                        type="button"
                        onClick={() => setLightboxPhoto(photo)}
                        aria-label={photo.note ? `查看大图：${photo.note}` : "查看灵感大图"}
                        className="group relative aspect-[16/10] w-full overflow-hidden bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <img
                          src={photo.dataUrl}
                          alt={photo.note || "灵感参考图"}
                          className="size-full object-cover transition-transform duration-200 ease-out group-hover:scale-[1.025] motion-reduce:transition-none"
                        />
                      </button>
                      <div className="flex items-center justify-between gap-1 px-2 py-1.5">
                        <span className="truncate text-[11px] text-muted-foreground">
                          {photo.note || photo.addedAt.slice(0, 10)}
                        </span>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            className="h-6 px-1.5 text-[11px]"
                            onClick={() => handleUseGalleryAsCover(photo)}
                          >
                            设为封面
                          </Button>
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            className="size-6 text-muted-foreground hover:text-negative"
                            aria-label="移除这张灵感照片"
                            onClick={() => handleRemovePhoto(photo.id)}
                          >
                            <X className="size-3" aria-hidden="true" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        <DialogFooter className="shrink-0 border-t bg-popover px-6 py-3">
          <Button type="button" size="sm" className="max-sm:h-11" onClick={onClose}>
            完成
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ────────────────────── 新建/编辑表单内的紧凑愿景控件 ────────────────────── */

export interface GoalVisionFormFieldProps {
  goalName: string;
  goalId?: string;
  value: GoalVision;
  disabled?: boolean;
  onChange: (next: GoalVision) => void;
}

/**
 * 嵌入 GoalFormDialog 的紧凑「愿景封面与一句话宣言」区：
 * 支持选 6 套离线预设、直接 ⌘V 粘贴截图或选本地图片、填写 1 行愿景宣言。
 */
export function GoalVisionFormField({
  goalName,
  goalId,
  value,
  disabled,
  onChange,
}: GoalVisionFormFieldProps) {
  const mottoId = useId();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const cover = useMemo(
    () => resolveGoalCover(value, { name: goalName, goalId }),
    [value, goalName, goalId],
  );

  const ingestCover = async (file: File) => {
    setBusy(true);
    setErrMsg(null);
    try {
      const dataUrl = await compressVisionFileToDataUrl(file, { maxEdge: 1600, quality: 0.82 });
      onChange({ ...value, customCoverDataUrl: dataUrl, coverPresetId: undefined });
    } catch (err) {
      setErrMsg(formatVisionError(err));
    } finally {
      setBusy(false);
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const file = extractImageFile(e.clipboardData);
    if (!file) return;
    e.preventDefault();
    void ingestCover(file);
  };

  return (
    <div
      onPaste={handlePaste}
      className="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/30 p-3"
      data-testid="goal-form-vision-section"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">愿景封面与一句话宣言（支持 HEIC，macOS 自动转码）</span>
        <div className="flex items-center gap-1.5">
          <input
            ref={fileRef}
            type="file"
            accept={GOAL_VISION_PICKER_ACCEPT}
            disabled={disabled || busy}
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void ingestCover(f);
            }}
          />
          {value.customCoverDataUrl && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={disabled || busy}
              className="h-6 px-2 text-[11px]"
              onClick={() => onChange({ ...value, customCoverDataUrl: undefined })}
            >
              还原预设
            </Button>
          )}
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={disabled || busy}
            className="h-7 gap-1 px-2 text-[11px]"
            onClick={() => fileRef.current?.click()}
          >
            <ImagePlus className="size-3" aria-hidden="true" />
            上传 / ⌘V 粘贴照片
          </Button>
        </div>
      </div>

      {errMsg && (
        <p role="alert" className="text-xs text-negative">
          {errMsg}
        </p>
      )}

      {/* 6 套预设缩略条 */}
      <div className="grid grid-cols-6 gap-1.5 max-sm:grid-cols-3">
        {GOAL_VISION_PRESETS.map((preset) => {
          const active = !cover.isCustom && cover.presetId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              disabled={disabled || busy}
              aria-label={`选择封面：${preset.title}`}
              aria-pressed={active}
              onClick={() =>
                onChange({
                  ...value,
                  coverPresetId: preset.id,
                  customCoverDataUrl: undefined,
                })
              }
              className={cn(
                "flex flex-col overflow-hidden rounded border text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                active ? "border-primary ring-2 ring-primary/30" : "border-border hover:border-foreground/40",
              )}
            >
              <div className="aspect-[16/10] w-full overflow-hidden bg-muted">
                <img src={preset.dataUrl} alt="" className="size-full object-cover" />
              </div>
              <span className="truncate bg-card px-1 py-0.5 text-[11px] text-foreground">{preset.title}</span>
            </button>
          );
        })}
      </div>

      {cover.isCustom && (
        <div className="flex items-center gap-2 rounded border border-border bg-card p-1.5">
          <img src={cover.src} alt="" className="h-9 w-14 rounded object-cover" />
          <span className="text-xs text-muted-foreground">已选用自己的照片作封面</span>
        </div>
      )}

      <Input
        id={mottoId}
        value={value.motto ?? ""}
        maxLength={GOAL_VISION_MOTTO_MAX}
        disabled={disabled}
        placeholder="一句话愿景宣言，例如：冬天去北海道看一次流冰"
        data-testid="goal-form-motto-input"
        className="h-9 text-base sm:text-sm max-sm:h-11"
        onChange={(e) => onChange({ ...value, motto: e.target.value })}
      />
    </div>
  );
}
