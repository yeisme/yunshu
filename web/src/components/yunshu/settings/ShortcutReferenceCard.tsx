import { useMemo, useState } from "react";
import { ArrowUpToLine, Command, Compass, Keyboard, Zap, type LucideIcon } from "lucide-react";
import { SpatialCard } from "@/components/yunshu/spatial";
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
  readonly squircleCls: string;
  readonly items: readonly ShortcutReferenceItem[];
}

export function detectShortcutPlatform(): ShortcutPlatform {
  if (typeof navigator === "undefined") return "macos";
  const ua = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`;
  return /win/i.test(ua) && !/mac/i.test(ua) ? "windows" : "macos";
}

export function buildShortcutReferenceGroups(platform: ShortcutPlatform): readonly ShortcutReferenceGroup[] {
  const mod = platform === "macos" ? "⌘" : "Ctrl";
  const shift = platform === "macos" ? "⇧" : "Shift";
  const navMod = platform === "macos" ? "⌘" : "Alt";
  const enter = platform === "macos" ? "↵" : "Enter";

  return [
    {
      id: "palette",
      title: "命令面板与中文输入法直达",
      icon: Command,
      squircleCls: "bg-primary/14 text-primary",
      items: [
        { id: "open-palette", keys: [mod, "K"], label: "全局搜索与命令面板", detail: "支持列表 / 卡片双视图切换" },
        { id: "prefix-cmd", keys: [">", "》"], label: "命令前缀（免切输入法）", detail: "中文全角「》」同样直达命令" },
        { id: "prefix-search", keys: ["/", "、"], label: "快速聚焦检索", detail: "支持账目、账户、资产与 Agent 跳转" },
        { id: "prefix-currency", keys: ["$", "¥"], label: "外币与金额条件筛选", detail: "如 $USD、>500、!待确认、!凭证" },
      ],
    },
    {
      id: "nav",
      title: "主视图跳转与 G 和弦",
      icon: Compass,
      squircleCls: "bg-info-bg text-info-text",
      items: [
        { id: "nav-num", keys: [navMod, "1–7"], label: "按左侧栏顺序直达各主视图", detail: platform === "macos" ? "macOS ⌘ + 数字键" : "Windows 自动避开浏览器切页冲突" },
        { id: "chord-core", keys: ["G", "O / L / A"], label: "总览 / 流水 / 账户与净值", detail: "900ms 内连续按键" },
        { id: "chord-plan", keys: ["G", "S / P / ,"], label: "周期与目标 / 规划 / 偏好设置" },
        { id: "toggle-sidebar", keys: [mod, "\\"], label: "收起 / 展开左侧导航栏" },
      ],
    },
    {
      id: "actions",
      title: "高频记账与工作区",
      icon: Zap,
      squircleCls: "bg-positive-bg text-positive",
      items: [
        { id: "quick-entry", keys: [mod, shift, "N"], label: "新建记账弹窗" },
        { id: "paste-ocr", keys: [mod, shift, "V"], label: "剪贴板粘贴票据快记", detail: "自动定位凭证区并支持离线 Vision 识别" },
        { id: "privacy", keys: [mod, shift, "P"], label: "开启 / 关闭金额隐私遮罩" },
        { id: "save-form", keys: [mod, enter], label: "弹窗内立即保存提交" },
      ],
    },
    {
      id: "reading",
      title: "桌面回顶与队列极速审阅",
      icon: ArrowUpToLine,
      squircleCls: "bg-warning-bg text-warning",
      items: [
        { id: "scroll-top-nav", keys: ["点击当前导航"], label: "桌面端一键平滑回到顶部", detail: "左侧栏再次点按当前激活页面" },
        { id: "scroll-top-fab", keys: ["回顶按钮"], label: "长列表滚动超首屏后右下角浮现" },
        { id: "triage", keys: ["J", "K", "C", "X"], label: "待确认队列移动 / 确认 / 作废", detail: "确认与作废支持 4 秒内撤销" },
        { id: "esc", keys: ["Esc"], label: "关闭检视器、命令面板或弹窗" },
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
          className="num inline-flex min-h-6 min-w-6 items-center justify-center rounded-md border border-border bg-card px-1.5 font-mono text-[11px] font-medium text-foreground shadow-2xs"
        >
          {token}
        </kbd>
      ))}
    </span>
  );
}

/**
 * 平台自适应键盘快捷键速查卡片（⌘ macOS / Ctrl Windows）：
 * - 突出中文输入法全角符号免切兼容（> / 》、/ / 、、$ / ¥）、G 和弦导航与桌面端双通道回顶。
 */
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
    <SpatialCard
      padding="default"
      data-testid="shortcut-reference-card"
      className={cn(className)}
    >
      <div className="flex flex-col gap-4" data-platform={activePlatform}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl bg-muted text-foreground" aria-hidden="true">
            <Keyboard className="size-4" strokeWidth={1.8} />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-foreground">键盘快捷键与中文输入法直达指南</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              全站命令、G 和弦导航与桌面端回顶手势均适配中英文输入法，无需频繁切换中英状态。
            </p>
          </div>
        </div>

        {allowPlatformSwitch && platform === undefined && (
          <div
            role="group"
            aria-label="切换平台键位显示"
            className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-border-hairline bg-muted/60 p-0.5"
          >
            {(
              [
                { id: "macos", label: "macOS (⌘)" },
                { id: "windows", label: "Windows (Ctrl)" },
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
                    "min-h-7 cursor-pointer rounded-md px-2 text-[11px] font-medium transition-colors",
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

      <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
        {groups.map((group) => {
          const Icon = group.icon;
          return (
            <section
              key={group.id}
              aria-label={group.title}
              data-testid={`shortcut-group-${group.id}`}
              className="flex flex-col gap-2 rounded-xl border border-border-hairline bg-muted/20 p-3.5"
            >
              <div className="flex items-center gap-2">
                <span
                  className={cn("grid size-6 shrink-0 place-items-center rounded-lg", group.squircleCls)}
                  aria-hidden="true"
                >
                  <Icon className="size-3.5" strokeWidth={1.85} />
                </span>
                <h3 className="text-xs font-semibold text-foreground">{group.title}</h3>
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
                        <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">{item.detail}</p>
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
      </div>
    </SpatialCard>
  );
}
