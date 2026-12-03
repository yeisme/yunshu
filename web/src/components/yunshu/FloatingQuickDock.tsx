import { useEffect, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Briefcase,
  ClipboardPaste,
  Compass,
  Globe,
  HelpCircle,
  ListTodo,
  Plus,
  Search,
  ShieldAlert,
  Sparkles,
  Tags,
  Upload,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { Popover } from "radix-ui";
import {
  EVENT_OPEN_IMPORT,
  EVENT_OPEN_QUICK_ENTRY,
  EVENT_OPEN_SHORTCUTS,
  readClipboardImageFile,
  triggerPasteQuickEntry,
} from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

export const EVENT_OPEN_CREATE_GOAL = "yunshu:open-create-goal";
export const EVENT_OPEN_CREATE_ASSET = "yunshu:open-create-asset";
export const EVENT_OPEN_CREATE_SUB = "yunshu:open-create-sub";
export const EVENT_OPEN_VENTURE_QUICK_RECORD = "yunshu:open-venture-quick-record";
export const EVENT_OPEN_CREATE_VENTURE = "yunshu:open-create-venture";
export const EVENT_OPEN_CREATE_CATEGORY = "yunshu:open-create-category";
export const EVENT_OPEN_SHOCK_PRESET = "yunshu:open-shock-preset";
export const EVENT_OPEN_SYNC_PROXY = "yunshu:open-sync-proxy";
export const EVENT_OPEN_CREATE_TIMELINE_TASK = "yunshu:open-create-timeline-task";

export type DockRoute =
  | "today"
  | "ledger"
  | "categories"
  | "goals"
  | "ventures"
  | "balance"
  | "shock"
  | "subs"
  | "settings";

export interface DockPrimaryAction {
  kind: "ledger" | "event" | "navigate";
  label: string;
  eventName?: string;
  eventDetail?: Record<string, unknown>;
  navigateTo?: DockRoute;
}

export interface DockMenuAction {
  id: string;
  label: string;
  hint?: string;
  kind: "ledger" | "event" | "navigate" | "shortcut";
  eventName?: string;
  eventDetail?: Record<string, unknown>;
  navigateTo?: DockRoute;
  shortcutKey?: string;
}

export function computeScrollRemaining(
  docHeight: number,
  viewportHeight: number,
  scrollY: number,
): number {
  if (!Number.isFinite(docHeight) || !Number.isFinite(viewportHeight) || !Number.isFinite(scrollY)) {
    return 0;
  }
  return Math.max(0, docHeight - viewportHeight - scrollY);
}

export function shouldShowScrollDown(scrollRemaining: number): boolean {
  return scrollRemaining > 120;
}

export function shouldShowScrollTop(scrollY: number, scrollProgress: number): boolean {
  return scrollProgress > 0.04 || scrollY > 320;
}

export function resolveDockScrollBehavior(): ScrollBehavior {
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  }
  return "smooth";
}

export function computeNextScrollDownTop(
  scrollY: number,
  viewportHeight: number,
  docHeight: number,
): number {
  const maxTop = Math.max(0, docHeight - viewportHeight);
  const step = Math.max(320, Math.round(viewportHeight * 0.78));
  return Math.min(maxTop, Math.max(0, scrollY) + step);
}

export function performDockScrollDown(): number | null {
  if (typeof window === "undefined" || typeof document === "undefined") return null;
  const targetTop = computeNextScrollDownTop(
    window.scrollY,
    window.innerHeight,
    document.documentElement.scrollHeight,
  );
  window.scrollTo({
    top: targetTop,
    behavior: resolveDockScrollBehavior(),
  });
  return targetTop;
}

export function dispatchLedgerQuickEntry(
  route: string,
  onNavigate: (route: DockRoute) => void,
): void {
  try {
    sessionStorage.setItem("yunshu.openCreate", "1");
  } catch {
    // 隐私模式静默忽略
  }
  window.dispatchEvent(new CustomEvent(EVENT_OPEN_QUICK_ENTRY));
  if (route !== "today" && route !== "ledger") {
    onNavigate("ledger");
  }
}

export function executeDockPrimaryAction(
  action: DockPrimaryAction,
  route: string,
  onNavigate: (route: DockRoute) => void,
): void {
  if (action.kind === "event" && action.eventName) {
    window.dispatchEvent(
      new CustomEvent(action.eventName, {
        detail: action.eventDetail,
      }),
    );
    return;
  }
  if (action.kind === "navigate" && action.navigateTo) {
    onNavigate(action.navigateTo);
    return;
  }
  dispatchLedgerQuickEntry(route, onNavigate);
}

export function executeDockMenuAction(
  action: DockMenuAction,
  route: string,
  opts: {
    onNavigate: (route: DockRoute) => void;
    onOpenSearch: () => void;
    onPasteQuickEntry: () => void;
    onImportCsv: () => void;
  },
): void {
  if (action.kind === "shortcut") {
    if (action.shortcutKey === "search") {
      opts.onOpenSearch();
    } else if (action.shortcutKey === "paste") {
      opts.onPasteQuickEntry();
    } else if (action.shortcutKey === "import") {
      opts.onImportCsv();
    }
    return;
  }
  if (action.kind === "ledger") {
    dispatchLedgerQuickEntry(route, opts.onNavigate);
    return;
  }
  if (action.kind === "navigate" && action.navigateTo) {
    opts.onNavigate(action.navigateTo);
    return;
  }
  if (action.kind === "event" && action.eventName) {
    window.dispatchEvent(
      new CustomEvent(action.eventName, {
        detail: action.eventDetail,
      }),
    );
  }
}

/** 根据当前路由解析浮动主胶囊按钮的上下文动作（覆盖全部 9 个主路由）。 */
export function resolveDockPrimaryAction(route: string): DockPrimaryAction {
  switch (route) {
    case "today":
    case "ledger":
      return {
        kind: "ledger",
        label: "记一笔",
        eventName: EVENT_OPEN_QUICK_ENTRY,
        navigateTo: "ledger",
      };
    case "categories":
      return {
        kind: "event",
        label: "新建分类",
        eventName: EVENT_OPEN_CREATE_CATEGORY,
      };
    case "goals":
      return {
        kind: "event",
        label: "新建目标",
        eventName: EVENT_OPEN_CREATE_GOAL,
      };
    case "ventures":
      return {
        kind: "event",
        label: "记事业收支",
        eventName: EVENT_OPEN_VENTURE_QUICK_RECORD,
        eventDetail: { direction: "expense" },
      };
    case "balance":
      return {
        kind: "event",
        label: "记资产/负债",
        eventName: EVENT_OPEN_CREATE_ASSET,
      };
    case "shock":
      return {
        kind: "event",
        label: "压力推演",
        eventName: EVENT_OPEN_SHOCK_PRESET,
        eventDetail: { preset: "stop6" },
      };
    case "subs":
      return {
        kind: "event",
        label: "新建周期账",
        eventName: EVENT_OPEN_CREATE_SUB,
      };
    case "settings":
      return {
        kind: "event",
        label: "网络与代理",
        eventName: EVENT_OPEN_SYNC_PROXY,
        eventDetail: { focus: "sync" },
      };
    default:
      return {
        kind: "ledger",
        label: "记一笔",
        eventName: EVENT_OPEN_QUICK_ENTRY,
        navigateTo: "ledger",
      };
  }
}

/** 根据当前路由解析「更多快捷操作」弹出菜单的上下文条目（覆盖全部 9 个主路由）。 */
export function resolveDockMenuActions(route: string): DockMenuAction[] {
  switch (route) {
    case "today":
      return [
        {
          id: "quick-entry",
          label: "快速记账",
          hint: "⌘N",
          kind: "ledger",
          eventName: EVENT_OPEN_QUICK_ENTRY,
          navigateTo: "ledger",
        },
        {
          id: "goals-plan",
          label: "查看本周计划",
          kind: "navigate",
          navigateTo: "goals",
        },
        {
          id: "shock-sim",
          label: "打开冲抵演练",
          kind: "navigate",
          navigateTo: "shock",
        },
        {
          id: "search",
          label: "全局搜索",
          hint: "⌘K",
          kind: "shortcut",
          shortcutKey: "search",
        },
      ];
    case "ledger":
      return [
        {
          id: "search",
          label: "打开搜索",
          hint: "⌘K",
          kind: "shortcut",
          shortcutKey: "search",
        },
        {
          id: "paste",
          label: "贴图快记",
          hint: "⌘⇧V",
          kind: "shortcut",
          shortcutKey: "paste",
        },
        {
          id: "import",
          label: "导入账单 CSV",
          hint: "⌘I",
          kind: "shortcut",
          shortcutKey: "import",
        },
        {
          id: "categories",
          label: "去分类管理",
          kind: "navigate",
          navigateTo: "categories",
        },
      ];
    case "categories":
      return [
        {
          id: "create-category",
          label: "新建分类",
          kind: "event",
          eventName: EVENT_OPEN_CREATE_CATEGORY,
        },
        {
          id: "quick-entry",
          label: "去记一笔",
          hint: "⌘N",
          kind: "ledger",
          eventName: EVENT_OPEN_QUICK_ENTRY,
          navigateTo: "ledger",
        },
        {
          id: "subs",
          label: "查看周期预算",
          kind: "navigate",
          navigateTo: "subs",
        },
      ];
    case "goals":
      return [
        {
          id: "create-goal",
          label: "新建目标",
          kind: "event",
          eventName: EVENT_OPEN_CREATE_GOAL,
        },
        {
          id: "create-timeline-task",
          label: "添加时间线任务",
          kind: "event",
          eventName: EVENT_OPEN_CREATE_TIMELINE_TASK,
        },
        {
          id: "shock",
          label: "查看压力测试",
          kind: "navigate",
          navigateTo: "shock",
        },
        {
          id: "search",
          label: "全局搜索",
          hint: "⌘K",
          kind: "shortcut",
          shortcutKey: "search",
        },
      ];
    case "ventures":
      return [
        {
          id: "venture-expense",
          label: "记事业支出",
          kind: "event",
          eventName: EVENT_OPEN_VENTURE_QUICK_RECORD,
          eventDetail: { direction: "expense" },
        },
        {
          id: "venture-income",
          label: "记事业收入",
          kind: "event",
          eventName: EVENT_OPEN_VENTURE_QUICK_RECORD,
          eventDetail: { direction: "income" },
        },
        {
          id: "venture-create",
          label: "新建项目",
          kind: "event",
          eventName: EVENT_OPEN_CREATE_VENTURE,
        },
        {
          id: "ledger",
          label: "查看流水明细",
          kind: "navigate",
          navigateTo: "ledger",
        },
      ];
    case "balance":
      return [
        {
          id: "create-asset",
          label: "新增资产/负债",
          kind: "event",
          eventName: EVENT_OPEN_CREATE_ASSET,
        },
        {
          id: "quick-entry",
          label: "去记一笔",
          hint: "⌘N",
          kind: "ledger",
          eventName: EVENT_OPEN_QUICK_ENTRY,
          navigateTo: "ledger",
        },
        {
          id: "shock",
          label: "查看风险缓冲",
          kind: "navigate",
          navigateTo: "shock",
        },
      ];
    case "shock":
      return [
        {
          id: "shock-stop6",
          label: "断收 6 月演练",
          kind: "event",
          eventName: EVENT_OPEN_SHOCK_PRESET,
          eventDetail: { preset: "stop6" },
        },
        {
          id: "shock-severe",
          label: "极端冲击演练",
          kind: "event",
          eventName: EVENT_OPEN_SHOCK_PRESET,
          eventDetail: { preset: "severe" },
        },
        {
          id: "balance",
          label: "去资产负债",
          kind: "navigate",
          navigateTo: "balance",
        },
      ];
    case "subs":
      return [
        {
          id: "create-sub",
          label: "新建周期账单",
          kind: "event",
          eventName: EVENT_OPEN_CREATE_SUB,
        },
        {
          id: "ledger",
          label: "去流水账单",
          kind: "navigate",
          navigateTo: "ledger",
        },
        {
          id: "search",
          label: "全局搜索",
          hint: "⌘K",
          kind: "shortcut",
          shortcutKey: "search",
        },
      ];
    case "settings":
      return [
        {
          id: "sync-config",
          label: "同步配置",
          kind: "event",
          eventName: EVENT_OPEN_SYNC_PROXY,
          eventDetail: { focus: "sync" },
        },
        {
          id: "proxy-config",
          label: "原生代理设置",
          kind: "event",
          eventName: EVENT_OPEN_SYNC_PROXY,
          eventDetail: { focus: "proxy" },
        },
        {
          id: "shortcuts",
          label: "快捷键速查",
          hint: "?",
          kind: "event",
          eventName: EVENT_OPEN_SHORTCUTS,
        },
      ];
    default:
      return [
        {
          id: "paste",
          label: "贴图快记",
          hint: "⌘⇧V",
          kind: "shortcut",
          shortcutKey: "paste",
        },
        {
          id: "import",
          label: "导入账单 CSV",
          hint: "⌘I",
          kind: "shortcut",
          shortcutKey: "import",
        },
        {
          id: "search",
          label: "全局搜索",
          hint: "⌘K",
          kind: "shortcut",
          shortcutKey: "search",
        },
      ];
  }
}

function menuActionIcon(action: DockMenuAction): LucideIcon {
  if (action.shortcutKey === "paste") return ClipboardPaste;
  if (action.shortcutKey === "import") return Upload;
  if (action.shortcutKey === "search") return Search;
  if (action.eventName === EVENT_OPEN_CREATE_CATEGORY || action.navigateTo === "categories") return Tags;
  if (action.eventName === EVENT_OPEN_CREATE_TIMELINE_TASK || action.navigateTo === "goals") return ListTodo;
  if (action.eventName === EVENT_OPEN_VENTURE_QUICK_RECORD || action.eventName === EVENT_OPEN_CREATE_VENTURE) return Briefcase;
  if (action.eventName === EVENT_OPEN_SHOCK_PRESET || action.navigateTo === "shock") return ShieldAlert;
  if (action.eventName === EVENT_OPEN_SYNC_PROXY) return Globe;
  if (action.eventName === EVENT_OPEN_SHORTCUTS) return HelpCircle;
  if (action.navigateTo === "balance") return Wallet;
  if (action.kind === "navigate") return Compass;
  return Plus;
}

export function collectDockResizeTargets(doc: {
  documentElement?: Element | null;
  body?: Element | null;
  querySelector?: (selector: string) => Element | null;
}): Element[] {
  const candidates = [
    doc.documentElement ?? null,
    doc.body ?? null,
    doc.querySelector?.("main") ?? null,
  ];
  const unique: Element[] = [];
  for (const el of candidates) {
    if (el && !unique.includes(el)) {
      unique.push(el);
    }
  }
  return unique;
}

export function subscribeDockScrollMetrics(
  onRemaining: (remaining: number) => void,
): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => undefined;
  }
  const measure = () => {
    const docEl = document.documentElement;
    if (!docEl) return;
    onRemaining(
      computeScrollRemaining(docEl.scrollHeight, window.innerHeight, window.scrollY),
    );
  };
  measure();

  let rafId = 0;
  if (typeof window.requestAnimationFrame === "function") {
    rafId = window.requestAnimationFrame(() => {
      rafId = 0;
      measure();
    });
  }

  window.addEventListener("scroll", measure, { passive: true });
  window.addEventListener("resize", measure, { passive: true });

  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver === "function") {
    observer = new ResizeObserver(measure);
    for (const target of collectDockResizeTargets(document)) {
      observer.observe(target);
    }
  }

  return () => {
    if (rafId && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(rafId);
    }
    observer?.disconnect();
    window.removeEventListener("scroll", measure);
    window.removeEventListener("resize", measure);
  };
}

export interface FloatingQuickDockProps {
  route: string;
  scrollY: number;
  scrollProgress: number;
  onNavigate: (route: DockRoute) => void;
  onOpenSearch: () => void;
}

const RING_RADIUS = 15;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/**
 * 持续性上下文浮动快捷底座：
 * 1) 滚动后显示进度环「返回顶部」按钮（36px）与下方有内容时的「向下浏览」按钮（36px）
 * 2) 随页面路由自适应的「更多快捷操作」弹出菜单（36px 触发器）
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
  const [scrollRemaining, setScrollRemaining] = useState(0);

  useEffect(() => {
    return subscribeDockScrollMetrics(setScrollRemaining);
  }, [route, scrollY, scrollProgress]);

  const showBackToTop = shouldShowScrollTop(scrollY, scrollProgress);
  const showScrollDown = shouldShowScrollDown(scrollRemaining);
  const clampedProgress = Math.max(0, Math.min(1, scrollProgress));
  const strokeDashoffset = RING_CIRCUMFERENCE * (1 - clampedProgress);
  const primaryAction = resolveDockPrimaryAction(route);
  const menuActions = resolveDockMenuActions(route);

  const handlePrimaryClick = () => {
    executeDockPrimaryAction(primaryAction, route, onNavigate);
  };

  const handlePasteQuickEntry = () => {
    void readClipboardImageFile().then((pastedFile) => {
      triggerPasteQuickEntry(pastedFile, route === "ledger", () => onNavigate("ledger"));
    });
  };

  const handleImportCsv = () => {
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

  const handleMenuAction = (action: DockMenuAction) => {
    setMenuOpen(false);
    executeDockMenuAction(action, route, {
      onNavigate,
      onOpenSearch,
      onPasteQuickEntry: handlePasteQuickEntry,
      onImportCsv: handleImportCsv,
    });
  };

  const handleScrollDown = () => {
    performDockScrollDown();
  };

  return (
    <div
      data-testid="floating-quick-dock"
      className="fixed right-6 bottom-6 z-30 flex items-center gap-2 max-md:right-4 max-md:bottom-[calc(4.75rem+env(safe-area-inset-bottom))]"
    >
      {showScrollDown && (
        <button
          type="button"
          data-testid="quick-dock-scroll-down"
          aria-label="向下浏览"
          title="向下浏览"
          onClick={handleScrollDown}
          className="ys-dock-panel ys-floating-inspector ys-btn-tactile grid h-9 w-9 place-items-center rounded-full text-foreground transition-colors hover:bg-popover"
        >
          <ArrowDown className="size-4 shrink-0" strokeWidth={1.85} aria-hidden="true" />
        </button>
      )}

      {showBackToTop && (
        <button
          type="button"
          data-testid="quick-dock-back-to-top"
          aria-label="返回顶部"
          title="返回顶部"
          onClick={() => window.scrollTo({ top: 0, behavior: resolveDockScrollBehavior() })}
          className="ys-dock-panel ys-floating-inspector ys-btn-tactile relative grid h-9 w-9 place-items-center rounded-full text-foreground transition-colors hover:bg-popover"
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
            className="ys-dock-panel ys-floating-inspector z-40 w-56 rounded-2xl p-1.5 text-popover-foreground"
          >
            <div className="flex flex-col gap-0.5">
              {menuActions.map((action) => {
                const Icon = menuActionIcon(action);
                return (
                  <button
                    key={action.id}
                    type="button"
                    data-testid={`quick-dock-action-${action.id}`}
                    onClick={() => handleMenuAction(action)}
                    className="flex h-9 w-full items-center justify-between gap-2 rounded-xl px-2.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-muted/70"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <Icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.85} aria-hidden="true" />
                      <span className="truncate">{action.label}</span>
                    </span>
                    {action.hint && (
                      <kbd
                        aria-hidden="true"
                        className="ys-kbd num shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] leading-none text-muted-foreground"
                      >
                        {action.hint}
                      </kbd>
                    )}
                  </button>
                );
              })}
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
