import {
  useEffect,
  useId,
  useRef,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { BookOpen, X } from "@/lib/ink-icons";
import { Button } from "@/components/ui/button";
import { FolioBook, type FolioEdition } from "./FolioBook";
import type { FolioDocumentMeta } from "./editorial-markdown";

export interface FolioFullscreenDialogProps {
  edition?: FolioEdition;
  headingSlot?: ReactNode;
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
  edition,
  headingSlot,
  onOpenChange,
  content,
  meta,
  actions,
  testId,
}: FolioFullscreenDialogProps) {
  const titleId = useId();
  const stageRef = useRef<HTMLDivElement>(null);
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

    const focusBook = () => {
      (stageRef.current?.querySelector<HTMLElement>(".ys-folio-root") ?? closeButtonRef.current)?.focus({ preventScroll: true });
    };
    let focusTimer = window.requestAnimationFrame(focusBook);
    const onBlur = (event: FocusEvent) => {
      if (event.relatedTarget || !(event.target instanceof Node) || !stageRef.current?.contains(event.target)) return;
      // A page replacement or a newly disabled end-stop can strand keyboard
      // focus on body. Leave focus alone when the user has opened a portal.
      window.cancelAnimationFrame(focusTimer);
      focusTimer = window.requestAnimationFrame(() => {
        if (document.activeElement === document.body && !stageRef.current?.closest('[aria-hidden="true"]')) focusBook();
      });
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const stage = stageRef.current;
      if (!stage || e.defaultPrevented || !(e.target instanceof Node) || stage.closest('[aria-hidden="true"]')) return;
      if (!stage.contains(e.target) && e.target !== document.body) return;
      if (e.key === "Tab") {
        const focusable = Array.from(stage.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), [href], [tabindex="0"]'
        )).filter(el => el.getClientRects().length && el.tabIndex >= 0 && !el.closest("[inert]"));
        const first = focusable[0], last = focusable.at(-1);
        if (first && last && (e.target === document.body || (e.shiftKey ? e.target === first : e.target === last))) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }
      if (e.key === "Escape") {
        e.preventDefault();
        onOpenChangeRef.current(false);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onBlur, true);

    return () => {
      window.cancelAnimationFrame(focusTimer);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onBlur, true);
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
      data-edition={edition ? "print" : undefined}
      data-testid={testId ?? "folio-fullscreen-dialog"}
      onClick={handleBackdropClick}
    >
      <div
        ref={stageRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="ys-folio-fullscreen-stage"
        data-testid={testId ? `${testId}-stage` : "folio-fullscreen-stage"}
      >
        <div className="ys-folio-fullscreen-topbar">
          {headingSlot ? <><h2 className="sr-only" id={titleId}>{heading}</h2>{headingSlot}</> :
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
          </div>}

          <div className="ys-folio-actions flex shrink-0 items-center gap-2">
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

        <div className="ys-folio-body min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
          <FolioBook
            edition={edition}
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
