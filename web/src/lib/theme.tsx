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
import {
  detectKeymapPlatform,
  matchesKeyBinding,
  readKeymapConfig,
  resolveEffectiveBindings,
} from "./keymap";

export type ThemeChoice = "light" | "dark" | "system";
export type AccentPresetId = "blue" | "cyan" | "green" | "amber" | "purple" | "ink" | "pine" | "terracotta";
export type AccentId = AccentPresetId | "custom";
export type DensityChoice = "comfortable" | "compact";

export type MotionChoice = "expressive" | "subtle" | "reduced";
export type PaperChoice = "on" | "off";
export type FontFamilyChoice = "source-sans" | "lxgw-wenkai" | "source-serif" | "system";

export const MOTION_OPTIONS: readonly { value: MotionChoice; label: string; hint: string }[] = [
  { value: "expressive", label: "弹簧灵动", hint: "跟手弹簧与落印" },
  { value: "subtle", label: "克制极简", hint: "无过冲、更短" },
  { value: "reduced", label: "无动效", hint: "即时切换" },
];

export interface CustomAccentPalette {
  hex: string;
  dark: boolean;
  oklch: { l: number; c: number; h: number };
  accent: string;
  accentHover: string;
  accentSoft: string;
  accentText: string;
  primary: string;
  ring: string;
  sidebarPrimary: string;
}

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
  accent: AccentId;
  setAccent: (a: AccentId | string) => void;
  customAccentHex: string;
  setCustomAccentHex: (hex: string) => void;
  density: DensityChoice;
  setDensity: (d: DensityChoice) => void;
  motion: MotionChoice;
  setMotion: (motion: MotionChoice) => void;
  paper: PaperChoice;
  setPaper: (paper: PaperChoice) => void;
  fontFamily: FontFamilyChoice;
  setFontFamily: (font: FontFamilyChoice) => void;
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

export const DEFAULT_CUSTOM_ACCENT_HEX = `${"#"}2563EB`;
export const CUSTOM_ACCENT_HEX_KEY = "yunshu:custom-accent-hex";

/**
 * 自定义强调色写入 documentElement 的内联变量。
 * 刻意不含 --accent：它是 shadcn 的中性悬停面（bg-accent 搭配不变的 --accent-foreground），
 * 写成品牌色会让菜单 / 下拉里的高亮项文字不可读。品牌色走 --accent-user / --primary / --ring。
 */
export const CUSTOM_ACCENT_CSS_VARS = [
  "--accent-hover",
  "--accent-soft",
  "--accent-text",
  "--primary",
  "--ring",
  "--sidebar-primary",
  "--sidebar-ring",
] as const;

const THEME_KEY = "yunshu.theme";
const ACCENT_KEY = "yunshu.accent";
const DENSITY_KEY = "yunshu.density";
const MOTION_KEY = "yunshu.motion";
const PAPER_KEY = "yunshu.paper";
export const FONT_FAMILY_KEY = "yunshu:font-family";
const TOAST_VISIBLE_MS = 2000;
const TOAST_CLEAR_MS = 2200;

const ThemeContext = createContext<ThemeState | null>(null);
const media = () => window.matchMedia("(prefers-color-scheme: dark)");

export function normalizeHexColor(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const withHash = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  if (!/^#[0-9a-fA-F]{6}$/.test(withHash)) return null;
  return withHash.toUpperCase();
}

function parseCustomAccentHex(raw: string | null): string {
  return normalizeHexColor(raw) ?? DEFAULT_CUSTOM_ACCENT_HEX;
}

function srgbChannelToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function round(v: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

/**
 * Pure math: #RRGGBB -> linear sRGB -> OKLab -> OKLCH, clamping lightness & chroma
 * so light mode guarantees >= 4.5:1 contrast with white text (L in [0.38, 0.50])
 * and dark mode stays crisp against dark surfaces (L in [0.66, 0.74]), C <= 0.22.
 */
export function deriveCustomAccentPalette(hex: string, dark: boolean): CustomAccentPalette {
  const normalized = normalizeHexColor(hex) ?? DEFAULT_CUSTOM_ACCENT_HEX;
  const r = parseInt(normalized.slice(1, 3), 16) / 255;
  const g = parseInt(normalized.slice(3, 5), 16) / 255;
  const b = parseInt(normalized.slice(5, 7), 16) / 255;

  const lr = srgbChannelToLinear(r);
  const lg = srgbChannelToLinear(g);
  const lb = srgbChannelToLinear(b);

  const lmsL = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const lmsM = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const lmsS = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;

  const l_ = Math.cbrt(lmsL);
  const m_ = Math.cbrt(lmsM);
  const s_ = Math.cbrt(lmsS);

  const rawL = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
  const okB = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;

  const rawC = Math.hypot(a, okB);
  const rawH = rawC < 1e-6 ? 0 : ((Math.atan2(okB, a) * 180) / Math.PI + 360) % 360;

  const l = round(dark ? clamp(rawL, 0.66, 0.74) : clamp(rawL, 0.38, 0.50), 4);
  const c = round(Math.min(rawC, 0.22), 4);
  const h = round(rawH, 2);

  const hoverL = round(dark ? Math.min(0.80, l + 0.05) : Math.max(0.32, l - 0.05), 4);
  const softL = dark ? 0.26 : 0.95;
  const softC = round(Math.min(c * (dark ? 0.3 : 0.25), dark ? 0.055 : 0.045), 4);

  const accent = `oklch(${l} ${c} ${h})`;
  const accentHover = `oklch(${hoverL} ${c} ${h})`;
  const accentSoft = `oklch(${softL} ${softC} ${h})`;

  return {
    hex: normalized,
    dark,
    oklch: { l, c, h },
    accent,
    accentHover,
    accentSoft,
    accentText: accent,
    primary: accent,
    ring: accent,
    sidebarPrimary: accent,
  };
}

function parseThemeChoice(raw: string | null): ThemeChoice {
  return raw === "light" || raw === "dark" || raw === "system" ? raw : "system";
}

function parseAccent(raw: string | null): AccentId {
  if (!raw) return "blue";
  const norm = raw.trim().toLowerCase();
  if (norm === "custom" || norm === "自定义") return "custom";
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

function parseMotion(raw: string | null): MotionChoice {
  return raw === "subtle" || raw === "reduced" ? raw : "expressive";
}

function parsePaper(raw: string | null): PaperChoice {
  return raw === "off" ? "off" : "on";
}

export function parseFontFamily(raw: string | null): FontFamilyChoice {
  if (raw === "lxgw-wenkai" || raw === "source-serif" || raw === "system" || raw === "source-sans") {
    return raw;
  }
  return "source-sans";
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

export function applyAppearanceDom(
  resolved: "light" | "dark",
  accent: AccentId,
  density: DensityChoice,
  customAccentHex: string = DEFAULT_CUSTOM_ACCENT_HEX,
  motion: MotionChoice = "expressive",
  paper: PaperChoice = "on",
  fontFamily: FontFamilyChoice = "source-sans",
): void {
  if (typeof document === "undefined" || !document.documentElement) return;
  const el = document.documentElement;
  if (el.classList && typeof el.classList.toggle === "function") {
    el.classList.toggle("dark", resolved === "dark");
  }
  if (el.style) {
    el.style.colorScheme = resolved;
  }
  if (el.dataset) {
    el.dataset.accent = accent;
    el.dataset.density = density;
    el.dataset.motion = motion;
    el.dataset.paper = paper;
    el.dataset.font = fontFamily;
  }
  if (el.style && typeof el.style.setProperty === "function") {
    if (accent === "custom") {
      const palette = deriveCustomAccentPalette(customAccentHex, resolved === "dark");
      el.style.setProperty("--accent-user", palette.accent);
      el.style.setProperty("--accent-hover", palette.accentHover);
      el.style.setProperty("--accent-soft", palette.accentSoft);
      el.style.setProperty("--accent-text", palette.accentText);
      el.style.setProperty("--primary", palette.primary);
      el.style.setProperty("--ring", palette.ring);
      el.style.setProperty("--sidebar-primary", palette.sidebarPrimary);
      el.style.setProperty("--sidebar-ring", palette.ring);
    } else {
      if (typeof el.style.removeProperty === "function") {
        for (const prop of CUSTOM_ACCENT_CSS_VARS) {
          el.style.removeProperty(prop);
        }
      }
      el.style.setProperty("--accent-user", `var(--accent-preset-${accent})`);
    }
  }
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
  const [accent, setAccentState] = useState<AccentId>(() => parseAccent(safeGet(ACCENT_KEY)));
  const [customAccentHex, setCustomAccentHexState] = useState<string>(() => parseCustomAccentHex(safeGet(CUSTOM_ACCENT_HEX_KEY)));
  const [density, setDensityState] = useState<DensityChoice>(() => parseDensity(safeGet(DENSITY_KEY)));
  const [motion, setMotionState] = useState(() => parseMotion(safeGet(MOTION_KEY)));
  const [paper, setPaperState] = useState(() => parsePaper(safeGet(PAPER_KEY)));
  const [fontFamily, setFontFamilyState] = useState<FontFamilyChoice>(() =>
    parseFontFamily(safeGet(FONT_FAMILY_KEY)),
  );
  const [systemDark, setSystemDark] = useState(() => typeof window !== "undefined" && media().matches);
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
  const appearanceRef = useRef({ choice, accent, density, customAccentHex, motion, paper, fontFamily });
  appearanceRef.current = { choice, accent, density, customAccentHex, motion, paper, fontFamily };

  useEffect(() => {
    const m = media();
    const onMedia = () => {
      const {
        choice: curChoice,
        accent: curAccent,
        density: curDensity,
        customAccentHex: curHex,
        motion: curMotion,
        paper: curPaper,
        fontFamily: curFont,
      } = appearanceRef.current;
      if (curChoice === "system") {
        applyAppearanceDom(m.matches ? "dark" : "light", curAccent, curDensity, curHex, curMotion, curPaper, curFont);
      }
      setSystemDark(m.matches);
    };
    m.addEventListener("change", onMedia);

    const onStorage = (e: StorageEvent) => {
      if (e.key === MOTION_KEY) setMotionState(parseMotion(e.newValue));
      if (e.key === PAPER_KEY) setPaperState(parsePaper(e.newValue));
      if (e.key === FONT_FAMILY_KEY) setFontFamilyState(parseFontFamily(e.newValue));
      if (e.key === THEME_KEY) setChoiceState(parseThemeChoice(e.newValue));
      if (e.key === ACCENT_KEY) setAccentState(parseAccent(e.newValue));
      if (e.key === CUSTOM_ACCENT_HEX_KEY) setCustomAccentHexState(parseCustomAccentHex(e.newValue));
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
    applyAppearanceDom(resolved, accent, density, customAccentHex, motion, paper, fontFamily);
  }, [resolved, accent, density, customAccentHex, motion, paper, fontFamily]);

  const setChoice = useCallback(
    (c: ThemeChoice, opts?: { notify?: boolean }) => {
      const nextResolved: "light" | "dark" = c === "system" ? (media().matches ? "dark" : "light") : c;
      safeSet(THEME_KEY, c);
      applyAppearanceDom(nextResolved, accent, density, customAccentHex, motion, paper, fontFamily);
      setChoiceState(c);
      const msg = formatThemeMessage(c, nextResolved);
      if (opts?.notify) {
        showThemeToast(c, nextResolved);
      } else {
        setAnnouncement(msg);
      }
    },
    [accent, density, customAccentHex, motion, paper, fontFamily, showThemeToast],
  );

  const cycleTheme = useCallback((): ThemeChoice => {
    const idx = THEME_CYCLE.indexOf(choice);
    const next = THEME_CYCLE[(idx + 1) % THEME_CYCLE.length]!;
    setChoice(next, { notify: true });
    return next;
  }, [choice, setChoice]);

  const setAccent = useCallback(
    (raw: AccentId | string) => {
      const a = parseAccent(raw);
      safeSet(ACCENT_KEY, a);
      applyAppearanceDom(resolved, a, density, customAccentHex, motion, paper, fontFamily);
      setAccentState(a);
      const label = a === "custom" ? `自定义（${customAccentHex}）` : (ACCENT_PRESETS.find((p) => p.id === a)?.label ?? a);
      setAnnouncement(`已切换强调色为${label}`);
    },
    [resolved, density, customAccentHex, motion, paper, fontFamily],
  );

  const setCustomAccentHex = useCallback(
    (rawHex: string) => {
      const normalized = normalizeHexColor(rawHex);
      if (!normalized) return;
      safeSet(CUSTOM_ACCENT_HEX_KEY, normalized);
      safeSet(ACCENT_KEY, "custom");
      applyAppearanceDom(resolved, "custom", density, normalized, motion, paper, fontFamily);
      setCustomAccentHexState(normalized);
      setAccentState("custom");
      setAnnouncement(`已应用自定义强调色 ${normalized}`);
    },
    [resolved, density, motion, paper, fontFamily],
  );

  const setDensity = useCallback(
    (d: DensityChoice) => {
      safeSet(DENSITY_KEY, d);
      applyAppearanceDom(resolved, accent, d, customAccentHex, motion, paper, fontFamily);
      setDensityState(d);
      const label = DENSITY_OPTIONS.find((o) => o.value === d)?.label ?? d;
      setAnnouncement(`已切换界面密度为${label}`);
    },
    [resolved, accent, customAccentHex, motion, paper, fontFamily],
  );

  const setMotion = useCallback((next: MotionChoice) => {
    safeSet(MOTION_KEY, next);
    document.documentElement.dataset.motion = next;
    setMotionState(next);
  }, []);

  const setPaper = useCallback((next: PaperChoice) => {
    safeSet(PAPER_KEY, next);
    document.documentElement.dataset.paper = next;
    setPaperState(next);
  }, []);

  const setFontFamily = useCallback((next: FontFamilyChoice) => {
    const parsed = parseFontFamily(next);
    safeSet(FONT_FAMILY_KEY, parsed);
    if (typeof document !== "undefined" && document.documentElement?.dataset) {
      document.documentElement.dataset.font = parsed;
    }
    setFontFamilyState(parsed);
    const labelMap: Record<FontFamilyChoice, string> = {
      "source-sans": "思源黑体 + Inter",
      "lxgw-wenkai": "霞鹜文楷 + Inter",
      "source-serif": "思源宋体 + Inter",
      system: "系统原生",
    };
    setAnnouncement(`已切换界面字体为${labelMap[parsed]}`);
  }, []);

  const resetAppearance = useCallback(() => {
    const nextResolved: "light" | "dark" = media().matches ? "dark" : "light";
    safeSet(THEME_KEY, "system");
    safeSet(ACCENT_KEY, "blue");
    safeSet(CUSTOM_ACCENT_HEX_KEY, DEFAULT_CUSTOM_ACCENT_HEX);
    safeSet(DENSITY_KEY, "comfortable");
    safeSet(MOTION_KEY, "expressive");
    safeSet(PAPER_KEY, "on");
    safeSet(FONT_FAMILY_KEY, "source-sans");
    applyAppearanceDom(nextResolved, "blue", "comfortable", DEFAULT_CUSTOM_ACCENT_HEX, "expressive", "on", "source-sans");
    setChoiceState("system");
    setAccentState("blue");
    setCustomAccentHexState(DEFAULT_CUSTOM_ACCENT_HEX);
    setDensityState("comfortable");
    setMotionState("expressive");
    setPaperState("on");
    setFontFamilyState("source-sans");
    setAnnouncement("已恢复默认外观设置");
  }, []);

  // 全局快捷键：按平台与自定义键位循环切换 light → dark → system（输入框聚焦时忽略）
  useEffect(() => {
    const platform = detectKeymapPlatform();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (isEditableTarget(e.target)) return;
      const binding = resolveEffectiveBindings(readKeymapConfig(), platform)["cycle-theme"];
      if (!matchesKeyBinding(e, binding, platform)) return;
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
      customAccentHex,
      setCustomAccentHex,
      density,
      setDensity,
      motion,
      setMotion,
      paper,
      setPaper,
      fontFamily,
      setFontFamily,
      resetAppearance,
      toast,
      announcement,
    }),
    [
      choice,
      resolved,
      setChoice,
      cycleTheme,
      accent,
      setAccent,
      customAccentHex,
      setCustomAccentHex,
      density,
      setDensity,
      motion,
      setMotion,
      paper,
      setPaper,
      fontFamily,
      setFontFamily,
      resetAppearance,
      toast,
      announcement,
    ],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeState {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme outside ThemeProvider");
  return ctx;
}
