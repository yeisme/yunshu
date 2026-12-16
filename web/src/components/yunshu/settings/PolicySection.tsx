import { useEffect, useState, type KeyboardEvent } from "react";
import {
  Check,
  ChevronDown,
  CircleCheck,
  CircleHelp,
  Clock,
  Coins,
  Layers,
  Monitor,
  Moon,
  Palette,
  RotateCcw,
  Scale,
  Sun,
  Timer,
} from "lucide-react";
import type { TodayData } from "@/mygo";
import { Switch } from "@/components/ui/switch";
import {
  ACCENT_PRESETS,
  DEFAULT_CUSTOM_ACCENT_HEX,
  MOTION_OPTIONS,
  normalizeHexColor,
  useTheme,
  type FontFamilyChoice,
  type ThemeChoice,
} from "@/lib/theme";
import { money, timeHM } from "@/lib/format";
import { cn } from "@/lib/utils";

export type DensityChoice = "comfortable" | "compact";

export interface AccentOption {
  key: string;
  label: string;
  /** CSS 变量表达式（优先复用 T1 --accent-preset-*，缺省回退既有语义令牌，零硬编码色） */
  token: string;
  aliases?: readonly string[];
}

const ACCENT_ALIASES: Record<string, readonly string[]> = {
  blue: ["default", "system", "system-blue"],
  cyan: ["teal", "sky"],
  green: ["emerald"],
  amber: ["orange", "warm"],
  purple: ["indigo", "violet"],
};

export const ACCENT_OPTIONS: readonly AccentOption[] = ACCENT_PRESETS.map((preset) => ({
  key: preset.id,
  label: preset.label,
  token: preset.token,
  aliases: ACCENT_ALIASES[preset.id],
}));

const DEFAULT_ACCENT: AccentOption = ACCENT_OPTIONS[0]!;

export const DENSITY_OPTIONS: readonly { key: DensityChoice; label: string; hint: string }[] = [
  { key: "comfortable", label: "舒适", hint: "24px · 标准" },
  { key: "compact", label: "紧凑", hint: "16px · 高密" },
] as const;

export const THEME_OPTIONS: readonly { key: ThemeChoice; label: string; icon: typeof Sun }[] = [
  { key: "system", label: "跟随系统", icon: Monitor },
  { key: "light", label: "浅色", icon: Sun },
  { key: "dark", label: "深色", icon: Moon },
] as const;

interface ExtendedThemeShape {
  choice: ThemeChoice;
  resolved: "light" | "dark";
  setChoice: (c: ThemeChoice) => void;
  accent?: string;
  setAccent?: (accent: string) => void;
  customAccentHex?: string;
  setCustomAccentHex?: (hex: string) => void;
  density?: string;
  setDensity?: (density: string) => void;
  fontFamily?: FontFamilyChoice;
  setFontFamily?: (font: FontFamilyChoice) => void;
  resetAppearance?: () => void;
}

export interface ResolvedExtendedTheme {
  choice: ThemeChoice;
  resolved: "light" | "dark";
  setChoice: (c: ThemeChoice) => void;
  accent: string;
  accentOption: AccentOption;
  setAccent: ((accent: string) => void) | null;
  customAccentHex: string;
  setCustomAccentHex: ((hex: string) => void) | null;
  density: DensityChoice;
  densityLabel: string;
  setDensity: ((density: DensityChoice) => void) | null;
  fontFamily: FontFamilyChoice;
  setFontFamily: ((font: FontFamilyChoice) => void) | null;
  resetAppearance: (() => void) | null;
}

export function resolveAccentOption(raw: string | undefined): AccentOption {
  if (!raw) return DEFAULT_ACCENT;
  const norm = raw.trim().toLowerCase();
  if (norm === "custom") {
    return { key: "custom", label: "自定义", token: "var(--accent-user)" };
  }
  return (
    ACCENT_OPTIONS.find((opt) => opt.key === norm || opt.aliases?.includes(norm)) ??
    DEFAULT_ACCENT
  );
}

/**
 * 兼容读取 useTheme()：联动主题、强调色（含自定义 OKLCH）、密度与重置。
 */
export function readExtendedTheme(raw: ReturnType<typeof useTheme>): ResolvedExtendedTheme {
  const ext = raw as unknown as ExtendedThemeShape;
  const accentOption = resolveAccentOption(typeof ext.accent === "string" ? ext.accent : undefined);
  const setAccent = typeof ext.setAccent === "function" ? (a: string) => ext.setAccent?.(a) : null;
  const customAccentHex =
    typeof ext.customAccentHex === "string"
      ? (normalizeHexColor(ext.customAccentHex) ?? DEFAULT_CUSTOM_ACCENT_HEX)
      : DEFAULT_CUSTOM_ACCENT_HEX;
  const setCustomAccentHex =
    typeof ext.setCustomAccentHex === "function"
      ? (hex: string) => ext.setCustomAccentHex?.(hex)
      : null;
  const density: DensityChoice = ext.density === "compact" ? "compact" : "comfortable";
  const setDensity =
    typeof ext.setDensity === "function" ? (d: DensityChoice) => ext.setDensity?.(d) : null;
  const fontFamily: FontFamilyChoice =
    ext.fontFamily === "lxgw-wenkai" ||
    ext.fontFamily === "source-serif" ||
    ext.fontFamily === "system"
      ? ext.fontFamily
      : "source-sans";
  const setFontFamily =
    typeof ext.setFontFamily === "function"
      ? (f: FontFamilyChoice) => ext.setFontFamily?.(f)
      : null;
  const resetAppearance =
    typeof ext.resetAppearance === "function" ? () => ext.resetAppearance?.() : null;
  const densityLabel = DENSITY_OPTIONS.find((d) => d.key === density)?.label ?? "舒适";

  return {
    choice: raw.choice,
    resolved: raw.resolved,
    setChoice: raw.setChoice,
    accent: accentOption.key,
    accentOption,
    setAccent,
    customAccentHex,
    setCustomAccentHex,
    density,
    densityLabel,
    setDensity,
    fontFamily,
    setFontFamily,
    resetAppearance,
  };
}

/**
 * 读取当前真实 DOM 解析主题（兼容外部直接切换 `<html class="dark">` 与系统跟随模式）。
 */
export function readDomResolvedTheme(fallback: "light" | "dark"): "light" | "dark" {
  if (typeof document === "undefined") return fallback;
  const classList = document.documentElement?.classList;
  if (!classList || typeof classList.contains !== "function") return fallback;
  return classList.contains("dark") ? "dark" : "light";
}

/**
 * 同步真实解析主题：响应 ThemeProvider、外部 `.dark` 类切换以及系统深浅色偏好变更。
 */
export function useResolvedThemeMode(fallbackResolved: "light" | "dark"): "light" | "dark" {
  const [resolved, setResolved] = useState<"light" | "dark">(() =>
    fallbackResolved === "dark" ? "dark" : readDomResolvedTheme(fallbackResolved),
  );

  useEffect(() => {
    const sync = () => {
      setResolved(readDomResolvedTheme(fallbackResolved));
    };
    sync();

    if (typeof document === "undefined" || !document.documentElement) return;
    let observer: MutationObserver | null = null;
    if (typeof MutationObserver !== "undefined") {
      try {
        observer = new MutationObserver(sync);
        observer.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ["class"],
        });
      } catch {
        observer = null;
      }
    }

    let mq: MediaQueryList | null = null;
    const onMedia = () => sync();
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      try {
        mq = window.matchMedia("(prefers-color-scheme: dark)");
        mq.addEventListener?.("change", onMedia);
      } catch {
        mq = null;
      }
    }

    return () => {
      observer?.disconnect();
      mq?.removeEventListener?.("change", onMedia);
    };
  }, [fallbackResolved]);

  return resolved;
}

/**
 * macOS System Settings 风格主题缩略窗预览：
 * - 全部色彩来自 web/src/style.css 的 `.ys-theme-thumb-light` / `.ys-theme-thumb-dark` / `.ys-theme-thumb-split` 作用域令牌；
 * - 完全隔离宿主 `<html class="dark">`，确保浅色恒亮宣纸、深色恒深黑曜、跟随系统恒 50/50 浅深对半切分。
 */
export function ThemeMiniPreview({ mode }: { mode: ThemeChoice }) {
  const renderPane = (tone: "light" | "dark", halfOnly: boolean) => {
    const toneClass = tone === "light" ? "ys-theme-thumb-light" : "ys-theme-thumb-dark";
    const showSidebar = !halfOnly || tone === "light";
    return (
      <div
        data-testid={`theme-thumb-pane-${mode}-${tone}`}
        className={cn("ys-theme-thumb-pane", toneClass)}
      >
        {showSidebar && (
          <div className="ys-theme-thumb-sidebar">
            <div className="ys-theme-thumb-dots">
              <span className="ys-theme-thumb-dot" data-dot="close" />
              <span className="ys-theme-thumb-dot" data-dot="min" />
              <span className="ys-theme-thumb-dot" data-dot="max" />
            </div>
            <span className="ys-theme-thumb-nav-active" />
            <span className="ys-theme-thumb-nav-line w-4/5" />
            <span className="ys-theme-thumb-nav-line w-3/5" />
          </div>
        )}
        <div className="ys-theme-thumb-body">
          <div className="ys-theme-thumb-topbar">
            <span className="ys-theme-thumb-title" />
            {!halfOnly && <span className="ys-theme-thumb-pill" />}
          </div>
          <div className={cn("grid gap-1", halfOnly ? "grid-cols-1" : "grid-cols-2")}>
            <span className="ys-theme-thumb-card" />
            {!halfOnly && <span className="ys-theme-thumb-card" />}
          </div>
          <div className="mt-auto flex h-3.5 items-end gap-0.5">
            {tone === "light" ? (
              <>
                <span className="ys-theme-thumb-bar h-[46%]" />
                <span className="ys-theme-thumb-bar h-[72%]" />
                <span className="ys-theme-thumb-bar-accent h-[94%]" />
                {!halfOnly && <span className="ys-theme-thumb-bar h-[60%]" />}
              </>
            ) : (
              <>
                <span className="ys-theme-thumb-bar h-[56%]" />
                <span className="ys-theme-thumb-bar-accent h-[88%]" />
                <span className="ys-theme-thumb-bar h-[68%]" />
                {!halfOnly && <span className="ys-theme-thumb-bar h-[48%]" />}
              </>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div
      aria-hidden="true"
      data-testid={`theme-thumb-${mode}`}
      className="ys-theme-thumb"
    >
      {mode === "light" && renderPane("light", false)}
      {mode === "dark" && renderPane("dark", false)}
      {mode === "system" && (
        <div className="ys-theme-thumb-split" data-testid="theme-thumb-split">
          {renderPane("light", true)}
          <span className="ys-theme-thumb-seam" />
          {renderPane("dark", true)}
        </div>
      )}
    </div>
  );
}

/** 密度微型示意：对比舒适（3 宽行）与紧凑（4 紧行）的视觉节拍 */
function DensityMiniPreview({ mode }: { mode: DensityChoice }) {
  const rows = mode === "compact" ? [0, 1, 2, 3] : [0, 1, 2];
  return (
    <div
      aria-hidden="true"
      className={cn(
        "flex h-10 w-12 shrink-0 flex-col justify-center rounded border border-border bg-background px-1.5",
        mode === "compact" ? "gap-[3px]" : "gap-[5px]",
      )}
    >
      {rows.map((idx) => (
        <div key={idx} className="flex items-center gap-1">
          <span
            className={cn(
              "shrink-0 rounded-[1px]",
              mode === "compact" ? "h-1 w-1" : "h-1.5 w-1.5",
              idx === 0 ? "bg-ring" : "bg-series-3",
            )}
          />
          <span
            className={cn(
              "flex-1 rounded-[1px] bg-series-2",
              mode === "compact" ? "h-[3px]" : "h-1",
            )}
          />
          <span
            className={cn(
              "w-2 shrink-0 rounded-[1px] bg-series-3",
              mode === "compact" ? "h-[3px]" : "h-1",
            )}
          />
        </div>
      ))}
    </div>
  );
}

/**
 * 口径六条：高级区默认收起，显示「口径六条 · 点此展开」；展开后以 1px 发丝线紧凑列表呈现（非 6 张卡片）。
 */
export function PolicySection({ d, asOf }: { d: TodayData | null; asOf: string }) {
  const [expanded, setExpanded] = useState(false);
  const asOfTime = timeHM(asOf);
  const rules = [
    {
      icon: CircleCheck,
      title: "只算已确认",
      body: `待确认${d && d.pending.count ? (d.pending.amount_minor != null ? ` ${money(d.pending.amount_minor)}（${d.pending.count} 笔）` : ` ${d.pending.count} 笔`) : ""}、不计入、未来日期的账，一律不进合计`,
    },
    { icon: Coins, title: "金额用整数「分」存", body: "只在显示时转元；浮点会毁账本" },
    { icon: Clock, title: "按北京时间切日、切月", body: "不按 UTC，也不按文件里的字符串前缀" },
    {
      icon: Timer,
      title: "合计不含未来",
      body:
        asOfTime === "23:59"
          ? `今天的统计边界截止于账本当前时刻（${asOfTime}），不计入次日及未来日期流水`
          : `今天的边界是现在（${asOfTime}），不是 23:59`,
    },
    {
      icon: Layers,
      title: "一个指标只有一个算法",
      body: `今日、账本、订阅里的本月已确认${d?.mtd.total_minor != null ? ` ${money(d.mtd.total_minor)}` : ""} 是同一次计算（Go 侧 Ledger）`,
    },
    {
      icon: CircleHelp,
      title: "不确定就显示不确定",
      body:
        d?.comparison.state === "not_comparable"
          ? `上月同期 0 条 → 「${d.comparison.reason}」，不编环比`
          : "缺来源的日子画缺口、不画 0；周期没凑齐两期就写「周期未知」",
    },
  ];

  return (
    <section id="settings-policy" className="py-2" data-testid="policy-section">
      <h2 className="m-0">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls="settings-policy-list"
          data-testid="toggle-policy-section"
          onClick={() => setExpanded((v) => !v)}
          className="-mx-2 flex min-h-12 w-[calc(100%+1rem)] items-center justify-between gap-4 rounded-md px-2 py-2.5 text-left transition-colors hover:bg-muted/50"
        >
          <span className="flex min-w-0 flex-1 items-start gap-2.5">
            <Scale className="mt-0.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm font-semibold text-foreground">
                {expanded ? "口径六条" : "口径六条 · 点此展开"}
              </span>
              <span
                className="num truncate text-xs font-normal text-muted-foreground max-md:line-clamp-2 max-md:whitespace-normal"
                data-testid="policy-collapsed-summary"
              >
                {expanded
                  ? "界面上每个数字都按这六条计算，只读不可改"
                  : `只算已确认（本月 ${d?.mtd.total_minor != null ? money(d.mtd.total_minor) : "—"}） · 待确认 ${d?.pending.count ?? 0} 笔不计入 · 整数分 · 北京时间截至 ${asOfTime}`}
              </span>
            </span>
          </span>
          <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground">
            {expanded ? "收起" : `展开（${rules.length} 条）`}
            <ChevronDown
              className={cn("size-4 transition-transform duration-150", expanded && "rotate-180")}
              strokeWidth={1.75}
              aria-hidden="true"
            />
          </span>
        </button>
      </h2>

      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {expanded ? `已展开全部 ${rules.length} 条口径说明` : `口径六条已收起，共 ${rules.length} 条规则`}
      </div>

      {expanded && (
        <ol
          id="settings-policy-list"
          data-testid="policy-compact-list"
          className="mt-1 divide-y divide-border border-t border-border"
        >
          {rules.map((r, i) => (
            <li
              key={r.title}
              className="grid grid-cols-1 gap-1 py-2.5 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:items-baseline sm:gap-4"
            >
              <div className="flex items-center gap-2">
                <span className="num w-5 shrink-0 font-mono text-xs text-muted-foreground">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <r.icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                <span className="text-sm font-medium text-foreground">{r.title}</span>
              </div>
              <p className="num pl-7 text-xs leading-5 text-muted-foreground sm:pl-0">{r.body}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/**
 * 外观设置：水平键值对行布局（左 label 右控件），包含：
 * 1) 主题可视化预览块（跟随系统 / 浅色 / 深色）
 * 2) 强调色圆点与自定义颜色（选中带勾，调用 useTheme().setAccent / setCustomAccentHex）
 * 3) 界面密度两档（舒适 / 紧凑，带示意，调用 useTheme().setDensity）
 * 4–5) 动效风格与票根纸感
 * 全部变更立即生效并经由 aria-live="polite" 播报。
 */
export function AppearanceSection({
  onAnnounce,
}: {
  onAnnounce?: (message: string) => void;
}) {
  const rawTheme = useTheme();
  const { motion, setMotion, paper, setPaper, fontFamily } = rawTheme;
  const {
    choice,
    resolved,
    setChoice,
    accent,
    accentOption,
    setAccent,
    customAccentHex,
    setCustomAccentHex,
    density,
    densityLabel,
    setDensity,
    resetAppearance,
  } = readExtendedTheme(rawTheme);
  const effectiveResolved = useResolvedThemeMode(resolved);
  const [localLiveMessage, setLocalLiveMessage] = useState("");
  const [hexDraft, setHexDraft] = useState(customAccentHex);

  useEffect(() => {
    setHexDraft(customAccentHex);
  }, [customAccentHex]);

  const validDraftHex = normalizeHexColor(hexDraft);
  const previewHex = validDraftHex ?? customAccentHex;
  const accentDisplayLabel =
    accent === "custom" ? `自定义 ${customAccentHex}` : accentOption.label;

  const announce = (msg: string) => {
    if (onAnnounce) onAnnounce(msg);
    else setLocalLiveMessage(msg);
  };

  const handleThemeSelect = (next: ThemeChoice) => {
    if (next === choice) return;
    setChoice(next);
    const label =
      next === "system"
        ? `跟随系统（当前${effectiveResolved === "dark" ? "深色" : "浅色"}）`
        : next === "dark"
          ? "深色（手动固定）"
          : "浅色（手动固定）";
    announce(`已切换外观主题为${label}`);
  };

  const handleThemeKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const delta = e.key === "ArrowRight" ? 1 : -1;
    const nextIdx = (index + delta + THEME_OPTIONS.length) % THEME_OPTIONS.length;
    const nextOption = THEME_OPTIONS[nextIdx];
    if (!nextOption) return;
    handleThemeSelect(nextOption.key);
    const nextEl = document.querySelector<HTMLButtonElement>(
      `[data-testid="settings-theme-option-${nextOption.key}"]`,
    );
    nextEl?.focus();
  };

  const handleAccentSelect = (opt: AccentOption) => {
    if (!setAccent || opt.key === accent) return;
    setAccent(opt.key);
    announce(`已切换强调色为${opt.label}`);
  };

  const handleAccentKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!setAccent || (e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return;
    e.preventDefault();
    const delta = e.key === "ArrowRight" ? 1 : -1;
    const nextIdx = (index + delta + ACCENT_OPTIONS.length) % ACCENT_OPTIONS.length;
    const nextOpt = ACCENT_OPTIONS[nextIdx];
    if (!nextOpt) return;
    handleAccentSelect(nextOpt);
    const nextEl = document.querySelector<HTMLButtonElement>(
      `[data-testid="settings-accent-option-${nextOpt.key}"]`,
    );
    nextEl?.focus();
  };

  const handleDensitySelect = (next: DensityChoice) => {
    if (!setDensity || next === density) return;
    setDensity(next);
    announce(`已切换到${next === "compact" ? "紧凑" : "舒适"}密度`);
  };

  const handleDensityKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!setDensity || (e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return;
    e.preventDefault();
    const delta = e.key === "ArrowRight" ? 1 : -1;
    const nextIdx = (index + delta + DENSITY_OPTIONS.length) % DENSITY_OPTIONS.length;
    const nextOpt = DENSITY_OPTIONS[nextIdx];
    if (!nextOpt) return;
    handleDensitySelect(nextOpt.key);
    const nextEl = document.querySelector<HTMLButtonElement>(
      `[data-testid="settings-density-option-${nextOpt.key}"]`,
    );
    nextEl?.focus();
  };

  const isCustomized =
    choice !== "system" ||
    accent !== "blue" ||
    density !== "comfortable" ||
    motion !== "expressive" ||
    paper !== "on" ||
    fontFamily !== "source-sans";

  const themeModeSummary =
    choice === "system"
      ? `跟随系统 · 当前${effectiveResolved === "dark" ? "深色" : "浅色"}`
      : effectiveResolved === "dark"
        ? "深色 · 手动固定"
        : "浅色 · 手动固定";

  return (
    <section id="settings-appearance" className="flex flex-col gap-2" data-testid="appearance-section">
      <div className="flex flex-wrap items-baseline justify-between gap-2 pb-1">
        <div className="flex flex-col gap-0.5">
          <h2 className="flex items-center gap-2 text-base font-semibold text-foreground">
            <Palette className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
            外观
          </h2>
          <p className="text-xs text-muted-foreground">
            修改后即时生效
            <span className="max-md:hidden">
              {" · "}可用 <kbd className="rounded border border-border bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">⌘⇧L</kbd> 快速切换深浅色
            </span>
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="num text-xs text-muted-foreground" data-testid="appearance-live-badge">
            {themeModeSummary} · {accentDisplayLabel} · {densityLabel}
          </span>
          {isCustomized && resetAppearance && (
            <button
              type="button"
              data-testid="settings-appearance-reset"
              aria-label="恢复默认外观设置（跟随系统、系统蓝、舒适密度、弹簧灵动、开启纸感）"
              onClick={() => {
                resetAppearance();
                announce("已恢复默认外观设置");
              }}
              className="inline-flex min-h-9 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <RotateCcw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
              恢复默认
            </button>
          )}
        </div>
      </div>

      <div className="divide-y divide-border-hairline border-t border-border-hairline">
        {/* 行 1：主题可视化预览块 */}
        <div
          id="settings-theme-row"
          tabIndex={-1}
          className="grid grid-cols-1 gap-3 py-4 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:items-center sm:gap-6"
        >
          <div className="flex flex-col gap-0.5">
            <span id="settings-theme-label" className="text-sm font-medium text-foreground">
              主题模式
            </span>
            <span className="text-xs leading-5 text-muted-foreground">
              {choice === "system"
                ? `跟随系统偏好（目前为${effectiveResolved === "dark" ? "深色" : "浅色"}）`
                : `已固定为${effectiveResolved === "dark" ? "深色" : "浅色"}界面`}
            </span>
          </div>

          <div
            role="radiogroup"
            aria-labelledby="settings-theme-label"
            className="grid max-w-[468px] grid-cols-3 gap-3 max-md:gap-2"
            data-testid="theme-preview-group"
          >
            {THEME_OPTIONS.map((opt, idx) => {
              const selected = choice === opt.key;
              const Icon = opt.icon;
              return (
                <button
                  key={opt.key}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={`主题模式：${opt.label}${selected ? "（当前选中）" : ""}`}
                  data-testid={`settings-theme-option-${opt.key}`}
                  onClick={() => handleThemeSelect(opt.key)}
                  onKeyDown={(e) => handleThemeKeyDown(e, idx)}
                  className={cn(
                    "group flex min-h-11 flex-col gap-2 rounded-lg border p-2 text-left transition-colors max-md:p-1.5",
                    selected
                      ? "border-ring bg-muted/40 ring-1 ring-ring"
                      : "border-border bg-background hover:border-foreground/30 hover:bg-muted/30",
                  )}
                >
                  <ThemeMiniPreview mode={opt.key} />
                  <span className="flex items-center justify-between gap-1 px-0.5">
                    <span className="flex items-center gap-1.5 text-xs font-medium text-foreground max-md:gap-1 max-md:whitespace-nowrap">
                      <Icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden="true" />
                      {opt.label}
                    </span>
                    {selected && (
                      <span
                        className="grid size-4 shrink-0 place-items-center rounded-full bg-ring text-primary-foreground"
                        aria-hidden="true"
                      >
                        <Check className="size-2.5" strokeWidth={2.5} aria-hidden="true" />
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 行 2：强调色（5 个色圆点，选中带勾） */}
        <div
          id="settings-accent-row"
          tabIndex={-1}
          className="grid grid-cols-1 gap-3 py-4 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:items-center sm:gap-6"
        >
          <div className="flex flex-col gap-0.5">
            <span id="settings-accent-label" className="text-sm font-medium text-foreground">
              强调色
            </span>
            <span className="text-xs leading-5 text-muted-foreground">
              {setAccent
                ? "用于焦点环、当前选中态与主图表高亮"
                : "默认系统蓝；当前固定默认设置，后续版本开放切换"}
            </span>
          </div>

          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div
                role="radiogroup"
                aria-labelledby="settings-accent-label"
                aria-disabled={!setAccent || undefined}
                className="grid grid-cols-8 items-center gap-1 sm:flex sm:flex-wrap sm:gap-1.5"
                data-testid="accent-swatch-group"
              >
                {ACCENT_OPTIONS.map((opt, idx) => {
                  const selected = accent === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      aria-label={`强调色：${opt.label}${selected ? "（当前选中）" : ""}${!setAccent ? "（暂未开放）" : ""}`}
                      disabled={!setAccent}
                      data-testid={`settings-accent-option-${opt.key}`}
                      onClick={() => handleAccentSelect(opt)}
                      onKeyDown={(e) => handleAccentKeyDown(e, idx)}
                      className={cn(
                        "grid size-8 place-items-center rounded-full border transition-colors sm:size-9",
                        selected ? "border-ring bg-muted/40" : "border-transparent hover:bg-muted/50",
                        !setAccent && "cursor-not-allowed opacity-70",
                      )}
                    >
                      <span
                        className="grid size-5.5 place-items-center rounded-full border border-border/60 sm:size-6"
                        style={{ backgroundColor: opt.token }}
                        aria-hidden="true"
                      >
                        {selected && (
                          <Check className="size-3.5 text-primary-foreground" strokeWidth={2.5} aria-hidden="true" />
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
              <span className="text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{accentDisplayLabel}</span>
                {!setAccent && " · 暂未接入"}
              </span>
            </div>

            {setCustomAccentHex && (
              <div
                className="flex max-w-[468px] flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/25 px-3 py-2"
                data-testid="settings-custom-accent-row"
              >
                <label
                  htmlFor="settings-custom-hex"
                  className="text-xs font-medium text-foreground"
                >
                  自定义颜色
                </label>
                <label
                  className={cn(
                    "relative grid size-8 shrink-0 cursor-pointer place-items-center rounded-md border border-border bg-background transition-colors hover:bg-muted",
                    accent === "custom" && "ring-2 ring-ring ring-offset-1 ring-offset-background",
                  )}
                  title="打开系统取色器"
                >
                  <span
                    data-brand-registered="true"
                    className="size-5 rounded-full border border-border/60"
                    style={{ backgroundColor: previewHex }}
                    aria-hidden="true"
                  />
                  <input
                    type="color"
                    aria-label="选择自定义强调色"
                    data-testid="settings-custom-color-picker"
                    value={previewHex}
                    onChange={(e) => {
                      const next = normalizeHexColor(e.target.value);
                      if (next) {
                        setHexDraft(next);
                        setCustomAccentHex(next);
                        announce(`已应用自定义强调色 ${next}`);
                      }
                    }}
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                </label>
                <input
                  id="settings-custom-hex"
                  type="text"
                  inputMode="text"
                  spellCheck={false}
                  maxLength={7}
                  value={hexDraft}
                  onChange={(e) => setHexDraft(e.target.value.toUpperCase())}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && validDraftHex) {
                      e.preventDefault();
                      setCustomAccentHex(validDraftHex);
                      setHexDraft(validDraftHex);
                      announce(`已应用自定义强调色 ${validDraftHex}`);
                    }
                  }}
                  placeholder="#RRGGBB"
                  aria-label="自定义强调色 HEX 色值"
                  data-testid="settings-custom-hex-input"
                  className="num h-8 w-24 rounded-md border border-border bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring"
                />
                <button
                  type="button"
                  disabled={!validDraftHex}
                  onClick={() => {
                    if (!validDraftHex) return;
                    setCustomAccentHex(validDraftHex);
                    setHexDraft(validDraftHex);
                    announce(`已应用自定义强调色 ${validDraftHex}`);
                  }}
                  data-testid="settings-custom-apply"
                  className="inline-flex h-8 items-center justify-center rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                >
                  应用
                </button>
                {accent === "custom" && setAccent && (
                  <button
                    type="button"
                    onClick={() => {
                      setHexDraft(DEFAULT_CUSTOM_ACCENT_HEX);
                      setAccent("blue");
                      announce("已重置为系统蓝");
                    }}
                    data-testid="settings-custom-reset"
                    className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <RotateCcw className="size-3.5" strokeWidth={1.75} aria-hidden="true" />
                    重置
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* 行 3：界面密度（舒适 / 紧凑，带示意） */}
        <div
          id="settings-density-row"
          tabIndex={-1}
          className="grid grid-cols-1 gap-3 py-4 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:items-center sm:gap-6"
        >
          <div className="flex flex-col gap-0.5">
            <span id="settings-density-label" className="text-sm font-medium text-foreground">
              界面密度
            </span>
            <span className="text-xs leading-5 text-muted-foreground">
              {setDensity
                ? "调节列表行高与留白，不改变数据口径"
                : "默认舒适密度；当前固定默认设置，后续版本开放切换"}
            </span>
          </div>

          <div className="flex flex-col gap-1.5">
            <div
              role="radiogroup"
              aria-labelledby="settings-density-label"
              aria-disabled={!setDensity || undefined}
              className="grid max-w-[380px] grid-cols-2 gap-3"
              data-testid="density-option-group"
            >
              {DENSITY_OPTIONS.map((opt, idx) => {
                const selected = density === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    aria-label={`界面密度：${opt.label}（${opt.hint}）${selected ? "（当前选中）" : ""}${!setDensity ? "（暂未开放）" : ""}`}
                    disabled={!setDensity}
                    data-testid={`settings-density-option-${opt.key}`}
                    onClick={() => handleDensitySelect(opt.key)}
                    onKeyDown={(e) => handleDensityKeyDown(e, idx)}
                    className={cn(
                      "flex min-h-[58px] items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left transition-colors",
                      selected
                        ? "border-ring bg-muted/40 ring-1 ring-ring"
                        : "border-border bg-background hover:border-foreground/30 hover:bg-muted/30",
                      !setDensity && "cursor-not-allowed opacity-70",
                    )}
                  >
                    <DensityMiniPreview mode={opt.key} />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="flex items-center justify-between gap-1 text-xs font-medium text-foreground">
                        {opt.label}
                        {selected && (
                          <Check className="size-3.5 shrink-0 text-ring" strokeWidth={2.25} aria-hidden="true" />
                        )}
                      </span>
                      <span className="truncate text-xs text-muted-foreground">{opt.hint}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            {!setDensity && (
              <span className="text-xs text-muted-foreground">
                当前保持「{densityLabel}」 · 暂未开放切换
              </span>
            )}
          </div>
        </div>
        <div className="grid grid-cols-1 gap-3 py-4 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:items-center sm:gap-6">
          <span id="settings-motion-label" className="text-sm font-medium text-foreground">动效风格</span>
          <div role="radiogroup" aria-labelledby="settings-motion-label" data-testid="motion-option-group" className="grid max-w-[468px] grid-cols-3 gap-2">
            {MOTION_OPTIONS.map((opt) => (
              <label key={opt.value} className="relative flex cursor-pointer">
                <input
                  type="radio"
                  name="settings-motion"
                  value={opt.value}
                  data-testid={`motion-option-${opt.value}`}
                  checked={motion === opt.value}
                  onChange={() => {
                    setMotion(opt.value);
                    announce(`已切换动效风格为${opt.label}`);
                  }}
                  className="peer absolute inset-0 h-full w-full cursor-pointer opacity-0"
                />
                <span className="flex min-h-[58px] w-full flex-col justify-center gap-0.5 rounded-lg border border-border bg-background px-2 py-2 text-xs transition-colors peer-checked:border-ring peer-checked:bg-muted/40 peer-checked:ring-1 peer-checked:ring-ring peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring">
                  <span className="font-medium text-foreground">{opt.label}</span>
                  <span className="text-muted-foreground">{opt.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 py-4 sm:grid-cols-[13.5rem_minmax(0,1fr)] sm:items-center sm:gap-6">
          <div className="flex flex-col gap-0.5">
            <label htmlFor="settings-paper" className="text-sm font-medium text-foreground">票根纸感</label>
            <span id="settings-paper-hint" className="text-xs leading-5 text-muted-foreground">为票根与漆盘叠加极淡纸纹，不影响数据</span>
          </div>
          <Switch
            id="settings-paper"
            aria-label="票根纸感"
            data-testid="paper-texture-switch"
            aria-describedby="settings-paper-hint"
            checked={paper === "on"}
            onCheckedChange={(enabled) => {
              setPaper(enabled ? "on" : "off");
              announce(enabled ? "已开启票根纸感" : "已关闭票根纸感");
            }}
          />
        </div>
      </div>

      {!onAnnounce && (
        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {localLiveMessage}
        </div>
      )}
    </section>
  );
}
