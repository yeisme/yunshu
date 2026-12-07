import { useEffect, useState } from "react";
import { getLogicalShortcutKey, type KeyboardLikeEvent } from "@/lib/ime";
import { EVENT_KEYMAP_MODE_CHANGED, KEYMAP_MODE_STORAGE_KEY, writeKeymapMode } from "@/lib/shortcuts";

export type KeymapPlatform = "macos" | "windows" | "linux";
export type KeymapPreset = "standard" | "vim" | "compact";

export type KeymapActionId =
  | "open-search"
  | "toggle-sidebar"
  | "quick-entry"
  | "import-csv"
  | "toggle-privacy"
  | "toggle-dataset"
  | "open-account-switcher"
  | "paste-quick-entry"
  | "cycle-theme"
  | "open-shortcuts"
  | "nav-1"
  | "nav-2"
  | "nav-3"
  | "nav-4"
  | "nav-5"
  | "nav-6"
  | "nav-7";

export interface KeyBinding {
  key: string;
  mod?: boolean;
  alt?: boolean;
  shift?: boolean;
}

export interface KeymapActionSpec {
  id: KeymapActionId;
  label: string;
  description: string;
  group: "navigation" | "workspace" | "capture";
  allowInEditable?: boolean;
}

export interface KeymapConfig {
  preset: KeymapPreset;
  overrides: Partial<Record<KeymapActionId, KeyBinding>>;
}

export const KEYMAP_CONFIG_STORAGE_KEY = "yunshu:keymap-config:v1";
export const EVENT_KEYMAP_CONFIG_CHANGED = "yunshu:keymap-config-changed";

export const KEYMAP_PRESET_META: readonly {
  id: KeymapPreset;
  label: string;
  description: string;
}[] = [
  {
    id: "standard",
    label: "标准模式",
    description: "自动适配 macOS / Windows 习惯键位 + g 和弦页面跳转",
  },
  {
    id: "vim",
    label: "Vim 增强",
    description: "标准键位 + / 唤起搜索、j / k 流水全表移动与待确认快速分拣",
  },
  {
    id: "compact",
    label: "精简防误触",
    description: "关闭单键 g 和弦，仅保留修饰组合键，适合高频中文输入场景",
  },
] as const;

export const KEYMAP_ACTIONS: readonly KeymapActionSpec[] = [
  {
    id: "open-search",
    label: "全局命令与搜索面板",
    description: "检索账目、账户、分类、外币与快捷命令（支持中文输入法直输）",
    group: "navigation",
    allowInEditable: true,
  },
  {
    id: "toggle-sidebar",
    label: "收起 / 展开左侧导航胶囊",
    description: "在展开导航与 64px 精简图标胶囊之间切换，释放宽屏空间",
    group: "navigation",
    allowInEditable: true,
  },
  {
    id: "open-shortcuts",
    label: "打开快捷键参考",
    description: "中文输入法下按「？」也可直接打开",
    group: "navigation",
  },
  {
    id: "quick-entry",
    label: "新建记一笔",
    description: "打开记一笔表单（不跳过待确认与审计）",
    group: "capture",
  },
  {
    id: "paste-quick-entry",
    label: "粘贴截图快记",
    description: "读取剪贴板账单截图并自动定位到凭证区",
    group: "capture",
  },
  {
    id: "import-csv",
    label: "导入 CSV 账单",
    description: "打开微信 / 支付宝 / 招行账单导入向导",
    group: "capture",
  },
  {
    id: "toggle-privacy",
    label: "切换隐私遮罩",
    description: "一键隐藏或恢复所有页面金额数字",
    group: "workspace",
  },
  {
    id: "toggle-dataset",
    label: "切换真实账本 / 演示沙盒",
    description: "在本地真实 SQLite 账本与演示数据之间快速切换",
    group: "workspace",
  },
  {
    id: "open-account-switcher",
    label: "打开工作区与账户切换器",
    description: "切换默认账户、云同步身份与工作区状态",
    group: "workspace",
  },
  {
    id: "cycle-theme",
    label: "切换浅色 / 深色主题",
    description: "在浅色、深色与跟随系统之间循环切换",
    group: "workspace",
  },
  {
    id: "nav-1",
    label: "切换到「总览」",
    description: "左侧导航第 1 项",
    group: "navigation",
  },
  {
    id: "nav-2",
    label: "切换到「流水」",
    description: "左侧导航第 2 项",
    group: "navigation",
  },
  {
    id: "nav-3",
    label: "切换到「账户与净值」",
    description: "左侧导航第 3 项",
    group: "navigation",
  },
  {
    id: "nav-4",
    label: "切换到「投资」",
    description: "左侧导航第 4 项",
    group: "navigation",
  },
  {
    id: "nav-5",
    label: "切换到「周期与目标」",
    description: "左侧导航第 5 项",
    group: "navigation",
  },
  {
    id: "nav-6",
    label: "切换到「规划与工具」",
    description: "左侧导航第 6 项",
    group: "navigation",
  },
  {
    id: "nav-7",
    label: "切换到「设置」",
    description: "左侧导航第 7 项",
    group: "navigation",
  },
] as const;

/** 检测当前宿主操作系统平台（macOS / Windows / Linux） */
export function detectKeymapPlatform(
  uaOverride?: string,
  platformOverride?: string,
): KeymapPlatform {
  const plat = (
    platformOverride ??
    (typeof navigator !== "undefined" ? navigator.platform : "")
  ).toLowerCase();
  const ua = (
    uaOverride ??
    (typeof navigator !== "undefined" ? navigator.userAgent : "")
  ).toLowerCase();
  const combined = `${plat} ${ua}`;
  if (combined.includes("win")) return "windows";
  if (combined.includes("mac") || combined.includes("iphone") || combined.includes("ipad")) {
    return "macos";
  }
  return "linux";
}

/**
 * 返回按操作系统避开系统/浏览器冲突后的默认键位表：
 * - macOS：⌘K / ⌘\ / ⌘N / ⌘I / ⌘1..7 / ⌘⇧P / ⌘⇧D / ⌘⇧A / ⌘⇧V / ⌘⇧L
 * - Windows / Linux：Ctrl+K / Ctrl+\ / Alt+N / Alt+I / Alt+1..7 / Ctrl+Shift+P / Ctrl+Shift+D / Ctrl+Shift+A / Alt+Shift+V / Alt+Shift+L
 *   （规避 Windows WebView2 / 浏览器中 Ctrl+N 新开窗口、Ctrl+1..7 切标签页、Ctrl+Shift+V 纯文本粘贴冲突）
 */
export function getDefaultKeyBindings(platform: KeymapPlatform): Record<KeymapActionId, KeyBinding> {
  const isMac = platform === "macos";
  return {
    "open-search": { key: "k", mod: true },
    "toggle-sidebar": { key: "\\", mod: true },
    "open-shortcuts": { key: "?" },
    "quick-entry": isMac ? { key: "n", mod: true } : { key: "n", alt: true },
    "import-csv": isMac ? { key: "i", mod: true } : { key: "i", alt: true },
    "toggle-privacy": { key: "p", mod: true, shift: true },
    "toggle-dataset": { key: "d", mod: true, shift: true },
    "open-account-switcher": { key: "a", mod: true, shift: true },
    "paste-quick-entry": isMac ? { key: "v", mod: true, shift: true } : { key: "v", alt: true, shift: true },
    "cycle-theme": isMac ? { key: "l", mod: true, shift: true } : { key: "l", alt: true, shift: true },
    "nav-1": isMac ? { key: "1", mod: true } : { key: "1", alt: true },
    "nav-2": isMac ? { key: "2", mod: true } : { key: "2", alt: true },
    "nav-3": isMac ? { key: "3", mod: true } : { key: "3", alt: true },
    "nav-4": isMac ? { key: "4", mod: true } : { key: "4", alt: true },
    "nav-5": isMac ? { key: "5", mod: true } : { key: "5", alt: true },
    "nav-6": isMac ? { key: "6", mod: true } : { key: "6", alt: true },
    "nav-7": isMac ? { key: "7", mod: true } : { key: "7", alt: true },
  };
}

export function normalizeBinding(binding: KeyBinding): KeyBinding {
  const key = binding.key === "?" ? "?" : binding.key.toLowerCase();
  return {
    key,
    ...(binding.mod ? { mod: true } : {}),
    ...(binding.alt ? { alt: true } : {}),
    ...(binding.shift && key !== "?" ? { shift: true } : {}),
  };
}

export function bindingSignature(binding: KeyBinding): string {
  const norm = normalizeBinding(binding);
  return `${norm.mod ? "M" : ""}${norm.alt ? "A" : ""}${norm.shift ? "S" : ""}:${norm.key}`;
}

export function resolveEffectiveBindings(
  config: KeymapConfig,
  platform: KeymapPlatform,
): Record<KeymapActionId, KeyBinding> {
  const defaults = getDefaultKeyBindings(platform);
  const out = { ...defaults };
  for (const [id, binding] of Object.entries(config.overrides)) {
    if (binding && typeof binding.key === "string" && binding.key.trim()) {
      out[id as KeymapActionId] = normalizeBinding(binding);
    }
  }
  return out;
}

export function findBindingConflict(
  bindings: Record<KeymapActionId, KeyBinding>,
  targetId: KeymapActionId,
  candidate: KeyBinding,
): KeymapActionSpec | null {
  const sig = bindingSignature(candidate);
  for (const spec of KEYMAP_ACTIONS) {
    if (spec.id === targetId) continue;
    if (bindingSignature(bindings[spec.id]) === sig) {
      return spec;
    }
  }
  return null;
}

function displayKeyGlyph(key: string): string {
  if (key === "\\") return "\\";
  if (key === "?") return "?";
  if (key === "/") return "/";
  if (key === ",") return ",";
  if (key === "Enter") return "↵";
  if (key === "Escape") return "Esc";
  if (key.length === 1) return key.toUpperCase();
  return key;
}

/** 将键位格式化为独立键帽数组（供 `<kbd>` 渲染） */
export function formatKeyTokens(binding: KeyBinding, platform: KeymapPlatform): string[] {
  const norm = normalizeBinding(binding);
  const isMac = platform === "macos";
  const tokens: string[] = [];
  if (norm.mod) tokens.push(isMac ? "⌘" : "Ctrl");
  if (norm.alt) tokens.push(isMac ? "⌥" : "Alt");
  if (norm.shift) tokens.push(isMac ? "⇧" : "Shift");
  tokens.push(displayKeyGlyph(norm.key));
  return tokens;
}

/** 将键位格式化为紧凑文本标签（如 macOS: `⌘⇧P`、Windows: `Ctrl+Shift+P`） */
export function formatKeyBinding(binding: KeyBinding, platform: KeymapPlatform): string {
  const tokens = formatKeyTokens(binding, platform);
  return platform === "macos" ? tokens.join("") : tokens.join("+");
}

/** 判断键盘事件是否命中某条绑定（带中文输入法 event.code 物理键兜底） */
export function matchesKeyBinding(
  event: KeyboardLikeEvent & { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean },
  binding: KeyBinding,
  platform: KeymapPlatform,
): boolean {
  const norm = normalizeBinding(binding);
  const logicalKey = getLogicalShortcutKey(event);
  if (logicalKey !== norm.key) return false;

  const isMac = platform === "macos";
  // 兼容：macOS 上 Cmd 或 Ctrl 都视为 mod（与历史 Cmd/Ctrl+K 行为兼容）；Windows/Linux 上 Ctrl 为 mod
  const hasMod = isMac ? Boolean(event.metaKey || event.ctrlKey) : Boolean(event.ctrlKey || event.metaKey);
  const hasAlt = Boolean(event.altKey);
  const hasShift = Boolean(event.shiftKey);

  if (Boolean(norm.mod) !== hasMod) return false;
  if (Boolean(norm.alt) !== hasAlt) return false;
  // `?` 本身需要 Shift+/，因此不额外要求 shift 严格为 false
  if (norm.key !== "?" && Boolean(norm.shift) !== hasShift) return false;

  return true;
}

const MODIFIER_ONLY_KEYS = new Set(["Meta", "Control", "Alt", "Shift", "CapsLock", "OS", "Dead"]);

/** 从实时按键录制事件构造一条合法绑定；Esc 返回 "cancel"，纯修饰键返回 null */
export function bindingFromKeyboardEvent(
  event: KeyboardLikeEvent & { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean },
  platform: KeymapPlatform,
): KeyBinding | "cancel" | null {
  if (event.key === "Escape") return "cancel";
  if (!event.key || MODIFIER_ONLY_KEYS.has(event.key)) return null;
  const logical = getLogicalShortcutKey(event);
  if (!logical || logical === "process") return null;

  const mod = platform === "macos" ? Boolean(event.metaKey || event.ctrlKey) : Boolean(event.ctrlKey);
  const alt = Boolean(event.altKey);
  const shift = logical === "?" ? false : Boolean(event.shiftKey);

  // 单键仅允许 `?` 或 `/`；其余自定义动作须带至少一个修饰键以避免干扰输入
  if (!mod && !alt && logical !== "?" && logical !== "/") {
    return null;
  }

  return normalizeBinding({ key: logical, mod, alt, shift });
}

function defaultConfig(): KeymapConfig {
  return { preset: "standard", overrides: {} };
}

export function readKeymapConfig(storage?: Pick<Storage, "getItem">): KeymapConfig {
  try {
    const target =
      storage ??
      (typeof globalThis !== "undefined"
        ? (globalThis as { localStorage?: Pick<Storage, "getItem"> }).localStorage
        : undefined);
    if (!target) return defaultConfig();
    const raw = target.getItem(KEYMAP_CONFIG_STORAGE_KEY);
    const legacyMode = target.getItem(KEYMAP_MODE_STORAGE_KEY);
    if (!raw) {
      return {
        preset: legacyMode === "vim" ? "vim" : "standard",
        overrides: {},
      };
    }
    const parsed = JSON.parse(raw) as Partial<KeymapConfig>;
    const preset: KeymapPreset =
      parsed.preset === "vim" || parsed.preset === "compact" || parsed.preset === "standard"
        ? parsed.preset
        : legacyMode === "vim"
          ? "vim"
          : "standard";
    const overrides: Partial<Record<KeymapActionId, KeyBinding>> = {};
    if (parsed.overrides && typeof parsed.overrides === "object") {
      for (const spec of KEYMAP_ACTIONS) {
        const entry = (parsed.overrides as Record<string, unknown>)[spec.id];
        if (entry && typeof entry === "object" && typeof (entry as KeyBinding).key === "string") {
          overrides[spec.id] = normalizeBinding(entry as KeyBinding);
        }
      }
    }
    return { preset, overrides };
  } catch {
    return defaultConfig();
  }
}

export function writeKeymapConfig(
  next: KeymapConfig,
  storage?: Pick<Storage, "setItem">,
): KeymapConfig {
  const clean: KeymapConfig = {
    preset: next.preset === "vim" || next.preset === "compact" ? next.preset : "standard",
    overrides: { ...next.overrides },
  };
  try {
    const target =
      storage ??
      (typeof globalThis !== "undefined"
        ? (globalThis as { localStorage?: Pick<Storage, "setItem"> }).localStorage
        : undefined);
    target?.setItem(KEYMAP_CONFIG_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // 隐私模式静默忽略
  }
  // 同步传统 keymapMode，确保账本页 Vim 分拣与帮助弹窗保持一致
  writeKeymapMode(clean.preset === "vim" ? "vim" : "standard", storage);
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(EVENT_KEYMAP_CONFIG_CHANGED, { detail: clean }));
  }
  return clean;
}

export function useKeymapConfig() {
  const [platform] = useState<KeymapPlatform>(() => detectKeymapPlatform());
  const [config, setConfig] = useState<KeymapConfig>(() => readKeymapConfig());

  useEffect(() => {
    const sync = () => setConfig(readKeymapConfig());
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEYMAP_CONFIG_STORAGE_KEY || e.key === KEYMAP_MODE_STORAGE_KEY) sync();
    };
    window.addEventListener(EVENT_KEYMAP_CONFIG_CHANGED, sync);
    window.addEventListener(EVENT_KEYMAP_MODE_CHANGED, sync);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(EVENT_KEYMAP_CONFIG_CHANGED, sync);
      window.removeEventListener(EVENT_KEYMAP_MODE_CHANGED, sync);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  const bindings = resolveEffectiveBindings(config, platform);

  const setPreset = (preset: KeymapPreset) => {
    setConfig(writeKeymapConfig({ ...config, preset }));
  };

  const setActionBinding = (actionId: KeymapActionId, binding: KeyBinding) => {
    setConfig(
      writeKeymapConfig({
        ...config,
        overrides: { ...config.overrides, [actionId]: normalizeBinding(binding) },
      }),
    );
  };

  const clearActionOverride = (actionId: KeymapActionId) => {
    const nextOverrides = { ...config.overrides };
    delete nextOverrides[actionId];
    setConfig(writeKeymapConfig({ ...config, overrides: nextOverrides }));
  };

  const resetAll = () => {
    setConfig(writeKeymapConfig({ preset: "standard", overrides: {} }));
  };

  return {
    platform,
    config,
    bindings,
    setPreset,
    setActionBinding,
    clearActionOverride,
    resetAll,
  };
}
