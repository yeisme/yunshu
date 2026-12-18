import {
  useEffect,
  useId,
  useRef,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { BookOpen, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FolioBook } from "./FolioBook";
import type { FolioDocumentMeta } from "./editorial-markdown";

export interface FolioFullscreenDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  content: string;
  meta?: Partial<FolioDocumentMeta>;
  actions?: ReactNode;
  testId?: string;
}

/**
 * 全屏书房精读台（UI-SYSTEM-V4 Overlay 层）：
 * 使用独立 React Portal + `.ys-folio-fullscreen-backdrop` / `.ys-folio-fullscreen-stage`，
 * 完整承载 `<FolioBook defaultMedium="book" />`，支持 Escape 退出、点击遮罩退出与焦点归还。
 */
export function FolioFullscreenDialog({
  open,
  onOpenChange,
  content,
  meta,
  actions,
  testId,
}: FolioFullscreenDialogProps) {
  const titleId = useId();
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  useEffect(() => {
    if (!open || typeof document === "undefined") return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const focusTimer = window.requestAnimationFrame(() => {
      closeButtonRef.current?.focus({ preventScroll: true });
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        onOpenChangeRef.current(false);
      }
    };

    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.cancelAnimationFrame(focusTimer);
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = prevOverflow;
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus({ preventScroll: true });
      }
    };
  }, [open]);

  if (!open) return null;

  const heading = meta?.title?.trim() || "全屏书房精读台";

  const handleBackdropClick = (e: MouseEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) {
      onOpenChange(false);
    }
  };

  const overlay = (
    <div
      className="ys-folio-fullscreen-backdrop"
      data-testid={testId ?? "folio-fullscreen-dialog"}
      onClick={handleBackdropClick}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="ys-folio-fullscreen-stage"
        data-testid={testId ? `${testId}-stage` : "folio-fullscreen-stage"}
      >
        <div className="ys-folio-fullscreen-topbar">
          <div className="flex min-w-0 items-center gap-2.5">
            <BookOpen
              className="size-4 shrink-0 text-primary"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <h2 id={titleId} className="truncate text-sm font-semibold">
              {heading}
            </h2>
            {meta?.kind && (
              <span className="shrink-0 rounded-md border border-border px-2 py-0.5 text-2xs text-muted-foreground">
                {meta.kind}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {actions}
            <Button
              ref={closeButtonRef}
              type="button"
              size="sm"
              variant="outline"
              aria-label="退出全屏精读"
              data-testid={
                testId ? `${testId}-close` : "folio-fullscreen-close"
              }
              onClick={() => onOpenChange(false)}
            >
              <X className="size-4" strokeWidth={1.75} aria-hidden="true" />
              <span>退出精读</span>
            </Button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
          <FolioBook
            content={content}
            meta={meta}
            defaultMedium="book"
            allowFullscreen={false}
            testId={testId ? `${testId}-book` : "folio-fullscreen-book"}
          />
        </div>
      </div>
    </div>
  );

  if (typeof document === "undefined") {
    return overlay;
  }

  return createPortal(overlay, document.body);
}
