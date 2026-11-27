import { Keyboard } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SHORTCUT_GROUPS } from "@/lib/shortcuts";

export interface ShortcutHelpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ShortcutHelpDialog({ open, onOpenChange }: ShortcutHelpDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="md" data-testid="shortcut-help-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-semibold">
            <Keyboard className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            键盘快捷键参考
          </DialogTitle>
          <DialogDescription className="text-xs">
            在任意非输入焦点位置使用快捷键；macOS 使用 ⌘，Windows / Linux 使用 Ctrl。
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-5 pt-1 sm:grid-cols-2">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.title} className="flex flex-col gap-2">
              <h3 className="text-xs font-semibold text-muted-foreground">{group.title}</h3>
              <ul className="divide-y divide-border/70 rounded-lg border border-border/80 bg-muted/15 px-3">
                {group.items.map((item) => (
                  <li key={item.label} className="flex items-center justify-between gap-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-foreground">{item.label}</p>
                      {item.note && <p className="text-[11px] text-muted-foreground">{item.note}</p>}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {item.keys.map((k) => (
                        <kbd
                          key={k}
                          className="num inline-flex min-h-6 min-w-6 items-center justify-center rounded border border-border bg-background px-1.5 text-[11px] font-medium text-foreground"
                        >
                          {k}
                        </kbd>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
