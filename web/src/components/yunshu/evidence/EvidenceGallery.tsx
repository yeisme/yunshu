import { useEffect, useMemo, useState } from "react";
import {
  CloudDownload,
  ExternalLink,
  FileText,
  ImageIcon,
  Link2,
  ReceiptText,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type { AttachmentItem } from "@/mygo";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { EvidenceLightbox } from "./EvidenceLightbox";
import {
  evidenceRoleLabel,
  formatEvidenceError,
  formatEvidenceSize,
  getAttachmentRemoteProvider,
  getAttachmentSourceURL,
  isRemoteLinkAttachment,
  promoteRemoteEntityEvidence,
  readEntityEvidenceDataURL,
  remoteProviderLabel,
  removeEntityEvidence,
  type HybridAttachmentItem,
} from "./evidence-service";

export interface EvidenceGalleryProps {
  items: AttachmentItem[];
  loading?: boolean;
  dataset?: string | null;
  onRemoved?: (removed: AttachmentItem) => void;
  /** 远程外链一键转存本地档案后的同步回调 */
  onUpdated?: (updated: AttachmentItem) => void;
  onSelectItem?: (item: AttachmentItem, index: number) => void;
  emptyText?: string;
  compact?: boolean;
  className?: string;
  testId?: string;
}

const thumbMemoryCache = new Map<string, string>();

function extractDisplayHost(rawUrl: string | null): string {
  if (!rawUrl) return "远程链接";
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return rawUrl;
  }
}

function RemoteEvidenceCard({
  item,
  dataset,
  compact,
  onPromoted,
  onRemoved,
}: {
  item: HybridAttachmentItem;
  dataset?: string | null;
  compact?: boolean;
  onPromoted: (updated: HybridAttachmentItem) => void;
  onRemoved?: (removed: AttachmentItem) => void;
}) {
  const [promoting, setPromoting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const safeUrl = getAttachmentSourceURL(item);
  const provider = getAttachmentRemoteProvider(item);
  const providerLabel = remoteProviderLabel(provider, safeUrl);
  const host = extractDisplayHost(safeUrl);

  const handlePromote = async () => {
    if (promoting || removing) return;
    setPromoting(true);
    setError(null);
    try {
      const upgraded = await promoteRemoteEntityEvidence(item.link_id, dataset);
      onPromoted(upgraded);
    } catch (err) {
      setError(formatEvidenceError(err, "转存本地档案"));
    } finally {
      setPromoting(false);
    }
  };

  const handleRemove = async () => {
    if (removing || promoting) return;
    setRemoving(true);
    setError(null);
    try {
      const removed = await removeEntityEvidence(item.link_id, dataset);
      onRemoved?.(removed);
    } catch (err) {
      setError(formatEvidenceError(err, "移除外链凭证"));
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div
      role="group"
      aria-label={`远程链接凭证：${item.caption || item.orig_filename || host}`}
      data-testid={`evidence-card-${item.link_id}`}
      data-storage-mode="remote_link"
      className={cn(
        "flex flex-col overflow-hidden rounded-xl border border-border bg-card text-left transition-colors hover:border-foreground/35",
        compact ? "min-h-24" : "min-h-28",
      )}
    >
      <div className="relative flex aspect-[4/3] w-full flex-col items-center justify-center gap-1.5 bg-muted/45 px-2.5 text-center">
        <span className="flex size-8 items-center justify-center rounded-xl border border-border bg-card text-primary">
          <Link2 className="size-4" strokeWidth={1.75} aria-hidden="true" />
        </span>
        <span
          data-testid={`evidence-provider-badge-${item.link_id}`}
          className="inline-flex items-center rounded-md border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary"
        >
          {providerLabel} · 外链
        </span>
        <span className="max-w-full truncate text-[11px] text-muted-foreground" title={safeUrl ?? undefined}>
          {host}
        </span>

        <span className="absolute top-1.5 left-1.5 rounded bg-popover/90 px-1.5 py-0.5 text-[11px] font-medium text-foreground ring-1 ring-border">
          {evidenceRoleLabel(item.role)}
        </span>

        {onRemoved && (
          <button
            type="button"
            disabled={removing || promoting}
            aria-label="移除远程外链凭证"
            title="移除该外链凭证"
            data-testid={`evidence-remote-remove-${item.link_id}`}
            onClick={() => void handleRemove()}
            className="absolute top-1.5 right-1.5 inline-flex size-6 cursor-pointer items-center justify-center rounded-md bg-popover/90 text-muted-foreground ring-1 ring-border transition-colors hover:text-negative focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            <Trash2 className="size-3" aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col justify-between gap-1.5 px-2 py-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-xs font-medium text-foreground">
            {item.caption || item.orig_filename || host}
          </span>
          <span className="truncate text-[11px] text-muted-foreground">
            仅存远程引用 · 未落盘
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {safeUrl && (
            <a
              href={safeUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid={`evidence-remote-open-${item.link_id}`}
              className="inline-flex min-h-7 items-center gap-1 rounded-md border border-border bg-background px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
              打开外链
            </a>
          )}
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={promoting || removing}
            data-testid={`evidence-promote-btn-${item.link_id}`}
            onClick={() => void handlePromote()}
            className="h-7 px-2 text-[11px]"
          >
            <CloudDownload className="size-3 shrink-0" aria-hidden="true" />
            {promoting ? "转存中…" : "转存本地档案"}
          </Button>
        </div>

        {error && (
          <p role="alert" className="text-[11px] leading-4 text-negative">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

function isRenderableImageUrl(raw: string | null | undefined): raw is string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("data:")) {
    // Reject empty data URLs like "data:image/png;base64,"
    const commaIdx = trimmed.indexOf(",");
    return commaIdx > 5 && trimmed.slice(commaIdx + 1).trim().length > 0;
  }
  return trimmed.startsWith("blob:") || trimmed.startsWith("https://") || trimmed.startsWith("http://");
}

function EvidenceThumbCard({
  item,
  index,
  dataset,
  compact,
  onOpen,
}: {
  item: HybridAttachmentItem;
  index: number;
  dataset?: string | null;
  compact?: boolean;
  onOpen: (index: number) => void;
}) {
  const isPdf = item.mime_type === "application/pdf";
  const isReceiptLike =
    item.role === "receipt" || item.role === "invoice" || item.role === "payment_proof";
  const cacheKey = `${dataset || "default"}:${item.link_id}:${item.has_thumb ? "t" : "f"}`;
  const [thumbUrl, setThumbUrl] = useState<string | null>(() => {
    if (isPdf) return null;
    const cached = thumbMemoryCache.get(cacheKey);
    return isRenderableImageUrl(cached) ? cached : null;
  });
  const [thumbFailed, setThumbFailed] = useState<boolean>(
    () => !isPdf && item.byte_size === 0 && !item.blob_id && !isRenderableImageUrl(thumbMemoryCache.get(cacheKey)),
  );

  const sourceUrl = getAttachmentSourceURL(item);
  const providerTag = sourceUrl
    ? remoteProviderLabel(item.remote_provider, sourceUrl)
    : null;

  useEffect(() => {
    if (isPdf) {
      setThumbUrl(null);
      setThumbFailed(false);
      return;
    }
    const cached = thumbMemoryCache.get(cacheKey);
    if (isRenderableImageUrl(cached)) {
      setThumbUrl(cached);
      setThumbFailed(false);
      return;
    }
    setThumbUrl(null);
    setThumbFailed(false);
    let alive = true;
    readEntityEvidenceDataURL(item.link_id, item.has_thumb, dataset).then(
      (res) => {
        if (!alive) return;
        const url = res?.data_url;
        if (isRenderableImageUrl(url)) {
          thumbMemoryCache.set(cacheKey, url);
          setThumbUrl(url);
          setThumbFailed(false);
        } else {
          setThumbUrl(null);
          setThumbFailed(true);
        }
      },
      () => {
        if (alive) {
          setThumbUrl(null);
          setThumbFailed(true);
        }
      },
    );
    return () => {
      alive = false;
    };
  }, [cacheKey, dataset, isPdf, item.has_thumb, item.link_id]);

  const FallbackGlyph = isReceiptLike ? ReceiptText : ImageIcon;

  return (
    <button
      type="button"
      onClick={() => onOpen(index)}
      data-testid={`evidence-card-${item.link_id}`}
      data-storage-mode="local"
      aria-label={`查看凭证：${item.caption || item.orig_filename || evidenceRoleLabel(item.role)}`}
      className={cn(
        "group flex cursor-pointer flex-col overflow-hidden rounded-xl border border-border bg-card text-left transition-colors hover:border-foreground/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        compact ? "min-h-24" : "min-h-28",
      )}
    >
      <div className="relative aspect-[4/3] w-full overflow-hidden bg-muted/40">
        {isPdf ? (
          <div className="flex size-full flex-col items-center justify-center gap-1 px-2 text-center">
            <FileText className="size-6 text-foreground" strokeWidth={1.75} aria-hidden="true" />
            <span className="rounded border border-border bg-card px-1.5 py-0.5 text-[11px] font-medium text-foreground">
              PDF
            </span>
          </div>
        ) : thumbUrl && !thumbFailed ? (
          <img
            src={thumbUrl}
            alt={item.caption || item.orig_filename || "凭证缩略图"}
            loading="lazy"
            decoding="async"
            onError={() => {
              thumbMemoryCache.delete(cacheKey);
              setThumbUrl(null);
              setThumbFailed(true);
            }}
            className="size-full object-cover transition-transform duration-200 ease-out group-hover:scale-[1.025] motion-reduce:transition-none"
          />
        ) : thumbFailed ? (
          <div
            data-testid={`evidence-thumb-fallback-${item.link_id}`}
            className="flex size-full flex-col items-center justify-center gap-1.5 px-2.5 text-center"
          >
            <span className="flex size-9 items-center justify-center rounded-xl border border-border bg-card text-muted-foreground shadow-xs">
              <FallbackGlyph className="size-4" strokeWidth={1.75} aria-hidden="true" />
            </span>
            <span className="max-w-full truncate text-[11px] font-medium text-muted-foreground">
              {isReceiptLike ? "票据凭证" : "图片凭证"}
            </span>
          </div>
        ) : (
          <Skeleton className="size-full rounded-none" />
        )}

        <span className="absolute top-1.5 left-1.5 rounded bg-popover/90 px-1.5 py-0.5 text-[11px] font-medium text-foreground ring-1 ring-border">
          {evidenceRoleLabel(item.role)}
        </span>
        {providerTag && (
          <span
            title={`已从${providerTag}抓取并本地归档`}
            className="absolute top-1.5 right-1.5 rounded bg-popover/90 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground ring-1 ring-border"
          >
            {providerTag}
          </span>
        )}
        {item.exif_stripped && (
          <span
            title="已清除 EXIF/GPS 位置元数据"
            className="absolute right-1.5 bottom-1.5 inline-flex items-center gap-0.5 rounded bg-popover/90 px-1 py-0.5 text-[11px] text-positive ring-1 ring-border"
          >
            <ShieldCheck className="size-3" aria-hidden="true" />
          </span>
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-0.5 px-2 py-1.5">
        <span className="truncate text-xs font-medium text-foreground">
          {item.caption || item.orig_filename}
        </span>
        <span className="num truncate text-[11px] text-muted-foreground">
          {formatEvidenceSize(item.byte_size)}
        </span>
      </div>
    </button>
  );
}

/**
 * 混合凭证画廊（本地归档 + 远程外链引用）：
 * - 本地归档项懒加载缩略图（Attachments.readDataURL(linkID, true)），点击打开全屏 Lightbox
 * - 远程外链项（storage_mode === "remote_link"）展示提供商徽标（飞书 / S3 / OSS / iCloud / WebDAV / 外链）、
 *   安全外链打开（rel="noopener noreferrer"）与一键「转存本地档案」按钮
 */
export function EvidenceGallery({
  items,
  loading = false,
  dataset,
  onRemoved,
  onUpdated,
  onSelectItem,
  emptyText = "尚未附带凭证截图或电子发票",
  compact = false,
  className,
  testId = "evidence-gallery",
}: EvidenceGalleryProps) {
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [promotedOverrides, setPromotedOverrides] = useState<Record<string, HybridAttachmentItem>>({});

  const effectiveItems = useMemo<HybridAttachmentItem[]>(
    () =>
      items.map((item) => {
        const override = promotedOverrides[item.link_id];
        return override ?? (item as HybridAttachmentItem);
      }),
    [items, promotedOverrides],
  );

  const localItems = useMemo(
    () => effectiveItems.filter((item) => !isRemoteLinkAttachment(item)),
    [effectiveItems],
  );

  if (loading && effectiveItems.length === 0) {
    return (
      <div className={cn("grid grid-cols-2 gap-2 sm:grid-cols-3", className)} aria-busy="true">
        <Skeleton className="aspect-[4/3] w-full rounded-lg" />
        <Skeleton className="aspect-[4/3] w-full rounded-lg" />
      </div>
    );
  }

  if (effectiveItems.length === 0) {
    return (
      <p
        data-testid={`${testId}-empty`}
        className={cn(
          "rounded-lg border border-border bg-muted/20 px-3 py-3 text-center text-xs text-muted-foreground",
          className,
        )}
      >
        {emptyText}
      </p>
    );
  }

  return (
    <>
      <div
        data-testid={testId}
        className={cn(
          "grid gap-2",
          compact ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-2 sm:grid-cols-3",
          className,
        )}
      >
        {effectiveItems.map((item, idx) => {
          if (isRemoteLinkAttachment(item)) {
            return (
              <RemoteEvidenceCard
                key={item.link_id}
                item={item}
                dataset={dataset}
                compact={compact}
                onPromoted={(upgraded) => {
                  setPromotedOverrides((prev) => ({ ...prev, [upgraded.link_id]: upgraded }));
                  onUpdated?.(upgraded);
                }}
                onRemoved={onRemoved}
              />
            );
          }

          const localIdx = localItems.findIndex((x) => x.link_id === item.link_id);
          return (
            <EvidenceThumbCard
              key={item.link_id}
              item={item}
              index={localIdx >= 0 ? localIdx : idx}
              dataset={dataset}
              compact={compact}
              onOpen={(openIdx) => {
                if (onSelectItem) {
                  onSelectItem(item, idx);
                } else {
                  setLightboxIndex(openIdx);
                }
              }}
            />
          );
        })}
      </div>

      {!onSelectItem && localItems.length > 0 && (
        <EvidenceLightbox
          open={lightboxIndex !== null}
          items={localItems}
          index={lightboxIndex ?? 0}
          dataset={dataset}
          onIndexChange={(next) => setLightboxIndex(next)}
          onClose={() => setLightboxIndex(null)}
          onRemoved={(removed) => {
            onRemoved?.(removed);
          }}
        />
      )}
    </>
  );
}
