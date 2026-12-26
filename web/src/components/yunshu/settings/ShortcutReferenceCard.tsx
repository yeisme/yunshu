import { useMemo, useState } from "react";
import { ChevronDown, Compass, Zap } from "@/lib/ink-icons";
import { ArrowUpToLine, Command, type LucideIcon } from "lucide-react";
import { detectKeymapPlatform, formatKeyTokens, getDefaultKeyBindings, type KeymapActionId } from "@/lib/keymap";
import { cn } from "@/lib/utils";

export type ShortcutPlatform = "macos" | "windows";

export interface ShortcutReferenceItem {
  readonly id: string;
  readonly keys: readonly string[];
  readonly label: string;
  readonly detail?: string;
}

export interface ShortcutReferenceGroup {
  readonly id: "palette" | "nav" | "actions" | "reading";
  readonly title: string;
  readonly icon: LucideIcon;
  readonly items: readonly ShortcutReferenceItem[];
}

export function detectShortcutPlatform(): ShortcutPlatform {
  return detectKeymapPlatform() === "macos" ? "macos" : "windows";
}

export function buildShortcutReferenceGroups(platform: ShortcutPlatform): readonly ShortcutReferenceGroup[] {
  const bindings = getDefaultKeyBindings(platform);
  const keys = (id: KeymapActionId) => formatKeyTokens(bindings[id], platform);
  const mod = platform === "macos" ? "⌘" : "Ctrl";
  const enter = platform === "macos" ? "↵" : "Enter";

  return [
    {
      id: "palette",
      title: "搜索与命令",
      icon: Command,
      items: [
        { id: "open-palette", keys: keys("open-search"), label: "打开全局搜索" },
        { id: "prefix-cmd", keys: [">", "》"], label: "在搜索框中查找命令", detail: "也可以输入中文全角符号" },
        { id: "prefix-search", keys: ["/", "、"], label: "Vim 模式下打开搜索" },
        { id: "prefix-currency", keys: ["$", "¥"], label: "按币种或金额筛选", detail: "例如 $USD、>500" },
      ],
    },
    {
      id: "nav",
      title: "页面导航",
      icon: Compass,
      items: [
        { id: "nav-num", keys: [...keys("nav-1").slice(0, -1), "1–7"], label: "按侧栏顺序切换页面", detail: "从总览到 Agent 与连接" },
        { id: "chord-core", keys: ["G", "O / L / A"], label: "总览 / 流水 / 账户与净值", detail: "先按 G，再按对应字母" },
        { id: "chord-plan", keys: ["G", "S / P / ,"], label: "周期与目标 / 规划与工具 / 设置" },
        { id: "toggle-sidebar", keys: keys("toggle-sidebar"), label: "收起或展开侧栏" },
      ],
    },
    {
      id: "actions",
      title: "记账",
      icon: Zap,
      items: [
        { id: "quick-entry", keys: keys("quick-entry"), label: "记一笔" },
        { id: "paste-ocr", keys: keys("paste-quick-entry"), label: "粘贴截图快记" },
        { id: "privacy", keys: keys("toggle-privacy"), label: "隐藏或显示金额" },
        { id: "save-form", keys: [mod, enter], label: "保存表单" },
      ],
    },
    {
      id: "reading",
      title: "浏览与核对",
      icon: ArrowUpToLine,
      items: [
        { id: "scroll-top-nav", keys: ["再点当前页面"], label: "回到页面顶部", detail: "在桌面侧栏中操作" },
        { id: "scroll-top-fab", keys: ["回顶按钮"], label: "长列表中使用右下角的向上箭头" },
        { id: "triage", keys: ["J", "K", "C", "X"], label: "下移 / 上移 / 确认 / 作废", detail: "在待确认队列中操作，4 秒内可撤销" },
        { id: "esc", keys: ["Esc"], label: "关闭详情、搜索或弹窗" },
      ],
    },
  ];
}

export interface ShortcutReferenceCardProps {
  /** 显式指定平台；缺省时根据运行环境自动检测 macOS / Windows */
  platform?: ShortcutPlatform;
  /** 允许用户在卡片右上角临时切换预览 macOS / Windows 键位 */
  allowPlatformSwitch?: boolean;
  className?: string;
}

const FOCUS_RING = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function KeycapSequence({ keys }: { keys: readonly string[] }) {
  return (
    <span className="inline-flex shrink-0 flex-wrap items-center justify-end gap-1">
      {keys.map((token, idx) => (
        <kbd
          key={`${token}-${idx}`}
          className="num inline-flex min-h-6 min-w-6 items-center justify-center rounded-md border border-border bg-card px-1.5 font-mono text-2xs font-medium text-foreground"
        >
          {token}
        </kbd>
      ))}
    </span>
  );
}

export function ShortcutReferenceCard({
  platform,
  allowPlatformSwitch = true,
  className,
}: ShortcutReferenceCardProps) {
  const [selectedPlatform, setSelectedPlatform] = useState<ShortcutPlatform>(
    () => platform ?? detectShortcutPlatform(),
  );
  const activePlatform = platform ?? selectedPlatform;
  const groups = useMemo(() => buildShortcutReferenceGroups(activePlatform), [activePlatform]);

  return (
    <details
      data-testid="shortcut-reference-card"
      data-platform={activePlatform}
      className={cn("settings-section", className)}
    >
      <summary className="flex min-h-11 items-center justify-between text-sm font-semibold">
        默认快捷键参考
        <ChevronDown size={17} aria-hidden />
      </summary>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">更改过的快捷键以上方列表为准。</p>
        {allowPlatformSwitch && platform === undefined && (
          <div
            role="group"
            aria-label="切换平台键位显示"
            className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-border-hairline bg-muted/60 p-0.5"
          >
            {(
              [
                { id: "macos", label: "macOS (⌘)" },
                { id: "windows", label: "Windows / Linux (Ctrl)" },
              ] as const
            ).map((opt) => {
              const active = activePlatform === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  data-testid={`shortcut-platform-${opt.id}`}
                  onClick={() => setSelectedPlatform(opt.id)}
                  className={cn(
                    "min-h-7 cursor-pointer rounded-md px-2 text-2xs font-medium transition-colors",
                    FOCUS_RING,
                    active ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-x-9 gap-y-7 md:grid-cols-2">
        {groups.map((group) => {
          const Icon = group.icon;
          return (
            <section
              key={group.id}
              aria-label={group.title}
              data-testid={`shortcut-group-${group.id}`}
              className="flex min-w-0 flex-col gap-2"
            >
              <div className="flex items-center gap-2">
                <Icon className="size-4 text-muted-foreground" strokeWidth={1.85} aria-hidden />
                <h3 className="text-sm font-semibold">{group.title}</h3>
              </div>

              <ul className="divide-y divide-border-hairline">
                {group.items.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-start justify-between gap-3 py-2 first:pt-1 last:pb-0"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-medium text-foreground">{item.label}</p>
                      {item.detail && (
                        <p className="mt-0.5 text-2xs leading-4 text-muted-foreground">{item.detail}</p>
                      )}
                    </div>
                    <KeycapSequence keys={item.keys} />
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </details>
  );
}
