import { useEffect, useState } from "react";
import { FileText, ImageIcon, ShieldCheck } from "lucide-react";
import type { AttachmentItem } from "@/mygo";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { EvidenceLightbox } from "./EvidenceLightbox";
import {
  evidenceRoleLabel,
  formatEvidenceSize,
  readEntityEvidenceDataURL,
} from "./evidence-service";

export interface EvidenceGalleryProps {
  items: AttachmentItem[];
  loading?: boolean;
  dataset?: string | null;
  onRemoved?: (removed: AttachmentItem) => void;
  onSelectItem?: (item: AttachmentItem, index: number) => void;
  emptyText?: string;
  compact?: boolean;
  className?: string;
  testId?: string;
}

const thumbMemoryCache = new Map<string, string>();

function EvidenceThumbCard({
  item,
  index,
  dataset,
  compact,
  onOpen,
}: {
  item: AttachmentItem;
  index: number;
  dataset?: string | null;
  compact?: boolean;
  onOpen: (index: number) => void;
}) {
  const isPdf = item.mime_type === "application/pdf";
  const cacheKey = `${dataset || "default"}:${item.link_id}:${item.has_thumb ? "t" : "f"}`;
  const [thumbUrl, setThumbUrl] = useState<string | null>(() =>
    isPdf ? null : thumbMemoryCache.get(cacheKey) ?? null,
  );
  const [thumbFailed, setThumbFailed] = useState(false);

  useEffect(() => {
    if (isPdf) return;
    const cached = thumbMemoryCache.get(cacheKey);
    if (cached) {
      setThumbUrl(cached);
      return;
    }
    let alive = true;
    readEntityEvidenceDataURL(item.link_id, item.has_thumb, dataset).then(
      (res) => {
        if (alive) {
          thumbMemoryCache.set(cacheKey, res.data_url);
          setThumbUrl(res.data_url);
        }
      },
      () => {
        if (alive) setThumbFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [cacheKey, dataset, isPdf, item.has_thumb, item.link_id]);

  return (
    <button
      type="button"
      onClick={() => onOpen(index)}
      data-testid={`evidence-card-${item.link_id}`}
      aria-label={`查看凭证：${item.caption || item.orig_filename || evidenceRoleLabel(item.role)}`}
      className={cn(
        "group flex flex-col overflow-hidden rounded-lg border border-border bg-card text-left transition-colors hover:border-foreground/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        compact ? "min-h-24" : "min-h-28",
      )}
    >
      <div className="relative aspect-[4/3] w-full overflow-hidden bg-muted/50">
        {isPdf ? (
          <div className="flex size-full flex-col items-center justify-center gap-1 px-2 text-center">
            <FileText className="size-6 text-foreground" strokeWidth={1.75} aria-hidden="true" />
            <span className="rounded border border-border bg-card px-1.5 py-0.5 text-[11px] font-medium text-foreground">
              PDF
            </span>
          </div>
        ) : thumbUrl ? (
          <img
            src={thumbUrl}
            alt={item.caption || item.orig_filename || "凭证缩略图"}
            loading="lazy"
            decoding="async"
            className="size-full object-cover transition-transform duration-200 ease-out group-hover:scale-[1.025] motion-reduce:transition-none"
          />
        ) : thumbFailed ? (
          <div className="flex size-full items-center justify-center text-muted-foreground">
            <ImageIcon className="size-5" aria-hidden="true" />
          </div>
        ) : (
          <Skeleton className="size-full rounded-none" />
        )}

        <span className="absolute top-1.5 left-1.5 rounded bg-popover/90 px-1.5 py-0.5 text-[11px] font-medium text-foreground ring-1 ring-border">
          {evidenceRoleLabel(item.role)}
        </span>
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
 * 凭证缩略图画廊：
 * - 懒加载缩略图（Attachments.readDataURL(linkID, true)），PDF 显示文件徽章卡片
 * - 点击打开全屏 Lightbox 预览、缩放与软删确认
 */
export function EvidenceGallery({
  items,
  loading = false,
  dataset,
  onRemoved,
  onSelectItem,
  emptyText = "尚未附带凭证截图或电子发票",
  compact = false,
  className,
  testId = "evidence-gallery",
}: EvidenceGalleryProps) {
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  if (loading && items.length === 0) {
    return (
      <div className={cn("grid grid-cols-2 gap-2 sm:grid-cols-3", className)} aria-busy="true">
        <Skeleton className="aspect-[4/3] w-full rounded-lg" />
        <Skeleton className="aspect-[4/3] w-full rounded-lg" />
      </div>
    );
  }

  if (items.length === 0) {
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
        {items.map((item, idx) => (
          <EvidenceThumbCard
            key={item.link_id}
            item={item}
            index={idx}
            dataset={dataset}
            compact={compact}
            onOpen={(openIdx) => {
              if (onSelectItem) {
                onSelectItem(item, openIdx);
              } else {
                setLightboxIndex(openIdx);
              }
            }}
          />
        ))}
      </div>

      {!onSelectItem && (
        <EvidenceLightbox
          open={lightboxIndex !== null}
          items={items}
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
