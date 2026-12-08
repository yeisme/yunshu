import { useEffect, useMemo, useState } from "react";
import { Keyboard, Search, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  filterShortcutGroups,
  GO_TO_SEQUENCES,
  type ShortcutGroup,
} from "@/lib/shortcuts";
import {
  formatKeyTokens,
  KEYMAP_PRESET_META,
  useKeymapConfig,
  type KeymapPreset,
} from "@/lib/keymap";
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
  const { platform, config, bindings, setPreset } = useKeymapConfig();
  const isMac = platform === "macos";

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const shortcutGroups = useMemo<ShortcutGroup[]>(() => {
    const navPrefix = isMac ? "⌘" : "Alt";
    const undoKeys = isMac ? ["⌘", "Z"] : ["Ctrl", "Z"];
    const groups: ShortcutGroup[] = [
      {
        title: "全局导航与 Go-To 和弦",
        items: [
          { keys: [navPrefix, "1–7"], label: "切换六大主视图与设置", note: "按左侧栏顺序（Windows 自动使用 Alt 避开浏览器切页冲突）" },
          ...(config.preset !== "compact"
            ? [
                { keys: ["g", "o / l / a / i"], label: "前往总览 / 流水 / 账户与净值 / 投资", note: "900ms 内连续按键（支持中文输入法直按）" },
                { keys: ["g", "s / p / ,"], label: "前往周期与目标 / 规划与工具 / 设置" },
              ]
            : []),
          { keys: formatKeyTokens(bindings["open-search"], platform), label: "全局命令面板、搜索与一句话快记" },
          { keys: formatKeyTokens(bindings["toggle-sidebar"], platform), label: "收起 / 展开左侧悬浮导航胶囊" },
          { keys: formatKeyTokens(bindings["open-shortcuts"], platform), label: "打开 / 关闭快捷键参考", note: "中文输入法按「？」亦可直接打开" },
        ],
      },
      {
        title: "工作区与高频动作",
        items: [
          { keys: formatKeyTokens(bindings["toggle-dataset"], platform), label: "切换真实账本 / 演示沙盒" },
          { keys: formatKeyTokens(bindings["open-account-switcher"], platform), label: "打开工作区与账户切换器" },
          { keys: formatKeyTokens(bindings["quick-entry"], platform), label: "新建记账" },
          { keys: formatKeyTokens(bindings["paste-quick-entry"], platform), label: "粘贴截图并快记一笔", note: "读取剪贴板图片并直接定位到凭证区" },
          { keys: formatKeyTokens(bindings["import-csv"], platform), label: "导入 CSV 账单", note: "也支持任意页面拖放文件" },
          { keys: formatKeyTokens(bindings["toggle-privacy"], platform), label: "开启 / 关闭隐私遮罩" },
          { keys: formatKeyTokens(bindings["cycle-theme"], platform), label: "切换浅色 / 深色 / 跟随系统" },
        ],
      },
      {
        title: "待确认队列键盘分拣（账本页）",
        routes: ["ledger"],
        items: [
          { keys: ["j", "k"], label: "上下移动焦点行", routes: ["ledger"] },
          { keys: ["Enter"], label: "查看聚焦账目详情", routes: ["ledger"] },
          { keys: ["e"], label: "编辑聚焦账目分类或金额", routes: ["ledger"] },
          { keys: ["c"], label: "确认聚焦账目（4 秒内可撤销）", routes: ["ledger"] },
          { keys: ["x"], label: "排除作废聚焦账目（4 秒内可撤销）", routes: ["ledger"] },
        ],
      },
      {
        title: "目标时间轴待办（目标页）",
        routes: ["goals", "recurring"],
        items: [
          {
            keys: undoKeys,
            label: "撤销最近完成的待办或子任务",
            note: "5 秒内按完成顺序连续撤回（非输入框 / 弹窗焦点）",
            routes: ["goals", "recurring"],
          },
        ],
      },
      {
        title: "图表分析抽屉与浮层",
        routes: ["overview", "ledger", "planning", "accounts", "recurring", "investments"],
        items: [
          { keys: ["←", "→"], label: "切换到上一项 / 下一项明细" },
          { keys: ["Esc"], label: "关闭当前弹窗或抽屉" },
        ],
      },
    ];

    if (config.preset === "vim") {
      groups.push({
        title: "Vim 增强模式",
        routes: ["ledger"],
        items: [
          { keys: ["/"], label: "打开全局搜索与命令面板", note: "中文输入法按「、」亦可直接唤起" },
          {
            keys: ["j", "k"],
            label: "账本全表移动焦点行",
            note: "支持在账本全部流水表格上下移动焦点行",
            routes: ["ledger"],
          },
        ],
      });
    }
    return groups;
  }, [bindings, config.preset, isMac, platform]);

  const filteredGroups = useMemo(
    () => filterShortcutGroups(shortcutGroups, query),
    [shortcutGroups, query],
  );

  const handleModeChange = (next: KeymapPreset) => {
    setPreset(next);
  };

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
                {KEYMAP_PRESET_META.map((opt) => {
                  const active = config.preset === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-testid={`shortcut-keymap-mode-${opt.id}`}
                      onClick={() => handleModeChange(opt.id)}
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
                  : config.preset === "vim"
                    ? "键位模式：Vim 增强 + g 和弦"
                    : config.preset === "compact"
                      ? "键位模式：精简防误触"
                      : "键位模式：标准 + g 和弦 (900ms)"}
              </Badge>
            </div>
          </div>
          <DialogDescription className="text-xs">
            当前已适配 {isMac ? "macOS（⌘ / ⌥ / ⇧）" : platform === "windows" ? "Windows（Ctrl / Alt / Shift）" : "Linux（Ctrl / Alt / Shift）"}，支持中文输入法免切换触发；可在「设置 → 布局与快捷键」自定义录制键位。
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
            placeholder="搜索快捷键、按键（如 g / Ctrl / 分拣 / 胶囊）…"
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
        {!query.trim() && config.preset !== "compact" && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-muted/20 px-3 py-2 text-[11px]">
            <span className="mr-1 font-medium text-muted-foreground">g 跳转：</span>
            {GO_TO_SEQUENCES.filter((s, idx, arr) => arr.findIndex((x) => x.route === s.route) === idx).map((seq) => {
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
                            {item.keys.map((k, idx) => (
                              <kbd
                                key={`${item.label}-${k}-${idx}`}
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
