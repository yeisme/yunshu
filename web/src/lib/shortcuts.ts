export const EVENT_OPEN_QUICK_ENTRY = "yunshu:open-quick-entry";
export const EVENT_OPEN_IMPORT = "yunshu:open-import";
export const EVENT_TOGGLE_PRIVACY = "yunshu:toggle-privacy";
export const EVENT_OPEN_SHORTCUTS = "yunshu:open-shortcuts";
export const EVENT_OPEN_ACCOUNT_SWITCHER = "yunshu:open-account-switcher";
export const EVENT_OPEN_APPEARANCE = "yunshu:open-appearance";

export const GO_TO_CHORD_TIMEOUT_MS = 900;

export interface GoToSequenceSpec {
  key: string;
  route: "today" | "ledger" | "categories" | "subs" | "goals" | "balance" | "ventures" | "shock" | "settings";
  label: string;
}

export const GO_TO_SEQUENCES: readonly GoToSequenceSpec[] = [
  { key: "t", route: "today", label: "今日" },
  { key: "l", route: "ledger", label: "账本" },
  { key: "c", route: "categories", label: "分类" },
  { key: "s", route: "subs", label: "订阅" },
  { key: "g", route: "goals", label: "目标" },
  { key: "b", route: "balance", label: "资产负债" },
  { key: "v", route: "ventures", label: "事业" },
  { key: "r", route: "shock", label: "压力测试" },
  { key: ",", route: "settings", label: "设置" },
] as const;

export function resolveGoToChordRoute(key: string): GoToSequenceSpec["route"] | null {
  const norm = key.toLowerCase();
  return GO_TO_SEQUENCES.find((s) => s.key === norm)?.route ?? null;
}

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
  /** 若提供，仅在这些路由高亮为「当前页可用」 */
  routes?: readonly string[];
}

export interface ShortcutGroup {
  title: string;
  routes?: readonly string[];
  items: ShortcutItem[];
}

export const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: "全局导航与 Go-To 和弦",
    items: [
      { keys: ["⌘", "1–9"], label: "切换九个主视图", note: "按左侧栏顺序" },
      { keys: ["g", "t / l / c / s"], label: "前往今日 / 账本 / 分类 / 订阅", note: "900ms 内连续按键" },
      { keys: ["g", "g / b / v / r / ,"], label: "前往目标 / 资产 / 事业 / 压测 / 设置" },
      { keys: ["⌘", "K"], label: "全局命令面板与高级检索" },
      { keys: ["?"], label: "打开 / 关闭快捷键参考" },
    ],
  },
  {
    title: "工作区与高频动作",
    items: [
      { keys: ["⌘⇧", "D"], label: "切换真实账本 / 演示沙盒" },
      { keys: ["⌘⇧", "A"], label: "打开工作区与账户切换器" },
      { keys: ["⌘", "N"], label: "新建记账" },
      { keys: ["⌘", "I"], label: "导入 CSV 账单", note: "也支持任意页面拖放文件" },
      { keys: ["⌘⇧", "P"], label: "开启 / 关闭隐私遮罩" },
      { keys: ["⌘⇧", "L"], label: "切换浅色 / 深色 / 跟随系统" },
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
    title: "图表分析抽屉与浮层",
    routes: ["today", "ledger", "categories", "ventures", "balance", "shock", "subs"],
    items: [
      { keys: ["←", "→"], label: "切换到上一项 / 下一项明细" },
      { keys: ["Esc"], label: "关闭当前弹窗或抽屉" },
    ],
  },
];

export function filterShortcutGroups(groups: readonly ShortcutGroup[], rawQuery: string): ShortcutGroup[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [...groups];
  const terms = q.split(/\s+/).filter(Boolean);
  return groups
    .map((group) => {
      const items = group.items.filter((item) => {
        const hay = `${group.title} ${item.label} ${item.note ?? ""} ${item.keys.join(" ")}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      });
      return { ...group, items };
    })
    .filter((g) => g.items.length > 0);
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable=''], [contenteditable='true'], [role='textbox']"));
}
