import { useState } from "react";
import { ArrowUp, ClipboardPaste, Plus, Search, Sparkles, Upload } from "lucide-react";
import { Popover } from "radix-ui";
import {
  EVENT_OPEN_IMPORT,
  EVENT_OPEN_QUICK_ENTRY,
  readClipboardImageFile,
  triggerPasteQuickEntry,
} from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

export const EVENT_OPEN_CREATE_GOAL = "yunshu:open-create-goal";
export const EVENT_OPEN_CREATE_ASSET = "yunshu:open-create-asset";
export const EVENT_OPEN_CREATE_SUB = "yunshu:open-create-sub";

export interface DockPrimaryAction {
  label: string;
  eventName: string;
  targetRoute: string | null;
}

/** 根据当前路由解析浮动主胶囊按钮的上下文动作。 */
export function resolveDockPrimaryAction(route: string): DockPrimaryAction {
  if (route === "goals") {
    return { label: "新建目标", eventName: EVENT_OPEN_CREATE_GOAL, targetRoute: null };
  }
  if (route === "balance") {
    return { label: "记资产/负债", eventName: EVENT_OPEN_CREATE_ASSET, targetRoute: null };
  }
  if (route === "subs") {
    return { label: "新建订阅", eventName: EVENT_OPEN_CREATE_SUB, targetRoute: null };
  }
  return { label: "记一笔", eventName: EVENT_OPEN_QUICK_ENTRY, targetRoute: "ledger" };
}

export interface FloatingQuickDockProps {
  route: string;
  scrollY: number;
  scrollProgress: number;
  onNavigate: (route: "ledger") => void;
  onOpenSearch: () => void;
}

const RING_RADIUS = 15;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/**
 * 持续性上下文浮动快捷底座：
 * 1) 滚动后显示进度环「返回顶部」按钮（36px）
 * 2) 「更多快捷操作」弹出菜单（36px 触发器 + 贴图快记 / 导入 CSV / 全局搜索）
 * 3) 上下文主胶囊 FAB（40px）
 */
export function FloatingQuickDock({
  route,
  scrollY,
  scrollProgress,
  onNavigate,
  onOpenSearch,
}: FloatingQuickDockProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const showBackToTop = scrollProgress > 0.04 || scrollY > 320;
  const clampedProgress = Math.max(0, Math.min(1, scrollProgress));
  const strokeDashoffset = RING_CIRCUMFERENCE * (1 - clampedProgress);
  const primaryAction = resolveDockPrimaryAction(route);

  const handlePrimaryClick = () => {
    if (primaryAction.targetRoute === null) {
      window.dispatchEvent(new CustomEvent(primaryAction.eventName));
      return;
    }
    try {
      sessionStorage.setItem("yunshu.openCreate", "1");
    } catch {
      // 隐私模式静默忽略
    }
    window.dispatchEvent(new CustomEvent(EVENT_OPEN_QUICK_ENTRY));
    if (route !== "today" && route !== "ledger") {
      onNavigate("ledger");
    }
  };

  const handlePasteQuickEntry = () => {
    setMenuOpen(false);
    void readClipboardImageFile().then((pastedFile) => {
      triggerPasteQuickEntry(pastedFile, route === "ledger", () => onNavigate("ledger"));
    });
  };

  const handleImportCsv = () => {
    setMenuOpen(false);
    try {
      sessionStorage.setItem("yunshu.openImport", "1");
    } catch {
      // 隐私模式静默忽略
    }
    window.dispatchEvent(new CustomEvent(EVENT_OPEN_IMPORT));
    if (route !== "ledger") {
      onNavigate("ledger");
    }
  };

  const handleOpenSearch = () => {
    setMenuOpen(false);
    onOpenSearch();
  };

  return (
    <div
      data-testid="floating-quick-dock"
      className="fixed right-6 bottom-6 z-30 flex items-center gap-2 max-md:right-4 max-md:bottom-[calc(4.75rem+env(safe-area-inset-bottom))]"
    >
      {showBackToTop && (
        <button
          type="button"
          data-testid="quick-dock-back-to-top"
          aria-label="返回顶部"
          title="返回顶部"
          onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
          className="ys-floating-inspector ys-btn-tactile relative grid h-9 w-9 place-items-center rounded-full text-foreground transition-colors hover:bg-popover"
        >
          <svg
            viewBox="0 0 36 36"
            className="pointer-events-none absolute inset-0 size-full -rotate-90"
            aria-hidden="true"
            focusable="false"
          >
            <circle
              cx="18"
              cy="18"
              r={RING_RADIUS}
              fill="none"
              stroke="var(--border)"
              strokeWidth={2}
            />
            <circle
              cx="18"
              cy="18"
              r={RING_RADIUS}
              fill="none"
              stroke="var(--primary)"
              strokeWidth={2}
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={strokeDashoffset}
              strokeLinecap="round"
            />
          </svg>
          <ArrowUp className="relative size-4 shrink-0" strokeWidth={1.85} aria-hidden="true" />
        </button>
      )}

      <Popover.Root open={menuOpen} onOpenChange={setMenuOpen}>
        <Popover.Trigger asChild>
          <button
            type="button"
            data-testid="quick-dock-more-btn"
            aria-label="展开更多快捷操作"
            title="更多快捷操作"
            className={cn(
              "ys-floating-inspector ys-btn-tactile grid h-9 w-9 place-items-center rounded-full text-foreground transition-colors hover:bg-popover",
              menuOpen && "border-primary/40 text-primary",
            )}
          >
            <Sparkles className="size-4 shrink-0" strokeWidth={1.85} aria-hidden="true" />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            side="top"
            align="end"
            sideOffset={8}
            collisionPadding={12}
            data-testid="quick-dock-more-menu"
            className="ys-floating-inspector z-40 w-56 rounded-2xl p-1.5 text-popover-foreground"
          >
            <div className="flex flex-col gap-0.5">
              <button
                type="button"
                data-testid="quick-dock-action-paste"
                onClick={handlePasteQuickEntry}
                className="flex h-9 w-full items-center justify-between gap-2 rounded-xl px-2.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted/70"
              >
                <span className="flex items-center gap-2">
                  <ClipboardPaste className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.85} aria-hidden="true" />
                  <span>贴图快记</span>
                </span>
                <kbd
                  aria-hidden="true"
                  className="ys-kbd num rounded px-1.5 py-0.5 font-mono text-[11px] leading-none text-muted-foreground"
                >
                  ⌘⇧V
                </kbd>
              </button>
              <button
                type="button"
                data-testid="quick-dock-action-import"
                onClick={handleImportCsv}
                className="flex h-9 w-full items-center justify-between gap-2 rounded-xl px-2.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted/70"
              >
                <span className="flex items-center gap-2">
                  <Upload className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.85} aria-hidden="true" />
                  <span>导入账单 CSV</span>
                </span>
                <kbd
                  aria-hidden="true"
                  className="ys-kbd num rounded px-1.5 py-0.5 font-mono text-[11px] leading-none text-muted-foreground"
                >
                  ⌘I
                </kbd>
              </button>
              <button
                type="button"
                data-testid="quick-dock-action-search"
                onClick={handleOpenSearch}
                className="flex h-9 w-full items-center justify-between gap-2 rounded-xl px-2.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted/70"
              >
                <span className="flex items-center gap-2">
                  <Search className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.85} aria-hidden="true" />
                  <span>全局搜索</span>
                </span>
                <kbd
                  aria-hidden="true"
                  className="ys-kbd num rounded px-1.5 py-0.5 font-mono text-[11px] leading-none text-muted-foreground"
                >
                  ⌘K
                </kbd>
              </button>
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      <button
        type="button"
        data-testid="quick-dock-primary-btn"
        onClick={handlePrimaryClick}
        className="ys-btn-tactile inline-flex h-10 items-center gap-1.5 rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground shadow-lg transition-colors hover:bg-primary/95"
      >
        <Plus className="size-4 shrink-0" strokeWidth={2} aria-hidden="true" />
        <span>{primaryAction.label}</span>
      </button>
    </div>
  );
}
