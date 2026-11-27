export const EVENT_OPEN_QUICK_ENTRY = "yunshu:open-quick-entry";
export const EVENT_OPEN_IMPORT = "yunshu:open-import";
export const EVENT_TOGGLE_PRIVACY = "yunshu:toggle-privacy";
export const EVENT_OPEN_SHORTCUTS = "yunshu:open-shortcuts";

export interface DroppedCsvPayload {
  fileName: string;
  fileSize: number;
  content: string;
}

let pendingDroppedCsv: DroppedCsvPayload | null = null;

export function stashDroppedCsv(payload: DroppedCsvPayload) {
  pendingDroppedCsv = payload;
}

export function consumeDroppedCsv(): DroppedCsvPayload | null {
  const cur = pendingDroppedCsv;
  pendingDroppedCsv = null;
  return cur;
}

export interface ShortcutItem {
  keys: string[];
  label: string;
  note?: string;
}

export interface ShortcutGroup {
  title: string;
  items: ShortcutItem[];
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: "全局导航",
    items: [
      { keys: ["⌘", "1–9"], label: "切换九个主视图", note: "按左侧栏顺序" },
      { keys: ["⌘", "K"], label: "全局命令面板与高级检索" },
      { keys: ["?"], label: "打开 / 关闭快捷键参考" },
    ],
  },
  {
    title: "高频动作与外观",
    items: [
      { keys: ["⌘", "N"], label: "新建记账" },
      { keys: ["⌘", "I"], label: "导入 CSV 账单", note: "也支持任意页面拖放文件" },
      { keys: ["⌘⇧", "P"], label: "开启 / 关闭隐私遮罩" },
      { keys: ["⌘⇧", "L"], label: "切换浅色 / 深色 / 跟随系统" },
    ],
  },
  {
    title: "待确认队列键盘分拣（账本页）",
    items: [
      { keys: ["j", "k"], label: "上下移动焦点行" },
      { keys: ["Enter"], label: "查看聚焦账目详情" },
      { keys: ["e"], label: "编辑聚焦账目分类或金额" },
      { keys: ["c"], label: "确认聚焦账目（4 秒内可撤销）" },
      { keys: ["x"], label: "排除作废聚焦账目（4 秒内可撤销）" },
    ],
  },
  {
    title: "图表分析抽屉",
    items: [
      { keys: ["←", "→"], label: "切换到上一项 / 下一项明细" },
      { keys: ["Esc"], label: "关闭当前弹窗或抽屉" },
    ],
  },
];

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true']"));
}
