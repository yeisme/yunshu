import { useEffect, useRef, useState, type ReactNode } from "react";
import { Download, ReceiptText, X } from "@/lib/ink-icons";
import { Dialog } from "radix-ui";
import { Button } from "@/components/ui/button";
import { readLedgerMatches, useLedgerRead } from "@/lib/ledger-page";
import { readMonthReview } from "@/lib/month-review";
import { usePrivacy } from "@/lib/privacy";
import { posterContent, posterPages, posterSize, type PosterSource } from "@/lib/review-poster";
import type { EntryRow, ReviewDay } from "@/mygo";

export function ReviewOverlay({ title, onClose, children }: {
  title: string; onClose: () => void; children: ReactNode;
}) {
  const origin = useRef(typeof document === "undefined" ? null : document.activeElement);
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="ys-review-scrim" />
      <Dialog.Content className="ys-review-overlay" aria-describedby={undefined}
        onCloseAutoFocus={event => {
          if (origin.current instanceof HTMLElement && origin.current.isConnected) {
            event.preventDefault();
            origin.current.focus({ preventScroll: true });
          }
        }}>
        <header><Dialog.Title>{title}</Dialog.Title>
          <Dialog.Close type="button" aria-label="关闭"><X size={18} aria-hidden="true" /></Dialog.Close>
        </header>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

export function DayReceiptButton({ date, day, rows, cutoff, masked }: {
  date: string; day?: ReviewDay; rows?: readonly EntryRow[]; cutoff?: string; masked?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const read = useLedgerRead(open && !day ? JSON.stringify([date, cutoff]) : null,
    signal => readMonthReview(date.slice(0, 7), signal));
  const point = day ?? read.data?.days.find(d => d.date === date);
  // The ledger list is paginated and may have additional filters. A daily
  // receipt must include every matching row for the statement's cutoff.
  const matches = useLedgerRead(open && !rows ? JSON.stringify([date, cutoff]) : null,
    signal => readLedgerMatches({ from: date, to: date, as_of: cutoff }, signal));
  const items = rows ?? matches.data;
  const failed = read.error ? read : matches.error ? matches : null;
  const loading = read.loading || matches.loading;
  return <div className="ys-receipt-open">
    <Button type="button" disabled={loading} size="sm" variant="outline" data-testid="review-save-day"
      onClick={() => failed ? failed.reload() : setOpen(true)}>
      <ReceiptText aria-hidden="true" size={16} />{failed ? "读取失败，重试" : loading ? "读取中…" : "保存单日小票"}
    </Button>
    {open && point && items && <ReviewShareDialog source={{ kind: "day", day: point, rows: items }} masked={!!masked} onClose={() => setOpen(false)} />}
  </div>;
}

export function ReviewShareDialog({ source, masked, onClose }: {
  source: PosterSource; masked: boolean; onClose: () => void;
}) {
  const { masked: globalMask } = usePrivacy();
  const locked = globalMask || masked;
  const [show, setShow] = useState(false);
  const [page, setPage] = useState(0);
  const pageCount = posterPages(source);
  const visible = !locked && show;
  const label = source.kind === "month" ? "月度账本" : "单日小票";
  useEffect(() => { if (locked) setShow(false); }, [locked]);
  return <ReviewOverlay title={label + "预览"} onClose={onClose}>
    <PosterPreview source={source} page={page} visible={visible} label={label}>
      {pageCount > 1 && <div className="ys-image-pages">
        <Button variant="ghost" size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>上一张</Button>
        {page + 1} / {pageCount}
        <Button variant="ghost" size="sm" disabled={page === pageCount - 1} onClick={() => setPage(page + 1)}>下一张</Button>
      </div>}
      <label><input type="checkbox" checked={visible} disabled={locked} onChange={e => setShow(e.target.checked)} />
        {locked ? "隐私保护已开启" : "在图片中显示金额"}
      </label>
    </PosterPreview>
  </ReviewOverlay>;
}

function PosterPreview({ source, visible, page, label, children }: {
  source: PosterSource; visible: boolean; page: number; label: string; children: ReactNode;
}) {
  const [attempt, retry] = useState(0);
  const [image, setImage] = useState<{ url: string; filename: string; key: string } | null>(null);
  const [error, setError] = useState(false);
  const [zoom, setZoom] = useState(false);
  const content = posterContent(source, visible, page);
  const { width, height } = posterSize(content);
  // A stable key also invalidates an open preview when the underlying ledger changes.
  const documentKey = JSON.stringify(content);
  // Invalidate synchronously when a privacy change arrives. Keep the checkbox
  // mounted so focus and keyboard navigation survive a preview refresh.
  const result = image?.key === documentKey ? image : null;
  useEffect(() => {
    let active = true, url = "";
    setImage(null);
    setError(false);
    setZoom(false);
    void import("@/lib/draw-review-poster").then(async ({ drawReviewPoster }) => {
      if (!active) return;
      const blob = await drawReviewPoster(content);
      if (!active) return;
      url = URL.createObjectURL(blob);
      const suffix = content.kind === "day" && content.pages > 1 ? "-" + (page + 1) : "";
      setImage({ url, key: documentKey, filename: `云枢-${label}-${content.date}${suffix}.png` });
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; if (url) URL.revokeObjectURL(url); };
  }, [documentKey, attempt, label, page]);
  return <>
    <div className="ys-share-preview" style={{ aspectRatio: width + " / " + height }}>
      {error ? <Button onClick={() => retry(n => n + 1)}>图片生成失败，重试</Button>
        : result ? <button type="button" className="ys-poster-zoom" data-long={height > width * 1.5 || undefined}
            aria-pressed={zoom} title={zoom ? "缩小预览" : "放大预览"} aria-label={"放大" + label + "预览"}
            onClick={e => {
              const button = e.currentTarget;
              const area = button.parentElement!;
              const img = button.querySelector("img")!;
              const rect = img.getBoundingClientRect();
              const x = e.detail ? (e.clientX - rect.left) / rect.width : 0.5;
              const y = e.detail ? (e.clientY - rect.top) / rect.height : 0.5;
              setZoom(!zoom);
              requestAnimationFrame(() => {
                // Keep the tapped detail visible, including on a long receipt.
                area.scrollLeft = img.clientWidth * x - area.clientWidth / 2;
                area.scrollTop = img.clientHeight * y - area.clientHeight / 2;
              });
            }}>
            <img src={result.url} width={width} height={height} draggable={false} alt={label + (visible ? "，显示金额" : "，已隐藏金额")} />
          </button>
        : <p role="status">正在生成预览…</p>}
    </div>
    <footer>
      <div>{children}<p>图片隐藏商户和账户信息，仅在本机生成。</p></div>
      {result ? <a className="ys-statement-action" href={result.url} download={result.filename} data-testid="review-download">
        <Download size={16} aria-hidden="true" />保存 PNG
      </a> : <Button type="button" disabled>保存 PNG</Button>}
    </footer>
  </>;
}
