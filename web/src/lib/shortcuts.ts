export const EVENT_OPEN_QUICK_ENTRY = "yunshu:open-quick-entry";
export const EVENT_OPEN_IMPORT = "yunshu:open-import";
export const EVENT_TOGGLE_PRIVACY = "yunshu:toggle-privacy";
export const EVENT_OPEN_SHORTCUTS = "yunshu:open-shortcuts";
export const EVENT_OPEN_ACCOUNT_SWITCHER = "yunshu:open-account-switcher";
export const EVENT_OPEN_APPEARANCE = "yunshu:open-appearance";
export const EVENT_KEYMAP_MODE_CHANGED = "yunshu:keymap-mode-changed";
export const EVENT_OPEN_CREATE_GOAL = "yunshu:open-create-goal";
export const EVENT_OPEN_CREATE_ASSET = "yunshu:open-create-asset";
export const EVENT_OPEN_CREATE_SUB = "yunshu:open-create-sub";

export const KEYMAP_MODE_STORAGE_KEY = "yunshu:keymap-mode";
export type KeymapMode = "standard" | "vim";

export function readKeymapMode(storage?: Pick<Storage, "getItem">): KeymapMode {
  try {
    const target =
      storage ??
      (typeof globalThis !== "undefined"
        ? (globalThis as { localStorage?: Pick<Storage, "getItem"> }).localStorage
        : undefined);
    if (!target) return "standard";
    return target.getItem(KEYMAP_MODE_STORAGE_KEY) === "vim" ? "vim" : "standard";
  } catch {
    return "standard";
  }
}

export function writeKeymapMode(
  mode: KeymapMode,
  storage?: Pick<Storage, "setItem">,
): KeymapMode {
  const normalized: KeymapMode = mode === "vim" ? "vim" : "standard";
  try {
    const target =
      storage ??
      (typeof globalThis !== "undefined"
        ? (globalThis as { localStorage?: Pick<Storage, "setItem"> }).localStorage
        : undefined);
    target?.setItem(KEYMAP_MODE_STORAGE_KEY, normalized);
  } catch {
    // 隐私模式静默忽略
  }
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(
      new CustomEvent(EVENT_KEYMAP_MODE_CHANGED, { detail: { mode: normalized } }),
    );
  }
  return normalized;
}

export async function readClipboardImageFile(): Promise<File | null> {
  if (typeof navigator === "undefined" || typeof navigator.clipboard?.read !== "function") {
    return null;
  }
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const imageType = item.types.find((t) => t.startsWith("image/"));
      if (!imageType) continue;
      const blob = await item.getType(imageType);
      const ext = imageType.split("/")[1]?.split(";")[0]?.replace(/[^a-z0-9]/gi, "") || "png";
      return new File([blob], `clipboard-${Date.now()}.${ext}`, { type: imageType });
    }
    return null;
  } catch {
    return null;
  }
}

export function triggerPasteQuickEntry(
  pastedFile: File | null,
  isOnLedger: boolean,
  navigateToLedger: () => void,
): void {
  if (isOnLedger) {
    window.dispatchEvent(
      new CustomEvent(EVENT_OPEN_QUICK_ENTRY, {
        detail: { pastedFile, focusEvidence: true },
      }),
    );
    return;
  }
  (window as unknown as { __yunshuPendingPasteFile?: File | null }).__yunshuPendingPasteFile =
    pastedFile;
  try {
    sessionStorage.setItem("yunshu.openCreate", "1");
    sessionStorage.setItem("yunshu.openCreateFocusEvidence", "1");
  } catch {
    // 隐私模式静默忽略
  }
  navigateToLedger();
}

export const GO_TO_CHORD_TIMEOUT_MS = 900;

export interface GoToSequenceSpec {
  key: string;
  route:
    | "overview"
    | "ledger"
    | "accounts"
    | "investments"
    | "recurring"
    | "planning"
    | "agents"
    | "settings";
  label: string;
}

export const GO_TO_SEQUENCES: readonly GoToSequenceSpec[] = [
  { key: "o", route: "overview", label: "总览" },
  { key: "t", route: "overview", label: "总览" },
  { key: "l", route: "ledger", label: "流水" },
  { key: "a", route: "accounts", label: "账户与净值" },
  { key: "b", route: "accounts", label: "账户与净值" },
  { key: "i", route: "investments", label: "投资" },
  { key: "s", route: "recurring", label: "周期与目标" },
  { key: "g", route: "recurring", label: "周期与目标" },
  { key: "p", route: "planning", label: "规划与工具" },
  { key: "c", route: "planning", label: "规划与工具" },
  { key: "k", route: "agents", label: "Agent 与连接" },
  { key: "m", route: "agents", label: "Agent 与连接" },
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
  spreadsheetBase64?: string;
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

const BASE_SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: "全局导航与 Go-To 和弦",
    items: [
      { keys: ["⌘", "1–7"], label: "切换七大主视图（含 Agent 与连接）", note: "按左侧栏顺序" },
      { keys: ["g", "o / l / a / i"], label: "前往总览 / 流水 / 账户与净值 / 投资", note: "900ms 内连续按键" },
      { keys: ["g", "s / p / k / ,"], label: "前往周期与目标 / 规划与工具 / Agent 与连接 / 设置" },
      { keys: ["⌘", "K"], label: "全局命令面板与快速搜索" },
      { keys: ["?"], label: "打开 / 关闭快捷键参考" },
    ],
  },
  {
    title: "工作区与高频动作",
    items: [
      { keys: ["⌘⇧", "A"], label: "打开工作区与账户切换器" },
      { keys: ["⌘", "N"], label: "新建记账" },
      { keys: ["⌘⇧", "V"], label: "粘贴截图并快记一笔", note: "读取剪贴板图片并直接定位到凭证区" },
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
    title: "目标时间轴待办（目标页）",
    routes: ["goals"],
    items: [
      {
        keys: ["⌘", "Z"],
        label: "撤销最近完成的待办或子任务",
        note: "5 秒内按完成顺序连续撤回（非输入框 / 弹窗焦点，支持 Ctrl+Z）",
        routes: ["goals"],
      },
    ],
  },
  {
    title: "图表分析抽屉与浮层",
    routes: ["overview", "ledger", "planning", "accounts", "recurring", "agents"],
    items: [
      { keys: ["←", "→"], label: "切换到上一项 / 下一项明细" },
      { keys: ["Esc"], label: "关闭当前弹窗或抽屉" },
    ],
  },
];

const VIM_SHORTCUT_GROUP: ShortcutGroup = {
  title: "Vim 增强模式",
  routes: ["ledger"],
  items: [
    { keys: ["/"], label: "打开全局搜索与命令面板", note: "非输入焦点且无弹窗时可用" },
    {
      keys: ["j", "k"],
      label: "账本全表移动焦点行",
      note: "支持在账本全部流水表格上下移动焦点行",
      routes: ["ledger"],
    },
  ],
};

export const SHORTCUT_GROUPS: ShortcutGroup[] = BASE_SHORTCUT_GROUPS;

export function getShortcutGroups(mode: KeymapMode = "standard"): ShortcutGroup[] {
  const groups = BASE_SHORTCUT_GROUPS.map((g) => ({ ...g, items: [...g.items] }));
  if (mode === "vim") {
    groups.push({ ...VIM_SHORTCUT_GROUP, items: [...VIM_SHORTCUT_GROUP.items] });
  }
  return groups;
}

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
