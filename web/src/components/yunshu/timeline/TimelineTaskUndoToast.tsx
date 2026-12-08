import { useEffect, useState, type FocusEvent } from "react";
import { CheckCircle2, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const MAX_UNDO_ITEMS = 5;
export const UNDO_TTL_MS = 5000;

export type UndoCompletionItem =
  | {
      key: string; // `task:${taskId}`
      kind: "task";
      taskId: string;
      title: string;
      completedAt: number;
    }
  | {
      key: string; // `subtask:${taskId}:${subtaskId}`
      kind: "subtask";
      taskId: string;
      subtaskId: string;
      parentTitle: string;
      title: string;
      completedAt: number;
    };

export function makeTaskUndoKey(taskId: string): string {
  return `task:${taskId}`;
}

export function makeSubtaskUndoKey(taskId: string, subtaskId: string): string {
  return `subtask:${taskId}:${subtaskId}`;
}

export function pushUndoItem(
  stack: readonly UndoCompletionItem[],
  item: UndoCompletionItem,
  maxItems = MAX_UNDO_ITEMS,
): UndoCompletionItem[] {
  const deduped = stack.filter((entry) => entry.key !== item.key);
  const next = [...deduped, item];
  if (next.length > maxItems) {
    return next.slice(next.length - maxItems);
  }
  return next;
}

export function popUndoItem(
  stack: readonly UndoCompletionItem[],
): { item: UndoCompletionItem | null; rest: UndoCompletionItem[] } {
  if (stack.length === 0) {
    return { item: null, rest: [] };
  }
  const item = stack[stack.length - 1]!;
  return { item, rest: stack.slice(0, -1) };
}

export function pruneUndoForTask(
  stack: readonly UndoCompletionItem[],
  taskId: string,
): UndoCompletionItem[] {
  return stack.filter((entry) => entry.taskId !== taskId);
}

export function pruneUndoForSubtask(
  stack: readonly UndoCompletionItem[],
  taskId: string,
  subtaskId: string,
): UndoCompletionItem[] {
  return stack.filter(
    (entry) => !(entry.kind === "subtask" && entry.taskId === taskId && entry.subtaskId === subtaskId),
  );
}

export function pruneUndoForTaskIds(
  stack: readonly UndoCompletionItem[],
  taskIds: ReadonlySet<string>,
): UndoCompletionItem[] {
  if (taskIds.size === 0) return stack.slice();
  return stack.filter((entry) => !taskIds.has(entry.taskId));
}

export interface UndoShortcutEventLike {
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  key: string;
}

export interface UndoShortcutDocLike {
  activeElement?: unknown;
  querySelector?: (selector: string) => unknown;
}

function isEditableElementLike(el: unknown): boolean {
  if (!el || typeof el !== "object") return false;
  const node = el as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  const tag = typeof node.tagName === "string" ? node.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (node.isContentEditable === true) {
    return true;
  }
  const contentEditable = node.getAttribute?.("contenteditable");
  if (contentEditable === "" || contentEditable === "true" || contentEditable === "plaintext-only") {
    return true;
  }
  return false;
}

export function shouldHandleUndoShortcut(
  e: UndoShortcutEventLike,
  stackLength: number,
  doc?: UndoShortcutDocLike | null,
): boolean {
  if (stackLength <= 0) return false;
  if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return false;
  if (e.key.toLowerCase() !== "z") return false;
  if (isEditableElementLike(doc?.activeElement)) return false;
  const openDialog = doc?.querySelector?.(
    '[role="dialog"]:not([data-state="closed"]), [role="alertdialog"]:not([data-state="closed"])',
  );
  if (openDialog) return false;
  return true;
}

export interface UndoCountdownState {
  remainingMs: number;
  paused: boolean;
  startedAtMs: number | null;
}

export function createUndoCountdownState(
  nowMs: number,
  ttlMs = UNDO_TTL_MS,
  paused = false,
): UndoCountdownState {
  return {
    remainingMs: Math.max(0, ttlMs),
    paused,
    startedAtMs: paused ? null : nowMs,
  };
}

export function getUndoRemainingMs(state: UndoCountdownState, nowMs: number): number {
  if (state.paused || state.startedAtMs === null) {
    return Math.max(0, state.remainingMs);
  }
  const elapsed = Math.max(0, nowMs - state.startedAtMs);
  return Math.max(0, state.remainingMs - elapsed);
}

export function pauseUndoCountdown(state: UndoCountdownState, nowMs: number): UndoCountdownState {
  if (state.paused) return state;
  return {
    remainingMs: getUndoRemainingMs(state, nowMs),
    paused: true,
    startedAtMs: null,
  };
}

export function resumeUndoCountdown(state: UndoCountdownState, nowMs: number): UndoCountdownState {
  if (!state.paused) return state;
  return {
    remainingMs: Math.max(0, state.remainingMs),
    paused: false,
    startedAtMs: nowMs,
  };
}

export function formatUndoItemLabel(item: UndoCompletionItem): string {
  if (item.kind === "subtask") {
    return `${item.parentTitle} · ${item.title}`;
  }
  return item.title;
}

export interface TimelineTaskUndoToastProps {
  items: readonly UndoCompletionItem[];
  ttlMs?: number;
  remainingMs?: number;
  paused?: boolean;
  liveAnnouncement?: string;
  onUndo: () => void;
  onDismiss: () => void;
  onPauseChange?: (paused: boolean) => void;
  className?: string;
}

export function TimelineTaskUndoToast({
  items,
  ttlMs = UNDO_TTL_MS,
  remainingMs = UNDO_TTL_MS,
  paused = false,
  liveAnnouncement = "",
  onUndo,
  onDismiss,
  onPauseChange,
  className,
}: TimelineTaskUndoToastProps) {
  const latest = items.length > 0 ? items[items.length - 1]! : null;
  const safeTtl = Math.max(1, ttlMs);
  const clampedRemaining = Math.max(0, Math.min(safeTtl, remainingMs));
  const initialScale = clampedRemaining / safeTtl;
  const cycleKey = latest ? `${latest.key}:${latest.completedAt}:${paused ? "p" : "r"}:${clampedRemaining}` : "";

  const [barScale, setBarScale] = useState<number>(initialScale);
  const [barDurationMs, setBarDurationMs] = useState<number>(0);

  useEffect(() => {
    if (!latest) return;
    setBarScale(initialScale);
    setBarDurationMs(0);
    if (paused || clampedRemaining <= 0) {
      return;
    }
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
      return;
    }
    let rafId2 = 0;
    const rafId1 = window.requestAnimationFrame(() => {
      rafId2 = window.requestAnimationFrame(() => {
        setBarDurationMs(clampedRemaining);
        setBarScale(0);
      });
    });
    return () => {
      window.cancelAnimationFrame(rafId1);
      if (rafId2) window.cancelAnimationFrame(rafId2);
    };
  }, [cycleKey, latest, paused, clampedRemaining, initialScale]);

  const handleBlurCapture = (event: FocusEvent<HTMLDivElement>) => {
    const nextTarget = event.relatedTarget as Node | null;
    if (nextTarget && event.currentTarget.contains(nextTarget)) {
      return;
    }
    onPauseChange?.(false);
  };

  return (
    <>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="timeline-task-undo-live"
        className="sr-only"
      >
        {liveAnnouncement}
      </div>

      {latest ? (
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-testid="timeline-task-undo-toast"
          data-undo-count={items.length}
          data-undo-paused={paused ? "true" : "false"}
          onMouseEnter={() => onPauseChange?.(true)}
          onMouseLeave={() => onPauseChange?.(false)}
          onFocusCapture={() => onPauseChange?.(true)}
          onBlurCapture={handleBlurCapture}
          className={cn(
            "ys-toast-enter ys-floating-inspector fixed z-30 overflow-hidden rounded-xl border border-border bg-popover/95 text-popover-foreground shadow-lg",
            "max-md:inset-x-4 max-md:bottom-[calc(8.25rem+env(safe-area-inset-bottom))]",
            "md:bottom-6 md:left-6 md:max-w-sm md:w-full",
            className,
          )}
        >
          <div className="flex items-center gap-2.5 px-3.5 py-2.5">
            <span
              aria-hidden="true"
              className="grid size-7 shrink-0 place-items-center rounded-full bg-positive-bg text-positive"
            >
              <CheckCircle2 className="size-4" strokeWidth={2} aria-hidden="true" />
            </span>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-xs font-semibold text-foreground">
                  已完成「{formatUndoItemLabel(latest)}」
                </span>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                <span>{latest.kind === "subtask" ? "子步骤已保存" : "进度已立即保存"}</span>
                {items.length > 1 ? (
                  <span
                    data-testid="timeline-task-undo-count"
                    className="num rounded-full bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground"
                  >
                    可连续撤销 {items.length} 项
                  </span>
                ) : null}
                <kbd
                  aria-hidden="true"
                  className="ys-kbd num hidden rounded px-1 py-0.5 font-mono text-[11px] leading-none text-muted-foreground md:inline-flex"
                >
                  ⌘Z
                </kbd>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                size="sm"
                variant="default"
                data-testid="timeline-task-undo-btn"
                onClick={onUndo}
                className="shrink-0 max-md:h-9"
              >
                <RotateCcw className="size-3.5" strokeWidth={2} aria-hidden="true" />
                <span>撤销</span>
              </Button>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label="关闭撤销提示"
                data-testid="timeline-task-undo-dismiss"
                onClick={onDismiss}
                className="shrink-0 text-muted-foreground hover:text-foreground max-md:size-9"
              >
                <X className="size-3.5" strokeWidth={2} aria-hidden="true" />
              </Button>
            </div>
          </div>

          <div aria-hidden="true" className="h-0.5 w-full overflow-hidden bg-muted">
            <div
              data-testid="timeline-task-undo-progress"
              className="ys-undo-progress h-full w-full origin-left bg-primary"
              style={{
                transform: `scaleX(${barScale})`,
                transformOrigin: "left center",
                transitionProperty: "transform",
                transitionTimingFunction: "linear",
                transitionDuration: `${barDurationMs}ms`,
              }}
            />
          </div>
        </div>
      ) : null}
    </>
  );
}
