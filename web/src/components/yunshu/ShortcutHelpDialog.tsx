import { useEffect, useMemo, useState } from "react";
import { Keyboard, Search, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  EVENT_KEYMAP_MODE_CHANGED,
  filterShortcutGroups,
  getShortcutGroups,
  GO_TO_SEQUENCES,
  KEYMAP_MODE_STORAGE_KEY,
  readKeymapMode,
  writeKeymapMode,
  type KeymapMode,
} from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

export interface ShortcutHelpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentRoute?: string;
  pendingChord?: string | null;
}

export function ShortcutHelpDialog({
  open,
  onOpenChange,
  currentRoute,
  pendingChord,
}: ShortcutHelpDialogProps) {
  const [query, setQuery] = useState("");
  const [keymapMode, setKeymapMode] = useState<KeymapMode>(() => readKeymapMode());

  useEffect(() => {
    if (!open) setQuery("");
    else setKeymapMode(readKeymapMode());
  }, [open]);

  useEffect(() => {
    const onKeymapChanged = (e: Event) => {
      const detail = (e as CustomEvent<{ mode?: KeymapMode }>).detail;
      if (detail?.mode === "vim" || detail?.mode === "standard") {
        setKeymapMode(detail.mode);
      } else {
        setKeymapMode(readKeymapMode());
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEYMAP_MODE_STORAGE_KEY) {
        setKeymapMode(readKeymapMode());
      }
    };
    window.addEventListener(EVENT_KEYMAP_MODE_CHANGED, onKeymapChanged);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(EVENT_KEYMAP_MODE_CHANGED, onKeymapChanged);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const handleModeChange = (next: KeymapMode) => {
    setKeymapMode(writeKeymapMode(next));
  };

  const shortcutGroups = useMemo(() => getShortcutGroups(keymapMode), [keymapMode]);
  const filteredGroups = useMemo(
    () => filterShortcutGroups(shortcutGroups, query),
    [shortcutGroups, query],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" data-testid="shortcut-help-dialog">
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              <Keyboard className="size-4 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
              键盘快捷键参考
            </DialogTitle>
            <div className="flex flex-wrap items-center gap-2">
              <div
                role="radiogroup"
                aria-label="键位模式切换"
                data-testid="shortcut-keymap-toggle"
                className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5"
              >
                {(
                  [
                    { value: "standard", label: "标准模式" },
                    { value: "vim", label: "Vim 增强" },
                  ] as const
                ).map((opt) => {
                  const active = keymapMode === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-testid={`shortcut-keymap-mode-${opt.value}`}
                      onClick={() => handleModeChange(opt.value)}
                      className={cn(
                        "rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                        active
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
              <Badge
                variant="outline"
                data-testid="shortcut-keymap-mode"
                className="num h-5 px-2 text-[11px] font-normal text-muted-foreground"
              >
                {pendingChord
                  ? `和弦等待中：${pendingChord} → …`
                  : keymapMode === "vim"
                    ? "键位模式：Vim 增强 + g 和弦"
                    : "键位模式：标准 + g 和弦 (900ms)"}
              </Badge>
            </div>
          </div>
          <DialogDescription className="text-xs">
            在任意非输入焦点位置使用快捷键；macOS 使用 ⌘，Windows / Linux 使用 Ctrl。
          </DialogDescription>
        </DialogHeader>

        {/* 实时筛选框 */}
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索快捷键、按键（如 g / ⌘⇧D / 分拣）…"
            aria-label="筛选快捷键"
            data-testid="shortcut-search-input"
            className="h-9 pl-8 pr-8 text-xs"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="清空筛选"
              className="absolute top-1/2 right-2 grid size-5 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-3" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Go-To 速查条 */}
        {!query.trim() && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-muted/20 px-3 py-2 text-[11px]">
            <span className="mr-1 font-medium text-muted-foreground">g 跳转：</span>
            {GO_TO_SEQUENCES.map((seq) => {
              const isHere = currentRoute === seq.route;
              return (
                <span
                  key={seq.route}
                  className={cn(
                    "inline-flex items-center gap-1 rounded px-1.5 py-0.5",
                    isHere ? "bg-primary/10 font-medium text-primary" : "text-muted-foreground",
                  )}
                >
                  <kbd className="ys-kbd num inline-flex h-4 min-w-4 items-center justify-center rounded px-1 font-mono text-[11px]">
                    {seq.key}
                  </kbd>
                  <span>{seq.label}</span>
                </span>
              );
            })}
          </div>
        )}

        {filteredGroups.length === 0 ? (
          <div className="rounded-lg border border-border bg-muted/15 py-8 text-center text-xs text-muted-foreground">
            没有匹配「{query.trim()}」的快捷键
          </div>
        ) : (
          <div className="grid max-h-[55vh] gap-4 overflow-y-auto pr-0.5 sm:grid-cols-2">
            {filteredGroups.map((group) => {
              const groupActive = Boolean(currentRoute && group.routes?.includes(currentRoute));
              return (
                <section
                  key={group.title}
                  className="flex flex-col gap-2"
                  data-route-active={groupActive ? "true" : undefined}
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-muted-foreground">{group.title}</h3>
                    {groupActive && (
                      <Badge
                        variant="outline"
                        data-testid="shortcut-current-page-badge"
                        className="h-4 border-primary/40 bg-primary/10 px-1.5 text-[11px] font-medium text-primary"
                      >
                        当前页可用
                      </Badge>
                    )}
                  </div>
                  <ul
                    className={cn(
                      "divide-y divide-border/70 rounded-lg border px-3",
                      groupActive ? "border-primary/40 bg-primary/5" : "border-border/80 bg-muted/15",
                    )}
                  >
                    {group.items.map((item) => {
                      const itemActive = Boolean(currentRoute && item.routes?.includes(currentRoute));
                      return (
                        <li
                          key={item.label}
                          className={cn(
                            "flex items-center justify-between gap-3 py-2",
                            itemActive && "font-medium",
                          )}
                        >
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-medium text-foreground">{item.label}</p>
                            {item.note && <p className="text-[11px] text-muted-foreground">{item.note}</p>}
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {item.keys.map((k) => (
                              <kbd
                                key={k}
                                className="ys-kbd num inline-flex min-h-6 min-w-6 items-center justify-center rounded px-1.5 font-mono text-[11px] font-medium"
                              >
                                {k}
                              </kbd>
                            ))}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
