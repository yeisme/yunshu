import { useEffect, useRef, type ReactNode } from "react";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

export interface ChartDetailSheetProps {
  open: boolean;
  onClose: () => void;
  onClosed?: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
  evidence?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

/** Shared right-side drilldown surface for chart and summary interactions. */
export function ChartDetailSheet({ open, onClose, onClosed, title, subtitle, children, evidence, actions, className }: ChartDetailSheetProps) {
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  useEffect(() => {
    const rememberOpener = (event: PointerEvent) => {
      if (!open && event.target instanceof HTMLElement) openerRef.current = event.target.closest('button, [role=\"button\"], a') ?? event.target;
    };
    document.addEventListener('pointerdown', rememberOpener, true);
    document.addEventListener('click', rememberOpener, true);
    return () => {
      document.removeEventListener('pointerdown', rememberOpener, true);
      document.removeEventListener('click', rememberOpener, true);
    };
  }, [open]);
  useEffect(() => {
    if (open && !wasOpenRef.current) openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    wasOpenRef.current = open;
  }, [open]);
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        side="right"
        className={cn("w-full gap-0 sm:max-w-md", className)}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClose();
          setTimeout(() => { openerRef.current?.focus(); onClosed?.(); }, 0);
        }}
      >
        <SheetHeader className="border-b p-6">
          <SheetTitle className="text-base">{title}</SheetTitle>
          {subtitle ? <SheetDescription className="text-xs">{subtitle}</SheetDescription> : null}
        </SheetHeader>
        <div className="flex-1 overflow-y-auto">
          <section className="p-6" aria-label="明细">{children}</section>
          <section className="border-t bg-muted/20 p-6" aria-label="证据">
            <h3 className="mb-2 text-xs font-medium text-muted-foreground">来源与证据</h3>
            <p className="mb-2 text-[11px] text-muted-foreground">来源引用 · 覆盖状态 · 审计 ID</p>
            {evidence ?? <p className="text-sm text-muted-foreground">无来源可追</p>}
          </section>
        </div>
        <SheetFooter className="border-t p-4">{actions ?? <p className="text-xs text-muted-foreground">暂无可执行动作</p>}</SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
