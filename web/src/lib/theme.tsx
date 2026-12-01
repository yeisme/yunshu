import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

export type ThemeChoice = "light" | "dark" | "system";
export type AccentPresetId = "blue" | "cyan" | "green" | "amber" | "purple" | "ink" | "pine" | "terracotta";
export type DensityChoice = "comfortable" | "compact";

export interface AccentPreset {
  id: AccentPresetId;
  label: string;
  token: string;
}

export interface DensityOption {
  value: DensityChoice;
  label: string;
  hint: string;
}

export interface ThemeToastState {
  id: number;
  message: string;
  choice: ThemeChoice;
  resolved: "light" | "dark";
  visible: boolean;
}

export interface ThemeState {
  choice: ThemeChoice;
  resolved: "light" | "dark";
  setChoice: (c: ThemeChoice, opts?: { notify?: boolean }) => void;
  cycleTheme: () => ThemeChoice;
  accent: AccentPresetId;
  setAccent: (a: AccentPresetId) => void;
  density: DensityChoice;
  setDensity: (d: DensityChoice) => void;
  resetAppearance: () => void;
  toast: ThemeToastState | null;
  announcement: string;
}

export const THEME_OPTIONS: readonly { value: ThemeChoice; label: string }[] = [
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
  { value: "system", label: "跟随系统" },
];

export const THEME_CYCLE: readonly ThemeChoice[] = ["light", "dark", "system"];

export const ACCENT_PRESETS: readonly AccentPreset[] = [
  { id: "blue", label: "系统蓝", token: "var(--accent-preset-blue)" },
  { id: "cyan", label: "青", token: "var(--accent-preset-cyan)" },
  { id: "green", label: "绿", token: "var(--accent-preset-green)" },
  { id: "amber", label: "橙", token: "var(--accent-preset-amber)" },
  { id: "purple", label: "紫", token: "var(--accent-preset-purple)" },
  { id: "ink", label: "墨石黑", token: "var(--accent-preset-ink)" },
  { id: "pine", label: "松烟青", token: "var(--accent-preset-pine)" },
  { id: "terracotta", label: "陶土金", token: "var(--accent-preset-terracotta)" },
];

export const DENSITY_OPTIONS: readonly DensityOption[] = [
  { value: "comfortable", label: "舒适", hint: "24px · 标准" },
  { value: "compact", label: "紧凑", hint: "16px · 高密" },
];

const THEME_KEY = "yunshu.theme";
const ACCENT_KEY = "yunshu.accent";
const DENSITY_KEY = "yunshu.density";
const TOAST_VISIBLE_MS = 2000;
const TOAST_CLEAR_MS = 2200;

const ThemeContext = createContext<ThemeState | null>(null);
const media = () => window.matchMedia("(prefers-color-scheme: dark)");

function parseThemeChoice(raw: string | null): ThemeChoice {
  return raw === "light" || raw === "dark" || raw === "system" ? raw : "system";
}

function parseAccent(raw: string | null): AccentPresetId {
  if (!raw) return "blue";
  const norm = raw.trim().toLowerCase();
  if (norm === "blue" || norm === "default" || norm === "system" || norm === "system-blue") return "blue";
  if (norm === "cyan" || norm === "sky") return "cyan";
  if (norm === "green" || norm === "teal" || norm === "emerald") return "green";
  if (norm === "amber" || norm === "orange" || norm === "warm") return "amber";
  if (norm === "purple" || norm === "indigo" || norm === "violet") return "purple";
  if (norm === "ink" || norm === "stone" || norm === "obsidian" || norm === "墨石黑") return "ink";
  if (norm === "pine" || norm === "sage" || norm === "松烟青") return "pine";
  if (norm === "terracotta" || norm === "clay" || norm === "ochre" || norm === "gold" || norm === "陶土金") return "terracotta";
  return "blue";
}

function parseDensity(raw: string | null): DensityChoice {
  return raw === "compact" ? "compact" : "comfortable";
}

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 隐私模式或受限 WebView 下静默回退为内存态
  }
}

function applyAppearanceDom(resolved: "light" | "dark", accent: AccentPresetId, density: DensityChoice): void {
  const el = document.documentElement;
  el.classList.toggle("dark", resolved === "dark");
  el.style.colorScheme = resolved;
  el.dataset.accent = accent;
  el.style.setProperty("--accent-user", `var(--accent-preset-${accent})`);
  el.dataset.density = density;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable=''], [contenteditable='true'], [role='textbox']"));
}

function formatThemeMessage(choice: ThemeChoice, resolved: "light" | "dark"): string {
  if (choice === "light") return "已切换到浅色";
  if (choice === "dark") return "已切换到深色";
  return `已切换到跟随系统（当前${resolved === "dark" ? "深色" : "浅色"}）`;
}

/**
 * 外观状态真源：统一管理深浅色（light / dark / system）、强调色（5 预设）与界面密度（comfortable / compact），
 * 提供 ⌘⇧L / Ctrl+Shift+L 快捷键、轻量 HUD 提示与 aria-live 播报；DOM 同步走 useLayoutEffect 与即时写入。
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [choice, setChoiceState] = useState<ThemeChoice>(() => parseThemeChoice(safeGet(THEME_KEY)));
  const [accent, setAccentState] = useState<AccentPresetId>(() => parseAccent(safeGet(ACCENT_KEY)));
  const [density, setDensityState] = useState<DensityChoice>(() => parseDensity(safeGet(DENSITY_KEY)));
  const [systemDark, setSystemDark] = useState(() => media().matches);
  const [toast, setToast] = useState<ThemeToastState | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const toastSeqRef = useRef(0);
  const fadeTimerRef = useRef<number | null>(null);
  const clearTimerRef = useRef<number | null>(null);

  const resolved: "light" | "dark" = choice === "system" ? (systemDark ? "dark" : "light") : choice;

  const showThemeToast = useCallback((nextChoice: ThemeChoice, nextResolved: "light" | "dark") => {
    if (fadeTimerRef.current != null) window.clearTimeout(fadeTimerRef.current);
    if (clearTimerRef.current != null) window.clearTimeout(clearTimerRef.current);
    const id = ++toastSeqRef.current;
    const message = formatThemeMessage(nextChoice, nextResolved);
    setToast({ id, message, choice: nextChoice, resolved: nextResolved, visible: true });
    fadeTimerRef.current = window.setTimeout(() => {
      setToast((prev) => (prev && prev.id === id ? { ...prev, visible: false } : prev));
    }, TOAST_VISIBLE_MS);
    clearTimerRef.current = window.setTimeout(() => {
      setToast((prev) => (prev && prev.id === id ? null : prev));
    }, TOAST_CLEAR_MS);
  }, []);

  useEffect(() => {
    return () => {
      if (fadeTimerRef.current != null) window.clearTimeout(fadeTimerRef.current);
      if (clearTimerRef.current != null) window.clearTimeout(clearTimerRef.current);
    };
  }, []);

  // 首帧完成后解除 boot 过渡屏蔽，保证冷启动无过渡闪动、后续切换平滑 160ms
  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      delete document.documentElement.dataset.themeBoot;
    });
    return () => window.cancelAnimationFrame(raf);
  }, []);

  // 监听系统深浅色与跨标签页同步
  const appearanceRef = useRef({ choice, accent, density });
  appearanceRef.current = { choice, accent, density };

  useEffect(() => {
    const m = media();
    const onMedia = () => {
      const { choice: curChoice, accent: curAccent, density: curDensity } = appearanceRef.current;
      if (curChoice === "system") {
        applyAppearanceDom(m.matches ? "dark" : "light", curAccent, curDensity);
      }
      setSystemDark(m.matches);
    };
    m.addEventListener("change", onMedia);

    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_KEY) setChoiceState(parseThemeChoice(e.newValue));
      if (e.key === ACCENT_KEY) setAccentState(parseAccent(e.newValue));
      if (e.key === DENSITY_KEY) setDensityState(parseDensity(e.newValue));
    };
    window.addEventListener("storage", onStorage);

    return () => {
      m.removeEventListener("change", onMedia);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  // 同步写 DOM，保证 useChartTheme() 在同一次渲染周期内读到最新令牌
  useLayoutEffect(() => {
    applyAppearanceDom(resolved, accent, density);
  }, [resolved, accent, density]);

  const setChoice = useCallback(
    (c: ThemeChoice, opts?: { notify?: boolean }) => {
      const nextResolved: "light" | "dark" = c === "system" ? (media().matches ? "dark" : "light") : c;
      safeSet(THEME_KEY, c);
      applyAppearanceDom(nextResolved, accent, density);
      setChoiceState(c);
      const msg = formatThemeMessage(c, nextResolved);
      if (opts?.notify) {
        showThemeToast(c, nextResolved);
      } else {
        setAnnouncement(msg);
      }
    },
    [accent, density, showThemeToast],
  );

  const cycleTheme = useCallback((): ThemeChoice => {
    const idx = THEME_CYCLE.indexOf(choice);
    const next = THEME_CYCLE[(idx + 1) % THEME_CYCLE.length]!;
    setChoice(next, { notify: true });
    return next;
  }, [choice, setChoice]);

  const setAccent = useCallback(
    (raw: AccentPresetId | string) => {
      const a = parseAccent(raw);
      safeSet(ACCENT_KEY, a);
      applyAppearanceDom(resolved, a, density);
      setAccentState(a);
      const label = ACCENT_PRESETS.find((p) => p.id === a)?.label ?? a;
      setAnnouncement(`已切换强调色为${label}`);
    },
    [resolved, density],
  );

  const setDensity = useCallback(
    (d: DensityChoice) => {
      safeSet(DENSITY_KEY, d);
      applyAppearanceDom(resolved, accent, d);
      setDensityState(d);
      const label = DENSITY_OPTIONS.find((o) => o.value === d)?.label ?? d;
      setAnnouncement(`已切换界面密度为${label}`);
    },
    [resolved, accent],
  );

  const resetAppearance = useCallback(() => {
    const nextResolved: "light" | "dark" = media().matches ? "dark" : "light";
    safeSet(THEME_KEY, "system");
    safeSet(ACCENT_KEY, "blue");
    safeSet(DENSITY_KEY, "comfortable");
    applyAppearanceDom(nextResolved, "blue", "comfortable");
    setChoiceState("system");
    setAccentState("blue");
    setDensityState("comfortable");
    setAnnouncement("已恢复默认外观设置");
  }, []);

  // 全局快捷键：⌘⇧L / Ctrl+Shift+L 循环切换 light → dark → system（输入框聚焦时忽略）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.altKey) return;
      if (e.key.toLowerCase() !== "l" && e.code !== "KeyL") return;
      if (isEditableTarget(e.target)) return;
      e.preventDefault();
      cycleTheme();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [cycleTheme]);

  const value = useMemo<ThemeState>(
    () => ({
      choice,
      resolved,
      setChoice,
      cycleTheme,
      accent,
      setAccent,
      density,
      setDensity,
      resetAppearance,
      toast,
      announcement,
    }),
    [choice, resolved, setChoice, cycleTheme, accent, setAccent, density, setDensity, resetAppearance, toast, announcement],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeState {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme outside ThemeProvider");
  return ctx;
}
