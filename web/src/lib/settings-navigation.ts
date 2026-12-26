/** 同一份分区顺序用于导航、键盘移动与旧链接解析。 */
export const SETTINGS_SECTIONS = [
  { id: "appearance", label: "外观与字体", group: "使用偏好" },
  { id: "keymap", label: "布局与快捷键", group: "使用偏好" },
  { id: "profiles", label: "账本与成员", group: "账本管理" },
  { id: "accounts", label: "账户与汇率", group: "账本管理" },
  { id: "advanced", label: "规则与口径", group: "账本管理" },
  { id: "sync", label: "多端同步", group: "设备与数据" },
  { id: "data", label: "数据与更新", group: "设备与数据" },
] as const;

export type SettingsCategory = (typeof SETTINGS_SECTIONS)[number]["id"];
export type SettingsLocation = { category: SettingsCategory; anchor?: string };

const ANCHORS = {
  "settings-appearance": "appearance",
  "settings-theme-row": "appearance",
  "settings-accent-row": "appearance",
  "settings-density-row": "appearance",
  "settings-keymap": "keymap",
  "settings-accounts": "accounts",
  "settings-fx": "accounts",
  "settings-sources": "accounts",
  "settings-rules": "advanced",
  "settings-policy-anchor": "advanced",
  "settings-history": "advanced",
  "settings-diagnostics-anchor": "advanced",
  "settings-backup": "data",
  "settings-export": "data",
  "settings-updates": "data",
} as const satisfies Record<string, SettingsCategory>;

export function sectionSuffix(id: SettingsCategory) {
  return id === "appearance" ? "general" : id;
}

export function resolveSettingsTarget(value?: string | null): SettingsLocation {
  let target = value;
  if (target === "updates") target = "settings-updates";
  if (target === "settings-policy" || target === "settings-diagnostics") target += "-anchor";
  if (target && Object.hasOwn(ANCHORS, target)) {
    return { category: ANCHORS[target as keyof typeof ANCHORS], anchor: target };
  }
  const match = SETTINGS_SECTIONS.find(({ id }) =>
    target === id || target === "settings-panel-" + sectionSuffix(id),
  );
  return { category: match?.id ?? "appearance" };
}

export function readSettingsLocation(hash: string): SettingsLocation {
  const params = new URLSearchParams(hash.split("?")[1] ?? "");
  const section = resolveSettingsTarget(params.get("section"));
  const target = resolveSettingsTarget(params.get("target"));
  return target.anchor && target.category === section.category ? target : section;
}

export function settingsPath(target?: string) {
  const { category, anchor } = resolveSettingsTarget(target);
  return "/settings?section=" + category + (anchor ? "&target=" + anchor : "");
}

/** 相同的 hash 不会触发 hashchange。再次选择搜索结果时仍需展开并定位。 */
export function navigateSettingsSection(target?: string, navigate?: (path: string) => void) {
  const path = settingsPath(target);
  if (location.hash === "#" + path) {
    window.dispatchEvent(new Event("yunshu:reveal-settings"));
  } else if (navigate) {
    navigate(path);
  } else {
    location.hash = path;
  }
}
